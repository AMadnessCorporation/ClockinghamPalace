import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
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
});
