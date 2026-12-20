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
	{ id: "cook", name: "Cook", type: "townsfolk" },
	{ id: "councilmember", name: "Councilmember", type: "townsfolk" },
	{ id: "laundry-attendant", name: "Laundry Attendant", type: "townsfolk" },
	{ id: "alcoholic", name: "Alcoholic", type: "outsider" },
	{ id: "toxin-mixer", name: "Toxin Mixer", type: "minion" },
	{ id: "devil", name: "Devil", type: "demon" },
	{ id: "spook", name: "Spook", type: "townsfolk" },
	{ id: "troubled-soul", name: "Troubled Soul", type: "drifter" },
];

const VIEWPORTS = [
	{
		name: "desktop",
		width: 1440,
		height: 900,
		phone: false,
		minFont: { 5: 10, 12: 9, 20: 8 },
		ownMinFont: 10,
	},
	{
		name: "phone",
		width: 390,
		height: 844,
		phone: true,
		minFont: { 5: 9, 12: 8, 20: 8 },
		ownMinFont: 9,
	},
] as const;

const REMINDERS = [
	{ kind: "global", text: "Is The Alcoholic" },
	{ kind: "custom", text: "Checked 2" },
	{ kind: "custom", text: "Sus" },
] as const;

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
			body: JSON.stringify({
				seatNumber,
				character,
			}),
		},
	);
	expect(res.status).toBe(200);
}

async function seedPlayers(host: RunningHost, seatCount: number): Promise<void> {
	const openSeats = new Set([Math.ceil(seatCount / 3), seatCount]);
	let playerIndex = 0;
	for (let seat = 1; seat <= seatCount; seat += 1) {
		if (openSeats.has(seat)) continue;
		const token = await apiJoin(host, {
			name: PLAYERS[playerIndex],
			role: "player",
		});
		playerIndex += 1;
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
			const pending = new Set(commands.map((command) => command.clientMessageId));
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

type Box = {
	x: number;
	y: number;
	width: number;
	height: number;
};

type TokenMeasurement = {
	seat: string;
	testid: string;
	text: string;
	fontSize: number;
	mockupStyle: boolean;
	lines: string[];
	lineBoxes: Box[];
	overflows: boolean;
	labelInsideToken: boolean;
	linesInsideCircle: boolean;
	initials: Box | null;
	tile: Box | null;
	token: Box;
};

async function measureTokens(page: Page): Promise<TokenMeasurement[]> {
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
		const measurements = [];
		for (const token of document.querySelectorAll<HTMLElement>(
			".seat-token",
		)) {
			const label = token.querySelector<HTMLElement>(".seat-character");
			if (!label) continue;
			const tokenBox = rectOf(token);
			const labelRect = label.getBoundingClientRect();
			const style = window.getComputedStyle(label);
			const fontSize = Number.parseFloat(style.fontSize);
			const text = label.textContent ?? "";
			const node = label.firstChild;
			const lineList: Array<{
				text: string;
				left: number;
				right: number;
				top: number;
				bottom: number;
				anchorTop: number;
			}> = [];
			if (node && node.nodeType === Node.TEXT_NODE) {
				const textNode = node as Text;
				for (let index = 0; index < textNode.length; index += 1) {
					const character = textNode.data[index] ?? "";
					const range = document.createRange();
					range.setStart(textNode, index);
					range.setEnd(textNode, index + 1);
					const rects = Array.from(range.getClientRects());
					if (rects.length === 0) continue;
					const rect = rects[0];
					let line = lineList.find(
						(candidate) =>
							Math.abs(candidate.anchorTop - rect.top) <=
							Math.max(0.75, fontSize * 0.35),
					);
					if (!line) {
						line = {
							text: "",
							left: rect.left,
							right: rect.right,
							top: rect.top,
							bottom: rect.bottom,
							anchorTop: rect.top,
						};
						lineList.push(line);
					}
					line.text += character;
					if (rect.width > 0 || rect.height > 0) {
						line.left = Math.min(line.left, rect.left);
						line.right = Math.max(line.right, rect.right);
						line.top = Math.min(line.top, rect.top);
						line.bottom = Math.max(line.bottom, rect.bottom);
					}
				}
			}
			const lines = lineList
				.map((line) => line.text.trim())
				.filter((line) => line.length > 0);
			const lineBoxes = lineList
				.filter((line) => line.text.trim().length > 0)
				.map((line) => ({
					x: line.left,
					y: line.top,
					width: line.right - line.left,
					height: line.bottom - line.top,
				}));
			const tolerance = 1;
			const labelInsideToken =
				labelRect.left >= tokenBox.x - tolerance &&
				labelRect.right <= tokenBox.x + tokenBox.width + tolerance &&
				labelRect.top >= tokenBox.y - tolerance &&
				labelRect.bottom <= tokenBox.y + tokenBox.height + tolerance;
			const centerX = tokenBox.x + tokenBox.width / 2;
			const centerY = tokenBox.y + tokenBox.height / 2;
			const radius = Math.min(tokenBox.width, tokenBox.height) / 2;
			const linesInsideCircle = lineBoxes.every((box) => {
				const corners = [
					{ x: box.x, y: box.y },
					{ x: box.x + box.width, y: box.y },
					{ x: box.x, y: box.y + box.height },
					{ x: box.x + box.width, y: box.y + box.height },
				];
				return corners.every(
					(corner) =>
						Math.hypot(corner.x - centerX, corner.y - centerY) <=
						radius + 1,
				);
			});
			const overflows =
				token.scrollWidth > token.clientWidth + 1 ||
				token.scrollHeight > token.clientHeight + 1 ||
				label.scrollWidth > label.clientWidth + 1 ||
				label.scrollHeight > label.clientHeight + 1;
			const variantCaps = style.fontVariantCaps;
			const mockupStyle =
				style.textTransform === "uppercase" ||
				variantCaps === "small-caps" ||
				variantCaps === "all-small-caps";
			const seat = token.closest<HTMLElement>('[data-testid="seat"]');
			const initials = seat?.querySelector<HTMLElement>(".seat-initials");
			const tile = seat?.querySelector<HTMLElement>(".seat-tile");
			measurements.push({
				seat: seat?.dataset.seat ?? "",
				testid: token.dataset.testid ?? "",
				text,
				fontSize,
				mockupStyle,
				lines,
				lineBoxes,
				overflows,
				labelInsideToken,
				linesInsideCircle,
				initials: initials ? rectOf(initials) : null,
				tile: tile ? rectOf(tile) : null,
				token: tokenBox,
			});
		}
		return measurements;
	});
}

