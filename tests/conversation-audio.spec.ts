import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	acceptRequest,
	conversationRow,
	expectInSquare,
	memberSquare,
	requestCard,
	requestStorytellerChat,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import { seatLocator } from "./helpers/ui.js";

const AUDIBLE_THRESHOLD = 0.02;
// One distinct tone per participant so the probes can tell who is heard.
// Wide spacing keeps spectral leakage between tones well below the threshold,
// and no 2A−B, A+B or A+B−C mixing product lands within 60 Hz of another tone.
const TONE_FREQUENCIES = [920, 1470, 1860, 2530, 2720, 2990] as const;
type Mode = "direct" | "relayed";

test.use({
	launchOptions: {
		args: [
			...launchArgs,
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

type PeerDiagnostics = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
	allowed?: boolean;
	volume?: number;
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	peers: PeerDiagnostics[];
};

type AudioProbeState = {
	peaks: Record<string, number>;
	reset: () => void;
};

async function readCommsDiagnostics(page: Page): Promise<CommsDiagnostics> {
	return page.evaluate(async () => {
		const api = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<CommsDiagnostics>;
				};
			}
		).__clockinghamComms;
		if (!api) throw new Error("__clockinghamComms diagnostics missing");
		return api.getDiagnostics();
	});
}

// Replaces the browser microphone with a controllable oscillator at this
// seat's own frequency so tests can tell each seat's tone apart.
function installFakeMicTone(frequency: number): void {
	const holder = window as unknown as {
		__setFakeMicTone?: (on: boolean) => void;
	};
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices) return;
	mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
		if (!constraints?.audio) {
			throw new Error("expected an audio-only request");
		}
		const ctx = new AudioContext();
		void ctx.resume().catch(() => {});
		const oscillator = ctx.createOscillator();
		oscillator.type = "sine";
		oscillator.frequency.value = frequency;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const destination = ctx.createMediaStreamDestination();
		oscillator.connect(gain);
		gain.connect(destination);
		oscillator.start();
		holder.__setFakeMicTone = (on: boolean) => {
			gain.gain.value = on ? 0.15 : 0;
		};
		return destination.stream;
	};
}

