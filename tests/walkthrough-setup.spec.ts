import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

type Token = {
	id: string;
	name: string;
	type: string;
};

type Viewer = {
	token: string;
	role: "storyteller" | "player" | "spectator";
	name: string;
	seatNumber: number | null;
};

type ScenarioMeta = {
	name: string;
	scriptName: string;
	tableId: string;
	viewers: Viewer[];
	setup?: {
		bag: Token[];
		bluffs: Token[];
		counts: Record<string, number>;
		distributed: boolean;
	};
};

type SessionSeat = {
	seatNumber: number;
	character?: Token;
	shownCharacter?: Token;
	reminders?: Array<{
		id: string;
		kind: string;
		text: string;
		sourceCharacterId?: string;
	}>;
};

const TOKENS = {
	clairvoyant: { id: "clairvoyant", name: "Clairvoyant", type: "innocent" },
	devil: { id: "devil", name: "Devil", type: "boss-monster" },
	alcoholic: { id: "alcoholic", name: "Alcoholic", type: "stranger" },
	altruist: { id: "altruist", name: "Altruist", type: "innocent" },
	aristocrat: { id: "aristocrat", name: "Aristocrat", type: "henchman" },
	introvert: { id: "introvert", name: "Introvert", type: "stranger" },
	cook: { id: "cook", name: "Cook", type: "innocent" },
	friar: { id: "friar", name: "Friar", type: "innocent" },
	hero: { id: "hero", name: "Hero", type: "innocent" },
	bookkeeper: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
	swordsman: { id: "swordsman", name: "Swordsman", type: "innocent" },
};

const EXPECTED_SETUP = {
	bag: [
		TOKENS.clairvoyant,
		TOKENS.devil,
		TOKENS.altruist,
		TOKENS.aristocrat,
		TOKENS.introvert,
		TOKENS.cook,
		TOKENS.friar,
	],
	bluffs: [TOKENS.hero, TOKENS.bookkeeper, TOKENS.swordsman],
	counts: { innocent: 3, stranger: 2, henchman: 1, "boss-monster": 1 },
	distributed: true,
};

const EXPECTED_SEATS = [
	{ seatNumber: 1, player: "Ana", official: "Clairvoyant" },
	{ seatNumber: 2, player: "Ben", official: "Devil" },
	{ seatNumber: 3, player: "Cara", official: "Alcoholic" },
	{ seatNumber: 4, player: "Dev", official: "Aristocrat" },
	{ seatNumber: 5, player: "Eli", official: "Introvert" },
	{ seatNumber: 6, player: "Fay", official: "Cook" },
	{ seatNumber: 7, player: "Gus", official: "Friar" },
] as const;

async function startScenarioHost(): Promise<{
	host: RunningHost;
	meta: ScenarioMeta;
}> {
	const scenarioFile = resolve(root, "scenarios/walkthrough-setup.json");
	const host = await startHost({ extraArgs: ["--scenario", scenarioFile] });
	const res = await fetch(`${host.url}/api/dev/scenario`);
	expect(res.status).toBe(200);
	const meta = (await res.json()) as ScenarioMeta;
	return { host, meta };
}

async function openViewerPage(
	browser: Browser,
	host: RunningHost,
	meta: ScenarioMeta,
	viewer: Viewer,
	viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	await page.goto(
		`${host.url}/t/${meta.tableId}?scenario=1#token=${encodeURIComponent(viewer.token)}`,
	);
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, errors };
}

