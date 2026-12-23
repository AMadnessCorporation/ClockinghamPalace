import { expect, type Locator, type Page, test } from "@playwright/test";
import { startTable } from "./helpers/table.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

async function markNode(locator: Locator, name: string) {
	await locator.evaluate((node, key) => {
		const holder = window as unknown as {
			__morphProbes?: Record<string, Element>;
		};
		if (!holder.__morphProbes) holder.__morphProbes = {};
		holder.__morphProbes[key] = node;
	}, name);
}

async function expectSameNode(
	locator: Locator,
	name: string,
	description: string,
) {
	const same = await locator.evaluate((node, key) => {
		const holder = window as unknown as {
			__morphProbes?: Record<string, Element>;
		};
		return holder.__morphProbes?.[key] === node;
	}, name);
	expect(same, `${description} was rebuilt`).toBe(true);
}

async function selectTextTab(page: Page, name: string) {
	const tab = page.locator(
		`[data-testid="text-panel"] [data-testid="text-tab"][data-tab="${name}"]`,
	);
	await expect(tab).toBeVisible();
	if ((await tab.getAttribute("data-current")) !== "true") {
		await tab.click();
	}
}

async function composerState(page: Page) {
	return page.evaluate(() => {
		const field = document.querySelector<HTMLInputElement>(
			'[data-testid="text-input"]',
		);
		if (!field) throw new Error("text input missing");
		return {
			focused: document.activeElement === field,
			value: field.value,
			start: field.selectionStart ?? -1,
			end: field.selectionEnd ?? -1,
		};
	});
}

async function scrollToY(page: Page, selector: string, top: number) {
	const target = page.locator(selector);
	await expect(target).toBeVisible();
	await expect
		.poll(() =>
			target.evaluate((element) => element.scrollHeight > element.clientHeight),
		)
		.toBe(true);
	await target.evaluate((element, value) => {
		element.scrollTop = value;
	}, top);
	await expect
		.poll(() => target.evaluate((element) => Math.round(element.scrollTop)))
		.toBe(top);
}

async function scrollY(page: Page, selector: string) {
	return page
		.locator(selector)
		.evaluate((element) => Math.round(element.scrollTop));
}

async function sendPhaseUpdate(desktop: Page, target: Page) {
	const sourceIndicator = desktop.getByTestId("phase-indicator");
	const targetIndicator = target.getByTestId("phase-indicator");
	const current = (await targetIndicator.getAttribute("data-phase")) ?? "day";
	const next = current === "day" ? "night" : "day";
	await desktop.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}
	});
	await desktop.keyboard.press("n");
	await expect(sourceIndicator).toHaveAttribute("data-phase", next);
	await expect(targetIndicator).toHaveAttribute("data-phase", next);
}

