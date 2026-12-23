import {
	type Browser,
	chromium,
	expect,
	type Page,
	test,
	webkit,
} from "@playwright/test";
import { installAudibleFakeMic } from "./helpers/fake-mic.js";
import { startHost } from "./helpers/host.js";
import { webkitLaunchOptions } from "./helpers/launch.js";

test.use({ launchOptions: webkitLaunchOptions });

type PeerDiagnostics = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
	allowed: boolean;
	codec: string;
	bytesSent: number;
	bytesReceived: number;
	bytesSentLast5s: number;
	bytesReceivedLast5s: number;
	packetsSent: number;
	packetsReceived: number;
	totalAudioEnergy: number;
	audioLevel: number;
	codecs: string[];
	remoteAudioTracks: number;
	videoTransceivers: number;
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	muted: boolean;
	audioContextState: string;
	peers: PeerDiagnostics[];
};

type AudioSpySnapshot = {
	contexts: string[];
	sourceCount: number;
	maxEnergy: number;
};

// Wraps AudioContext to observe scheduled non-silent buffers without playing
// them through the Mac's speakers, and optionally simulates Safari's rule that
// a context stays suspended until resume() is called inside a user gesture.
function installAudioSpy(lockUntilGesture: boolean): void {
	const g = window as unknown as {
		__audioContexts?: AudioContext[];
		__sources?: Array<{ energy: number; sampleRate: number; state: string }>;
		__gestureActive?: boolean;
		AudioContext: typeof AudioContext;
	};
	g.__audioContexts = [];
	g.__sources = [];
	g.__gestureActive = false;
	const setGesture = () => {
		g.__gestureActive = true;
		// Clear on a macrotask so every listener of this event still sees the gesture.
		window.setTimeout(() => {
			g.__gestureActive = false;
		}, 0);
	};
	for (const name of ["pointerdown", "keydown", "click", "touchend"]) {
		window.addEventListener(name, setGesture, true);
	}
	const Native = g.AudioContext;
	if (typeof Native !== "function") return;
	const Wrapped = function (
		this: unknown,
		...args: ConstructorParameters<typeof AudioContext>
	) {
		const native = new Native(...args);
		if (lockUntilGesture) void native.suspend().catch(() => {});
		let unlocked = !lockUntilGesture;
		const wrapSource = (source: AudioBufferSourceNode) => {
			const originalStart = source.start.bind(source);
			source.start = (...startArgs: Parameters<AudioBufferSourceNode["start"]>) => {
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
				g.__sources?.push({
					energy,
					sampleRate: buffer?.sampleRate ?? 0,
					state: native.state,
				});
				return originalStart(...startArgs);
			};
			const originalConnect = source.connect.bind(source);
			source.connect = ((destination: AudioNode, ...rest: unknown[]) => {
				// Silence real speaker output in tests while still recording the samples.
				if (destination === native.destination) return destination;
				return (originalConnect as (...args: unknown[]) => AudioNode)(
					destination,
					...rest,
				);
			}) as AudioBufferSourceNode["connect"];
			return source;
		};
		const originalCreateBufferSource = native.createBufferSource.bind(native);
		native.createBufferSource = () =>
			wrapSource(originalCreateBufferSource());
		if (lockUntilGesture) {
			let stateGetter: (() => AudioContextState) | null = null;
			for (
				let proto: object | null = Object.getPrototypeOf(native);
				proto;
				proto = Object.getPrototypeOf(proto)
			) {
				const desc = Object.getOwnPropertyDescriptor(proto, "state");
				if (desc?.get) {
					stateGetter = desc.get as () => AudioContextState;
					break;
				}
			}
			if (stateGetter) {
				const readState = stateGetter;
				Object.defineProperty(native, "state", {
					configurable: true,
					get: () => (unlocked ? readState.call(native) : "suspended"),
				});
			}
			const nativeResume = native.resume.bind(native);
			Object.defineProperty(native, "resume", {
				configurable: true,
				value: () => {
					if (!g.__gestureActive) return new Promise<void>(() => {});
					unlocked = true;
					return nativeResume();
				},
			});
		}
		g.__audioContexts?.push(native);
		return native;
	} as unknown as typeof AudioContext;
	Wrapped.prototype = Native.prototype;
	Object.setPrototypeOf(Wrapped, Native);
	g.AudioContext = Wrapped;
}