async function fetchSessionTable(
	host: RunningHost,
	meta: ScenarioMeta,
	token: string,
): Promise<SessionSeat[]> {
	const res = await fetch(
		`${host.url}/api/tables/${meta.tableId}/session`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	expect(res.status).toBe(200);
	const body = (await res.json()) as { table: { seats: SessionSeat[] } };
	return body.table.seats;
}

test.describe("M1a.6 walkthrough setup", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	const variants = [
		{ name: "desktop", width: 1440, height: 900, phone: false },
		{ name: "phone", width: 390, height: 844, phone: true },
	] as const;

	test("walkthrough-setup scenario lays out the setup by hand and corrects a placement with undo", async ({
		browser,
	}) => {
		const { host, meta } = await startScenarioHost();
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			expect(meta.name).toBe("Thornfield");
			expect(meta.scriptName).toBe("Issues Arising");
			expect(meta.setup).toEqual(EXPECTED_SETUP);
			expect(meta.viewers).toHaveLength(9);

			const storytellers = meta.viewers.filter(
				(viewer) => viewer.role === "storyteller",
			);
			expect(storytellers.map((viewer) => viewer.name)).toEqual([
				"Rae",
				"Quinn",
			]);
			const storyteller = storytellers.find((viewer) => viewer.name === "Rae");
			expect(storyteller).toBeDefined();
			if (!storyteller) return;
			expect(storyteller.name).toBe("Rae");
			for (const expected of EXPECTED_SEATS) {
				const player = meta.viewers.find(
					(viewer) =>
						viewer.role === "player" &&
						viewer.seatNumber === expected.seatNumber,
				);
				expect(player?.name).toBe(expected.player);
			}

			const st = await openViewerPage(browser, host, meta, storyteller, {
				width: 1440,
				height: 900,
			});
			stContext = st.context;
			const page = st.page;
			await expect(page.getByTestId("seat")).toHaveCount(7);

			for (const expected of EXPECTED_SEATS) {
				const seat = seatLocator(page, expected.seatNumber);
				await expect(seat).toHaveAttribute("data-occupied", "true");
				await expect(seat).toContainText(expected.player);
				await expect(seat.getByTestId("token-official")).toHaveText(
					expected.official,
				);
				if (expected.seatNumber === 3) {
					await expect(seat.getByTestId("token-shown")).toHaveText("Altruist");
				} else {
					await expect(seat.getByTestId("token-shown")).toHaveCount(0);
				}
			}

			const seat3 = seatLocator(page, 3);
			const seat7 = seatLocator(page, 7);
			await expect(seat3.getByTestId("token-official")).toHaveText(
				"Alcoholic",
			);
			await expect(seat3.getByTestId("token-shown")).toHaveText("Altruist");
			await expect(page.getByTestId("reminder-count-badge")).toHaveCount(2);
			await expect(seat3.getByTestId("reminder-count-badge")).toHaveText("1");
			await expect(seat7.getByTestId("reminder-count-badge")).toHaveText("1");

			await seat3.hover();
			await expect(
				seat3.locator(
					'[data-testid="reminder-chip"][data-reminder-text="Is The Alcoholic"]',
				),
			).toBeVisible();
			await seat7.hover();
			await expect(
				seat7.locator(
					'[data-testid="reminder-chip"][data-reminder-text="Red Herring"]',
				),
			).toBeVisible();

			// Wrongly place a character on Gus, then correct it with Undo.
			await clickSeatTile(page, 7);
			const menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-change-character").click();
			const editor = page.getByTestId("token-editor");
			await expect(editor).toBeVisible();
			await expect(editor).toHaveAttribute("data-seat", "7");
			await editor
				.locator(
					'[data-testid="character-option"][data-character-id="hero"]',
				)
				.click();
			await editor.getByTestId("close-token-editor").click();
			await expect(seat7.getByTestId("token-official")).toHaveText("Hero");

			const undo = page.getByTestId("undo-button");
			await expect(undo).toBeVisible();
			await expect(undo).toContainText(/undo/i);
			await undo.click();
			const confirm = page.getByTestId("undo-confirm");
			await expect(confirm).toBeVisible();
			await expect(confirm).toContainText("Rae");
			await page.getByTestId("cancel-undo").click();
			await expect(confirm).toBeHidden();
			await expect(seat7.getByTestId("token-official")).toHaveText("Hero");

			await undo.click();
			await expect(confirm).toBeVisible();
			await expect(confirm).toContainText("Rae");
			await page.getByTestId("confirm-undo").click();
			await expect(confirm).toBeHidden();
			await expect(seat7.getByTestId("token-official")).toHaveText("Friar");

			const seats = await fetchSessionTable(
				host,
				meta,
				storyteller.token,
			);
			expect(
				seats.find((seat) => seat.seatNumber === 7)?.character,
			).toEqual(TOKENS.friar);
			expect(
				seats.find((seat) => seat.seatNumber === 7)?.shownCharacter,
			).toEqual(TOKENS.friar);
			expect(
				seats.find((seat) => seat.seatNumber === 3)?.character,
			).toEqual(TOKENS.alcoholic);
			expect(
				seats.find((seat) => seat.seatNumber === 3)?.shownCharacter,
			).toEqual(TOKENS.altruist);
			expect(
				seats.find((seat) => seat.seatNumber === 3)?.reminders,
			).toMatchObject([
				{
					kind: "global",
					text: "Is The Alcoholic",
					sourceCharacterId: "alcoholic",
				},
			]);
			expect(
				seats.find((seat) => seat.seatNumber === 7)?.reminders,
			).toMatchObject([
				{
					kind: "character",
					text: "Red Herring",
					sourceCharacterId: "clairvoyant",
				},
			]);

			const cara = meta.viewers.find(
				(viewer) => viewer.role === "player" && viewer.name === "Cara",
			);
			expect(cara).toBeDefined();
			if (!cara) return;
			const player = await openViewerPage(browser, host, meta, cara, {
				width: 1440,
				height: 900,
			});
			playerContext = player.context;
			await expect(player.page.getByTestId("undo-button")).toHaveCount(0);
			const boardText = await player.page.getByTestId("board").innerText();
			for (const hidden of [
				"Alcoholic",
				"Altruist",
				"Clairvoyant",
				"Devil",
				"Aristocrat",
				"Introvert",
				"Cook",
				"Friar",
				"Red Herring",
				"Is The Alcoholic",
			]) {
				expect(boardText).not.toContain(hidden);
			}

			expect(st.errors).toEqual([]);
			expect(player.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});

	for (const viewport of variants) {
		test(`storyteller walkthrough-setup view at ${viewport.name} width`, async ({
			browser,
		}) => {
			const { host, meta } = await startScenarioHost();
			let context: BrowserContext | null = null;
			try {
				const storyteller = meta.viewers.find(
					(viewer) => viewer.role === "storyteller",
				);
				expect(storyteller).toBeDefined();
				if (!storyteller) return;
				const st = await openViewerPage(browser, host, meta, storyteller, {
					width: viewport.width,
					height: viewport.height,
				});
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(7);
				await expect(
					seatLocator(page, 3).getByTestId("token-official"),
				).toHaveText("Alcoholic");
				await expect(
					seatLocator(page, 3).getByTestId("token-shown"),
				).toHaveText("Altruist");
				await expect(
					seatLocator(page, 7).getByTestId("token-official"),
				).toHaveText("Friar");
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`walkthrough-setup-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixelRatio: 0.06,
					},
				);
				expect(st.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}
});
