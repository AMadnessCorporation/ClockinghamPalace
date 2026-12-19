import { execFileSync } from "node:child_process";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

type CapturedTraffic = {
	sent: string[];
	received: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = { sent: [], received: [], errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framesent", (frame) => capture.sent.push(String(frame.payload)));
		ws.on("framereceived", (frame) =>
			capture.received.push(String(frame.payload)),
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
	from = 0,
): Array<Record<string, unknown>> {
	return capture.sent
		.slice(from)
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command",
		);
}

async function waitForNextEvent(
	capture: CapturedTraffic,
	from: number,
): Promise<void> {
	await expect
		.poll(() =>
			capture.received
				.slice(from)
				.map(parseMessage)
				.some((message) => message?.type === "event"),
		)
		.toBe(true);
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	options: { viewport?: { width: number; height: number } } = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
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

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	viewport: { width: number; height: number } = { width: 1440, height: 900 },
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
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

async function joinSpectatorPage(
	browser: Browser,
	host: RunningHost,
	name: string,
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /watch as spectator/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture };
}

async function apiJoin(
	host: RunningHost,
	name: string,
	role: "storyteller" | "player" | "spectator",
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			name,
			role,
			...(role === "storyteller" ? { hostToken: host.hostToken } : {}),
		}),
	});
	expect(res.ok).toBe(true);
	const joined = (await res.json()) as { token: string };
	return joined.token;
}

async function joinPlayerViaApi(
	host: RunningHost,
	name: string,
	seatNumber?: number,
): Promise<string> {
	const token = await apiJoin(host, name, "player");
	if (seatNumber !== undefined) {
		const claimRes = await fetch(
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
		expect(claimRes.ok).toBe(true);
	}
	return token;
}

async function apiClaim(
	host: RunningHost,
	token: string,
	seatNumber: number,
): Promise<Response> {
	return fetch(`${host.url}/api/tables/${host.tableId}/seats/claim`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ seatNumber }),
	});
}

