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
	requestChatWithEnter,
	requestStorytellerChat,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";

const AUDIBLE_THRESHOLD = 0.01;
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
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	peers: PeerDiagnostics[];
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

// Replaces the browser microphone with a controllable oscillator so tests can
// switch between a tone and true silence without touching mute.
function installFakeMicTone(): void {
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
		oscillator.frequency.value = 440;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const destination = ctx.createMediaStreamDestination();
		oscillator.connect(gain);
		gain.connect(destination);
		oscillator.start();
		holder.__setFakeMicTone = (on: boolean) => {
			gain.gain.value = on ? 0.4 : 0;
		};
		return destination.stream;
	};
}

// Measures what a page actually plays: relayed audio is scheduled as buffer
// sources, and direct audio plays through remote <audio> elements.
function installAudioOutputProbe(): void {
	const holder = window as unknown as {
		__audioProbe?: { heard: number[]; reset: () => void };
		__audioProbeContext?: AudioContext;
	};
	const state = { heard: [] as number[], reset: () => { state.heard.length = 0; } };
	holder.__audioProbe = state;
	const taps = new WeakMap<
		MediaStream,
		{ analyser: AnalyserNode; data: Float32Array<ArrayBuffer> }
	>();

	const NativeContext = window.AudioContext;
	if (typeof NativeContext === "function") {
		const Wrapped = function (
			this: unknown,
			...args: ConstructorParameters<typeof AudioContext>
		) {
			const ctx = new NativeContext(...args);
			const createBufferSource = ctx.createBufferSource.bind(ctx);
			ctx.createBufferSource = () => {
				const source = createBufferSource();
				const start = source.start.bind(source);
				source.start = (
					...startArgs: Parameters<AudioBufferSourceNode["start"]>
				) => {
					const buffer = source.buffer;
					if (buffer) {
						const data = buffer.getChannelData(0);
						let sum = 0;
						for (let i = 0; i < data.length; i += 1) {
							const sample = data[i] ?? 0;
							sum += sample * sample;
						}
						const energy = Math.sqrt(sum / Math.max(1, data.length));
						if (energy > 0) state.heard.push(energy);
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
					analyser.fftSize = 512;
					const sink = ctx.createGain();
					sink.gain.value = 0;
					source.connect(analyser);
					analyser.connect(sink);
					sink.connect(ctx.destination);
					tap = {
						analyser,
						data: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
					};
					taps.set(stream, tap);
				} catch {
					continue;
				}
			}
			if (audio.muted || audio.paused) continue;
			tap.analyser.getFloatTimeDomainData(tap.data);
			let sum = 0;
			for (let i = 0; i < tap.data.length; i += 1) {
				const value = tap.data[i] ?? 0;
				sum += value * value;
			}
			const rms = Math.sqrt(sum / tap.data.length);
			if (rms > 0) state.heard.push(rms);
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

async function resetHeard(page: Page): Promise<void> {
	await page.evaluate(() => {
		(
			window as unknown as {
				__audioProbe?: { reset: () => void };
			}
		).__audioProbe?.reset();
	});
}

async function maxHeard(page: Page): Promise<number> {
	const heard = await page.evaluate(() => {
		const probe = (
			window as unknown as { __audioProbe?: { heard: number[] } }
		).__audioProbe;
		return probe ? [...probe.heard] : [];
	});
	let max = 0;
	for (const value of heard) {
		if (value > max) max = value;
	}
	return max;
}

async function waitUntilHeard(page: Page): Promise<void> {
	await expect
		.poll(() => maxHeard(page), { timeout: 5_000 })
		.toBeGreaterThan(AUDIBLE_THRESHOLD);
}

async function expectNeverHeard(page: Page, ms: number): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < ms) {
		expect(await maxHeard(page)).toBeLessThan(AUDIBLE_THRESHOLD);
		await page.waitForTimeout(100);
	}
	expect(await maxHeard(page)).toBeLessThan(AUDIBLE_THRESHOLD);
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
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await seat.getByRole("button").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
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

async function waitForPair(
	pageA: Page,
	pageB: Page,
	mode: Mode,
): Promise<void> {
	for (const page of [pageA, pageB]) {
		await waitForPeers(page, 1, mode);
	}
}

async function joinStorytellerToken(host: RunningHost): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			}),
		},
	);
	expect(res.ok).toBe(true);
	const body = (await res.json()) as { token: string };
	return body.token;
}

