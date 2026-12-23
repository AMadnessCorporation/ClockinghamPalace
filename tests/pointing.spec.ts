import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import {
	clickSeatTile,
	dragPanel,
	ensureGameStarted,
	expectPanelMoved,
	expectPanelOnScreen,
	expectSamePlace,
	panelHandle,
	seatLocator,
	storedPanelPosition,
} from "./helpers/ui.js";

// The fake microphone's beep randomly toggles speaking borders; pin them for the picture.
const STABLE_SPEAKING_STYLE =
	".storyteller-tile.speaking .storyteller-square { border-color: #8a7bd8 !important; } " +
	".seat-tile.occupied.speaking:not(.mine) { border-color: #3a2c52 !important; } " +
	".seat-tile.occupied.mine.speaking { border-color: #6ea8ff !important; }";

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
		body: JSON.stringify(body),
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

async function seededTable(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<void> {
	for (const [name, seatNumber] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seatNumber);
	}
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({
		viewport,
		permissions: ["microphone"],
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	options: {
		viewport?: { width: number; height: number };
		withoutMic?: boolean;
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
		...(options.withoutMic ? {} : { permissions: ["microphone"] }),
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", {
			name: options.withoutMic ? /join without microphone/i : /^join$/i,
		})
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openSeatMenu(page: Page, seatNumber: number): Promise<Locator> {
	await ensureGameStarted(page);
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("data-seat", String(seatNumber));
	return menu;
}

async function assignViaSetup(
	page: Page,
	characters: Array<[number, string]>,
): Promise<void> {
	await page.keyboard.press("5");
	const setup = page.getByTestId("setup-screen");
	await expect(setup).toBeVisible();
	for (const [seatNumber, characterId] of characters) {
		await setup
			.locator(
				`[data-testid="setup-seat-row"][data-seat="${seatNumber}"] [data-testid="setup-seat-official-select"]`,
			)
			.selectOption(characterId);
	}
}

async function openPointingFromControls(page: Page): Promise<void> {
	await page.getByTestId("storytelling-controls").click();
	const menu = page.getByTestId("storytelling-controls-menu");
	await expect(menu).toBeVisible();
	await expect(menu.getByTestId("toolbar-pointing")).toBeVisible();
	await menu.getByTestId("toolbar-pointing").click();
	await expect(menu).toHaveCount(0);
}

function pointingPanel(page: Page): Locator {
	return page.getByTestId("pointing-panel");
}

function currentSelection(page: Page): Locator {
	return page.getByTestId("pointing-current-selection");
}

function countdownDisplay(page: Page): Locator {
	return page.getByTestId("pointing-countdown-display");
}

function handAt(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("pointing-hand");
}

function xAt(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("pointing-x");
}

function rotationAngle(style: string | null): number {
	const match = /rotate\((-?[\d.]+)deg\)/.exec(style ?? "");
	if (!match) throw new Error(`expected a rotate(deg) style, got ${style}`);
	return Number(match[1]);
}

async function expectPointingGone(pages: Page[]): Promise<void> {
	for (const page of pages) {
		for (const testid of [
			"pointing-panel",
			"pointing-current-selection",
			"pointing-countdown-display",
			"pointing-chosen",
			"pointing-x",
			"pointing-hand",
		]) {
			await expect(page.getByTestId(testid)).toHaveCount(0);
		}
	}
}

test.describe("M1e.1 pointing countdown", () => {
	test("a pointing-flag character adds <Character>: Choose player at the top of their seat menu; eligible seats show X, point with a rotated hand, change and withdraw, and everyone sees the live Current selection", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;

			await assignViaSetup(st.page, [[1, "hero"]]);
			await st.page.keyboard.press("Escape");
			await expect(st.page.getByTestId("setup-screen")).toHaveCount(0);

			const menu = await openSeatMenu(st.page, 1);
			const firstItem = menu.locator(".seat-menu-item").first();
			await expect(firstItem).toHaveText("Hero: Choose player");
			await expect(firstItem).toHaveAttribute("data-testid", "menu-pointing");
			await menu.getByTestId("menu-pointing").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);

			const panel = pointingPanel(st.page);
			await expect(panel).toBeVisible();
			await expect(panel.getByTestId("pointing-countdown")).toHaveText(
				"Countdown",
			);
			await expect(panel.getByTestId("pointing-close")).toHaveText("Close");

			// The seat-menu item is not offered again while pointing is open.
			const reopenedMenu = await openSeatMenu(st.page, 1);
			await expect(reopenedMenu.getByTestId("menu-pointing")).toHaveCount(0);
			await clickSeatTile(st.page, 1);
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);

			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: —",
				);
				await expect(page.locator(".pointing-hint")).toHaveText(
					"Click a token to point; change or withdraw until FREEZE.",
				);
				for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
					await expect(xAt(page, seatNumber)).toBeVisible();
				}
			}

			// Ines points at Teo (seat 3); the hand rotates toward the target.
			await clickSeatTile(ines.page, 3);
			const inesHand = handAt(st.page, 1);
			await expect(inesHand).toBeVisible();
			await expect(inesHand).toHaveAttribute("data-target-seat", "3");
			await expect(xAt(st.page, 1)).toHaveCount(0);
			await expect(xAt(ines.page, 1)).toHaveCount(0);
			const angleAtTeo = rotationAngle(await inesHand.getAttribute("style"));
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: Teo",
				);
			}

			// Changing the target moves and rotates the hand.
			await clickSeatTile(ines.page, 4);
			await expect(inesHand).toHaveAttribute("data-target-seat", "4");
			const angleAtBram = rotationAngle(await inesHand.getAttribute("style"));
			expect(angleAtBram).not.toBe(angleAtTeo);
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Bram",
			);

			await clickSeatTile(ines.page, 3);
			await expect(inesHand).toHaveAttribute("data-target-seat", "3");
			await clickSeatTile(priya.page, 3);
			await expect(handAt(st.page, 2)).toHaveAttribute("data-target-seat", "3");
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: Teo",
				);
			}

			// A tie shows both leaders.
			await clickSeatTile(priya.page, 4);
			await expect(handAt(st.page, 2)).toHaveAttribute("data-target-seat", "4");
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: Teo, Bram",
				);
			}

			// Ines joins Bram, then withdraws by clicking her target again.
			await clickSeatTile(ines.page, 4);
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Bram",
			);
			await clickSeatTile(ines.page, 4);
			await expect(handAt(st.page, 1)).toHaveCount(0);
			await expect(xAt(st.page, 1)).toBeVisible();
			await expect(xAt(ines.page, 1)).toBeVisible();
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Bram",
			);

			// Priya withdraws too, leaving no points and no selection.
			await clickSeatTile(priya.page, 4);
			await expect(handAt(st.page, 2)).toHaveCount(0);
			await expect(xAt(st.page, 2)).toBeVisible();
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: —",
				);
			}

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await priyaContext?.close();
			await host.stop();
		}
	});

	test("Countdown shows 10 down to 1 then FREEZE, locks choices and shows Chosen player(s) for the storyteller to resolve by hand; Close before freeze cancels with no result", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;

			await expect(
				st.page.getByTestId("storytelling-controls"),
			).toBeVisible();
			await expect(
				ines.page.getByTestId("storytelling-controls"),
			).toHaveCount(0);
			await expect(ines.page.getByTestId("toolbar-pointing")).toHaveCount(0);
			await openPointingFromControls(st.page);
			const panel = pointingPanel(st.page);
			await expect(panel).toBeVisible();
			await expect(ines.page.getByTestId("pointing-panel")).toHaveCount(0);

			await clickSeatTile(ines.page, 3);
			await clickSeatTile(priya.page, 4);
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: Teo, Bram",
				);
			}

			await panel.getByTestId("pointing-countdown").click();
			await expect(panel.getByTestId("pointing-chosen")).toHaveCount(0);
			const display = countdownDisplay(st.page);
			await expect(display).toHaveText("10", { timeout: 1500 });
			const endsAt = await display.getAttribute("data-ends-at");
			expect(endsAt).toBeTruthy();
			for (const page of [ines.page, priya.page]) {
				await expect(countdownDisplay(page)).toBeVisible();
				await expect(countdownDisplay(page)).toHaveAttribute(
					"data-ends-at",
					endsAt ?? "",
				);
			}

			await expect(display).toHaveText("9", { timeout: 2000 });
			await expect(display).toHaveText("1", { timeout: 12_000 });
			await expect(display).toHaveText("FREEZE", { timeout: 2000 });
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(countdownDisplay(page)).toHaveText("FREEZE");
			}
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Teo, Bram",
			);
			const chosen = panel.getByTestId("pointing-chosen");
			await expect(chosen).toBeVisible();
			await expect(chosen).toContainText("Chosen player(s)");
			await expect(chosen).toContainText("Teo");
			await expect(chosen).toContainText("Bram");
			await expect(handAt(st.page, 1)).toHaveAttribute("data-target-seat", "3");
			await expect(handAt(st.page, 2)).toHaveAttribute("data-target-seat", "4");

			// Frozen choices cannot change or be withdrawn.
			await clickSeatTile(ines.page, 5);
			await clickSeatTile(priya.page, 4);
			await ines.page.waitForTimeout(300);
			await expect(handAt(st.page, 1)).toHaveAttribute("data-target-seat", "3");
			await expect(handAt(st.page, 2)).toHaveAttribute("data-target-seat", "4");
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Teo, Bram",
			);

			// The storyteller resolves the outcome by hand and presses Close.
			await expect(st.page.getByTestId("shroud")).toHaveCount(0);
			await panel.getByTestId("pointing-close").click();
			await expectPointingGone([st.page, ines.page, priya.page]);
			await expect(
				st.page.getByTestId("storytelling-controls"),
			).toBeVisible();

			// Close before freeze cancels with no result and no leftover points.
			await openPointingFromControls(st.page);
			await expect(pointingPanel(st.page)).toBeVisible();
			await expect(xAt(st.page, 1)).toBeVisible();
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: —",
			);
			await clickSeatTile(ines.page, 3);
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Teo",
			);
			await pointingPanel(st.page).getByTestId("pointing-countdown").click();
			await expect(countdownDisplay(st.page)).toBeVisible();
			const cancelEndsAt = Number(
				await countdownDisplay(st.page).getAttribute("data-ends-at"),
			);
			// Choices can still change during the countdown, until FREEZE.
			await clickSeatTile(ines.page, 5);
			await expect(handAt(st.page, 1)).toHaveAttribute(
				"data-target-seat",
				"5",
			);
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: Juno",
			);
			await pointingPanel(st.page).getByTestId("pointing-close").click();
			await expectPointingGone([st.page, ines.page, priya.page]);
			expect(await st.page.evaluate(() => Date.now())).toBeLessThan(
				cancelEndsAt,
			);
			await st.page.waitForTimeout(400);
			await expect(st.page.getByTestId("pointing-chosen")).toHaveCount(0);
			await expect(ines.page.getByTestId("pointing-chosen")).toHaveCount(0);
			await expect(currentSelection(st.page)).toHaveCount(0);

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await priyaContext?.close();
			await host.stop();
		}
	});