// Measures how strongly each known tone is playing on this page, both for
// relayed audio scheduled as buffer sources and direct remote <audio> streams.
function installAudioOutputProbe(frequencies: number[]): void {
	const holder = window as unknown as {
		__audioProbe?: AudioProbeState;
		__audioProbeContext?: AudioContext;
	};
	type RelayStream = {
		sender: string;
		end: number;
		sampleRate: number;
		samples: Float32Array;
	};
	const relayStreams: RelayStream[] = [];
	const peaks: Record<string, number> = {};
	const reset = () => {
		for (const key of Object.keys(peaks)) delete peaks[key];
		for (const frequency of frequencies) peaks[String(frequency)] = 0;
		relayStreams.length = 0;
	};
	reset();
	holder.__audioProbe = { peaks, reset };

	// Identify which peer produced each relayed frame so playback buffers from
	// different senders are never spliced into one analysis window.
	let currentSender: string | null = null;
	const wsProto = window.WebSocket?.prototype;
	const wsOnMessage = wsProto
		? Object.getOwnPropertyDescriptor(wsProto, "onmessage")
		: undefined;
	if (wsProto && wsOnMessage?.set && wsOnMessage.get) {
		Object.defineProperty(wsProto, "onmessage", {
			configurable: true,
			enumerable: wsOnMessage.enumerable,
			get: wsOnMessage.get,
			set(this: WebSocket, handler: ((event: MessageEvent) => void) | null) {
				if (typeof handler !== "function") {
					wsOnMessage.set?.call(this, handler);
					return;
				}
				wsOnMessage.set?.call(this, (event: MessageEvent) => {
					let sender: string | null = null;
					try {
						const parsed = JSON.parse(String(event.data)) as {
							type?: unknown;
							from?: unknown;
						};
						if (
							parsed.type === "comms_audio" &&
							typeof parsed.from === "string"
						) {
							sender = parsed.from;
						}
					} catch {
						// Ignore malformed frames.
					}
					const previous = currentSender;
					if (sender !== null) currentSender = sender;
					try {
						handler.call(this, event);
					} finally {
						currentSender = previous;
					}
				});
			},
		});
	}
	const NativeAudioDecoder = window.AudioDecoder;
	if (typeof NativeAudioDecoder === "function") {
		const WrappedDecoder = function (
			this: unknown,
			init: AudioDecoderInit,
		): AudioDecoder {
			const sender = currentSender;
			const output = init.output;
			return new NativeAudioDecoder({
				...init,
				output: (audioData) => {
					const previous = currentSender;
					if (sender !== null) currentSender = sender;
					try {
						output(audioData);
					} finally {
						currentSender = previous;
					}
				},
			});
		} as unknown as typeof AudioDecoder;
		WrappedDecoder.prototype = NativeAudioDecoder.prototype;
		Object.setPrototypeOf(WrappedDecoder, NativeAudioDecoder);
		window.AudioDecoder = WrappedDecoder;
	}

	const measureInto = (
		samples: Float32Array,
		sampleRate: number,
		gain: number,
	): void => {
		const count = samples.length;
		if (count === 0 || sampleRate <= 0 || gain <= 0) return;
		const windowed = new Float32Array(count);
		let windowSum = 0;
		for (let index = 0; index < count; index += 1) {
			const window =
				0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, count - 1));
			windowSum += window;
			windowed[index] = (samples[index] ?? 0) * window;
		}
		if (windowSum <= 0) return;
		for (const frequency of frequencies) {
			const omega = (2 * Math.PI * frequency) / sampleRate;
			const coefficient = 2 * Math.cos(omega);
			let previous = 0;
			let previousPrevious = 0;
			for (let index = 0; index < count; index += 1) {
				const current =
					(windowed[index] ?? 0) + coefficient * previous - previousPrevious;
				previousPrevious = previous;
				previous = current;
			}
			const power = Math.max(
				0,
				previous * previous +
					previousPrevious * previousPrevious -
					coefficient * previous * previousPrevious,
			);
			const amplitude = (2 * Math.sqrt(power) * gain) / windowSum;
			const key = String(frequency);
			if (amplitude > (peaks[key] ?? 0)) peaks[key] = amplitude;
		}
	};

	const taps = new WeakMap<
		MediaStream,
		{
			analyser: AnalyserNode;
			data: Float32Array<ArrayBuffer>;
			sampleRate: number;
		}
	>();

	const analyzeRelayFrame = (
		ctx: AudioContext,
		buffer: AudioBuffer,
		startTime: number,
		gain: number,
		sender: string,
	): void => {
		const sampleRate = buffer.sampleRate;
		const frame = buffer.getChannelData(0);
		let stream = relayStreams.find(
			(candidate) =>
				candidate.sender === sender &&
				candidate.sampleRate === sampleRate &&
				Math.abs(candidate.end - startTime) < 0.005,
		);
		if (!stream) {
			stream = {
				sender,
				end: startTime,
				sampleRate,
				samples: new Float32Array(0),
			};
			relayStreams.push(stream);
		}
		const joined = new Float32Array(stream.samples.length + frame.length);
		joined.set(stream.samples, 0);
		joined.set(frame, stream.samples.length);
		const maxLength = Math.round(sampleRate * 0.08);
		stream.samples =
			joined.length > maxLength
				? joined.slice(joined.length - maxLength)
				: joined;
		stream.end = startTime + buffer.duration;
		// A 40 ms window separates the tones cleanly even when the relay
		// decoder hands us very short frames.
		if (stream.samples.length >= Math.round(sampleRate * 0.04)) {
			measureInto(stream.samples, sampleRate, gain);
		}
		const cutoff = ctx.currentTime - 0.5;
		for (let index = relayStreams.length - 1; index >= 0; index -= 1) {
			const candidate = relayStreams[index];
			if (candidate && candidate.end < cutoff) relayStreams.splice(index, 1);
		}
	};

	const NativeContext = window.AudioContext;
	if (typeof NativeContext === "function") {
		const Wrapped = function (
			this: unknown,
			...args: ConstructorParameters<typeof AudioContext>
		) {
			const ctx = new NativeContext(...args);
			const createBufferSource = ctx.createBufferSource.bind(ctx);
			ctx.createBufferSource = () => {
				const sender = currentSender ?? "";
				const source = createBufferSource();
				let gainNode: GainNode | null = null;
				const originalConnect = source.connect.bind(source);
				const wrapped = source as unknown as {
					connect: (
						destination: AudioNode,
						output?: number,
						input?: number,
					) => AudioNode;
				};
				wrapped.connect = (destination, output, input) => {
					if (destination instanceof GainNode) gainNode = destination;
					if (output !== undefined && input !== undefined) {
						return originalConnect(destination, output, input);
					}
					if (output !== undefined) {
						return originalConnect(destination, output);
					}
					return originalConnect(destination);
				};
				const start = source.start.bind(source);
				source.start = (
					...startArgs: Parameters<AudioBufferSourceNode["start"]>
				) => {
					const buffer = source.buffer;
					if (buffer) {
						const gain = gainNode ? gainNode.gain.value : 1;
						const requestedStart = startArgs[0];
						const startTime =
							typeof requestedStart === "number"
								? requestedStart
								: ctx.currentTime;
						analyzeRelayFrame(ctx, buffer, startTime, gain, sender);
					}
					return start(...startArgs);
				};
				return source;
			};
			return ctx;
		};
		Wrapped.prototype = NativeContext.prototype;
		Object.setPrototypeOf(Wrapped, NativeContext);
		window.AudioContext = Wrapped as unknown as typeof AudioContext;
	}

	const sample = (): void => {
		for (const audio of document.querySelectorAll<HTMLAudioElement>(
			'audio[data-testid="remote-audio"]',
		)) {
			const stream = audio.srcObject;
			if (!(stream instanceof MediaStream)) continue;
			let tap = taps.get(stream);
			if (!tap) {
				try {
					let ctx = holder.__audioProbeContext;
					if (!ctx) {
						ctx = new window.AudioContext();
						void ctx.resume().catch(() => {});
						holder.__audioProbeContext = ctx;
					}
					const source = ctx.createMediaStreamSource(stream);
					const analyser = ctx.createAnalyser();
					analyser.fftSize = 2048;
					const sink = ctx.createGain();
					sink.gain.value = 0;
					source.connect(analyser);
					analyser.connect(sink);
					sink.connect(ctx.destination);
					tap = {
						analyser,
						data: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
						sampleRate: ctx.sampleRate,
					};
					taps.set(stream, tap);
				} catch {
					continue;
				}
			}
			if (audio.muted || audio.paused) continue;
			tap.analyser.getFloatTimeDomainData(tap.data);
			measureInto(tap.data, tap.sampleRate, audio.volume);
		}
	};
	window.setInterval(sample, 50);
}

function forceIceFailureScript(): void {
	const NativePC = window.RTCPeerConnection;
	const WrappedPC = function (
		this: RTCPeerConnection,
		config?: RTCConfiguration,
	) {
		return new NativePC({
			...(config ?? {}),
			iceServers: [],
			iceTransportPolicy: "relay",
		});
	} as unknown as typeof RTCPeerConnection;
	WrappedPC.prototype = NativePC.prototype;
	Object.setPrototypeOf(WrappedPC, NativePC);
	window.RTCPeerConnection = WrappedPC;
}

async function setFakeMicTone(page: Page, on: boolean): Promise<void> {
	await page.waitForFunction(
		() =>
			typeof (window as unknown as { __setFakeMicTone?: unknown })
				.__setFakeMicTone === "function",
	);
	await page.evaluate((next) => {
		(
			window as unknown as { __setFakeMicTone: (on: boolean) => void }
		).__setFakeMicTone(next);
	}, on);
}

async function setTones(pages: Page[], on: boolean): Promise<void> {
	await Promise.all(pages.map((page) => setFakeMicTone(page, on)));
}

async function resetHeard(page: Page): Promise<void> {
	await page.evaluate(() => {
		(
			window as unknown as { __audioProbe?: { reset: () => void } }
		).__audioProbe?.reset();
	});
}

async function resetHeardAll(pages: Page[]): Promise<void> {
	await Promise.all(pages.map((page) => resetHeard(page)));
}

async function heardPeaks(page: Page): Promise<Record<string, number>> {
	return page.evaluate(() => {
		const probe = (
			window as unknown as { __audioProbe?: AudioProbeState }
		).__audioProbe;
		return probe ? { ...probe.peaks } : {};
	});
}

async function expectHears(
	page: Page,
	frequencies: number[],
	timeout = 8_000,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const peaks = await heardPeaks(page);
				return frequencies.every(
					(frequency) => (peaks[String(frequency)] ?? 0) > AUDIBLE_THRESHOLD,
				);
			},
			{ timeout, intervals: [50] },
		)
		.toBe(true);
}

