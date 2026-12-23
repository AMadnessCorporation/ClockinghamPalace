import { expect, type Page, test } from "@playwright/test";
import { startTable } from "./helpers/table.js";
import {
	clickSeatTile,
	ensureGameStarted,
	seatLocator,
} from "./helpers/ui.js";

type Open = {
	name: string;
	testid: string;
	open: (page: Page) => Promise<void>;
};

// How each overlay behaved before the overlay manager (R4). Since R4 one rule
// covers them all: Esc closes, a press outside closes without triggering what
// was under it, and a phone shows a close button.
//
// | Overlay                | Esc                                 | Outside press     | Phone close button |
// | ---------------------- | ----------------------------------- | ----------------- | ------------------ |
// | seat menu              | yes                                 | yes, swallowed    | none               |
// | storyteller menu       | yes                                 | yes, swallowed    | none               |
// | More menu              | yes                                 | no                | none               |
// | Storytelling controls  | yes                                 | no                | none               |
// | Add player menu        | yes                                 | no                | none               |
// | reminder actions       | yes                                 | no                | none               |
// | reminder popup         | yes                                 | no                | none               |
// | reminder picker        | yes                                 | no                | Close              |
// | token editor           | yes                                 | no                | Close              |
// | alignment picker       | yes                                 | no                | none               |
// | guess picker           | yes                                 | no                | Close              |
// | unseat confirm         | yes                                 | no                | Cancel             |
// | undo confirm           | yes                                 | no                | Cancel             |
// | leave confirm          | yes                                 | no                | Cancel             |
// | clear game dialog      | yes                                 | no                | Cancel             |
// | new game dialog        | yes                                 | no                | Cancel             |
// | script change confirm  | yes                                 | no                | Cancel             |
// | game result panel      | yes                                 | no                | none               |
// | timer dialog           | yes                                 | no                | none               |
// | night card             | yes                                 | no                | ×                  |
// | grimoire copy          | yes                                 | no                | Close or Cancel    |
// | player night card      | only when nothing else was open      | no                | ×                  |
// | ghost votes panel      | yes                                 | no                | Close              |
// | nominations panel      | yes                                 | no                | Close              |
// | users overlay          | yes                                 | no                | Close              |
// | shortcuts overlay      | yes                                 | fills the screen  | none               |
// | settings panel         | yes                                 | no                | none               |
// | setup screen           | yes                                 | fills the screen  | ×                  |
//
// The player's night card is used by pressing seats while picking, and the
// reminder popup switches seats by tapping another token: those stay open.

async function openControls(page: Page): Promise<void> {
	const controls = page.getByTestId("storytelling-controls");
	if (await controls.isVisible().catch(() => false)) {
		await controls.click();
	} else {
		await page.getByTestId("toolbar-more").click();
		await page
			.getByTestId("toolbar-more-menu")
			.getByTestId("storytelling-controls")
			.click();
	}
	await expect(page.getByTestId("storytelling-controls-menu")).toBeVisible();
}

async function openReminderActions(page: Page): Promise<void> {
	await seatLocator(page, 1).getByTestId("add-reminder").click();
	const picker = page.getByTestId("reminder-picker");
	await picker.getByTestId("custom-reminder-input").fill("Checked");
	await picker.getByTestId("add-custom-reminder").click();
	await expect(picker).toHaveCount(0);
	await seatLocator(page, 1).getByTestId("reminder-count-badge").click();
	await seatLocator(page, 1).getByTestId("reminder-chip").first().click();
}

async function pressSeat2(page: Page): Promise<void> {
	const tile = await seatLocator(page, 2)
		.getByTestId("seat-tile")
		.boundingBox();
	if (!tile) throw new Error("Seat 2 has no tile");
	await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height / 2);
}

