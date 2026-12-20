import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	seatLocator,
} from "./helpers/ui.js";

type CapturedTraffic = {
	wsSent: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = { wsSent: [], errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framesent", (frame) =>
			capture.wsSent.push(String(frame.payload)),
		);
	});
	return capture;
}

function parseMessage(raw: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function commandsSent(
	capture: CapturedTraffic,
	command: string,
): Array<Record<string, unknown>> {
	return capture.wsSent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command" && message.command === command,
		);
}

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		role: "storyteller" | "player" | "spectator";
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

async function seedPlayers(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<Array<{ name: string; seat: number; token: string }>> {
	const seeded: Array<{ name: string; seat: number; token: string }> = [];
	for (const [name, seat] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seat);
		seeded.push({ name, seat, token });
	}
	return seeded;
}

async function joinStorytellerPage(browser: Browser, host: RunningHost) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openPageForToken(
	browser: Browser,
	host: RunningHost,
	token: string,
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(
		`${host.url}/t/${host.tableId}#token=${encodeURIComponent(token)}`,
	);
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function addAlcoholicReminder(
	page: Page,
	capture: CapturedTraffic,
	seatNumber: number,
): Promise<void> {
	await seatLocator(page, seatNumber).getByTestId("add-reminder").click();
	const picker = page.getByTestId("reminder-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			'[data-testid="reminder-option"][data-reminder-kind="global"][data-reminder-text="Is The Alcoholic"]',
		)
		.click();
	await expect(page.getByTestId("reminder-picker")).toBeHidden();
	const added = commandsSent(capture, "reminder.add");
	expect(added).toHaveLength(1);
	expect(added[0]?.payload).toMatchObject({
		seatNumber,
		reminder: {
			kind: "global",
			text: "Is The Alcoholic",
			sourceCharacterId: "alcoholic",
			effects: { revealRule: "replace-character" },
		},
	});
}

async function distributeCharacters(page: Page): Promise<void> {
	await page.keyboard.press("5");
	const setup = page.getByTestId("setup-screen");
	await expect(setup).toBeVisible();
	await setup.getByTestId("distribute-characters").click();
	await expect(setup.getByTestId("distribute-characters")).toBeDisabled();
	await page.keyboard.press("Escape");
	await expect(setup).toHaveCount(0);
}

async function sendYouAreCard(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-wake").click();
	await seatLocator(page, seatNumber).getByTestId("awake-eye").click();
	const card = page.getByTestId("night-card");
	await expect(card).toBeVisible();
	await card
		.locator('[data-testid="night-card-heading"][data-heading="you-are"]')
		.click();
	const picker = card.getByTestId("night-card-character-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			`[data-testid="night-card-character-option"][data-character-id="${characterId}"]`,
		)
		.click();
	await card.getByTestId("night-card-send").click();
	await expect(page.getByTestId("night-card")).toHaveCount(0);
}

async function placeAlcoholicSeat(page: Page): Promise<void> {
	for (const seatNumber of [1, 2, 3, 4]) {
		await assignCharacterOnBoard(page, seatNumber, "cook");
	}
	await assignCharacterOnBoard(page, 5, "alcoholic");
	await expect(
		seatLocator(page, 5).getByTestId("token-official"),
	).toHaveText("Alcoholic");
}

async function haltRevealAndTurnSeat(
	st: Page,
	pages: Page[],
	seatNumber: number,
): Promise<void> {
	await st.keyboard.press("g");
	const panel = st.getByTestId("reveal-panel");
	await expect(panel).toBeVisible();
	await expect(panel).toHaveAttribute("data-phase", "revealing", {
		timeout: 12_000,
	});
	await panel.getByTestId("reveal-halt").click();
	await expect(panel).toHaveAttribute("data-phase", "halted");
	await expect(seatLocator(st, seatNumber)).toHaveAttribute(
		"data-revealed",
		"false",
	);

	// Reminders are hidden and the seat is face down for everyone.
	await expect(st.getByTestId("reminder-chip")).toHaveCount(0);
	await expect(st.getByTestId("reminder-count-badge")).toHaveCount(0);
	for (const page of pages) {
		await expect(
			seatLocator(page, seatNumber).getByTestId("token-face-down"),
		).toBeVisible();
		await expect(
			seatLocator(page, seatNumber).getByTestId("token-reveal"),
		).toHaveCount(0);
	}

	// Revealing the rest turns the seat over for everyone.
	await panel.getByTestId("reveal-all").click();
	await expect(panel).toHaveAttribute("data-phase", "complete");
	await expect(seatLocator(st, seatNumber)).toHaveAttribute(
		"data-revealed",
		"true",
	);
	for (const page of pages) {
		const token = seatLocator(page, seatNumber).getByTestId("token-reveal");
		await expect(token).toBeVisible();
		await expect(token).toHaveAttribute("data-character-id", "alcoholic");
		await expect(token).toContainText("Alcoholic");
		await expect(
			seatLocator(page, seatNumber).getByTestId("token-reveal"),
		).not.toContainText("Bookkeeper");
	}
	await expect(st.getByTestId("reminder-chip")).toHaveCount(0);
}

test.describe("replace-character reveal rule", () => {
	test("with the Alcoholic on a seat and the Bookkeeper's card sent, the player sees Bookkeeper during the game and the reveal turns the seat to the Alcoholic for player, spectator and storyteller", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const soraToken = await apiJoin(host, {
				name: "Sora",
				role: "spectator",
			});
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const odile = await openPageForToken(
				browser,
				host,
				seeded[4].token,
			);
			contexts.push(odile.context);
			const spec = await openPageForToken(browser, host, soraToken);
			contexts.push(spec.context);

			await placeAlcoholicSeat(st.page);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await sendYouAreCard(st.page, 5, "bookkeeper");
			await addAlcoholicReminder(st.page, st.capture, 5);
			await distributeCharacters(st.page);

			// During the game the player's own panel shows the sent card's character.
			await expect(odile.page.getByTestId("your-character")).toContainText(
				"Bookkeeper",
			);
			await expect(
				seatLocator(odile.page, 5).getByTestId("token-own"),
			).toContainText("Bookkeeper");
			await expect(odile.page.getByTestId("board")).not.toContainText(
				"Alcoholic",
			);
			await expect(
				seatLocator(st.page, 5).getByTestId("token-official"),
			).toHaveText("Alcoholic");

			await haltRevealAndTurnSeat(st.page, [st.page, odile.page, spec.page], 5);

			expect(st.capture.errors).toEqual([]);
			expect(odile.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("with no card sent, the reminder alone turns the seat to the Alcoholic at the reveal for player, spectator and storyteller", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const soraToken = await apiJoin(host, {
				name: "Sora",
				role: "spectator",
			});
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const odile = await openPageForToken(
				browser,
				host,
				seeded[4].token,
			);
			contexts.push(odile.context);
			const spec = await openPageForToken(browser, host, soraToken);
			contexts.push(spec.context);

			await placeAlcoholicSeat(st.page);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await addAlcoholicReminder(st.page, st.capture, 5);
			await distributeCharacters(st.page);

			await expect(odile.page.getByTestId("your-character")).toContainText(
				"Alcoholic",
			);
			await expect(odile.page.getByTestId("your-character")).not.toContainText(
				"Bookkeeper",
			);

			await haltRevealAndTurnSeat(st.page, [st.page, odile.page, spec.page], 5);

			expect(st.capture.errors).toEqual([]);
			expect(odile.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
