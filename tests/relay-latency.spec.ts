import {
	type Browser,
	chromium,
	expect,
	type Page,
	test,
	webkit,
} from "@playwright/test";
import { patchBrowserNewContexts } from "./helpers/fake-mic.js";
import { startHost } from "./helpers/host.js";
import { webkitLaunchOptions } from "./helpers/launch.js";

test.use({ launchOptions: webkitLaunchOptions });

const chromiumLaunchArgs = [
	"--use-fake-device-for-media-stream",
	"--use-fake-ui-for-media-stream",
	"--autoplay-policy=no-user-gesture-required",
	"--mute-audio",
];

async function launchChromium(): Promise<Browser> {
	const browser = await chromium.launch({ args: chromiumLaunchArgs });
	patchBrowserNewContexts(browser);
	return browser;
}

type PeerDiagnostics = {
	peerId: string;
	relayed: boolean;
	codec: string;
	bytesSent: number;
	bytesReceived: number;
	packetsSent: number;
	packetsReceived: number;
	totalAudioEnergy: number;
	audioLevel: number;
	codecs: string[];
	playbackBufferMs?: number;
	framesDropped?: number;
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	peers: PeerDiagnostics[];
};

type SentFrame = {
	t: number;
	codec: string;
	sampleRate: number;
	byteLength: number;
};

type CaptureSpy = {
	frames: SentFrame[];
	workletNodes: number;
	scriptProcessors: number;
};

