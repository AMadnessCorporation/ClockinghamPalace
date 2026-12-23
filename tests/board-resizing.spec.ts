import { expect, type Page, test } from "@playwright/test";
import { DESKTOP } from "./helpers/conversations.js";
import { startTable } from "./helpers/table.js";

type Viewport = { width: number; height: number };

// The sizes where the layout changes: a short wide window, the shortest
// height, each side of the 1100 px panel rule, each side of the phone
// breakpoint, and a phone. The window starts at 1440x900 and returns there.
const SIZES: Viewport[] = [
	{ width: 1920, height: 600 },
	{ width: 1200, height: 450 },
	{ width: 1100, height: 800 },
	{ width: 1000, height: 900 },
	{ width: 769, height: 700 },
	{ width: 768, height: 700 },
	{ width: 390, height: 844 },
	{ width: 2000, height: 1000 },
];

type Box = {
	x: number;
	y: number;
	width: number;
	height: number;
	top: number;
	bottom: number;
};

// Everything the board and the top bar must hold at any size, as a list of
// what is wrong, so a test waits on the list becoming empty.
function layoutProblems(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const found: string[] = [];
		const rect = (element: Element): Box | null => {
			const box = element.getBoundingClientRect();
			return box.width > 0 && box.height > 0
				? {
						x: box.left,
						y: box.top,
						width: box.width,
						height: box.height,
						top: box.top,
						bottom: box.bottom,
					}
				: null;
		};
		const crosses = (a: Box, b: Box): boolean =>
			a.x < b.x + b.width - 0.5 &&
			a.x + a.width - 0.5 > b.x &&
			a.y < b.y + b.height - 0.5 &&
			a.y + a.height - 0.5 > b.y;

		const board = document.querySelector("#board");
		const boardBox = board ? rect(board) : null;
		if (!board || !boardBox) return ["no board"];
		const ovalElement = document.querySelector("#board-ellipse");
		const oval = ovalElement ? rect(ovalElement) : null;
		if (!oval) {
			found.push("no oval");
		} else {
			const ratio = oval.width / oval.height;
			// A hair over, for floating point.
			if (!(ratio >= 1 && ratio <= 1.6 + 1e-6)) {
				found.push(`oval ratio ${ratio.toFixed(2)}`);
			}
			if (
				oval.x < boardBox.x - 0.5 ||
				oval.y < boardBox.y - 0.5 ||
				oval.x + oval.width > boardBox.x + boardBox.width + 0.5 ||
				oval.y + oval.height > boardBox.y + boardBox.height + 0.5
			) {
				found.push("oval leaves the board");
			}
		}

		const seats = [
			...board.querySelectorAll<HTMLElement>('[data-testid="seat"]'),
		]
			.map(rect)
			.filter((box): box is Box => box !== null);
		for (const [index, seat] of seats.entries()) {
			if (
				seat.x < boardBox.x - 0.5 ||
				seat.y < boardBox.y - 0.5 ||
				seat.x + seat.width > boardBox.x + boardBox.width + 0.5 ||
				seat.y + seat.height > boardBox.y + boardBox.height + 0.5
			) {
				found.push(`seat ${index + 1} leaves the board`);
			}
			for (let other = index + 1; other < seats.length; other += 1) {
				const neighbour = seats[other];
				if (neighbour && crosses(seat, neighbour)) {
					found.push(`seats ${index + 1} and ${other + 1} overlap`);
				}
			}
		}

		const topbar = document.querySelector<HTMLElement>("#topbar");
		const title = document.querySelector<HTMLElement>("#topbar h1");
		if (!topbar || !title) return [...found, "no top bar"];
		const barBox = topbar.getBoundingClientRect();
		// One row: the padding, one 44 px control and the border.
		if (barBox.height > 72) found.push(`top bar is ${barBox.height}px tall`);
		const titleBox = title.getBoundingClientRect();
		if (title.scrollWidth > title.clientWidth + 1) {
			found.push("title is cut short");
		}
		if (
			titleBox.left < barBox.left - 0.5 ||
			titleBox.right > barBox.right + 0.5
		) {
			found.push("title leaves the top bar");
		}
		for (const element of topbar.querySelectorAll<HTMLElement>("*")) {
			if (element.closest(".title-group") || element.contains(title)) continue;
			const box = rect(element);
			if (box && crosses(box, titleBox)) {
				found.push(`${element.textContent?.trim()} covers the title`);
			}
		}
		for (const button of topbar.querySelectorAll<HTMLElement>("button")) {
			const box = rect(button);
			if (
				box &&
				(box.top < barBox.top - 0.5 || box.bottom > barBox.bottom + 0.5)
			) {
				found.push(`${button.textContent?.trim()} is outside the top bar`);
			}
		}
		return found;
	});
}

// What a size looks like: every seat, the oval, the side panels and the top bar.
async function snapshot(page: Page): Promise<unknown> {
	return page.evaluate(() => {
		const box = (element: Element | null) => {
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			return [
				Math.round(rect.x),
				Math.round(rect.y),
				Math.round(rect.width),
				Math.round(rect.height),
			];
		};
		const visible = (selector: string) => {
			const element = document.querySelector(selector);
			return element !== null && element.getClientRects().length > 0;
		};
		return {
			seats: [
				...document.querySelectorAll('[data-testid="seat-tile"]'),
			].map(box),
			oval: box(document.querySelector("#board-ellipse")),
			board: box(document.querySelector("#board")),
			voicePanel: visible('[data-testid="voice-panel"]'),
			rightPanel: visible('[data-testid="right-panel"]'),
			leftToggle: visible("#restore-left-panel"),
			rightToggle: visible("#restore-right-panel"),
			topbar: box(document.querySelector("#topbar")),
			buttons: [
				...document.querySelectorAll<HTMLElement>("#topbar-right > *"),
			]
				.filter((element) => element.getClientRects().length > 0)
				.map((element) => element.textContent?.trim() ?? ""),
		};
	});
}