async function expectHearsBy(
	page: Page,
	frequencies: number[],
	deadline: number,
): Promise<void> {
	const remaining = deadline - Date.now();
	if (remaining <= 0) throw new Error("deadline passed before audio check");
	await expectHears(page, frequencies, remaining);
}

async function expectNeverHears(
	page: Page,
	frequencies: number[],
	ms = 1_000,
): Promise<void> {
	const started = Date.now();
	do {
		const peaks = await heardPeaks(page);
		for (const frequency of frequencies) {
			expect(
				peaks[String(frequency)] ?? 0,
				`frequency ${frequency} should not be heard: ${JSON.stringify(peaks)}`,
			).toBeLessThan(AUDIBLE_THRESHOLD);
		}
		await page.waitForTimeout(100);
	} while (Date.now() - started < ms);
	const peaks = await heardPeaks(page);
	for (const frequency of frequencies) {
		expect(
			peaks[String(frequency)] ?? 0,
			`frequency ${frequency} should not be heard: ${JSON.stringify(peaks)}`,
		).toBeLessThan(AUDIBLE_THRESHOLD);
	}
}

type AudioExpectation = {
	page: Page;
	hears: number[];
	silent: number[];
};

async function expectAudio(expectations: AudioExpectation[]): Promise<void> {
	await Promise.all(
		expectations
			.filter((expectation) => expectation.hears.length > 0)
			.map((expectation) => expectHears(expectation.page, expectation.hears)),
	);
	await Promise.all(
		expectations
			.filter((expectation) => expectation.silent.length > 0)
			.map((expectation) =>
				expectNeverHears(expectation.page, expectation.silent),
			),
	);
}

async function waitForPeers(
	page: Page,
	count: number,
	mode: Mode,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const diag = await readCommsDiagnostics(page);
				if (!diag.hasMic || diag.peers.length !== count) return false;
				return diag.peers.every((peer) =>
					mode === "direct"
						? peer.connectionState === "connected" && !peer.relayed
						: peer.relayed,
				);
			},
			{ timeout: 25_000 },
		)
		.toBe(true);
}

async function joinWithMic(
	page: Page,
	joinUrl: string,
	name: string,
): Promise<void> {
	await page.goto(joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function claimSeat(page: Page, seatNumber: number): Promise<void> {
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
}

async function storeTokenAndOpen(
	page: Page,
	host: RunningHost,
	token: string,
	name: string,
): Promise<void> {
	await page.addInitScript(
		({ tableId, token, displayName }) => {
			window.localStorage.setItem(
				`clockingham:${tableId}`,
				JSON.stringify({
					tableId,
					token,
					name: displayName,
					pronouns: "",
					mic: true,
				}),
			);
		},
		{ tableId: host.tableId, token, displayName: name },
	);
	await page.goto(host.joinUrl);
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function joinSpectatorWithMic(
	page: Page,
	host: RunningHost,
	name: string,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "player" }),
		},
	);
	expect(res.ok).toBe(true);
	const body = (await res.json()) as { token: string };
	await storeTokenAndOpen(page, host, body.token, name);
}

async function joinStorytellerWithMic(
	page: Page,
	host: RunningHost,
	name: string,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name,
				role: "storyteller",
				hostToken: host.hostToken,
			}),
		},
	);
	expect(res.ok).toBe(true);
	const body = (await res.json()) as { token: string };
	await storeTokenAndOpen(page, host, body.token, name);
}

type AudioTable = {
	host: RunningHost;
	pages: Record<string, Page>;
	frequencies: Record<string, number>;
	frames: Map<Page, Array<Record<string, unknown>>>;
	errors: string[];
	close: () => Promise<void>;
};

async function openAudioTable(
	browser: Browser,
	mode: Mode,
	tableName: string,
	seatedNames: string[],
	options: {
		spectatorName?: string;
		storytellerName?: string;
		secondStorytellerName?: string;
	} = {},
): Promise<AudioTable> {
	const host = await startHost({ name: tableName, seats: 6 });
	const contexts: BrowserContext[] = [];
	const pages: Record<string, Page> = {};
	const frames = new Map<Page, Array<Record<string, unknown>>>();
	const errors: string[] = [];
	const people: Array<{
		name: string;
		role: "player" | "spectator" | "storyteller";
	}> = [
		...seatedNames.map((name) => ({ name, role: "player" as const })),
		...(options.spectatorName
			? [{ name: options.spectatorName, role: "player" as const }]
			: []),
		...(options.storytellerName
			? [{ name: options.storytellerName, role: "storyteller" as const }]
			: []),
		...(options.secondStorytellerName
			? [
					{
						name: options.secondStorytellerName,
						role: "storyteller" as const,
					},
				]
			: []),
	];
	if (people.length > TONE_FREQUENCIES.length) {
		throw new Error("too many participants for distinct tones");
	}
	const frequencies: Record<string, number> = {};
	for (let index = 0; index < people.length; index += 1) {
		const person = people[index];
		const frequency = TONE_FREQUENCIES[index];
		if (!person || frequency === undefined) {
			throw new Error("participant tone missing");
		}
		frequencies[person.name] = frequency;
	}
	const allFrequencies = people.map(
		(person) => frequencies[person.name] as number,
	);
	try {
		for (let index = 0; index < people.length; index += 1) {
			const person = people[index];
			const frequency = TONE_FREQUENCIES[index];
			if (!person || frequency === undefined) {
				throw new Error("participant missing");
			}
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
				permissions: ["microphone"],
			});
			await context.addInitScript(installAudioOutputProbe, allFrequencies);
			await context.addInitScript(installFakeMicTone, frequency);
			if (mode === "relayed") {
					await context.addInitScript(forceIceFailureScript);
			}
			contexts.push(context);
			const page = await context.newPage();
			pages[person.name] = page;
			const captured: Array<Record<string, unknown>> = [];
			frames.set(page, captured);
			page.on("websocket", (ws) => {
				ws.on("framereceived", (frame) => {
					try {
						const parsed = JSON.parse(String(frame.payload)) as Record<
							string,
							unknown
						>;
						if (parsed.type === "comms_audio") captured.push(parsed);
					} catch {
						// Ignore malformed frames.
					}
				});
			});
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		}
		for (let index = 0; index < seatedNames.length; index += 1) {
			const name = seatedNames[index];
			const page = name ? pages[name] : undefined;
			if (!name || !page) throw new Error("seated page missing");
			await joinWithMic(page, host.joinUrl, name);
			await claimSeat(page, index + 1);
		}
		if (options.spectatorName) {
			const page = pages[options.spectatorName];
			if (!page) throw new Error("spectator page missing");
			await joinSpectatorWithMic(page, host, options.spectatorName);
		}
		if (options.storytellerName) {
			const page = pages[options.storytellerName];
			if (!page) throw new Error("storyteller page missing");
			await joinStorytellerWithMic(page, host, options.storytellerName);
		}
		if (options.secondStorytellerName) {
			const page = pages[options.secondStorytellerName];
			if (!page) throw new Error("second storyteller page missing");
			await joinStorytellerWithMic(
				page,
				host,
				options.secondStorytellerName,
			);
		}
		const pageList = people
			.map((person) => pages[person.name])
			.filter((page): page is Page => Boolean(page));
		for (const page of pageList) {
			await waitForPeers(page, pageList.length - 1, mode);
		}
		return {
			host,
			pages,
			frequencies,
			frames,
			errors,
			close: async () => {
				for (const context of contexts) await context.close();
				await host.stop();
			},
		};
	} catch (error) {
		for (const context of contexts) await context.close();
		await host.stop();
		throw error;
	}
}