type PlaybackSpy = {
	sources: Array<{ energy: number; sampleRate: number }>;
	bufferMs: number;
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

async function joinAndClaimSeat(
	page: Page,
	joinUrl: string,
	name: string,
	seatNumber: number,
): Promise<void> {
	await page.goto(joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await expect(seat).toBeVisible();
	await expect(async () => {
		if ((await seat.getAttribute("data-occupied")) === "true") return;
		await seat.getByRole("button").click();
		await expect(seat).toHaveAttribute("data-occupied", "true", {
			timeout: 2_000,
		});
	}).toPass({ timeout: 10_000 });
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

function disableWebCodecsScript(): void {
	const g = window as unknown as Record<string, unknown>;
	delete g.AudioEncoder;
	delete g.AudioDecoder;
	delete g.EncodedAudioChunk;
	delete g.AudioData;
}

function disableAudioWorkletScript(): void {
	const g = window as unknown as Record<string, unknown>;
	delete g.AudioWorkletNode;
	delete g.AudioWorkletProcessor;
	const BaseProto = (
		window as unknown as { BaseAudioContext?: { prototype: object } }
	).BaseAudioContext?.prototype;
	if (BaseProto) {
		try {
			Object.defineProperty(BaseProto, "audioWorklet", {
				configurable: true,
				get: () => undefined,
			});
		} catch {
			// Fall back to the deleted AudioWorkletNode global.
		}
	}
}

function spyCaptureScript(): void {
	const g = window as unknown as {
		__sentAudio?: SentFrame[];
		__workletNodeCount?: number;
		__scriptProcessorCount?: number;
	};
	g.__sentAudio = [];
	g.__workletNodeCount = 0;
	g.__scriptProcessorCount = 0;
	const origSend = WebSocket.prototype.send;
	WebSocket.prototype.send = function (
		this: WebSocket,
		data: Parameters<WebSocket["send"]>[0],
	) {
		if (typeof data === "string") {
			try {
				const message = JSON.parse(data) as {
					type?: unknown;
					codec?: unknown;
					sampleRate?: unknown;
					data?: unknown;
				};
				if (message.type === "comms_audio" && typeof message.data === "string") {
					let byteLength = 0;
					try {
						byteLength = atob(message.data).length;
					} catch {
						byteLength = 0;
					}
					g.__sentAudio?.push({
						t: performance.now(),
						codec: typeof message.codec === "string" ? message.codec : "",
						sampleRate:
							typeof message.sampleRate === "number" ? message.sampleRate : 0,
						byteLength,
					});
				}
			} catch {
				// Ignore non-JSON messages.
			}
		}
		return origSend.call(this, data);
	};
	const NativeWorkletNode = (
		window as unknown as { AudioWorkletNode?: new (...args: unknown[]) => unknown }
	).AudioWorkletNode;
	if (typeof NativeWorkletNode === "function") {
		const WrappedNode = function (
			this: unknown,
			...args: unknown[]
		): unknown {
			g.__workletNodeCount = (g.__workletNodeCount ?? 0) + 1;
			return new NativeWorkletNode(...args);
		};
		WrappedNode.prototype = NativeWorkletNode.prototype;
		Object.setPrototypeOf(WrappedNode, NativeWorkletNode);
		(window as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode =
			WrappedNode;
	}
	const NativeContext = window.AudioContext;
	if (typeof NativeContext === "function") {
		const WrappedContext = function (
			this: unknown,
			...args: ConstructorParameters<typeof AudioContext>
		) {
			const ctx = new NativeContext(...args);
			const createScriptProcessor = ctx.createScriptProcessor.bind(ctx);
			ctx.createScriptProcessor = ((
				...scArgs: Parameters<typeof createScriptProcessor>
			) => {
				g.__scriptProcessorCount = (g.__scriptProcessorCount ?? 0) + 1;
				return createScriptProcessor(...scArgs);
			}) as typeof ctx.createScriptProcessor;
			return ctx;
		};
		WrappedContext.prototype = NativeContext.prototype;
		Object.setPrototypeOf(WrappedContext, NativeContext);
		window.AudioContext = WrappedContext as unknown as typeof AudioContext;
	}
}

function playbackSpyScript(): void {
	const g = window as unknown as {
		__playbackSpy?: {
			sources: Array<{ energy: number; sampleRate: number }>;
		};
		__playbackContext?: AudioContext;
		__scheduledEnd?: number;
	};
	g.__playbackSpy = { sources: [] };
	g.__scheduledEnd = 0;
	const Native = window.AudioContext;
	if (typeof Native !== "function") return;
	const Wrapped = function (
		this: unknown,
		...args: ConstructorParameters<typeof AudioContext>
	) {
		const ctx = new Native(...args);
		g.__playbackContext = ctx;
		const createBufferSource = ctx.createBufferSource.bind(ctx);
		ctx.createBufferSource = () => {
			const source = createBufferSource();
			const start = source.start.bind(source);
			source.start = (
				...startArgs: Parameters<AudioBufferSourceNode["start"]>
			) => {
				const buffer = source.buffer;
				let energy = 0;
				if (buffer) {
					const data = buffer.getChannelData(0);
					let sum = 0;
					for (let i = 0; i < data.length; i += 1) {
						sum += data[i] * data[i];
					}
					energy = Math.sqrt(sum / Math.max(1, data.length));
				}
				const when =
					typeof startArgs[0] === "number" ? startArgs[0] : ctx.currentTime;
				const end = Math.max(when, ctx.currentTime) + (buffer?.duration ?? 0);
				g.__scheduledEnd = Math.max(g.__scheduledEnd ?? 0, end);
				g.__playbackSpy?.sources.push({
					energy,
					sampleRate: buffer?.sampleRate ?? 0,
				});
				return start(...startArgs);
			};
			const connect = source.connect.bind(source);
			source.connect = ((
				destination: AudioNode,
				...rest: unknown[]
			) => {
				if (destination === ctx.destination) return destination;
				return (connect as (...args: unknown[]) => AudioNode)(
					destination,
					...rest,
				);
			}) as AudioBufferSourceNode["connect"];
			return source;
		};
		return ctx;
	};
	Wrapped.prototype = Native.prototype;
	Object.setPrototypeOf(Wrapped, Native);
	window.AudioContext = Wrapped as unknown as typeof AudioContext;
}

function wsStallScript(): void {
	const g = window as unknown as {
		__stallRelay?: (ms: number) => Promise<void>;
	};
	const NativeWS = window.WebSocket;
	let active: ((ms: number) => Promise<void>) | null = null;
	const WrappedWS = function (
		this: unknown,
		url: string | URL,
		protocols?: string | string[],
	) {
		const ws =
			protocols === undefined
				? new NativeWS(url)
				: new NativeWS(url, protocols);
		let handler:
			| ((this: WebSocket, event: MessageEvent) => unknown)
			| null = null;
		const queue: string[] = [];
		let stallUntil = 0;
		let flushTimer: number | null = null;
		const flush = () => {
			flushTimer = null;
			while (queue.length > 0) {
				const data = queue.shift() as string;
				handler?.call(ws, new MessageEvent("message", { data }));
			}
		};
		Object.defineProperty(ws, "onmessage", {
			configurable: true,
			get: () => handler,
			set: (value: ((this: WebSocket, event: MessageEvent) => unknown) | null) => {
				handler = value;
			},
		});
		ws.addEventListener("message", (event) => {
			const raw = String(event.data);
			let isAudio = false;
			try {
				const parsed = JSON.parse(raw) as { type?: unknown };
				isAudio = parsed.type === "comms_audio";
			} catch {
				isAudio = false;
			}
			const now = performance.now();
			if (isAudio && now < stallUntil) {
				queue.push(raw);
				if (flushTimer === null) {
					flushTimer = window.setTimeout(
						flush,
						Math.max(0, stallUntil - now),
					);
				}
				return;
			}
			handler?.call(ws, event);
		});
		active = (ms: number) =>
			new Promise<void>((resolveStall) => {
				stallUntil = performance.now() + ms;
				window.setTimeout(() => {
					stallUntil = 0;
					flush();
					resolveStall();
				}, ms);
			});
		return ws;
	};
	WrappedWS.prototype = NativeWS.prototype;
	Object.setPrototypeOf(WrappedWS, NativeWS);
	window.WebSocket = WrappedWS as unknown as typeof WebSocket;
	g.__stallRelay = (ms: number) =>
		active ? active(ms) : Promise.resolve();
}

function spyAudioContextArgsScript(): void {
	const g = window as unknown as { __audioContextArgs?: unknown[][] };
	g.__audioContextArgs = [];
	for (const name of ["AudioContext", "webkitAudioContext"]) {
		const Native = (window as unknown as Record<string, unknown>)[name];
		if (typeof Native !== "function") continue;
		const Wrapped = function (this: unknown, ...args: unknown[]) {
			g.__audioContextArgs?.push(args);
			return new (Native as new (...a: unknown[]) => unknown)(...args);
		};
		Wrapped.prototype = (Native as { prototype: unknown }).prototype;
		Object.setPrototypeOf(Wrapped, Native);
		(window as unknown as Record<string, unknown>)[name] = Wrapped;
	}
}

async function readCaptureSpy(page: Page): Promise<CaptureSpy> {
	return page.evaluate(() => {
		const g = window as unknown as {
			__sentAudio?: SentFrame[];
			__workletNodeCount?: number;
			__scriptProcessorCount?: number;
		};
		return {
			frames: [...(g.__sentAudio ?? [])],
			workletNodes: g.__workletNodeCount ?? 0,
			scriptProcessors: g.__scriptProcessorCount ?? 0,
		};
	});
}

async function readPlaybackSpy(page: Page): Promise<PlaybackSpy> {
	return page.evaluate(() => {
		const g = window as unknown as {
			__playbackSpy?: {
				sources: Array<{ energy: number; sampleRate: number }>;
			};
			__playbackContext?: AudioContext;
			__scheduledEnd?: number;
		};
		const sources = g.__playbackSpy?.sources ?? [];
		const ctx = g.__playbackContext;
		const bufferMs =
			ctx && typeof g.__scheduledEnd === "number"
				? Math.max(0, (g.__scheduledEnd - ctx.currentTime) * 1000)
				: 0;
		return { sources: [...sources], bufferMs };
	});
}

function cadenceStats(frames: SentFrame[]): {
	count: number;
	medianGap: number;
	maxGap: number;
	bursts: number;
} {
	const gaps: number[] = [];
	for (let i = 1; i < frames.length; i += 1) {
		gaps.push((frames[i]?.t ?? 0) - (frames[i - 1]?.t ?? 0));
	}
	const sorted = [...gaps].sort((a, b) => a - b);
	return {
		count: frames.length,
		medianGap: sorted[Math.floor(sorted.length / 2)] ?? 0,
		maxGap: Math.max(...gaps),
		bursts: gaps.filter((gap) => gap < 5).length,
	};
}

async function waitForRelayedAudio(
	page: Page,
	expectedCodec: "opus" | "pcm16" | "either",
): Promise<PeerDiagnostics> {
	let found: PeerDiagnostics | null = null;
	await expect
		.poll(
			async () => {
				const diag = await readCommsDiagnostics(page);
				const peer = diag.peers[0];
				if (!peer?.relayed) return false;
				const codecMatches =
					expectedCodec === "either" ||
					peer.codec.toLowerCase().includes(expectedCodec);
				if (
					!codecMatches ||
					peer.packetsSent < 5 ||
					peer.packetsReceived < 5 ||
					peer.bytesSent <= 0 ||
					peer.bytesReceived <= 0
				) {
					return false;
				}
				found = peer;
				return true;
			},
			{ timeout: 25_000 },
		)
		.toBe(true);
	if (!found) throw new Error("Relayed peer diagnostics not found");
	return found;
}

// Frame-gap limits only hold when nothing else loads the machine.
test.describe.configure({ lock: "-exclusive-" });

test.describe("relay latency", () => {
	test("capture with a fake mic sends one 20 ms Opus frame at a time using AudioWorklet with no bursts", async () => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Relay Opus Capture Hall", seats: 6 });
		const browser = await launchChromium();
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			for (const context of [contextA, contextB]) {
				await context.addInitScript(forceIceFailureScript);
				await context.addInitScript(spyCaptureScript);
			}
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const page of [pageA, pageB]) {
				page.on("pageerror", (error) => errors.push(error.message));
				page.on("console", (message) => {
					if (message.type() === "error") errors.push(message.text());
				});
			}

			await joinAndClaimSeat(pageA, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);
			await waitForRelayedAudio(pageA, "opus");
			await waitForRelayedAudio(pageB, "opus");

			await pageA.evaluate(() => {
				(window as unknown as { __sentAudio?: SentFrame[] }).__sentAudio = [];
			});
			await expect
				.poll(async () => (await readCaptureSpy(pageA)).frames.length, {
					timeout: 20_000,
					intervals: [50],
				})
				.toBeGreaterThanOrEqual(60);
			const spy = await readCaptureSpy(pageA);
			const frames = spy.frames;
			const stats = cadenceStats(frames);

			expect(stats.count).toBeGreaterThanOrEqual(35);
			expect(stats.count).toBeLessThanOrEqual(85);
			expect(stats.medianGap).toBeGreaterThanOrEqual(10);
			expect(stats.medianGap).toBeLessThanOrEqual(35);
			expect(stats.bursts).toBeLessThanOrEqual(1);
			expect(stats.maxGap).toBeLessThan(500);
			expect(
				frames.every((frame) => frame.codec === "opus" && frame.sampleRate === 48000),
			).toBe(true);
			expect(spy.workletNodes).toBeGreaterThan(0);
			expect(spy.scriptProcessors).toBe(0);
			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await browser.close();
			await host.stop();
		}
	});

	test("capture with a fake mic sends one 20 ms PCM16 frame at a time when WebCodecs is unavailable, with no bursts", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay PCM16 Capture Hall",
			seats: 6,
		});
		const browser = await launchChromium();
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			for (const context of [contextA, contextB]) {
				await context.addInitScript(forceIceFailureScript);
				await context.addInitScript(disableWebCodecsScript);
				await context.addInitScript(spyCaptureScript);
			}
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const page of [pageA, pageB]) {
				page.on("pageerror", (error) => errors.push(error.message));
				page.on("console", (message) => {
					if (message.type() === "error") errors.push(message.text());
				});
			}

			await joinAndClaimSeat(pageA, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);
			await waitForRelayedAudio(pageA, "pcm16");
			await waitForRelayedAudio(pageB, "pcm16");

			await pageA.evaluate(() => {
				(window as unknown as { __sentAudio?: SentFrame[] }).__sentAudio = [];
			});
			await expect
				.poll(async () => (await readCaptureSpy(pageA)).frames.length, {
					timeout: 20_000,
					intervals: [50],
				})
				.toBeGreaterThanOrEqual(60);
			const spy = await readCaptureSpy(pageA);
			const frames = spy.frames;
			const stats = cadenceStats(frames);

			expect(stats.count).toBeGreaterThanOrEqual(35);
			expect(stats.count).toBeLessThanOrEqual(85);
			expect(stats.medianGap).toBeGreaterThanOrEqual(10);
			expect(stats.medianGap).toBeLessThanOrEqual(35);
			expect(stats.bursts).toBeLessThanOrEqual(1);
			expect(stats.maxGap).toBeLessThan(500);
			expect(
				frames.every(
					(frame) =>
						frame.codec === "pcm16" &&
						frame.sampleRate === 16000 &&
						frame.byteLength >= 600 &&
						frame.byteLength <= 700,
				),
			).toBe(true);
			expect(spy.workletNodes).toBeGreaterThan(0);
			expect(spy.scriptProcessors).toBe(0);
			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await browser.close();
			await host.stop();
		}
	});

	test("capture falls back to ScriptProcessor where AudioWorklet is missing and still relays non-silent audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay ScriptProcessor Fallback Hall",
			seats: 6,
		});
		const browser = await launchChromium();
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			for (const context of [contextA, contextB]) {
				await context.addInitScript(forceIceFailureScript);
				await context.addInitScript(disableAudioWorkletScript);
				await context.addInitScript(spyCaptureScript);
				await context.addInitScript(playbackSpyScript);
			}
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const page of [pageA, pageB]) {
				page.on("pageerror", (error) => errors.push(error.message));
				page.on("console", (message) => {
					if (message.type() === "error") errors.push(message.text());
				});
			}

			await joinAndClaimSeat(pageA, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);
			await waitForRelayedAudio(pageA, "either");
			await waitForRelayedAudio(pageB, "either");

			await expect
				.poll(
					async () => (await readCaptureSpy(pageA)).scriptProcessors,
					{ timeout: 10_000 },
				)
				.toBeGreaterThan(0);
			await expect
				.poll(
					async () => {
						const spy = await readPlaybackSpy(pageB);
						return (
							spy.sources.length > 0 &&
							spy.sources.some((source) => source.energy > 0.001)
						);
					},
					{ timeout: 10_000 },
				)
				.toBe(true);
			const diag = await readCommsDiagnostics(pageB);
			expect(diag.peers[0]?.totalAudioEnergy ?? 0).toBeGreaterThan(0);
			expect(diag.peers[0]?.audioLevel ?? 0).toBeGreaterThan(0.001);
			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await browser.close();
			await host.stop();
		}
	});

	test("after a simulated 500 ms network stall the playback buffer returns under 150 ms within two seconds and ?debug shows buffer and dropped frames", async () => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Relay Stall Hall", seats: 6 });
		const browser = await launchChromium();
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			for (const context of [contextA, contextB]) {
				await context.addInitScript(forceIceFailureScript);
				await context.addInitScript(playbackSpyScript);
			}
			await contextB.addInitScript(wsStallScript);
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const page of [pageA, pageB]) {
				page.on("pageerror", (error) => errors.push(error.message));
				page.on("console", (message) => {
					if (message.type() === "error") errors.push(message.text());
				});
			}

			await joinAndClaimSeat(pageA, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageB, `${host.joinUrl}?debug=1`, "Teo", 2);
			await waitForRelayedAudio(pageB, "either");

			const beforeDiag = await readCommsDiagnostics(pageB);
			const beforePeer = beforeDiag.peers[0];
			expect(beforePeer).toBeDefined();
			expect(typeof beforePeer?.playbackBufferMs).toBe("number");
			expect(typeof beforePeer?.framesDropped).toBe("number");
			const droppedBefore = beforePeer?.framesDropped ?? 0;

			await expect
				.poll(
					async () => {
						const diag = await readCommsDiagnostics(pageB);
						return diag.peers[0]?.playbackBufferMs ?? Number.NaN;
					},
					{ timeout: 5_000 },
				)
				.toBeLessThan(150);

			const returnedBufferMs = await pageB.evaluate(async () => {
				await (
					window as unknown as { __stallRelay: (ms: number) => Promise<void> }
				).__stallRelay(500);
				const api = (
					window as unknown as {
						__clockinghamComms?: {
							getDiagnostics: () => Promise<CommsDiagnostics>;
						};
					}
				).__clockinghamComms;
				const start = performance.now();
				let last: number | null = null;
				while (performance.now() - start <= 2_000) {
					const diagnostics = await api?.getDiagnostics();
					const peer = diagnostics?.peers[0];
					if (peer && typeof peer.playbackBufferMs === "number") {
						last = peer.playbackBufferMs;
						if (peer.playbackBufferMs < 150) return peer.playbackBufferMs;
					}
					await new Promise((resolve) =>
						window.setTimeout(resolve, 25),
					);
				}
				return last;
			});
			expect(returnedBufferMs).not.toBeNull();
			expect(returnedBufferMs).toBeLessThan(150);

			await expect
				.poll(
					async () => {
						const diag = await readCommsDiagnostics(pageB);
						return diag.peers[0]?.framesDropped ?? -1;
					},
					{ timeout: 2_000 },
				)
				.toBeGreaterThan(droppedBefore);

			const spy = await readPlaybackSpy(pageB);
			expect(spy.bufferMs).toBeLessThan(150);

			const row = pageB.getByTestId("diagnostics-peer").first();
			await expect
				.poll(
					async () => {
						const data = await row.evaluate((node) => ({
							buffer: node.getAttribute("data-playback-buffer-ms"),
							dropped: node.getAttribute("data-frames-dropped"),
							text: node.textContent ?? "",
						}));
						return (
							data.buffer !== null &&
							Number.isFinite(Number(data.buffer)) &&
							data.dropped !== null &&
							Number(data.dropped) > droppedBefore &&
							/buffer\s+\d+(?:\.\d+)?\s*ms/i.test(data.text) &&
							/dropped\s+\d+/i.test(data.text)
						);
					},
					{ timeout: 5_000 },
				)
				.toBe(true);
			const debugRow = await row.evaluate((node) => ({
				buffer: node.getAttribute("data-playback-buffer-ms"),
				dropped: node.getAttribute("data-frames-dropped"),
			}));
			expect(Number(debugRow.buffer)).toBeGreaterThanOrEqual(0);
			expect(Number(debugRow.buffer)).toBeLessThan(150);
			expect(Number(debugRow.dropped)).toBeGreaterThan(droppedBefore);
			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await browser.close();
			await host.stop();
		}
	});

	test("creates the audio context with latencyHint interactive", async () => {
		const host = await startHost({ name: "Relay Latency Hint Hall", seats: 6 });
		const browser = await launchChromium();
		const context = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			await context.addInitScript(spyAudioContextArgsScript);
			const page = await context.newPage();
			await joinAndClaimSeat(page, host.joinUrl, "Ines", 1);
			await expect
				.poll(
					async () =>
						page.evaluate(
							() =>
								(
									window as unknown as { __audioContextArgs?: unknown[][] }
								).__audioContextArgs?.length ?? 0,
						),
					{ timeout: 10_000 },
				)
				.toBeGreaterThan(0);
			const args = await page.evaluate(
				() =>
					(
						window as unknown as { __audioContextArgs?: unknown[][] }
					).__audioContextArgs ?? [],
			);
			const options = args[0]?.[0] as { latencyHint?: string } | undefined;
			expect(options?.latencyHint).toBe("interactive");
		} finally {
			await context.close();
			await browser.close();
			await host.stop();
		}
	});

	test("relayed audio still arrives non-silent in Chromium and WebKit", async () => {
		test.setTimeout(60_000);
		const host = await startHost({
			name: "Relay Chromium WebKit Hall",
			seats: 6,
			extraArgs: [
				"--test-fail-pair",
				"Ines,Teo",
				"--test-fail-pair",
				"Nora,Bram",
			],
		});
		const chromiumBrowser = await launchChromium();
		const webkitNoraBrowser = await webkit.launch();
		patchBrowserNewContexts(webkitNoraBrowser);
		const webkitBramBrowser = await webkit.launch();
		patchBrowserNewContexts(webkitBramBrowser);
		const chromiumInes = await chromiumBrowser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const chromiumTeo = await chromiumBrowser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const webkitNora = await webkitNoraBrowser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const webkitBram = await webkitBramBrowser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			for (const context of [
				chromiumInes,
				chromiumTeo,
				webkitNora,
				webkitBram,
			]) {
				await context.addInitScript(playbackSpyScript);
			}
			const pages = await Promise.all([
				chromiumInes.newPage(),
				chromiumTeo.newPage(),
				webkitNora.newPage(),
				webkitBram.newPage(),
			]);
			const [ines, teo, nora, bram] = pages as [Page, Page, Page, Page];
			const errors: string[] = [];
			for (const page of pages) {
				page.on("pageerror", (error) => errors.push(error.message));
				page.on("console", (message) => {
					if (message.type() === "error") errors.push(message.text());
				});
			}

			await joinAndClaimSeat(ines, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(teo, host.joinUrl, "Teo", 2);
			await joinAndClaimSeat(nora, host.joinUrl, "Nora", 3);
			await joinAndClaimSeat(bram, host.joinUrl, "Bram", 4);

			for (const [listener, sender] of [
				[teo, ines],
				[bram, nora],
			] as const) {
				await expect
					.poll(
						async () => {
							const [listenerDiag, senderDiag] = await Promise.all([
								readCommsDiagnostics(listener),
								readCommsDiagnostics(sender),
							]);
							const senderPeer = senderDiag.peers.find(
								(peer) => peer.peerId === listenerDiag.peerId,
							);
							const listenerPeer = listenerDiag.peers.find(
								(peer) => peer.peerId === senderDiag.peerId,
							);
							return (
								listenerPeer?.relayed === true &&
								senderPeer?.relayed === true &&
								listenerPeer.packetsReceived > 0 &&
								listenerPeer.totalAudioEnergy > 0 &&
								listenerPeer.audioLevel > 0.001
							);
						},
						{ timeout: 30_000 },
					)
					.toBe(true);
				await expect
					.poll(
						async () => {
							const spy = await readPlaybackSpy(listener);
							return (
								spy.sources.length > 0 &&
								spy.sources.some((source) => source.energy > 0.001)
							);
						},
						{ timeout: 10_000 },
					)
					.toBe(true);
			}
			expect(errors).toEqual([]);
		} finally {
			await chromiumInes.close();
			await chromiumTeo.close();
			await webkitNora.close();
			await webkitBram.close();
			await webkitNoraBrowser.close();
			await webkitBramBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});
});
