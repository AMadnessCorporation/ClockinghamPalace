import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	attachCapture,
	DESKTOP,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { seatLocator } from "./helpers/ui.js";

const DAY_GRADIENT =
	"radial-gradient(rgb(244, 236, 219) 0%, rgb(233, 223, 201) 45%, rgb(214, 199, 166) 100%)";
const NIGHT_GRADIENT =
	"radial-gradient(rgb(36, 24, 56) 0%, rgb(22, 15, 34) 55%, rgb(13, 8, 22) 100%)";

type BoardPhase = "day" | "night";

type BoardSample = {
	day: number;
	night: number;
	dayAnimations: Array<{ duration: number; easing: string }>;
	nightAnimations: Array<{ duration: number; easing: string }>;
};

type ElementStyles = {
	color: string;
	backgroundColor: string;
	backgroundImage: string;
	borderTopColor: string;
	borderTopWidth: string;
	borderTopStyle: string;
};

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

function authTokenOf(capture: { wsSent: string[] }): string {
	const auth = capture.wsSent
		.map(parseMessage)
		.find((message) => message?.type === "auth");
	if (typeof auth?.token !== "string") {
		throw new Error("No auth token captured");
	}
	return auth.token;
}

let wsCommandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCommandCounter += 1;
	const clientMessageId = `m1g1-${wsCommandCounter}`;
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(
			`${host.url.replace(/^http/, "ws")}/api/tables/${encodeURIComponent(host.tableId)}/ws`,
		);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error(`WebSocket command ${command} timed out`));
		}, 5000);
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ type: "auth", token }));
		});
		ws.addEventListener("message", (event) => {
			const raw = (event as MessageEvent).data;
			const text =
				typeof raw === "string"
					? raw
					: Buffer.from(raw as ArrayBuffer).toString("utf8");
			const message = JSON.parse(text) as Record<string, unknown>;
			if (message.type === "welcome") {
				ws.send(
					JSON.stringify({
						type: "command",
						command,
						payload,
						clientMessageId,
					}),
				);
				return;
			}
			if (
				(message.type === "ack" || message.type === "reject") &&
				message.clientMessageId === clientMessageId
			) {
				clearTimeout(timer);
				ws.close();
				if (message.type === "ack") resolve(message);
				else {
					reject(
						new Error(
							`WebSocket command ${command} rejected: ${String(message.code)} ${String(message.message)}`,
						),
					);
				}
			}
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error(`WebSocket command ${command} failed`));
		});
	});
}

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		role: "storyteller" | "player";
		hostToken?: string;
	},
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			...body,
			...(body.role === "storyteller" && !body.hostToken
				? { hostToken: host.hostToken }
				: {}),
		}),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

async function apiClaim(
	host: RunningHost,
	token: string,
	seatNumber: number,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(res.status).toBe(200);
}

async function layerOpacities(
	page: Page,
): Promise<{ day: number | null; night: number | null }> {
	return page.evaluate(() => {
		const read = (testId: string): number | null => {
			const element = document.querySelector(`[data-testid="${testId}"]`);
			if (!element) return null;
			return Number(window.getComputedStyle(element).opacity);
		};
		return {
			day: read("board-layer-day"),
			night: read("board-layer-night"),
		};
	});
}

async function layerBackgrounds(
	page: Page,
): Promise<{ day: string | null; night: string | null }> {
	return page.evaluate(() => {
		const read = (testId: string): string | null => {
			const element = document.querySelector(`[data-testid="${testId}"]`);
			if (!element) return null;
			return window.getComputedStyle(element).backgroundImage;
		};
		return {
			day: read("board-layer-day"),
			night: read("board-layer-night"),
		};
	});
}

async function ellipseColours(
	page: Page,
): Promise<{ background: string; border: string }> {
	return page.evaluate(() => {
		const ellipse = document.querySelector(".ellipse");
		if (!ellipse) return { background: "", border: "" };
		const style = window.getComputedStyle(ellipse);
		return {
			background: style.backgroundColor,
			border: style.borderTopColor,
		};
	});
}