test.describe("C5 DOM morphing", () => {
	test("typing in the text box while state updates arrive keeps focus and the caret", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 5,
			storytellers: ["Rae"],
			players: ["Ines"],
		});
		try {
			const ines = table.person("Ines");
			const rae = table.storyteller;
			await selectTextTab(ines.page, "Public");
			await selectTextTab(rae.page, "Public");

			const raeInput = rae.page.getByTestId("text-input");
			await expect(raeInput).toBeVisible();
			await raeInput.fill("morph first");
			await rae.page.getByTestId("text-send").click();
			const firstMessage = ines.page
				.getByTestId("text-message")
				.filter({ hasText: "morph first" });
			await expect(firstMessage).toBeVisible();
			await markNode(firstMessage, "first-message");

			const input = ines.page.getByTestId("text-input");
			await expect(input).toBeVisible();
			await input.click();
			await ines.page.keyboard.type("helo");
			await expect(input).toHaveValue("helo");
			await input.evaluate((node) => {
				const field = node as HTMLInputElement;
				field.focus();
				field.setSelectionRange(2, 2);
			});
			await markNode(input, "composer");

			await raeInput.fill("morph ping");
			await rae.page.getByTestId("text-send").click();
			await expect(
				ines.page
					.getByTestId("text-message")
					.filter({ hasText: "morph ping" }),
			).toBeVisible();

			await expectSameNode(input, "composer", "text composer");
			await expectSameNode(firstMessage, "first-message", "existing message");
			let state = await composerState(ines.page);
			expect(state.focused, "composer lost focus").toBe(true);
			expect(state.value).toBe("helo");
			expect(state.start).toBe(2);
			expect(state.end).toBe(2);

			await input.evaluate((node) => {
				const field = node as HTMLInputElement;
				field.focus();
				field.setSelectionRange(1, 3);
			});
			await raeInput.fill("morph pong");
			await rae.page.getByTestId("text-send").click();
			await expect(
				ines.page
					.getByTestId("text-message")
					.filter({ hasText: "morph pong" }),
			).toBeVisible();

			await expectSameNode(input, "composer", "text composer");
			state = await composerState(ines.page);
			expect(state.focused, "composer lost focus").toBe(true);
			expect(state.value).toBe("helo");
			expect(state.start).toBe(1);
			expect(state.end).toBe(3);
		} finally {
			await table.stop();
		}
	});

	test("scroll positions survive updates in scrolling panels", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 6,
			storytellers: ["Rae", "Quinn"],
		});
		try {
			const rae = table.storyteller;
			const quinn = table.person("Quinn");
			await rae.page.setViewportSize({ width: 1200, height: 520 });

			await rae.openSetup();
			const setupSelector = '[data-testid="setup-screen"]';
			await expect(rae.page.locator(setupSelector)).toBeVisible();
			await expect
				.poll(() => rae.page.getByTestId("setup-character").count())
				.toBeGreaterThan(0);
			await scrollToY(rae.page, setupSelector, 160);
			await markNode(rae.page.locator(setupSelector), "setup");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, setupSelector)).toBe(160);
			await expectSameNode(
				rae.page.locator(setupSelector),
				"setup",
				"setup screen",
			);
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.locator(setupSelector)).toHaveCount(0);

			await rae.page.keyboard.press("/");
			const shortcutsSelector = '[data-testid="shortcuts-overlay"]';
			await expect(rae.page.locator(shortcutsSelector)).toBeVisible();
			await scrollToY(rae.page, shortcutsSelector, 80);
			await markNode(rae.page.locator(shortcutsSelector), "shortcuts");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, shortcutsSelector)).toBe(80);
			await expectSameNode(
				rae.page.locator(shortcutsSelector),
				"shortcuts",
				"shortcuts overlay",
			);
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.locator(shortcutsSelector)).toHaveCount(0);

			const characterIds = [
				"clairvoyant",
				"detective",
				"bookkeeper",
				"laundry-attendant",
				"adulterer",
				"bandit",
			];
			const assignSetup = await rae.openSetup();
			for (const [index, characterId] of characterIds.entries()) {
				await assignSetup
					.locator(
						`[data-testid="setup-seat-row"][data-seat="${index + 1}"] [data-testid="setup-seat-official-select"]`,
					)
					.selectOption(characterId);
			}
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.locator(setupSelector)).toHaveCount(0);
			for (const [index] of characterIds.entries()) {
				await expect(
					seatLocator(rae.page, index + 1).getByTestId("token-official"),
				).toBeVisible();
			}

			await seatLocator(rae.page, 1).getByTestId("add-reminder").click();
			const pickerSelector = '[data-testid="reminder-picker"]';
			await expect(rae.page.locator(pickerSelector)).toBeVisible();
			await scrollToY(rae.page, pickerSelector, 120);
			await markNode(rae.page.locator(pickerSelector), "picker");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, pickerSelector)).toBe(120);
			await expectSameNode(
				rae.page.locator(pickerSelector),
				"picker",
				"reminder picker",
			);

			await rae.page
				.locator(pickerSelector)
				.getByTestId("reminder-option")
				.first()
				.click();
			await expect(rae.page.locator(pickerSelector)).toHaveCount(0);
			const chipSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="reminder-chip"]';
			await expect(rae.page.locator(chipSelector)).toBeVisible();
			await markNode(rae.page.locator(chipSelector), "reminder-chip");
			await sendPhaseUpdate(quinn.page, rae.page);
			await expectSameNode(
				rae.page.locator(chipSelector),
				"reminder-chip",
				"reminder chip",
			);
		} finally {
			await table.stop();
		}
	});

	test("the vote clock's long hand is the same element across sweep steps", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 5,
			storytellers: ["Rae"],
			players: ["Ines", "Priya", "Teo", "Bram", "Juno"],
		});
		try {
			const rae = table.storyteller;
			await rae.nominate(1, 2);
			const panel = rae.page.getByTestId("nomination-panel");
			const longHand = rae.page.getByTestId("clock-hand-long");
			await expect(longHand).toHaveAttribute("data-seat", "2");
			await markNode(longHand, "long-hand");

			await panel.getByTestId("nomination-countdown").click();
			await expect(
				rae.page.getByTestId("nomination-countdown-display"),
			).toBeVisible();
			await expect(longHand).toHaveAttribute("data-seat", "3", {
				timeout: 15_000,
			});
			await expectSameNode(longHand, "long-hand", "vote clock long hand");
			await expect(longHand).toHaveAttribute("data-seat", "4", {
				timeout: 5_000,
			});
			await expectSameNode(longHand, "long-hand", "vote clock long hand");
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();
		} finally {
			await table.stop();
		}
	});

	test("an open seat menu stays open through an unrelated update", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 5,
			storytellers: ["Rae", "Quinn"],
			players: ["Ines"],
		});
		try {
			const rae = table.storyteller;
			const quinn = table.person("Quinn");

			await clickSeatTile(rae.page, 1);
			const menu = rae.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "1");
			await markNode(menu, "seat-menu");
			const seatOneTile = seatLocator(rae.page, 1).getByTestId("seat-tile");
			await markNode(seatOneTile, "seat-one-tile");

			const setup = await quinn.openSetup();
			await setup
				.locator(
					'[data-testid="setup-seat-row"][data-seat="2"] [data-testid="setup-seat-official-select"]',
				)
				.selectOption("hero");
			await quinn.page.keyboard.press("Escape");
			await expect(quinn.page.getByTestId("setup-screen")).toHaveCount(0);
			await expect(
				seatLocator(rae.page, 2).getByTestId("token-official"),
			).toBeVisible();

			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "1");
			await expectSameNode(menu, "seat-menu", "seat menu");
			await expectSameNode(seatOneTile, "seat-one-tile", "seat tile");
		} finally {
			await table.stop();
		}
	});

	test("a seat claimed while a player watches stays clickable", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 5,
			storytellers: ["Rae"],
			players: ["Ines"],
			spectators: ["Teo"],
		});
		try {
			const ines = table.person("Ines");
			const teo = table.person("Teo");
			const rae = table.storyteller;
			const setup = await rae.openSetup();
			await setup
				.locator(
					'[data-testid="setup-seat-row"][data-seat="2"] [data-testid="setup-seat-official-select"]',
				)
				.selectOption("hero");
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			await rae.page.keyboard.press("1");
			const seatSetup = rae.page.getByTestId("setup-screen");
			await expect(seatSetup).toHaveAttribute("data-step", "seats");
			const lock = seatSetup
				.getByTestId("seat-editor")
				.getByTestId("seat-editor-seating-lock");
			await lock.click();
			await expect(lock).toContainText(/unlock seating/i);
			await rae.page.keyboard.press("Escape");
			await expect(seatSetup).toHaveCount(0);
			const seat = seatLocator(ines.page, 2);
			await expect
				.poll(() =>
					seat
						.getByTestId("seat-tile")
						.evaluate((element) => element.tagName),
				)
				.toBe("DIV");
			await teo.claimSeat(2);
			await expect(seat).toHaveAttribute("data-occupied", "true");
			await expect(seat.getByTestId("seat-tile")).toContainText("Teo");

			await clickSeatTile(ines.page, 2);
			const menu = ines.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "2");
		} finally {
			await table.stop();
		}
	});
});
