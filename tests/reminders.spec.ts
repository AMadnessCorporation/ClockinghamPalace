import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { clickSeatTile } from "./helpers/ui.js";

type CharacterToken = {
	id: string;
	name: string;
	type: string;
};

type Reminder = {
	id: string;
	kind: string;
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

const PLAYERS = [
	{ name: "Ines", pronouns: "she/her" },
	{ name: "Teo", pronouns: "he/him" },
	{ name: "Juno", pronouns: "they/them" },
	{ name: "Bram", pronouns: "he/him" },
	{ name: "Odile", pronouns: "she/her" },
	{ name: "Ash", pronouns: "he/him" },
	{ name: "Kit", pronouns: "he/him" },
	{ name: "Priya", pronouns: "she/her" },
	{ name: "Lena", pronouns: "she/her" },
	{ name: "Nora", pronouns: "she/her" },
	{ name: "Omar", pronouns: "he/him" },
	{ name: "Sora", pronouns: "they/them" },
	{ name: "Tessa", pronouns: "she/her" },
	{ name: "Umar", pronouns: "he/him" },
	{ name: "Vera", pronouns: "she/her" },
	{ name: "Wes", pronouns: "he/him" },
	{ name: "Yara", pronouns: "she/her" },
	{ name: "Zane", pronouns: "he/him" },
] as const;

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	apiBodies: string[];
	errors: string[];
};

