import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import {
	dragPanel,
	expectPanelMoved,
	expectPanelOnScreen,
	expectSamePlace,
	panelHandle,
	storedPanelPosition,
} from "./helpers/ui.js";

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

type InitScript = () => void;

type CapturedTraffic = {
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = { errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	return capture;
}

function countTimerSounds(): void {
	const holder = window as unknown as { __timerSounds?: number };
	holder.__timerSounds = 0;
	const bump = () => {
		holder.__timerSounds = (holder.__timerSounds ?? 0) + 1;
	};
	const oscillatorProto = window.OscillatorNode?.prototype;
	if (oscillatorProto) {
		const original = oscillatorProto.start;
		oscillatorProto.start = function (this: OscillatorNode, when?: number) {
			bump();
			if (when === undefined) return original.call(this);
			return original.call(this, when);
		};
	}
	const bufferProto = window.AudioBufferSourceNode?.prototype;
	if (bufferProto) {
		const original = bufferProto.start;
		bufferProto.start = function (
			this: AudioBufferSourceNode,
			when?: number,
			offset?: number,
			duration?: number,
		) {
			bump();
			if (duration !== undefined) {
				return original.call(this, when ?? 0, offset ?? 0, duration);
			}
			if (offset !== undefined) return original.call(this, when ?? 0, offset);
			if (when !== undefined) return original.call(this, when);
			return original.call(this);
		};
	}
	if (window.HTMLMediaElement?.prototype) {
		const original = window.HTMLMediaElement.prototype.play;
		window.HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
			bump();
			return original.call(this);
		};
	}
}

async function readTimerSounds(page: Page): Promise<number> {
	return page.evaluate(
		() => (window as unknown as { __timerSounds?: number }).__timerSounds ?? 0,
	);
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
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		permissions: ["microphone"],
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

async function closeContext(context: BrowserContext | null): Promise<void> {
	await context?.close();
}

test.describe("M1d.5 storyteller timer", () => {
	test("Z opens the timer for storytellers, starts a shared countdown that survives reload, and cancels", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Timerwell", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;

			// Z is storyteller-only.
			await player.page.keyboard.press("z");
			await expect(player.page.getByTestId("timer-dialog")).toHaveCount(0);

			await st.page.keyboard.press("z");
			const dialog = st.page.getByTestId("timer-dialog");
			await expect(dialog).toBeVisible();
			await expect(dialog.getByTestId("timer-sound")).toBeChecked();
			await expect(
				dialog.getByTestId("timer-pause-during-nominations"),
			).toBeChecked();
			await expect(dialog.getByTestId("timer-minutes")).toHaveAttribute(
				"max",
				"60",
			);

			await st.page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);

			await st.page.keyboard.press("z");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("timer-minutes").fill("5");
			await dialog.getByTestId("timer-title").fill("Discussion");
			await dialog.getByTestId("start-timer").click();
			await expect(dialog).toHaveCount(0);

			const stDisplay = st.page.getByTestId("timer-display");
			const playerDisplay = player.page.getByTestId("timer-display");
			await expect(stDisplay).toBeVisible();
			await expect(playerDisplay).toBeVisible();
			await expect(stDisplay).toContainText("Discussion");
			await expect(playerDisplay).toContainText("Discussion");
			await expect(stDisplay).toHaveAttribute("data-status", "running");
			await expect(playerDisplay).toHaveAttribute("data-status", "running");
			const endsAt = await stDisplay.getAttribute("data-ends-at");
			expect(endsAt).toBeTruthy();
			await expect(playerDisplay).toHaveAttribute(
				"data-ends-at",
				endsAt ?? "",
			);

			// A refresh finds the same running countdown, not a reset one.
			await player.page.reload();
			await expect(player.page.getByTestId("join-screen")).toBeHidden();
			const reloadedDisplay = player.page.getByTestId("timer-display");
			await expect(reloadedDisplay).toBeVisible();
			await expect(reloadedDisplay).toContainText("Discussion");
			await expect(reloadedDisplay).toHaveAttribute(
				"data-ends-at",
				endsAt ?? "",
			);
			await expect(reloadedDisplay).toHaveAttribute("data-status", "running");

			// The storyteller can cancel the timer from the same dialog.
			await st.page.keyboard.press("z");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("cancel-timer").click();
			await expect(st.page.getByTestId("timer-display")).toHaveCount(0);
			await expect(player.page.getByTestId("timer-display")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await closeContext(playerContext);
			await host.stop();
		}
	});

test("the timer display moves by dragging it, keeps its place while it ticks, through a resize and across cancelling and starting a new timer, stays on screen and resets on a double-click", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Timerwell", seats: 5 });
		let stContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const page = st.page;
			await page.keyboard.press("z");
			const dialog = page.getByTestId("timer-dialog");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("timer-minutes").fill("2");
			await dialog.getByTestId("start-timer").click();
			await expect(dialog).toHaveCount(0);

			const display = page.getByTestId("timer-display");
			await expect(display).toBeVisible();
			await expect(display).toHaveAttribute("data-movable", "timer-display");
			const defaultBox = await display.boundingBox();
			expect(defaultBox).not.toBeNull();

			const drag = await dragPanel(page, display, "timer-display", -400, 200);
			expectPanelMoved(drag, -400, 200);
			expect(
				await storedPanelPosition(page, host.tableId, "timer-display"),
			).not.toBeNull();

			// Ticking updates the display without moving it.
			await expect(display).toHaveText(/^1:5\d$/, { timeout: 6000 });
			expectSamePlace(drag.after, await display.boundingBox());

			await page.setViewportSize({ width: 900, height: 600 });
			await expectPanelOnScreen(page, display);
			await page.setViewportSize({ width: 1440, height: 900 });
			expectSamePlace(drag.after, await display.boundingBox());

			// Cancelling and starting another timer keeps the place.
			await page.keyboard.press("z");
			await dialog.getByTestId("cancel-timer").click();
			await expect(display).toHaveCount(0);
			await page.keyboard.press("z");
			await dialog.getByTestId("start-timer").click();
			await expect(display).toBeVisible();
			expectSamePlace(drag.after, await display.boundingBox());

			await dragPanel(page, display, "timer-display", 5000, 5000);
			await expectPanelOnScreen(page, display);
			await panelHandle(page, "timer-display").dblclick();
			expectSamePlace(defaultBox, await display.boundingBox());
			await page.keyboard.press("z");
			await dialog.getByTestId("cancel-timer").click();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await host.stop();
		}
	});

	test("plays a sound at zero when the timer finishes", async ({ browser }) => {
		const host = await startHost({ name: "Timerwell", seats: 5 });
		let stContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host, countTimerSounds);
			stContext = st.context;

			await st.page.keyboard.press("z");
			const dialog = st.page.getByTestId("timer-dialog");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("timer-minutes").fill("0.05");
			await dialog.getByTestId("start-timer").click();

			const display = st.page.getByTestId("timer-display");
			await expect(display).toBeVisible();
			await expect(display).toHaveAttribute("data-status", "finished", {
				timeout: 10_000,
			});
			expect(await readTimerSounds(st.page)).toBeGreaterThan(0);

			// Reloading a page that shows an already-finished timer does not replay the sound.
			await st.page.reload();
			await expect(st.page.getByTestId("join-screen")).toBeHidden();
			await expect(st.page.getByTestId("timer-display")).toHaveAttribute(
				"data-status",
				"finished",
			);
			await st.page.waitForTimeout(500);
			expect(await readTimerSounds(st.page)).toBe(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await closeContext(stContext);
			await host.stop();
		}
	});
});
