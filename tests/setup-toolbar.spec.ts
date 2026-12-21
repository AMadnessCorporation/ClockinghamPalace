import { expect, test } from "@playwright/test";
import {
	joinPlayer,
	joinStoryteller,
} from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";

test.describe("storyteller setup toolbar", () => {
	test("between games the toolbar shows Assign roles, opens setup, and shows Finish after Distribute characters", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: Array<{ close: () => Promise<void> }> = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const page = st.page;
			const topbar = page.locator(".topbar");

			// Between games: Assign roles lives in the Storytelling controls menu and replaces Reveal grimoire.
			const controls = topbar.getByTestId("storytelling-controls");
			await expect(controls).toBeVisible();
			await expect(
				topbar.getByRole("button", { name: "Reveal grimoire", exact: true }),
			).toHaveCount(0);
			for (const label of ["Assign roles", "Finish", "Reveal grimoire"]) {
				await expect(
					ines.page.getByRole("button", { name: label, exact: true }),
				).toHaveCount(0);
			}
			await expect(
				ines.page.getByTestId("storytelling-controls"),
			).toHaveCount(0);

			await controls.click();
			const controlsMenu = page.getByTestId("storytelling-controls-menu");
			await expect(controlsMenu).toBeVisible();
			await expect(controlsMenu.getByTestId("assign-roles")).toHaveText(
				"Assign roles",
			);
			await controlsMenu.getByTestId("assign-roles").click();
			const setup = page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			await expect(setup).toHaveAttribute("data-step", "characters");
			await expect(setup.getByTestId("setup-seat-row").first()).toBeVisible();
			await expect(setup.getByTestId("setup-character").first()).toBeVisible();

			// Distribute characters makes Finish appear; Finish closes setup and returns to the board.
			await setup
				.locator(
					'[data-testid="setup-seat-row"][data-seat="1"] [data-testid="setup-seat-official-select"]',
				)
				.selectOption("clairvoyant");
			await setup.getByTestId("distribute-characters").click();
			await expect(setup.getByTestId("distribute-characters")).toBeDisabled();
			const finish = topbar.getByRole("button", {
				name: "Finish",
				exact: true,
			});
			await expect(finish).toBeVisible();
			await finish.click();
			await expect(setup).toHaveCount(0);
			await expect(page.getByTestId("board")).toBeVisible();

			// During a game the button is Reveal grimoire again.
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(
				topbar.getByRole("button", { name: "Reveal grimoire", exact: true }),
			).toBeVisible();
			await controls.click();
			const menuDuringGame = page.getByTestId("storytelling-controls-menu");
			await expect(menuDuringGame).toBeVisible();
			await expect(menuDuringGame.getByTestId("assign-roles")).toHaveCount(0);
			await expect(menuDuringGame.getByTestId("shuffle-seats")).toBeDisabled();
			await page.keyboard.press("Escape");
			await expect(menuDuringGame).toHaveCount(0);
			await expect(
				topbar.getByRole("button", { name: "Assign roles", exact: true }),
			).toHaveCount(0);
			await expect(
				topbar.getByRole("button", { name: "Finish", exact: true }),
			).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
