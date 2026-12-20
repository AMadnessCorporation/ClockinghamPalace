import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page };
}

async function chooseCharacterFromMenu(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-change-character").click();
	const editor = page.getByTestId("token-editor");
	await expect(editor).toBeVisible();
	await editor
		.locator(
			`[data-testid="character-option"][data-character-id="${characterId}"]`,
		)
		.click();
	await page.getByTestId("close-token-editor").click();
	await expect(page.getByTestId("token-editor")).toHaveCount(0);
}

test.describe("one token per seat", () => {
	test("setup, tile and token picker have one selector, a You are card sets what the player sees at Distribute, and grimoire copies use real tokens", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 2);
			contexts.push(teo.context);

			// Setup seat editor: one character selector and no Shown token.
			await rae.page.keyboard.press("5");
			const setup = rae.page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			const seatRow = setup.locator(
				'[data-testid="setup-seat-row"][data-seat="1"]',
			);
			await expect(seatRow.getByTestId("setup-seat-shown-select")).toHaveCount(
				0,
			);
			await expect(seatRow.getByTestId("setup-seat-shown")).toHaveCount(0);
			await seatRow
				.getByTestId("setup-seat-official-select")
				.selectOption("alcoholic");
			await expect(
				seatRow.getByTestId("setup-seat-official"),
			).toHaveAttribute("data-character-id", "alcoholic");
			await rae.page.keyboard.press("Escape");
			await expect(setup).toHaveCount(0);
			await expect(
				seatLocator(rae.page, 1).getByTestId("token-official"),
			).toHaveText("Alcoholic");
			await expect(
				seatLocator(rae.page, 1).getByTestId("token-shown"),
			).toHaveCount(0);

			// The storyteller chooses which character's card to send on a night card.
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(rae.page, 1);
			const menu = rae.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-wake").click();
			await seatLocator(rae.page, 1).getByTestId("awake-eye").click();
			const card = rae.page.getByTestId("night-card");
			await expect(card).toBeVisible();
			await card
				.locator(
					'[data-testid="night-card-heading"][data-heading="you-are"]',
				)
				.click();
			const picker = card.getByTestId("night-card-character-picker");
			await expect(picker).toBeVisible();
			await picker
				.locator(
					'[data-testid="night-card-character-option"][data-character-id="peeping-tom"]',
				)
				.click();
			const chip = card.getByTestId("night-message-chip").last();
			await expect(chip).toContainText("You are");
			expect(
				await chip
					.getByTestId("night-card-suggestion")
					.evaluateAll((elements) =>
						elements.map((element) => element.getAttribute("data-name")),
					),
			).toEqual(["Peeping Tom"]);
			await card.getByTestId("night-card-send").click();
			await expect(rae.page.getByTestId("night-card")).toHaveCount(0);

			// Distribute: Ines sees the character of the card she was sent.
			await rae.page.keyboard.press("5");
			await expect(setup).toBeVisible();
			await setup.getByTestId("distribute-characters").click();
			await expect(
				setup.getByTestId("distribute-characters"),
			).toBeDisabled();
			await rae.page.keyboard.press("Escape");
			await expect(ines.page.getByTestId("character-reveal")).toHaveCount(0);
			await expect(ines.page.getByTestId("acknowledge-character")).toHaveCount(0);
			await expect(seatLocator(ines.page, 1).getByTestId("token-own")).toHaveText(
				"Peeping Tom",
			);
			await expect(ines.page.getByTestId("your-character")).toContainText(
				"Peeping Tom",
			);
			await expect(ines.page.getByTestId("board")).not.toContainText(
				"Alcoholic",
			);
			await expect(
				seatLocator(rae.page, 1).getByTestId("token-official"),
			).toHaveText("Alcoholic");

			// Token picker has no second selector.
			await clickSeatTile(rae.page, 1);
			const menuAfter = rae.page.getByTestId("seat-menu");
			await menuAfter.getByTestId("menu-change-character").click();
			const editor = rae.page.getByTestId("token-editor");
			await expect(editor).toBeVisible();
			await expect(editor.getByTestId("slot-shown")).toHaveCount(0);
			await expect(editor.getByTestId("slot-official")).toHaveCount(0);
			await rae.page.getByTestId("close-token-editor").click();

			// Grimoire copy shows the real token, not the character on the card.
			await chooseCharacterFromMenu(rae.page, 2, "spook");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(rae.page, 2);
			const spookMenu = rae.page.getByTestId("seat-menu");
			await expect(spookMenu).toBeVisible();
			await spookMenu.getByTestId("menu-wake").click();
			await seatLocator(rae.page, 2).getByTestId("awake-eye").click();
			const spookCard = rae.page.getByTestId("night-card");
			await expect(spookCard).toBeVisible();
			await spookCard.getByTestId("night-show-grimoire").click();
			const overlay = rae.page.getByTestId("grimoire-copy-overlay");
			await expect(overlay).toBeVisible();
			const copySeat1 = overlay.locator(
				'[data-testid="grimoire-copy-seat"][data-seat="1"]',
			);
			await expect(copySeat1.getByTestId("grimoire-copy-token")).toHaveText(
				"Alcoholic",
			);
			await expect(overlay).not.toContainText("Peeping Tom");
			await expect(rae.page.getByTestId("token-shown")).toHaveCount(0);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