function boxesOverlap(a: Box, b: Box, tolerance = 1): boolean {
	return (
		a.x < b.x + b.width - tolerance &&
		a.x + a.width - tolerance > b.x &&
		a.y < b.y + b.height - tolerance &&
		a.y + a.height - tolerance > b.y
	);
}

function circlesOverlap(a: Box, b: Box, tolerance = 1): boolean {
	const aRadius = Math.min(a.width, a.height) / 2;
	const bRadius = Math.min(b.width, b.height) / 2;
	const distance = Math.hypot(
		a.x + a.width / 2 - (b.x + b.width / 2),
		a.y + a.height / 2 - (b.y + b.height / 2),
	);
	return distance < aRadius + bRadius - tolerance;
}

function assertLabels(
	measurements: TokenMeasurement[],
	minFont: number | null,
	label: string,
): void {
	expect(measurements.length).toBeGreaterThan(0);
	for (const measurement of measurements) {
		const where = `${label} seat ${measurement.seat} (${measurement.text})`;
		const normalized = measurement.text.trim().replace(/\s+/g, " ");
		const longestWord = Math.max(
			...normalized.split(" ").map((word) => word.length),
		);
		if (minFont !== null && longestWord <= 9) {
			expect(
				measurement.fontSize,
				`${where} font size in CSS pixels`,
			).toBeGreaterThanOrEqual(minFont);
		}
		expect(measurement.mockupStyle, `${where} uses mockup capitals`).toBe(true);
		expect(
			measurement.lines.join(" "),
			`${where} keeps words whole and on lines`,
		).toBe(normalized);
		expect(
			measurement.overflows,
			`${where} does not clip or overflow`,
		).toBe(false);
		expect(
			measurement.labelInsideToken,
			`${where} stays inside the token box`,
		).toBe(true);
		expect(
			measurement.linesInsideCircle,
			`${where} stays inside the round token`,
		).toBe(true);
		if (measurement.initials) {
			for (const lineBox of measurement.lineBoxes) {
				expect(
					boxesOverlap(lineBox, measurement.initials),
					`${where} is not covered by the seat initials`,
				).toBe(false);
			}
		}
		if (measurement.tile) {
			const tokenRadius =
				Math.min(measurement.token.width, measurement.token.height) / 2;
			const centerDistance = Math.hypot(
				measurement.token.x +
					measurement.token.width / 2 -
					(measurement.tile.x + measurement.tile.width / 2),
				measurement.token.y +
					measurement.token.height / 2 -
					(measurement.tile.y + measurement.tile.height / 2),
			);
			expect(
				centerDistance,
				`${where} sits on the inner edge without covering the tile centre`,
			).toBeGreaterThanOrEqual(tokenRadius - 0.5);
		}
	}
}

