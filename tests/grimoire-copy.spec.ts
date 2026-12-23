import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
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

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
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
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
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
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({ viewport });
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

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

async function addReminder(
	page: Page,
	seatNumber: number,
	reminderText: string,
): Promise<void> {
	await seatLocator(page, seatNumber).getByTestId("add-reminder").click();
	const picker = page.getByTestId("reminder-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			`[data-testid="reminder-option"][data-reminder-text="${reminderText}"]`,
		)
		.click();
	await expect(page.getByTestId("reminder-picker")).toHaveCount(0);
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

function copySeat(overlay: Locator, seatNumber: number): Locator {
	return overlay.locator(
		`[data-testid="grimoire-copy-seat"][data-seat="${seatNumber}"]`,
	);
}

async function copySeatTokenIds(overlay: Locator): Promise<Array<string | null>> {
	return overlay
		.getByTestId("grimoire-copy-seat")
		.evaluateAll((elements) =>
			elements.map((seat) => {
				const token = seat.querySelector(
					'[data-testid="grimoire-copy-token"]',
				);
				return token?.getAttribute("data-character-id") ?? null;
			}),
		);
}

async function copySeatReminders(seat: Locator): Promise<string[]> {
	return seat.getByTestId("grimoire-copy-reminder").evaluateAll((elements) =>
		elements.map(
			(element) =>
				element.getAttribute("data-reminder-text") ??
				(element.textContent ?? "").trim(),
		),
	);
}

async function copyBluffIds(overlay: Locator): Promise<string[]> {
	return overlay.getByTestId("grimoire-copy-bluff").evaluateAll((elements) =>
		elements.map((element) => element.getAttribute("data-character-id") ?? ""),
	);
}

async function openGrimoireCopy(page: Page, card: Locator): Promise<Locator> {
	const show = card.getByTestId("night-show-grimoire");
	await expect(show).toBeVisible();
	await show.click();
	const overlay = page.getByTestId("grimoire-copy-overlay");
	await expect(overlay).toBeVisible();
	await expect(overlay.getByTestId("grimoire-copy-title")).toHaveText(
		"The Grimoire",
	);
	return overlay;
}

async function editCopyToken(
	overlay: Locator,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	const seat = copySeat(overlay, seatNumber);
	await seat.getByTestId("grimoire-copy-token").click();
	const picker = overlay.getByTestId("grimoire-copy-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			`[data-testid="grimoire-copy-character-option"][data-character-id="${characterId}"]`,
		)
		.click();
	await expect(overlay.getByTestId("grimoire-copy-picker")).toHaveCount(0);
	await expect(seat.getByTestId("grimoire-copy-token")).toHaveAttribute(
		"data-character-id",
		characterId,
	);
}

async function clearCopyToken(
	overlay: Locator,
	seatNumber: number,
): Promise<void> {
	const seat = copySeat(overlay, seatNumber);
	await seat.getByTestId("grimoire-copy-token").click();
	const picker = overlay.getByTestId("grimoire-copy-picker");
	await expect(picker).toBeVisible();
	await picker.getByTestId("grimoire-copy-picker-cancel").click();
	await expect(overlay.getByTestId("grimoire-copy-picker")).toHaveCount(0);
	await expect(seat.getByTestId("grimoire-copy-token")).toHaveCount(0);
}

async function removeCopyReminder(
	overlay: Locator,
	seatNumber: number,
	reminderText: string,
): Promise<void> {
	const seat = copySeat(overlay, seatNumber);
	await seat.getByTestId("grimoire-copy-token").click();
	const picker = overlay.getByTestId("grimoire-copy-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			`[data-testid="grimoire-copy-reminder-remove"][data-reminder-text="${reminderText}"]`,
		)
		.click();
	await expect(overlay.getByTestId("grimoire-copy-picker")).toHaveCount(0);
	expect(await copySeatReminders(seat)).not.toContain(reminderText);
}

async function addCopyReminder(
	overlay: Locator,
	seatNumber: number,
	reminderText: string,
): Promise<void> {
	const seat = copySeat(overlay, seatNumber);
	await seat.getByTestId("grimoire-copy-token").click();
	const picker = overlay.getByTestId("grimoire-copy-picker");
	await expect(picker).toBeVisible();
	await picker
		.locator(
			`[data-testid="grimoire-copy-reminder-option"][data-reminder-text="${reminderText}"]`,
		)
		.click();
	await expect(overlay.getByTestId("grimoire-copy-picker")).toHaveCount(0);
	expect(await copySeatReminders(seat)).toContain(reminderText);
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

type SnapshotSeat = {
	seatNumber: number;
	character: { id: string; name: string; type: string } | null;
	reminders: Array<{ text: string; kind?: string }>;
};

type GrimoireSnapshotPayload = {
	seats: SnapshotSeat[];
	bluffs: Array<{ id: string; name: string; type: string }>;
};

async function setupNightWithSpook(
	page: Page,
	options: { bluffs?: boolean } = {},
): Promise<void> {
	await placeToken(page, 1, "spook");
	await placeToken(page, 2, "devil");
	await placeToken(page, 3, "toxin-mixer");
	await placeToken(page, 4, "clairvoyant");
	if (options.bluffs !== false) {
		await setBluffs(page, ["hero", "bookkeeper", "swordsman"]);
	}
	await addReminder(page, 3, "Poisoned");
	await addReminder(page, 2, "Dead");
	await page.keyboard.press("n");
	await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
		"data-phase",
		"night",
	);
	await wakeSeat(page, 1);
}

test.describe("M1c.4 grimoire copy", () => {
	test("a grimoire-flag character adds <Character>: Show Grimoire beside Player/Character/Custom and opens The Grimoire in seat order without player names plus bluffs", async ({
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
			await setupNightWithSpook(page);
			const card = await openNightCard(page, 1);

			await expect(iconButton(card, "player")).toBeVisible();
			await expect(iconButton(card, "character")).toBeVisible();
			await expect(iconButton(card, "custom")).toBeVisible();
			const show = card.getByTestId("night-show-grimoire");
			await expect(show).toBeVisible();
			await expect(show).toHaveText("Spook: Show Grimoire");

			const overlay = await openGrimoireCopy(page, card);
			await expect(overlay).toHaveAttribute("role", "dialog");
			await expect(overlay.getByTestId("grimoire-copy-save")).toHaveText(
				"Save",
			);
			await expect(overlay.getByTestId("grimoire-copy-cancel")).toHaveText(
				"Cancel",
			);
			await expect(overlay.getByTestId("grimoire-copy-seat")).toHaveCount(5);
			const seatNumbers = await overlay
				.getByTestId("grimoire-copy-seat")
				.evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-seat")),
				);
			expect(seatNumbers).toEqual(["1", "2", "3", "4", "5"]);
			expect(await copySeatTokenIds(overlay)).toEqual([
				"spook",
				"devil",
				"toxin-mixer",
				"clairvoyant",
				null,
			]);
			expect(await copySeatReminders(copySeat(overlay, 3))).toEqual([
				"Poisoned",
			]);
			expect(await copySeatReminders(copySeat(overlay, 2))).toEqual(["Dead"]);
			expect(await copyBluffIds(overlay)).toEqual([
				"hero",
				"bookkeeper",
				"swordsman",
			]);
			const boardText = await overlay
				.getByTestId("grimoire-copy-board")
				.innerText();
			for (const name of ["Ines", "Juno", "Teo", "Bram"]) {
				expect(boardText).not.toContain(name);
			}

			await overlay.getByTestId("grimoire-copy-cancel").click();
			await expect(page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			expect(await card.getByTestId("night-message-chip").count()).toBe(0);

			// A night card for a character without the grimoire signal has no button.
			await closeNightCardIfOpen(page);
			await wakeSeat(page, 2);
			const nonGrimoireCard = await openNightCard(page, 2);
			await expect(
				nonGrimoireCard.getByTestId("night-show-grimoire"),
			).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

test("the grimoire copy editor moves by its title, leaves the board usable, keeps its place when closed and reopened, stays on screen and resets on a double-click", async ({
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
			await setupNightWithSpook(page);
			const card = await openNightCard(page, 1);
			const overlay = await openGrimoireCopy(page, card);
			const panel = overlay.locator("#grimoire-copy");
			await expect(panel).toHaveAttribute("data-movable", "grimoire-copy");
			const defaultBox = await panel.boundingBox();
			expect(defaultBox).not.toBeNull();

			const drag = await dragPanel(page, panel, "grimoire-copy", -350, -120);
			expectPanelMoved(drag, -350, -120);
			expect(
				await storedPanelPosition(page, host.tableId, "grimoire-copy"),
			).not.toBeNull();

			// The board under it stays usable.
			await clickSeatTile(page, 2);
			await expect(page.getByTestId("seat-menu")).toHaveAttribute(
				"data-seat",
				"2",
			);
			// Escape still closes every popup, the card and the editor included.
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			await openNightCard(page, 1);
			await openGrimoireCopy(page, card);

			// Cancel and open the editor again: the place is kept.
			await overlay.getByTestId("grimoire-copy-cancel").click();
			await expect(overlay).toHaveCount(0);
			await openGrimoireCopy(page, card);
			await expect(panel).toBeVisible();
			expectSamePlace(drag.after, await panel.boundingBox());

			await dragPanel(page, panel, "grimoire-copy", 5000, 5000);
			await expectPanelOnScreen(page, panel);
			await panelHandle(page, "grimoire-copy").dblclick();
			expectSamePlace(defaultBox, await panel.boundingBox());
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("editing the copy never changes the real board, Save fixes the snapshot, later grimoire changes do not update it, and Send delivers the saved snapshot with no player names", async ({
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
				["Bram", 4],
			]);
			const rae = await joinStorytellerPage(browser, host);
			raeContext = rae.context;
			const quinn = await joinStorytellerPage(browser, host, {
				name: "Quinn",
			});
			quinnContext = quinn.context;
			const page = rae.page;
			await setupNightWithSpook(page);
			const card = await openNightCard(page, 1);
			const overlay = await openGrimoireCopy(page, card);

			await removeCopyReminder(overlay, 3, "Poisoned");
			await addCopyReminder(overlay, 3, "Red Herring");
			await editCopyToken(overlay, 2, "bandit");
			await clearCopyToken(overlay, 4);
			const heroBluff = overlay.locator(
				'[data-testid="grimoire-copy-bluff"][data-character-id="hero"]',
			);
			await heroBluff.click();
			const picker = overlay.getByTestId("grimoire-copy-picker");
			await expect(picker).toBeVisible();
			await picker
				.locator(
					'[data-testid="grimoire-copy-character-option"][data-character-id="poboy"]',
				)
				.click();
			await expect(overlay.getByTestId("grimoire-copy-picker")).toHaveCount(0);
			expect(await copySeatTokenIds(overlay)).toEqual([
				"spook",
				"bandit",
				"toxin-mixer",
				null,
				null,
			]);
			expect(await copySeatReminders(copySeat(overlay, 3))).toEqual([
				"Red Herring",
			]);
			expect(await copyBluffIds(overlay)).toEqual([
				"poboy",
				"bookkeeper",
				"swordsman",
			]);

			// The real board is untouched by copy edits.
			await expect(
				seatLocator(quinn.page, 2).getByTestId("token-official"),
			).toHaveAttribute("data-character-id", "devil");
			await expect(
				seatLocator(quinn.page, 4).getByTestId("token-official"),
			).toHaveAttribute("data-character-id", "clairvoyant");
			await expect(
				seatLocator(quinn.page, 3).locator(
					'[data-testid="reminder-chip"][data-reminder-text="Poisoned"]',
				),
			).toHaveCount(1);

			await overlay.getByTestId("grimoire-copy-save").click();
			await expect(page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			const chip = card.locator(
				'[data-testid="night-message-chip"][data-chip-label="The Grimoire"]',
			);
			await expect(chip).toBeVisible();
			await expect.poll(() => colorsOf(chip)).toContain("180, 140, 255");

			// Later real-board changes do not update the saved snapshot.
			await placeToken(quinn.page, 2, "peeping-tom");
			await expect(
				seatLocator(quinn.page, 2).getByTestId("token-official"),
			).toHaveAttribute("data-character-id", "peeping-tom");
			await iconButton(card, "got-it").click();
			await expect(chip).toBeVisible();
			await card.getByTestId("night-card-send").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "night-card.send").length)
				.toBe(1);
			const sends = ackedCommands(rae.capture, "night-card.send");
			const payload = sends[0]?.payload as {
				recipientNames?: unknown;
				message?: unknown;
			};
			expect(payload.recipientNames).toEqual(["Ines"]);
			const message = payload.message as Array<Record<string, unknown>>;
			expect(message).toContainEqual({ kind: "icon", icon: "got-it" });
			const grimoireChip = message.find(
				(entry) => entry.kind === "grimoire",
			);
			expect(grimoireChip).toBeDefined();
			const snapshot = grimoireChip?.snapshot as GrimoireSnapshotPayload;
			expect(snapshot.seats.map((seat) => seat.seatNumber)).toEqual([
				1, 2, 3, 4, 5,
			]);
			expect(
				snapshot.seats.map((seat) => seat.character?.id ?? null),
			).toEqual(["spook", "bandit", "toxin-mixer", null, null]);
			expect(snapshot.seats.map((seat) => seat.reminders.map((r) => r.text)))
				.toEqual([[], [], ["Red Herring"], [], []]);
			expect(snapshot.bluffs.map((token) => token.id)).toEqual([
				"poboy",
				"bookkeeper",
				"swordsman",
			]);
			const snapshotText = JSON.stringify(snapshot);
			for (const name of ["Ines", "Juno", "Teo", "Bram", "Rae", "Quinn"]) {
				expect(snapshotText).not.toContain(name);
			}
			expect(snapshotText).not.toContain("peeping-tom");
			expect(snapshotText).not.toContain("devil");
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
		} finally {
			await raeContext?.close();
			await quinnContext?.close();
			await host.stop();
		}
	});

	test("Save adds a purple The Grimoire chip to the message row and the trash button removes it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [["Ines", 1]]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			await placeToken(page, 1, "spook");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(page, 1);
			const card = await openNightCard(page, 1);
			let overlay = await openGrimoireCopy(page, card);
			await overlay.getByTestId("grimoire-copy-save").click();
			await expect(page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			const chip = card.locator(
				'[data-testid="night-message-chip"][data-chip-label="The Grimoire"]',
			);
			await expect(chip).toBeVisible();
			await expect.poll(() => colorsOf(chip)).toContain("180, 140, 255");
			await expect(card.getByTestId("night-card-send")).toBeEnabled();

			await card.getByTestId("night-message-clear").click();
			await expect(card.getByTestId("night-message-chip")).toHaveCount(0);
			await expect(card.getByTestId("night-card-send")).toBeDisabled();

			// Reopen from the card and Cancel without saving.
			overlay = await openGrimoireCopy(page, card);
			await overlay.getByTestId("grimoire-copy-cancel").click();
			await expect(page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			await expect(card.getByTestId("night-message-chip")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("the player's Received row shows the chip, opens the snapshot read-only while hiding the personal board, can be reopened, and only the recipient, co-storytellers and grimoire-access spectators receive it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let raeContext: BrowserContext | null = null;
		let quinnContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let junoContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let bramContext: BrowserContext | null = null;
		let soraContext: BrowserContext | null = null;
		try {
			const rae = await joinStorytellerPage(browser, host);
			raeContext = rae.context;
			const quinn = await joinStorytellerPage(browser, host, {
				name: "Quinn",
			});
			quinnContext = quinn.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const juno = await joinPlayerPage(browser, host, "Juno", 2);
			junoContext = juno.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			teoContext = teo.context;
			const bram = await joinPlayerPage(browser, host, "Bram", 4);
			bramContext = bram.context;
			const sora = await joinSpectatorPage(browser, host);
			soraContext = sora.context;

			await setupNightWithSpook(rae.page);
			const card = await openNightCard(rae.page, 1);
			const overlay = await openGrimoireCopy(rae.page, card);
			await removeCopyReminder(overlay, 3, "Poisoned");
			await addCopyReminder(overlay, 3, "Red Herring");
			await editCopyToken(overlay, 2, "bandit");
			await overlay.getByTestId("grimoire-copy-save").click();
			await expect(rae.page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			await rae.page.waitForTimeout(100);

			const marks = {
				rae: rae.capture.wsFrames.length,
				quinn: quinn.capture.wsFrames.length,
				ines: ines.capture.wsFrames.length,
				juno: juno.capture.wsFrames.length,
				teo: teo.capture.wsFrames.length,
				bram: bram.capture.wsFrames.length,
				sora: sora.capture.wsFrames.length,
			};
			await card.getByTestId("night-card-send").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "night-card.send").length)
				.toBe(1);
			for (const [viewer, mark] of [
				[rae, marks.rae],
				[quinn, marks.quinn],
				[ines, marks.ines],
				[juno, marks.juno],
				[teo, marks.teo],
				[bram, marks.bram],
				[sora, marks.sora],
			] as const) {
				await expect
					.poll(() => viewer.capture.wsFrames.length)
					.toBeGreaterThan(mark);
			}

			// Recipient and co-storyteller receive the snapshot.
			for (const viewer of [
				{ capture: rae.capture, mark: marks.rae, label: "rae" },
				{ capture: quinn.capture, mark: marks.quinn, label: "quinn" },
				{ capture: ines.capture, mark: marks.ines, label: "ines" },
			]) {
				const frames = viewer.capture.wsFrames.slice(viewer.mark).join("\n");
				expect(frames, viewer.label).toContain('"kind":"grimoire"');
				expect(frames, viewer.label).toContain('"id":"bandit"');
				expect(frames, viewer.label).toContain("Red Herring");
			}
			for (const outsider of [
				{ page: juno.page, capture: juno.capture, mark: marks.juno, label: "juno" },
				{ page: teo.page, capture: teo.capture, mark: marks.teo, label: "teo" },
				{ page: bram.page, capture: bram.capture, mark: marks.bram, label: "bram" },
				{ page: sora.page, capture: sora.capture, mark: marks.sora, label: "sora" },
			]) {
				const frames = outsider.capture.wsFrames
					.slice(outsider.mark)
					.join("\n");
				expect(frames, outsider.label).not.toMatch(
					/grimoire|snapshot|bandit|Red Herring|nightCards/i,
				);
				await expect(
					outsider.page.getByTestId("player-night-card"),
				).toHaveCount(0);
			}

			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const body = await (await fetch(endpoint)).text();
				expect(body).not.toMatch(/grimoire|snapshot|bandit|Red Herring/i);
			}
			for (const page of [juno.page, teo.page, bram.page, sora.page]) {
				const token = await readStoredToken(page);
				const session = await (
					await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
						headers: { Authorization: `Bearer ${token}` },
					})
				).text();
				expect(session).not.toMatch(
					/grimoire|snapshot|bandit|Red Herring|nightCards/i,
				);
			}
			const inesToken = await readStoredToken(ines.page);
			const inesSession = (await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${inesToken}` },
				})
			).json()) as {
				table?: { nightCards?: unknown[] };
			};
			expect(inesSession.table?.nightCards).toHaveLength(1);
			expect(JSON.stringify(inesSession)).toContain('"kind":"grimoire"');
			expect(JSON.stringify(inesSession)).not.toMatch(
				/recipients|recipientPlayerIds/,
			);

			// Player view: Received row chip, read-only snapshot, personal board hidden, reopenable.
			const received = ines.page.getByTestId("player-night-received");
			await expect(received).toBeVisible();
			const chip = received
				.getByTestId("player-night-chip")
				.filter({ hasText: "The Grimoire" });
			await expect(chip).toBeVisible();
			await chip.click();
			let playerOverlay = ines.page.getByTestId("grimoire-copy-overlay");
			await expect(playerOverlay).toBeVisible();
			await expect(
				playerOverlay.getByTestId("grimoire-copy-title"),
			).toHaveText("The Grimoire");
			await expect(ines.page.getByTestId("board")).toBeHidden();
			await expect(
				playerOverlay.getByTestId("grimoire-copy-save"),
			).toHaveCount(0);
			await expect(
				playerOverlay.getByTestId("grimoire-copy-cancel"),
			).toHaveCount(0);
			await expect(playerOverlay.getByTestId("grimoire-copy-close")).toBeVisible();
			expect(await copySeatTokenIds(playerOverlay)).toEqual([
				"spook",
				"bandit",
				"toxin-mixer",
				"clairvoyant",
				null,
			]);
			expect(await copySeatReminders(copySeat(playerOverlay, 3))).toEqual([
				"Red Herring",
			]);
			expect(await copyBluffIds(playerOverlay)).toEqual([
				"hero",
				"bookkeeper",
				"swordsman",
			]);
			const playerBoardText = await playerOverlay
				.getByTestId("grimoire-copy-board")
				.innerText();
			for (const name of ["Ines", "Juno", "Teo", "Bram"]) {
				expect(playerBoardText).not.toContain(name);
			}
			// Read-only: clicking a token does not open the picker.
			await copySeat(playerOverlay, 2)
				.getByTestId("grimoire-copy-token")
				.click();
			await expect(
				playerOverlay.getByTestId("grimoire-copy-picker"),
			).toHaveCount(0);
			await playerOverlay.getByTestId("grimoire-copy-close").click();
			await expect(playerOverlay).toHaveCount(0);
			await expect(ines.page.getByTestId("board")).toBeVisible();

			// Reopen as often as the player likes.
			await chip.click();
			playerOverlay = ines.page.getByTestId("grimoire-copy-overlay");
			await expect(playerOverlay).toBeVisible();
			await expect(ines.page.getByTestId("board")).toBeHidden();
			await playerOverlay.getByTestId("grimoire-copy-close").click();
			await expect(playerOverlay).toHaveCount(0);
			await expect(ines.page.getByTestId("board")).toBeVisible();

			for (const viewer of [rae, quinn, ines, juno, teo, bram, sora]) {
				expect(viewer.capture.errors).toEqual([]);
			}
		} finally {
			await raeContext?.close();
			await quinnContext?.close();
			await inesContext?.close();
			await junoContext?.close();
			await teoContext?.close();
			await bramContext?.close();
			await soraContext?.close();
			await host.stop();
		}
	});

	test("small games with no bluffs omit the Bluffs section for storyteller and player", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			await placeToken(st.page, 1, "spook");
			await placeToken(st.page, 2, "devil");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await wakeSeat(st.page, 1);
			const card = await openNightCard(st.page, 1);
			let overlay = await openGrimoireCopy(st.page, card);
			await expect(overlay.getByTestId("grimoire-bluffs")).toHaveCount(0);
			expect(
				await overlay.getByTestId("grimoire-copy-board").innerText(),
			).not.toContain("Bluffs");
			expect(await copySeatTokenIds(overlay)).toEqual([
				"spook",
				"devil",
				null,
				null,
				null,
			]);
			await overlay.getByTestId("grimoire-copy-save").click();
			await expect(st.page.getByTestId("grimoire-copy-overlay")).toHaveCount(0);
			await card.getByTestId("night-card-send").click();
			await expect
				.poll(() => ackedCommands(st.capture, "night-card.send").length)
				.toBe(1);
			const sends = ackedCommands(st.capture, "night-card.send");
			const payload = sends[0]?.payload as { message?: unknown };
			const message = payload.message as Array<Record<string, unknown>>;
			const snapshot = message.find((entry) => entry.kind === "grimoire")
				?.snapshot as GrimoireSnapshotPayload;
			expect(snapshot.bluffs).toEqual([]);

			const received = ines.page.getByTestId("player-night-received");
			await expect(received).toBeVisible();
			await received
				.getByTestId("player-night-chip")
				.filter({ hasText: "The Grimoire" })
				.click();
			overlay = ines.page.getByTestId("grimoire-copy-overlay");
			await expect(overlay).toBeVisible();
			await expect(overlay.getByTestId("grimoire-bluffs")).toHaveCount(0);
			expect(
				await overlay.getByTestId("grimoire-copy-board").innerText(),
			).not.toContain("Bluffs");
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`storyteller grimoire copy at ${viewport.name} width has a visual baseline`, async ({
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
				await placeToken(page, 1, "spook");
				await placeToken(page, 2, "toxin-mixer");
				await placeToken(page, 3, "devil");
				await placeToken(page, 4, "clairvoyant");
				await placeToken(page, 5, "peeping-tom");
				await addReminder(page, 2, "Poisoned");
				await addReminder(page, 3, "Dead");
				await setBluffs(page, ["hero", "bookkeeper", "swordsman"]);
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wakeSeat(page, 1);
				const card = await openNightCard(page, 1);
				await openGrimoireCopy(page, card);
				if (viewport.name === "phone") {
					for (const target of [
						page.getByTestId("grimoire-copy-save"),
						page.getByTestId("grimoire-copy-cancel"),
					]) {
						const box = await target.boundingBox();
						expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
						expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
					}
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`grimoire-copy-st-${viewport.name}.png`,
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

		test(`player grimoire copy at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let stContext: BrowserContext | null = null;
			let inesContext: BrowserContext | null = null;
			try {
				for (const [name, seat] of [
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
				stContext = st.context;
				const ines = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					{ width: viewport.width, height: viewport.height },
				);
				inesContext = ines.context;
				await expect(st.page.getByTestId("seat")).toHaveCount(5);
				await placeToken(st.page, 1, "spook");
				await placeToken(st.page, 2, "toxin-mixer");
				await placeToken(st.page, 3, "devil");
				await placeToken(st.page, 4, "clairvoyant");
				await placeToken(st.page, 5, "peeping-tom");
				await addReminder(st.page, 2, "Poisoned");
				await addReminder(st.page, 3, "Dead");
				await setBluffs(st.page, ["hero", "bookkeeper", "swordsman"]);
				await st.page.keyboard.press("n");
				await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wakeSeat(st.page, 1);
				const card = await openNightCard(st.page, 1);
				const overlay = await openGrimoireCopy(st.page, card);
				await overlay.getByTestId("grimoire-copy-save").click();
				await expect(
					st.page.getByTestId("grimoire-copy-overlay"),
				).toHaveCount(0);
				await card.getByTestId("night-card-send").click();
				await expect
					.poll(() => ackedCommands(st.capture, "night-card.send").length)
					.toBe(1);
				const received = ines.page.getByTestId("player-night-received");
				await expect(received).toBeVisible();
				await received
					.getByTestId("player-night-chip")
					.filter({ hasText: "The Grimoire" })
					.click();
				await expect(ines.page.getByTestId("grimoire-copy-overlay")).toBeVisible();
				if (viewport.name === "phone") {
					const close = ines.page.getByTestId("grimoire-copy-close");
					const box = await close.boundingBox();
					expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
					expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
				}
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await expect(ines.page).toHaveScreenshot(
					`grimoire-copy-player-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(st.capture.errors).toEqual([]);
				expect(ines.capture.errors).toEqual([]);
			} finally {
				await stContext?.close();
				await inesContext?.close();
				await host.stop();
			}
		});
	}
});
