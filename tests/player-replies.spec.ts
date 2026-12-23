
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { packCharacters } from "../packages/host/src/pack.js";
import { DESKTOP, PHONE } from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	dragPanel,
	expectPanelMoved,
	expectPanelOnScreen,
	expectSamePlace,
	panelHandle,
	seatLocator,
	storedPanelPosition,
} from "./helpers/ui.js";

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = {
		wsFrames: [],
		wsSent: [],
		errors: [],
	};
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framereceived", (frame) =>
			capture.wsFrames.push(String(frame.payload)),
		);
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

function ackedCommands(
	capture: CapturedTraffic,
	name: string,
): Array<Record<string, unknown>> {
	const acks = new Set(
		capture.wsFrames
			.map(parseMessage)
			.filter((message) => message?.type === "ack" && message.ok === true)
			.map((message) => String(message?.clientMessageId)),
	);
	return capture.wsSent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command" &&
				message.command === name &&
				acks.has(String(message.clientMessageId)),
		);
}

async function apiJoinClaim(
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name, role: "player" }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	const claim = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${data.token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(claim.status).toBe(200);
	return data.token;
}

async function readStoredToken(page: Page): Promise<string> {
	const token = await page.evaluate(() => {
		for (let i = 0; i < window.localStorage.length; i += 1) {
			const key = window.localStorage.key(i);
			if (!key?.startsWith("clockingham:")) continue;
			const raw = window.localStorage.getItem(key);
			if (!raw) continue;
			try {
				const parsed = JSON.parse(raw) as { token?: unknown };
				if (typeof parsed.token === "string" && parsed.token.length > 0) {
					return parsed.token;
				}
			} catch {
				// Ignore non-JSON values.
			}
		}
		return null;
	});
	expect(token).toBeTruthy();
	return token as string;
}

async function joinPlayerWithCapture(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	viewport = DESKTOP,
	device: Record<string, unknown> = {},
) {
	const context = await browser.newContext({ viewport, ...device });
	const page = await context.newPage();
	const capture = attachCapture(page);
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
	return { context, page, capture };
}

