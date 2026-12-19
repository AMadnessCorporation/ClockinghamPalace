import { expect, type Page } from "@playwright/test";

export type AudioRouteExpectation = "host" | "direct" | "own";

export async function expectAudioRouteChips(
	page: Page,
	expected: Record<string, AudioRouteExpectation>,
	options: { timeout?: number } = {},
): Promise<void> {
	await expect(page.getByTestId("relayed-badge")).toHaveCount(0);
	await expect(page.getByTestId("relayed-indicator")).toHaveCount(0);
	const voice = page.getByTestId("voice-panel");
	if ((await voice.count()) > 0) {
		expect(await voice.innerText()).not.toMatch(/relayed audio/i);
	}
	const overlay = page.getByTestId("users-overlay");
	if (!(await overlay.isVisible().catch(() => false))) {
		await page.keyboard.press("u");
	}
	await expect(overlay).toBeVisible();
	const overlayText = await overlay.innerText();
	expect(overlayText).not.toMatch(/through the host|relayed audio/i);
	for (const [name, route] of Object.entries(expected)) {
		const chip = overlay.getByTestId("users-chip").filter({ hasText: name });
		await expect(chip, `users chip for ${name}`).toHaveCount(1);
		expect((await chip.innerText()).trim()).toBe(name);
		if (route === "host") {
			await expect(chip).toHaveCSS("border-top-style", "dashed", {
				timeout: options.timeout ?? 10_000,
			});
		} else {
			const borderStyle = await chip.evaluate(
				(element) => window.getComputedStyle(element).borderTopStyle,
			);
			expect(borderStyle, `${name} chip should be solid`).not.toBe("dashed");
		}
		const marker = await chip.evaluate((element) => ({
			title: element.getAttribute("title"),
			ariaLabel: element.getAttribute("aria-label"),
		}));
		if (route === "host") {
			expect(marker.title, `${name} tooltip`).toBe("Through the host");
			expect(marker.ariaLabel, `${name} accessible name`).toBe(
				"Through the host",
			);
		} else {
			expect(marker.title ?? "", `${name} tooltip marker`).not.toContain(
				"Through the host",
			);
			expect(
				marker.ariaLabel ?? "",
				`${name} accessible name marker`,
			).not.toContain("Through the host");
		}
	}
	await page.keyboard.press("Escape");
	await expect(overlay).toBeHidden();
}