async function apiAssign(
	host: RunningHost,
	token: string,
	body: {
		seatNumber: number;
		character: Record<string, unknown>;
		shownCharacter?: Record<string, unknown>;
	},
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/character`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify(body),
		},
	);
	expect(res.ok).toBe(true);
}

async function runWsCommand(
	page: Page,
	host: RunningHost,
	token: string,
	command: {
		command: string;
		payload?: Record<string, unknown>;
		clientMessageId: string;
	},
): Promise<Record<string, unknown>[]> {
	return page.evaluate(
		async ({ tableId, token, command }) => {
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(
				`${proto}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`,
			);
			const received: Record<string, unknown>[] = [];
			return await new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("WebSocket command timed out"));
				}, 5000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ type: "auth", token }));
				});
				ws.addEventListener("message", (event) => {
					const message = JSON.parse(String(event.data)) as Record<
						string,
						unknown
					>;
					received.push(message);
					if (message.type === "welcome") {
						ws.send(JSON.stringify({ type: "command", ...command }));
					} else if (
						(message.type === "ack" || message.type === "reject") &&
						message.clientMessageId === command.clientMessageId
					) {
						clearTimeout(timer);
						ws.close();
						resolve(received);
					}
				});
				ws.addEventListener("error", () => {
					clearTimeout(timer);
					reject(new Error("WebSocket command failed"));
				});
			});
		},
		{ tableId: host.tableId, token, command },
	);
}

function setupScreen(page: Page): Locator {
	return page.getByTestId("setup-screen");
}

function setupSeatRow(page: Page, seatNumber: number): Locator {
	return setupScreen(page).locator(
		`[data-testid="setup-seat-row"][data-seat="${seatNumber}"]`,
	);
}

function officialSelect(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId(
		"setup-seat-official-select",
	);
}

function shownSelect(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId("setup-seat-shown-select");
}

async function openSetup(page: Page): Promise<Locator> {
	await page.keyboard.press("5");
	const setup = setupScreen(page);
	await expect(setup).toBeVisible();
	await expect(setup).toHaveAttribute("data-step", "characters");
	await expect(setup.getByTestId("setup-character").first()).toBeVisible();
	return setup;
}

async function openSeatEditor(page: Page): Promise<Locator> {
	await page.keyboard.press("1");
	const setup = setupScreen(page);
	await expect(setup).toBeVisible();
	await expect(setup).toHaveAttribute("data-step", "seats");
	const editor = setup.getByTestId("seat-editor");
	await expect(editor).toBeVisible();
	return editor;
}

test.describe("M1b.3 distribution", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("Distribute characters locks seating, each player sees and acknowledges only their own Shown token, and leak checks pass before and after", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 2);
			teoContext = teo.context;
			await joinPlayerViaApi(host, "Juno", 3);
			const spectator = await joinSpectatorPage(browser, host, "Sora");
			specContext = spectator.context;

			const setup = await openSetup(st.page);
			await officialSelect(st.page, 1).selectOption("alcoholic");
			await shownSelect(st.page, 1).selectOption("altruist");
			await expect(
				setupSeatRow(st.page, 1).getByTestId("setup-seat-official"),
			).toHaveAttribute("data-character-id", "alcoholic");
			await expect(
				setupSeatRow(st.page, 1).getByTestId("setup-seat-shown"),
			).toHaveAttribute("data-character-id", "altruist");
			await officialSelect(st.page, 2).selectOption("cook");
			await officialSelect(st.page, 3).selectOption("devil");
			await expect(
				setupSeatRow(st.page, 3).getByTestId("setup-seat-official"),
			).toHaveAttribute("data-character-id", "devil");

			// Before Distribute: no token data in any player's DOM or wire traffic.
			const hiddenNames = ["Alcoholic", "Altruist", "Cook", "Devil"];
			for (const entry of [ines, teo, spectator]) {
				const domText = await entry.page.getByTestId("table").innerText();
				for (const term of hiddenNames) {
					expect(domText, `before distribute DOM leaked ${term}`).not.toContain(
						term,
					);
				}
				const wire = [
					...entry.capture.received,
					...entry.capture.sent,
				].join("\n");
				for (const term of [
					...hiddenNames,
					"officialToken",
					"shownCharacter",
					'"character"',
					'"bag"',
					"bluffs",
				]) {
					expect(wire, `before distribute wire leaked ${term}`).not.toContain(
						term,
					);
				}
			}

			// The storyteller has an explicit Distribute characters button.
			const distribute = setup.getByTestId("distribute-characters");
			await expect(distribute).toBeVisible();
			await expect(distribute).toContainText(/distribute characters/i);
			const mark = st.capture.received.length;
			await distribute.click();
			await waitForNextEvent(st.capture, mark);

			// Each player is shown only their own Shown token and must acknowledge it.
			for (const [entry, own, foreign] of [
				[ines, "Altruist", ["Alcoholic", "Cook", "Devil"]],
				[teo, "Cook", ["Alcoholic", "Altruist", "Devil"]],
			] as const) {
				const reveal = entry.page.getByTestId("character-reveal");
				await expect(reveal).toBeVisible();
				await expect(reveal).toContainText(own);
				const domText = await entry.page.getByTestId("table").innerText();
				expect(domText).toContain(own);
				for (const term of foreign) {
					expect(domText, `DOM leaked ${term}`).not.toContain(term);
				}
				const wire = entry.capture.received.join("\n");
				expect(wire).toContain(own);
				for (const term of [
					...foreign,
					"officialToken",
					'"character"',
					'"bag"',
					"bluffs",
				]) {
					expect(wire, `wire leaked ${term}`).not.toContain(term);
				}
				await expect(reveal.getByTestId("acknowledge-character")).toBeVisible();
			}
			// The spectator receives no token data at all.
			{
				const domText = await spectator.page.getByTestId("table").innerText();
				const wire = [
					...spectator.capture.received,
					...spectator.capture.sent,
				].join("\n");
				for (const term of hiddenNames) {
					expect(domText, `spectator DOM leaked ${term}`).not.toContain(term);
					expect(wire, `spectator wire leaked ${term}`).not.toContain(term);
				}
				expect(wire).not.toContain("shownCharacter");
				expect(wire).not.toContain("officialToken");
			}

			// Acknowledge: the reveal card disappears and the token stays on the player's own tile.
			await ines.page.getByTestId("acknowledge-character").click();
			await expect(ines.page.getByTestId("character-reveal")).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Altruist");
			await expect(ines.page.getByTestId("your-character")).toContainText(
				"Altruist",
			);
			await teo.page.getByTestId("acknowledge-character").click();
			await expect(teo.page.getByTestId("character-reveal")).toHaveCount(0);
			await expect(
				seatLocator(teo.page, 2).getByTestId("token-own"),
			).toHaveText("Cook");
			await expect(
				setupSeatRow(st.page, 1).getByTestId("setup-seat-ack"),
			).toContainText(/acknowledged/i);
			await expect(
				setupSeatRow(st.page, 3).getByTestId("setup-seat-ack"),
			).toHaveCount(0);

			// Seat 1's own tile never shows the Official token, and no other seat shows a token.
			const inesBoard = await ines.page.getByTestId("board").innerText();
			expect(inesBoard).not.toContain("Alcoholic");
			expect(inesBoard).not.toContain("Cook");
			expect(inesBoard).not.toContain("Devil");
			for (const seatNumber of [2, 3, 4, 5, 6]) {
				await expect(
					seatLocator(ines.page, seatNumber).getByTestId("token-own"),
				).toHaveCount(0);
			}

			// Reloading still shows only the player's own Shown token, with no repeat reveal card.
			const reloadMark = ines.capture.received.length;
			await ines.page.reload();
			await expect(ines.page.getByTestId("join-screen")).toBeHidden();
			await expect(ines.page.getByTestId("board")).toBeVisible();
			await expect(ines.page.getByTestId("character-reveal")).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Altruist");
			await expect
				.poll(() => ines.capture.received.length)
				.toBeGreaterThan(reloadMark);
			const reloadWire = ines.capture.received.slice(reloadMark).join("\n");
			expect(reloadWire).toContain("Altruist");
			for (const term of [
				"Alcoholic",
				"Cook",
				"Devil",
				"officialToken",
				'"character"',
				'"bag"',
				"bluffs",
			]) {
				expect(reloadWire, `reload leaked ${term}`).not.toContain(term);
			}

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(spectator.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await specContext?.close();
			await host.stop();
		}
	});

	test("distribution locks seating for players and late joiners until the storyteller unlocks it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			await joinPlayerViaApi(host, "Teo", 2);
			const maraToken = await joinPlayerViaApi(host, "Mara");

			const setup = await openSetup(st.page);
			const distribute = setup.getByTestId("distribute-characters");
			const mark = st.capture.received.length;
			await distribute.click();
			await waitForNextEvent(st.capture, mark);

			// After Distribute, clicking an empty seat does nothing for a player.
			const seat5 = seatLocator(ines.page, 5);
			const sentBefore = ines.capture.sent.length;
			await seat5.getByTestId("seat-tile").click();
			await ines.page.waitForTimeout(200);
			expect(
				commandsSent(ines.capture, sentBefore).filter(
					(command) => command.command === "seat.claim",
				),
			).toEqual([]);
			await expect(seat5).toHaveAttribute("data-occupied", "false");
			await expect(seatLocator(ines.page, 1)).toHaveAttribute(
				"data-occupied",
				"true",
			);

			// Late joiners stay unseated while seating is locked.
			const lockedClaim = await apiClaim(host, maraToken, 4);
			expect(lockedClaim.status).toBe(400);
			expect(await lockedClaim.json()).toMatchObject({
				error: "SEATING_LOCKED",
			});

			// The storyteller can unlock from the seat editor.
			const editor = await openSeatEditor(st.page);
			const lockButton = editor.getByTestId("seat-editor-seating-lock");
			await expect(lockButton).toContainText(/unlock seating/i);
			const unlockMark = st.capture.received.length;
			await lockButton.click();
			await waitForNextEvent(st.capture, unlockMark);
			await expect(lockButton).toContainText(/lock seating/i);

			// Now the player can move to an empty seat and the late joiner can claim.
			await seat5.getByTestId("seat-tile").click();
			await expect(seat5).toHaveAttribute("data-occupied", "true");
			await expect(seat5).toContainText("Ines");
			await expect(seatLocator(ines.page, 1)).toHaveAttribute(
				"data-occupied",
				"false",
			);
			const unlockedClaim = await apiClaim(host, maraToken, 4);
			expect(unlockedClaim.ok).toBe(true);

			// Locking again blocks player moves.
			const relockMark = st.capture.received.length;
			await lockButton.click();
			await waitForNextEvent(st.capture, relockMark);
			await expect(lockButton).toContainText(/unlock seating/i);
			const seat1 = seatLocator(ines.page, 1);
			await seat1.getByTestId("seat-tile").click();
			await ines.page.waitForTimeout(200);
			await expect(seat5).toHaveAttribute("data-occupied", "true");
			await expect(seat1).toHaveAttribute("data-occupied", "false");

			const sent = commandsSent(st.capture);
			expect(
				sent.find((command) => command.command === "distribute")?.payload,
			).toBeDefined();
			expect(
				sent
					.filter((command) => command.command === "seating.set")
					.map((command) => command.payload),
			).toEqual([{ locked: false }, { locked: true }]);
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("token and alignment changes later notify or not as chosen", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 2);
			teoContext = teo.context;

			const setup = await openSetup(st.page);
			await officialSelect(st.page, 1).selectOption("cook");
			await officialSelect(st.page, 2).selectOption("devil");
			const distributeMark = st.capture.received.length;
			await setup.getByTestId("distribute-characters").click();
			await waitForNextEvent(st.capture, distributeMark);
			for (const entry of [ines, teo]) {
				await expect(entry.page.getByTestId("character-reveal")).toBeVisible();
				await entry.page.getByTestId("acknowledge-character").click();
				await expect(entry.page.getByTestId("character-reveal")).toHaveCount(0);
			}
			await expect(setupScreen(st.page)).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(setupScreen(st.page)).toHaveCount(0);
			await expect(st.page.getByTestId("board")).toBeVisible();

			const changeShown = async (
				seatNumber: number,
				characterId: string,
				notify: boolean,
			) => {
				await clickSeatTile(st.page, seatNumber);
				const menu = st.page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-change-character").click();
				const editor = st.page.getByTestId("token-editor");
				await expect(editor).toBeVisible();
				await editor.getByTestId("slot-shown").click();
				await expect(editor.getByTestId("slot-shown")).toHaveAttribute(
					"aria-pressed",
					"true",
				);
				const notifyBox = editor.getByTestId("notify-player");
				await expect(notifyBox).toBeVisible();
				if (notify) await notifyBox.check();
				else await expect(notifyBox).not.toBeChecked();
				await editor
					.locator(
						`[data-testid="character-option"][data-character-id="${characterId}"]`,
					)
					.click();
				await expect(editor).toBeVisible();
				await editor.getByTestId("close-token-editor").click();
				await expect(editor).toHaveCount(0);
			};

			const changeAlignment = async (
				seatNumber: number,
				alignment: "good" | "evil",
				notify: boolean,
			) => {
				await clickSeatTile(st.page, seatNumber);
				const menu = st.page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-change-alignment").click();
				const picker = st.page.getByTestId("alignment-picker");
				await expect(picker).toBeVisible();
				const notifyBox = picker.getByTestId("notify-player");
				await expect(notifyBox).toBeVisible();
				if (notify) await notifyBox.check();
				else await expect(notifyBox).not.toBeChecked();
				await picker.getByTestId(`alignment-${alignment}`).click();
				await expect(picker).toHaveCount(0);
			};

			const teoMark = teo.capture.received.length;

			// Notify on a Shown token change: only Ines gets the notice.
			await changeShown(1, "altruist", true);
			const inesNotice = ines.page.getByTestId("change-notice");
			await expect(inesNotice).toBeVisible();
			await expect(inesNotice).toContainText("Altruist");
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Altruist");
			await expect(teo.page.getByTestId("change-notice")).toHaveCount(0);
			await expect(
				teo.page.getByTestId("table").getByText("Altruist", { exact: false }),
			).toHaveCount(0);
			await expect(
				seatLocator(teo.page, 1).getByTestId("token-own"),
			).toHaveCount(0);
			{
				const teoWire = teo.capture.received.slice(teoMark).join("\n");
				expect(teoWire).not.toContain("Altruist");
			}
			await inesNotice.getByTestId("dismiss-notice").click();
			await expect(inesNotice).toHaveCount(0);

			// No notify: the change is silent.
			const silentMark = teo.capture.received.length;
			await changeShown(1, "friar", false);
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Friar");
			await expect(ines.page.getByTestId("change-notice")).toHaveCount(0);
			await expect
				.poll(() =>
					teo.capture.received
						.slice(silentMark)
						.join("\n")
						.includes("Friar"),
				)
				.toBe(false);
			await expect(teo.page.getByTestId("change-notice")).toHaveCount(0);

			// Notify on an alignment change.
			const alignMark = teo.capture.received.length;
			await changeAlignment(1, "evil", true);
			await expect(ines.page.getByTestId("change-notice")).toBeVisible();
			await expect(ines.page.getByTestId("change-notice")).toContainText(
				"Evil",
			);
			await expect(teo.page.getByTestId("change-notice")).toHaveCount(0);
			{
				const teoWire = teo.capture.received.slice(alignMark).join("\n");
				expect(teoWire).not.toContain('"alignment":"evil"');
			}
			await ines.page.getByTestId("dismiss-notice").click();
			await expect(ines.page.getByTestId("change-notice")).toHaveCount(0);

			// No notify on an alignment change: silent.
			await changeAlignment(1, "good", false);
			await expect(ines.page.getByTestId("change-notice")).toHaveCount(0);
			await expect(ines.page.getByTestId("your-character")).toContainText(
				"Good",
			);
			await expect(teo.page.getByTestId("change-notice")).toHaveCount(0);

			const sent = commandsSent(st.capture);
			const assigns = sent.filter(
				(command) => command.command === "character.assign",
			);
			const prevAssign = assigns.at(-2)?.payload as
				| Record<string, unknown>
				| undefined;
			const lastAssign = assigns.at(-1)?.payload as
				| Record<string, unknown>
				| undefined;
			expect(prevAssign).toMatchObject({
				seatNumber: 1,
				character: { id: "cook" },
				shownCharacter: { id: "altruist" },
				notify: true,
			});
			expect(lastAssign).toMatchObject({
				seatNumber: 1,
				character: { id: "cook" },
				shownCharacter: { id: "friar" },
			});
			expect(lastAssign?.notify === true).toBe(false);
			const alignments = sent.filter(
				(command) => command.command === "alignment.set",
			);
			const prevAlignment = alignments.at(-2)?.payload as
				| Record<string, unknown>
				| undefined;
			const lastAlignment = alignments.at(-1)?.payload as
				| Record<string, unknown>
				| undefined;
			expect(prevAlignment).toMatchObject({
				seatNumber: 1,
				alignment: "evil",
				notify: true,
			});
			expect(lastAlignment).toMatchObject({
				seatNumber: 1,
				alignment: "good",
			});
			expect(lastAlignment?.notify === true).toBe(false);

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of variants) {
		test(`main screen after distribution at ${viewport.name} width`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			let inesContext: BrowserContext | null = null;
			try {
				const stToken = await apiJoin(host, "Rae", "storyteller");
				await apiJoin(host, "Quinn", "storyteller");
				await joinPlayerViaApi(host, "Teo", 2);
				await joinPlayerViaApi(host, "Juno", 3);
				await joinPlayerViaApi(host, "Bram", 4);
				await apiJoin(host, "Sora", "spectator");
				await apiJoin(host, "Tam", "spectator");
				await apiAssign(host, stToken, {
					seatNumber: 1,
					character: { id: "alcoholic", name: "Alcoholic", type: "stranger" },
					shownCharacter: { id: "altruist", name: "Altruist", type: "innocent" },
				});
				await apiAssign(host, stToken, {
					seatNumber: 2,
					character: { id: "cook", name: "Cook", type: "innocent" },
				});
				await apiAssign(host, stToken, {
					seatNumber: 3,
					character: { id: "devil", name: "Devil", type: "boss-monster" },
				});
				await apiAssign(host, stToken, {
					seatNumber: 4,
					character: { id: "friar", name: "Friar", type: "innocent" },
				});
				const ines = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					{ width: viewport.width, height: viewport.height },
				);
				inesContext = ines.context;
				const page = ines.page;
				await runWsCommand(page, host, stToken, {
					command: "alignment.set",
					payload: { seatNumber: 1, alignment: "good" },
					clientMessageId: "setup-align",
				});
				const distributeFrames = await runWsCommand(page, host, stToken, {
					command: "distribute",
					payload: {},
					clientMessageId: "setup-distribute",
				});
				expect(
					distributeFrames.some(
						(message) =>
							message.type === "ack" &&
							message.clientMessageId === "setup-distribute",
					),
				).toBe(true);
				await expect(page.getByTestId("character-reveal")).toBeVisible();
				await page.getByTestId("acknowledge-character").click();
				await expect(page.getByTestId("character-reveal")).toHaveCount(0);
				await expect(
					seatLocator(page, 1).getByTestId("token-own"),
				).toHaveText("Altruist");
				const boardText = await page.getByTestId("board").innerText();
				for (const hidden of ["Alcoholic", "Cook", "Devil", "Friar"]) {
					expect(boardText).not.toContain(hidden);
				}
				if (viewport.name === "desktop") {
					await expect(page.getByTestId("right-panel")).toBeVisible();
					await expect(page.getByTestId("your-character")).toContainText(
						"Altruist",
					);
				} else {
					await expect(page.getByTestId("right-panel")).toBeHidden();
					await expect(page.getByTestId("bottom-tabs")).toBeVisible();
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(`main-${viewport.name}.png`, {
					animations: "disabled",
					maxDiffPixelRatio: 0.01,
				});
				expect(ines.capture.errors).toEqual([]);
			} finally {
				await inesContext?.close();
				await host.stop();
			}
		});
	}
});