// The script reference is public to every role (Characters and Night order tabs).
function withoutScriptReference(bodies: string[]): string {
	return bodies
		.filter((body) => {
			try {
				const parsed = JSON.parse(body) as {
					characters?: Array<{ ability?: unknown }>;
				};
				return !(
					Array.isArray(parsed.characters) &&
					parsed.characters.some(
						(character) => typeof character.ability === "string",
					)
				);
			} catch {
				return true;
			}
		})
		.join("\n");
}

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = {
		wsFrames: [],
		wsSent: [],
		apiBodies: [],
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
	page.on("response", (response) => {
		if (!response.url().includes("/api/")) return;
		void response
			.text()
			.then((body) => {
				capture.apiBodies.push(body);
			})
			.catch(() => {
				// Responses without a body are not part of the table traffic.
			});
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

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		pronouns?: string;
		role: "storyteller" | "player" | "spectator";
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

async function seedPlayers(host: RunningHost, seatCount: number) {
	const openSeats = new Set([Math.ceil(seatCount / 3), seatCount]);
	let playerIndex = 0;
	for (let seat = 1; seat <= seatCount; seat += 1) {
		if (openSeats.has(seat)) continue;
		const person = PLAYERS[playerIndex % PLAYERS.length];
		playerIndex += 1;
		const token = await apiJoin(host, {
			name: person.name,
			pronouns: person.pronouns,
			role: "player",
		});
		await apiClaim(host, token, seat);
	}
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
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
		.getByRole("button", { name: /watch as spectator/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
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

type SessionTable = {
	seatCount: number;
	seats: Array<{
		seatNumber: number;
		character?: CharacterToken;
		shownCharacter?: CharacterToken;
		reminders?: Reminder[];
	}>;
};

async function fetchSessionTable(
	host: RunningHost,
	token: string,
): Promise<SessionTable> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/session`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	expect(res.status).toBe(200);
	const body = (await res.json()) as { table: SessionTable };
	return body.table;
}

function seatLocator(page: Page, seatNumber: number): Locator {
	return page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
}

function officialToken(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("token-official");
}

function countBadge(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("reminder-count-badge");
}

function addReminderButton(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("add-reminder");
}

async function openEditor(page: Page, seatNumber: number): Promise<Locator> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-change-character").click();
	const editor = page.getByTestId("token-editor");
	await expect(editor).toBeVisible();
	await expect(editor).toHaveAttribute("data-seat", String(seatNumber));
	return editor;
}

async function pickCharacter(editor: Locator, id: string): Promise<void> {
	await editor
		.locator(
			`[data-testid="character-option"][data-character-id="${id}"]`,
		)
		.click();
}

async function closeEditor(page: Page): Promise<void> {
	await page.getByTestId("close-token-editor").click();
	await expect(page.getByTestId("token-editor")).toBeHidden();
}

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	const editor = await openEditor(page, seatNumber);
	await editor.getByTestId("slot-official").click();
	await pickCharacter(editor, characterId);
	await closeEditor(page);
}

async function openReminderPicker(
	page: Page,
	seatNumber: number,
): Promise<Locator> {
	await addReminderButton(page, seatNumber).click();
	const picker = page.getByTestId("reminder-picker");
	await expect(picker).toBeVisible();
	await expect(picker).toHaveAttribute("data-seat", String(seatNumber));
	return picker;
}

async function addReminderOption(
	page: Page,
	seatNumber: number,
	text: string,
): Promise<void> {
	const picker = await openReminderPicker(page, seatNumber);
	await picker
		.locator(
			`[data-testid="reminder-option"][data-reminder-text="${text}"]`,
		)
		.click();
	await expect(page.getByTestId("reminder-picker")).toBeHidden();
}

async function addCustomReminder(
	page: Page,
	seatNumber: number,
	text: string,
): Promise<void> {
	const picker = await openReminderPicker(page, seatNumber);
	await picker.getByTestId("custom-reminder-input").fill(text);
	await picker.getByTestId("add-custom-reminder").click();
	await expect(page.getByTestId("reminder-picker")).toBeHidden();
}

function ackedCommands(
	capture: CapturedTraffic,
	commandName: string,
): Record<string, unknown>[] {
	const sent = capture.wsSent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message !== null &&
				message.type === "command" &&
				message.command === commandName,
		);
	for (const command of sent) {
		expect(typeof command.clientMessageId).toBe("string");
		expect(String(command.clientMessageId).length).toBeGreaterThan(0);
		const acked = capture.wsFrames
			.map(parseMessage)
			.some(
				(message) =>
					message?.type === "ack" &&
					message.clientMessageId === command.clientMessageId,
			);
		expect(
			acked,
			`command ${commandName} ${String(command.clientMessageId)} was acknowledged`,
		).toBe(true);
	}
	return sent;
}

test.describe("M1a.4 reminders", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	const variants = [
		{ name: "desktop", width: 1440, height: 900, phone: false },
		{ name: "phone", width: 390, height: 844, phone: true },
	] as const;

	for (const viewport of variants) {
		test(`shows a 3-reminder stack at ${viewport.name} width with baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				await seedPlayers(host, 5);
				const st = await joinStorytellerPage(browser, host, {
					width: viewport.width,
					height: viewport.height,
				});
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(5);

				await placeToken(page, 1, "clairvoyant");
				await placeToken(page, 2, "toxin-mixer");
				await placeToken(page, 3, "cook");

				// In-play character reminders and on-pack global reminders are offered;
				// off-board character reminders are not.
				const picker = await openReminderPicker(page, 1);
				await expect(
					picker.locator(
						'[data-testid="reminder-option"][data-reminder-kind="character"][data-reminder-text="Red Herring"]',
					),
				).toBeVisible();
				await expect(
					picker.locator(
						'[data-testid="reminder-option"][data-reminder-kind="character"][data-reminder-text="Poisoned"]',
					),
				).toBeVisible();
				await expect(
					picker.locator(
						'[data-testid="reminder-option"][data-reminder-kind="global"][data-reminder-text="Is The Alcoholic"]',
					),
				).toBeVisible();
				for (const hidden of ["Master", "Dead", "3 Votes"]) {
					await expect(
						picker.locator(
							`[data-testid="reminder-option"][data-reminder-text="${hidden}"]`,
						),
					).toHaveCount(0);
				}
				await picker.getByTestId("close-reminder-picker").click();
				await expect(page.getByTestId("reminder-picker")).toBeHidden();

				await addReminderOption(page, 1, "Red Herring");
				await addReminderOption(page, 1, "Is The Alcoholic");
				await addCustomReminder(page, 1, "Checked 2");

				const seat1 = seatLocator(page, 1);
				await expect(countBadge(page, 1)).toBeVisible();
				await expect(countBadge(page, 1)).toHaveText("3");

				// Reminders stack inward from the token, toward the board centre.
				const geometry = await page.evaluate(() => {
					const board = document.querySelector('[data-testid="board"]');
					const token = document.querySelector(
						'[data-testid="seat"][data-seat="1"] [data-testid="token-official"]',
					);
					const stack = document.querySelector(
						'[data-testid="seat"][data-seat="1"] [data-testid="seat-reminders"]',
					);
					if (!board || !token || !stack) return null;
					const tokenBox = token.getBoundingClientRect();
					const stackBox = stack.getBoundingClientRect();
					const boardBox = board.getBoundingClientRect();
					const tokenCenter = {
						x: tokenBox.x + tokenBox.width / 2,
						y: tokenBox.y + tokenBox.height / 2,
					};
					const stackCenter = {
						x: stackBox.x + stackBox.width / 2,
						y: stackBox.y + stackBox.height / 2,
					};
					const boardCenter = {
						x: boardBox.x + boardBox.width / 2,
						y: boardBox.y + boardBox.height / 2,
					};
					return {
						distanceToken: Math.hypot(
							boardCenter.x - tokenCenter.x,
							boardCenter.y - tokenCenter.y,
						),
						distanceStack: Math.hypot(
							boardCenter.x - stackCenter.x,
							boardCenter.y - stackCenter.y,
						),
						inwardDot:
							(stackCenter.x - tokenCenter.x) *
								(boardCenter.x - tokenCenter.x) +
							(stackCenter.y - tokenCenter.y) *
								(boardCenter.y - tokenCenter.y),
					};
				});
				expect(geometry).not.toBeNull();
				if (!geometry) return;
				expect(geometry.distanceStack).toBeLessThan(
					geometry.distanceToken,
				);
				expect(geometry.inwardDot).toBeGreaterThan(0);

				if (viewport.phone) {
					await expect(
						seat1.locator('[data-testid="reminder-chip"]:visible'),
					).toHaveCount(0);
					await countBadge(page, 1).click();
					const popup = page.getByTestId("reminder-popup");
					await expect(popup).toBeVisible();
					await expect(popup).toContainText(/3 reminders/i);
					await expect(popup.getByTestId("reminder-chip")).toHaveCount(3);
					for (const text of [
						"Red Herring",
						"Is The Alcoholic",
						"Checked 2",
					]) {
						await expect(
							popup
								.getByTestId("reminder-chip")
								.filter({ hasText: text }),
						).toBeVisible();
					}
					// Tap again to close, then open for the baseline.
					await countBadge(page, 1).click();
					await expect(popup).toBeHidden();
					await countBadge(page, 1).click();
					await expect(popup).toBeVisible();
				} else {
					await expect(
						seat1.locator('[data-testid="reminder-chip"]:visible'),
					).toHaveCount(0);
					await seat1.hover();
					const chips = seat1.getByTestId("reminder-chip");
					await expect(chips).toHaveCount(3);
					for (const text of [
						"Red Herring",
						"Is The Alcoholic",
						"Checked 2",
					]) {
						await expect(
							seat1
								.getByTestId("reminder-chip")
								.filter({ hasText: text }),
						).toBeVisible();
					}
					const boxes = await chips.evaluateAll((elements) =>
						elements.map((element) => {
							const rect = element.getBoundingClientRect();
							return {
								x: rect.x,
								y: rect.y,
								width: rect.width,
								height: rect.height,
							};
						}),
					);
					for (let i = 0; i < boxes.length; i += 1) {
						for (let j = i + 1; j < boxes.length; j += 1) {
							const a = boxes[i];
							const b = boxes[j];
							const sameCenter =
								Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) <
									6 &&
								Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <
									6;
							expect(sameCenter, "reminder chips fan out").toBe(false);
						}
					}
					const tokenBox = await officialToken(page, 1).boundingBox();
					expect(tokenBox).not.toBeNull();
					if (tokenBox) {
						for (const box of boxes) {
							const overlaps =
								box.x < tokenBox.x + tokenBox.width &&
								box.x + box.width > tokenBox.x &&
								box.y < tokenBox.y + tokenBox.height &&
								box.y + box.height > tokenBox.y;
							expect(overlaps, "reminder chip covers the token").toBe(
								false,
							);
						}
					}
				}

				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(`stack-${viewport.name}.png`, {
					animations: "disabled",
					maxDiffPixelRatio: 0.01,
				});

				const addCommands = ackedCommands(st.capture, "reminder.add");
				expect(addCommands).toHaveLength(3);
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}

	test("moves and removes a reminder through the stack", async ({
		browser,
	}) => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-reminder-ui-"));
		const host = await startHost({
			name: "Thornfield",
			seats: 5,
			extraArgs: ["--data-dir", dataDir],
		});
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, 5);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;

			await placeToken(page, 1, "clairvoyant");
			await addReminderOption(page, 1, "Red Herring");
			await addCustomReminder(page, 1, "Move me");

			const seat1 = seatLocator(page, 1);
			await expect(countBadge(page, 1)).toHaveText("2");
			await countBadge(page, 1).click();
			const moveChip = seat1.locator(
				'[data-testid="reminder-chip"][data-reminder-text="Move me"]',
			);
			await expect(moveChip).toBeVisible();
			const reminderId = await moveChip.getAttribute("data-reminder-id");
			expect(reminderId).toBeTruthy();
			await moveChip.click();
			const actions = page.getByTestId("reminder-actions");
			await expect(actions).toBeVisible();
			await expect(actions).toHaveAttribute(
				"data-reminder-id",
				reminderId ?? "",
			);
			await actions.getByTestId("reminder-move-seat").selectOption("2");
			await actions.getByTestId("reminder-move").click();
			await expect(page.getByTestId("reminder-actions")).toBeHidden();
			await expect(countBadge(page, 1)).toHaveText("1");
			await expect(countBadge(page, 2)).toHaveText("1");

			const movedChip = seatLocator(page, 2).locator(
				'[data-testid="reminder-chip"][data-reminder-text="Move me"]',
			);
			if (!(await movedChip.isVisible())) {
				await countBadge(page, 2).click();
			}
			await expect(movedChip).toBeVisible();
			await expect(movedChip).toHaveAttribute(
				"data-reminder-id",
				reminderId ?? "",
			);

			let table = await fetchSessionTable(
				host,
				await readStoredToken(page),
			);
			expect(
				table.seats
					.find((seat) => seat.seatNumber === 1)
					?.reminders?.map((reminder) => reminder.text),
			).toEqual(["Red Herring"]);
			const seat2Reminders =
				table.seats.find((seat) => seat.seatNumber === 2)?.reminders ??
				[];
			expect(seat2Reminders).toMatchObject([
				{ id: reminderId, kind: "custom", text: "Move me" },
			]);

			// Remove the moved reminder.
			await movedChip.click();
			await expect(actions).toBeVisible();
			await actions.getByTestId("reminder-remove").click();
			await expect(page.getByTestId("reminder-actions")).toBeHidden();
			await expect(countBadge(page, 2)).toBeHidden();
			await expect(
				seatLocator(page, 2).locator('[data-testid="reminder-chip"]:visible'),
			).toHaveCount(0);
			table = await fetchSessionTable(host, await readStoredToken(page));
			expect(
				table.seats.find((seat) => seat.seatNumber === 2)?.reminders ??
					[],
			).toEqual([]);
			expect(
				table.seats
					.find((seat) => seat.seatNumber === 1)
					?.reminders?.map((reminder) => reminder.text),
			).toEqual(["Red Herring"]);

			const moves = ackedCommands(st.capture, "reminder.move");
			expect(moves).toHaveLength(1);
			expect(moves[0].payload).toMatchObject({
				reminderId,
				seatNumber: 2,
			});
			const removes = ackedCommands(st.capture, "reminder.remove");
			expect(removes).toHaveLength(1);
			expect(removes[0].payload).toMatchObject({ reminderId });
			expect(ackedCommands(st.capture, "reminder.add")).toHaveLength(2);

			const files = readdirSync(dataDir).filter((name) =>
				/\.(sqlite|db)$/i.test(name),
			);
			expect(files).toHaveLength(1);
			const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
			try {
				const rows = db
					.prepare(
						"SELECT type, payload_json, audience_json FROM events ORDER BY seq",
					)
					.all() as unknown as Array<Record<string, unknown>>;
				const events = rows
					.map((row) => ({
						type: String(row.type),
						payload: JSON.parse(String(row.payload_json)) as Record<
							string,
							unknown
						>,
						audience: JSON.parse(String(row.audience_json)) as unknown,
					}))
					.filter((event) => event.type.startsWith("reminder."));
				expect(events.map((event) => event.type)).toEqual([
					"reminder.add",
					"reminder.add",
					"reminder.move",
					"reminder.remove",
				]);
				for (const event of events) {
					expect(event.payload).toMatchObject({
						actorName: "Rae",
					});
					expect(JSON.stringify(event.audience)).toContain(
						"storyteller",
					);
				}
				expect(events[2].payload).toMatchObject({
					reminderId,
					seatNumber: 2,
				});
				expect(events[3].payload).toMatchObject({ reminderId });
			} finally {
				db.close();
			}
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	test("enforces custom note limits and styles custom notes", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;

			// Custom notes can go on any seat, including an empty one.
			const picker = await openReminderPicker(page, 1);
			const input = picker.getByTestId("custom-reminder-input");
			await expect(input).toHaveAttribute("maxlength", "16");
			const submit = picker.getByTestId("add-custom-reminder");
			await expect(submit).toBeDisabled();
			await input.fill("   ");
			await expect(submit).toBeDisabled();

			await input.fill("");
			await input.pressSequentially("1234567890abcdefghijklmnop");
			await expect(input).toHaveValue("1234567890abcdef");
			await submit.click();
			await expect(page.getByTestId("reminder-picker")).toBeHidden();

			await expect(countBadge(page, 1)).toHaveText("1");
			await countBadge(page, 1).click();
			const chip = seatLocator(page, 1).locator(
				'[data-testid="reminder-chip"][data-reminder-kind="custom"]',
			);
			await expect(chip).toBeVisible();
			await expect(chip).toHaveText("1234567890abcdef");
			const style = await chip.evaluate((element) => {
				const computed = window.getComputedStyle(element);
				return {
					borderStyle: computed.borderStyle,
					outlineStyle: computed.outlineStyle,
					fontStyle: computed.fontStyle,
					hasIcon: element.querySelector("svg, img") !== null,
				};
			});
			expect(`${style.borderStyle} ${style.outlineStyle}`).toContain(
				"dashed",
			);
			expect(style.fontStyle).toBe("italic");
			expect(style.hasIcon).toBe(false);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("players receive no reminders", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const players = [];
			for (let index = 0; index < 3; index += 1) {
				const player = await joinPlayerPage(
					browser,
					host,
					["Ines", "Teo", "Juno"][index],
					index + 1,
				);
				contexts.push(player.context);
				players.push(player);
			}
			const spectator = await joinSpectatorPage(browser, host);
			contexts.push(spectator.context);

			const marks = [...players, spectator].map(
				(entry) => entry.capture.wsFrames.length,
			);

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 2, "toxin-mixer");
			await placeToken(st.page, 3, "alcoholic");
			await addReminderOption(st.page, 1, "Red Herring");
			await addReminderOption(st.page, 2, "Is The Alcoholic");
			await addReminderOption(st.page, 2, "Poisoned");
			await addCustomReminder(st.page, 3, "Teller only");

			const stToken = await readStoredToken(st.page);
			const table = await fetchSessionTable(host, stToken);
			const reminders = table.seats.flatMap(
				(seat) => seat.reminders ?? [],
			);
			expect(reminders.map((reminder) => reminder.text)).toEqual(
				expect.arrayContaining([
					"Red Herring",
					"Is The Alcoholic",
					"Poisoned",
					"Teller only",
				]),
			);
			expect(reminders).toHaveLength(4);
			const reminderIds = reminders.map((reminder) => reminder.id);
			await expect(countBadge(st.page, 1)).toHaveText("1");
			await expect(countBadge(st.page, 2)).toHaveText("2");
			await expect(countBadge(st.page, 3)).toHaveText("1");

			const terms = [
				"Red Herring",
				"Is The Alcoholic",
				"Poisoned",
				"Teller only",
				...reminderIds,
			].map((term) => term.toLowerCase());
			const keyTerms = [
				'"reminders"',
				'"reminderid"',
				'"reminder"',
				'"sourcecharacterid"',
				'"effects"',
			];

			for (const [index, entry] of [...players, spectator].entries()) {
				const mark = marks[index];
				await expect
					.poll(() => entry.capture.wsFrames.length)
					.toBeGreaterThan(mark);
				await entry.page.waitForTimeout(100);

				const domText = (
					await entry.page.getByTestId("board").innerText()
				).toLowerCase();
				for (const term of terms) {
					expect(domText, `DOM leaked ${term}`).not.toContain(term);
				}
				const wire = [
					...entry.capture.wsFrames,
					withoutScriptReference(entry.capture.apiBodies),
				]
					.join("\n")
					.toLowerCase();
				for (const term of [...terms, ...keyTerms]) {
					expect(wire, `wire leaked ${term}`).not.toContain(term);
				}
				await expect(
					entry.page.locator(
						'[data-testid="seat-reminders"], [data-testid="reminder-count-badge"], [data-testid="reminder-chip"], [data-testid="add-reminder"], [data-testid="reminder-picker"]',
					),
				).toHaveCount(0);
			}

			// Reloading a player still receives no reminder data.
			const reloaded = players[0];
			const beforeReload = reloaded.capture.wsFrames.length;
			await reloaded.page.reload();
			await expect(reloaded.page.getByTestId("join-screen")).toBeHidden();
			await expect(
				reloaded.page.locator('[data-testid="seat"]'),
			).toHaveCount(5);
			await expect
				.poll(() => reloaded.capture.wsFrames.length)
				.toBeGreaterThan(beforeReload);
			await reloaded.page.waitForTimeout(100);
			const reloadedDom = (
				await reloaded.page.getByTestId("board").innerText()
			).toLowerCase();
			for (const term of terms) {
				expect(reloadedDom, `reloaded DOM leaked ${term}`).not.toContain(
					term,
				);
			}
			const reloadedWire = [
				...reloaded.capture.wsFrames,
				withoutScriptReference(reloaded.capture.apiBodies),
			]
				.join("\n")
				.toLowerCase();
			for (const term of [...terms, ...keyTerms]) {
				expect(
					reloadedWire,
					`reloaded wire leaked ${term}`,
				).not.toContain(term);
			}

			// Public endpoints carry no reminder data.
			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const res = await fetch(endpoint);
				expect(res.status).toBe(200);
				const raw = (await res.text()).toLowerCase();
				for (const term of [...terms, ...keyTerms]) {
					expect(raw, `${endpoint} leaked ${term}`).not.toContain(
						term,
					);
				}
			}

			// The pack reminder catalog is storyteller-only.
			for (const token of [
				await readStoredToken(players[0].page),
				await readStoredToken(spectator.page),
			]) {
				const res = await fetch(
					`${host.url}/api/tables/${host.tableId}/characters`,
					{ headers: { Authorization: `Bearer ${token}` } },
				);
				expect(res.status).toBe(403);
			}
			const anonymous = await fetch(
				`${host.url}/api/tables/${host.tableId}/characters`,
			);
			expect(anonymous.status).toBe(401);
			const catalog = await fetch(
				`${host.url}/api/tables/${host.tableId}/characters`,
				{ headers: { Authorization: `Bearer ${stToken}` } },
			);
			expect(catalog.status).toBe(200);
			const body = (await catalog.json()) as {
				characters: Array<{
					id: string;
					reminders?: string[];
					globalReminders?: string[];
				}>;
			};
			const byId = new Map(
				body.characters.map((character) => [character.id, character]),
			);
			expect(byId.get("clairvoyant")?.reminders).toContain("Red Herring");
			expect(byId.get("alcoholic")?.globalReminders).toContain(
				"Is The Alcoholic",
			);

			for (const entry of [st, ...players, spectator]) {
				expect(entry.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