function disableWebCodecsScript(): void {
	const g = window as unknown as Record<string, unknown>;
	delete g.AudioEncoder;
	delete g.AudioDecoder;
	delete g.EncodedAudioChunk;
	delete g.AudioData;
}

// WebCodecs says Opus encoding is supported, but the encoder never emits chunks.
function silentOpusEncoderScript(): void {
	const g = window as unknown as Record<string, unknown>;
	class FakeAudioData {
		constructor(init: Record<string, unknown>) {
			Object.assign(this, init);
		}
		close(): void {}
	}
	g.AudioData = FakeAudioData;
	class SilentOpusEncoder {
		state = "unconfigured";
		configure(): void {
			this.state = "configured";
		}
		encode(): void {}
		close(): void {
			this.state = "closed";
		}
		static async isConfigSupported(config: unknown): Promise<{
			supported: boolean;
			config: unknown;
		}> {
			return { supported: true, config };
		}
	}
	g.AudioEncoder = SilentOpusEncoder;
}

// WebCodecs says Opus decoding is supported, but configuring the decoder throws.
function brokenOpusDecoderScript(): void {
	const g = window as unknown as Record<string, unknown>;
	g.EncodedAudioChunk = class {
		constructor(init: Record<string, unknown>) {
			Object.assign(this, init);
		}
	};
	class BrokenOpusDecoder {
		state = "unconfigured";
		configure(): void {
			throw new Error("opus decoder unavailable");
		}
		decode(): void {
			throw new Error("opus decoder unavailable");
		}
		close(): void {
			this.state = "closed";
		}
		static async isConfigSupported(config: unknown): Promise<{
			supported: boolean;
			config: unknown;
		}> {
			return { supported: true, config };
		}
	}
	g.AudioDecoder = BrokenOpusDecoder;
}

async function launchBrowser(kind: "webkit" | "chromium"): Promise<Browser> {
	if (kind === "webkit") return webkit.launch();
	return chromium.launch({
		args: [
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--mute-audio",
			"--autoplay-policy=no-user-gesture-required",
		],
	});
}

type OpenPage = {
	page: Page;
	close: () => Promise<void>;
};

async function openPage(
	browser: Browser,
	scripts: Array<{
		fn: (arg: never) => void;
		arg?: unknown;
	}> = [],
): Promise<OpenPage> {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 800 },
		permissions: ["microphone"],
	});
	await installAudibleFakeMic(context);
	for (const script of scripts) {
		if (script.arg === undefined) {
			await context.addInitScript(script.fn as () => void);
		} else {
			await context.addInitScript(script.fn as (arg: unknown) => void, script.arg);
		}
	}
	const page = await context.newPage();
	return { page, close: () => context.close() };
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
	await expect(page.getByTestId("board")).toBeVisible();
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await expect(seat).toBeVisible();
	await expect(async () => {
		if ((await seat.getAttribute("data-occupied")) !== "true") {
			await seat.getByRole("button").click();
		}
		await expect(seat).toHaveAttribute("data-occupied", "true", {
			timeout: 2_000,
		});
	}).toPass({ timeout: 15_000 });
}

