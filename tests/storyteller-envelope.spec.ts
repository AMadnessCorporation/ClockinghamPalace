import { expect, type Page, test } from "@playwright/test";
import {
	joinPlayer,
	joinSpectator,
	joinStoryteller,
} from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";

function storytellerTile(page: Page, name: string) {
	return page.locator(".storyteller-tile").filter({ hasText: name });
}

async function showChatIcons(page: Page, name: string): Promise<void> {
	if (
		(await storytellerTile(page, name).getByTestId("whisper-envelope").count()) ===
		0
	) {
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) {
				document.activeElement.blur();
			}
		});
		await page.keyboard.press("Enter");
	}
	await expect(
		storytellerTile(page, name).getByTestId("whisper-envelope"),
	).toBeVisible();
}

test.describe("storyteller tile envelope", () => {
	test("a player's storyteller tiles show envelopes that open that storyteller's thread, and other roles get none", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const errors = [
				...attachErrors(ines.page),
				...attachErrors(teo.page),
				...attachErrors(sora.page),
				...attachErrors(rae.page),
				...attachErrors(quinn.page),
			];

			for (const name of ["Rae", "Quinn"]) {
				await expect(
					storytellerTile(ines.page, name).getByTestId("whisper-envelope"),
				).toHaveCount(0);
			}

			await ines.page.keyboard.press("Enter");
			for (const name of ["Rae", "Quinn"]) {
				await expect(
					storytellerTile(ines.page, name).getByTestId("whisper-envelope"),
					`${name} envelope on Ines's screen`,
				).toBeVisible();
			}

			await showChatIcons(ines.page, "Rae");
			await storytellerTile(ines.page, "Rae")
				.getByTestId("whisper-envelope")
				.click();
			const textPanel = ines.page.getByTestId("text-panel");
			await expect(textPanel).toBeVisible();
			await expect(
				textPanel.locator('[data-testid="text-tab"][data-tab="Rae"]'),
			).toHaveAttribute("data-current", "true");
			await expect(ines.page.getByTestId("text-input")).toBeFocused();
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);

			await showChatIcons(ines.page, "Quinn");
			await storytellerTile(ines.page, "Quinn")
				.getByTestId("whisper-envelope")
				.click();
			await expect(
				textPanel.locator('[data-testid="text-tab"][data-tab="Quinn"]'),
			).toHaveAttribute("data-current", "true");
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);

			await teo.page.keyboard.press("Enter");
			for (const name of ["Rae", "Quinn"]) {
				await expect(
					storytellerTile(teo.page, name).getByTestId("whisper-envelope"),
					`${name} envelope on Teo's screen`,
				).toBeVisible();
			}

			await rae.page.keyboard.press("Enter");
			await expect(
				rae.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(0);
			await quinn.page.keyboard.press("Enter");
			await expect(
				quinn.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(0);
			await sora.page.keyboard.press("Enter");
			await expect(
				sora.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(0);

			expect(errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});

function attachErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	return errors;
}
