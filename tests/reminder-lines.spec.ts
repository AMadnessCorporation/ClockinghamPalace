import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";

type CharacterToken = {
	id: string;
	name: string;
	type: string;
};

type ReminderSeed = {
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
};

const PLAYERS = [
	"Ines",
	"Teo",
	"Juno",
	"Bram",
	"Odile",
	"Ash",
	"Kit",
	"Priya",
	"Lena",
	"Nora",
	"Omar",
	"Sora",
	"Tessa",
	"Umar",
	"Vera",
	"Wes",
	"Yara",
	"Zane",
	"Ada",
	"Bo",
] as const;

const SAMPLE_TOKENS: CharacterToken[] = [
	{ id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
	{ id: "toxin-mixer", name: "Toxin Mixer", type: "minion" },
	{ id: "alcoholic", name: "Alcoholic", type: "outsider" },
	{ id: "detective", name: "Detective", type: "townsfolk" },
	{ id: "laundry-attendant", name: "Laundry Attendant", type: "townsfolk" },
	{ id: "devil", name: "Devil", type: "demon" },
	{ id: "spook", name: "Spook", type: "minion" },
	{ id: "friar", name: "Friar", type: "townsfolk" },
];

const CHARACTER_INITIALS: Record<string, string> = {
	clairvoyant: "CL",
	"toxin-mixer": "TM",
	alcoholic: "AL",
	detective: "DE",
	"laundry-attendant": "LA",
	devil: "DE",
	spook: "SP",
	friar: "FR",
};

const BASE_REMINDERS: ReminderSeed[] = [
	{ kind: "character", text: "Red Herring", sourceCharacterId: "clairvoyant" },
	{ kind: "character", text: "Poisoned", sourceCharacterId: "toxin-mixer" },
	{ kind: "global", text: "Is The Alcoholic", sourceCharacterId: "alcoholic" },
	{ kind: "custom", text: "Checked 2" },
];

const EXTRA_REMINDERS: ReminderSeed[] = [
	{ kind: "character", text: "Wrong", sourceCharacterId: "detective" },
	{ kind: "character", text: "Wrong", sourceCharacterId: "laundry-attendant" },
	{ kind: "character", text: "Dead", sourceCharacterId: "devil" },
	{ kind: "character", text: "Safe", sourceCharacterId: "friar" },
];

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

type Box = { x: number; y: number; width: number; height: number };
type ReminderMeasurement = {
	seat: number;
	kind: string;
	text: string;
	chip: Box;
	tokenBox: Box | null;
	tokenText: string;
	tokenRadius: number;
	tokenBackground: string;
	tokenBackgroundImage: string;
	textBox: Box | null;
	fontSize: number;
	fontStyle: string;
	textFontStyle: string;
	borderStyle: string;
	outlineStyle: string;
};
type BoardMeasurement = {
	board: Box;
	tokens: Array<{ seat: number; box: Box }>;
	controls: Array<{ seat: number; label: string; box: Box }>;
	reminders: ReminderMeasurement[];
};

async function apiJoin(
	host: RunningHost,
	body: { name: string; role: "storyteller" | "player" | "spectator" },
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

async function apiAssign(
	host: RunningHost,
	token: string,
	seatNumber: number,
	character: CharacterToken,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/character`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber, character }),
		},
	);
	expect(res.status).toBe(200);
}

async function seedPlayers(
	host: RunningHost,
	seatCount: number,
): Promise<void> {
	for (let seat = 1; seat <= seatCount; seat += 1) {
		const name = PLAYERS[(seat - 1) % PLAYERS.length];
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seat);
	}
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ viewport });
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

async function sendWsCommands(
	page: Page,
	host: RunningHost,
	token: string,
	commands: Array<{
		command: string;
		payload: Record<string, unknown>;
		clientMessageId: string;
	}>,
): Promise<void> {
	await page.evaluate(
		async ({ tableId, token, commands }) => {
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(
				`${proto}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`,
			);
			const pending = new Set(
				commands.map((command) => command.clientMessageId),
			);
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("WebSocket command timed out"));
				}, 10000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ type: "auth", token }));
				});
				ws.addEventListener("message", (event) => {
					const message = JSON.parse(String(event.data)) as Record<
						string,
						unknown
					>;
					if (message.type === "welcome") {
						for (const command of commands) {
							ws.send(JSON.stringify({ type: "command", ...command }));
						}
					} else if (
						(message.type === "ack" || message.type === "reject") &&
						typeof message.clientMessageId === "string"
					) {
						pending.delete(message.clientMessageId);
						if (pending.size === 0) {
							clearTimeout(timer);
							ws.close();
							resolve();
						}
					}
				});
				ws.addEventListener("error", () => {
					clearTimeout(timer);
					reject(new Error("WebSocket command failed"));
				});
			});
		},
		{ tableId: host.tableId, token, commands },
	);
}

async function addReminderSeeds(
	page: Page,
	host: RunningHost,
	token: string,
	seedsBySeat: Map<number, ReminderSeed[]>,
): Promise<void> {
	const commands: Array<{
		command: string;
		payload: Record<string, unknown>;
		clientMessageId: string;
	}> = [];
	for (const [seatNumber, seeds] of seedsBySeat) {
		for (const [index, seed] of seeds.entries()) {
			commands.push({
				command: "reminder.add",
				payload: { seatNumber, reminder: seed },
				clientMessageId: `rem-${seatNumber}-${index}`,
			});
		}
	}
	await sendWsCommands(page, host, token, commands);
}

function boxesOverlap(a: Box, b: Box, tolerance = 1): boolean {
	return (
		a.x < b.x + b.width - tolerance &&
		a.x + a.width - tolerance > b.x &&
		a.y < b.y + b.height - tolerance &&
		a.y + a.height - tolerance > b.y
	);
}

function centerOf(box: Box): { x: number; y: number } {
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function expectedInitials(seeds: ReminderSeed[]): string[] {
	return seeds
		.map((seed) => seed.sourceCharacterId)
		.filter((id): id is string => Boolean(id))
		.map((id) => CHARACTER_INITIALS[id] ?? "")
		.sort();
}

async function measureBoard(page: Page): Promise<BoardMeasurement> {
	return page.evaluate(() => {
		const rectOf = (element: Element) => {
			const rect = element.getBoundingClientRect();
			return {
				x: rect.x,
				y: rect.y,
				width: rect.width,
				height: rect.height,
			};
		};
		const boardElement = document.querySelector('[data-testid="board"]');
		if (!boardElement) throw new Error("missing board");
		const tokens: Array<{ seat: number; box: ReturnType<typeof rectOf> }> = [];
		const controls: Array<{
			seat: number;
			label: string;
			box: ReturnType<typeof rectOf>;
		}> = [];
		const reminders: Array<{
			seat: number;
			kind: string;
			text: string;
			chip: ReturnType<typeof rectOf>;
			tokenBox: ReturnType<typeof rectOf> | null;
			tokenText: string;
			tokenRadius: number;
			tokenBackground: string;
			tokenBackgroundImage: string;
			textBox: ReturnType<typeof rectOf> | null;
			fontSize: number;
			fontStyle: string;
			textFontStyle: string;
			borderStyle: string;
			outlineStyle: string;
		}> = [];
		for (const seatElement of document.querySelectorAll<HTMLElement>(
			'[data-testid="seat"]',
		)) {
			const seat = Number(seatElement.dataset.seat);
			const official = seatElement.querySelector<HTMLElement>(
				'[data-testid="token-official"]',
			);
			if (official) tokens.push({ seat, box: rectOf(official) });
			const add = seatElement.querySelector<HTMLElement>(
				'[data-testid="add-reminder"]',
			);
			if (add) controls.push({ seat, label: "add", box: rectOf(add) });
			const badge = seatElement.querySelector<HTMLElement>(
				'[data-testid="reminder-count-badge"]',
			);
			if (badge) controls.push({ seat, label: "badge", box: rectOf(badge) });
			for (const chip of seatElement.querySelectorAll<HTMLElement>(
				'[data-testid="reminder-chip"]',
			)) {
				const tokenElement = chip.querySelector<HTMLElement>(
					'[data-testid="reminder-source-initials"]',
				);
				const textElement = chip.querySelector<HTMLElement>(
					'[data-testid="reminder-text"]',
				);
				const chipStyle = window.getComputedStyle(chip);
				const tokenStyle = tokenElement
					? window.getComputedStyle(tokenElement)
					: null;
				const textStyle = textElement
					? window.getComputedStyle(textElement)
					: null;
				reminders.push({
					seat,
					kind: chip.dataset.reminderKind ?? "",
					text: (
						textElement?.textContent ??
						chip.dataset.reminderText ??
						""
					).trim(),
					chip: rectOf(chip),
					tokenBox: tokenElement ? rectOf(tokenElement) : null,
					tokenText: (tokenElement?.textContent ?? "").trim(),
					tokenRadius: tokenStyle
						? Number.parseFloat(tokenStyle.borderTopLeftRadius) || 0
						: 0,
					tokenBackground: tokenStyle?.backgroundColor ?? "",
					tokenBackgroundImage: tokenStyle?.backgroundImage ?? "",
					textBox: textElement ? rectOf(textElement) : null,
					fontSize: textStyle
						? Number.parseFloat(textStyle.fontSize)
						: 0,
					fontStyle: chipStyle.fontStyle,
					textFontStyle: textStyle?.fontStyle ?? "",
					borderStyle: chipStyle.borderStyle,
					outlineStyle: chipStyle.outlineStyle,
				});
			}
		}
		return {
			board: rectOf(boardElement),
			tokens,
			controls,
			reminders,
		};
	});
}

function assertInsideBoard(box: Box, board: Box, label: string): void {
	expect(box.width, `${label} width`).toBeGreaterThan(0);
	expect(box.height, `${label} height`).toBeGreaterThan(0);
	expect(box.x, `${label} left`).toBeGreaterThanOrEqual(board.x - 1);
	expect(box.y, `${label} top`).toBeGreaterThanOrEqual(board.y - 1);
	expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(
		board.x + board.width + 1,
	);
	expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(
		board.y + board.height + 1,
	);
}

function assertDesktopReminders(
	measurement: BoardMeasurement,
	seedsBySeat: Map<number, ReminderSeed[]>,
	options: {
		expectAboutHalfTokens?: boolean;
		expectSecondRowSeat?: number;
	} = {},
): void {
	const expectedTotal = [...seedsBySeat.values()].reduce(
		(sum, seeds) => sum + seeds.length,
		0,
	);
	expect(measurement.reminders).toHaveLength(expectedTotal);
	expect(measurement.tokens).toHaveLength(seedsBySeat.size);
	const tokenBySeat = new Map(
		measurement.tokens.map((token) => [token.seat, token.box]),
	);

	for (const token of measurement.tokens) {
		assertInsideBoard(token.box, measurement.board, `seat ${token.seat} token`);
	}
	for (const control of measurement.controls) {
		assertInsideBoard(
			control.box,
			measurement.board,
			`seat ${control.seat} ${control.label}`,
		);
	}
	for (const [index, reminder] of measurement.reminders.entries()) {
		assertInsideBoard(
			reminder.chip,
			measurement.board,
			`seat ${reminder.seat} reminder ${index} (${reminder.text})`,
		);
	}

	// Reminder lines, add slots, badges and character tokens never overlap.
	const items: Array<{ label: string; box: Box }> = [
		...measurement.tokens.map((token) => ({
			label: `seat ${token.seat} character token`,
			box: token.box,
		})),
		...measurement.controls.map((control) => ({
			label: `seat ${control.seat} ${control.label}`,
			box: control.box,
		})),
		...measurement.reminders.map((reminder, index) => ({
			label: `seat ${reminder.seat} reminder ${index} (${reminder.text})`,
			box: reminder.chip,
		})),
	];
	for (let i = 0; i < items.length; i += 1) {
		for (let j = i + 1; j < items.length; j += 1) {
			expect(
				boxesOverlap(items[i].box, items[j].box),
				`${items[i].label} overlaps ${items[j].label}`,
			).toBe(false);
		}
	}

	const boardCenter = centerOf(measurement.board);
	for (const [seatNumber, seeds] of seedsBySeat) {
		const seatReminders = measurement.reminders.filter(
			(reminder) => reminder.seat === seatNumber,
		);
		expect(seatReminders, `seat ${seatNumber} reminders`).toHaveLength(
			seeds.length,
		);
		const actualInitials = seatReminders
			.filter((reminder) => reminder.kind !== "custom")
			.map((reminder) => reminder.tokenText)
			.sort();
		expect(
			actualInitials,
			`seat ${seatNumber} reminder token initials`,
		).toEqual(expectedInitials(seeds));

		const characterToken = tokenBySeat.get(seatNumber);
		expect(characterToken, `seat ${seatNumber} character token`).toBeDefined();
		if (!characterToken) continue;
		const tokenCenter = centerOf(characterToken);
		const inward = {
			x: boardCenter.x - tokenCenter.x,
			y: boardCenter.y - tokenCenter.y,
		};
		const tokenDiameter = Math.min(
			characterToken.width,
			characterToken.height,
		);
		for (const reminder of seatReminders) {
			expect(reminder.textBox, `reminder ${reminder.text} text`).not.toBeNull();
			expect(reminder.text.length).toBeGreaterThan(0);
			expect(
				reminder.fontSize,
				`reminder "${reminder.text}" font size`,
			).toBeGreaterThanOrEqual(11);
			const chipCenter = centerOf(reminder.chip);
			expect(
				(chipCenter.x - tokenCenter.x) * inward.x +
					(chipCenter.y - tokenCenter.y) * inward.y,
				`seat ${seatNumber} reminder "${reminder.text}" sits inward of the character token`,
			).toBeGreaterThan(0);
			if (reminder.kind === "custom") {
				expect(
					`${reminder.borderStyle} ${reminder.outlineStyle}`,
					`custom note "${reminder.text}" dashed outline`,
				).toContain("dashed");
				expect(
					reminder.fontStyle === "italic" ||
						reminder.textFontStyle === "italic",
					`custom note "${reminder.text}" italic text`,
				).toBe(true);
				expect(reminder.tokenBox, "custom note has no token").toBeNull();
			} else {
				expect(reminder.tokenBox, `reminder "${reminder.text}" token`).not.toBeNull();
				if (reminder.tokenBox) {
					expect(
						Math.abs(reminder.tokenBox.width - reminder.tokenBox.height),
						`reminder "${reminder.text}" round token`,
					).toBeLessThanOrEqual(1.5);
					expect(
						reminder.tokenRadius,
						`reminder "${reminder.text}" token radius`,
					).toBeGreaterThanOrEqual(
						Math.min(reminder.tokenBox.width, reminder.tokenBox.height) / 2 - 1,
					);
					expect(
						reminder.tokenText,
						`reminder "${reminder.text}" two-letter initials`,
					).toMatch(/^[A-Z]{2}$/);
					expect(
						`${reminder.tokenBackground} ${reminder.tokenBackgroundImage}`,
						`reminder "${reminder.text}" has a face`,
					).not.toBe("rgba(0, 0, 0, 0) none");
					expect(reminder.textBox).not.toBeNull();
					if (reminder.textBox) {
						expect(
							reminder.tokenBox.y + reminder.tokenBox.height,
							`reminder "${reminder.text}" text sits beneath the token`,
						).toBeLessThanOrEqual(reminder.textBox.y + 2);
					}
					const ratio =
						Math.min(reminder.tokenBox.width, reminder.tokenBox.height) /
						tokenDiameter;
					expect(
						ratio,
						`reminder "${reminder.text}" token size relative to character token`,
					).toBeLessThanOrEqual(0.65);
					if (options.expectAboutHalfTokens) {
						expect(ratio).toBeGreaterThanOrEqual(0.35);
					}
				}
			}
		}

		const add = measurement.controls.find(
			(control) => control.seat === seatNumber && control.label === "add",
		);
		expect(add, `seat ${seatNumber} add slot`).toBeDefined();
		if (add) {
			const addCenter = centerOf(add.box);
			expect(
				(addCenter.x - tokenCenter.x) * inward.x +
					(addCenter.y - tokenCenter.y) * inward.y,
				`seat ${seatNumber} add slot sits inward of the character token`,
			).toBeGreaterThan(0);
		}
	}

	if (options.expectSecondRowSeat !== undefined) {
		const seatNumber = options.expectSecondRowSeat;
		const characterToken = tokenBySeat.get(seatNumber);
		expect(characterToken).toBeDefined();
		if (characterToken) {
			const tokenCenter = centerOf(characterToken);
			const dx = boardCenter.x - tokenCenter.x;
			const dy = boardCenter.y - tokenCenter.y;
			const length = Math.hypot(dx, dy) || 1;
			const ux = dx / length;
			const uy = dy / length;
			const chipCenters = measurement.reminders
				.filter((reminder) => reminder.seat === seatNumber)
				.map((reminder) => centerOf(reminder.chip));
			const perpendicular = chipCenters.map(
				(point) =>
					(point.x - tokenCenter.x) * -uy +
					(point.y - tokenCenter.y) * ux,
			);
			expect(
				Math.max(...perpendicular) - Math.min(...perpendicular),
				`seat ${seatNumber} continues its line as a second row`,
			).toBeGreaterThan(12);
		}
	}
}

test.describe("M1l.1 always-visible reminders on desktop", () => {
	for (const seatCount of [5, 12, 20] as const) {
		test(`desktop ${seatCount} seats: 4 reminders per seat are visible without hover, readable and non-overlapping`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: seatCount });
			let context: BrowserContext | null = null;
			try {
				await seedPlayers(host, seatCount);
				const st = await joinStorytellerPage(browser, host, DESKTOP);
				context = st.context;
				const page = st.page;
				const token = await readStoredToken(page);
				for (let seat = 1; seat <= seatCount; seat += 1) {
					await apiAssign(
						host,
						token,
						seat,
						SAMPLE_TOKENS[(seat - 1) % SAMPLE_TOKENS.length],
					);
				}
				const seedsBySeat = new Map<number, ReminderSeed[]>();
				for (let seat = 1; seat <= seatCount; seat += 1) {
					seedsBySeat.set(seat, BASE_REMINDERS);
				}
				await addReminderSeeds(page, host, token, seedsBySeat);
				const total = seatCount * BASE_REMINDERS.length;
				await expect(page.getByTestId("reminder-chip")).toHaveCount(total);
				await expect(page.getByTestId("reminder-count-badge")).toHaveCount(
					seatCount,
				);
				for (let seat = 1; seat <= seatCount; seat += 1) {
					await expect(
						page
							.locator(`[data-testid="seat"][data-seat="${seat}"]`)
							.getByTestId("reminder-count-badge"),
					).toHaveText(String(BASE_REMINDERS.length));
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(
					page.locator('[data-testid="reminder-chip"]:visible'),
				).toHaveCount(total);
				await expect(page.getByTestId("add-reminder")).toHaveCount(seatCount);

				const measurement = await measureBoard(page);
				assertDesktopReminders(measurement, seedsBySeat, {
					expectAboutHalfTokens: seatCount === 5,
				});
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}

	for (const seatCount of [5, 20] as const) {
		test(`desktop ${seatCount} seats: the add reminder slot sits inside the circle, past the token, off the tile and at the end of the line`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: seatCount });
			let context: BrowserContext | null = null;
			try {
				await seedPlayers(host, seatCount);
				const st = await joinStorytellerPage(browser, host, DESKTOP);
				context = st.context;
				const page = st.page;
				const token = await readStoredToken(page);
				const tokenlessSeat = 3;
				for (let seat = 1; seat <= seatCount; seat += 1) {
					if (seat === tokenlessSeat) continue;
					await apiAssign(
						host,
						token,
						seat,
						SAMPLE_TOKENS[(seat - 1) % SAMPLE_TOKENS.length],
					);
				}
				const severalSeat = 1;
				const noRemindersSeat = 2;
				await addReminderSeeds(
					page,
					host,
					token,
					new Map([[severalSeat, BASE_REMINDERS]]),
				);
				await expect(page.getByTestId("reminder-chip")).toHaveCount(
					BASE_REMINDERS.length,
				);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);

				const measured = await page.evaluate(() => {
					const rectOf = (element: Element) => {
						const rect = element.getBoundingClientRect();
						return {
							x: rect.x,
							y: rect.y,
							width: rect.width,
							height: rect.height,
						};
					};
					const ellipse = document.querySelector("#board-ellipse");
					if (!ellipse) throw new Error("missing table ellipse");
					const seats: Array<{
						seat: number;
						tile: ReturnType<typeof rectOf>;
						token: ReturnType<typeof rectOf> | null;
						add: ReturnType<typeof rectOf>;
						reminders: Array<ReturnType<typeof rectOf>>;
					}> = [];
					for (const seatElement of document.querySelectorAll<HTMLElement>(
						'[data-testid="seat"]',
					)) {
						const seatNumber = Number(seatElement.dataset.seat);
						const tile = seatElement.querySelector(
							'[data-testid="seat-tile"]',
						);
						const characterToken = seatElement.querySelector(
							'[data-testid="token-official"]',
						);
						const add = seatElement.querySelector(
							'[data-testid="add-reminder"]',
						);
						if (!tile || !add) {
							throw new Error(
								`seat ${seatNumber} is missing a tile or add slot`,
							);
						}
						seats.push({
							seat: seatNumber,
							tile: rectOf(tile),
							token: characterToken ? rectOf(characterToken) : null,
							add: rectOf(add),
							reminders: [
								...seatElement.querySelectorAll(
									'[data-testid="reminder-chip"]',
								),
							].map(rectOf),
						});
					}
					return { ellipse: rectOf(ellipse), seats };
				});
				const tableCenter = centerOf(measured.ellipse);
				const distanceToBoardCentre = (box: Box) => {
					const point = centerOf(box);
					return Math.hypot(
						point.x - tableCenter.x,
						point.y - tableCenter.y,
					);
				};
				for (const seat of measured.seats) {
					const prefix = `seat ${seat.seat}`;
					const addCenter = centerOf(seat.add);
					const radial = Math.hypot(
						(addCenter.x - tableCenter.x) /
							(measured.ellipse.width / 2),
						(addCenter.y - tableCenter.y) /
							(measured.ellipse.height / 2),
					);
					expect(
						radial,
						`${prefix} add slot centre lies inside the table circle`,
					).toBeLessThan(1);
					expect(
						boxesOverlap(seat.add, seat.tile),
						`${prefix} add slot overlaps the character tile`,
					).toBe(false);
					const seatCenter = centerOf(seat.tile);
					const addBoardDistance = distanceToBoardCentre(seat.add);
					if (seat.token) {
						const tokenCenter = centerOf(seat.token);
						const addDistance = Math.hypot(
							addCenter.x - seatCenter.x,
							addCenter.y - seatCenter.y,
						);
						const tokenDistance = Math.hypot(
							tokenCenter.x - seatCenter.x,
							tokenCenter.y - seatCenter.y,
						);
						expect(
							addDistance,
							`${prefix} add slot lies beyond the character token`,
						).toBeGreaterThan(tokenDistance);
						const tokenBoardDistance =
							distanceToBoardCentre(seat.token);
						if (seat.reminders.length === 0) {
							expect(
								addBoardDistance,
								`${prefix} add slot is closer to the board centre than the character token`,
							).toBeLessThan(tokenBoardDistance);
						}
						for (const [index, reminder] of seat.reminders.entries()) {
							expect(
								distanceToBoardCentre(reminder),
								`${prefix} reminder ${index + 1} is closer to the board centre than the character token`,
							).toBeLessThan(tokenBoardDistance);
						}
					}
					for (const [index, reminder] of seat.reminders.entries()) {
						expect(
							addBoardDistance,
							`${prefix} add slot is closer to the board centre than reminder ${index + 1}`,
						).toBeLessThan(distanceToBoardCentre(reminder));
						expect(
							boxesOverlap(seat.add, reminder),
							`${prefix} add slot overlaps reminder ${index + 1}`,
						).toBe(false);
					}
				}

				const several = measured.seats.find(
					(seat) => seat.seat === severalSeat,
				);
				expect(several, `seat ${severalSeat}`).toBeDefined();
				if (several) {
					expect(
						several.reminders,
						`seat ${severalSeat} reminders`,
					).toHaveLength(BASE_REMINDERS.length);
					expect(
						several.token,
						`seat ${severalSeat} character token`,
					).not.toBeNull();
				}
				expect(
					measured.seats.find((seat) => seat.seat === noRemindersSeat)
						?.reminders,
					`seat ${noRemindersSeat} has no reminders`,
				).toHaveLength(0);

				for (const seatNumber of [severalSeat, noRemindersSeat]) {
					await page
						.locator(
							`[data-testid="seat"][data-seat="${seatNumber}"] [data-testid="add-reminder"]`,
						)
						.click();
					const picker = page.getByTestId("reminder-picker");
					await expect(picker).toBeVisible();
					await expect(picker).toHaveAttribute(
						"data-seat",
						String(seatNumber),
					);
					await picker.getByTestId("close-reminder-picker").click();
					await expect(picker).toBeHidden();
				}
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}

	test("phone: the add reminder slot stays inside the character tile with no reminders or several", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const seatCount = 5;
		const host = await startHost({ name: "Thornfield", seats: seatCount });
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, seatCount);
			const st = await joinStorytellerPage(browser, host, PHONE);
			context = st.context;
			const page = st.page;
			const token = await readStoredToken(page);
			for (let seat = 1; seat <= seatCount; seat += 1) {
				await apiAssign(
					host,
					token,
					seat,
					SAMPLE_TOKENS[(seat - 1) % SAMPLE_TOKENS.length],
				);
			}
			const severalSeat = 1;
			await addReminderSeeds(
				page,
				host,
				token,
				new Map([[severalSeat, BASE_REMINDERS]]),
			);
			await expect(page.getByTestId("reminder-chip")).toHaveCount(
				BASE_REMINDERS.length,
			);
			await page.mouse.move(1, 1);
			await page.evaluate(() => document.fonts.ready);
			const measured = await page.evaluate(() => {
				const rectOf = (element: Element) => {
					const rect = element.getBoundingClientRect();
					return {
						x: rect.x,
						y: rect.y,
						width: rect.width,
						height: rect.height,
					};
				};
				const seats: Array<{
					seat: number;
					tile: ReturnType<typeof rectOf>;
					add: ReturnType<typeof rectOf>;
					reminders: number;
				}> = [];
				for (const seatElement of document.querySelectorAll<HTMLElement>(
					'[data-testid="seat"]',
				)) {
					const tile = seatElement.querySelector('[data-testid="seat-tile"]');
					const add = seatElement.querySelector(
						'[data-testid="add-reminder"]',
					);
					if (!tile || !add) {
						throw new Error(
							`seat ${seatElement.dataset.seat} is missing a tile or add slot`,
						);
					}
					seats.push({
						seat: Number(seatElement.dataset.seat),
						tile: rectOf(tile),
						add: rectOf(add),
						reminders: seatElement.querySelectorAll(
							'[data-testid="reminder-chip"]',
						).length,
					});
				}
				return seats;
			});
			for (const seat of measured) {
				const addCenter = centerOf(seat.add);
				expect(
					addCenter.x,
					`seat ${seat.seat} add slot centre x inside tile`,
				).toBeGreaterThan(seat.tile.x);
				expect(
					addCenter.x,
					`seat ${seat.seat} add slot centre x inside tile`,
				).toBeLessThan(seat.tile.x + seat.tile.width);
				expect(
					addCenter.y,
					`seat ${seat.seat} add slot centre y inside tile`,
				).toBeGreaterThan(seat.tile.y);
				expect(
					addCenter.y,
					`seat ${seat.seat} add slot centre y inside tile`,
				).toBeLessThan(seat.tile.y + seat.tile.height);
			}
			expect(
				measured
					.filter((seat) => seat.seat === severalSeat)
					.map((seat) => seat.reminders),
				`seat ${severalSeat} has several reminders`,
			).toEqual([BASE_REMINDERS.length]);
			expect(
				measured.filter((seat) => seat.seat !== severalSeat).length,
				"seats with no reminders",
			).toBeGreaterThan(0);
			expect(
				measured
					.filter((seat) => seat.seat !== severalSeat)
					.every((seat) => seat.reminders === 0),
			).toBe(true);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("desktop 20 seats: 8 reminders on one seat stay visible, readable and non-overlapping with a second row", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const seatCount = 20;
		const extraSeat = 1;
		const host = await startHost({ name: "Thornfield", seats: seatCount });
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, seatCount);
			const st = await joinStorytellerPage(browser, host, DESKTOP);
			context = st.context;
			const page = st.page;
			const token = await readStoredToken(page);
			for (let seat = 1; seat <= seatCount; seat += 1) {
				await apiAssign(
					host,
					token,
					seat,
					SAMPLE_TOKENS[(seat - 1) % SAMPLE_TOKENS.length],
				);
			}
			const seedsBySeat = new Map<number, ReminderSeed[]>();
			for (let seat = 1; seat <= seatCount; seat += 1) {
				seedsBySeat.set(
					seat,
					seat === extraSeat
						? [...BASE_REMINDERS, ...EXTRA_REMINDERS]
						: BASE_REMINDERS,
				);
			}
			await addReminderSeeds(page, host, token, seedsBySeat);
			const total =
				(seatCount - 1) * BASE_REMINDERS.length +
				BASE_REMINDERS.length +
				EXTRA_REMINDERS.length;
			await expect(page.getByTestId("reminder-chip")).toHaveCount(total);
			await expect(page.getByTestId("reminder-count-badge")).toHaveCount(
				seatCount,
			);
			await expect(
				page
					.locator(`[data-testid="seat"][data-seat="${extraSeat}"]`)
					.getByTestId("reminder-count-badge"),
			).toHaveText(
				String(BASE_REMINDERS.length + EXTRA_REMINDERS.length),
			);
			await page.mouse.move(1, 1);
			await page.evaluate(() => document.fonts.ready);
			await expect(
				page.locator('[data-testid="reminder-chip"]:visible'),
			).toHaveCount(total);
			await expect(page.getByTestId("add-reminder")).toHaveCount(seatCount);

			const measurement = await measureBoard(page);
			assertDesktopReminders(measurement, seedsBySeat, {
				expectSecondRowSeat: extraSeat,
			});
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("phone reminders stay collapsed and tapping opens the existing reminder sheet", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const seatCount = 5;
		const host = await startHost({ name: "Thornfield", seats: seatCount });
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, seatCount);
			const st = await joinStorytellerPage(browser, host, PHONE);
			context = st.context;
			const page = st.page;
			const token = await readStoredToken(page);
			for (let seat = 1; seat <= seatCount; seat += 1) {
				await apiAssign(
					host,
					token,
					seat,
					SAMPLE_TOKENS[(seat - 1) % SAMPLE_TOKENS.length],
				);
			}
			const seedsBySeat = new Map<number, ReminderSeed[]>();
			for (let seat = 1; seat <= seatCount; seat += 1) {
				seedsBySeat.set(seat, BASE_REMINDERS);
			}
			await addReminderSeeds(page, host, token, seedsBySeat);
			await expect(page.getByTestId("reminder-chip")).toHaveCount(
				seatCount * BASE_REMINDERS.length,
			);
			await page.mouse.move(1, 1);
			await expect(
				page.locator('[data-testid="reminder-chip"]:visible'),
			).toHaveCount(0);

			const seat1 = page.locator('[data-testid="seat"][data-seat="1"]');
			const badge = seat1.getByTestId("reminder-count-badge");
			await expect(badge).toBeVisible();
			await expect(badge).toHaveText(String(BASE_REMINDERS.length));
			await badge.click();
			const popup = page.getByTestId("reminder-popup");
			await expect(popup).toBeVisible();
			await expect(popup).toContainText(
				new RegExp(`${BASE_REMINDERS.length} reminders`, "i"),
			);
			const popupChips = popup.getByTestId("reminder-chip");
			await expect(popupChips).toHaveCount(BASE_REMINDERS.length);
			for (const seed of BASE_REMINDERS) {
				await expect(
					popupChips.filter({ hasText: seed.text }),
				).toBeVisible();
			}
			await expect(
				page.locator('[data-testid="seat-reminders"] [data-testid="reminder-chip"]:visible'),
			).toHaveCount(0);
			await badge.click();
			await expect(popup).toBeHidden();
		} finally {
			await context?.close();
			await host.stop();
		}
	});
});
