import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		role: "storyteller" | "player";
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

async function joinSpectatorPage(
	browser: Browser,
	host: RunningHost,
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill("Sora");
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page };
}

function grimoireRequest(page: Page) {
	return page.locator(
		'[data-testid="request-card"][data-kind="grimoire"]',
	);
}

test.describe("spectator requests the grimoire", () => {
	test("a spectator requests grimoire from the Users overlay, a storyteller accepts, access lasts until the game ends and must be asked for again next game", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const sora = await joinSpectatorPage(browser, host);
			contexts.push(sora.context);
			const inesToken = await apiJoin(host, {
				name: "Ines",
				role: "player",
			});
			await apiClaim(host, inesToken, 1);

			// Before the game is in progress there is no Request grimoire button.
			await sora.page.keyboard.press("u");
			let overlay = sora.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			await expect(
				overlay.getByRole("button", { name: /request grimoire/i }),
			).toHaveCount(0);
			await sora.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();

			// Start the game and wake seat 1 so grimoire access has visible data.
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(sora.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(rae.page, 1);
			const menu = rae.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-wake").click();
			await expect(rae.page.getByTestId("night-card")).toBeVisible();
			await rae.page.getByTestId("night-card-close").click();
			await expect(
				seatLocator(rae.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(sora.page.locator('[data-testid="awake-eye"]')).toHaveCount(
				0,
			);

			await sora.page.keyboard.press("u");
			overlay = sora.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			const tableRow = overlay.getByTestId("users-table");
			const copy = tableRow.getByRole("button", { name: /copy link/i });
			const request = tableRow.getByRole("button", {
				name: /request grimoire/i,
			});
			await expect(copy).toBeVisible();
			await expect(request).toBeVisible();
			await request.click();
			await sora.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();

			// The spectator sees a pending request with no countdown; so do storytellers.
			const soraRequest = grimoireRequest(sora.page);
			await expect(soraRequest).toBeVisible();
			await expect(soraRequest.getByTestId("request-countdown")).toHaveCount(0);
			await expect(soraRequest.getByTestId("request-progress")).toHaveCount(0);
			const raeRequest = grimoireRequest(rae.page);
			await expect(raeRequest).toBeVisible();
			await expect(raeRequest).toHaveAttribute("data-direction", "incoming");
			await expect(raeRequest).toHaveAttribute("data-name", "Sora");
			await expect(raeRequest.getByTestId("request-countdown")).toHaveCount(0);
			await expect(raeRequest.getByTestId("request-accept")).toBeVisible();
			await expect(raeRequest.getByTestId("request-decline")).toBeVisible();
			await sora.page.waitForTimeout(1_200);
			await expect(soraRequest).toBeVisible();

			await raeRequest.getByTestId("request-accept").click();
			await expect(grimoireRequest(rae.page)).toHaveCount(0);
			await expect(grimoireRequest(sora.page)).toHaveCount(0);

			// Accepted: the spectator can see grimoire-only data, read-only.
			await expect(
				seatLocator(sora.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(
				seatLocator(sora.page, 1).getByTestId("token-official"),
			).toHaveCount(0);

			// The reveal ends the game and the spectator's access.
			await rae.page.keyboard.press("g");
			const panel = rae.page.getByTestId("reveal-panel");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-phase", "complete", {
				timeout: 12_000,
			});
			await expect(
				sora.page.locator('[data-testid="awake-eye"]'),
			).toHaveCount(0);

			// After a new game the spectator must ask again.
			await rae.page.keyboard.press("w");
			const result = rae.page.getByTestId("game-result-panel");
			await expect(result).toBeVisible();
			await result.getByTestId("victory-good").click();
			await rae.page.getByTestId("new-game-button").click();
			const dialog = rae.page.getByTestId("new-game-dialog");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("confirm-new-game").click();
			await expect(dialog).toHaveCount(0);
			// Wait for the new game's state to arrive before starting its night.
			await expect(rae.page.getByTestId("phase-indicator")).toHaveText(/Setup/);
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(sora.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await sora.page.keyboard.press("u");
			overlay = sora.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			await expect(
				overlay.getByRole("button", { name: /request grimoire/i }),
			).toBeVisible();
			await sora.page.keyboard.press("Escape");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("declining a grimoire request removes it for the spectator and grants nothing", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const sora = await joinSpectatorPage(browser, host);
			contexts.push(sora.context);
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await sora.page.keyboard.press("u");
			const overlay = sora.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			await overlay.getByRole("button", { name: /request grimoire/i }).click();
			await sora.page.keyboard.press("Escape");

			await expect(grimoireRequest(sora.page)).toBeVisible();
			const raeRequest = grimoireRequest(rae.page);
			await expect(raeRequest).toBeVisible();
			await raeRequest.getByTestId("request-decline").click();
			await expect(grimoireRequest(rae.page)).toHaveCount(0);
			await expect(grimoireRequest(sora.page)).toHaveCount(0);

			await sora.page.keyboard.press("u");
			await expect(
				sora.page
					.getByTestId("users-overlay")
					.getByRole("button", { name: /request grimoire/i }),
			).toBeVisible();
			await sora.page.keyboard.press("Escape");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
