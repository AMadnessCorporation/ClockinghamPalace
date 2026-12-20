import { execFileSync } from "node:child_process";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { expectAudioRouteChips } from "./helpers/audio-route.js";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

test.use({
	launchOptions: {
		args: [
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

type CapturedTraffic = {
	sent: string[];
	received: string[];
	errors: string[];
};

type InitScript = () => void;

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = { sent: [], received: [], errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framesent", (frame) => capture.sent.push(String(frame.payload)));
		ws.on("framereceived", (frame) =>
			capture.received.push(String(frame.payload)),
		);
	});
	return capture;
}

function parseMessage(raw: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function commandsSent(
	capture: CapturedTraffic,
	from = 0,
): Array<Record<string, unknown>> {
	return capture.sent
		.slice(from)
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command",
		);
}

function stubFullscreen(): void {
	const holder = window as unknown as { __fullscreenCalls?: string[] };
	holder.__fullscreenCalls = [];
	let current: Element | null = null;
	Object.defineProperty(Document.prototype, "fullscreenElement", {
		configurable: true,
		get: () => current,
	});
	Element.prototype.requestFullscreen = function (this: Element) {
		holder.__fullscreenCalls?.push("request");
		current = this;
		document.dispatchEvent(new Event("fullscreenchange"));
		return Promise.resolve();
	};
	Document.prototype.exitFullscreen = () => {
		holder.__fullscreenCalls?.push("exit");
		current = null;
		document.dispatchEvent(new Event("fullscreenchange"));
		return Promise.resolve();
	};
}

function enablePushToTalk(): void {
	if (location.protocol !== "http:" && location.protocol !== "https:") return;
	try {
		window.localStorage.setItem("clockingham:push-to-talk", "true");
	} catch {
		// Storage may be unavailable.
	}
}

function forceIceFailureOnly(): void {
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

function countRelayedPlayback(): void {
	const holder = window as unknown as { __relayedPlays?: number };
	holder.__relayedPlays = 0;
	const proto = window.AudioBufferSourceNode?.prototype;
	if (!proto) return;
	const original = proto.start;
	proto.start = function (
		this: AudioBufferSourceNode,
		when?: number,
		offset?: number,
		duration?: number,
	) {
		holder.__relayedPlays = (holder.__relayedPlays ?? 0) + 1;
		if (duration !== undefined) {
			return original.call(this, when ?? 0, offset ?? 0, duration);
		}
		if (offset !== undefined) {
			return original.call(this, when ?? 0, offset);
		}
		if (when !== undefined) {
			return original.call(this, when);
		}
		return original.call(this);
	};
}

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

async function readFullscreenCalls(page: Page): Promise<string[]> {
	return page.evaluate(
		() =>
			(window as unknown as { __fullscreenCalls?: string[] })
				.__fullscreenCalls ?? [],
	);
}

async function readDiagnostics(
	page: Page,
): Promise<{ muted: boolean; deafened: boolean }> {
	return page.evaluate(async () => {
		const api = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<{
						muted: boolean;
						deafened: boolean;
					}>;
				};
			}
		).__clockinghamComms;
		if (!api) throw new Error("__clockinghamComms diagnostics missing");
		return api.getDiagnostics();
	});
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	initScripts?: InitScript | InitScript[],
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		permissions: ["microphone"],
	});
	for (const script of Array.isArray(initScripts)
		? initScripts
		: initScripts
			? [initScripts]
			: []) {
		await context.addInitScript(script);
	}
	const page = await context.newPage();
	const capture = attachCapture(page);
	const packLoaded = page
		.waitForResponse((response) => response.url().endsWith("/characters"))
		.catch(() => null);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await packLoaded;
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	options: { initScripts?: InitScript[]; mic?: boolean } = {},
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		permissions: ["microphone"],
	});
	for (const script of options.initScripts ?? []) {
		await context.addInitScript(script);
	}
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	if (options.mic === false) {
		await page
			.getByRole("button", { name: /join without microphone/i })
			.click();
	} else {
		await page.getByRole("button", { name: /^join$/i }).click();
	}
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