async function expectBoardPhase(
	page: Page,
	phase: BoardPhase,
	timeout = 5000,
): Promise<void> {
	const expected =
		phase === "day" ? { day: 1, night: 0 } : { day: 0, night: 1 };
	await expect
		.poll(
			async () => {
				const opacities = await layerOpacities(page);
				if (opacities.day === null || opacities.night === null) return null;
				return {
					day: Math.round(opacities.day * 100) / 100,
					night: Math.round(opacities.night * 100) / 100,
				};
			},
			{ timeout, message: `board layers should show the ${phase} phase` },
		)
		.toEqual(expected);
}

async function expectDefaultLayers(page: Page): Promise<void> {
	await expect(page.getByTestId("board-layer-day")).toHaveCount(1);
	await expect(page.getByTestId("board-layer-night")).toHaveCount(1);
	expect(await layerBackgrounds(page)).toEqual({
		day: DAY_GRADIENT,
		night: NIGHT_GRADIENT,
	});
}

async function expectEllipsePhase(page: Page, phase: BoardPhase): Promise<void> {
	expect(await ellipseColours(page)).toEqual(
		phase === "day"
			? { background: "rgb(221, 208, 179)", border: "rgb(201, 185, 147)" }
			: { background: "rgb(24, 17, 38)", border: "rgba(58, 44, 82, 0.5)" },
	);
}

async function opacityAnimations(
	page: Page,
): Promise<Array<{ target: string; duration: number; easing: string }>> {
	return page.evaluate(() => {
		const results: Array<{
			target: string;
			duration: number;
			easing: string;
		}> = [];
		for (const testId of ["board-layer-day", "board-layer-night"]) {
			const element = document.querySelector(`[data-testid="${testId}"]`);
			if (!element) continue;
			for (const animation of element.getAnimations()) {
				const effect =
					animation.effect instanceof KeyframeEffect
						? animation.effect
						: null;
				if (!effect) continue;
				const timing = effect.getTiming();
				const frames = effect.getKeyframes();
				const transitionProperty = (animation as CSSTransition)
					.transitionProperty;
				const animatesOpacity =
					transitionProperty === "opacity" ||
					frames.some((frame) => "opacity" in frame);
				if (!animatesOpacity) continue;
				results.push({
					target: testId,
					duration: Number(timing.duration),
					easing: String(timing.easing),
				});
			}
		}
		return results;
	});
}