async function joinWithStoredSession(
	page: Page,
	host: { url: string; tableId: string; joinUrl: string },
	name: string,
	mic: boolean,
): Promise<void> {
	const response = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "player" }),
		},
	);
	expect(response.ok).toBe(true);
	const body = (await response.json()) as { token: string };
	await page.addInitScript(
		({
			tableId,
			token,
			displayName,
			micEnabled,
		}: {
			tableId: string;
			token: string;
			displayName: string;
			micEnabled: boolean;
		}) => {
			localStorage.setItem(
				`clockingham:${tableId}`,
				JSON.stringify({
					tableId,
					token,
					name: displayName,
					pronouns: "",
					mic: micEnabled,
				}),
			);
		},
		{
			tableId: host.tableId,
			token: body.token,
			displayName: name,
			micEnabled: mic,
		},
	);
	await page.goto(host.joinUrl);
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function readDiagnostics(page: Page): Promise<CommsDiagnostics> {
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

async function readAudioSpy(page: Page): Promise<AudioSpySnapshot> {
	return page.evaluate(() => {
		const g = window as unknown as {
			__audioContexts?: AudioContext[];
			__sources?: Array<{ energy: number }>;
		};
		const sources = g.__sources ?? [];
		return {
			contexts: (g.__audioContexts ?? []).map((context) => context.state),
			sourceCount: sources.length,
			maxEnergy: sources.reduce((max, source) => Math.max(max, source.energy), 0),
		};
	});
}

function codecMatches(codec: string, expected: "opus" | "pcm16" | "either"): boolean {
	const value = codec.toLowerCase();
	if (expected === "either") return value === "opus" || value === "pcm16";
	return value.includes(expected);
}

async function expectRelayedListenerNonSilent(
	listener: Page,
	expectedCodec: "opus" | "pcm16" | "either",
	timeout = 25_000,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const diagnostics = await readDiagnostics(listener);
				const peer = diagnostics.peers[0];
				const spy = await readAudioSpy(listener);
				return (
					diagnostics.audioContextState === "running" &&
					Boolean(peer) &&
					peer.relayed === true &&
					codecMatches(peer.codec, expectedCodec) &&
					peer.packetsReceived > 0 &&
					peer.totalAudioEnergy > 0 &&
					peer.audioLevel > 0.001 &&
					spy.sourceCount > 0 &&
					spy.maxEnergy > 0.001
				);
			},
			{ timeout },
		)
		.toBe(true);
}