async function resize(page: Page, viewport: Viewport): Promise<void> {
	await page.setViewportSize(viewport);
	await expect
		.poll(async () => (await layoutProblems(page)).join("; "), {
			message: `${viewport.width}x${viewport.height} board and top bar`,
		})
		.toBe("");
}

test.describe("C9 board resizing", () => {
	test("the board and the top bar hold at every size, and resizing back gives the layout of loading there", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 20,
			storytellers: ["Rae"],
			players: ["Ines"],
		});
		try {
			const pages = [table.storyteller.page, table.players[0]?.page];
			if (!pages[1]) throw new Error("No player joined");
			for (const page of pages) await resize(page, DESKTOP);
			const loaded = await Promise.all(pages.map((page) => snapshot(page)));
			expect(await layoutProblems(pages[0])).toEqual([]);

			for (const viewport of SIZES) {
				for (const page of pages) await resize(page, viewport);
			}

			// At 1440 px wide the storyteller's buttons do not all fit beside the
			// title: the seat count and Add seat wait in a More menu, and the bar
			// and the menu each keep the buttons' order.
			const storyteller = pages[0];
			const more = storyteller.getByTestId("topbar-overflow");
			await resize(storyteller, DESKTOP);
			await expect(more).toBeVisible();
			await expect(storyteller.getByTestId("open-users")).toBeVisible();
			await expect(
				storyteller.locator('[data-action="copy-link"]'),
			).toBeVisible();
			await more.click();
			const menu = storyteller.getByTestId("topbar-overflow-menu");
			await expect(menu).toBeVisible();
			const trim = (texts: string[]) => texts.map((text) => text.trim());
			expect(
				trim(
					await storyteller
						.locator("#topbar-right > *:not(#topbar-overflow)")
						.allTextContents(),
				),
			).toEqual([
				"Storytelling controls",
				"Remove seat",
				"Game result",
				"Copy join link",
				"Users",
			]);
			expect(
				trim(await menu.locator(":scope > *").allTextContents()),
			).toEqual([expect.stringMatching(/^\d+ seated · \d+ seats open$/), "Add seat"]);
			await storyteller.keyboard.press("Escape");
			await expect(menu).toBeHidden();

			// Wide enough, every button is back in the bar.
			await resize(storyteller, { width: 2000, height: 1000 });
			await expect(more).toHaveCount(0);
			await expect(storyteller.locator("#topbar-seat-count")).toBeVisible();

			// Back where it started: the same layout as loading there.
			await resize(storyteller, DESKTOP);
			for (const [index, page] of pages.entries()) {
				await resize(page, DESKTOP);
				expect(await snapshot(page)).toEqual(loaded[index]);
			}
			// A button waiting in the menu still works.
			await resize(storyteller, { width: 769, height: 700 });
			await more.click();
			await menu.locator('[data-action="remove-seat"]').click();
			await expect(storyteller.getByTestId("seat")).toHaveCount(19);
			await expect(menu).toBeHidden();
			expect(table.players[0]?.capture.errors).toEqual([]);
		} finally {
			await table.stop();
		}
	});

	test("below 1100 px the side panels start closed and open over the board; above, nothing changes", async ({
		browser,
	}) => {
		const table = await startTable(browser, {
			name: "Thornfield",
			seats: 10,
			storytellers: ["Rae"],
			players: ["Ines"],
		});
		try {
			const page = table.storyteller.page;
			const voice = page.getByTestId("voice-panel");
			const right = page.getByTestId("right-panel");
			const board = page.getByTestId("board");
			const leftToggle = page.locator("#restore-left-panel");
			const rightToggle = page.locator("#restore-right-panel");
			await resize(page, DESKTOP);
			await expect(voice).toBeVisible();
			await expect(right).toBeVisible();
			await expect(leftToggle).toBeHidden();
			const wideBoard = (await board.boundingBox())?.width ?? 0;

			// Narrow: both panels are only their toggle buttons and the board has the width.
			const narrow = { width: 1000, height: 900 };
			await resize(page, narrow);
			await expect(voice).toBeHidden();
			await expect(right).toBeHidden();
			await expect(leftToggle).toBeVisible();
			await expect(rightToggle).toBeVisible();
			const narrowBoard = (await board.boundingBox())?.width ?? 0;
			expect(narrowBoard).toBe(narrow.width);

			// Opening one overlays the board instead of squeezing it.
			await leftToggle.click();
			await expect(voice).toBeVisible();
			expect((await board.boundingBox())?.width).toBe(narrowBoard);
			const voiceBox = (await voice.boundingBox()) as Box | null;
			const boardBox = (await board.boundingBox()) as Box | null;
			expect(voiceBox).not.toBeNull();
			expect(
				voiceBox && boardBox && voiceBox.x < boardBox.x + boardBox.width,
			).toBe(true);
			await page.locator("#voice-hide-panel").click();
			await expect(voice).toBeHidden();

			await rightToggle.click();
			await expect(right).toBeVisible();
			expect((await board.boundingBox())?.width).toBe(narrowBoard);
			await page.locator("#right-panel-hide").click();
			await expect(right).toBeHidden();

			// Wide again: both panels are back, as when loading at this size.
			await resize(page, DESKTOP);
			await expect(voice).toBeVisible();
			await expect(right).toBeVisible();
			expect((await board.boundingBox())?.width).toBe(wideBoard);
		} finally {
			await table.stop();
		}
	});
});