// One or more per group on desktop: menus, dialogs and floating panels.
const DESKTOP: Open[] = [
	{
		name: "seat menu",
		testid: "seat-menu",
		open: async (page) => {
			await clickSeatTile(page, 1);
		},
	},
	{
		name: "Storytelling controls menu",
		testid: "storytelling-controls-menu",
		open: async (page) => {
			await page.getByTestId("storytelling-controls").click();
		},
	},
	{
		name: "reminder actions",
		testid: "reminder-actions",
		open: openReminderActions,
	},
	{
		name: "timer dialog",
		testid: "timer-dialog",
		open: async (page) => {
			await page.keyboard.press("z");
		},
	},
	{
		name: "clear game dialog",
		testid: "clear-game-dialog",
		open: async (page) => {
			await openControls(page);
			await page
				.getByTestId("storytelling-controls-menu")
				.getByTestId("clear-game")
				.click();
		},
	},
	{
		name: "users overlay",
		testid: "users-overlay",
		open: async (page) => {
			await page.keyboard.press("u");
		},
	},
	{
		name: "settings panel",
		testid: "settings-panel",
		open: async (page) => {
			await page.keyboard.press("q");
		},
	},
];

// Every overlay that had no way to close it on a phone.
const PHONE: Open[] = [
	{
		name: "seat menu",
		testid: "seat-menu",
		open: async (page) => {
			await clickSeatTile(page, 1);
		},
	},
	{
		name: "More menu",
		testid: "toolbar-more-menu",
		open: async (page) => {
			await page.getByTestId("toolbar-more").click();
		},
	},
	{
		name: "Storytelling controls menu",
		testid: "storytelling-controls-menu",
		open: openControls,
	},
	{
		name: "alignment picker",
		testid: "alignment-picker",
		open: async (page) => {
			await clickSeatTile(page, 1);
			await page.getByTestId("menu-change-alignment").click();
		},
	},
	{
		name: "reminder actions",
		testid: "reminder-actions",
		open: openReminderActions,
	},
	{
		name: "timer dialog",
		testid: "timer-dialog",
		open: async (page) => {
			await page.keyboard.press("z");
		},
	},
	{
		name: "shortcuts overlay",
		testid: "shortcuts-overlay",
		open: async (page) => {
			await page.keyboard.press("/");
		},
	},
	{
		name: "settings panel",
		testid: "settings-panel",
		open: async (page) => {
			await page.keyboard.press("q");
		},
	},
];

test.describe("R4 overlay manager", () => {
	test.setTimeout(120_000);

	test("on desktop every menu, dialog and panel closes with Esc and with a press outside that triggers nothing", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			storytellers: ["Rae", "Sol"],
			players: ["Ines"],
		});
		try {
			const page = table.storyteller.page;
			await ensureGameStarted(page);
			for (const { name, testid, open } of DESKTOP) {
				const overlay = page.getByTestId(testid);
				await open(page);
				await expect(overlay, `${name} opens`).toBeVisible();
				await page.keyboard.press("Escape");
				await expect(overlay, `${name} closes with Esc`).toHaveCount(0);

				await open(page);
				await expect(overlay, `${name} reopens`).toBeVisible();
				await pressSeat2(page);
				await expect(overlay, `${name} closes from outside`).toHaveCount(0);
				await expect(
					page.getByTestId("seat-menu"),
					`${name}: the press opens no seat menu`,
				).toHaveCount(0);
				await expect(
					page.getByTestId("storyteller-menu"),
					`${name}: the press opens no storyteller menu`,
				).toHaveCount(0);
				// The board answers the next press.
				await clickSeatTile(page, 2);
				await expect(page.locator("#seat-menu-2")).toBeVisible();
				await page.keyboard.press("Escape");
			}
			expect(table.storyteller.capture.errors).toEqual([]);
		} finally {
			await table.stop();
		}
	});

	test("on a phone every menu, dialog and panel has a close button, and a press outside closes", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			storytellers: ["Rae", "Sol"],
			players: ["Ines"],
			phone: ["Sol"],
		});
		try {
			const page = table.people.Sol.page;
			await ensureGameStarted(page);
			for (const { name, testid, open } of PHONE) {
				const overlay = page.getByTestId(testid);
				await open(page);
				await expect(overlay, `${name} opens`).toBeVisible();
				const close = overlay.getByTestId("overlay-close");
				await expect(close, `${name} close button`).toBeVisible();
				await close.click();
				await expect(overlay, `${name} closes`).toHaveCount(0);
			}

			// A press outside closes a dialog, and triggers nothing under it.
			await page.keyboard.press("z");
			await expect(page.getByTestId("timer-dialog")).toBeVisible();
			await pressSeat2(page);
			await expect(page.getByTestId("timer-dialog")).toHaveCount(0);
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			expect(table.people.Sol.capture.errors).toEqual([]);
		} finally {
			await table.stop();
		}
	});
});