test.describe("relay iPhone audio both directions", () => {
	test("WebKit relayed sender to Chromium listener delivers non-silent relayed audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay WebKit Send",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const webkitBrowser = await launchBrowser("webkit");
		const chromiumBrowser = await launchBrowser("chromium");
		const sender = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const listener = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const errors: string[] = [];
		for (const page of [sender.page, listener.page]) {
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		}
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							diag.audioContextState === "running" &&
							Boolean(peer) &&
							peer.relayed === true &&
							codecMatches(peer.codec, "either") &&
							peer.codecs.some((codec) =>
								codec.toLowerCase().includes(peer.codec.toLowerCase()),
							) &&
							peer.bytesSent > 0 &&
							peer.packetsSent > 0
						);
					},
					{ timeout: 25_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "either");
			expect(errors).toEqual([]);
		} finally {
			await sender.close();
			await listener.close();
			await webkitBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});

	test("Chromium relayed sender to WebKit listener delivers non-silent relayed audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay WebKit Listen",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const chromiumBrowser = await launchBrowser("chromium");
		const webkitBrowser = await launchBrowser("webkit");
		const sender = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const listener = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const errors: string[] = [];
		for (const page of [sender.page, listener.page]) {
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		}
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							diag.audioContextState === "running" &&
							Boolean(peer) &&
							peer.relayed === true &&
							codecMatches(peer.codec, "either") &&
							peer.codecs.some((codec) =>
								codec.toLowerCase().includes(peer.codec.toLowerCase()),
							) &&
							peer.bytesSent > 0 &&
							peer.packetsSent > 0
						);
					},
					{ timeout: 25_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "either");
			expect(errors).toEqual([]);
		} finally {
			await sender.close();
			await listener.close();
			await chromiumBrowser.close();
			await webkitBrowser.close();
			await host.stop();
		}
	});

	test("WebKit sender without WebCodecs falls back to PCM16 and the Chromium listener hears non-silent audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay PCM16 Send",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const webkitBrowser = await launchBrowser("webkit");
		const chromiumBrowser = await launchBrowser("chromium");
		const sender = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
			{ fn: disableWebCodecsScript },
		]);
		const listener = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							Boolean(peer) &&
							peer.relayed === true &&
							peer.codec.toLowerCase().includes("pcm16") &&
							peer.bytesSent > 0
						);
					},
					{ timeout: 25_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "pcm16");
		} finally {
			await sender.close();
			await listener.close();
			await webkitBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});

	test("a Chromium listener without WebCodecs requests PCM16 and hears non-silent audio from a WebKit sender", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay PCM16 Listen",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const webkitBrowser = await launchBrowser("webkit");
		const chromiumBrowser = await launchBrowser("chromium");
		const sender = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const listener = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
			{ fn: disableWebCodecsScript },
		]);
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							Boolean(peer) &&
							peer.relayed === true &&
							peer.codec.toLowerCase().includes("pcm16") &&
							peer.bytesSent > 0 &&
							peer.codecs.some((codec) =>
								codec.toLowerCase().includes("pcm16"),
							)
						);
					},
					{ timeout: 25_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "pcm16");
		} finally {
			await sender.close();
			await listener.close();
			await webkitBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});

	test("a WebKit Opus encoder that emits no frames falls back to PCM16 and the listener hears non-silent audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay Silent Encoder",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const webkitBrowser = await launchBrowser("webkit");
		const chromiumBrowser = await launchBrowser("chromium");
		const sender = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
			{ fn: silentOpusEncoderScript },
		]);
		const listener = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							Boolean(peer) &&
							peer.relayed === true &&
							peer.codec.toLowerCase().includes("pcm16") &&
							peer.bytesSent > 0
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "pcm16", 30_000);
		} finally {
			await sender.close();
			await listener.close();
			await webkitBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});

	test("a WebKit listener whose Opus decoder fails requests PCM16 and hears non-silent audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay Broken Decoder",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const chromiumBrowser = await launchBrowser("chromium");
		const webkitBrowser = await launchBrowser("webkit");
		const sender = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const listener = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: false },
			{ fn: brokenOpusDecoderScript },
		]);
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							Boolean(peer) &&
							peer.relayed === true &&
							peer.codec.toLowerCase().includes("pcm16") &&
							peer.bytesSent > 0 &&
							peer.codecs.some((codec) =>
								codec.toLowerCase().includes("pcm16"),
							)
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "pcm16", 30_000);
		} finally {
			await sender.close();
			await listener.close();
			await chromiumBrowser.close();
			await webkitBrowser.close();
			await host.stop();
		}
	});

	test("a tap before relay starts unlocks WebKit capture so the Chromium listener hears non-silent audio", async () => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Relay Unlock Send",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const webkitBrowser = await launchBrowser("webkit");
		const chromiumBrowser = await launchBrowser("chromium");
		const sender = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: true },
		]);
		const listener = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		try {
			// Join and seat clicks are the only gestures; no click happens after the
			// relay pair starts capturing 10 seconds later.
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(listener.page, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(sender.page);
						const peer = diag.peers[0];
						return (
							diag.audioContextState === "running" &&
							Boolean(peer) &&
							peer.relayed === true &&
							peer.bytesSent > 0 &&
							peer.packetsSent > 0
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);
			await expectRelayedListenerNonSilent(listener.page, "either", 30_000);
		} finally {
			await sender.close();
			await listener.close();
			await webkitBrowser.close();
			await chromiumBrowser.close();
			await host.stop();
		}
	});

	test("a never-clicked listener reports a suspended audio context and plays non-silent audio after its first tap", async () => {
		test.setTimeout(50_000);
		const host = await startHost({
			name: "Relay Unlock Listen",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const chromiumBrowser = await launchBrowser("chromium");
		const webkitBrowser = await launchBrowser("webkit");
		const sender = await openPage(chromiumBrowser, [
			{ fn: installAudioSpy, arg: false },
		]);
		const listener = await openPage(webkitBrowser, [
			{ fn: installAudioSpy, arg: true },
		]);
		try {
			await joinAndClaimSeat(sender.page, host.joinUrl, "Ines", 1);
			// Stored session joins without any click or key press.
			await joinWithStoredSession(
				listener.page,
				host,
				"Teo",
				false,
			);

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(listener.page);
						const peer = diag.peers[0];
						return (
							diag.audioContextState === "suspended" &&
							Boolean(peer) &&
							peer.relayed === true &&
							peer.packetsReceived > 0
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);
			const before = await readAudioSpy(listener.page);
			expect(before.sourceCount).toBe(0);

			await listener.page
				.locator('[data-testid="board"]')
				.click({ position: { x: 5, y: 5 } });

			await expect
				.poll(
					async () => {
						const diag = await readDiagnostics(listener.page);
						const spy = await readAudioSpy(listener.page);
						return (
							diag.audioContextState === "running" &&
							spy.sourceCount > 0 &&
							spy.maxEnergy > 0.001
						);
					},
					{ timeout: 10_000 },
				)
				.toBe(true);
		} finally {
			await sender.close();
			await listener.close();
			await chromiumBrowser.close();
			await webkitBrowser.close();
			await host.stop();
		}
	});

	test("the ?debug diagnostics view shows peer mode, codec, rolling 5-second bytes and audio context state", async () => {
		test.setTimeout(60_000);
		const host = await startHost({
			name: "Relay Debug View",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const browser = await launchBrowser("chromium");
		const ines = await openPage(browser);
		const teo = await openPage(browser);
		const nora = await openPage(browser);
		try {
			await joinAndClaimSeat(ines.page, `${host.joinUrl}?debug=1`, "Ines", 1);
			await joinAndClaimSeat(teo.page, `${host.joinUrl}?debug=1`, "Teo", 2);
			await joinAndClaimSeat(nora.page, host.joinUrl, "Nora", 3);

			await expect(nora.page.getByTestId("diagnostics")).toHaveCount(0);
			await expect(ines.page.getByTestId("diagnostics")).toBeVisible();
			await expect(teo.page.getByTestId("diagnostics")).toBeVisible();

			await expect
				.poll(
					async () => {
						const text = await ines.page
							.getByTestId("diagnostics-audio-context")
							.getAttribute("data-state");
						return text;
					},
					{ timeout: 10_000 },
				)
				.toBe("running");

			await expect
				.poll(
					async () => {
						const [dI, dT, dN] = await Promise.all([
							readDiagnostics(ines.page),
							readDiagnostics(teo.page),
							readDiagnostics(nora.page),
						]);
						return (
							Boolean(dI.peerId && dT.peerId && dN.peerId) &&
							dI.peers.length === 2 &&
							dT.peers.length === 2 &&
							dN.peers.length === 2
						);
					},
					{ timeout: 10_000 },
				)
				.toBe(true);
			const [diagInes, diagTeo, diagNora] = await Promise.all([
				readDiagnostics(ines.page),
				readDiagnostics(teo.page),
				readDiagnostics(nora.page),
			]);
			const inesId = diagInes.peerId as string;
			const teoId = diagTeo.peerId as string;
			const noraId = diagNora.peerId as string;

			await expect
				.poll(
					async () => {
						const rows = await ines.page
							.getByTestId("diagnostics-peer")
							.evaluateAll((nodes) =>
								nodes.map((node) => ({
									peerId: node.getAttribute("data-peer-id"),
									mode: node.getAttribute("data-mode"),
									codec: node.getAttribute("data-codec") ?? "",
									sent: Number(node.getAttribute("data-bytes-sent") ?? "0"),
									received: Number(
										node.getAttribute("data-bytes-received") ?? "0",
									),
								})),
							);
						const relayed = rows.find((row) => row.peerId === teoId);
						const direct = rows.find((row) => row.peerId === noraId);
						return (
							rows.length === 2 &&
							relayed?.mode === "relayed" &&
							relayed.codec.toLowerCase().includes("opus") &&
							relayed.sent > 0 &&
							relayed.received > 0 &&
							direct?.mode === "direct" &&
							direct.codec.toLowerCase().includes("opus") &&
							direct.sent > 0 &&
							direct.received > 0
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);

			// Muting stops sending; after the 5-second window the relayed sent/received
			// figures return to zero while cumulative counters remain positive.
			await ines.page.locator('[data-action="toggle-mute"]').click();
			await expect
				.poll(
					async () => {
						const rows = await ines.page
							.getByTestId("diagnostics-peer")
							.evaluateAll((nodes) =>
								nodes.map((node) => ({
									peerId: node.getAttribute("data-peer-id"),
									sent: Number(node.getAttribute("data-bytes-sent") ?? "0"),
								})),
							);
						const teoRows = await teo.page
							.getByTestId("diagnostics-peer")
							.evaluateAll((nodes) =>
								nodes.map((node) => ({
									peerId: node.getAttribute("data-peer-id"),
									received: Number(
										node.getAttribute("data-bytes-received") ?? "0",
									),
								})),
							);
						return (
							rows.find((row) => row.peerId === teoId)?.sent === 0 &&
							teoRows.find((row) => row.peerId === inesId)?.received === 0
						);
					},
					{ timeout: 12_000 },
				)
				.toBe(true);
			const afterMute = await readDiagnostics(ines.page);
			const relayedPeer = afterMute.peers.find((peer) => peer.peerId === teoId);
			expect(relayedPeer?.bytesSent ?? 0).toBeGreaterThan(0);
		} finally {
			await ines.close();
			await teo.close();
			await nora.close();
			await browser.close();
			await host.stop();
		}
	});
});
