import { expect, test } from "@playwright/test";

test("playwright runs", async ({ page }) => {
	await page.setContent("<h1>ClockinghamPalace</h1>");
	await expect(page.locator("h1")).toHaveText("ClockinghamPalace");
});