async function joinStorytellerWithCapture(
	browser: Browser,
	host: RunningHost,
	name = "Rae",
	viewport = DESKTOP,
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function joinSpectatorWithCapture(
	browser: Browser,
	host: RunningHost,
	name: string,
	viewport = DESKTOP,
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openSeatMenu(page: Page, seatNumber: number): Promise<Locator> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("data-seat", String(seatNumber));
	return menu;
}

async function wakeSeat(page: Page, seatNumber: number): Promise<void> {
	const menu = await openSeatMenu(page, seatNumber);
	await menu.getByTestId("menu-wake").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	await expect(
		seatLocator(page, seatNumber).getByTestId("awake-eye"),
	).toBeVisible();
}

async function openNightCard(page: Page, seatNumber: number): Promise<Locator> {
	const eye = seatLocator(page, seatNumber).getByTestId("awake-eye");
	await expect(eye).toBeVisible();
	await eye.click();
	const card = page.getByTestId("night-card");
	await expect(card).toBeVisible();
	return card;
}

async function closeNightCardIfOpen(page: Page): Promise<void> {
	if ((await page.getByTestId("night-card").count()) > 0) {
		await page.getByTestId("night-card-close").click();
		await expect(page.getByTestId("night-card")).toHaveCount(0);
	}
}

function colorOf(locator: Locator): Promise<string> {
	return locator.evaluate((element) => window.getComputedStyle(element).color);
}

function colorsOf(locator: Locator): Promise<string> {
	return locator.evaluate((element) => {
		const style = window.getComputedStyle(element);
		return [
			style.color,
			style.backgroundColor,
			style.borderColor,
			style.outlineColor,
		].join(" ");
	});
}

function iconButton(card: Locator, icon: string): Locator {
	return card.locator(`[data-testid="night-icon"][data-icon="${icon}"]`);
}

function headingButton(card: Locator, heading: string): Locator {
	return card.locator(
		`[data-testid="night-card-heading"][data-heading="${heading}"]`,
	);
}

function replyButton(panel: Locator, reply: string): Locator {
	return panel.locator(
		`[data-testid="player-night-reply"][data-reply="${reply}"]`,
	);
}

async function sendCardFromStoryteller(
	page: Page,
	seatNumber: number,
	options: { heading?: string; icon?: string } = {},
): Promise<Locator> {
	const card = await openNightCard(page, seatNumber);
	if (options.heading) {
		await headingButton(card, options.heading).click();
	}
	if (options.icon) {
		await iconButton(card, options.icon).click();
	}
	await card.getByTestId("night-card-send").click();
	await expect(page.getByTestId("night-card")).toHaveCount(0);
	return card;
}

function slotText(box: { x: number; y: number; width: number; height: number }) {
	return `${box.x},${box.y},${box.width},${box.height}`;
}

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

function packAbilities(): string[] {
	return packCharacters()
		.map((character) => character.ability)
		.filter((ability) => ability.length > 0);
}

function squash(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

test.describe("M1c.3 player replies and card history", () => {
	test("player panel shows Received history, the reply palette and pick mode with chips, trash and Cancel; Send closes it and the reply appears under the matching entry for all storytellers with the gold replied overlay", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let quinnContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const quinn = await joinStorytellerWithCapture(browser, host, "Quinn");
			quinnContext = quinn.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { heading: "make-a-choice" });

			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("role", "dialog");
			await expect(panel).toHaveAttribute("aria-label", "You are a woke");
			await expect(panel.getByTestId("player-night-card-title")).toHaveText(
				"You are a woke",
			);
			await expect(panel.getByTestId("player-night-card-close")).toBeVisible();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);
			// Opening and replying are player commands, not chat messages.
			expect(
				ines.capture.wsSent
					.map(parseMessage)
					.filter((message) => message?.type === "chat"),
			).toEqual([]);

			// Desktop: bottom-center panel.
			const panelBox = await panel.boundingBox();
			expect(panelBox).not.toBeNull();
			if (panelBox) {
				const centerX = panelBox.x + panelBox.width / 2;
				expect(Math.abs(centerX - 720)).toBeLessThan(40);
				expect(panelBox.y + panelBox.height).toBeGreaterThan(860);
			}

			// Received row: purple arrow and the sent message chips.
			const received = panel.getByTestId("player-night-received");
			await expect(received).toBeVisible();
			const receivedLabel = received.getByTestId("player-night-received-label");
			await expect(receivedLabel).toContainText("Received");
			await expect.poll(() => colorOf(receivedLabel)).toContain("180, 140, 255");
			await expect(
				received
					.getByTestId("player-night-chip")
					.filter({ hasText: "Make a choice" }),
			).toBeVisible();

			// Reply palette.
			const palette = panel.getByTestId("player-night-reply");
			await expect(palette).toHaveCount(6);
			const paletteInfo = await palette.evaluateAll((elements) =>
				elements.map((element) => ({
					reply: element.getAttribute("data-reply"),
					label: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
				})),
			);
			expect(paletteInfo).toEqual([
				{ reply: "got-it", label: "Got it" },
				{ reply: "yes", label: "Yes" },
				{ reply: "no", label: "No" },
				{ reply: "player", label: "Player" },
				{ reply: "character", label: "Character" },
				{ reply: "custom", label: "Custom" },
			]);
			await expect(panel.getByTestId("player-night-send")).toBeDisabled();

			// Icon reply chips, Character picker and Custom text share the Response row and trash.
			await replyButton(panel, "yes").click();
			await expect(
				panel.getByTestId("player-night-response-chip").filter({ hasText: "Yes" }),
			).toBeVisible();
			await expect(panel.getByTestId("player-night-send")).toBeEnabled();
			await panel.getByTestId("player-night-response-clear").click();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				0,
			);

			await replyButton(panel, "character").click();
			const characterOptions = panel.getByTestId(
				"player-night-character-option",
			);
			const peepingTom = panel.locator(
				'[data-testid="player-night-character-option"][data-name="Peeping Tom"]',
			);
			await expect(peepingTom).toBeVisible();
			await expect(characterOptions.first()).toBeVisible();
			await peepingTom.click();
			await expect(
				panel
					.getByTestId("player-night-response-chip")
					.filter({ hasText: "Peeping Tom" }),
			).toBeVisible();
			await panel.getByTestId("player-night-response-clear").click();

			await replyButton(panel, "custom").click();
			const customInput = panel.getByTestId("player-night-custom-input");
			await expect(customInput).toBeVisible();
			await customInput.fill("Hello there");
			await panel.getByTestId("player-night-custom-add").click();
			await expect(
				panel
					.getByTestId("player-night-response-chip")
					.filter({ hasText: "Hello there" }),
			).toBeVisible();
			await panel.getByTestId("player-night-response-clear").click();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				0,
			);

			// Player pick mode.
			await replyButton(panel, "player").click();
			await expect(replyButton(panel, "player")).toHaveAttribute(
				"data-active",
				"true",
			);
			await expect(panel.getByTestId("player-night-pick-hint")).toHaveText(
				"Select a player by clicking on their token in the town square",
			);
			await expect(panel.getByTestId("player-night-pick-cancel")).toBeVisible();
			await clickSeatTile(ines.page, 2);
			await expect(
				seatLocator(ines.page, 2).getByTestId("seat-tile"),
			).toHaveAttribute("data-picked", "true");
			await clickSeatTile(ines.page, 3);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Juno"]',
				),
			).toBeVisible();
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Teo"]',
				),
			).toBeVisible();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			// An empty seat is not a player pick and is not claimed.
			await clickSeatTile(ines.page, 5);
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				2,
			);
			await expect(seatLocator(ines.page, 5)).toHaveAttribute(
				"data-occupied",
				"false",
			);
			// In pick mode your own seat is picked like any other, and picked again it is removed.
			await clickSeatTile(ines.page, 1);
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-tile"),
			).toHaveAttribute("data-picked", "true");
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Ines"]',
				),
			).toBeVisible();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				3,
			);
			await clickSeatTile(ines.page, 1);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Ines"]',
				),
			).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-tile"),
			).not.toHaveAttribute("data-picked", "true");

			// Trash clears the picks.
			await panel.getByTestId("player-night-response-clear").click();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				0,
			);
			await expect(
				seatLocator(ines.page, 2).getByTestId("seat-tile"),
			).not.toHaveAttribute("data-picked", "true");
			// Cancel leaves pick mode; clicking a seat does not pick any more.
			await clickSeatTile(ines.page, 2);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Juno"]',
				),
			).toBeVisible();
			await panel.getByTestId("player-night-pick-cancel").click();
			await expect(panel.getByTestId("player-night-pick-hint")).toHaveCount(0);
			await expect(replyButton(panel, "player")).not.toHaveAttribute(
				"data-active",
				"true",
			);
			await clickSeatTile(ines.page, 4);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Bram"]',
				),
			).toHaveCount(0);
			await expect(ines.page.getByTestId("seat-menu")).toBeVisible();
			await ines.page.keyboard.press("Escape");
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			// Outside pick mode a click on your own seat makes no pick and opens
			// its seat menu, as anywhere else; the panel stays open.
			await clickSeatTile(ines.page, 1);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Ines"]',
				),
			).toHaveCount(0);
			await expect(ines.page.getByTestId("seat-menu")).toBeVisible();
			await ines.page.keyboard.press("Escape");
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			// Esc closes the night card with everything else; N brings it back
			// with the reply kept.
			await expect(panel).toHaveCount(0);
			await ines.page.keyboard.press("n");
			await expect(panel).toBeVisible();

			// Pick one more player and send.
			await replyButton(panel, "player").click();
			await expect(panel.getByTestId("player-night-pick-hint")).toBeVisible();
			await clickSeatTile(ines.page, 3);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="player"][data-name="Teo"]',
				),
			).toBeVisible();
			await panel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			const replyCommands = ackedCommands(ines.capture, "night-card.reply");
			const replyPayload = replyCommands[0]?.payload as {
				cardId?: unknown;
				message?: unknown;
			};
			expect(typeof replyPayload.cardId).toBe("string");
			expect(replyPayload.message).toEqual([
				{ kind: "player", name: "Juno" },
				{ kind: "player", name: "Teo" },
			]);
			await expect(panel).toHaveCount(0);
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			expect(
				ines.capture.wsSent
					.map(parseMessage)
					.filter((message) => message?.type === "chat"),
			).toEqual([]);

			// Storytellers see the reply under the matching sent entry, never in the new message row.
			const raeCard = await openNightCard(rae.page, 1);
			const quinnCard = await openNightCard(quinn.page, 1);
			for (const [who, card] of [
				["rae", raeCard],
				["quinn", quinnCard],
			] as const) {
				const sentEntry = card.getByTestId("night-card-sent-entry");
				await expect(sentEntry, who).toHaveCount(1);
				await expect(sentEntry, who).toHaveAttribute(
					"data-card-id",
					String(replyPayload.cardId),
				);
				await expect(sentEntry, who).toHaveAttribute("data-status", "answered");
				await expect(
					sentEntry.getByTestId("night-card-entry-status"),
					who,
				).toHaveText("Answered");
				const replyEntry = sentEntry.getByTestId("night-card-reply-entry");
				await expect(replyEntry, who).toHaveCount(1);
				await expect(replyEntry, who).toHaveAttribute("data-from", "Ines");
				await expect(replyEntry, who).toContainText("Juno");
				await expect(replyEntry, who).toContainText("Teo");
				await expect(card.getByTestId("night-message-chip"), who).toHaveCount(
					0,
				);
			}

			// Gold replied overlay on the storyteller board.
			for (const [who, page] of [
				["rae", rae.page],
				["quinn", quinn.page],
			] as const) {
				const replied = seatLocator(page, 1).getByTestId("card-replied");
				await expect(replied, who).toBeVisible();
				await expect(replied, who).toHaveAttribute(
					"aria-label",
					"Night card replied",
				);
				await expect.poll(() => colorsOf(replied), who).toContain("240, 180, 90");
				await expect(
					seatLocator(page, 1).getByTestId("card-waiting"),
					who,
				).toHaveCount(0);
				for (const seatNumber of [2, 3, 4, 5]) {
					await expect(
						seatLocator(page, seatNumber).getByTestId("card-replied"),
						`${who} seat ${seatNumber}`,
					).toHaveCount(0);
				}
			}

			// Player's Sent row, with the orange arrow, returns on N and the panel reopens from the seat.
			await ines.page.keyboard.press("n");
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			const sentRow = ines.page.getByTestId("player-night-sent");
			await expect(sentRow).toBeVisible();
			const sentLabel = sentRow.getByTestId("player-night-sent-label");
			await expect(sentLabel).toContainText("Sent");
			await expect.poll(() => colorOf(sentLabel)).toContain("255, 138, 61");
			await expect(
				sentRow.getByTestId("player-night-sent-entry"),
			).toHaveAttribute("data-card-id", String(replyPayload.cardId));
			for (const label of ["Juno", "Teo"]) {
				await expect(
					sentRow.getByTestId("player-night-chip").filter({ hasText: label }),
				).toBeVisible();
			}
			await expect(
				ines.page.getByTestId("player-night-received").getByTestId(
					"player-night-chip",
				),
			).toHaveCount(1);
			await ines.page.getByTestId("player-night-card-close").click();
			await expect(ines.page.getByTestId("player-night-card")).toHaveCount(0);
			await expect(ines.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(ines.page.getByTestId("board")).not.toContainText(
				"You are a woke",
			);
			// Closing does not delete the card; the Night card item on the player's seat menu reopens it.
			await clickSeatTile(ines.page, 1);
			await ines.page.getByTestId("seat-menu").getByTestId("menu-night-card").click();
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await expect(ines.page.getByTestId("player-night-sent")).toBeVisible();

			// Player-only data never reaches a player's messages or public endpoints.
			const playerFrames = ines.capture.wsFrames.join("\n");
			expect(playerFrames).not.toMatch(
				/cardWaiting|cardReplied|"recipients"|"recipientPlayerIds"/,
			);
			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const body = await (await fetch(endpoint)).text();
				expect(body).not.toMatch(/nightCards|cardWaiting|cardReplied|answers/);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await quinnContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

test("the player's night card panel moves by its header on desktop, keeps its place when closed and reopened and on resize, resets on double-click, and stays a fixed bottom sheet on a phone", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: Array<{ close: () => Promise<void> }> = [];
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			const rae = await joinStorytellerWithCapture(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			contexts.push(ines.context);
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { icon: "yes" });

			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-movable", "player-night-card");
			const defaultBox = await panel.boundingBox();
			expect(defaultBox).not.toBeNull();

			// Positions are this viewer's own: nothing goes to the host.
			const sentBefore = ines.capture.wsSent.length;
			const drag = await dragPanel(ines.page, panel, "player-night-card", 300, -420);
			expectPanelMoved(drag, 300, -420);
			expect(ines.capture.wsSent.slice(sentBefore).join("\n")).not.toContain(
				"position",
			);
			expect(
				await storedPanelPosition(ines.page, host.tableId, "player-night-card"),
			).not.toBeNull();
			expect(
				await storedPanelPosition(rae.page, host.tableId, "player-night-card"),
			).toBeNull();

			// Closing and reopening (N) keeps the position.
			await panel.getByTestId("player-night-card-close").click();
			await expect(panel).toHaveCount(0);
			await ines.page.keyboard.press("n");
			await expect(panel).toBeVisible();
			expectSamePlace(drag.after, await panel.boundingBox());

			// A smaller window keeps the move and pulls the panel back on screen.
			await ines.page.setViewportSize({ width: 800, height: 600 });
			await expectPanelOnScreen(ines.page, panel);
			const resizedBox = await panel.boundingBox();
			expect(Math.abs((resizedBox?.x ?? 0) - (defaultBox?.x ?? 0))).toBeGreaterThan(
				50,
			);
			await ines.page.setViewportSize(DESKTOP);
			expectSamePlace(drag.after, await panel.boundingBox());

			// Double-clicking the header puts it back.
			await panelHandle(ines.page, "player-night-card").dblclick();
			expectSamePlace(defaultBox, await panel.boundingBox());

			// Phone: the same panel is a bottom sheet and does not move.
			const phone = await joinPlayerWithCapture(
				browser,
				host,
				"Odile",
				4,
				PHONE,
			);
			contexts.push(phone.context);
			await wakeSeat(rae.page, 4);
			await sendCardFromStoryteller(rae.page, 4, { icon: "yes" });
			const sheet = phone.page.getByTestId("player-night-card");
			await expect(sheet).toBeVisible();
			const sheetBox = await sheet.boundingBox();
			const sheetDrag = await dragPanel(
				phone.page,
				sheet,
				"player-night-card",
				0,
				-300,
			);
			expectSamePlace(sheetBox, sheetDrag.after);
			expect(
				await storedPanelPosition(phone.page, host.tableId, "player-night-card"),
			).toBeNull();
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(phone.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("entries track sent, opened and answered; N reopens tonight's cards until the next dusk; history is grouped per night and closing never deletes it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			const sentMark = ines.capture.wsFrames.length;
			await sendCardFromStoryteller(rae.page, 1, { heading: "make-a-choice" });
			await expect
				.poll(() => ines.capture.wsFrames.length)
				.toBeGreaterThan(sentMark);
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);

			// Entry goes from sent to opened (and to answered after the reply).
			const raeCard = await openNightCard(rae.page, 1);
			const firstEntry = raeCard.getByTestId("night-card-sent-entry");
			await expect(firstEntry).toHaveAttribute("data-status", "opened");
			await expect(firstEntry.getByTestId("night-card-entry-status")).toHaveText(
				"Opened",
			);

			// Player replies Got it and Send closes the panel.
			const panel = ines.page.getByTestId("player-night-card");
			await replyButton(panel, "got-it").click();
			await panel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			const gotItPayload = ackedCommands(ines.capture, "night-card.reply")[0]
				?.payload as { message?: unknown } | undefined;
			expect(gotItPayload?.message).toEqual([
				{ kind: "icon", icon: "got-it" },
			]);
			await expect(panel).toHaveCount(0);
			await expect(firstEntry).toHaveAttribute("data-status", "answered");
			await expect(firstEntry.getByTestId("night-card-entry-status")).toHaveText(
				"Answered",
			);
			await expect(
				firstEntry.getByTestId("night-card-reply-entry"),
			).toContainText("Got it");
			await closeNightCardIfOpen(rae.page);

			// N reopens tonight's card; it stays reopenable through the following day.
			await ines.page.keyboard.press("n");
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await expect(ines.page.getByTestId("player-night-sent")).toContainText(
				"Got it",
			);
			await ines.page.getByTestId("player-night-card-close").click();
			await expect(ines.page.getByTestId("player-night-card")).toHaveCount(0);
			await rae.page.getByTestId("dawn-button").click();
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await ines.page.keyboard.press("n");
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await ines.page.getByTestId("player-night-card-close").click();
			await expect(ines.page.getByTestId("player-night-card")).toHaveCount(0);

			// Next dusk (night 2) starts with no new card for tonight: N leaves it closed.
			await rae.page.keyboard.press("n");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await ines.page.waitForTimeout(250);
			await ines.page.keyboard.press("n");
			await ines.page.waitForTimeout(250);
			await expect(ines.page.getByTestId("player-night-card")).toHaveCount(0);

			// A new card on night 2 opens the panel and history is grouped per night.
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { icon: "no" });
			const panel2 = ines.page.getByTestId("player-night-card");
			await expect(panel2).toBeVisible();
			const groups = panel2.getByTestId("player-night-group");
			await expect(groups).toHaveCount(2);
			await expect(groups.nth(0)).toHaveAttribute("data-night", "1");
			await expect(groups.nth(0)).toContainText("Night 1");
			await expect(groups.nth(1)).toHaveAttribute("data-night", "2");
			await expect(groups.nth(1)).toContainText("Night 2");
			await expect(groups.nth(0)).toContainText("Make a choice");
			await expect(groups.nth(0)).toContainText("Got it");
			await expect(groups.nth(1)).toContainText("No");
			// Night cards do not fade.
			const oldChip = groups
				.nth(0)
				.getByTestId("player-night-chip")
				.filter({ hasText: "Make a choice" });
			expect(
				await oldChip.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						opacity: style.opacity,
						className: element.className,
					};
				}),
			).toMatchObject({ opacity: "1" });
			expect(
				await oldChip.evaluate((element) => element.className),
			).not.toMatch(/fade/i);

			// Storyteller history groups per night as well, and closing keeps it.
			await closeNightCardIfOpen(rae.page);
			const reopened = await openNightCard(rae.page, 1);
			await expect(
				reopened.getByTestId("night-card-sent-entry"),
			).toHaveCount(2);
			await expect(
				reopened.getByTestId("night-card-history-group"),
			).toHaveCount(2);
			await expect(
				reopened.getByTestId("night-card-history-group").nth(0),
			).toHaveAttribute("data-night", "1");
			await expect(
				reopened.getByTestId("night-card-sent-entry").nth(0),
			).toHaveAttribute("data-status", "answered");
			await expect(
				reopened.getByTestId("night-card-sent-entry").nth(1),
			).toHaveAttribute("data-status", "opened");

			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("co-storytellers share one live card and can add to it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let quinnContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const quinn = await joinStorytellerWithCapture(browser, host, "Quinn");
			quinnContext = quinn.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await expect(
				seatLocator(quinn.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await sendCardFromStoryteller(rae.page, 1, { icon: "yes" });

			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();

			// Both storytellers see the shared card and its history live.
			const raeCard = await openNightCard(rae.page, 1);
			const quinnCard = await openNightCard(quinn.page, 1);
			for (const card of [raeCard, quinnCard]) {
				const entry = card.getByTestId("night-card-sent-entry");
				await expect(entry).toHaveCount(1);
				await expect(entry).toContainText("Yes");
				await expect(entry).toHaveAttribute("data-status", "opened");
			}

			// Quinn adds a second card to the same live card.
			await iconButton(quinnCard, "no").click();
			await quinnCard.getByTestId("night-card-send").click();
			await expect
				.poll(() => ackedCommands(quinn.capture, "night-card.send").length)
				.toBe(1);
			await expect(quinn.page.getByTestId("night-card")).toHaveCount(0);
			await expect(raeCard.getByTestId("night-card-sent-entry")).toHaveCount(2);
			const raeEntries = await raeCard
				.getByTestId("night-card-sent-entry")
				.allInnerTexts();
			expect(raeEntries[0]).toContain("Yes");
			expect(raeEntries[1]).toContain("No");
			await expect(panel.getByTestId("player-night-chip")).toHaveCount(2);
			const receivedLabels = await panel
				.getByTestId("player-night-chip")
				.evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-chip-label")),
				);
			expect(receivedLabels).toEqual(["Yes", "No"]);

			// The reply arrives under the matching (latest) entry for both storytellers.
			await replyButton(panel, "yes").click();
			await panel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			await expect(panel).toHaveCount(0);
			const quinnCardAgain = await openNightCard(quinn.page, 1);
			for (const card of [raeCard, quinnCardAgain]) {
				const entries = card.getByTestId("night-card-sent-entry");
				await expect(entries).toHaveCount(2);
				await expect(entries.nth(0)).toHaveAttribute("data-status", "opened");
				await expect(entries.nth(1)).toHaveAttribute("data-status", "answered");
				await expect(
					entries.nth(1).getByTestId("night-card-reply-entry"),
				).toContainText("Yes");
			}
			for (const page of [rae.page, quinn.page]) {
				const replied = seatLocator(page, 1).getByTestId("card-replied");
				await expect(replied).toBeVisible();
				await expect.poll(() => colorsOf(replied)).toContain("240, 180, 90");
			}
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await quinnContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("leak check: a shared card keeps each recipient's history private, and non-recipients, non-grimoire spectators and public endpoints receive nothing of a reply", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let soraContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Bram", 4);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;
			const teo = await joinPlayerWithCapture(
				browser,
				host,
				"Teo",
				3,
				DESKTOP,
			);
			teoContext = teo.context;
			const sora = await joinSpectatorWithCapture(browser, host, "Sora");
			soraContext = sora.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			const raeCard = await openNightCard(rae.page, 1);
			await raeCard.getByTestId("night-card-add-recipient").click();
			const picker = rae.page.getByTestId("night-card-recipient-picker");
			await expect(picker).toBeVisible();
			await picker
				.getByTestId("night-card-recipient-option")
				.filter({ hasText: "Teo" })
				.click();
			await iconButton(raeCard, "yes").click();
			await raeCard.getByTestId("night-card-send").click();
			await expect(rae.page.getByTestId("night-card")).toHaveCount(0);
			await expect
				.poll(() => ackedCommands(rae.capture, "night-card.send").length)
				.toBe(1);

			const inesPanel = ines.page.getByTestId("player-night-card");
			const teoPanel = teo.page.getByTestId("player-night-card");
			await expect(inesPanel).toBeVisible();
			await expect(teoPanel).toBeVisible();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(teo.capture, "night-card.open").length)
				.toBe(1);

			const teoMark = teo.capture.wsFrames.length;
			const soraMark = sora.capture.wsFrames.length;
			await replyButton(inesPanel, "got-it").click();
			await inesPanel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			await expect(inesPanel).toHaveCount(0);
			await expect
				.poll(() => teo.capture.wsFrames.length)
				.toBeGreaterThan(teoMark);
			await expect
				.poll(() => sora.capture.wsFrames.length)
				.toBeGreaterThan(soraMark);

			// Teo, the other recipient of the same card, learns nothing of Ines's reply.
			await teo.page.waitForTimeout(100);
			const teoFrames = teo.capture.wsFrames.slice(teoMark).join("\n");
			expect(teoFrames).not.toMatch(
				/cardWaiting|cardReplied|"answers"|"recipientPlayerIds"|"got-it"/,
			);
			await expect(teoPanel.getByTestId("player-night-sent")).toHaveCount(0);
			for (const view of teo.capture.wsFrames.slice(teoMark).map(parseMessage)) {
				const table = view?.view as
					| { nightCards?: Array<{ answers?: unknown }>; seats?: unknown[] }
					| undefined;
				if (!table) continue;
				for (const card of table.nightCards ?? []) {
					expect(card.answers, "teo card answers").toBeUndefined();
				}
				for (const seat of table.seats ?? []) {
					expect(seat).not.toHaveProperty("cardReplied");
				}
			}

			// Sora receives nothing of the card or its reply.
			const soraFrames = sora.capture.wsFrames.slice(soraMark).join("\n");
			expect(soraFrames).not.toMatch(
				/nightCards|cardWaiting|cardReplied|"answers"|night-card|"got-it"/,
			);
			await expect(sora.page.getByTestId("player-night-card")).toHaveCount(0);

			// Now Teo replies; Ines learns nothing of Teo's reply.
			const inesMark = ines.capture.wsFrames.length;
			await replyButton(teoPanel, "no").click();
			await teoPanel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(teo.capture, "night-card.reply").length)
				.toBe(1);
			await expect(teoPanel).toHaveCount(0);
			await expect
				.poll(() => ines.capture.wsFrames.length)
				.toBeGreaterThan(inesMark);
			await ines.page.waitForTimeout(100);
			const inesFrames = ines.capture.wsFrames.slice(inesMark).join("\n");
			expect(inesFrames).not.toMatch(
				/cardWaiting|cardReplied|"icon":"no"|"recipientPlayerIds"/,
			);
			await expect(ines.page.getByTestId("player-night-sent")).toHaveCount(0);
			for (const view of ines.capture.wsFrames
				.slice(inesMark)
				.map(parseMessage)) {
				const table = view?.view as
					| { nightCards?: Array<{ answers?: Array<{ name?: string }> }> }
					| undefined;
				for (const card of table?.nightCards ?? []) {
					for (const answer of card.answers ?? []) {
						expect(answer.name).toBe("Ines");
					}
				}
			}

			// Storyteller sees both answers under the same entry.
			const stCard = await openNightCard(rae.page, 1);
			const stEntry = stCard.getByTestId("night-card-sent-entry");
			await expect(stEntry).toHaveCount(1);
			await expect(stEntry).toHaveAttribute("data-status", "answered");
			const stReplies = stEntry.getByTestId("night-card-reply-entry");
			await expect(stReplies).toHaveCount(2);
			const replyTexts = await stReplies.evaluateAll((elements) =>
				elements.map((element) => ({
					from: element.getAttribute("data-from"),
					text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
				})),
			);
			expect(replyTexts).toEqual([
				{ from: "Ines", text: expect.stringContaining("Got it") },
				{ from: "Teo", text: expect.stringContaining("No") },
			]);

			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const body = await (await fetch(endpoint)).text();
				expect(body).not.toMatch(
					/nightCards|cardWaiting|cardReplied|"answers"|"got-it"/,
				);
			}
			const teoToken = await readStoredToken(teo.page);
			const teoSession = (await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${teoToken}` },
				})
			).json()) as { table?: { nightCards?: Array<Record<string, unknown>> } };
			expect(teoSession.table?.nightCards).toHaveLength(1);
			const teoSessionText = JSON.stringify(teoSession);
			expect(teoSessionText).not.toMatch(
				/recipients|recipientPlayerIds|cardWaiting|cardReplied|"got-it"/,
			);
			expect(teoSessionText).toContain('"icon":"no"');

			const inesToken = await readStoredToken(ines.page);
			const inesSession = (await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${inesToken}` },
				})
			).json()) as { table?: { nightCards?: Array<Record<string, unknown>> } };
			expect(inesSession.table?.nightCards).toHaveLength(1);
			const inesSessionText = JSON.stringify(inesSession);
			expect(inesSessionText).not.toMatch(
				/recipients|recipientPlayerIds|cardWaiting|cardReplied|"icon":"no"/,
			);
			expect(inesSessionText).toContain('"kind":"icon","icon":"got-it"');

			const soraToken = await readStoredToken(sora.page);
			const soraSession = await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${soraToken}` },
				})
			).text();
			expect(soraSession).not.toMatch(
				/nightCards|cardWaiting|cardReplied|"answers"|"got-it"/,
			);

			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(sora.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await soraContext?.close();
			await host.stop();
		}
	});

	test("leak check: a player's received card and history never contain any character's ability text", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Bram", 4);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;

			await placeToken(rae.page, 1, "clairvoyant");
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			const mark = ines.capture.wsFrames.length;
			await sendCardFromStoryteller(rae.page, 1, {
				heading: "use-your-ability",
			});

			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);
			await replyButton(panel, "got-it").click();
			await panel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			await expect(panel).toHaveCount(0);
			await ines.page.keyboard.press("n");
			await expect(panel).toBeVisible();
			await expect(panel.getByTestId("player-night-received")).toBeVisible();
			await expect(panel.getByTestId("player-night-sent")).toBeVisible();

			const panelText = squash(await panel.innerText());
			for (const ability of packAbilities()) {
				expect(
					panelText,
					`player card must not show ability: ${ability}`,
				).not.toContain(squash(ability));
			}
			await expect(panel.getByTestId("night-reminder")).toHaveCount(0);

			for (const raw of ines.capture.wsFrames.slice(mark)) {
				const view = parseMessage(raw)?.view as
					| { nightCards?: unknown }
					| undefined;
				if (!view || view.nightCards === undefined) continue;
				const cardsText = squash(JSON.stringify(view.nightCards));
				for (const ability of packAbilities()) {
					expect(cardsText).not.toContain(squash(ability));
				}
			}

			const inesToken = await readStoredToken(ines.page);
			const session = (await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${inesToken}` },
				})
			).json()) as { table?: { nightCards?: unknown } };
			expect(session.table?.nightCards).toBeDefined();
			const sessionCardsText = squash(
				JSON.stringify(session.table?.nightCards),
			);
			for (const ability of packAbilities()) {
				expect(sessionCardsText).not.toContain(squash(ability));
			}

			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("phone sheet: the player panel is a bottom sheet with 44px touch targets and sends a reply", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			await apiJoinClaim(host, "Odile", 5);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				PHONE,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { heading: "make-a-choice" });

			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("role", "dialog");
			await expect(panel).toHaveAttribute("aria-label", "You are a woke");
			await expect(panel.getByTestId("player-night-card-title")).toHaveText(
				"You are a woke",
			);
			expect(
				await panel.evaluate(
					(element) => window.getComputedStyle(element).pointerEvents,
				),
			).toBe("auto");
			const box = await panel.boundingBox();
			expect(box, "panel box").not.toBeNull();
			if (box) {
				expect(box.x, slotText(box)).toBeLessThanOrEqual(12);
				expect(box.width, slotText(box)).toBeGreaterThanOrEqual(366);
				expect(box.y + box.height, slotText(box)).toBeGreaterThanOrEqual(830);
				expect(box.y, slotText(box)).toBeGreaterThan(200);
			}

			// Touch targets are at least 44px.
			const touchTargets = [
				await panel.getByTestId("player-night-card-close").boundingBox(),
				await panel.getByTestId("player-night-send").boundingBox(),
				...(await panel.getByTestId("player-night-reply").evaluateAll((els) =>
					els.map((element) => {
						const rect = element.getBoundingClientRect();
						return {
							x: rect.x,
							y: rect.y,
							width: rect.width,
							height: rect.height,
						};
					}),
				)),
			];
			for (const target of touchTargets) {
				expect(target, "reply touch target").not.toBeNull();
				if (target) {
					expect(target.width, slotText(target)).toBeGreaterThanOrEqual(44);
					expect(target.height, slotText(target)).toBeGreaterThanOrEqual(44);
				}
			}

			await replyButton(panel, "player").click();
			await expect(panel.getByTestId("player-night-pick-hint")).toBeVisible();
			const cancelBox = await panel
				.getByTestId("player-night-pick-cancel")
				.boundingBox();
			expect(cancelBox).not.toBeNull();
			if (cancelBox) {
				expect(cancelBox.width).toBeGreaterThanOrEqual(44);
				expect(cancelBox.height).toBeGreaterThanOrEqual(44);
			}

			// Pick two seats that are still visible above the sheet.
			const openBox = await panel.boundingBox();
			const panelTop = openBox ? openBox.y : 0;
			const visibleSeats: number[] = [];
			for (const seatNumber of [2, 5, 3, 4]) {
				const tile = seatLocator(ines.page, seatNumber).getByTestId("seat-tile");
				const tileBox = await tile.boundingBox();
				if (tileBox && tileBox.y + tileBox.height / 2 < panelTop - 4) {
					visibleSeats.push(seatNumber);
				}
			}
			expect(visibleSeats.length).toBeGreaterThanOrEqual(2);
			for (const seatNumber of visibleSeats.slice(0, 2)) {
				await clickSeatTile(ines.page, seatNumber);
			}
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				2,
			);
			const clearBox = await panel
				.getByTestId("player-night-response-clear")
				.boundingBox();
			expect(clearBox).not.toBeNull();
			if (clearBox) {
				expect(clearBox.width).toBeGreaterThanOrEqual(44);
				expect(clearBox.height).toBeGreaterThanOrEqual(44);
			}
			const sendBox = await panel
				.getByTestId("player-night-send")
				.boundingBox();
			expect(sendBox).not.toBeNull();
			if (sendBox) {
				expect(sendBox.width).toBeGreaterThanOrEqual(44);
				expect(sendBox.height).toBeGreaterThanOrEqual(44);
			}
			await panel.getByTestId("player-night-send").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			await expect(panel).toHaveCount(0);
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("night-wake screen at desktop width has a visual baseline", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			await apiJoinClaim(host, "Odile", 5);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				DESKTOP,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { heading: "make-a-choice" });
			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);
			await replyButton(panel, "player").click();
			await clickSeatTile(ines.page, 2);
			await clickSeatTile(ines.page, 3);
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				2,
			);
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.open").length)
				.toBe(1);
			await ines.page.mouse.move(1, 1);
			await ines.page.evaluate(() => document.fonts.ready);
			await expect(ines.page).toHaveScreenshot("night-wake-desktop.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("phone-night screen at phone width has a visual baseline", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await apiJoinClaim(host, "Juno", 2);
			await apiJoinClaim(host, "Teo", 3);
			await apiJoinClaim(host, "Bram", 4);
			await apiJoinClaim(host, "Odile", 5);
			const rae = await joinStorytellerWithCapture(browser, host);
			raeContext = rae.context;
			const ines = await joinPlayerWithCapture(
				browser,
				host,
				"Ines",
				1,
				PHONE,
			);
			inesContext = ines.context;

			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await sendCardFromStoryteller(rae.page, 1, { heading: "make-a-choice" });
			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await replyButton(panel, "player").click();
			const panelBox = await panel.boundingBox();
			const panelTop = panelBox ? panelBox.y : 500;
			let picked = 0;
			for (const seatNumber of [2, 5, 3, 4]) {
				if (picked >= 2) break;
				const tileBox = await seatLocator(ines.page, seatNumber)
					.getByTestId("seat-tile")
					.boundingBox();
				if (tileBox && tileBox.y + tileBox.height / 2 < panelTop - 4) {
					await clickSeatTile(ines.page, seatNumber);
					picked += 1;
				}
			}
			expect(picked).toBe(2);
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				2,
			);
			await ines.page.mouse.move(1, 1);
			await ines.page.evaluate(() => document.fonts.ready);
			await expect(ines.page).toHaveScreenshot("phone-night-phone.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});
});