test.describe("token labels", () => {
	for (const viewport of VIEWPORTS) {
		for (const seatCount of [5, 12, 20] as const) {
			test(`${viewport.name} ${seatCount} seats: readable wrapped labels and no overlaps`, async ({
				browser,
			}) => {
				const host = await startHost({ name: "Thornfield", seats: seatCount });
				let context: BrowserContext | null = null;
				try {
					await seedPlayers(host, seatCount);
					const st = await joinStorytellerPage(browser, host, {
						width: viewport.width,
						height: viewport.height,
					});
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
					await expect(page.locator(".seat-token")).toHaveCount(seatCount);
					await page.evaluate(() => document.fonts.ready);

					const measurements = await measureTokens(page);
					assertLabels(
						measurements,
						viewport.minFont[seatCount],
						`${viewport.name} ${seatCount}`,
					);
					for (const measurement of measurements) {
						if (measurement.text !== "Laundry Attendant") continue;
						// Larger desktop tiles let this two-word label fit on one
						// line at 5 seats; every other layout still wraps it.
						const wraps =
							viewport.name === "phone" || seatCount > 5 ? 2 : 1;
						expect(
							measurement.lines.length,
							`${viewport.name} ${seatCount} shows Laundry Attendant whole`,
						).toBeGreaterThanOrEqual(wraps);
					}
					const councilmember = measurements.find(
						(measurement) => measurement.text === "Councilmember",
					);
					expect(councilmember).toBeDefined();
					if (councilmember) {
						expect(
							councilmember.lines.length,
							"Councilmember stays on one line without breaking the word",
						).toBe(1);
						expect(councilmember.lines[0]).toBe("Councilmember");
					}

					const reminderCommands: Array<{
						command: string;
						payload: Record<string, unknown>;
						clientMessageId: string;
					}> = [];
					for (let seat = 1; seat <= seatCount; seat += 1) {
						for (const [index, reminder] of REMINDERS.entries()) {
							reminderCommands.push({
								command: "reminder.add",
								payload: {
									seatNumber: seat,
									reminder: { kind: reminder.kind, text: reminder.text },
								},
								clientMessageId: `rem-${seat}-${index}`,
							});
						}
					}
					await sendWsCommands(page, host, token, reminderCommands);
					await expect(page.getByTestId("reminder-count-badge")).toHaveCount(
						seatCount,
					);

					// Tokens must not overlap each other.
					const tokens = measurements.map((measurement) => measurement.token);
					for (let i = 0; i < tokens.length; i += 1) {
						for (let j = i + 1; j < tokens.length; j += 1) {
							expect(
								circlesOverlap(tokens[i], tokens[j]),
								`${viewport.name} ${seatCount} tokens ${i + 1} and ${j + 1} overlap`,
							).toBe(false);
						}
					}

					// Token boxes must not overlap reminder controls or visible chips.
					const reminderBoxes = await page.evaluate(() => {
						const visible = (element: Element) => {
							const rect = element.getBoundingClientRect();
							const style = window.getComputedStyle(element);
							return (
								rect.width > 0 &&
								rect.height > 0 &&
								style.display !== "none" &&
								style.visibility !== "hidden" &&
								Number(style.opacity) > 0 &&
								rect.bottom > 0 &&
								rect.right > 0 &&
								rect.top < window.innerHeight &&
								rect.left < window.innerWidth
							);
						};
						const boxes = [];
						for (const element of document.querySelectorAll<HTMLElement>(
							'[data-testid="seat-reminders"] .reminder-controls > *',
						)) {
							if (visible(element)) {
								const rect = element.getBoundingClientRect();
								boxes.push({
									x: rect.x,
									y: rect.y,
									width: rect.width,
									height: rect.height,
									kind: "control",
								});
							}
						}
						return boxes;
					});
					for (const box of reminderBoxes) {
						for (const [index, tokenBox] of tokens.entries()) {
							expect(
								boxesOverlap(box, tokenBox),
								`${viewport.name} ${seatCount} reminder ${box.kind} overlaps token ${index + 1}`,
							).toBe(false);
						}
					}
					for (let i = 0; i < reminderBoxes.length; i += 1) {
						for (let j = i + 1; j < reminderBoxes.length; j += 1) {
							expect(
								boxesOverlap(reminderBoxes[i], reminderBoxes[j]),
								`${viewport.name} ${seatCount} reminder controls ${i + 1} and ${j + 1} overlap`,
							).toBe(false);
						}
					}

					if (viewport.phone) {
						await expect(
							page.locator('[data-testid="reminder-chip"]:visible'),
						).toHaveCount(0);
					} else {
						await page.mouse.move(1, 1);
						const seats = page.getByTestId("seat");
						for (let index = 0; index < seatCount; index += 1) {
							const seat = seats.nth(index);
							const chips = seat.locator(
								'[data-testid="reminder-chip"]:visible',
							);
							await expect(chips).toHaveCount(REMINDERS.length);
							const chipBoxes = await chips.evaluateAll((elements) =>
								elements.map((element) => {
									const rect = element.getBoundingClientRect();
									return {
										x: rect.x,
										y: rect.y,
										width: rect.width,
										height: rect.height,
										kind: "chip",
									};
								}),
							);
							for (const box of chipBoxes) {
								for (const [tokenIndex, tokenBox] of tokens.entries()) {
									expect(
										boxesOverlap(box, tokenBox),
										`${viewport.name} ${seatCount} reminder chip overlaps token ${tokenIndex + 1}`,
									).toBe(false);
								}
							}
						}
					}
				} finally {
					await context?.close();
					await host.stop();
				}
			});
		}
	}

	for (const viewport of VIEWPORTS) {
		test(`${viewport.name} 5 seats: own character token label is readable and wraps on phones`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				const stToken = await apiJoin(host, {
					name: "Rae",
					role: "storyteller",
					hostToken: host.hostToken,
				});
				const context_ = await browser.newContext({
					viewport: { width: viewport.width, height: viewport.height },
				});
				context = context_;
				const page = await context.newPage();
				await page.goto(host.joinUrl);
				await page.getByLabel(/display name/i).fill("Ines");
				await page
					.getByRole("button", { name: /join without microphone/i })
					.click();
				await expect(page.getByTestId("join-screen")).toBeHidden();
				const seat = page.locator(
					'[data-testid="seat"][data-seat="1"]',
				);
				await seat.getByTestId("seat-tile").click();
				await expect(seat).toHaveAttribute("data-occupied", "true");

				const ownCharacter: CharacterToken = {
					id: "laundry-attendant",
					name: "Laundry Attendant",
					type: "townsfolk",
				};
				await apiAssign(host, stToken, 1, ownCharacter);
				await sendWsCommands(page, host, stToken, [
					{
						command: "distribute",
						payload: {},
						clientMessageId: "distribute-own",
					},
				]);
				await expect(page.getByTestId("character-reveal")).toHaveCount(0);
				await expect(page.getByTestId("acknowledge-character")).toHaveCount(0);
				await expect(
					seat.getByTestId("token-own"),
				).toBeVisible();
				await expect(
					seat.getByTestId("token-own").locator(".seat-character"),
				).toHaveText("Laundry Attendant");
				await page.evaluate(() => document.fonts.ready);

				const measurements = await measureTokens(page);
				expect(measurements).toHaveLength(1);
				assertLabels(measurements, viewport.ownMinFont, `${viewport.name} own`);
				expect(
					measurements[0].lines.length,
					`${viewport.name} own token shows Laundry Attendant whole`,
				).toBeGreaterThanOrEqual(viewport.name === "phone" ? 2 : 1);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}
});