test("the pointing panel moves by its title, cannot leave the screen, keeps its place when closed and reopened, and a double-click on the title resets it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
			]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			await openPointingFromControls(st.page);
			const panel = pointingPanel(st.page);
			await expect(panel).toHaveAttribute("data-movable", "pointing-panel");
			const defaultBox = await panel.boundingBox();
			expect(defaultBox).not.toBeNull();

			const drag = await dragPanel(st.page, panel, "pointing-panel", -340, -280);
			expectPanelMoved(drag, -340, -280);
			expect(
				await storedPanelPosition(st.page, host.tableId, "pointing-panel"),
			).not.toBeNull();
			await dragPanel(st.page, panel, "pointing-panel", 5000, -5000);
			await expectPanelOnScreen(st.page, panel);
			const cornerBox = await panel.boundingBox();

			await panel.getByTestId("pointing-close").click();
			await expectPointingGone([st.page]);
			await openPointingFromControls(st.page);
			await expect(panel).toBeVisible();
			expectSamePlace(cornerBox, await panel.boundingBox());

			await panelHandle(st.page, "pointing-panel").dblclick();
			expectSamePlace(defaultBox, await panel.boundingBox());
			expect(st.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

test("a player clicking their own seat while pointing does not point at themselves: the click keeps its usual meaning", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [["Teo", 3]]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			await openPointingFromControls(st.page);
			await expect(xAt(st.page, 1)).toBeVisible();

			await clickSeatTile(ines.page, 1);
			await ines.page.waitForTimeout(300);
			await expect(handAt(st.page, 1)).toHaveCount(0);
			await expect(xAt(st.page, 1)).toBeVisible();
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: —",
			);
			// The usual meaning is the seat menu, and the tap that closes it is
			// swallowed, so close it before pointing.
			await expect(ines.page.getByTestId("seat-menu")).toBeVisible();
			await ines.page.keyboard.press("Escape");
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);

			// Another seat is still a point.
			await clickSeatTile(ines.page, 3);
			await expect(handAt(st.page, 1)).toHaveAttribute("data-target-seat", "3");
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the storyteller can narrow eligible seats and a player who joined without a microphone can still point", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		let junoContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Teo", 3],
				["Bram", 4],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;
			const juno = await joinPlayerPage(browser, host, "Juno", 5, {
				withoutMic: true,
			});
			junoContext = juno.context;

			await openPointingFromControls(st.page);
			const panel = pointingPanel(st.page);
			await expect(panel).toBeVisible();
			for (const page of [st.page, juno.page]) {
				for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
					await expect(xAt(page, seatNumber)).toBeVisible();
				}
			}

			const toggles = panel.getByTestId("pointing-eligible-toggle");
			await expect(toggles).toHaveCount(5);
			const priyaToggle = panel.locator(
				'[data-testid="pointing-eligible-toggle"][data-seat="2"]',
			);
			await priyaToggle.click();
			await expect(priyaToggle).toHaveAttribute("aria-pressed", "false");
			for (const page of [st.page, juno.page]) {
				await expect(xAt(page, 2)).toHaveCount(0);
				for (const seatNumber of [1, 3, 4, 5]) {
					await expect(xAt(page, seatNumber)).toBeVisible();
				}
			}

			// Priya is no longer eligible, so clicking a seat does not point.
			await clickSeatTile(priya.page, 3);
			await priya.page.waitForTimeout(300);
			await expect(handAt(st.page, 2)).toHaveCount(0);
			await expect(currentSelection(st.page)).toHaveText(
				"Current selection: —",
			);

			// Juno joined without a microphone and can still point; everyone sees it.
			await clickSeatTile(juno.page, 3);
			await expect(handAt(st.page, 5)).toHaveAttribute("data-target-seat", "3");
			await expect(xAt(juno.page, 5)).toHaveCount(0);
			for (const page of [st.page, priya.page, juno.page]) {
				await expect(currentSelection(page)).toHaveText(
					"Current selection: Teo",
				);
			}

			await panel.getByTestId("pointing-close").click();
			await expectPointingGone([st.page, priya.page, juno.page]);

			expect(st.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
			expect(juno.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await priyaContext?.close();
			await junoContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`pointing screen at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
		test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let stContext: BrowserContext | null = null;
			let inesContext: BrowserContext | null = null;
			let priyaContext: BrowserContext | null = null;
			try {
				await seededTable(host, [
					["Teo", 3],
					["Bram", 4],
					["Juno", 5],
				]);
				const st = await joinStorytellerPage(browser, host);
				stContext = st.context;
				const ines = await joinPlayerPage(browser, host, "Ines", 1, {
					viewport: { width: viewport.width, height: viewport.height },
				});
				inesContext = ines.context;
				const priya = await joinPlayerPage(browser, host, "Priya", 2);
				priyaContext = priya.context;

				await assignViaSetup(st.page, [
					[1, "hero"],
					[2, "clairvoyant"],
					[3, "bookkeeper"],
					[4, "toxin-mixer"],
					[5, "devil"],
				]);
				await st.page.getByTestId("distribute-characters").click();
				for (const [page, own] of [
					[ines.page, "Hero"],
					[priya.page, "Clairvoyant"],
				] as const) {
					await expect(page.getByTestId("character-reveal")).toHaveCount(0);
					await expect(page.getByTestId("acknowledge-character")).toHaveCount(0);
					await expect(page.getByTestId("your-character")).toContainText(own);
				}
				await st.page.keyboard.press("Escape");
				await expect(st.page.getByTestId("setup-screen")).toHaveCount(0);

				await st.page.keyboard.press("n");
				await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await st.page.keyboard.press("n");
				await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);

				await openPointingFromControls(st.page);
				await expect(pointingPanel(st.page)).toBeVisible();
				await expect(ines.page.getByTestId("pointing-panel")).toHaveCount(0);
				await clickSeatTile(ines.page, 3);
				await clickSeatTile(priya.page, 3);
				await expect(currentSelection(ines.page)).toHaveText(
					"Current selection: Teo",
				);
				for (const seatNumber of [3, 4, 5]) {
					await expect(xAt(ines.page, seatNumber)).toBeVisible();
				}
				await expect(handAt(ines.page, 1)).toHaveAttribute(
					"data-target-seat",
					"3",
				);
				await expect(handAt(ines.page, 2)).toHaveAttribute(
					"data-target-seat",
					"3",
				);

				await pointingPanel(st.page).getByTestId("pointing-countdown").click();
				const display = countdownDisplay(ines.page);
				await expect(display).toBeVisible();
				const endsAt = Number(await display.getAttribute("data-ends-at"));
				expect(Number.isFinite(endsAt)).toBe(true);
				await ines.page.clock.setFixedTime(new Date(endsAt - 2000));
				await expect(display).toHaveText("2", { timeout: 2500 });

				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await ines.page.addStyleTag({ content: STABLE_SPEAKING_STYLE });
				await expect(ines.page).toHaveScreenshot(
					`pointing-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(st.capture.errors).toEqual([]);
				expect(ines.capture.errors).toEqual([]);
				expect(priya.capture.errors).toEqual([]);
			} finally {
				await stContext?.close();
				await inesContext?.close();
				await priyaContext?.close();
				await host.stop();
			}
		});
	}
});