type PlaytestTable = {
	rae: Awaited<ReturnType<typeof joinStorytellerWithCapture>>;
	player: Awaited<ReturnType<typeof joinPlayerWithCapture>>;
};

/** Seven seats with characters dealt, as in a real game: six players joined by API, the browser player in seat 1. */
const PLAYTEST_PLAYERS: ReadonlyArray<[string, number]> = [
	["Juno", 2],
	["Teo", 3],
	["Bram", 4],
	["Odile", 5],
	["Cato", 6],
	["Sable", 7],
];

async function playtestNightCard(
	browser: Browser,
	host: RunningHost,
	viewport = DESKTOP,
	device: Record<string, unknown> = {},
): Promise<PlaytestTable> {
	for (const [name, seatNumber] of PLAYTEST_PLAYERS) {
		await apiJoinClaim(host, name, seatNumber);
	}
	const rae = await joinStorytellerWithCapture(browser, host);
	const player = await joinPlayerWithCapture(
		browser,
		host,
		"Mira",
		1,
		viewport,
		device,
	);
	const tokens = [
		"clairvoyant",
		"devil",
		"alcoholic",
		"aristocrat",
		"introvert",
		"cook",
		"friar",
	];
	for (const [index, id] of tokens.entries()) {
		await assignCharacterOnBoard(rae.page, index + 1, id);
	}
	await rae.page.keyboard.press("5");
	const setup = rae.page.getByTestId("setup-screen");
	await expect(setup).toBeVisible();
	await setup.getByTestId("distribute-characters").click();
	await expect(setup).toHaveCount(0);
	await rae.page.keyboard.press("n");
	await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
		"data-phase",
		"night",
	);
	await wakeSeat(rae.page, 1);
	await sendCardFromStoryteller(rae.page, 1, { heading: "this-player-is" });
	return { rae, player };
}

