
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { packCharacters } from "../packages/host/src/pack.js";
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

type WireView = {
	seats?: Array<Record<string, unknown>>;
	nightCards?: Array<Record<string, unknown>>;
};

function viewFrames(capture: CapturedTraffic, from: number): WireView[] {
	return capture.wsFrames
		.slice(from)
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				(message?.type === "event" || message?.type === "welcome") &&
				typeof message.view === "object" &&
				message.view !== null,
		)
		.map((message) => message.view as WireView);
}

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		pronouns?: string;
		role: "storyteller" | "player";
		hostToken?: string;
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
	options: {
		name?: string;
		viewport?: { width: number; height: number };
		device?: Record<string, unknown>;
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
		...options.device,
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(options.name ?? "Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	options: {
		viewport?: { width: number; height: number };
		device?: Record<string, unknown>;
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
		...options.device,
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function joinSpectatorPage(browser: Browser, host: RunningHost) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill("Sora");
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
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

async function openSeatMenu(
	page: Page,
	seatNumber: number,
): Promise<Locator> {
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
	await expect(page.getByTestId("night-card")).toBeVisible();
	await closeNightCardIfOpen(page);
	await expect(
		seatLocator(page, seatNumber).getByTestId("awake-eye"),
	).toBeVisible();
}

async function openNightCard(page: Page, seatNumber: number): Promise<Locator> {
	const card = page.getByTestId("night-card");
	if (
		!(await card.isVisible().catch(() => false)) ||
		!(await card
			.locator(`#night-card-recipient-${seatNumber}`)
			.isVisible()
			.catch(() => false))
	) {
		const eye = seatLocator(page, seatNumber).getByTestId("awake-eye");
		await expect(eye).toBeVisible();
		await eye.click();
		await expect(card).toBeVisible();
	}
	return card;
}

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

async function setBluffs(page: Page, ids: string[]): Promise<void> {
	await page.keyboard.press("5");
	const setup = page.getByTestId("setup-screen");
	await expect(setup).toBeVisible();
	for (const [index, id] of ids.entries()) {
		await page
			.locator(`[data-testid="bluff-select"][data-slot="${index}"]`)
			.selectOption(id);
	}
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("setup-screen")).toHaveCount(0);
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

async function messageChipLabels(card: Locator): Promise<Array<string | null>> {
	return card
		.getByTestId("night-message-chip")
		.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-chip-label")),
		);
}

async function suggestionNames(chip: Locator): Promise<Array<string | null>> {
	return chip
		.getByTestId("night-card-suggestion")
		.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-name")),
		);
}

async function seededTable(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<void> {
	for (const [name, seatNumber] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seatNumber);
	}
}

function packAbilities(): string[] {
	return packCharacters()
		.map((character) => character.ability)
		.filter((ability) => ability.length > 0);
}