async function dispatchPhysicalKey(
	page: Page,
	code: string,
	key: string,
): Promise<void> {
	await page.evaluate(
		({ nextCode, nextKey }) => {
			document.body.dispatchEvent(
				new KeyboardEvent("keydown", {
					code: nextCode,
					key: nextKey,
					bubbles: true,
					cancelable: true,
				}),
			);
		},
		{ nextCode: code, nextKey: key },
	);
}

async function closeContext(context: BrowserContext | null): Promise<void> {
	await context?.close();
}

test.describe("M1a.7 keyboard shortcuts", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("the / overlay lists every key in the table and Esc closes it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;

			await player.page.keyboard.press("/");
			const overlay = player.page.getByTestId("shortcuts-overlay");
			await expect(overlay).toBeVisible();

			const rows = await overlay
				.getByTestId("shortcut-row")
				.evaluateAll((elements) =>
					elements.map((element) => ({
						code: element.getAttribute("data-code") ?? "",
						action: element.getAttribute("data-action") ?? "",
						text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
					})),
				);
			const expected: ReadonlyArray<
				readonly [string, string, RegExp]
			> = [
				["Space", "raise-hand", /hand|mark/i],
				["Enter", "open-chat", /chat|text/i],
				["Digit1", "accept-request-1", /request|accept/i],
				["Digit2", "accept-request-2", /request|accept/i],
				["Digit3", "accept-request-3", /request|accept/i],
				["Backspace", "leave-chat", /leave|back/i],
				["KeyT", "show-square", /square/i],
				["KeyN", "toggle-phase", /night|phase/i],
				["KeyN", "show-night-info", /night/i],
				["KeyC", "characters", /character/i],
				["KeyO", "night-order", /night order/i],
				["KeyU", "users", /user/i],
				["KeyQ", "settings", /setting/i],
				["Slash", "shortcuts", /shortcut/i],
				["KeyZ", "timer", /timer/i],
				["KeyR", "recall", /recall|gong/i],
				["KeyG", "reveal-grimoire", /grimoire|reveal/i],
				["KeyW", "victory", /victory|win/i],
				["KeyV", "nominations", /nomination/i],
				["KeyD", "deafen", /deafen/i],
				["Period", "mute", /mute|push to talk/i],
				["Comma", "camera", /camera/i],
				["KeyL", "leave", /leave/i],
				["F11", "fullscreen", /fullscreen/i],
				["Digit1", "gather-players", /gather|seat/i],
				["Digit2", "select-edition", /edition/i],
				["Digit3", "read-rules", /rule/i],
				["Digit4", "regular-or-house-rule", /regular|house rule/i],
				["Digit5", "select-characters", /character/i],
				["Tab", "focus-text", /text box|focus/i],
				["Escape", "close-popup", /close|popup/i],
			];
			for (const [code, action, pattern] of expected) {
				const row = rows.find(
					(candidate) =>
						candidate.code === code && candidate.action === action,
				);
				expect(row, `${code} ${action}`).toBeTruthy();
				expect(row?.text ?? "", `${code} ${action}`).toMatch(pattern);
			}

			await player.page.keyboard.press("Escape");
			await expect(overlay).toHaveCount(0);

			await st.page.keyboard.press("/");
			await expect(st.page.getByTestId("shortcuts-overlay")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("shortcuts-overlay")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

	test("Esc closes every popup including the seat menu", async ({ browser }) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1, {
				mic: false,
			});
			playerContext = player.context;

			await clickSeatTile(st.page, 1);
			await expect(st.page.getByTestId("seat-menu")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);

			await clickSeatTile(st.page, 1);
			await st.page.getByTestId("menu-change-character").click();
			await expect(st.page.getByTestId("token-editor")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("token-editor")).toHaveCount(0);

			await clickSeatTile(st.page, 1);
			await st.page.getByTestId("menu-change-alignment").click();
			await expect(st.page.getByTestId("alignment-picker")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("alignment-picker")).toHaveCount(0);

			await clickSeatTile(st.page, 1);
			await st.page.getByTestId("menu-add-reminder").click();
			await expect(st.page.getByTestId("reminder-picker")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("reminder-picker")).toHaveCount(0);

			await seatLocator(st.page, 1).getByTestId("add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await picker.getByTestId("custom-reminder-input").fill("Checked");
			await picker.getByTestId("add-custom-reminder").click();
			await expect(st.page.getByTestId("reminder-picker")).toHaveCount(0);
			const badge = seatLocator(st.page, 1).getByTestId(
				"reminder-count-badge",
			);
			await expect(badge).toBeVisible();
			await badge.click();
			const chip = seatLocator(st.page, 1).getByTestId("reminder-chip");
			await expect(chip).toBeVisible();
			await chip.click();
			await expect(st.page.getByTestId("reminder-actions")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("reminder-actions")).toHaveCount(0);

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(st.page, 1);
			await st.page.getByTestId("menu-unseat").click();
			await expect(st.page.getByTestId("unseat-confirm")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("unseat-confirm")).toHaveCount(0);

			await st.page.keyboard.press("/");
			await expect(st.page.getByTestId("shortcuts-overlay")).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("shortcuts-overlay")).toHaveCount(0);

			await player.page.keyboard.press("l");
			await expect(player.page.getByTestId("leave-confirm")).toBeVisible();
			await player.page.keyboard.press("Escape");
			await expect(player.page.getByTestId("leave-confirm")).toHaveCount(0);
			await expect(player.page.getByTestId("phase-indicator")).toBeVisible();
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

	test("wired keys are ignored while typing in a text field", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host, stubFullscreen);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;

			const mute = st.page.locator('[data-action="toggle-mute"]');
			await expect(mute).toBeVisible({ timeout: 10_000 });
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await expect.poll(async () => (await readDiagnostics(st.page)).muted).toBe(
				false,
			);

			await seatLocator(st.page, 1).getByTestId("add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			const input = picker.getByTestId("custom-reminder-input");
			await input.focus();
			const sentMark = st.capture.sent.length;

			await st.page.keyboard.press("n");
			await expect(input).toHaveValue("n");
			await st.page.keyboard.press("d");
			await expect(input).toHaveValue("nd");
			await st.page.keyboard.press("l");
			await expect(input).toHaveValue("ndl");
			await st.page.keyboard.press("/");
			await expect(input).toHaveValue("ndl/");
			await st.page.keyboard.press(".");
			await expect(input).toHaveValue("ndl/.");
			await st.page.keyboard.press("Escape");

			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			expect((await readDiagnostics(st.page)).deafened).toBe(false);
			expect((await readDiagnostics(st.page)).muted).toBe(false);
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await expect(picker).toBeVisible();
			await expect(st.page.getByTestId("leave-confirm")).toHaveCount(0);
			await expect(st.page.getByTestId("shortcuts-overlay")).toHaveCount(0);
			expect(await readFullscreenCalls(st.page)).toEqual([]);
			expect(commandsSent(st.capture, sentMark)).toEqual([]);

			await st.page.keyboard.press("F11");
			expect(await readFullscreenCalls(st.page)).toEqual([]);

			await st.page.keyboard.press("Tab");
			await expect(input).not.toBeFocused();
			await expect(picker).toBeVisible();
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

	test("typed reminder note and focus survive a table update from another storyteller", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let quinnContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			quinnContext = await browser.newContext({
				viewport: { width: 1440, height: 900 },
			});
			const quinn = await quinnContext.newPage();
			await quinn.goto(host.hostUrl);
			await quinn.getByLabel(/display name/i).fill("Quinn");
			await quinn
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(quinn.getByTestId("join-screen")).toBeHidden();
			await expect(quinn.getByTestId("board")).toBeVisible();

			await seatLocator(st.page, 1).getByTestId("add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			const input = picker.getByTestId("custom-reminder-input");
			await input.focus();
			await st.page.keyboard.press("n");
			await expect(input).toHaveValue("n");

			await quinn.keyboard.press("n");
			await expect(quinn.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(picker).toBeVisible();
			await expect(input).toBeFocused();
			await expect(input).toHaveValue("n");
			await st.page.keyboard.press("d");
			await expect(input).toHaveValue("nd");
			expect(st.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(quinnContext);
			await host.stop();
		}
	});

	test("Tab moves focus into and out of the text box, and full stop mutes", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host, stubFullscreen);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;

			await seatLocator(st.page, 1).getByTestId("add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await expect(picker.getByTestId("reminder-option").first()).toBeVisible();
			const close = picker.getByTestId("close-reminder-picker");
			await close.focus();
			await expect(close).toBeFocused();
			await st.page.keyboard.press("Tab");
			const input = picker.getByTestId("custom-reminder-input");
			await expect(input).toBeFocused();
			await st.page.keyboard.press("Tab");
			await expect(input).not.toBeFocused();
			await picker.getByTestId("close-reminder-picker").click();

			await st.page.keyboard.press("F11");
			expect(await readFullscreenCalls(st.page)).toEqual(["request"]);
			await st.page.keyboard.press("F11");
			expect(await readFullscreenCalls(st.page)).toEqual(["request", "exit"]);

			const mute = player.page.locator('[data-action="toggle-mute"]');
			await expect(mute).toBeVisible({ timeout: 10_000 });
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await player.page.keyboard.press(".");
			await expect(mute).toHaveAttribute("aria-pressed", "true");
			await expect
				.poll(async () => (await readDiagnostics(player.page)).muted)
				.toBe(true);
			await player.page.keyboard.press(".");
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await expect
				.poll(async () => (await readDiagnostics(player.page)).muted)
				.toBe(false);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

	test("full stop is push to talk when that setting is on", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const player = await joinPlayerPage(browser, host, "Ines", 1, {
				initScripts: [enablePushToTalk],
			});
			context = player.context;
			const mute = player.page.locator('[data-action="toggle-mute"]');
			await expect(mute).toBeVisible({ timeout: 10_000 });
			await expect(mute).toHaveAttribute("aria-pressed", "true");
			await expect
				.poll(async () => (await readDiagnostics(player.page)).muted)
				.toBe(true);

			await player.page.keyboard.down(".");
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await expect
				.poll(async () => (await readDiagnostics(player.page)).muted)
				.toBe(false);
			await player.page.waitForTimeout(300);
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await player.page.keyboard.up(".");
			await expect(mute).toHaveAttribute("aria-pressed", "true", {
				timeout: 2_000,
			});
			await expect
				.poll(async () => (await readDiagnostics(player.page)).muted, {
					timeout: 2_000,
				})
				.toBe(true);

			// Modified full stop is ignored on both press and release.
			await player.page.keyboard.down("Control");
			await player.page.keyboard.down(".");
			await expect(mute).toHaveAttribute("aria-pressed", "true");
			await player.page.keyboard.up(".");
			await player.page.keyboard.up("Control");
			await player.page.waitForTimeout(400);
			await expect(mute).toHaveAttribute("aria-pressed", "true");
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(context);
			await host.stop();
		}
	});

	test("push to talk releases when focus moves into a text field while held", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host, enablePushToTalk);
			context = st.context;
			const mute = st.page.locator('[data-action="toggle-mute"]');
			await expect(mute).toBeVisible({ timeout: 10_000 });
			await expect(mute).toHaveAttribute("aria-pressed", "true");
			await seatLocator(st.page, 1).getByTestId("add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			const input = picker.getByTestId("custom-reminder-input");

			await st.page.keyboard.down(".");
			await expect(mute).toHaveAttribute("aria-pressed", "false");
			await input.focus();
			await expect(input).toBeFocused();
			await st.page.keyboard.up(".");
			await expect(mute).toHaveAttribute("aria-pressed", "true", {
				timeout: 2_000,
			});
			await expect
				.poll(async () => (await readDiagnostics(st.page)).muted, {
					timeout: 2_000,
				})
				.toBe(true);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await closeContext(context);
			await host.stop();
		}
	});

	test("D deafens direct incoming audio and shows on the player's nameplate", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		try {
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 2);
			teoContext = teo.context;

			await expect(ines.page.getByTestId("voice-panel")).toHaveAttribute(
				"data-audio-peers",
				"1",
				{ timeout: 15_000 },
			);
			const remote = ines.page.getByTestId("remote-audio");
			await expect(remote).toHaveCount(1, { timeout: 15_000 });
			await expect
				.poll(async () => remote.evaluate((el) => (el as HTMLAudioElement).muted))
				.toBe(false);

			const ownNameplate = seatLocator(ines.page, 1).getByTestId(
				"seat-nameplate",
			);
			await expect(ownNameplate).toBeVisible();
			await expect(
				ownNameplate.getByTestId("deafened-indicator"),
			).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 2)
					.getByTestId("seat-nameplate")
					.getByTestId("deafened-indicator"),
			).toHaveCount(0);

			await ines.page.keyboard.press("d");
			await expect(
				ownNameplate.getByTestId("deafened-indicator"),
			).toBeVisible();
			await expect
				.poll(async () => remote.evaluate((el) => (el as HTMLAudioElement).muted))
				.toBe(true);
			expect((await readDiagnostics(ines.page)).deafened).toBe(true);
			await expect(
				seatLocator(ines.page, 2)
					.getByTestId("seat-nameplate")
					.getByTestId("deafened-indicator"),
			).toHaveCount(0);

			await ines.page.keyboard.press("d");
			await expect(
				ownNameplate.getByTestId("deafened-indicator"),
			).toHaveCount(0);
			await expect
				.poll(async () => remote.evaluate((el) => (el as HTMLAudioElement).muted))
				.toBe(false);
			expect((await readDiagnostics(ines.page)).deafened).toBe(false);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			await closeContext(inesContext);
			await closeContext(teoContext);
			await host.stop();
		}
	});

	test("D silences relayed incoming audio", async ({ browser }) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		try {
			const ines = await joinPlayerPage(browser, host, "Ines", 1, {
				initScripts: [forceIceFailureOnly, countRelayedPlayback],
			});
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 2, {
				initScripts: [forceIceFailureOnly, installFakeMicTone],
			});
			teoContext = teo.context;
			await setFakeMicTone(teo.page, true);

			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("voice-panel")).toHaveAttribute(
					"data-relayed-peers",
					"1",
					{ timeout: 20_000 },
				);
			}
			await expectAudioRouteChips(ines.page, { Ines: "own", Teo: "host" });
			await expectAudioRouteChips(teo.page, { Teo: "own", Ines: "host" });
			await expect
				.poll(
					() =>
						ines.page.evaluate(
							() =>
								(window as unknown as { __relayedPlays?: number })
									.__relayedPlays ?? 0,
						),
					{ timeout: 20_000 },
				)
				.toBeGreaterThan(0);

			const ownNameplate = seatLocator(ines.page, 1).getByTestId(
				"seat-nameplate",
			);
			await ines.page.keyboard.press("d");
			await expect(
				ownNameplate.getByTestId("deafened-indicator"),
			).toBeVisible();
			await ines.page.waitForTimeout(500);
			const playsWhileDeafened = await ines.page.evaluate(
				() =>
					(window as unknown as { __relayedPlays?: number }).__relayedPlays ?? 0,
			);
			await ines.page.waitForTimeout(800);
			const playsLater = await ines.page.evaluate(
				() =>
					(window as unknown as { __relayedPlays?: number }).__relayedPlays ?? 0,
			);
			expect(playsLater).toBe(playsWhileDeafened);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			await closeContext(inesContext);
			await closeContext(teoContext);
			await host.stop();
		}
	});

	test("a player's N does not toggle the phase, storyteller keys are ignored, and physical keys work on any layout", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const mute = player.page.locator('[data-action="toggle-mute"]');
			await expect(mute).toBeVisible({ timeout: 10_000 });

			// Player N and storyteller-only keys do nothing and send no commands.
			const playerMark = player.capture.sent.length;
			for (const key of ["n", "z", "r", "g", "w", "1", "2", "3", "4", "5"]) {
				await player.page.keyboard.press(key);
			}
			await player.page.waitForTimeout(300);
			for (const page of [st.page, player.page]) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
			}
			expect(commandsSent(player.capture, playerMark)).toEqual([]);
			await expect(player.page.getByRole("dialog")).toHaveCount(0);

			// The physical key decides, not the printed character.
			await dispatchPhysicalKey(st.page, "KeyY", "н");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await dispatchPhysicalKey(st.page, "KeyN", "т");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(player.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			expect(
				commandsSent(st.capture).filter(
					(command) => command.command === "phase.set",
				),
			).toMatchObject([{ payload: { phase: "night" } }]);

			const nameplate = seatLocator(player.page, 1).getByTestId(
				"seat-nameplate",
			);
			await dispatchPhysicalKey(player.page, "KeyD", "в");
			await expect(
				nameplate.getByTestId("deafened-indicator"),
			).toBeVisible();
			await dispatchPhysicalKey(player.page, "KeyD", "в");
			await expect(nameplate.getByTestId("deafened-indicator")).toHaveCount(0);

			await dispatchPhysicalKey(player.page, "Period", "ю");
			await expect(mute).toHaveAttribute("aria-pressed", "true");

			await dispatchPhysicalKey(player.page, "Slash", "ж");
			await expect(
				player.page.getByTestId("shortcuts-overlay"),
			).toBeVisible();
			await player.page.keyboard.press("Escape");
			await expect(
				player.page.getByTestId("shortcuts-overlay"),
			).toHaveCount(0);

			// Q and storyteller 4 are registered only and do nothing yet.
			const stMark = st.capture.sent.length;
			await player.page.keyboard.press("q");
			await expect(player.page.getByRole("dialog")).toHaveCount(0);
			await st.page.keyboard.press("4");
			await expect(st.page.getByRole("dialog")).toHaveCount(0);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await player.page.waitForTimeout(200);
			expect(commandsSent(st.capture, stMark)).toEqual([]);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

	test("L asks to confirm before leaving and clears the session", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Keywell", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const player = await joinPlayerPage(browser, host, "Ines", 1, {
				mic: false,
			});
			context = player.context;
			const storageKey = `clockingham:${host.tableId}`;
			expect(
				await player.page.evaluate(
					(key) => window.localStorage.getItem(key),
					storageKey,
				),
			).toBeTruthy();

			await player.page.keyboard.press("l");
			const confirm = player.page.getByTestId("leave-confirm");
			await expect(confirm).toBeVisible();
			await confirm.getByTestId("cancel-leave").click();
			await expect(confirm).toHaveCount(0);
			await expect(player.page.getByTestId("phase-indicator")).toBeVisible();
			expect(
				await player.page.evaluate(
					(key) => window.localStorage.getItem(key),
					storageKey,
				),
			).toBeTruthy();

			await player.page.keyboard.press("l");
			await expect(confirm).toBeVisible();
			await confirm.getByTestId("confirm-leave").click();
			await expect(player.page.getByTestId("join-screen")).toBeVisible();
			expect(
				await player.page.evaluate(
					(key) => window.localStorage.getItem(key),
					storageKey,
				),
			).toBeNull();
			await player.page.reload();
			await expect(player.page.getByTestId("join-screen")).toBeVisible();
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(context);
			await host.stop();
		}
	});
});
