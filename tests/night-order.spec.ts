import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	seatLocator,
} from "./helpers/ui.js";

type PackCharacter = {
	id: string;
	name: string;
	team: string;
	ability: string;
	night?: { first?: number; other?: number };
	instructions?: { first?: string; other?: string };
};

const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

function readPack(): PackCharacter[] {
	return readdirSync(packCharactersDir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map(
			(file) =>
				JSON.parse(
					readFileSync(resolve(packCharactersDir, file), "utf8"),
				) as PackCharacter,
		);
}

function expectedNightOrder(
	type: "first" | "other",
	presentDrifterIds: readonly string[] = [],
): PackCharacter[] {
	return readPack()
		.filter((character) => {
			const instruction = character.instructions?.[type];
			const hasAction =
				typeof instruction === "string" && instruction.trim().length > 0;
			const inPlayDrifter =
				character.team !== "drifter" ||
				presentDrifterIds.includes(character.id);
			return hasAction && inPlayDrifter;
		})
		.sort((a, b) => {
			const diff =
				(a.night?.[type] ?? 0) - (b.night?.[type] ?? 0);
			return diff !== 0 ? diff : a.id.localeCompare(b.id);
		});
}

async function openNightOrder(page: Page): Promise<Locator> {
	await page.keyboard.press("o");
	const nightOrder = page
		.getByTestId("right-panel")
		.getByTestId("night-order");
	await expect(nightOrder).toBeVisible();
	await expect(
		nightOrder
			.locator('[data-testid="night-order-step"][data-character-id]')
			.first(),
	).toBeVisible();
	return nightOrder;
}

async function selectNightOrderTab(
	nightOrder: Locator,
	night: "first" | "other",
): Promise<void> {
	await nightOrder.getByTestId(`night-order-tab-${night}`).click();
	await expect(
		nightOrder.getByTestId(`night-order-tab-${night}`),
	).toHaveAttribute("aria-pressed", "true");
}

async function nightOrderIds(nightOrder: Locator): Promise<string[]> {
	return nightOrder
		.locator('[data-testid="night-order-step"][data-character-id]')
		.evaluateAll((elements) =>
			elements.map(
				(element) => element.getAttribute("data-character-id") ?? "",
			),
		);
}

async function listedNightOrderIds(
	nightOrder: Locator,
	night: "first" | "other",
): Promise<string[]> {
	await selectNightOrderTab(nightOrder, night);
	return nightOrderIds(nightOrder);
}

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
	youAreAwake?: boolean;
	lastWokenSeat?: number;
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

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

async function stepInfo(step: Locator): Promise<{
	characterId: string | null;
	stepId: string | null;
	inPlay: string | null;
	complete: string | null;
	current: string | null;
	text: string;
}> {
	return step.evaluate((element) => ({
		characterId: element.getAttribute("data-character-id"),
		stepId: element.getAttribute("data-step-id"),
		inPlay: element.getAttribute("data-in-play"),
		complete: element.getAttribute("data-complete"),
		current: element.getAttribute("data-current"),
		text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
	}));
}

async function styleOf(step: Locator): Promise<{ color: string; opacity: string }> {
	return step.evaluate((element) => {
		const style = window.getComputedStyle(element);
		return { color: style.color, opacity: style.opacity };
	});
}

test.describe("M1c.1 night order and waking", () => {
	test("night order lists First night and Other nights with true holders, greyed roles, completion markers and current step, and clicking a holder wakes them", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			teoContext = teo.context;
			const spec = await joinSpectatorPage(browser, host);
			specContext = spec.context;

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 3, "toxin-mixer");

			const first = expectedNightOrder("first");
			const other = expectedNightOrder("other");
			expect(first.length).toBeGreaterThan(0);
			expect(other.length).toBeGreaterThan(0);

			const rightPanel = st.page.getByTestId("right-panel");
			const nightOrder = rightPanel.getByTestId("night-order");
			await expect(nightOrder).toBeVisible();
			await expect(
				nightOrder.getByTestId("night-order-tab-first"),
			).toHaveAttribute("aria-pressed", "true");
			await expect(
				nightOrder.getByTestId("night-order-tab-other"),
			).toBeVisible();

			const roleStepsOf = () =>
				nightOrder.locator(
					`[data-testid="night-order-step"][data-character-id]`,
				);

			const allSteps = nightOrder.getByTestId("night-order-step");
			const stepCount = await allSteps.count();
			expect(stepCount).toBeGreaterThan(first.length);
			expect((await stepInfo(allSteps.first())).stepId).toBe("dusk");
			expect((await stepInfo(allSteps.last())).stepId).toBe("dawn");
			const firstStepIds = await allSteps.evaluateAll((elements) =>
				elements.map((element) => element.getAttribute("data-step-id")),
			);
			expect(firstStepIds).toContain("minion-info");
			expect(firstStepIds).toContain("demon-info");

			let roleSteps: Array<{ id: string | null; inPlay?: string | null }> =
				await roleStepsOf().evaluateAll((elements) =>
					elements.map((element) => ({
						id: element.getAttribute("data-character-id"),
						inPlay: element.getAttribute("data-in-play"),
					})),
				);
			expect(roleSteps.map((step) => step.id)).toEqual(
				first.map((character) => character.id),
			);
			for (const step of roleSteps) {
				expect(step.inPlay, String(step.id)).toBe(
					step.id === "clairvoyant" || step.id === "toxin-mixer"
						? "true"
						: "false",
				);
			}

			const clairvoyant = nightOrder.locator(
				'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
			);
			const toxinMixer = nightOrder.locator(
				'[data-testid="night-order-step"][data-character-id="toxin-mixer"]',
			);
			const cook = nightOrder.locator(
				'[data-testid="night-order-step"][data-character-id="cook"]',
			);
			await expect(clairvoyant.getByTestId("night-order-holder")).toHaveText(
				"Ines",
			);
			await expect(
				toxinMixer.getByTestId("night-order-holder"),
			).toHaveText("Teo");
			await expect(cook.getByTestId("night-order-holder")).toHaveCount(0);
			expect((await stepInfo(cook)).inPlay).toBe("false");
			const cookStyle = await styleOf(cook);
			const clairvoyantStyle = await styleOf(clairvoyant);
			expect(
				cookStyle.opacity !== clairvoyantStyle.opacity ||
					cookStyle.color !== clairvoyantStyle.color,
			).toBe(true);
			for (const step of [clairvoyant, toxinMixer, cook]) {
				expect((await stepInfo(step)).complete).toBe("false");
				expect((await stepInfo(step)).current).toBe("false");
				await expect(step.getByTestId("night-order-complete")).toHaveCount(
					0,
				);
			}

			await nightOrder.getByTestId("night-order-tab-other").click();
			await expect(
				nightOrder.getByTestId("night-order-tab-other"),
			).toHaveAttribute("aria-pressed", "true");
			roleSteps = await roleStepsOf().evaluateAll((elements) =>
				elements.map((element) => ({
					id: element.getAttribute("data-character-id"),
				})),
			);
			expect(roleSteps.map((step) => step.id)).toEqual(
				other.map((character) => character.id),
			);
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="cook"]',
				),
			).toHaveCount(0);
			const otherDevil = nightOrder.locator(
				'[data-testid="night-order-step"][data-character-id="devil"]',
			);
			expect((await stepInfo(otherDevil)).inPlay).toBe("false");
			const otherSteps = nightOrder.getByTestId("night-order-step");
			expect((await stepInfo(otherSteps.first())).stepId).toBe("dusk");
			expect((await stepInfo(otherSteps.last())).stepId).toBe("dawn");
			expect(
				await otherSteps.evaluateAll((elements) =>
					elements.some(
						(element) =>
							element.getAttribute("data-step-id") !== null &&
							element.getAttribute("data-step-id") !== "dusk" &&
							element.getAttribute("data-step-id") !== "dawn",
					),
				),
			).toBe(false);

			await nightOrder.getByTestId("night-order-tab-first").click();
			await clairvoyant.getByTestId("night-order-holder").click();
			await expect(
				seatLocator(st.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(player.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(
				seatLocator(st.page, 3).getByTestId("awake-eye"),
			).toHaveCount(0);
			await expect(st.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(
				player.page.locator('[data-testid="awake-eye"]'),
			).toHaveCount(0);
			await expect(
				spec.page.locator('[data-testid="awake-eye"]'),
			).toHaveCount(0);
			await expect(spec.page.getByTestId("woke-banner")).toHaveCount(0);

			expect((await stepInfo(clairvoyant)).complete).toBe("true");
			expect((await stepInfo(clairvoyant)).current).toBe("true");
			await expect(
				clairvoyant.getByTestId("night-order-complete"),
			).toBeVisible();
			await expect(
				clairvoyant.getByTestId("night-order-holder"),
			).toContainText(/with Rae/i);
			expect((await stepInfo(toxinMixer)).complete).toBe("false");
			expect((await stepInfo(toxinMixer)).current).toBe("false");

			// Waking out of order works; the night order is a reference.
			await expect(teo.page.getByTestId("woke-banner")).toHaveCount(0);
			await toxinMixer.getByTestId("night-order-holder").click();
			await expect(
				seatLocator(st.page, 3).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(teo.page.getByTestId("woke-banner")).toHaveCount(0);
			expect((await stepInfo(toxinMixer)).complete).toBe("true");
			expect((await stepInfo(toxinMixer)).current).toBe("true");
			expect((await stepInfo(clairvoyant)).complete).toBe("true");
			expect((await stepInfo(clairvoyant)).current).toBe("false");
			await expect(
				nightOrder.getByTestId("night-order-complete"),
			).toHaveCount(2);

			const wakeCommands = ackedCommands(st.capture, "seat.wake");
			expect(wakeCommands.map((command) => command.payload)).toMatchObject([
				{ seatNumbers: [1] },
				{ seatNumbers: [3] },
			]);
			for (const command of wakeCommands) {
				expect(JSON.stringify(command.payload)).not.toMatch(
					/cause|kill|execute/i,
				);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await teoContext?.close();
			await specContext?.close();
			await host.stop();
		}
	});

	test("the seat menu Wake wakes a dead player and an alive player, and multiple seats can be awake at once", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			teoContext = teo.context;
			const spec = await joinSpectatorPage(browser, host);
			specContext = spec.context;

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 3, "toxin-mixer");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			let menu = await openSeatMenu(st.page, 1);
			await expect(menu.getByTestId("menu-wake")).toBeEnabled();
			await menu.getByTestId("menu-kill").click();
			await expect(menu).toHaveCount(0);
			await expect(
				seatLocator(st.page, 1).getByTestId("shroud"),
			).toBeVisible();
			await expect(
				seatLocator(teo.page, 1).getByTestId("shroud"),
			).toBeVisible();

			menu = await openSeatMenu(st.page, 1);
			await expect(menu.getByTestId("menu-wake")).toBeEnabled();
			await menu.getByTestId("menu-wake").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(
				seatLocator(st.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(player.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(teo.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(
				teo.page.locator('[data-testid="awake-eye"]'),
			).toHaveCount(0);

			menu = await openSeatMenu(st.page, 3);
			await menu.getByTestId("menu-wake").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(
				seatLocator(st.page, 3).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(
				seatLocator(st.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(teo.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(player.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(
				spec.page.locator('[data-testid="awake-eye"]'),
			).toHaveCount(0);
			await expect(spec.page.getByTestId("woke-banner")).toHaveCount(0);
			expect(
				(await spec.page.getByTestId("board").innerText()).toLowerCase(),
			).not.toMatch(/awake|woke/);

			const wakeCommands = ackedCommands(st.capture, "seat.wake");
			expect(wakeCommands.map((command) => command.payload)).toMatchObject([
				{ seatNumbers: [1] },
				{ seatNumbers: [3] },
			]);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await teoContext?.close();
			await specContext?.close();
			await host.stop();
		}
	});

	test("leak check: players, non-grimoire spectators and public state never learn who is awake", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			teoContext = teo.context;
			const spec = await joinSpectatorPage(browser, host);
			specContext = spec.context;

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 3, "toxin-mixer");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await st.page.waitForTimeout(100);

			const stMark = st.capture.wsFrames.length;
			const inesMark = player.capture.wsFrames.length;
			const teoMark = teo.capture.wsFrames.length;
			const specMark = spec.capture.wsFrames.length;

			const menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-wake").click();
			await expect(
				seatLocator(st.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(player.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(stMark);
			await expect
				.poll(() => player.capture.wsFrames.length)
				.toBeGreaterThan(inesMark);
			await expect
				.poll(() => teo.capture.wsFrames.length)
				.toBeGreaterThan(teoMark);
			await expect
				.poll(() => spec.capture.wsFrames.length)
				.toBeGreaterThan(specMark);

			const stFrames = st.capture.wsFrames.slice(stMark).join("\n");
			expect(stFrames).toContain('"awake":true');
			expect(stFrames).toContain('"wokenBy":"Rae"');
			const stViews = viewFrames(st.capture, stMark);
			expect(
				stViews.some((view) =>
					view.seats?.some(
						(seat) => seat.seatNumber === 1 && seat.awake === true,
					),
				),
			).toBe(true);

			const inesViews = viewFrames(player.capture, inesMark);
			expect(inesViews.some((view) => view.youAreAwake === true)).toBe(true);
			for (const view of inesViews) {
				expect(view.lastWokenSeat).toBeUndefined();
				for (const seat of view.seats ?? []) {
					expect(Object.hasOwn(seat, "awake")).toBe(false);
					expect(Object.hasOwn(seat, "wokenBy")).toBe(false);
				}
			}
			const inesFrames = player.capture.wsFrames.slice(inesMark).join("\n");
			expect(inesFrames).not.toContain('"wokenBy"');
			expect(inesFrames).not.toContain('"lastWokenSeat"');
			expect(inesFrames).not.toMatch(/"awake"\s*:/);

			const teoFrames = teo.capture.wsFrames.slice(teoMark).join("\n");
			expect(teoFrames).not.toMatch(/awake|woke|woken/i);
			const specFrames = spec.capture.wsFrames.slice(specMark).join("\n");
			expect(specFrames).not.toMatch(/awake|woke|woken/i);

			await expect(teo.page.getByTestId("woke-banner")).toHaveCount(0);
			await expect(spec.page.getByTestId("woke-banner")).toHaveCount(0);
			expect(
				(await teo.page.getByTestId("board").innerText()).toLowerCase(),
			).not.toMatch(/awake|woke/);
			expect(
				(await spec.page.getByTestId("board").innerText()).toLowerCase(),
			).not.toMatch(/awake|woke/);
			await expect(st.page.getByTestId("woke-banner")).toHaveCount(0);

			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const body = await (await fetch(endpoint)).text();
				expect(body.toLowerCase()).not.toMatch(/awake|woke|woken/);
			}
			const teoToken = await readStoredToken(teo.page);
			const teoSession = await (
				await fetch(`${host.url}/api/tables/${host.tableId}/session`, {
					headers: { Authorization: `Bearer ${teoToken}` },
				})
			).text();
			expect(teoSession.toLowerCase()).not.toMatch(/awake|woke|woken/);
			const inesToken = await readStoredToken(player.page);
			const inesSessionResponse = await fetch(
				`${host.url}/api/tables/${host.tableId}/session`,
				{ headers: { Authorization: `Bearer ${inesToken}` } },
			);
			const inesBody = (await inesSessionResponse.json()) as {
				table?: {
					youAreAwake?: boolean;
					seats?: Array<Record<string, unknown>>;
				};
			};
			expect(inesBody.table?.youAreAwake).toBe(true);
			for (const seat of inesBody.table?.seats ?? []) {
				expect(Object.hasOwn(seat, "awake")).toBe(false);
				expect(Object.hasOwn(seat, "wokenBy")).toBe(false);
			}
			const inesSessionText = JSON.stringify(inesBody);
			expect(inesSessionText).not.toContain('"wokenBy"');
			expect(inesSessionText).not.toContain('"lastWokenSeat"');
			expect(inesSessionText).not.toMatch(/"awake"\s*:/);

			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await teoContext?.close();
			await specContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`storyteller night view with the night order and a woken seat at ${viewport.name} width has a visual baseline`, async ({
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
					width: viewport.width,
					height: viewport.height,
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
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);

				let menu = await openSeatMenu(page, 1);
				await menu.getByTestId("menu-wake").click();
				await expect(
					seatLocator(page, 1).getByTestId("awake-eye"),
				).toBeVisible();
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				if (viewport.name === "desktop") {
					const nightOrder = page
						.getByTestId("right-panel")
						.getByTestId("night-order");
					await expect(nightOrder).toBeVisible();
					await expect(
						nightOrder.getByTestId("night-order-tab-other"),
					).toHaveAttribute("aria-pressed", "true");
					const clairvoyant = nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
					);
					await expect(
						clairvoyant.getByTestId("night-order-complete"),
					).toBeVisible();
					expect((await stepInfo(clairvoyant)).current).toBe("true");
				}

				menu = await openSeatMenu(page, 1);
				await expect(menu.getByTestId("menu-wake")).toBeEnabled();
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`storyteller-${viewport.name}.png`,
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
	test("a player sees the same instruction under a character in the Night order as the storyteller does, on both night tabs", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);

			const stOrder = await openNightOrder(st.page);
			const playerOrder = await openNightOrder(player.page);
			for (const night of ["first", "other"] as const) {
				const expected = expectedNightOrder(night);
				expect(expected.length).toBeGreaterThan(0);
				await selectNightOrderTab(stOrder, night);
				await selectNightOrderTab(playerOrder, night);
				for (const character of expected) {
					const instruction = character.instructions?.[night] ?? "";
					const step = (order: Locator) =>
						order.locator(
							`[data-testid="night-order-step"][data-character-id="${character.id}"]`,
						);
					await expect(
						step(stOrder).getByTestId("night-order-instruction"),
						`${character.id} storyteller ${night} instruction`,
					).toHaveText(instruction);
					await expect(
						step(playerOrder).getByTestId("night-order-instruction"),
						`${character.id} player ${night} instruction`,
					).toHaveText(instruction);
				}
				await expect(
					stOrder.getByTestId("night-order-instruction"),
				).toHaveCount(expected.length);
				await expect(
					playerOrder.getByTestId("night-order-instruction"),
				).toHaveCount(expected.length);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a spectator sees the same instruction under a character in the Night order as the storyteller does, on both night tabs", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const spec = await joinSpectatorPage(browser, host);
			contexts.push(spec.context);

			const stOrder = await openNightOrder(st.page);
			const specOrder = await openNightOrder(spec.page);
			for (const night of ["first", "other"] as const) {
				const expected = expectedNightOrder(night);
				expect(expected.length).toBeGreaterThan(0);
				await selectNightOrderTab(stOrder, night);
				await selectNightOrderTab(specOrder, night);
				for (const character of expected) {
					const instruction = character.instructions?.[night] ?? "";
					const step = (order: Locator) =>
						order.locator(
							`[data-testid="night-order-step"][data-character-id="${character.id}"]`,
						);
					await expect(
						step(stOrder).getByTestId("night-order-instruction"),
						`${character.id} storyteller ${night} instruction`,
					).toHaveText(instruction);
					await expect(
						step(specOrder).getByTestId("night-order-instruction"),
						`${character.id} spectator ${night} instruction`,
					).toHaveText(instruction);
				}
				await expect(
					stOrder.getByTestId("night-order-instruction"),
				).toHaveCount(expected.length);
				await expect(
					specOrder.getByTestId("night-order-instruction"),
				).toHaveCount(expected.length);
			}
			expect(st.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a character with no action on the selected night is still not listed for players or spectators", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			const spec = await joinSpectatorPage(browser, host);
			contexts.push(spec.context);
			await placeToken(st.page, 1, "friar");
			for (const [role, page] of [
				["storyteller", st.page],
				["player", player.page],
				["spectator", spec.page],
			] as const) {
				const nightOrder = await openNightOrder(page);
				await selectNightOrderTab(nightOrder, "first");
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="friar"]',
					),
					`${role} first-night list`,
				).toHaveCount(0);
				await selectNightOrderTab(nightOrder, "other");
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="friar"]',
					),
					`${role} other-nights list`,
				).toHaveCount(1);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a character with an action only on the first night is present on the first night and absent from the other nights", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			const spec = await joinSpectatorPage(browser, host);
			contexts.push(spec.context);
			await placeToken(st.page, 1, "cook");
			for (const page of [st.page, player.page, spec.page]) {
				const nightOrder = await openNightOrder(page);
				await selectNightOrderTab(nightOrder, "first");
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="cook"]',
					),
				).toHaveCount(1);
				await selectNightOrderTab(nightOrder, "other");
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="cook"]',
					),
				).toHaveCount(0);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a character with no night action on either night, the Swordsman, never appears", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			await placeToken(st.page, 1, "swordsman");
			for (const page of [st.page, player.page]) {
				const nightOrder = await openNightOrder(page);
				for (const night of ["first", "other"] as const) {
					await selectNightOrderTab(nightOrder, night);
					await expect(
						nightOrder.locator(
							'[data-testid="night-order-step"][data-character-id="swordsman"]',
						),
					).toHaveCount(0);
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("every character in the pack is listed on a night if and only if it has an instruction for that night, except Drifters who are listed only when in play", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			const pack = readPack();
			for (const night of ["first", "other"] as const) {
				const expected = expectedNightOrder(night).map(
					(character) => character.id,
				);
				for (const entry of [st, player]) {
					const nightOrder = await openNightOrder(entry.page);
					expect(
						await listedNightOrderIds(nightOrder, night),
						`${entry === st ? "storyteller" : "player"} ${night} list`,
					).toEqual(expected);
					for (const character of pack) {
						const instruction = character.instructions?.[night];
						const hasInstruction =
							typeof instruction === "string" &&
							instruction.trim().length > 0;
						await expect(
							nightOrder.locator(
								`[data-testid="night-order-step"][data-character-id="${character.id}"]`,
							),
							`${character.id} ${night}`,
						).toHaveCount(
							character.team === "drifter"
								? 0
								: hasInstruction
									? 1
									: 0,
						);
					}
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("each Night order name is coloured by its character type for every role on both night tabs", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			const spec = await joinSpectatorPage(browser, host);
			contexts.push(spec.context);
			await placeToken(st.page, 2, "bandit");
			await st.page.keyboard.press("5");
			const setup = st.page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			await setup.getByTestId("distribute-characters").click();
			await st.page.keyboard.press("Escape");
			await expect(setup).toHaveCount(0);

			const BLUE = "rgb(110, 168, 255)";
			const LIGHT_BLUE = "rgb(168, 220, 255)";
			const RED = "rgb(255, 107, 122)";
			const expectedByNight = {
				first: [
					{ id: "clairvoyant", color: BLUE },
					{ id: "majordomo", color: LIGHT_BLUE },
					{ id: "toxin-mixer", color: RED },
				],
				other: [
					{ id: "clairvoyant", color: BLUE },
					{ id: "majordomo", color: LIGHT_BLUE },
					{ id: "toxin-mixer", color: RED },
					{ id: "devil", color: RED },
				],
			} as const;

			for (const [role, entry] of [
				["storyteller", st],
				["player", player],
				["spectator", spec],
			] as const) {
				const nightOrder = await openNightOrder(entry.page);
				for (const night of ["first", "other"] as const) {
					await selectNightOrderTab(nightOrder, night);
					for (const { id, color } of expectedByNight[night]) {
						const roleName = nightOrder.locator(
							`[data-testid="night-order-step"][data-character-id="${id}"] .night-order-role`,
						);
						await expect(roleName, `${role} ${night} ${id}`).toBeVisible();
						await expect(roleName, `${role} ${night} ${id}`).toHaveCSS(
							"color",
							color,
						);
					}
					const drifterName = nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id="bandit"] .night-order-role',
					);
					await expect(
						drifterName,
						`${role} ${night} drifter name`,
					).toBeVisible();
					const drifterStyle = await drifterName.evaluate((element) => {
						const style = window.getComputedStyle(element);
						return {
							color: style.color,
							backgroundImage: style.backgroundImage,
						};
					});
					const drifterColours = `${drifterStyle.color} ${drifterStyle.backgroundImage}`;
					expect(
						drifterColours,
						`${role} ${night} drifter split blue and red`,
					).toContain(BLUE);
					expect(
						drifterColours,
						`${role} ${night} drifter split blue and red`,
					).toContain(RED);
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the night order shows the list matching the current night", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(player.context);
			await st.page.keyboard.press("n");
			await expect(
				st.page.getByTestId("phase-indicator"),
			).toHaveAttribute("data-phase", "night");
			for (const entry of [st, player]) {
				const nightOrder = await openNightOrder(entry.page);
				await expect(
					nightOrder.getByTestId("night-order-tab-first"),
				).toHaveAttribute("aria-pressed", "true");
				expect(await nightOrderIds(nightOrder)).toEqual(
					expectedNightOrder("first").map((character) => character.id),
				);
			}
			await st.page.keyboard.press("n");
			await expect(
				st.page.getByTestId("phase-indicator"),
			).toHaveAttribute("data-phase", "day");
			await st.page.keyboard.press("n");
			await expect(
				st.page.getByTestId("phase-indicator"),
			).toHaveAttribute("data-phase", "night");
			for (const entry of [st, player]) {
				await expect
					.poll(async () =>
						nightOrderIds(
							entry.page
								.getByTestId("right-panel")
								.getByTestId("night-order"),
						),
					)
					.toEqual(
						expectedNightOrder("other").map((character) => character.id),
					);
				await expect(
					entry.page
						.getByTestId("right-panel")
						.getByTestId("night-order")
						.getByTestId("night-order-tab-other"),
				).toHaveAttribute("aria-pressed", "true");
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player's guessed names follow the character's night list", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			for (const [name, seat] of [
				["Juno", 2],
				["Bram", 3],
				["Odile", 4],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seat);
			}
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const nightOrder = await openNightOrder(ines.page);
			const picker = ines.page.getByTestId("guess-picker");
			for (const [seat, characterId] of [
				[2, "cook"],
				[3, "friar"],
				[4, "swordsman"],
			] as const) {
				await seatLocator(ines.page, seat).getByTestId("guess-token").click();
				await expect(picker).toBeVisible();
				await picker
					.locator(
						`[data-testid="character-option"][data-character-id="${characterId}"]`,
					)
					.click();
				await expect(picker).toHaveCount(0);
			}
			await selectNightOrderTab(nightOrder, "first");
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="cook"] [data-testid="night-order-guess"]',
				),
			).toHaveText(["Juno"]);
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="friar"]',
				),
			).toHaveCount(0);
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="swordsman"]',
				),
			).toHaveCount(0);
			await expect(nightOrder.getByTestId("night-order-guess")).toHaveText([
				"Juno",
			]);
			const firstText = await nightOrder.innerText();
			expect(firstText).not.toContain("Bram");
			expect(firstText).not.toContain("Odile");
			await selectNightOrderTab(nightOrder, "other");
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="friar"] [data-testid="night-order-guess"]',
				),
			).toHaveText(["Bram"]);
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="cook"]',
				),
			).toHaveCount(0);
			await expect(
				nightOrder.locator(
					'[data-testid="night-order-step"][data-character-id="swordsman"]',
				),
			).toHaveCount(0);
			await expect(nightOrder.getByTestId("night-order-guess")).toHaveText([
				"Bram",
			]);
			const otherText = await nightOrder.innerText();
			expect(otherText).not.toContain("Juno");
			expect(otherText).not.toContain("Odile");
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

});