function pageOf(table: AudioTable, name: string): Page {
	const page = table.pages[name];
	if (!page) throw new Error(`page missing for ${name}`);
	return page;
}

function toneOf(table: AudioTable, name: string): number {
	const frequency = table.frequencies[name];
	if (frequency === undefined) throw new Error(`tone missing for ${name}`);
	return frequency;
}

async function readPeerIds(
	table: AudioTable,
	names: string[],
): Promise<Record<string, string>> {
	const entries = await Promise.all(
		names.map(async (name) => {
			const diag = await readCommsDiagnostics(pageOf(table, name));
			if (!diag.peerId) throw new Error(`peer id missing for ${name}`);
			return [name, diag.peerId] as const;
		}),
	);
	return Object.fromEntries(entries);
}

async function expectAllowedPeers(
	page: Page,
	allowedIds: string[],
	deniedIds: string[],
): Promise<void> {
	await expect
		.poll(
			async () => {
				const diag = await readCommsDiagnostics(page);
				const allowed = new Set(allowedIds);
				const denied = new Set(deniedIds);
				if (diag.peers.length !== allowed.size + denied.size) return false;
				return diag.peers.every((peer) =>
					allowed.has(peer.peerId)
						? peer.allowed === true
						: denied.has(peer.peerId) && peer.allowed !== true,
				);
			},
			{ timeout: 15_000 },
		)
		.toBe(true);
}

function clearFrames(table: AudioTable, pages: Page[]): void {
	for (const page of pages) {
		const captured = table.frames.get(page);
		if (captured) captured.length = 0;
	}
}

function framesFrom(
	table: AudioTable,
	page: Page,
	senderIds: string[],
): Array<Record<string, unknown>> {
	const senders = new Set(senderIds);
	return (table.frames.get(page) ?? []).filter((frame) =>
		senders.has(String(frame.from)),
	);
}

