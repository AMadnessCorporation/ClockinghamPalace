import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";
import { clickSeatTile, ensureGameStarted, seatLocator } from "./helpers/ui.js";

async function openNomination(
	page: Page,
	nominatorSeat: number,
	nomineeSeat: number,
) {
	await ensureGameStarted(page);
	await clickSeatTile(page, nominatorSeat);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-nominate").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	await clickSeatTile(page, nomineeSeat);
	const panel = page.getByTestId("nomination-panel");
	await expect(panel).toBeVisible();
	return panel;
}

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
	return (
		a.x < b.x + b.width &&
		a.x + a.width > b.x &&
		a.y < b.y + b.height &&
		a.y + a.height > b.y
	);
}

test.describe("hands outside a nomination", () => {
	test("on a phone, a player outside a nomination sees the hand card and raises and lowers a hand from it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayer(browser, host, "Ines", 3, PHONE, {
				hasTouch: true,
				isMobile: true,
			});
			contexts.push(ines.context);
			const priya = await joinPlayer(browser, host, "Priya", 2);
			contexts.push(priya.context);
			await ensureGameStarted(rae.page);
			await expect(rae.page.getByTestId("nomination-clock")).toHaveCount(0);

			const card = ines.page.getByTestId("hand-card");
			await expect(card).toBeVisible();
			const up = card.getByTestId("vote-hand-up");
			const down = card.getByTestId("vote-hand-down");
			await expect(up).toBeVisible();
			await expect(down).toBeVisible();
			for (const button of [up, down]) {
				const box = await button.boundingBox();
				expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
				expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
			}

			// The card stays clear of the player's own tile and the bottom tabs.
			const cardBox = await card.boundingBox();
			const ownTileBox = await seatLocator(ines.page, 3)
				.getByTestId("seat-tile")
				.boundingBox();
			const tabsBox = await ines.page.getByTestId("bottom-tabs").boundingBox();
			expect(cardBox).not.toBeNull();
			expect(ownTileBox).not.toBeNull();
			expect(tabsBox).not.toBeNull();
			if (cardBox && ownTileBox && tabsBox) {
				expect(
					overlaps(cardBox, ownTileBox),
					`hand card ${JSON.stringify(cardBox)} overlapped own tile ${JSON.stringify(ownTileBox)}`,
				).toBe(false);
				expect(
					overlaps(cardBox, tabsBox),
					`hand card ${JSON.stringify(cardBox)} overlapped bottom tabs ${JSON.stringify(tabsBox)}`,
				).toBe(false);
				expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(
					tabsBox.y + 0.5,
				);
			}

			const handAt = (page: Page, seatNumber: number) =>
				seatLocator(page, seatNumber).getByTestId("seat-vote-hand");
			await up.click();
			for (const page of [ines.page, priya.page, rae.page]) {
				await expect(handAt(page, 3)).toBeVisible();
			}
			await down.click();
			for (const page of [ines.page, priya.page, rae.page]) {
				await expect(handAt(page, 3)).toHaveCount(0);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player can raise and lower a hand with no nomination open, and the other players see it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayer(browser, host, "Priya", 2);
			contexts.push(priya.context);
			await ensureGameStarted(rae.page);
			await expect(rae.page.getByTestId("nomination-clock")).toHaveCount(0);

			const handAt = (page: Page, seatNumber: number) =>
				seatLocator(page, seatNumber).getByTestId("seat-vote-hand");

			// Space raises and lowers the hand, and everyone sees it on the tile.
			await ines.page.keyboard.press("Space");
			for (const page of [ines.page, priya.page, rae.page]) {
				await expect(handAt(page, 1)).toBeVisible();
			}
			await expect(seatLocator(priya.page, 1)).toHaveAttribute(
				"aria-label",
				/hand raised/i,
			);
			await ines.page.keyboard.press("Space");
			for (const page of [ines.page, priya.page, rae.page]) {
				await expect(handAt(page, 1)).toHaveCount(0);
			}

			// Tapping your own tile opens its menu, whose hand item raises and lowers it.
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
			const ownMenu = ines.page.getByTestId("seat-menu");
			await expect(ownMenu).toHaveAttribute("data-seat", "1");
			await expect(ownMenu.getByTestId("menu-hand")).toHaveText("Raise hand");
			await ownMenu.getByTestId("menu-hand").click();
			await expect(handAt(ines.page, 1)).toBeVisible();
			await expect(handAt(priya.page, 1)).toBeVisible();
			await expect(handAt(rae.page, 1)).toBeVisible();
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
			await expect(ines.page.getByTestId("menu-hand")).toHaveText("Lower hand");
			await ines.page.getByTestId("menu-hand").click();
			await expect(handAt(priya.page, 1)).toHaveCount(0);
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);

			// Hand up and Hand down work outside a nomination too.
			await ines.page.getByTestId("vote-hand-up").click();
			await expect(handAt(ines.page, 1)).toBeVisible();
			await expect(handAt(priya.page, 1)).toBeVisible();
			await expect(handAt(rae.page, 1)).toBeVisible();
			await ines.page.getByTestId("vote-hand-down").click();
			await expect(handAt(ines.page, 1)).toHaveCount(0);
			await expect(handAt(priya.page, 1)).toHaveCount(0);
			await expect(handAt(rae.page, 1)).toHaveCount(0);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a hand raised outside a nomination is not counted in any vote tally", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayer(browser, host, "Priya", 2);
			contexts.push(priya.context);
			const teo = await joinPlayer(browser, host, "Teo", 3);
			contexts.push(teo.context);
			await ensureGameStarted(rae.page);
		// The voting speed control shows only during a locked vote, so one is
		// opened to set the fastest speed and closed again.
		const setupPanel = await openNomination(rae.page, 2, 3);
		await setupPanel.getByTestId("nomination-countdown").click();
		for (let step = 0; step < 3; step++) {
			await rae.page.getByTestId("vote-speed-down").click();
		}
		await expect(rae.page.getByTestId("vote-speed")).toContainText("0.25");
		await rae.page.getByTestId("vote-close").click();
		await expect(rae.page.getByTestId("nomination-panel")).toHaveCount(0);

			await ines.page.keyboard.press("Space");
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();

			const panel = await openNomination(rae.page, 2, 3);
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await panel.getByTestId("nomination-countdown").click();

			// Ines never raises during the nomination; her seat is counted as
			// lowered, not as a vote carried over from before it opened.
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-x"),
			).toBeVisible({ timeout: 20_000 });
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-count"),
			).toHaveCount(0);
			await expect(rae.page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 20_000,
			});
			await rae.page.getByTestId("vote-mark").click();
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("v");
			const entries = rae.page
				.getByTestId("nominations-panel")
				.getByTestId("nominations-entry");
			await expect(entries).toHaveCount(1);
			await expect(entries.first()).toHaveAttribute("data-votes", "0");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("when a nomination is activated, hands raised before it are cleared on every screen", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayer(browser, host, "Priya", 2);
			contexts.push(priya.context);
			const teo = await joinPlayer(browser, host, "Teo", 3);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			await ensureGameStarted(rae.page);

			await ines.page.keyboard.press("Space");
			await seatLocator(teo.page, 3).getByTestId("seat-tile").click();
			await teo.page.getByTestId("seat-menu").getByTestId("menu-hand").click();
			const screens = [
				rae.page,
				ines.page,
				priya.page,
				teo.page,
				sora.page,
			];
			for (const page of screens) {
				await expect(
					seatLocator(page, 1).getByTestId("seat-vote-hand"),
				).toBeVisible();
				await expect(
					seatLocator(page, 3).getByTestId("seat-vote-hand"),
				).toBeVisible();
			}

			await openNomination(rae.page, 2, 3);
			for (const page of screens) {
				for (const seatNumber of [1, 3]) {
					await expect(
						seatLocator(page, seatNumber).getByTestId("seat-vote-hand"),
					).toHaveCount(0);
				}
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