function squash(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

async function expectNoAbilities(
	locator: Locator,
	label: string,
): Promise<void> {
	const text = squash(await locator.innerText());
	for (const ability of packAbilities()) {
		expect(text, `${label} must not show ability: ${ability}`).not.toContain(
			squash(ability),
		);
	}
}

test.describe("M1c.2 composing and sending night cards", () => {
	test("a woken seat opens a night card with the Wake header and +, gold reminder line with highlighted keywords, icon row, card row and Send; nothing sends until Send", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
				["Teo", 3],
				["Bram", 4],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "detective");
			await placeToken(page, 2, "devil");
			await placeToken(page, 3, "toxin-mixer");
			await placeToken(page, 4, "spook");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			const card = await openNightCard(page, 1);

			await expect(card.getByTestId("night-card-title")).toHaveText("Wake");
			const recipients = card.getByTestId("night-card-recipient");
			await expect(recipients).toHaveCount(1);
			await expect(recipients).toHaveAttribute("data-seat", "1");
			await expect(recipients).toContainText("Ines");
			const addRecipient = card.getByTestId("night-card-add-recipient");
			await expect(addRecipient).toBeVisible();
			await expect(addRecipient).toHaveText("+");

			const reminder = card.getByTestId("night-reminder");
			await expect(reminder).toBeVisible();
			await expect(reminder).toContainText("Minion");
			await expect(reminder).toContainText("Wrong");
			await expect.poll(() => colorOf(reminder)).toContain("240, 180, 90");
			const keywords = reminder.getByTestId("night-reminder-keyword");
			expect(await keywords.count()).toBeGreaterThanOrEqual(1);
			const keywordTexts = (await keywords.allInnerTexts()).map((text) =>
				text.trim(),
			);
			expect(keywordTexts).toContain("Minion");
			const reminderColor = await colorOf(reminder);
			for (const keyword of await keywords.all()) {
				const style = await keyword.evaluate((element) => {
					const computed = window.getComputedStyle(element);
					return { weight: Number(computed.fontWeight), color: computed.color };
				});
				expect(
					style.weight >= 600 || style.color !== reminderColor,
					await keyword.innerText(),
				).toBe(true);
			}
			await expectNoAbilities(card, "storyteller night card");
			await expect(card.getByTestId("night-card-warning")).toHaveCount(0);

			const icons = card.getByTestId("night-icon");
			await expect(icons).toHaveCount(16);
			const iconList = await icons.evaluateAll((elements) =>
				elements.map((element) => ({
					icon: element.getAttribute("data-icon"),
					label: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
				})),
			);
			expect(iconList).toEqual([
				{ icon: "got-it", label: "Got it" },
				{ icon: "yes", label: "Yes" },
				{ icon: "no", label: "No" },
				{ icon: "good", label: "Good" },
				{ icon: "evil", label: "Evil" },
				{ icon: "clockwise", label: "Clockwise" },
				{ icon: "anticlockwise", label: "Anticlockwise" },
				{ icon: "0", label: "0" },
				{ icon: "1", label: "1" },
				{ icon: "2", label: "2" },
				{ icon: "3", label: "3" },
				{ icon: "4", label: "4" },
				{ icon: "5", label: "5" },
				{ icon: "player", label: "Player" },
				{ icon: "character", label: "Character" },
				{ icon: "custom", label: "Custom" },
			]);

			const headings = card.getByTestId("night-card-heading");
			await expect(headings).toHaveCount(8);
			const headingList = await headings.evaluateAll((elements) =>
				elements.map((element) => ({
					heading: element.getAttribute("data-heading"),
					label: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
				})),
			);
			expect(headingList).toEqual([
				{ heading: "use-your-ability", label: "Use your ability?" },
				{ heading: "make-a-choice", label: "Make a choice" },
				{
					heading: "these-characters-are-not-in-play",
					label: "These characters are not in play",
				},
				{
					heading: "this-is-the-demon",
					label: "This is the Demon",
				},
				{
					heading: "these-are-your-minions",
					label: "These are your Minions",
				},
				{ heading: "you-are", label: "You are" },
				{ heading: "this-player-is", label: "This player is" },
				{
					heading: "this-character-selected-you",
					label: "This character selected you",
				},
			]);
			const headingText = headingList.map((entry) => entry.label).join("\n");
			expect(headingText).toContain("Minions");
			expect(headingText).toContain("Demon");

			await expect(card.getByTestId("night-message-chip")).toHaveCount(0);
			await expect(card.getByTestId("night-message-clear")).toBeVisible();
			await expect(card.getByTestId("night-card-send")).toBeDisabled();
			expect(ackedCommands(st.capture, "night-card.send")).toHaveLength(0);

			await page.keyboard.press("Escape");
			await expect(page.getByTestId("night-card")).toHaveCount(0);
			const reopened = await openNightCard(page, 1);
			await reopened.getByTestId("night-card-close").click();
			await expect(page.getByTestId("night-card")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("the gold reminder line shows only the pack's reminders, never ability text; it includes global reminders, is omitted when none apply, and stays off the sent card and history", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
				["Teo", 3],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "alcoholic");
			await placeToken(page, 2, "spook");
			await placeToken(page, 3, "clairvoyant");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			await wakeSeat(page, 2);
			await wakeSeat(page, 3);

			const globalCard = await openNightCard(page, 1);
			const globalReminder = globalCard.getByTestId("night-reminder");
			await expect(globalReminder).toBeVisible();
			await expect(globalReminder).toContainText("Is The Alcoholic");
			await expect(globalReminder).not.toContainText("You do not know");
			await expectNoAbilities(globalCard, "global reminder card");
			await closeNightCardIfOpen(page);

			const noReminderCard = await openNightCard(page, 2);
			await expect(noReminderCard.getByTestId("night-reminder")).toHaveCount(0);
			await expectNoAbilities(noReminderCard, "no-reminder card");
			await closeNightCardIfOpen(page);

			const reminderCard = await openNightCard(page, 3);
			await expect(reminderCard.getByTestId("night-reminder")).toContainText(
				"Red Herring",
			);
			await expectNoAbilities(reminderCard, "reminder card");
			await iconButton(reminderCard, "yes").click();
			await reminderCard.getByTestId("night-card-send").click();
			await expect(page.getByTestId("night-card")).toHaveCount(0);
			await expect(
				seatLocator(page, 3).getByTestId("card-waiting"),
			).toBeVisible();

			const sentCard = await openNightCard(page, 3);
			await expect(sentCard.getByTestId("night-reminder")).toContainText(
				"Red Herring",
			);
			await expect(sentCard.getByTestId("night-card-sent-entry")).toHaveCount(1);
			await expectNoAbilities(sentCard, "sent storyteller card and history");
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("the new message row keeps chips in order with a trash button, headings pre-fill editable suggestions, and Send sends one card logged by player id", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
				["Teo", 3],
				["Bram", 4],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "clairvoyant");
			await placeToken(page, 2, "devil");
			await placeToken(page, 3, "toxin-mixer");
			await placeToken(page, 4, "spook");
			await setBluffs(page, ["hero", "bookkeeper", "swordsman"]);
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 3);
			const card = await openNightCard(page, 3);
			await expect(card.getByTestId("night-card-recipient")).toContainText(
				"Teo",
			);

			await iconButton(card, "yes").click();
			await iconButton(card, "good").click();
			expect(await messageChipLabels(card)).toEqual(["Yes", "Good"]);
			await card.getByTestId("night-message-clear").click();
			await expect(card.getByTestId("night-message-chip")).toHaveCount(0);

			await headingButton(card, "these-are-your-minions").click();
			await expect(
				card.getByTestId("night-message-chip").evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-chip-label")),
				),
			).resolves.toEqual(["These are your Minions", "Teo", "Bram"]);
			await card
				.locator('[data-testid="night-message-chip"][data-chip-label="Bram"]')
				.click();
			await expect(
				card.getByTestId("night-message-chip").evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-chip-label")),
				),
			).resolves.toEqual(["These are your Minions", "Teo"]);

			await headingButton(card, "this-is-the-demon").click();
			await expect(
				card.getByTestId("night-message-chip").evaluateAll((elements) =>
					elements.slice(-2).map((element) =>
						element.getAttribute("data-chip-label"),
					),
				),
			).resolves.toEqual(["This is the Demon", "Juno"]);

			await headingButton(
				card,
				"these-characters-are-not-in-play",
			).click();
			await expect(
				card.getByTestId("night-message-chip").evaluateAll((elements) =>
					elements.slice(-4).map((element) =>
						element.getAttribute("data-chip-label"),
					),
				),
			).resolves.toEqual([
				"These characters are not in play",
				"Hero",
				"Bookkeeper",
				"Swordsman",
			]);

			await headingButton(card, "you-are").click();
			const characterPicker = card.getByTestId(
				"night-card-character-picker",
			);
			await expect(characterPicker).toBeVisible();
			await characterPicker
				.locator(
					'[data-testid="night-card-character-option"][data-character-id="peeping-tom"]',
				)
				.click();
			await expect(characterPicker).toHaveCount(0);
			let chip = card.getByTestId("night-message-chip").last();
			await expect(chip).toHaveAttribute("data-chip-label", "You are");
			expect(await suggestionNames(chip)).toEqual(["Peeping Tom"]);
			expect(await suggestionNames(chip)).not.toContain("Toxin Mixer");

			await headingButton(card, "use-your-ability").click();
			chip = card.getByTestId("night-message-chip").last();
			await expect(chip).toHaveAttribute(
				"data-chip-label",
				"Use your ability?",
			);
			expect(await suggestionNames(chip)).toEqual([]);

			await iconButton(card, "good").click();
			await iconButton(card, "3").click();
			expect(await messageChipLabels(card)).toEqual([
				"These are your Minions",
				"Teo",
				"This is the Demon",
				"Juno",
				"These characters are not in play",
				"Hero",
				"Bookkeeper",
				"Swordsman",
				"You are",
				"Use your ability?",
				"Good",
				"3",
			]);

			expect(ackedCommands(st.capture, "night-card.send")).toHaveLength(0);
			await expect(page.locator('[data-testid="card-waiting"]')).toHaveCount(
				0,
			);
			const send = card.getByTestId("night-card-send");
			await expect(send).toBeEnabled();
			await send.click();

			const waiting = seatLocator(page, 3).getByTestId("card-waiting");
			await expect(waiting).toBeVisible();
			await expect.poll(() => colorsOf(waiting)).toContain("180, 140, 255");
			for (const seatNumber of [1, 2, 4, 5]) {
				await expect(
					seatLocator(page, seatNumber).getByTestId("card-waiting"),
				).toHaveCount(0);
			}

			await expect
				.poll(() => ackedCommands(st.capture, "night-card.send").length)
				.toBe(1);
			const sends = ackedCommands(st.capture, "night-card.send");
			const payload = sends[0]?.payload as {
				recipientNames?: unknown;
				message?: unknown;
			};
			expect(payload.recipientNames).toEqual(["Teo"]);
			expect(JSON.stringify(payload)).not.toMatch(/seatNumber/);
			expect(payload.message).toEqual([
				{
					kind: "card",
					heading: "These are your Minions",
					values: [],
				},
				{ kind: "player", name: "Teo" },
				{
					kind: "card",
					heading: "This is the Demon",
					values: [],
				},
				{ kind: "player", name: "Juno" },
				{
					kind: "card",
					heading: "These characters are not in play",
					values: [],
				},
				{ kind: "character", name: "Hero" },
				{ kind: "character", name: "Bookkeeper" },
				{ kind: "character", name: "Swordsman" },
				{
					kind: "card",
					heading: "You are",
					values: [
						{
							kind: "character",
							id: "peeping-tom",
							name: "Peeping Tom",
							type: "townsfolk",
						},
					],
				},
				{
					kind: "card",
					heading: "Use your ability?",
					values: [],
				},
				{ kind: "icon", icon: "good" },
				{ kind: "icon", icon: "3" },
			]);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("+ adds another seated recipient to the same card, one send reaches both recipients and co-storytellers share the sent card live", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let quinnContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
				["Teo", 3],
			]);
			const rae = await joinStorytellerPage(browser, host);
			raeContext = rae.context;
			const quinn = await joinStorytellerPage(browser, host, {
				name: "Quinn",
			});
			quinnContext = quinn.context;
			await placeToken(rae.page, 1, "clairvoyant");
			await placeToken(rae.page, 3, "toxin-mixer");
			await rae.page.keyboard.press("n");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(rae.page, 1);
			await expect(
				seatLocator(quinn.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			const card = await openNightCard(rae.page, 1);
			await expect(card.getByTestId("night-card-recipient")).toContainText(
				"Ines",
			);

			await card.getByTestId("night-card-add-recipient").click();
			const picker = rae.page.getByTestId("night-card-recipient-picker");
			await expect(picker).toBeVisible();
			const options = picker.getByTestId("night-card-recipient-option");
			const optionInfo = await options.evaluateAll((elements) =>
				elements.map((element) => ({
					seat: element.getAttribute("data-seat"),
					name: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
				})),
			);
			expect(optionInfo).toEqual([
				{ seat: "2", name: "Juno" },
				{ seat: "3", name: "Teo" },
			]);
			await options.filter({ hasText: "Teo" }).click();
			await expect(picker).toHaveCount(0);
			await expect(card.getByTestId("night-card-recipient")).toHaveCount(2);
			const recipientTexts = await card
				.getByTestId("night-card-recipient")
				.allInnerTexts();
			expect(recipientTexts.map((text) => text.trim())).toEqual([
				"Ines",
				"Teo",
			]);

			await iconButton(card, "yes").click();
			await card.getByTestId("night-card-send").click();

			for (const page of [rae.page, quinn.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("card-waiting"),
				).toBeVisible();
				await expect(
					seatLocator(page, 3).getByTestId("card-waiting"),
				).toBeVisible();
				await expect(
					seatLocator(page, 2).getByTestId("card-waiting"),
				).toHaveCount(0);
				await expect(
					seatLocator(page, 4).getByTestId("card-waiting"),
				).toHaveCount(0);
			}

			await expect
				.poll(() => ackedCommands(rae.capture, "night-card.send").length)
				.toBe(1);
			const sends = ackedCommands(rae.capture, "night-card.send");
			expect(sends).toHaveLength(1);
			const payload = sends[0]?.payload as {
				recipientNames?: unknown;
				message?: unknown;
			};
			expect(payload.recipientNames).toEqual(["Ines", "Teo"]);
			expect(payload.message).toEqual([{ kind: "icon", icon: "yes" }]);
			expect(JSON.stringify(payload)).not.toMatch(/seatNumber/);
			expect(ackedCommands(quinn.capture, "night-card.send")).toHaveLength(0);

			const quinnCard = await openNightCard(quinn.page, 3);
			const sent = quinnCard.getByTestId("night-card-sent-entry");
			await expect(sent).toHaveCount(1);
			await expect(sent).toContainText("Yes");
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await quinnContext?.close();
			await host.stop();
		}
	});

	test("the red drunk/poisoned warning appears automatically from a reminder on that seat and never blocks sending", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Teo", 3],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "clairvoyant");
			await placeToken(page, 3, "toxin-mixer");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			await wakeSeat(page, 3);

			let card = await openNightCard(page, 1);
			await expect(card.getByTestId("night-card-warning")).toHaveCount(0);
			await closeNightCardIfOpen(page);

			let menu = await openSeatMenu(page, 1);
			await menu.getByTestId("menu-add-reminder").click();
			let picker = page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await picker
				.locator(
					'[data-testid="reminder-option"][data-reminder-text="Poisoned"]',
				)
				.click();
			await expect(page.getByTestId("reminder-picker")).toHaveCount(0);

			menu = await openSeatMenu(page, 3);
			await menu.getByTestId("menu-add-reminder").click();
			picker = page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await picker.getByTestId("custom-reminder-input").fill("Drunk");
			await picker.getByTestId("add-custom-reminder").click();
			await expect(page.getByTestId("reminder-picker")).toHaveCount(0);

			card = await openNightCard(page, 1);
			const poisonWarning = card.getByTestId("night-card-warning");
			await expect(poisonWarning).toBeVisible();
			await expect(poisonWarning).toContainText(/poison/i);
			await expect.poll(() => colorOf(poisonWarning)).toContain("255, 107, 122");
			await expect(card.getByTestId("night-card-send")).toBeDisabled();
			await iconButton(card, "got-it").click();
			const send = card.getByTestId("night-card-send");
			await expect(send).toBeEnabled();
			await send.click();
			await expect(
				seatLocator(page, 1).getByTestId("card-waiting"),
			).toBeVisible();
			await expect
				.poll(() => ackedCommands(st.capture, "night-card.send").length)
				.toBe(1);
			await closeNightCardIfOpen(page);

			const drunkCard = await openNightCard(page, 3);
			const drunkWarning = drunkCard.getByTestId("night-card-warning");
			await expect(drunkWarning).toBeVisible();
			await expect(drunkWarning).toContainText(/drunk/i);
			await expect.poll(() => colorOf(drunkWarning)).toContain("255, 107, 122");
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("leak check: non-recipient players, spectators, public state and non-grimoire sessions receive nothing of a sent night card", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let soraContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			teoContext = teo.context;
			const sora = await joinSpectatorPage(browser, host);
			soraContext = sora.context;

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 3, "toxin-mixer");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(st.page, 1);
			await st.page.waitForTimeout(100);

			const stMark = st.capture.wsFrames.length;
			const inesMark = ines.capture.wsFrames.length;
			const teoMark = teo.capture.wsFrames.length;
			const soraMark = sora.capture.wsFrames.length;

			const card = await openNightCard(st.page, 1);
			await iconButton(card, "yes").click();
			await card.getByTestId("night-card-send").click();
			await expect(
				seatLocator(st.page, 1).getByTestId("card-waiting"),
			).toBeVisible();
			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(stMark);
			await expect
				.poll(() => ines.capture.wsFrames.length)
				.toBeGreaterThan(inesMark);
			await expect
				.poll(() => teo.capture.wsFrames.length)
				.toBeGreaterThan(teoMark);
			await expect
				.poll(() => sora.capture.wsFrames.length)
				.toBeGreaterThan(soraMark);

			const stFrames = st.capture.wsFrames.slice(stMark).join("\n");
			expect(stFrames).toContain('"nightCards"');
			expect(stFrames).toContain('"cardWaiting":true');

			const inesViews = viewFrames(ines.capture, inesMark);
			expect(
				inesViews.some(
					(view) => Array.isArray(view.nightCards) && view.nightCards.length > 0,
				),
			).toBe(true);
			for (const view of inesViews) {
				for (const seat of view.seats ?? []) {
					expect(Object.hasOwn(seat, "cardWaiting")).toBe(false);
				}
				expect(JSON.stringify(view)).not.toMatch(
					/cardWaiting|"recipients"|"recipientPlayerIds"/,
				);
			}
			const inesFrames = ines.capture.wsFrames.slice(inesMark).join("\n");
			expect(inesFrames).toContain('"kind":"icon"');

			for (const outsider of [teo, sora]) {
				const frames = outsider.capture.wsFrames
					.slice(outsider === teo ? teoMark : soraMark)
					.join("\n");
				expect(frames, outsider === teo ? "teo" : "sora").not.toMatch(
					/nightCards|cardWaiting|"recipients"|"night-card"/,
				);
				expect(frames).not.toContain('"icon":"yes"');
				await expect(
					outsider.page.getByTestId("card-waiting"),
				).toHaveCount(0);
			}
			await expect(ines.page.getByTestId("card-waiting")).toHaveCount(0);

			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const body = await (await fetch(endpoint)).text();
				expect(body).not.toMatch(/nightCards|cardWaiting/i);
			}

			const teoToken = await readStoredToken(teo.page);
			const teoSession = await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${teoToken}` },
				})
			).text();
			expect(teoSession).not.toMatch(/nightCards|cardWaiting|"recipients"/);
			expect(teoSession).not.toContain('"icon":"yes"');

			const soraToken = await readStoredToken(sora.page);
			const soraSession = await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${soraToken}` },
				})
			).text();
			expect(soraSession).not.toMatch(/nightCards|cardWaiting|"recipients"/);
			expect(soraSession).not.toContain('"icon":"yes"');

			const inesToken = await readStoredToken(ines.page);
			const inesBody = (await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${inesToken}` },
				})
			).json()) as {
				table?: {
					nightCards?: Array<{ message?: unknown }>;
				};
			};
			expect(inesBody.table?.nightCards).toHaveLength(1);
			expect(inesBody.table?.nightCards?.[0]?.message).toEqual([
				{ kind: "icon", icon: "yes" },
			]);
			expect(JSON.stringify(inesBody)).not.toMatch(
				/cardWaiting|"recipients"|"recipientPlayerIds"/,
			);

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(sora.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await soraContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`storyteller night card at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				for (const [name, seat] of [
					["Ines", 1],
					["Teo", 2],
					["Juno", 3],
					["Bram", 4],
					["Odile", 5],
				] as const) {
					const token = await apiJoin(host, { name, role: "player" });
					await apiClaim(host, token, seat);
				}
				const st = await joinStorytellerPage(browser, host, {
					viewport: { width: viewport.width, height: viewport.height },
				});
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(5);
				await placeToken(page, 1, "clairvoyant");
				await placeToken(page, 2, "toxin-mixer");
				await placeToken(page, 3, "devil");
				await placeToken(page, 4, "friar");
				await placeToken(page, 5, "peeping-tom");
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wakeSeat(page, 1);
				const card = await openNightCard(page, 1);
				await iconButton(card, "yes").click();
				await headingButton(card, "make-a-choice").click();
				if (viewport.name === "phone") {
					for (const target of [
						card.getByTestId("night-card-add-recipient"),
						card.getByTestId("night-card-close"),
						card.getByTestId("night-card-send"),
						card.getByTestId("night-message-clear"),
						iconButton(card, "got-it"),
						headingButton(card, "use-your-ability"),
					]) {
						const box = await target.boundingBox();
						expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
						expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
					}
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`night-card-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}
	test("clicking a wake (the waiting overlay on a seat) opens that player's night card", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "detective");
			await placeToken(page, 2, "devil");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			const card = await openNightCard(page, 1);
			await iconButton(card, "got-it").click();
			await card.getByTestId("night-card-send").click();
			await expect(page.getByTestId("night-card")).toHaveCount(0);

			// The purple overlay means a card was sent and is waiting for a reply.
			const wake = seatLocator(page, 1).getByTestId("card-waiting");
			await expect(wake).toBeVisible();
			// Fails while the overlay lets clicks through to the seat menu.
			await wake.click({ timeout: 5000 });
			const reopened = page.getByTestId("night-card");
			await expect(reopened).toBeVisible();
			await expect(reopened.getByTestId("night-card-recipient")).toHaveText(
				"Ines",
			);
			// It opens the card directly, not the seat menu.
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			await closeNightCardIfOpen(page);

			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("the storyteller's night card is a movable panel: drag by the header, board usable, kept on screen, position kept across close, re-render and resize, double-click resets", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "detective");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			const card = await openNightCard(page, 1);
			await expect(card).toHaveAttribute("data-movable", "night-card");
			const defaultBox = await card.boundingBox();
			expect(defaultBox).not.toBeNull();

			// Drag by the header: the card moves and nothing is sent to the host.
			const sentBefore = st.capture.wsSent.length;
			const first = await dragPanel(page, card, "night-card", -220, -140);
			expectPanelMoved(first, -220, -140);
			expect(
				st.capture.wsSent.slice(sentBefore).join("\n"),
			).not.toContain("position");
			expect(
				await storedPanelPosition(page, host.tableId, "night-card"),
			).not.toBeNull();
			const movedBox = first.after;

			// The board under the card stays usable.
			await clickSeatTile(page, 2);
			await expect(page.getByTestId("seat-menu")).toHaveAttribute(
				"data-seat",
				"2",
			);
			// Escape still closes every popup, the card included.
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(card).toHaveCount(0);
			await openNightCard(page, 1);

			// A re-render of the card keeps its place and its drag.
			await iconButton(card, "got-it").click();
			await expect(card.getByTestId("night-message-chip")).toHaveCount(1);
			expectSamePlace(movedBox, await card.boundingBox());
			const second = await dragPanel(page, card, "night-card", 40, 30);
			expectPanelMoved(second, 40, 30);

			// It cannot be dragged off screen.
			await dragPanel(page, card, "night-card", -5000, -5000);
			await expectPanelOnScreen(page, card);
			await dragPanel(page, card, "night-card", 5000, 5000);
			await expectPanelOnScreen(page, card);
			const cornerBox = await card.boundingBox();

			// Closing and reopening keeps the position.
			await closeNightCardIfOpen(page);
			await openNightCard(page, 1);
			expectSamePlace(cornerBox, await card.boundingBox());

			// A smaller window pulls it back on screen; the move survives.
			await page.setViewportSize({ width: 1000, height: 700 });
			await expectPanelOnScreen(page, card);
			await page.setViewportSize({ width: 1440, height: 900 });
			const afterResize = await card.boundingBox();
			expect(afterResize).not.toBeNull();
			expect(Math.abs((afterResize?.x ?? 0) - (defaultBox?.x ?? 0))).toBeGreaterThan(
				50,
			);

			// A keyboard user focuses the header and presses Enter to put it back.
			await dragPanel(page, card, "night-card", 60, 40);
			await panelHandle(page, "night-card").focus();
			await page.keyboard.press("Enter");
			expectSamePlace(defaultBox, await card.boundingBox());

			// Double-clicking the header puts it back in its default place.
			await dragPanel(page, card, "night-card", 60, 40);
			await panelHandle(page, "night-card").dblclick();
			expectSamePlace(defaultBox, await card.boundingBox());
			expect(
				await storedPanelPosition(page, host.tableId, "night-card"),
			).toBeNull();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("on a phone the night card stays a bottom sheet that does not move", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [["Ines", 1]]);
			const st = await joinStorytellerPage(browser, host, {
				viewport: { width: 390, height: 844 },
			});
			context = st.context;
			const page = st.page;
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			const card = await openNightCard(page, 1);
			const before = await card.boundingBox();
			const drag = await dragPanel(page, card, "night-card", 0, -200);
			expectSamePlace(before, drag.after);
			expect(before?.y ?? 0).toBeGreaterThan(100);
			expect(
				await storedPanelPosition(page, host.tableId, "night-card"),
			).toBeNull();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});
});

function replyButton(panel: Locator, reply: string): Locator {
	return panel.locator(
		`[data-testid="player-night-reply"][data-reply="${reply}"]`,
	);
}

for (const layout of [
	{ name: "desktop", viewport: { width: 1440, height: 900 }, device: {} },
	{
		name: "phone",
		viewport: { width: 390, height: 844 },
		device: { hasTouch: true, isMobile: true },
	},
] as const) {
	test(`PT2: Custom opens a message field for the storyteller and the player on the ${layout.name} layout: Enter or Add adds the text, Esc closes the field, letters and digits fire no shortcut, several messages fit on one card, and both sides see them in history`, async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		const first = "Meet n5 by the old well";
		const second = "Look at seat 2 twice";
		const replyFirst = "I choose n7 twice";
		const replySecond = "Also 3 of them";
		try {
			await seededTable(host, [["Teo", 2]]);
			const st = await joinStorytellerPage(browser, host, {
				viewport: layout.viewport,
				device: { ...layout.device },
			});
			contexts.push(st.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1, {
				viewport: layout.viewport,
				device: { ...layout.device },
			});
			contexts.push(ines.context);
			const press = async (locator: Locator) =>
				layout.name === "phone" ? locator.tap() : locator.click();
			/** A phone keyboard takes the lower half of the screen: the field must stay inside what is left. */
			const expectAboveKeyboard = async (page: Page, field: Locator) => {
				if (layout.name !== "phone") return;
				const size = page.viewportSize();
				if (!size) return;
				await page.setViewportSize({ width: size.width, height: 500 });
				await expect(field).toBeVisible();
				const box = await field.boundingBox();
				expect(box).not.toBeNull();
				if (box) {
					expect(box.y).toBeGreaterThanOrEqual(0);
					expect(box.y + box.height).toBeLessThanOrEqual(500);
				}
				await page.setViewportSize(size);
				await expect(field).toBeFocused();
			};

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(st.page, 1);
			const card = await openNightCard(st.page, 1);

			// The storyteller's Custom opens a focused field instead of adding a chip.
			await press(iconButton(card, "custom"));
			const field = card.getByTestId("night-custom-input");
			await expect(field).toBeVisible();
			await expect(field).toBeFocused();
			await expect(card.getByTestId("night-message-chip")).toHaveCount(0);
			await expectAboveKeyboard(st.page, field);
			// A draft survives the next table update instead of being wiped by it.
			await field.pressSequentially(first.slice(0, 9));
			const framesBefore = st.capture.wsFrames.length;
			await apiJoin(host, { name: "Sora", role: "player" });
			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(framesBefore);
			await expect(field).toHaveValue(first.slice(0, 9));
			await field.press("End");
			await field.pressSequentially(first.slice(9));
			// The text box keeps its own focus while the field is open.
			if (layout.name === "desktop") {
				const composer = st.page.getByTestId("text-input");
				await composer.click();
				await expect(composer).toBeFocused();
				await expect(field).toHaveValue(first);
				await field.click();
			}
			// Letters and digits typed in the field fire no shortcut: n keeps the night and 5 opens no setup.
			expect(await field.inputValue()).toBe(first);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(st.page.getByTestId("setup-screen")).toHaveCount(0);
			await field.press("Enter");
			await expect(field).toHaveCount(0);
			const chips = card.getByTestId("night-message-chip");
			await expect(chips).toHaveCount(1);
			await expect(chips).toHaveAttribute("data-chip-label", first);

			// A second message with the Add button.
			await press(iconButton(card, "custom"));
			await expect(field).toBeFocused();
			await field.fill(second);
			await press(card.getByTestId("night-custom-add"));
			await expect(field).toHaveCount(0);
			await expect(chips).toHaveCount(2);
			await expect(chips.nth(1)).toHaveAttribute("data-chip-label", second);

			// Esc closes the field alone: the text is dropped and the card stays.
			await press(iconButton(card, "custom"));
			await expect(field).toBeFocused();
			await field.fill("Discard this one");
			await field.press("Escape");
			await expect(field).toHaveCount(0);
			await expect(chips).toHaveCount(2);
			await expect(card).toBeVisible();
			await expect(chips).not.toContainText(["Discard this one"]);

			await headingButton(card, "make-a-choice").click();
			await press(card.getByTestId("night-card-send"));
			await expect(st.page.getByTestId("night-card")).toHaveCount(0);
			await expect
				.poll(() => ackedCommands(st.capture, "night-card.send").length)
				.toBe(1);
			const sent = ackedCommands(st.capture, "night-card.send")[0]
				?.payload as { message?: unknown };
			expect(sent.message).toEqual([
				{ kind: "text", text: first },
				{ kind: "text", text: second },
				{ kind: "card", heading: "Make a choice", values: [] },
			]);

			// The player reads both messages exactly as written.
			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			const received = panel.getByTestId("player-night-received").getByTestId("player-night-chip");
			await expect(received.filter({ hasText: first })).toHaveText(first);
			await expect(received.filter({ hasText: second })).toHaveText(second);

			// The player's Custom field: Enter adds, Add adds, Esc closes, no shortcut fires.
			await press(replyButton(panel, "custom"));
			const input = panel.getByTestId("player-night-custom-input");
			await expect(input).toBeVisible();
			await expect(input).toBeFocused();
			await expectAboveKeyboard(ines.page, input);
			await input.pressSequentially(replyFirst.slice(0, 8));
			const playerFramesBefore = ines.capture.wsFrames.length;
			await apiJoin(host, { name: "Wren", role: "player" });
			await expect
				.poll(() => ines.capture.wsFrames.length)
				.toBeGreaterThan(playerFramesBefore);
			await expect(input).toHaveValue(replyFirst.slice(0, 8));
			await input.press("End");
			await input.pressSequentially(replyFirst.slice(8));
			expect(await input.inputValue()).toBe(replyFirst);
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(ines.page.getByTestId("setup-screen")).toHaveCount(0);
			await input.press("Enter");
			await expect(input).toHaveCount(0);
			const response = panel.getByTestId("player-night-response-chip");
			await expect(response).toHaveCount(1);
			await expect(response).toHaveAttribute("data-chip-label", replyFirst);
			await press(replyButton(panel, "custom"));
			await expect(input).toBeFocused();
			await input.fill(replySecond);
			await press(panel.getByTestId("player-night-custom-add"));
			await expect(input).toHaveCount(0);
			await expect(response).toHaveCount(2);
			await press(replyButton(panel, "custom"));
			await expect(input).toBeFocused();
			await input.fill("Discard my reply");
			await input.press("Escape");
			await expect(input).toHaveCount(0);
			await expect(response).toHaveCount(2);
			await expect(panel).toBeVisible();
			await press(panel.getByTestId("player-night-send"));
			await expect
				.poll(() => ackedCommands(ines.capture, "night-card.reply").length)
				.toBe(1);
			const replied = ackedCommands(ines.capture, "night-card.reply")[0]
				?.payload as { message?: unknown };
			expect(replied.message).toEqual([
				{ kind: "text", text: replyFirst },
				{ kind: "text", text: replySecond },
			]);
			await expect(panel).toHaveCount(0);

			// History on the storyteller's side: the messages sent and the reply as written.
			const reopened = await openNightCard(st.page, 1);
			const entry = reopened.getByTestId("night-card-sent-entry");
			await expect(entry).toHaveAttribute("data-status", "answered");
			const sentMessage = entry.getByTestId("night-card-entry-message");
			await expect(sentMessage).toContainText(first);
			await expect(sentMessage).toContainText(second);
			const reply = entry.getByTestId("night-card-reply-entry");
			await expect(reply).toHaveAttribute("data-from", "Ines");
			await expect(reply).toContainText(replyFirst);
			await expect(reply).toContainText(replySecond);
			await expect(reply).not.toContainText("Discard");
			await expect(reopened.getByTestId("night-message-chip")).toHaveCount(0);

			// History on the player's side: Received keeps both messages and Sent shows the reply.
			await clickSeatTile(ines.page, 1);
			await press(
				ines.page.getByTestId("seat-menu").getByTestId("menu-night-card"),
			);
			await expect(panel).toBeVisible();
			const sentRow = panel.getByTestId("player-night-sent");
			await expect(sentRow).toContainText(replyFirst);
			await expect(sentRow).toContainText(replySecond);
			await expect(sentRow).not.toContainText("Discard");
			await expect(
				panel.getByTestId("player-night-received").getByTestId("player-night-chip").filter({ hasText: first }),
			).toBeVisible();
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
}

test("Player and Character buttons on the storyteller's night card open their pickers and attach chosen chips", async ({
	browser,
}) => {
	const host = await startHost({ name: "Thornfield", seats: 5 });
	const contexts: BrowserContext[] = [];
	try {
		await seededTable(host, [
			["Ines", 1],
			["Teo", 2],
			["Sora", 3],
		]);
		const st = await joinStorytellerPage(browser, host);
		contexts.push(st.context);
		await st.page.keyboard.press("n");
		await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
			"data-phase",
			"night",
		);
		const menu = await openSeatMenu(st.page, 1);
		await menu.getByTestId("menu-wake").click();
		const card = st.page.getByTestId("night-card");
		await expect(card).toBeVisible();

		await iconButton(card, "player").click();
		const playerPicker = card.getByTestId("night-card-player-picker");
		await expect(playerPicker).toBeVisible();
		await playerPicker
			.getByTestId("night-card-player-option")
			.filter({ hasText: "Sora" })
			.click();
		await expect(playerPicker).toHaveCount(0);
		await expect(card.getByTestId("night-message-chip")).toHaveCount(1);
		await expect(card.getByTestId("night-message-chip")).toHaveAttribute(
			"data-chip-label",
			"Sora",
		);

		await iconButton(card, "character").click();
		const characterPicker = card.getByTestId("night-card-character-picker");
		await expect(characterPicker).toBeVisible();
		await characterPicker.getByTestId("night-card-character-option").first().click();
		await expect(characterPicker).toHaveCount(0);
		await expect(card.getByTestId("night-message-chip")).toHaveCount(2);
		expect(st.capture.errors).toEqual([]);
	} finally {
		for (const context of contexts) await context.close();
		await host.stop();
	}
});


