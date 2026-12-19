import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

type PackCharacter = {
	id: string;
	name: string;
	team: string;
};

const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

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

const BLUE = "rgb(110, 168, 255)";
const LIGHT_BLUE = "rgb(168, 220, 255)";
const RED = "rgb(255, 107, 122)";

const typeGroups: ReadonlyArray<[string, string]> = [
	["innocent", "Innocents"],
	["stranger", "Strangers"],
	["henchman", "Henchmen"],
	["boss-monster", "Boss Monsters"],
	["drifter", "Drifters"],
];

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	apiBodies: string[];
	errors: string[];
};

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

function seedPack(): PackCharacter[] {
	return readdirSync(packCharactersDir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map(
			(file) =>
				JSON.parse(
					readFileSync(join(packCharactersDir, file), "utf8"),
				) as PackCharacter,
		);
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

function shownToken(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("token-shown");
}

function editorOf(page: Page): Locator {
	return page.getByTestId("token-editor");
}

async function openEditor(page: Page, seatNumber: number): Promise<Locator> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-change-character").click();
	const editor = editorOf(page);
	await expect(editor).toBeVisible();
	await expect(editor).toHaveAttribute("data-seat", String(seatNumber));
	return editor;
}

async function chooseSlot(
	editor: Locator,
	slot: "official" | "shown",
): Promise<void> {
	const button = editor.getByTestId(`slot-${slot}`);
	await button.click();
	await expect(button).toHaveAttribute("aria-pressed", "true");
}

async function pickCharacter(editor: Locator, id: string): Promise<void> {
	await editor
		.locator(
			`[data-testid="character-option"][data-character-id="${id}"]`,
		)
		.click();
}

async function closeEditor(page: Page): Promise<void> {
	await editorOf(page).getByTestId("close-token-editor").click();
	await expect(editorOf(page)).toBeHidden();
}

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	const editor = await openEditor(page, seatNumber);
	await chooseSlot(editor, "official");
	await pickCharacter(editor, characterId);
	await closeEditor(page);
}

async function addOffPackToken(
	page: Page,
	seatNumber: number,
	name: string,
	type: string,
): Promise<void> {
	const editor = await openEditor(page, seatNumber);
	await chooseSlot(editor, "official");
	await editor.getByTestId("off-pack-name").fill(name);
	await editor.getByTestId("off-pack-type").selectOption(type);
	await editor.getByTestId("off-pack-add").click();
	await expect(editor.getByTestId("slot-official")).toContainText(
		new RegExp(name, "i"),
	);
	await closeEditor(page);
}

async function tokenStyle(locator: Locator): Promise<{
	borderColor: string;
	backgroundImage: string;
}> {
	return locator.evaluate((element) => {
		const style = window.getComputedStyle(element);
		return {
			borderColor: style.borderColor,
			backgroundImage: style.backgroundImage,
		};
	});
}

async function assertCommandTraffic(capture: CapturedTraffic) {
	const sent = capture.wsSent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message !== null && message.type === "command",
		);
	const assignCommands = sent.filter(
		(message) => message.command === "character.assign",
	);
	expect(assignCommands.length).toBeGreaterThan(0);
	for (const command of assignCommands) {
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
			`command ${String(command.clientMessageId)} was acknowledged`,
		).toBe(true);
	}
	return assignCommands;
}