async function startBoardSampler(page: Page): Promise<void> {
	await page.evaluate(() => {
		const holder = window as unknown as {
			__boardSamples?: BoardSample[];
			__boardSampling?: boolean;
		};
		const readAnimations = (
			element: Element,
		): Array<{ duration: number; easing: string }> => {
			const values: Array<{ duration: number; easing: string }> = [];
			for (const animation of element.getAnimations()) {
				const effect =
					animation.effect instanceof KeyframeEffect
						? animation.effect
						: null;
				if (!effect) continue;
				const timing = effect.getTiming();
				const frames = effect.getKeyframes();
				const transitionProperty = (animation as CSSTransition)
					.transitionProperty;
				if (
					transitionProperty === "opacity" ||
					frames.some((frame) => "opacity" in frame)
				) {
					values.push({
						duration: Number(timing.duration),
						easing: String(timing.easing),
					});
				}
			}
			return values;
		};
		holder.__boardSamples = [];
		holder.__boardSampling = true;
		const tick = () => {
			if (!holder.__boardSampling) return;
			const day = document.querySelector(
				'[data-testid="board-layer-day"]',
			);
			const night = document.querySelector(
				'[data-testid="board-layer-night"]',
			);
			if (day && night) {
				holder.__boardSamples?.push({
					day: Number(window.getComputedStyle(day).opacity),
					night: Number(window.getComputedStyle(night).opacity),
					dayAnimations: readAnimations(day),
					nightAnimations: readAnimations(night),
				});
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

async function collectBoardSamples(page: Page): Promise<BoardSample[]> {
	return page.evaluate(() => {
		const holder = window as unknown as {
			__boardSampling?: boolean;
			__boardSamples?: BoardSample[];
		};
		holder.__boardSampling = false;
		return holder.__boardSamples ?? [];
	});
}

function installFadeRecorder(): void {
	const holder = window as unknown as {
		__fadeViolations?: number;
		__fadeRecording?: boolean;
	};
	holder.__fadeViolations = 0;
	holder.__fadeRecording = true;
	const animatingOpacity = (element: Element): boolean =>
		element.getAnimations().some((animation) => {
			const effect =
				animation.effect instanceof KeyframeEffect
					? animation.effect
					: null;
			if (!effect) return false;
			const frames = effect.getKeyframes();
			const transitionProperty = (animation as CSSTransition)
				.transitionProperty;
			return (
				transitionProperty === "opacity" ||
				frames.some((frame) => "opacity" in frame)
			);
		});
	const tick = () => {
		if (!holder.__fadeRecording) return;
		const day = document.querySelector('[data-testid="board-layer-day"]');
		const night = document.querySelector(
			'[data-testid="board-layer-night"]',
		);
		if (day && night) {
			const dayOpacity = Number(window.getComputedStyle(day).opacity);
			const nightOpacity = Number(window.getComputedStyle(night).opacity);
			const inBetween = (value: number) => value > 0.001 && value < 0.999;
			if (
				inBetween(dayOpacity) ||
				inBetween(nightOpacity) ||
				animatingOpacity(day) ||
				animatingOpacity(night)
			) {
				holder.__fadeViolations = (holder.__fadeViolations ?? 0) + 1;
			}
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

function installSocketTracker(): void {
	const NativeWebSocket = window.WebSocket;
	const sockets: WebSocket[] = [];
	(window as unknown as { __testSockets?: WebSocket[] }).__testSockets =
		sockets;
	const WrappedWebSocket = function (
		this: unknown,
		url: string | URL,
		protocols?: string | string[],
	): WebSocket {
		const socket =
			protocols === undefined
				? new NativeWebSocket(url)
				: new NativeWebSocket(url, protocols);
		sockets.push(socket);
		return socket;
	} as unknown as typeof WebSocket;
	WrappedWebSocket.prototype = NativeWebSocket.prototype;
	Object.assign(WrappedWebSocket, {
		CONNECTING: NativeWebSocket.CONNECTING,
		OPEN: NativeWebSocket.OPEN,
		CLOSING: NativeWebSocket.CLOSING,
		CLOSED: NativeWebSocket.CLOSED,
	});
	(window as unknown as { WebSocket: typeof WebSocket }).WebSocket =
		WrappedWebSocket;
}

async function fadeViolations(page: Page): Promise<number> {
	return page.evaluate(
		() =>
			(window as unknown as { __fadeViolations?: number })
				.__fadeViolations ?? 0,
	);
}

async function resetFadeViolations(page: Page): Promise<void> {
	await page.evaluate(() => {
		(window as unknown as { __fadeViolations?: number }).__fadeViolations = 0;
	});
}

async function styleOf(page: Page, selector: string): Promise<ElementStyles> {
	return page.evaluate((sel) => {
		const element = document.querySelector(sel);
		if (!element) throw new Error(`Missing element: ${sel}`);
		const style = window.getComputedStyle(element);
		return {
			color: style.color,
			backgroundColor: style.backgroundColor,
			backgroundImage: style.backgroundImage,
			borderTopColor: style.borderTopColor,
			borderTopWidth: style.borderTopWidth,
			borderTopStyle: style.borderTopStyle,
		};
	}, selector);
}

type Rgba = { r: number; g: number; b: number; a: number };

function parseCssColor(value: string): Rgba | null {
	const rgbaMatch = /rgba?\(([^)]+)\)/i.exec(value);
	if (rgbaMatch) {
		const parts = rgbaMatch[1]
			.split(/[\s,/]+/)
			.filter(Boolean)
			.map(Number);
		if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
			return {
				r: parts[0],
				g: parts[1],
				b: parts[2],
				a:
					parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1,
			};
		}
	}
	const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
	if (hex) {
		return {
			r: Number.parseInt(hex[1].slice(0, 2), 16),
			g: Number.parseInt(hex[1].slice(2, 4), 16),
			b: Number.parseInt(hex[1].slice(4, 6), 16),
			a: 1,
		};
	}
	return null;
}

function relativeLuminance(color: Rgba): number {
	const channels = [color.r, color.g, color.b]
		.map((channel) => channel / 255)
		.map((channel) =>
			channel <= 0.04045
				? channel / 12.92
				: ((channel + 0.055) / 1.055) ** 2.4,
		);
	return (
		0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
	);
}

function contrastAgainstDay(color: string): number {
	const parsed = parseCssColor(color);
	if (!parsed) throw new Error(`Could not parse colour: ${color}`);
	const background: Rgba = { r: 244, g: 236, b: 219, a: 1 };
	const alpha = parsed.a;
	const composited: Rgba = {
		r: parsed.r * alpha + background.r * (1 - alpha),
		g: parsed.g * alpha + background.g * (1 - alpha),
		b: parsed.b * alpha + background.b * (1 - alpha),
		a: 1,
	};
	const foregroundLuminance = relativeLuminance(composited);
	const backgroundLuminance = relativeLuminance(background);
	return (
		(Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
		(Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
	);
}

function expectDayContrast(color: string, label: string): void {
	expect(
		contrastAgainstDay(color),
		`${label} (${color}) against #f4ecdb`,
	).toBeGreaterThanOrEqual(4.5);
}

async function showVictory(
	page: Page,
	winner: "good" | "evil",
): Promise<void> {
	await page.keyboard.press("w");
	const panel = page.getByTestId("game-result-panel");
	await expect(panel).toBeVisible();
	await panel
		.getByTestId(winner === "good" ? "victory-good" : "victory-evil")
		.click();
	await expect(panel).toHaveCount(0);
	await expect(page.getByTestId("victory-banner")).toBeVisible();
}

test.describe("M1g.1 day and night board backgrounds", () => {
	test("setup, day, night and game over map to the right board layers for every role and on phones", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const juno = await joinPlayer(browser, host, "Juno", 2, PHONE);
			contexts.push(juno.context);
			const pages = [st.page, ines.page, sora.page, juno.page];

			// Setup (pre-game) uses day on every screen, including the phone layout.
			for (const page of pages) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expectBoardPhase(page, "day");
				await expectDefaultLayers(page);
				await expectEllipsePhase(page, "day");
			}

			// Night uses night everywhere.
			await st.page.keyboard.press("n");
			for (const page of pages) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await expectBoardPhase(page, "night");
				await expectDefaultLayers(page);
				await expectEllipsePhase(page, "night");
			}

			// Game over keeps the phase the game ended in: night.
			await wsCommand(host, authTokenOf(st.capture), "reveal.start", {
				countdownSeconds: 300,
			});
			await expect(st.page.getByTestId("reveal-panel")).toBeVisible();
			await showVictory(st.page, "evil");
			for (const page of pages) {
				await expect(page.getByTestId("victory-banner")).toBeVisible();
				await expectBoardPhase(page, "night");
				await expectEllipsePhase(page, "night");
			}

			// Day phase after starting the game, then game over by day.
			await wsCommand(host, authTokenOf(st.capture), "victory.hide", {});
			await expect(st.page.getByTestId("victory-banner")).toHaveCount(0);
			await st.page.keyboard.press("n");
			for (const page of pages) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expectBoardPhase(page, "day");
				await expectDefaultLayers(page);
				await expectEllipsePhase(page, "day");
			}
			await showVictory(st.page, "good");
			for (const page of pages) {
				await expect(page.getByTestId("victory-banner")).toBeVisible();
				await expectBoardPhase(page, "day");
				await expectEllipsePhase(page, "day");
			}

			for (const joined of [st, ines, sora, juno]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("changing phase fades both layers' opacity over 1 s with an ease-in-out curve", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStoryteller(browser, host);
			context = st.context;
			await expectBoardPhase(st.page, "day");
			await startBoardSampler(st.page);
			await st.page.evaluate(
				() =>
					new Promise<void>((resolve) =>
						requestAnimationFrame(() =>
							requestAnimationFrame(() => resolve()),
						),
					),
			);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expectBoardPhase(st.page, "night");
			await st.page.waitForTimeout(250);
			const samples = await collectBoardSamples(st.page);
			expect(samples.length).toBeGreaterThan(5);
			expect(
				samples.some(
					(sample) =>
						sample.day > 0.05 &&
						sample.day < 0.95 &&
						sample.night > 0.05 &&
						sample.night < 0.95,
				),
				"both layers should be mid-fade at the same time",
			).toBe(true);
			const dayAnimations = samples.flatMap(
				(sample) => sample.dayAnimations,
			);
			const nightAnimations = samples.flatMap(
				(sample) => sample.nightAnimations,
			);
			expect(dayAnimations.length).toBeGreaterThan(0);
			expect(nightAnimations.length).toBeGreaterThan(0);
			for (const animation of [...dayAnimations, ...nightAnimations]) {
				expect(animation.duration).toBe(1000);
				expect(animation.easing).toBe("ease-in-out");
			}
			expect(await opacityAnimations(st.page)).toEqual([]);
			expect(await layerOpacities(st.page)).toEqual({ day: 0, night: 1 });
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("reduced motion switches the phase layers instantly", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			context = await browser.newContext({
				viewport: DESKTOP,
				reducedMotion: "reduce",
			});
			await context.addInitScript(installFadeRecorder);
			const page = await context.newPage();
			const capture = attachCapture(page);
			await page.goto(host.hostUrl);
			await page.getByLabel(/display name/i).fill("Rae");
			await page
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(page.getByTestId("join-screen")).toBeHidden();
			await expect(page.getByTestId("board")).toBeVisible();
			await expectBoardPhase(page, "day");

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			expect(await layerOpacities(page)).toEqual({ day: 0, night: 1 });
			expect(await opacityAnimations(page)).toEqual([]);

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			expect(await layerOpacities(page)).toEqual({ day: 1, night: 0 });
			expect(await opacityAnimations(page)).toEqual([]);

			await page.waitForTimeout(250);
			expect(await fadeViolations(page)).toBe(0);
			expect(capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("joining, reloading and reconnecting show the current phase with no fade", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const stToken = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
			});
			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			context = await browser.newContext({ viewport: DESKTOP });
			await context.addInitScript(installFadeRecorder);
			await context.addInitScript(installSocketTracker);
			const page = await context.newPage();
			await page.goto(host.joinUrl);
			await page.getByLabel(/display name/i).fill("Ines");
			await page
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(page.getByTestId("join-screen")).toBeHidden();
			const seat = seatLocator(page, 1);
			await seat.getByTestId("seat-tile").click();
			await expect(seat).toHaveAttribute("data-occupied", "true");
			await expect(page.getByTestId("board")).toBeVisible();

			// Join at night: current phase immediately, no fade.
			expect(await layerOpacities(page)).toEqual({ day: 0, night: 1 });
			await page.waitForTimeout(300);
			expect(await fadeViolations(page)).toBe(0);

			// Reload at night: current phase immediately, no fade.
			await page.reload();
			await expect(page.getByTestId("board")).toBeVisible();
			expect(await layerOpacities(page)).toEqual({ day: 0, night: 1 });
			await page.waitForTimeout(300);
			expect(await fadeViolations(page)).toBe(0);

			// Reconnect after the phase changed while disconnected: no fade.
			await wsCommand(host, stToken, "phase.set", { phase: "day" });
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await expectBoardPhase(page, "day");
			await page.waitForTimeout(250);
			await resetFadeViolations(page);
			await context.setOffline(true);
			await page.evaluate(() => {
				const sockets =
					(window as unknown as { __testSockets?: WebSocket[] })
						.__testSockets ?? [];
				const socket = sockets.at(-1);
				if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
			});
			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await context.setOffline(false);
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
				{ timeout: 25000 },
			);
			await page.waitForTimeout(1300);
			expect(await layerOpacities(page)).toEqual({ day: 0, night: 1 });
			expect(await fadeViolations(page)).toBe(0);
			expect(await opacityAnimations(page)).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("on-board day colours clear 4.5:1 against #f4ecdb while panels, tiles and tokens keep their colours", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const teoToken = await apiJoin(host, { name: "Teo", role: "player" });
			await apiClaim(host, teoToken, 1);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			await expect
				.poll(() =>
					st.capture.wsSent.some(
						(raw) => parseMessage(raw)?.type === "auth",
					),
				)
				.toBe(true);
			const stToken = authTokenOf(st.capture);

			const playerContext = await browser.newContext({ viewport: DESKTOP });
			contexts.push(playerContext);
			const playerPage = await playerContext.newPage();
			const playerCapture = attachCapture(playerPage);
			await playerPage.goto(host.joinUrl);
			await playerPage.getByLabel(/display name/i).fill("Ines");
			await playerPage
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(playerPage.getByTestId("join-screen")).toBeHidden();
			await expect(playerPage.getByTestId("board")).toBeVisible();

			const promptHeading = playerPage.locator(".center-prompt h2");
			const promptSubline = playerPage.locator(".center-prompt p");
			await expect(promptHeading).toBeVisible();
			await expect(promptSubline).toBeVisible();
			const headingStyle = await styleOf(playerPage, ".center-prompt h2");
			expect(headingStyle.color).toBe("rgb(42, 31, 61)");
			expectDayContrast(headingStyle.color, "centre phase heading");
			const sublineStyle = await styleOf(playerPage, ".center-prompt p");
			expect(sublineStyle.color).toBe("rgb(90, 74, 117)");
			expectDayContrast(sublineStyle.color, "centre phase sub-line");

			await wsCommand(host, stToken, "character.assign", {
				seatNumber: 1,
				character: {
					id: "clairvoyant",
					name: "Clairvoyant",
					type: "townsfolk",
				},
			});
			await wsCommand(host, stToken, "reminder.add", {
				seatNumber: 1,
				reminder: { kind: "custom", text: "Note" },
			});
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toBeVisible();
			await expect(
				seatLocator(st.page, 1).getByTestId("reminder-count-badge"),
			).toBeVisible();

			const addReminderSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="add-reminder"]';
			const dayAddStyle = await styleOf(st.page, addReminderSelector);
			expect(dayAddStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
			expectDayContrast(dayAddStyle.color, "empty reminder + slot glyph");
			if (Number.parseFloat(dayAddStyle.borderTopWidth) > 0) {
				expectDayContrast(
					dayAddStyle.borderTopColor,
					"empty reminder + slot outline",
				);
			}

			const customChipSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="reminder-chip"][data-reminder-kind="custom"]';
			const customChip = st.page.locator(customChipSelector);
			await seatLocator(st.page, 1).hover();
			await expect(customChip).toBeVisible();
			const dayChipStyle = await styleOf(st.page, customChipSelector);
			expect(dayChipStyle.borderTopStyle).toBe("dashed");
			expectDayContrast(
				dayChipStyle.borderTopColor,
				"custom note dashed outline",
			);

			await st.page.getByTestId("storytelling-controls").click();
			await st.page
				.getByTestId("storytelling-controls-menu")
				.getByTestId("toolbar-pointing")
				.click();
			await expect(
				st.page.getByTestId("pointing-current-selection"),
			).toBeVisible();
			const selectionStyle = await styleOf(
				st.page,
				'[data-testid="pointing-current-selection"]',
			);
			expectDayContrast(selectionStyle.color, "pointing centre heading");
			const hintStyle = await styleOf(st.page, ".pointing-hint");
			expectDayContrast(hintStyle.color, "pointing centre sub-line");
			await st.page
				.getByTestId("pointing-panel")
				.getByTestId("pointing-close")
				.click();
			await expect(st.page.getByTestId("pointing-panel")).toHaveCount(0);

			await wsCommand(host, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			});
			await expect(st.page.getByTestId("nomination-clock")).toBeVisible();
			const clockMarking = await st.page.evaluate(() => {
				const clock = document.querySelector(
					'[data-testid="nomination-clock"]',
				);
				if (!clock) return null;
				const style = window.getComputedStyle(clock, "::before");
				return {
					background: style.backgroundColor,
					border: style.borderTopColor,
					borderWidth: style.borderTopWidth,
				};
			});
			expect(clockMarking).not.toBeNull();
			if (!clockMarking) throw new Error("clock marking missing");
			expectDayContrast(
				clockMarking.background,
				"clock-face marking fill",
			);
			if (Number.parseFloat(clockMarking.borderWidth) > 0) {
				expectDayContrast(
					clockMarking.border,
					"clock-face marking outline",
				);
			}

			const panelSelector = '[data-testid="nomination-panel"]';
			const panelStyle = await styleOf(st.page, panelSelector);
			expect(panelStyle.backgroundColor).toBe("rgb(18, 12, 28)");

			const voiceSelector = '[data-testid="voice-panel"]';
			const tileSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="seat-tile"]';
			const tokenSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="token-official"]';
			const dayVoice = await styleOf(st.page, voiceSelector);
			const dayTile = await styleOf(st.page, tileSelector);
			const dayToken = await styleOf(st.page, tokenSelector);

			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await expect(playerPage.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expectBoardPhase(st.page, "night");
			await expectBoardPhase(playerPage, "night");

			const nightHeading = await styleOf(playerPage, ".center-prompt h2");
			expect(nightHeading.color).toBe("rgb(239, 232, 247)");
			const nightSubline = await styleOf(playerPage, ".center-prompt p");
			expect(nightSubline.color).toBe("rgb(203, 191, 224)");

			expect(await styleOf(st.page, voiceSelector)).toEqual(dayVoice);
			expect(await styleOf(st.page, tileSelector)).toEqual(dayTile);
			expect(await styleOf(st.page, tokenSelector)).toEqual(dayToken);

			const nightAddStyle = await styleOf(st.page, addReminderSelector);
			expect(nightAddStyle.backgroundColor).toBe("rgb(36, 26, 53)");
			expect(nightAddStyle.color).toBe("rgb(239, 232, 247)");
			expect(nightAddStyle.borderTopColor).toBe("rgb(58, 44, 82)");
			await seatLocator(st.page, 1).hover();
			await expect(customChip).toBeVisible();
			const nightChipStyle = await styleOf(st.page, customChipSelector);
			expect(nightChipStyle.borderTopStyle).toBe("dashed");
			expect(nightChipStyle.borderTopColor).toBe("rgb(58, 44, 82)");

			// Dusk clears the day nomination; a night nomination keeps dark styling.
			await wsCommand(host, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			});
			await expect(st.page.getByTestId("nomination-clock")).toBeVisible();
			expect((await styleOf(st.page, panelSelector)).backgroundColor).toBe(
				"rgb(18, 12, 28)",
			);
			const nightClockMarking = await st.page.evaluate(() => {
				const clock = document.querySelector(
					'[data-testid="nomination-clock"]',
				);
				if (!clock) return null;
				const style = window.getComputedStyle(clock, "::before");
				return {
					background: style.backgroundColor,
					border: style.borderTopColor,
				};
			});
			expect(nightClockMarking).toEqual({
				background: "rgb(18, 12, 28)",
				border: "rgb(240, 180, 90)",
			});

			expect(st.capture.errors).toEqual([]);
			expect(playerCapture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", viewport: DESKTOP },
		{ name: "phone", viewport: PHONE },
	] as const;

	for (const variant of variants) {
		test(`one board in day and night has a visual baseline at ${variant.name} width`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let playerContext: BrowserContext | null = null;
			try {
				const stToken = await apiJoin(host, {
					name: "Rae",
					role: "storyteller",
				});
				await apiJoin(host, { name: "Quinn", role: "storyteller" });
				for (const [name, seat] of [
					["Teo", 2],
					["Juno", 3],
					["Bram", 4],
				] as const) {
					const token = await apiJoin(host, { name, role: "player" });
					await apiClaim(host, token, seat);
				}
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 1,
					character: {
						id: "peeping-tom",
						name: "Peeping Tom",
						type: "townsfolk",
					},
				});
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 2,
					character: { id: "cook", name: "Cook", type: "townsfolk" },
				});
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 3,
					character: {
						id: "devil",
						name: "Devil",
						type: "demon",
					},
				});
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 4,
					character: { id: "friar", name: "Friar", type: "townsfolk" },
				});
				const ines = await joinPlayer(browser, host, "Ines", 1, variant.viewport);
				playerContext = ines.context;
				const page = ines.page;
				await wsCommand(host, stToken, "alignment.set", {
					seatNumber: 1,
					alignment: "good",
				});
				await wsCommand(host, stToken, "distribute", {});
				await expect(page.getByTestId("character-reveal")).toHaveCount(0);
				await expect(page.getByTestId("acknowledge-character")).toHaveCount(0);
				await expect(
					seatLocator(page, 1).getByTestId("token-own"),
				).toHaveText("Peeping Tom");

				// Setup -> night starts the game, then dawn shows the day phase.
				await wsCommand(host, stToken, "phase.set", { phase: "night" });
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wsCommand(host, stToken, "phase.set", { phase: "day" });
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expectBoardPhase(page, "day");
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`board-day-${variant.name}.png`,
					{ animations: "disabled", maxDiffPixels: 20 },
				);

				await wsCommand(host, stToken, "phase.set", { phase: "night" });
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await expectBoardPhase(page, "night");
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`board-night-${variant.name}.png`,
					{ animations: "disabled", maxDiffPixels: 20 },
				);
				expect(ines.capture.errors).toEqual([]);
			} finally {
				await playerContext?.close();
				await host.stop();
			}
		});
	}
});