async function unseatSeat(
	host: RunningHost,
	token: string,
	seatNumber: number,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/remove`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(res.ok).toBe(true);
}

type Pair = {
	host: RunningHost;
	pageInes: Page;
	pageTeo: Page;
	errors: string[];
	close: () => Promise<void>;
};

async function openPair(
	browser: Browser,
	mode: Mode,
	tableName: string,
): Promise<Pair> {
	const host = await startHost({ name: tableName, seats: 6 });
	const contexts: BrowserContext[] = [];
	try {
		for (let index = 0; index < 2; index += 1) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
				permissions: ["microphone"],
			});
			await context.addInitScript(installAudioOutputProbe);
			await context.addInitScript(installFakeMicTone);
			if (mode === "relayed") {
				await context.addInitScript(forceIceFailureScript);
			}
			contexts.push(context);
		}
		const [contextInes, contextTeo] = contexts;
		if (!contextInes || !contextTeo) throw new Error("contexts missing");
		const pageInes = await contextInes.newPage();
		const pageTeo = await contextTeo.newPage();
		const errors: string[] = [];
		for (const page of [pageInes, pageTeo]) {
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		}

		await joinWithMic(pageInes, host.joinUrl, "Ines");
		await joinWithMic(pageTeo, host.joinUrl, "Teo");
		await claimSeat(pageTeo, 2);
		await waitForPair(pageInes, pageTeo, mode);

		return {
			host,
			pageInes,
			pageTeo,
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
		{ tableId: host.tableId, token: body.token, displayName: name },
	);
	await page.goto(host.joinUrl);
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

type StorytellerTable = {
	host: RunningHost;
	pageStoryteller: Page;
	pagePlayer: Page;
	pageSpectator: Page;
	errors: string[];
	close: () => Promise<void>;
};

async function openStorytellerTable(
	browser: Browser,
	mode: Mode,
	tableName: string,
): Promise<StorytellerTable> {
	const host = await startHost({ name: tableName, seats: 6 });
	const contexts: BrowserContext[] = [];
	try {
		for (let index = 0; index < 3; index += 1) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
				permissions: ["microphone"],
			});
			await context.addInitScript(installAudioOutputProbe);
			await context.addInitScript(installFakeMicTone);
			if (mode === "relayed") {
				await context.addInitScript(forceIceFailureScript);
			}
			contexts.push(context);
		}
		const [contextStoryteller, contextPlayer, contextSpectator] = contexts;
		if (!contextStoryteller || !contextPlayer || !contextSpectator) {
			throw new Error("contexts missing");
		}
		const pageStoryteller = await contextStoryteller.newPage();
		const pagePlayer = await contextPlayer.newPage();
		const pageSpectator = await contextSpectator.newPage();
		const errors: string[] = [];
		for (const page of [pageStoryteller, pagePlayer, pageSpectator]) {
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		}

		await pageStoryteller.goto(host.hostUrl);
		await pageStoryteller.getByLabel(/display name/i).fill("Rae");
		await pageStoryteller
			.getByRole("button", { name: /join as storyteller/i })
			.click();
		await expect(pageStoryteller.getByTestId("join-screen")).toBeHidden();

		await joinWithMic(pagePlayer, host.joinUrl, "Ines");
		await claimSeat(pagePlayer, 1);

		await joinSpectatorWithMic(pageSpectator, host, "Teo");

		await Promise.all([
			waitForPeers(pageStoryteller, 2, mode),
			waitForPeers(pagePlayer, 2, mode),
			waitForPeers(pageSpectator, 2, mode),
		]);

		return {
			host,
			pageStoryteller,
			pagePlayer,
			pageSpectator,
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
		{ tableId: host.tableId, token: body.token, displayName: name },
	);
	await page.goto(host.joinUrl);
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function openConversationAudioTable(
	browser: Browser,
	mode: Mode,
	tableName: string,
	seatedNames: string[],
	spectatorName?: string,
	storytellerName?: string,
) {
	const host = await startHost({ name: tableName, seats: 6 });
	const contexts: BrowserContext[] = [];
	const pages: Page[] = [];
	const frames = new Map<Page, Array<Record<string, unknown>>>();
	const errors: string[] = [];
	try {
		const total =
			seatedNames.length +
			(spectatorName ? 1 : 0) +
			(storytellerName ? 1 : 0);
		for (let index = 0; index < total; index += 1) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
				permissions: ["microphone"],
			});
			await context.addInitScript(installAudioOutputProbe);
			await context.addInitScript(installFakeMicTone);
			if (mode === "relayed") {
				await context.addInitScript(forceIceFailureScript);
			}
			contexts.push(context);
			const page = await context.newPage();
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
			pages.push(page);
		}
		const seatedPages = pages.slice(0, seatedNames.length);
		for (let index = 0; index < seatedNames.length; index += 1) {
			const page = seatedPages[index];
			const name = seatedNames[index];
			if (!page || !name) throw new Error("page missing");
			await joinWithMic(page, host.joinUrl, name);
			await claimSeat(page, index + 1);
		}
		let nextPageIndex = seatedNames.length;
		const spectatorPage = spectatorName
			? (pages[nextPageIndex++] ?? null)
			: null;
		if (spectatorPage && spectatorName) {
			await joinSpectatorWithMic(spectatorPage, host, spectatorName);
		}
		const storytellerPage = storytellerName
			? (pages[nextPageIndex++] ?? null)
			: null;
		if (storytellerPage && storytellerName) {
			await joinStorytellerWithMic(storytellerPage, host, storytellerName);
		}
		for (const page of pages) {
			await waitForPeers(page, total - 1, mode);
		}
		return {
			host,
			seatedPages,
			spectatorPage,
			storytellerPage,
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

test.describe("seated-only audio", () => {
	for (const mode of ["direct", "relayed"] as const) {
		test.describe(`${mode} pairs`, () => {
			test("an unseated player's tone is never heard while they hear a seated player", async ({
				browser,
			}) => {
				test.setTimeout(45_000);
				const pair = await openPair(browser, mode, `Unseated ${mode}`);
				try {
					// Ines is unseated: her tone must never be played by seated Teo.
					await setFakeMicTone(pair.pageInes, true);
					await resetHeard(pair.pageTeo);
					await expectNeverHeard(pair.pageTeo, 1_500);
					await setFakeMicTone(pair.pageInes, false);
					await pair.pageInes.waitForTimeout(300);

					// The same unseated Ines still hears seated Teo's tone.
					await setFakeMicTone(pair.pageTeo, true);
					await resetHeard(pair.pageInes);
					await waitUntilHeard(pair.pageInes);
					await setFakeMicTone(pair.pageTeo, false);

					expect(pair.errors).toEqual([]);
				} finally {
					await pair.close();
				}
			});

			test("a person who joins without a seat is a spectator, becomes a player when picking a seat, and becomes a spectator again after leaving the seat", async ({
				browser,
			}) => {
				test.setTimeout(60_000);
				const pair = await openPair(browser, mode, `Seat Toggle ${mode}`);
				try {
					await setFakeMicTone(pair.pageInes, true);

					// Before picking a seat Ines is a spectator: Teo sees her in
					// the Users overlay as a spectator and does not hear her tone.
					await pair.pageTeo.keyboard.press("u");
					const overlay = pair.pageTeo.getByTestId("users-overlay");
					await expect(overlay).toBeVisible();
					await expect(
						overlay.getByTestId("users-group-spectators"),
					).toContainText("Ines");
					await expect(
						overlay.getByTestId("users-group-players"),
					).not.toContainText("Ines");
					await pair.pageTeo.keyboard.press("Escape");
					await expect(overlay).toBeHidden();
					await resetHeard(pair.pageTeo);
					await expectNeverHeard(pair.pageTeo, 1_500);

					// Taking a seat makes Ines a player and audible to Teo.
					await claimSeat(pair.pageInes, 1);
					await resetHeard(pair.pageTeo);
					await waitUntilHeard(pair.pageTeo);
					await pair.pageTeo.keyboard.press("u");
					await expect(overlay).toBeVisible();
					await expect(
						overlay.getByTestId("users-group-players"),
					).toContainText("Ines");
					await expect(
						overlay.getByTestId("users-group-spectators"),
					).not.toContainText("Ines");
					await pair.pageTeo.keyboard.press("Escape");
					await expect(overlay).toBeHidden();

					// Removing her seat makes her a spectator again mid-call: she
					// must go quiet on Teo's screen without a reload, with the
					// spectator rules applying.
					const storytellerToken = await joinStorytellerToken(pair.host);
					await unseatSeat(pair.host, storytellerToken, 1);
					await expect(
						pair.pageInes.getByText("Pick a seat", { exact: true }),
					).toBeVisible();
					await expect(
						pair.pageInes.getByTestId("topbar"),
					).toContainText(/watching/i);
					await expect(
						pair.pageInes.getByTestId("hand-card"),
					).toHaveCount(0);
					await expect(
						pair.pageInes.getByTestId("text-input"),
					).toHaveCount(0);
					await expect(
						pair.pageInes.locator(
							'[data-testid="text-tab"][data-tab="Spectators"]',
						),
					).toBeVisible();
					await pair.pageInes.waitForTimeout(1_000);
					await resetHeard(pair.pageTeo);
					await expectNeverHeard(pair.pageTeo, 1_500);
					await pair.pageTeo.keyboard.press("u");
					await expect(overlay).toBeVisible();
					await expect(
						overlay.getByTestId("users-group-spectators"),
					).toContainText("Ines");
					await expect(
						overlay.getByTestId("users-group-players"),
					).not.toContainText("Ines");
					await pair.pageTeo.keyboard.press("Escape");
					await expect(overlay).toBeHidden();

					// Taking another seat makes her a player and audible again.
					await claimSeat(pair.pageInes, 2);
					await resetHeard(pair.pageTeo);
					await waitUntilHeard(pair.pageTeo);
					await setFakeMicTone(pair.pageInes, false);

					expect(pair.errors).toEqual([]);
				} finally {
					await pair.close();
				}
			});

			test("a storyteller's tone is heard by a seated player and a spectator, seated players are heard by the storyteller, and a spectator's tone is heard by nobody", async ({
				browser,
			}) => {
				test.setTimeout(60_000);
				const table = await openStorytellerTable(
					browser,
					mode,
					`Storyteller ${mode}`,
				);
				try {
					// The storyteller's tone reaches the seated player and the spectator.
					await setFakeMicTone(table.pageStoryteller, true);
					await resetHeard(table.pagePlayer);
					await resetHeard(table.pageSpectator);
					await waitUntilHeard(table.pagePlayer);
					await waitUntilHeard(table.pageSpectator);
					await setFakeMicTone(table.pageStoryteller, false);
					await table.pageStoryteller.waitForTimeout(300);

					// The seated player's tone reaches the storyteller and the spectator.
					await resetHeard(table.pageSpectator);
					await setFakeMicTone(table.pagePlayer, true);
					await resetHeard(table.pageStoryteller);
					await waitUntilHeard(table.pageStoryteller);
					await waitUntilHeard(table.pageSpectator);
					await setFakeMicTone(table.pagePlayer, false);
					await table.pagePlayer.waitForTimeout(500);

					// The spectator's tone reaches nobody.
					await resetHeard(table.pagePlayer);
					await resetHeard(table.pageStoryteller);
					await setFakeMicTone(table.pageSpectator, true);
					await Promise.all([
						expectNeverHeard(table.pagePlayer, 1_500),
						expectNeverHeard(table.pageStoryteller, 1_500),
					]);
					await setFakeMicTone(table.pageSpectator, false);

					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});

			test("a private conversation's audio reaches only its members: a seated non-member receives no audio or packets", async ({
				browser,
			}) => {
				test.setTimeout(75_000);
				const table = await openConversationAudioTable(
					browser,
					mode,
					`Conversation Leak ${mode}`,
					["Ines", "Teo", "Juno"],
				);
				try {
					const [pageInes, pageTeo, pageJuno] = table.seatedPages;
					if (!pageInes || !pageTeo || !pageJuno) {
						throw new Error("pages missing");
					}
					await requestChatWithEnter(pageInes, 2);
					await expect(
						requestCard(pageTeo, "incoming", "Ines"),
					).toBeVisible();
					await acceptRequest(pageTeo, "Ines");
					await expect(
						pageInes.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expect(
						pageTeo.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expect(
						pageJuno.getByTestId("conversation-overlay"),
					).toHaveCount(0);

					// Communication policy: members hear each other only; the
					// non-member in the square is neither heard nor allowed to hear.
					await expect
						.poll(
							async () => {
								const [di, dt, dj] = await Promise.all([
									readCommsDiagnostics(pageInes),
									readCommsDiagnostics(pageTeo),
									readCommsDiagnostics(pageJuno),
								]);
								const inesId = di.peerId;
								const teoId = dt.peerId;
								if (!inesId || !teoId || !dj.peerId) return false;
								return (
									dj.peers.length === 2 &&
									dj.peers.every((peer) => peer.allowed === false) &&
									di.peers.every(
										(peer) => peer.allowed === (peer.peerId === teoId),
									) &&
									dt.peers.every(
										(peer) => peer.allowed === (peer.peerId === inesId),
									)
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					// Ignore any square audio frames from before the conversation.
					await pageJuno.waitForTimeout(150);
					(table.frames.get(pageJuno) ?? []).length = 0;

					// Ines's tone reaches Teo and never Juno.
					await setFakeMicTone(pageInes, true);
					await resetHeard(pageTeo);
					await waitUntilHeard(pageTeo);
					await resetHeard(pageJuno);
					await expectNeverHeard(pageJuno, 1_500);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);

					// Teo's tone reaches Ines and never Juno.
					await setFakeMicTone(pageTeo, true);
					await resetHeard(pageInes);
					await waitUntilHeard(pageInes);
					await resetHeard(pageJuno);
					await expectNeverHeard(pageJuno, 1_500);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);

					// Juno's tone reaches neither member.
					await setFakeMicTone(pageJuno, true);
					await resetHeard(pageInes);
					await resetHeard(pageTeo);
					await Promise.all([
						expectNeverHeard(pageInes, 1_200),
						expectNeverHeard(pageTeo, 1_200),
					]);
					await setFakeMicTone(pageJuno, false);

					expect(table.frames.get(pageJuno)).toEqual([]);
					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});

			test("a spectator listening to a conversation hears its members, is never heard, is not listed, and keeps listening when a storyteller joins", async ({
				browser,
			}) => {
				test.setTimeout(90_000);
				const table = await openConversationAudioTable(
					browser,
					mode,
					`Spectator Conversation ${mode}`,
					["Ines", "Teo"],
					"Sora",
					"Rae",
				);
				try {
					const [pageInes, pageTeo] = table.seatedPages;
					const pageSora = table.spectatorPage;
					const pageRae = table.storytellerPage;
					if (!pageInes || !pageTeo || !pageSora || !pageRae) {
						throw new Error("pages missing");
					}
					await requestChatWithEnter(pageInes, 2);
					await expect(
						requestCard(pageTeo, "incoming", "Ines"),
					).toBeVisible();
					await acceptRequest(pageTeo, "Ines");
					await expect(
						pageInes.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expect(
						pageTeo.getByTestId("conversation-overlay"),
					).toBeVisible();

					for (const page of [pageInes, pageTeo, pageSora]) {
						const row = conversationRow(page, ["Ines", "Teo"]);
						await expect(row).toBeVisible();
						await expect(row).not.toContainText("Sora");
						await expect(page.getByTestId("voice-panel")).not.toContainText(
							"Sora",
						);
					}
					const [diagInesStart, diagTeoStart, diagRaeStart] = await Promise.all(
						[
							readCommsDiagnostics(pageInes),
							readCommsDiagnostics(pageTeo),
							readCommsDiagnostics(pageRae),
						],
					);
					const inesId = diagInesStart.peerId;
					const teoId = diagTeoStart.peerId;
					const raeId = diagRaeStart.peerId;
					if (!inesId || !teoId || !raeId) {
						throw new Error("peer ids missing");
					}
					const row = conversationRow(pageSora, ["Ines", "Teo"]);
					await row.click();
					await expect(row).toHaveAttribute("data-listening", "true");
					for (const page of [pageInes, pageTeo]) {
						await expect(
							page.getByTestId("conversation-overlay"),
						).not.toContainText("Sora");
						await expect(memberSquare(page, "Sora")).toHaveCount(0);
						await expect(
							page.getByTestId("voice-panel"),
						).not.toContainText("Sora");
					}
					await expect(
						pageSora.getByTestId("conversation-overlay"),
					).toHaveCount(0);
					await expect
						.poll(
							async () => {
								const diag = await readCommsDiagnostics(pageSora);
								const allowed = diag.peers
									.filter((peer) => peer.allowed === true)
									.map((peer) => peer.peerId)
									.sort();
								return (
									diag.peers.length === 3 &&
									allowed.length === 2 &&
									allowed.includes(inesId) &&
									allowed.includes(teoId) &&
									!allowed.includes(raeId)
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					// Both members' tones reach the spectator's speakers.
					await setFakeMicTone(pageInes, true);
					await resetHeard(pageTeo);
					await resetHeard(pageSora);
					await waitUntilHeard(pageTeo);
					await waitUntilHeard(pageSora);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);

					await setFakeMicTone(pageTeo, true);
					await resetHeard(pageSora);
					await waitUntilHeard(pageSora);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);

					// The spectator's tone reaches nobody.
					(table.frames.get(pageInes) ?? []).length = 0;
					(table.frames.get(pageTeo) ?? []).length = 0;
					await setFakeMicTone(pageSora, true);
					await resetHeard(pageInes);
					await resetHeard(pageTeo);
					await Promise.all([
						expectNeverHeard(pageInes, 1_200),
						expectNeverHeard(pageTeo, 1_200),
					]);
					await setFakeMicTone(pageSora, false);

					const soraPeerId = (await readCommsDiagnostics(pageSora)).peerId;
					expect(soraPeerId).toBeTruthy();
					for (const page of [pageInes, pageTeo]) {
						const fromSora = (table.frames.get(page) ?? []).filter(
							(frame) => frame.from === soraPeerId,
						);
						expect(fromSora).toEqual([]);
					}

					// A storyteller joining turns it into a storyteller chat and the
					// spectator keeps listening to its members and the storyteller.
					const storytellerRow = conversationRow(pageRae, ["Ines", "Teo"]);
					await expect(storytellerRow).toBeVisible();
					await storytellerRow.click();
					await expect(
						pageInes.getByTestId("conversation-overlay"),
					).toContainText("Rae");
					for (const page of [pageInes, pageTeo]) {
						await expect(
							page.getByTestId("conversation-overlay"),
						).not.toContainText("Sora");
						await expect(memberSquare(page, "Sora")).toHaveCount(0);
					}
					for (const page of [pageInes, pageTeo, pageRae]) {
						await expect(
							page.getByTestId("voice-panel"),
						).not.toContainText("Sora");
					}
					await expect(
						conversationRow(pageRae, ["Ines", "Teo"]),
					).not.toContainText("Sora");
					await expect(
						conversationRow(pageSora, ["Ines", "Teo", "Rae"]),
					).toHaveAttribute("data-listening", "true");
					await expect
						.poll(
							async () => {
								const diag = await readCommsDiagnostics(pageSora);
								const allowed = diag.peers
									.filter((peer) => peer.allowed === true)
									.map((peer) => peer.peerId)
									.sort();
								return (
									diag.peers.length === 3 &&
									allowed.length === 3 &&
									allowed.includes(inesId) &&
									allowed.includes(teoId) &&
									allowed.includes(raeId)
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);
					await pageInes.waitForTimeout(300);
					await resetHeard(pageSora);
					await setFakeMicTone(pageInes, true);
					await waitUntilHeard(pageSora);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);
					await resetHeard(pageSora);
					await setFakeMicTone(pageRae, true);
					await waitUntilHeard(pageSora);
					await setFakeMicTone(pageRae, false);
					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});

			test("night square audio stays on, and a storyteller chat takes the player out of the square until they leave", async ({
				browser,
			}) => {
				test.setTimeout(90_000);
				const table = await openConversationAudioTable(
					browser,
					mode,
					`Night Square ${mode}`,
					["Ines", "Teo", "Bram"],
					undefined,
					"Rae",
				);
				try {
					const [pageInes, pageTeo, pageBram] = table.seatedPages;
					const pageRae = table.storytellerPage;
					if (!pageInes || !pageTeo || !pageBram || !pageRae) {
						throw new Error("pages missing");
					}
					const allowed = (
						diag: CommsDiagnostics,
						peerId: string | null,
					): boolean =>
						Boolean(peerId) &&
						diag.peers.find((peer) => peer.peerId === peerId)?.allowed ===
							true;

					await pageRae.keyboard.press("n");
					await expect(pageRae.getByTestId("phase-indicator")).toHaveAttribute(
						"data-phase",
						"night",
					);
					await expect(pageInes.getByTestId("phase-indicator")).toHaveAttribute(
						"data-phase",
						"night",
					);

					// The town square still hears its seated players at night.
					await setFakeMicTone(pageInes, true);
					await resetHeard(pageTeo);
					await waitUntilHeard(pageTeo);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);

					await setFakeMicTone(pageTeo, true);
					await resetHeard(pageInes);
					await waitUntilHeard(pageInes);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);

					await requestStorytellerChat(pageInes, "Rae");
					await expect(
						requestCard(pageRae, "incoming", "Ines"),
					).toBeVisible();
					await pageRae.keyboard.press("1");
					await expect(
						pageInes.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expect(
						pageRae.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expect(
						conversationRow(pageInes, ["Rae", "Ines"]),
					).toHaveAttribute("data-current", "true");

					const [diagInes, diagTeo, diagBram, diagRae] = await Promise.all([
						readCommsDiagnostics(pageInes),
						readCommsDiagnostics(pageTeo),
						readCommsDiagnostics(pageBram),
						readCommsDiagnostics(pageRae),
					]);
					const inesId = diagInes.peerId;
					const teoId = diagTeo.peerId;
					const bramId = diagBram.peerId;
					const raeId = diagRae.peerId;
					if (!inesId || !teoId || !bramId || !raeId) {
						throw new Error("peer ids missing");
					}

					await expect
						.poll(
							async () => {
								const [di, dt, db, dr] = await Promise.all([
									readCommsDiagnostics(pageInes),
									readCommsDiagnostics(pageTeo),
									readCommsDiagnostics(pageBram),
									readCommsDiagnostics(pageRae),
								]);
								return (
									allowed(di, raeId) &&
									!allowed(di, teoId) &&
									!allowed(di, bramId) &&
									allowed(dr, inesId) &&
									!allowed(dr, teoId) &&
									!allowed(dr, bramId) &&
									allowed(dt, bramId) &&
									!allowed(dt, inesId) &&
									!allowed(dt, raeId) &&
									allowed(db, teoId) &&
									!allowed(db, inesId) &&
									!allowed(db, raeId)
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					await pageInes.waitForTimeout(300);
					(table.frames.get(pageTeo) ?? []).length = 0;
					(table.frames.get(pageBram) ?? []).length = 0;

					// The player hears the storyteller in the chat and the
					// storyteller hears the player; the square hears neither.
					await setFakeMicTone(pageInes, true);
					await resetHeard(pageRae);
					await resetHeard(pageTeo);
					await resetHeard(pageBram);
					await waitUntilHeard(pageRae);
					await Promise.all([
						expectNeverHeard(pageTeo, 1_200),
						expectNeverHeard(pageBram, 1_200),
					]);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);

					await setFakeMicTone(pageRae, true);
					await resetHeard(pageInes);
					await resetHeard(pageTeo);
					await resetHeard(pageBram);
					await waitUntilHeard(pageInes);
					await Promise.all([
						expectNeverHeard(pageTeo, 1_200),
						expectNeverHeard(pageBram, 1_200),
					]);
					await setFakeMicTone(pageRae, false);
					await pageRae.waitForTimeout(300);

					// The rest of the town square still hears each other at
					// night, while the player in the storyteller chat hears none
					// of the square.
					await setFakeMicTone(pageTeo, true);
					await resetHeard(pageBram);
					await resetHeard(pageInes);
					await resetHeard(pageRae);
					await waitUntilHeard(pageBram);
					await Promise.all([
						expectNeverHeard(pageInes, 1_200),
						expectNeverHeard(pageRae, 1_200),
					]);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);

					for (const page of [pageTeo, pageBram]) {
						const fromChat = (table.frames.get(page) ?? []).filter(
							(frame) => frame.from === inesId || frame.from === raeId,
						);
						expect(fromChat).toEqual([]);
					}

					// Leaving the chat returns the player to the square; the
					// storyteller stays in the conversation until they leave too.
					await pageInes.keyboard.press("Backspace");
					await expect(
						pageInes.getByTestId("conversation-overlay"),
					).toHaveCount(0);
					await expect(
						pageRae.getByTestId("conversation-overlay"),
					).toBeVisible();
					await expectInSquare(pageInes);
					await pageRae.keyboard.press("Backspace");
					await expect(
						pageRae.getByTestId("conversation-overlay"),
					).toHaveCount(0);
					await expect
						.poll(
							async () => {
								const [di, dt, db, dr] = await Promise.all([
									readCommsDiagnostics(pageInes),
									readCommsDiagnostics(pageTeo),
									readCommsDiagnostics(pageBram),
									readCommsDiagnostics(pageRae),
								]);
								return (
									allowed(di, teoId) &&
									allowed(di, bramId) &&
									allowed(dt, inesId) &&
									allowed(dt, bramId) &&
									allowed(db, inesId) &&
									allowed(db, teoId) &&
									allowed(dr, inesId)
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					await resetHeard(pageInes);
					await setFakeMicTone(pageTeo, true);
					await waitUntilHeard(pageInes);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);
					await resetHeard(pageTeo);
					await setFakeMicTone(pageInes, true);
					await waitUntilHeard(pageTeo);
					await setFakeMicTone(pageInes, false);

					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});
		});
	}
});