test.describe("M1f.5 conversation audio", () => {
	for (const mode of ["direct", "relayed"] as const) {
		test.describe(`${mode} pairs`, () => {
			if (mode === "relayed") {
				test("three players in the town square hear each other", async ({
					browser,
				}) => {
					test.setTimeout(75_000);
					const table = await openAudioTable(browser, mode, `Square ${mode}`, [
						"Ines",
						"Teo",
						"Juno",
					]);
					try {
						const pages = [
							pageOf(table, "Ines"),
							pageOf(table, "Teo"),
							pageOf(table, "Juno"),
						];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const junoTone = toneOf(table, "Juno");
						const ids = await readPeerIds(table, ["Ines", "Teo", "Juno"]);

						await Promise.all([
							expectAllowedPeers(
								pageOf(table, "Ines"),
								[ids.Teo, ids.Juno],
								[],
							),
							expectAllowedPeers(
								pageOf(table, "Teo"),
								[ids.Ines, ids.Juno],
								[],
							),
							expectAllowedPeers(
								pageOf(table, "Juno"),
								[ids.Ines, ids.Teo],
								[],
							),
						]);

						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageOf(table, "Ines"),
								hears: [teoTone, junoTone],
								silent: [],
							},
							{
								page: pageOf(table, "Teo"),
								hears: [inesTone, junoTone],
								silent: [],
							},
							{
								page: pageOf(table, "Juno"),
								hears: [inesTone, teoTone],
								silent: [],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("room audio is heard only inside the room, leaving restores the square, and a storyteller is heard by everyone with them", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Room Audio ${mode}`,
						["Ines", "Teo", "Bram"],
						{ storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageBram = pageOf(table, "Bram");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageTeo, pageBram, pageRae];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const bramTone = toneOf(table, "Bram");
						const raeTone = toneOf(table, "Rae");
						const ids = await readPeerIds(table, [
							"Ines",
							"Teo",
							"Bram",
							"Rae",
						]);

						await Promise.all([
							expectAllowedPeers(
								pageInes,
								[ids.Teo, ids.Bram, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines, ids.Bram, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageBram,
								[ids.Ines, ids.Teo, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageRae,
								[ids.Ines, ids.Teo, ids.Bram],
								[],
							),
						]);

						await pageInes.locator('[data-action="room-Tavern"]').click();
						await pageTeo.locator('[data-action="room-Tavern"]').click();
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toBeVisible();
						await expect(
							pageTeo.getByTestId("conversation-overlay"),
						).toBeVisible();

						await Promise.all([
							expectAllowedPeers(pageInes, [ids.Teo], [ids.Bram, ids.Rae]),
							expectAllowedPeers(pageTeo, [ids.Ines], [ids.Bram, ids.Rae]),
							expectAllowedPeers(pageBram, [ids.Rae], [ids.Ines, ids.Teo]),
							expectAllowedPeers(pageRae, [ids.Bram], [ids.Ines, ids.Teo]),
						]);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [teoTone],
								silent: [bramTone, raeTone],
							},
							{
								page: pageTeo,
								hears: [inesTone],
								silent: [bramTone, raeTone],
							},
							{
								page: pageBram,
								hears: [raeTone],
								silent: [inesTone, teoTone],
							},
							{
								page: pageRae,
								hears: [bramTone],
								silent: [inesTone, teoTone],
							},
						]);
						await setTones(pages, false);

						// A storyteller who joins the room is heard by its members only.
						await pageRae.locator('[data-action="room-Tavern"]').click();
						await expect(
							pageRae.getByTestId("conversation-overlay"),
						).toBeVisible();
						await Promise.all([
							expectAllowedPeers(pageInes, [ids.Teo, ids.Rae], [ids.Bram]),
							expectAllowedPeers(pageTeo, [ids.Ines, ids.Rae], [ids.Bram]),
							expectAllowedPeers(pageRae, [ids.Ines, ids.Teo], [ids.Bram]),
							expectAllowedPeers(pageBram, [], [ids.Ines, ids.Teo, ids.Rae]),
						]);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [teoTone, raeTone],
								silent: [bramTone],
							},
							{
								page: pageTeo,
								hears: [inesTone, raeTone],
								silent: [bramTone],
							},
							{
								page: pageRae,
								hears: [inesTone, teoTone],
								silent: [bramTone],
							},
							{
								page: pageBram,
								hears: [],
								silent: [inesTone, teoTone, raeTone],
							},
						]);
						await setTones(pages, false);

						// Leaving the room returns Ines to the square, where she hears Bram again.
						await pageInes.locator('[data-action="room-square"]').click();
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toHaveCount(0);
						await expectInSquare(pageInes);
						await Promise.all([
							expectAllowedPeers(pageInes, [ids.Bram], [ids.Teo, ids.Rae]),
							expectAllowedPeers(pageBram, [ids.Ines], [ids.Teo, ids.Rae]),
							expectAllowedPeers(pageTeo, [ids.Rae], [ids.Ines, ids.Bram]),
							expectAllowedPeers(pageRae, [ids.Teo], [ids.Ines, ids.Bram]),
						]);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [bramTone],
								silent: [teoTone, raeTone],
							},
							{
								page: pageBram,
								hears: [inesTone],
								silent: [teoTone, raeTone],
							},
							{
								page: pageTeo,
								hears: [raeTone],
								silent: [inesTone, bramTone],
							},
							{
								page: pageRae,
								hears: [teoTone],
								silent: [inesTone, bramTone],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});
			}
			test("a private conversation is heard only by its members, with no relay frames to the non-member", async ({
				browser,
			}) => {
				test.setTimeout(75_000);
				const table = await openAudioTable(
					browser,
					mode,
					`Conversation ${mode}`,
					["Ines", "Teo", "Juno"],
				);
				try {
					const pageInes = pageOf(table, "Ines");
					const pageTeo = pageOf(table, "Teo");
					const pageJuno = pageOf(table, "Juno");
					const pages = [pageInes, pageTeo, pageJuno];
					const inesTone = toneOf(table, "Ines");
					const teoTone = toneOf(table, "Teo");
					const junoTone = toneOf(table, "Juno");
					const ids = await readPeerIds(table, ["Ines", "Teo", "Juno"]);

					await startConversation(
						pageInes,
						"Ines",
						pageTeo,
						"Teo",
						2,
					);
					await expect(
						pageJuno.getByTestId("conversation-overlay"),
					).toHaveCount(0);
					await Promise.all([
						expectAllowedPeers(pageInes, [ids.Teo], [ids.Juno]),
						expectAllowedPeers(pageTeo, [ids.Ines], [ids.Juno]),
						expectAllowedPeers(pageJuno, [], [ids.Ines, ids.Teo]),
					]);
					await pageInes.waitForTimeout(300);
					clearFrames(table, pages);

					await resetHeardAll(pages);
					await setTones(pages, true);
					await expectAudio([
						{
							page: pageInes,
							hears: [teoTone],
							silent: [junoTone],
						},
						{
							page: pageTeo,
							hears: [inesTone],
							silent: [junoTone],
						},
						{
							page: pageJuno,
							hears: [],
							silent: [inesTone, teoTone],
						},
					]);
					if (mode === "relayed") {
						expect(
							framesFrom(table, pageJuno, [ids.Ines, ids.Teo]),
						).toEqual([]);
						expect(framesFrom(table, pageInes, [ids.Juno])).toEqual([]);
						expect(framesFrom(table, pageTeo, [ids.Juno])).toEqual([]);
					}
					await setTones(pages, false);
					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});
			if (mode === "relayed") {
				test("two storytellers in a private conversation hear only each other, players and spectators hear neither, and night keeps it open until they leave", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Storyteller Pair ${mode}`,
						["Ines", "Teo"],
						{
							spectatorName: "Sora",
							storytellerName: "Rae",
							secondStorytellerName: "Quinn",
						},
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageSora = pageOf(table, "Sora");
						const pageRae = pageOf(table, "Rae");
						const pageQuinn = pageOf(table, "Quinn");
						const pages = [pageInes, pageTeo, pageSora, pageRae, pageQuinn];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const soraTone = toneOf(table, "Sora");
						const raeTone = toneOf(table, "Rae");
						const quinnTone = toneOf(table, "Quinn");
						const ids = await readPeerIds(table, [
							"Ines",
							"Teo",
							"Sora",
							"Rae",
							"Quinn",
						]);

						await requestStorytellerChat(pageRae, "Quinn");
						await expect(
							requestCard(pageQuinn, "incoming", "Rae"),
						).toBeVisible();
						await acceptRequest(pageQuinn, "Rae");
						for (const page of [pageRae, pageQuinn]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toBeVisible();
							await expect(
								conversationRow(page, ["Rae", "Quinn"]),
							).toHaveAttribute("data-current", "true");
						}
						for (const page of [pageInes, pageTeo, pageSora]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toHaveCount(0);
							await expect(page.getByTestId("conversation-row")).toHaveCount(
								0,
							);
						}
						await Promise.all([
							expectAllowedPeers(
								pageRae,
								[ids.Quinn],
								[ids.Ines, ids.Teo, ids.Sora],
							),
							expectAllowedPeers(
								pageQuinn,
								[ids.Rae],
								[ids.Ines, ids.Teo, ids.Sora],
							),
							expectAllowedPeers(
								pageInes,
								[ids.Teo],
								[ids.Sora, ids.Rae, ids.Quinn],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines],
								[ids.Sora, ids.Rae, ids.Quinn],
							),
							expectAllowedPeers(
								pageSora,
								[ids.Ines, ids.Teo],
								[ids.Rae, ids.Quinn],
							),
						]);
						await pageRae.waitForTimeout(300);
						clearFrames(table, pages);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageRae,
								hears: [quinnTone],
								silent: [inesTone, teoTone, soraTone],
							},
							{
								page: pageQuinn,
								hears: [raeTone],
								silent: [inesTone, teoTone, soraTone],
							},
							{
								page: pageInes,
								hears: [teoTone],
								silent: [soraTone, raeTone, quinnTone],
							},
							{
								page: pageTeo,
								hears: [inesTone],
								silent: [soraTone, raeTone, quinnTone],
							},
							{
								page: pageSora,
								hears: [inesTone, teoTone],
								silent: [raeTone, quinnTone],
							},
						]);
						if (mode === "relayed") {
							for (const page of [pageInes, pageTeo, pageSora]) {
								expect(
									framesFrom(table, page, [ids.Rae, ids.Quinn]),
								).toEqual([]);
							}
							for (const page of [pageRae, pageQuinn]) {
								expect(
									framesFrom(table, page, [ids.Ines, ids.Teo, ids.Sora]),
								).toEqual([]);
							}
						}

						// Night keeps a storyteller conversation; leaving it puts both back in
						// the square.
						await setTones(pages, false);
						await resetHeardAll(pages);
						await pageRae.keyboard.press("n");
						await expect(
							pageRae.getByTestId("phase-indicator"),
						).toHaveAttribute("data-phase", "night");
						for (const page of [pageRae, pageQuinn]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toBeVisible();
						}
						await pageRae.keyboard.press("Backspace");
						await pageQuinn.keyboard.press("Backspace");
						for (const page of [pageRae, pageQuinn]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toHaveCount(0);
							await expect(page.getByTestId("conversation-row")).toHaveCount(
								0,
							);
						}
						await Promise.all([
							expectAllowedPeers(
								pageRae,
								[ids.Ines, ids.Teo, ids.Quinn],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageQuinn,
								[ids.Ines, ids.Teo, ids.Rae],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageInes,
								[ids.Teo, ids.Rae, ids.Quinn],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines, ids.Rae, ids.Quinn],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageSora,
								[ids.Ines, ids.Teo, ids.Rae, ids.Quinn],
								[],
							),
						]);
						await pageRae.waitForTimeout(300);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageRae,
								hears: [inesTone, teoTone, quinnTone],
								silent: [soraTone],
							},
							{
								page: pageQuinn,
								hears: [inesTone, teoTone, raeTone],
								silent: [soraTone],
							},
							{
								page: pageInes,
								hears: [teoTone, raeTone, quinnTone],
								silent: [soraTone],
							},
							{
								page: pageTeo,
								hears: [inesTone, raeTone, quinnTone],
								silent: [soraTone],
							},
							{
								page: pageSora,
								hears: [inesTone, teoTone, raeTone, quinnTone],
								silent: [],
							},
						]);
					if (mode === "relayed") {
						for (const page of [pageInes, pageTeo, pageRae, pageQuinn]) {
							expect(framesFrom(table, page, [ids.Sora])).toEqual([]);
						}
					}
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("Backspace returns the leaver to the square, the last member leaving ends the conversation, and all three hear each other within one second", async ({
					browser,
				}) => {
					test.setTimeout(75_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Recall ${mode}`,
						["Ines", "Teo", "Juno"],
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageJuno = pageOf(table, "Juno");
						const pages = [pageInes, pageTeo, pageJuno];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const junoTone = toneOf(table, "Juno");
						const ids = await readPeerIds(table, ["Ines", "Teo", "Juno"]);

						await startConversation(
							pageInes,
							"Ines",
							pageTeo,
							"Teo",
							2,
						);
						await expectAllowedPeers(pageInes, [ids.Teo], [ids.Juno]);
						await expectAllowedPeers(pageTeo, [ids.Ines], [ids.Juno]);
						await expectAllowedPeers(pageJuno, [], [ids.Ines, ids.Teo]);

						await setTones(pages, true);
						await expectHears(pageInes, [teoTone]);
						await expectHears(pageTeo, [inesTone]);

						await resetHeardAll(pages);
						await pageInes.keyboard.press("Backspace");
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toHaveCount(0);
						await expectInSquare(pageInes);
						await expect(
							pageTeo.getByTestId("conversation-overlay"),
						).toBeVisible();
						await pageInes.waitForTimeout(300);
						await resetHeardAll(pages);
						// Teo stays in the conversation alone until they leave, so
						// Ines hears only the square and Teo hears nobody.
						await expectHears(pageInes, [junoTone]);
						await expectNeverHears(pageInes, [teoTone], 1_000);
						await expectNeverHears(pageTeo, [inesTone, junoTone], 1_000);

						await resetHeardAll(pages);
						await pageTeo.keyboard.press("Backspace");
						const started = Date.now();
						const deadline = started + 1_000;
						await Promise.all([
							expectHearsBy(pageInes, [teoTone, junoTone], deadline),
							expectHearsBy(pageTeo, [inesTone, junoTone], deadline),
							expectHearsBy(pageJuno, [inesTone, teoTone], deadline),
						]);
						expect(Date.now() - started).toBeLessThanOrEqual(1_000);
						for (const page of [pageInes, pageTeo]) {
							await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
							await expectInSquare(page);
						}
						for (const page of pages) {
							await expect(page.getByTestId("conversation-row")).toHaveCount(0);
						}
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("a storyteller joining a conversation by clicking it is heard by the members and not the player outside", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Storyteller Join ${mode}`,
						["Ines", "Teo", "Juno"],
						{ storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageJuno = pageOf(table, "Juno");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageTeo, pageJuno, pageRae];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const junoTone = toneOf(table, "Juno");
						const raeTone = toneOf(table, "Rae");
						const ids = await readPeerIds(table, [
							"Ines",
							"Teo",
							"Juno",
							"Rae",
						]);

						await startConversation(
							pageInes,
							"Ines",
							pageTeo,
							"Teo",
							2,
						);
						await expect(
							pageJuno.getByTestId("conversation-overlay"),
						).toHaveCount(0);
						const row = conversationRow(pageRae, ["Ines", "Teo"]);
						await expect(row).toBeVisible();
						await row.click();
						for (const page of [pageInes, pageTeo, pageRae]) {
							await expect(page.getByTestId("conversation-overlay")).toBeVisible();
						}
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toContainText("Rae");
						await expect(
							pageJuno.getByTestId("conversation-overlay"),
						).toHaveCount(0);

						await Promise.all([
							expectAllowedPeers(
								pageInes,
								[ids.Teo, ids.Rae],
								[ids.Juno],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines, ids.Rae],
								[ids.Juno],
							),
							expectAllowedPeers(
								pageRae,
								[ids.Ines, ids.Teo],
								[ids.Juno],
							),
							expectAllowedPeers(
								pageJuno,
								[],
								[ids.Ines, ids.Teo, ids.Rae],
							),
						]);

						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [teoTone, raeTone],
								silent: [junoTone],
							},
							{
								page: pageTeo,
								hears: [inesTone, raeTone],
								silent: [junoTone],
							},
							{
								page: pageRae,
								hears: [inesTone, teoTone],
								silent: [junoTone],
							},
							{
								page: pageJuno,
								hears: [],
								silent: [inesTone, teoTone, raeTone],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("a player in a storyteller chat at night hears only the storyteller and returns to the square after leaving", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Storyteller Chat Night ${mode}`,
						["Ines", "Teo", "Bram"],
						{ storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageBram = pageOf(table, "Bram");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageTeo, pageBram, pageRae];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const bramTone = toneOf(table, "Bram");
						const raeTone = toneOf(table, "Rae");
						const ids = await readPeerIds(table, [
							"Ines",
							"Teo",
							"Bram",
							"Rae",
						]);

						await pageRae.keyboard.press("n");
						await expect(pageRae.getByTestId("phase-indicator")).toHaveAttribute(
							"data-phase",
							"night",
						);
						await expect(
							pageInes.getByTestId("phase-indicator"),
						).toHaveAttribute("data-phase", "night");

						await requestStorytellerChat(pageInes, "Rae");
						await acceptRequest(pageRae, "Ines");
						await expect(pageInes.getByTestId("conversation-overlay")).toBeVisible();
						await expect(pageRae.getByTestId("conversation-overlay")).toBeVisible();
						await expect(
							conversationRow(pageInes, ["Rae", "Ines"]),
						).toHaveAttribute("data-current", "true");

						await Promise.all([
							expectAllowedPeers(
								pageInes,
								[ids.Rae],
								[ids.Teo, ids.Bram],
							),
							expectAllowedPeers(pageRae, [ids.Ines], [ids.Teo, ids.Bram]),
							expectAllowedPeers(
								pageTeo,
								[ids.Bram],
								[ids.Ines, ids.Rae],
							),
							expectAllowedPeers(
								pageBram,
								[ids.Teo],
								[ids.Ines, ids.Rae],
							),
						]);

						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [raeTone],
								silent: [teoTone, bramTone],
							},
							{
								page: pageRae,
								hears: [inesTone],
								silent: [teoTone, bramTone],
							},
							{
								page: pageTeo,
								hears: [bramTone],
								silent: [inesTone, raeTone],
							},
							{
								page: pageBram,
								hears: [teoTone],
								silent: [inesTone, raeTone],
							},
						]);

						await resetHeardAll(pages);
						await pageInes.keyboard.press("Backspace");
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toHaveCount(0);
						await expect(pageRae.getByTestId("conversation-overlay")).toBeVisible();
						await expectInSquare(pageInes);
						await pageRae.keyboard.press("Backspace");
						await expect(pageRae.getByTestId("conversation-overlay")).toHaveCount(0);
						await Promise.all([
							expectAllowedPeers(
								pageInes,
								[ids.Teo, ids.Bram, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines, ids.Bram, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageBram,
								[ids.Ines, ids.Teo, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageRae,
								[ids.Ines, ids.Teo, ids.Bram],
								[],
							),
						]);
						await expectAudio([
							{
								page: pageInes,
								hears: [teoTone, bramTone, raeTone],
								silent: [],
							},
							{
								page: pageTeo,
								hears: [inesTone, bramTone, raeTone],
								silent: [],
							},
							{
								page: pageBram,
								hears: [inesTone, teoTone, raeTone],
								silent: [],
							},
							{
								page: pageRae,
								hears: [inesTone, teoTone, bramTone],
								silent: [],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("a spectator listening to a conversation hears its members and is never heard by them", async ({
					browser,
				}) => {
					test.setTimeout(75_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Spectator Listen ${mode}`,
						["Ines", "Teo"],
						{ spectatorName: "Sora" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageSora = pageOf(table, "Sora");
						const pages = [pageInes, pageTeo, pageSora];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const soraTone = toneOf(table, "Sora");
						const ids = await readPeerIds(table, ["Ines", "Teo", "Sora"]);

						await startConversation(
							pageInes,
							"Ines",
							pageTeo,
							"Teo",
							2,
						);
						const row = conversationRow(pageSora, ["Ines", "Teo"]);
						await expect(row).toBeVisible();
						await row.click();
						await expect(row).toHaveAttribute("data-listening", "true");

						await Promise.all([
							expectAllowedPeers(pageInes, [ids.Teo], [ids.Sora]),
							expectAllowedPeers(pageTeo, [ids.Ines], [ids.Sora]),
							expectAllowedPeers(pageSora, [ids.Ines, ids.Teo], []),
						]);
						await pageInes.waitForTimeout(300);
						clearFrames(table, pages);

						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageSora,
								hears: [inesTone, teoTone],
								silent: [],
							},
							{
								page: pageInes,
								hears: [teoTone],
								silent: [soraTone],
							},
							{
								page: pageTeo,
								hears: [inesTone],
								silent: [soraTone],
							},
						]);
						if (mode === "relayed") {
							expect(framesFrom(table, pageInes, [ids.Sora])).toEqual([]);
							expect(framesFrom(table, pageTeo, [ids.Sora])).toEqual([]);
						}
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("a spectator listening to a conversation keeps hearing it after a storyteller joins", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Spectator Keeps Listening ${mode}`,
						["Ines", "Teo"],
						{ spectatorName: "Sora", storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageTeo = pageOf(table, "Teo");
						const pageSora = pageOf(table, "Sora");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageTeo, pageSora, pageRae];
						const inesTone = toneOf(table, "Ines");
						const teoTone = toneOf(table, "Teo");
						const soraTone = toneOf(table, "Sora");
						const raeTone = toneOf(table, "Rae");
						const ids = await readPeerIds(table, [
							"Ines",
							"Teo",
							"Sora",
							"Rae",
						]);

						await startConversation(
							pageInes,
							"Ines",
							pageTeo,
							"Teo",
							2,
						);
						const row = conversationRow(pageSora, ["Ines", "Teo"]);
						await expect(row).toBeVisible();
						await row.click();
						await expect(row).toHaveAttribute("data-listening", "true");
						await Promise.all([
							expectAllowedPeers(
								pageSora,
								[ids.Ines, ids.Teo],
								[ids.Rae],
							),
							expectAllowedPeers(
								pageInes,
								[ids.Teo],
								[ids.Sora, ids.Rae],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines],
								[ids.Sora, ids.Rae],
							),
						]);

						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageSora,
								hears: [inesTone, teoTone],
								silent: [raeTone],
							},
							{
								page: pageInes,
								hears: [teoTone],
								silent: [soraTone, raeTone],
							},
							{
								page: pageTeo,
								hears: [inesTone],
								silent: [soraTone, raeTone],
							},
						]);

						const storytellerRow = conversationRow(pageRae, [
							"Ines",
							"Teo",
						]);
						await expect(storytellerRow).toBeVisible();
						await storytellerRow.click();
						for (const page of [pageInes, pageTeo, pageRae]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toBeVisible();
						}
						await expect(
							pageInes.getByTestId("conversation-overlay"),
						).toContainText("Rae");
						await expect(
							conversationRow(pageSora, ["Ines", "Teo", "Rae"]),
						).toHaveAttribute("data-listening", "true");
						await Promise.all([
							expectAllowedPeers(
								pageSora,
								[ids.Ines, ids.Teo, ids.Rae],
								[],
							),
							expectAllowedPeers(
								pageInes,
								[ids.Teo, ids.Rae],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageTeo,
								[ids.Ines, ids.Rae],
								[ids.Sora],
							),
							expectAllowedPeers(
								pageRae,
								[ids.Ines, ids.Teo],
								[ids.Sora],
							),
						]);
						await pageRae.waitForTimeout(300);
						await resetHeardAll(pages);
						await expectAudio([
							{
								page: pageSora,
								hears: [inesTone, teoTone, raeTone],
								silent: [],
							},
							{
								page: pageInes,
								hears: [teoTone, raeTone],
								silent: [soraTone],
							},
							{
								page: pageTeo,
								hears: [inesTone, raeTone],
								silent: [soraTone],
							},
							{
								page: pageRae,
								hears: [inesTone, teoTone],
								silent: [soraTone],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("a spectator sees a storyteller chat in the Voice list, can listen to it and hears both sides", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Spectator Storyteller Chat ${mode}`,
						["Ines"],
						{ spectatorName: "Sora", storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageSora = pageOf(table, "Sora");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageSora, pageRae];
						const inesTone = toneOf(table, "Ines");
						const raeTone = toneOf(table, "Rae");
						const ids = await readPeerIds(table, ["Ines", "Sora", "Rae"]);

						await requestStorytellerChat(pageInes, "Rae");
						await acceptRequest(pageRae, "Ines");
						for (const page of [pageInes, pageRae]) {
							await expect(
								page.getByTestId("conversation-overlay"),
							).toBeVisible();
						}
						const row = conversationRow(pageSora, ["Rae", "Ines"]);
						await expect(row).toBeVisible();
						await row.click();
						await expect(row).toHaveAttribute("data-listening", "true");
						await Promise.all([
							expectAllowedPeers(pageSora, [ids.Ines, ids.Rae], []),
							expectAllowedPeers(pageInes, [ids.Rae], [ids.Sora]),
							expectAllowedPeers(pageRae, [ids.Ines], [ids.Sora]),
						]);
						await pageInes.waitForTimeout(300);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageSora,
								hears: [inesTone, raeTone],
								silent: [],
							},
						]);
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});

				test("the storyteller and the player in that chat never hear the spectator and never see them listed", async ({
					browser,
				}) => {
					test.setTimeout(90_000);
					const table = await openAudioTable(
						browser,
						mode,
						`Storyteller Chat Spectator Invisible ${mode}`,
						["Ines"],
						{ spectatorName: "Sora", storytellerName: "Rae" },
					);
					try {
						const pageInes = pageOf(table, "Ines");
						const pageSora = pageOf(table, "Sora");
						const pageRae = pageOf(table, "Rae");
						const pages = [pageInes, pageSora, pageRae];
						const inesTone = toneOf(table, "Ines");
						const raeTone = toneOf(table, "Rae");
						const soraTone = toneOf(table, "Sora");
						const ids = await readPeerIds(table, ["Ines", "Sora", "Rae"]);

						await requestStorytellerChat(pageInes, "Rae");
						await expect(
							requestCard(pageRae, "incoming", "Ines"),
						).toBeVisible();
						await acceptRequest(pageRae, "Ines");
						for (const page of [pageInes, pageRae]) {
							const overlay = page.getByTestId("conversation-overlay");
							await expect(overlay).toBeVisible();
							await expect(
								overlay.locator('[data-testid="conversation-member"]'),
							).toHaveCount(2);
							await expect(memberSquare(page, "Sora")).toHaveCount(0);
							await expect(
								conversationRow(page, ["Rae", "Ines"]),
							).not.toContainText("Sora");
							await expect(
								page.getByTestId("voice-panel"),
							).not.toContainText("Sora");
						}
						const row = conversationRow(pageSora, ["Rae", "Ines"]);
						await expect(row).toBeVisible();
						await row.click();
						await expect(row).toHaveAttribute("data-listening", "true");
						await expect(
							pageSora.getByTestId("conversation-overlay"),
						).toHaveCount(0);
						await expect(
							pageSora.getByTestId("voice-panel"),
						).not.toContainText("Sora");

						await Promise.all([
							expectAllowedPeers(pageInes, [ids.Rae], [ids.Sora]),
							expectAllowedPeers(pageRae, [ids.Ines], [ids.Sora]),
							expectAllowedPeers(pageSora, [ids.Ines, ids.Rae], []),
						]);
						await pageInes.waitForTimeout(300);
						clearFrames(table, pages);
						await resetHeardAll(pages);
						await setTones(pages, true);
						await expectAudio([
							{
								page: pageInes,
								hears: [raeTone],
								silent: [soraTone],
							},
							{
								page: pageRae,
								hears: [inesTone],
								silent: [soraTone],
							},
							{
								page: pageSora,
								hears: [inesTone, raeTone],
								silent: [],
							},
						]);
						if (mode === "relayed") {
							expect(framesFrom(table, pageInes, [ids.Sora])).toEqual([]);
							expect(framesFrom(table, pageRae, [ids.Sora])).toEqual([]);
						}
						await setTones(pages, false);
						expect(table.errors).toEqual([]);
					} finally {
						await table.close();
					}
				});
			}
		});
	}
});