for (const layout of [
	{ name: "desktop", viewport: DESKTOP, device: {} },
	{
		name: "phone",
		viewport: PHONE,
		device: { hasTouch: true, isMobile: true },
	},
] as const) {
	test(`PT2 playtest: with seven players and characters dealt, a player picks any seat (their own included) and a character through real clicks on the ${layout.name} layout, and Send delivers both to the storyteller`, async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 7 });
		let raeContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const { rae, player } = await playtestNightCard(
				browser,
				host,
				layout.viewport,
				{ ...layout.device },
			);
			raeContext = rae.context;
			playerContext = player.context;
			const page = player.page;
			page.setDefaultTimeout(10_000);
			const press = async (locator: Locator) =>
				layout.name === "phone" ? locator.tap() : locator.click();
			const panel = page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await expect(panel.getByTestId("player-night-chip").filter({ hasText: "This player is" })).toBeVisible();

			await press(replyButton(panel, "player"));
			await expect(panel.getByTestId("player-night-pick-hint")).toBeVisible();

			// Every seat tile takes the click: the panel covers none of them.
			const picks: Array<[number, string]> = [
				[2, "Juno"],
				[3, "Teo"],
				[4, "Bram"],
				[5, "Odile"],
				[6, "Cato"],
				[7, "Sable"],
				[1, "Mira"],
			];
			for (const [seatNumber, name] of picks) {
				await press(seatLocator(page, seatNumber).getByTestId("seat-tile"));
				await expect(
					panel.locator(
						`[data-testid="player-night-response-chip"][data-kind="player"][data-name="${name}"]`,
					),
				).toBeVisible();
			}
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				7,
			);
			// A picked seat clicked again removes the pick.
			await press(seatLocator(page, 4).getByTestId("seat-tile"));
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				6,
			);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-name="Bram"]',
				),
			).toHaveCount(0);
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);

			// Cancel leaves pick mode with the picks kept; the full panel returns.
			await press(panel.getByTestId("player-night-pick-cancel"));
			await expect(panel.getByTestId("player-night-pick-hint")).toHaveCount(0);
			await expect(panel.getByTestId("player-night-card-title")).toBeVisible();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(6);
			await press(replyButton(panel, "character"));
			await press(
				panel.getByTestId("player-night-character-option").filter({ hasText: "Cook" }),
			);
			await expect(
				panel.locator(
					'[data-testid="player-night-response-chip"][data-kind="character"][data-name="Cook"]',
				),
			).toBeVisible();
			await expect(panel.getByTestId("player-night-response-chip")).toHaveCount(
				7,
			);

			await press(panel.getByTestId("player-night-send"));
			await expect
				.poll(() => ackedCommands(player.capture, "night-card.reply").length)
				.toBe(1);
			await expect(panel).toHaveCount(0);
			const payload = ackedCommands(player.capture, "night-card.reply")[0]
				?.payload as { message?: unknown };
			expect(payload.message).toEqual([
				{ kind: "player", name: "Juno" },
				{ kind: "player", name: "Teo" },
				{ kind: "player", name: "Odile" },
				{ kind: "player", name: "Cato" },
				{ kind: "player", name: "Sable" },
				{ kind: "player", name: "Mira" },
				{ kind: "character", name: "Cook" },
			]);
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			// The storyteller's card shows the reply with every pick.
			const card = await openNightCard(rae.page, 1);
			const entry = card.getByTestId("night-card-sent-entry");
			await expect(entry).toHaveAttribute("data-status", "answered");
			const reply = entry.getByTestId("night-card-reply-entry");
			await expect(reply).toHaveAttribute("data-from", "Mira");
			await expect(reply).toContainText("Juno");
			await expect(reply).toContainText("Sable");
			await expect(reply).toContainText("Mira");
			await expect(reply).toContainText("Cook");
			await expect(reply).not.toContainText("Bram");
			expect(rae.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});
}