test.describe("M1a.3 character tokens", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	const variants = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const seatCount of [5, 20]) {
		for (const viewport of variants) {
			test(`place, swap and remove tokens at ${seatCount} seats on ${viewport.name} with baseline`, async ({
				browser,
			}) => {
				const host = await startHost({
					name: "Thornfield",
					seats: seatCount,
				});
				let context: BrowserContext | null = null;
				try {
					await seedPlayers(host, seatCount);
					const st = await joinStorytellerPage(browser, host, {
						width: viewport.width,
						height: viewport.height,
					});
					context = st.context;
					const page = st.page;
					await expect(page.getByTestId("seat")).toHaveCount(seatCount);

					const pack = seedPack();
					expect(pack).toHaveLength(27);

					// Open the picker from a seat and check the seed pack is listed by type.
					const editor = await openEditor(page, 1);
					await expect(editor.getByTestId("character-option")).toHaveCount(27);
					for (const character of pack) {
						await expect(
							editor.locator(
								`[data-testid="character-option"][data-character-id="${character.id}"]`,
							),
						).toBeVisible();
					}
					for (const [, heading] of typeGroups) {
						await expect(
							editor.getByRole("heading", { name: heading, exact: true }),
						).toBeVisible();
					}
					const optionBox = await editor
						.getByTestId("character-option")
						.first()
						.boundingBox();
					expect(optionBox?.height ?? 0).toBeGreaterThanOrEqual(44);
					const slotBox = await editor.getByTestId("slot-official").boundingBox();
					expect(slotBox?.height ?? 0).toBeGreaterThanOrEqual(44);
					const closeBox = await editor
						.getByTestId("close-token-editor")
						.boundingBox();
					expect(closeBox?.height ?? 0).toBeGreaterThanOrEqual(44);
					await expect(editor.getByTestId("slot-official")).toHaveAttribute(
						"aria-pressed",
						"true",
					);
					await expect(editor.getByTestId("slot-shown")).toHaveAttribute(
						"aria-pressed",
						"false",
					);
					await closeEditor(page);

					// Place Cook on seat 1; Official and Shown match and it uses the Innocent blue.
					await placeToken(page, 1, "cook");
					await expect(officialToken(page, 1)).toContainText(/cook/i);
					await expect(shownToken(page, 1)).toHaveCount(0);
					expect((await tokenStyle(officialToken(page, 1))).borderColor).toBe(
						BLUE,
					);

					// Swap seat 1 to Devil (Boss Monster red), then Toxin Mixer (Henchman red).
					const swapEditor = await openEditor(page, 1);
					await expect(swapEditor.getByTestId("slot-official")).toContainText(
						/cook/i,
					);
					await expect(swapEditor.getByTestId("slot-shown")).toContainText(
						/cook/i,
					);
					await chooseSlot(swapEditor, "official");
					await pickCharacter(swapEditor, "devil");
					await closeEditor(page);
					await expect(officialToken(page, 1)).toContainText(/devil/i);
					await expect(officialToken(page, 1)).not.toContainText(/cook/i);
					expect((await tokenStyle(officialToken(page, 1))).borderColor).toBe(
						RED,
					);

					await placeToken(page, 1, "toxin-mixer");
					await expect(officialToken(page, 1)).toContainText(/toxin mixer/i);
					expect((await tokenStyle(officialToken(page, 1))).borderColor).toBe(
						RED,
					);

					// Remove the token.
					const removeEditor = await openEditor(page, 1);
					await removeEditor.getByTestId("remove-token").click();
					await expect(removeEditor.getByTestId("slot-official")).toContainText(
						/empty/i,
					);
					await expect(removeEditor.getByTestId("slot-shown")).toContainText(
						/empty/i,
					);
					await closeEditor(page);
					await expect(
						seatLocator(page, 1).getByTestId("token-official"),
					).toHaveCount(0);
					await expect(shownToken(page, 1)).toHaveCount(0);

					// Duplicates are allowed.
					await placeToken(page, 2, "cook");
					await placeToken(page, 3, "cook");
					await expect(officialToken(page, 2)).toContainText(/cook/i);
					await expect(officialToken(page, 3)).toContainText(/cook/i);
					expect((await tokenStyle(officialToken(page, 2))).borderColor).toBe(
						BLUE,
					);

					// Off-pack characters can be placed on a seat.
					await addOffPackToken(page, 4, "Lamplighter", "innocent");
					await expect(officialToken(page, 4)).toContainText(/lamplighter/i);
					expect((await tokenStyle(officialToken(page, 4))).borderColor).toBe(
						BLUE,
					);

					// Stranger is light blue, and a Drifter is split blue and red.
					await placeToken(page, 3, "alcoholic");
					await expect(officialToken(page, 3)).toContainText(/alcoholic/i);
					expect((await tokenStyle(officialToken(page, 3))).borderColor).toBe(
						LIGHT_BLUE,
					);
					await placeToken(page, 5, "bandit");
					await expect(officialToken(page, 5)).toContainText(/bandit/i);
					const drifterStyle = await tokenStyle(officialToken(page, 5));
					expect(drifterStyle.backgroundImage).toContain("linear-gradient");
					expect(drifterStyle.backgroundImage).toContain(BLUE);
					expect(drifterStyle.backgroundImage).toContain(RED);
					await expect(shownToken(page, 5)).toHaveCount(0);

					// Final state for the baseline includes every team colour and a duplicate.
					await placeToken(page, 1, "devil");
					if (seatCount === 20) {
						await placeToken(page, 6, "cook");
						await placeToken(page, 8, "toxin-mixer");
						await placeToken(page, 9, "altruist");
						await placeToken(page, 10, "spook");
						await placeToken(page, 12, "bandit");
					}
					await expect(officialToken(page, 1)).toContainText(/devil/i);
					await expect(shownToken(page, 1)).toHaveCount(0);
					if (seatCount === 20) {
						await expect(officialToken(page, 6)).toContainText(/cook/i);
						await expect(officialToken(page, 12)).toContainText(/bandit/i);
					}

					await page.evaluate(() => document.fonts.ready);
					await expect(page).toHaveScreenshot(
						`storyteller-${seatCount}-${viewport.name}.png`,
						{
							animations: "disabled",
							maxDiffPixelRatio: 0.01,
						},
					);

					const commands = await assertCommandTraffic(st.capture);
					expect(
						commands.some(
							(command) =>
								(command.payload as Record<string, unknown>).character ===
								null,
						),
					).toBe(true);
					expect(
						commands.some((command) => {
							const character = (command.payload as Record<string, unknown>)
								.character as { name?: string } | null | undefined;
							return character?.name === "Lamplighter";
						}),
					).toBe(true);
					expect(st.capture.errors).toEqual([]);
				} finally {
					await context?.close();
					await host.stop();
				}
			});
		}
	}

	test("Official and Shown are independent and set apart on one seat", async ({
		browser,
	}) => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-token-ui-"));
		const host = await startHost({
			name: "Thornfield",
			seats: 5,
			extraArgs: ["--data-dir", dataDir],
		});
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;

			// Seat 1 starts empty: Shown cannot be set before an Official token exists.
			let editor = await openEditor(page, 1);
			await expect(editor.getByTestId("slot-shown")).toBeDisabled();
			await chooseSlot(editor, "official");
			await pickCharacter(editor, "alcoholic");
			await expect(editor.getByTestId("slot-official")).toContainText(
				/alcoholic/i,
			);
			await expect(editor.getByTestId("slot-shown")).toContainText(
				/alcoholic/i,
			);
			await expect(editor.getByTestId("slot-shown")).toBeEnabled();

			// Set Shown to player apart on the same seat.
			await chooseSlot(editor, "shown");
			await pickCharacter(editor, "altruist");
			await expect(editor.getByTestId("slot-official")).toContainText(
				/alcoholic/i,
			);
			await expect(editor.getByTestId("slot-shown")).toContainText(
				/altruist/i,
			);
			await closeEditor(page);
			await expect(officialToken(page, 1)).toContainText(/alcoholic/i);
			await expect(shownToken(page, 1)).toContainText(/altruist/i);
			expect((await tokenStyle(officialToken(page, 1))).borderColor).toBe(
				LIGHT_BLUE,
			);
			expect((await tokenStyle(shownToken(page, 1))).borderColor).toBe(BLUE);

			let table = await fetchSessionTable(
				host,
				await readStoredToken(page),
			);
			expect(table.seats[0]).toMatchObject({
				seatNumber: 1,
				character: { id: "alcoholic", type: "stranger" },
				shownCharacter: { id: "altruist", type: "innocent" },
			});

			// A seat without a separate Shown token stays matched.
			editor = await openEditor(page, 2);
			await chooseSlot(editor, "official");
			await pickCharacter(editor, "cook");
			await expect(editor.getByTestId("slot-shown")).toContainText(/cook/i);
			await closeEditor(page);
			await expect(officialToken(page, 2)).toContainText(/cook/i);
			await expect(shownToken(page, 2)).toHaveCount(0);
			table = await fetchSessionTable(host, await readStoredToken(page));
			expect(table.seats[1]).toMatchObject({
				seatNumber: 2,
				character: { id: "cook" },
				shownCharacter: { id: "cook" },
			});

			// Changing Official while set apart leaves Shown alone.
			editor = await openEditor(page, 1);
			await chooseSlot(editor, "official");
			await pickCharacter(editor, "cook");
			await expect(editor.getByTestId("slot-official")).toContainText(/cook/i);
			await expect(editor.getByTestId("slot-shown")).toContainText(
				/altruist/i,
			);
			await closeEditor(page);
			await expect(officialToken(page, 1)).toContainText(/cook/i);
			await expect(shownToken(page, 1)).toContainText(/altruist/i);
			table = await fetchSessionTable(host, await readStoredToken(page));
			expect(table.seats[0]).toMatchObject({
				character: { id: "cook" },
				shownCharacter: { id: "altruist" },
			});

			// Remove clears both tokens on the seat.
			editor = await openEditor(page, 1);
			await editor.getByTestId("remove-token").click();
			await closeEditor(page);
			await expect(officialToken(page, 1)).toHaveCount(0);
			await expect(shownToken(page, 1)).toHaveCount(0);
			table = await fetchSessionTable(host, await readStoredToken(page));
			expect(table.seats[0].character).toBeUndefined();
			expect(table.seats[0].shownCharacter).toBeUndefined();

			const commands = await assertCommandTraffic(st.capture);
			expect(commands).toHaveLength(5);
			expect(commands[1].payload).toMatchObject({
				seatNumber: 1,
				character: { id: "alcoholic" },
				shownCharacter: { id: "altruist" },
			});
			expect(commands[2].payload).toMatchObject({
				seatNumber: 2,
				character: { id: "cook" },
			});
			expect(commands[3].payload).toMatchObject({
				seatNumber: 1,
				character: { id: "cook" },
				shownCharacter: { id: "altruist" },
			});
			expect(commands[4].payload).toMatchObject({
				seatNumber: 1,
				character: null,
			});
			expect(st.capture.errors).toEqual([]);

			const files = readdirSync(dataDir).filter((name) =>
				/\.(sqlite|db)$/i.test(name),
			);
			expect(files).toHaveLength(1);
			const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
			try {
				const rows = db
					.prepare(
						"SELECT type, payload_json FROM events ORDER BY seq",
					)
					.all() as unknown as Array<Record<string, unknown>>;
				const events = rows.map((row) => ({
					type: String(row.type),
					payload: JSON.parse(String(row.payload_json)) as Record<
						string,
						unknown
					>,
				}));
				expect(events).toHaveLength(5);
				expect(events.every((event) => event.type === "character.assign")).toBe(
					true,
				);
				expect(events[1].payload).toMatchObject({
					seatNumber: 1,
					officialToken: { id: "alcoholic" },
					shownToken: { id: "altruist" },
				});
				expect(events[2].payload).toMatchObject({
					seatNumber: 2,
					officialToken: { id: "cook" },
				});
				expect(events[3].payload).toMatchObject({
					seatNumber: 1,
					officialToken: { id: "cook" },
					shownToken: { id: "altruist" },
				});
				expect(events[4].payload).toMatchObject({
					seatNumber: 1,
					officialToken: null,
					shownToken: null,
				});
			} finally {
				db.close();
			}
		} finally {
			await context?.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	test("leak check proves players and spectators receive no token data", async ({
		browser,
	}) => {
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

			// Storyteller places tokens, including the own seats of seated players,
			// a set-apart token, a duplicate, a Drifter and an off-pack character.
			const editor = await openEditor(st.page, 1);
			await chooseSlot(editor, "official");
			await pickCharacter(editor, "alcoholic");
			await chooseSlot(editor, "shown");
			await pickCharacter(editor, "altruist");
			await closeEditor(st.page);
			await placeToken(st.page, 2, "cook");
			await placeToken(st.page, 3, "bandit");
			await addOffPackToken(st.page, 4, "Lamplighter", "innocent");
			await placeToken(st.page, 5, "cook");

			const stToken = await readStoredToken(st.page);
			const table = await fetchSessionTable(host, stToken);
			expect(table.seats[0]).toMatchObject({
				character: { id: "alcoholic" },
				shownCharacter: { id: "altruist" },
			});
			expect(table.seats[1]).toMatchObject({
				character: { id: "cook" },
				shownCharacter: { id: "cook" },
			});
			expect(table.seats[2]).toMatchObject({
				character: { id: "bandit", type: "drifter" },
				shownCharacter: { id: "bandit", type: "drifter" },
			});
			expect(table.seats[3].character).toMatchObject({
				name: "Lamplighter",
				type: "innocent",
			});
			expect(table.seats[4]).toMatchObject({
				character: { id: "cook" },
				shownCharacter: { id: "cook" },
			});

			const terms = new Set<string>();
			for (const seat of table.seats) {
				for (const token of [seat.character, seat.shownCharacter]) {
					if (!token) continue;
					terms.add(token.id);
					terms.add(token.name);
				}
			}
			expect([...terms]).toEqual(
				expect.arrayContaining([
					"alcoholic",
					"Alcoholic",
					"altruist",
					"Altruist",
					"cook",
					"Cook",
					"bandit",
					"Bandit",
					"Lamplighter",
				]),
			);
			const lowerTerms = [...terms].map((term) => term.toLowerCase());

			const stText = (await st.page.getByTestId("table").innerText()).toLowerCase();
			for (const term of ["alcoholic", "altruist", "cook", "bandit", "lamplighter"]) {
				expect(stText).toContain(term);
			}

			for (const [index, entry] of [...players, spectator].entries()) {
				const mark = marks[index];
				await expect
					.poll(() => entry.capture.wsFrames.length)
					.toBeGreaterThan(mark);
				await entry.page.waitForTimeout(100);

				const domText = (
					await entry.page.getByTestId("board").innerText()
				).toLowerCase();
				for (const term of lowerTerms) {
					expect(domText, `DOM leaked ${term}`).not.toContain(term);
				}
				const wire = [
					...entry.capture.wsFrames,
					withoutScriptReference(entry.capture.apiBodies),
				].join("\n");
				const lowerWire = wire.toLowerCase();
				for (const term of lowerTerms) {
					expect(lowerWire, `wire leaked ${term}`).not.toContain(term);
				}
				expect(wire).not.toContain('"character"');
				expect(wire).not.toContain('"shownCharacter"');
				expect(wire).not.toContain('"officialToken"');
			}

			// Reloading a player still receives no token data.
			const reloaded = players[0];
			const beforeReload = reloaded.capture.wsFrames.length;
			await reloaded.page.reload();
			await expect(reloaded.page.getByTestId("join-screen")).toBeHidden();
			await expect(reloaded.page.locator('[data-testid="seat"]')).toHaveCount(5);
			await expect
				.poll(() => reloaded.capture.wsFrames.length)
				.toBeGreaterThan(beforeReload);
			await reloaded.page.waitForTimeout(100);
			const reloadedDom = (
				await reloaded.page.getByTestId("board").innerText()
			).toLowerCase();
			for (const term of lowerTerms) {
				expect(reloadedDom, `reloaded DOM leaked ${term}`).not.toContain(term);
			}
			const reloadedWire = [
				...reloaded.capture.wsFrames,
				withoutScriptReference(reloaded.capture.apiBodies),
			].join("\n");
			for (const term of lowerTerms) {
				expect(
					reloadedWire.toLowerCase(),
					`reloaded wire leaked ${term}`,
				).not.toContain(term);
			}
			expect(reloadedWire).not.toContain('"character"');
			expect(reloadedWire).not.toContain('"shownCharacter"');
			expect(reloadedWire).not.toContain('"officialToken"');

			// Public unauthenticated endpoints carry no token data.
			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const res = await fetch(endpoint);
				expect(res.status).toBe(200);
				const raw = (await res.text()).toLowerCase();
				for (const term of lowerTerms) {
					expect(raw, `${endpoint} leaked ${term}`).not.toContain(term);
				}
				expect(raw).not.toContain("showncharacter");
				expect(raw).not.toContain("officialtoken");
			}

			for (const entry of [st, ...players, spectator]) {
				expect(entry.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
