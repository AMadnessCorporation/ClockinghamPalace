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
	ensureGameStarted,
	seatLocator,
} from "./helpers/ui.js";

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

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	apiBodies: string[];
	errors: string[];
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

function lastEventView(
	capture: CapturedTraffic,
): { seats?: Array<{ seatNumber: number; shrouded?: boolean }> } | null {
	const events = capture.wsFrames
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "event",
		);
	const last = events.at(-1);
	if (!last) return null;
	return (last.view as {
		seats?: Array<{ seatNumber: number; shrouded?: boolean }>;
	}) ?? null;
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
	const seat = seatLocator(page, seatNumber);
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
		shrouded?: boolean;
		alignment?: string | null;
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

async function openEditor(page: Page, seatNumber: number): Promise<Locator> {
	const menu = await openSeatMenu(page, seatNumber);
	await menu.getByTestId("menu-change-character").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	const editor = page.getByTestId("token-editor");
	await expect(editor).toBeVisible();
	await expect(editor).toHaveAttribute("data-seat", String(seatNumber));
	return editor;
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
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

let wsCommandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCommandCounter += 1;
	const clientMessageId = `shrouds-${wsCommandCounter}`;
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(
			`${host.url.replace(/^http/, "ws")}/api/tables/${encodeURIComponent(host.tableId)}/ws`,
		);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error(`WebSocket command ${command} timed out`));
		}, 5000);
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ type: "auth", token }));
		});
		ws.addEventListener("message", (event) => {
			const raw = (event as MessageEvent).data;
			const text =
				typeof raw === "string"
					? raw
					: Buffer.from(raw as ArrayBuffer).toString("utf8");
			const message = JSON.parse(text) as Record<string, unknown>;
			if (message.type === "welcome") {
				ws.send(
					JSON.stringify({
						type: "command",
						command,
						payload,
						clientMessageId,
					}),
				);
				return;
			}
			if (
				(message.type === "ack" || message.type === "reject") &&
				message.clientMessageId === clientMessageId
			) {
				clearTimeout(timer);
				ws.close();
				if (message.type === "ack") resolve(message);
				else {
					reject(
						new Error(
							`WebSocket command ${command} rejected: ${String(message.code)} ${String(message.message)}`,
						),
					);
				}
			}
		});
	});
}

test.describe("M1a.5 shrouds, phase and seat menu", () => {
	const variants = [
		{ name: "desktop", width: 1440, height: 900, phone: false },
		{ name: "phone", width: 390, height: 844, phone: true },
	] as const;

	test("a day shroud is seen by every context at once", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const spec = await joinSpectatorPage(browser, host);
			specContext = spec.context;
			await placeToken(st.page, 1, "clairvoyant");
			await ensureGameStarted(st.page);

			for (const page of [st.page, player.page, spec.page]) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
			}

			const stSeat1 = seatLocator(st.page, 1);
			for (const page of [st.page, player.page, spec.page]) {
				await expect(page.getByTestId("shroud-preview")).toHaveCount(0);
			}
			await stSeat1.getByTestId("token-official").hover();
			await expect(st.page.getByTestId("shroud-preview")).toHaveCount(0);

			// Clicking the token only opens the tile menu and never changes the shroud.
			await stSeat1.getByTestId("token-official").click();
			await st.page.waitForTimeout(150);
			for (const page of [st.page, player.page, spec.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("shroud"),
				).toHaveCount(0);
			}
			await expect
				.poll(() => ackedCommands(st.capture, "shroud.set").length)
				.toBe(0);
			if ((await st.page.getByTestId("seat-menu").count()) > 0) {
				await st.page.keyboard.press("Escape");
				await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			}

			const stMark = st.capture.wsFrames.length;
			const playerMark = player.capture.wsFrames.length;
			const specMark = spec.capture.wsFrames.length;
			let menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-kill").click();
			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(stMark);
			await expect
				.poll(() => player.capture.wsFrames.length)
				.toBeGreaterThan(playerMark);
			await expect
				.poll(() => spec.capture.wsFrames.length)
				.toBeGreaterThan(specMark);

			for (const page of [st.page, player.page, spec.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("shroud"),
				).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			for (const capture of [st.capture, player.capture, spec.capture]) {
				const view = lastEventView(capture);
				expect(
					view?.seats?.find((seat) => seat.seatNumber === 1)?.shrouded,
				).toBe(true);
			}

			// Resurrect in the same menu position clears the day shroud for everyone at once.
			menu = await openSeatMenu(st.page, 1);
			await expect(menu.getByTestId("menu-resurrect")).toBeVisible();
			await expect(menu.getByTestId("menu-execute")).toHaveCount(0);
			await menu.getByTestId("menu-resurrect").click();
			for (const page of [st.page, player.page, spec.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("shroud"),
				).toHaveCount(0);
			}

			await expect
				.poll(() => ackedCommands(st.capture, "shroud.set").length)
				.toBe(2);
			const shroudCommands = ackedCommands(st.capture, "shroud.set");
			expect(shroudCommands.map((command) => command.payload)).toMatchObject(
				[
					{ seatNumber: 1, shrouded: true },
					{ seatNumber: 1, shrouded: false },
				],
			);
			for (const command of shroudCommands) {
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
			await specContext?.close();
			await host.stop();
		}
	});

	test("N is storyteller-only, fires by physical key on keydown and is ignored while typing", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		let specContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const spec = await joinSpectatorPage(browser, host);
			specContext = spec.context;
			await placeToken(st.page, 1, "clairvoyant");

			// Typing N in a text field must not toggle the phase.
			const addReminder = seatLocator(st.page, 1).getByTestId("add-reminder");
			await addReminder.click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await picker.getByTestId("custom-reminder-input").focus();
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await picker.getByTestId("close-reminder-picker").click();

			// Fires on key down, by physical key even on a non-QWERTY layout.
			await st.page.keyboard.down("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(st.page.getByTestId("phase-indicator")).toContainText(
				/night/i,
			);
			await st.page.keyboard.up("n");
			await expect(player.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			// A player's N does nothing here.
			await player.page.keyboard.press("n");
			await expect(player.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			expect(ackedCommands(player.capture, "phase.set")).toHaveLength(0);

			// Keydown from a Cyrillic layout still resolves by event.code.
			await st.page.evaluate(() => {
				document.body.dispatchEvent(
					new KeyboardEvent("keydown", {
						code: "KeyN",
						key: "т",
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await expect(st.page.getByTestId("dawn-button")).toBeVisible();
			await expect(player.page.getByTestId("dawn-button")).toHaveCount(0);
			await expect(spec.page.getByTestId("dawn-button")).toHaveCount(0);

			// A night shroud is visible to storytellers only.
			const stMark = st.capture.wsFrames.length;
			const playerMark = player.capture.wsFrames.length;
			const specMark = spec.capture.wsFrames.length;
			await wsCommand(host, await readStoredToken(st.page), "shroud.set", {
				seatNumber: 1,
				shrouded: true,
			});
			await expect(
				seatLocator(st.page, 1).getByTestId("shroud"),
			).toBeVisible();
			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(stMark);
			await expect
				.poll(() => player.capture.wsFrames.length)
				.toBeGreaterThan(playerMark);
			await expect
				.poll(() => spec.capture.wsFrames.length)
				.toBeGreaterThan(specMark);

			for (const page of [player.page, spec.page]) {
				await expect(page.getByTestId("shroud")).toHaveCount(0);
				await expect(page.getByTestId("shroud-preview")).toHaveCount(0);
			}
			const nightPlayerFrames = player.capture.wsFrames
				.slice(playerMark)
				.join("\n")
				.toLowerCase();
			expect(nightPlayerFrames).not.toContain("shroud");
			const nightSpecFrames = spec.capture.wsFrames
				.slice(specMark)
				.join("\n")
				.toLowerCase();
			expect(nightSpecFrames).not.toContain("shroud");

			const playerToken = await readStoredToken(player.page);
			const playerTable = await fetchSessionTable(host, playerToken);
			expect(
				playerTable.seats.find((seat) => seat.seatNumber === 1)
					?.shrouded ?? false,
			).toBe(false);
			expect(JSON.stringify(playerTable)).not.toContain("shrouded");
			for (const url of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const publicBody = await (await fetch(url)).text();
				expect(publicBody.toLowerCase()).not.toContain("shroud");
			}

			// Dawn publishes the shroud to every context at once.
			await st.page.getByTestId("dawn-button").click();
			for (const page of [st.page, player.page, spec.page]) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expect(
					seatLocator(page, 1).getByTestId("shroud"),
				).toBeVisible();
			}
			const dawnTable = await fetchSessionTable(host, playerToken);
			expect(
				dawnTable.seats.find((seat) => seat.seatNumber === 1)?.shrouded,
			).toBe(true);

			const phaseCommands = ackedCommands(st.capture, "phase.set");
			expect(phaseCommands.map((command) => command.payload)).toMatchObject([
				{ phase: "night" },
				{ phase: "day" },
				{ phase: "night" },
				{ phase: "day" },
			]);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await specContext?.close();
			await host.stop();
		}
	});

	test("every seat menu item works through the command list", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const teoToken = await apiJoin(host, { name: "Teo", role: "player" });
			await apiClaim(host, teoToken, 3);
			await ensureGameStarted(st.page);

			let menu = await openSeatMenu(st.page, 1);
			for (const item of [
				"menu-change-character",
				"menu-change-alignment",
				"menu-add-reminder",
				"menu-message",
				"menu-kill",
				"menu-unseat",
				"menu-kick",
				"menu-empty-seat",
			]) {
				await expect(menu.getByTestId(item)).toBeVisible();
			}
			await expect(menu.getByTestId("menu-wake")).toHaveCount(0);
			await expect(menu.getByTestId("menu-execute")).toHaveCount(0);
			await expect(menu.getByTestId("menu-resurrect")).toHaveCount(0);
			await expect(menu.getByTestId("menu-message")).toBeEnabled();

			// Change character opens the existing token editor.
			await menu.getByTestId("menu-change-character").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			const editor = st.page.getByTestId("token-editor");
			await expect(editor).toBeVisible();
			await editor
				.locator(
					'[data-testid="character-option"][data-character-id="clairvoyant"]',
				)
				.click();
			await closeEditor(st.page);

			// Change alignment.
			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-change-alignment").click();
			const alignmentPicker = st.page.getByTestId("alignment-picker");
			await expect(alignmentPicker).toBeVisible();
			await alignmentPicker.getByTestId("alignment-evil").click();
			await expect(st.page.getByTestId("alignment-picker")).toHaveCount(0);
			const stToken = await readStoredToken(st.page);
			let stTable = await fetchSessionTable(host, stToken);
			expect(
				stTable.seats.find((seat) => seat.seatNumber === 1)?.alignment,
			).toBe("evil");

			// Add reminder reuses the seat "+" reminder picker.
			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-add-reminder").click();
			const picker = st.page.getByTestId("reminder-picker");
			await expect(picker).toBeVisible();
			await expect(picker).toHaveAttribute("data-seat", "1");
			await picker.getByTestId("custom-reminder-input").fill("Checked");
			await picker.getByTestId("add-custom-reminder").click();
			await expect(st.page.getByTestId("reminder-picker")).toHaveCount(0);

			// Night allows the seat menu to publish shrouds earlier than dawn.
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(player.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-kill").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(seatLocator(st.page, 1).getByTestId("shroud")).toBeVisible();
			await expect(
				seatLocator(player.page, 1).getByTestId("shroud"),
			).toBeVisible();

			menu = await openSeatMenu(st.page, 3);
			await menu.getByTestId("menu-kill").click();
			await expect(seatLocator(st.page, 3).getByTestId("shroud")).toBeVisible();
			await expect(
				seatLocator(player.page, 3).getByTestId("shroud"),
			).toBeVisible();

			// Unseat asks for confirmation during a game.
			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-unseat").click();
			const confirm = st.page.getByTestId("unseat-confirm");
			await expect(confirm).toBeVisible();
			await confirm.getByTestId("cancel-unseat").click();
			await expect(st.page.getByTestId("unseat-confirm")).toHaveCount(0);
			await expect(seatLocator(st.page, 1)).toHaveAttribute(
				"data-occupied",
				"true",
			);
			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-unseat").click();
			await st.page
				.getByTestId("unseat-confirm")
				.getByTestId("confirm-unseat")
				.click();
			await expect(seatLocator(st.page, 1)).toHaveAttribute(
				"data-occupied",
				"false",
			);
			await expect(seatLocator(player.page, 1)).toHaveAttribute(
				"data-occupied",
				"false",
			);

			// Kick removes the player and blocks rejoining.
			menu = await openSeatMenu(st.page, 3);
			await menu.getByTestId("menu-kick").click();
			await expect(seatLocator(st.page, 3)).toHaveAttribute(
				"data-occupied",
				"false",
			);
			const rejoin = await fetch(
				`${host.url}/api/tables/${host.tableId}/join`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: "Teo", role: "player" }),
				},
			);
			expect(rejoin.status).toBe(403);
			const rejoinBody = (await rejoin.json()) as { error?: string };
			expect(rejoinBody.error).toBe("KICKED");
			const kickedSession = await fetch(
				`${host.url}/api/tables/${host.tableId}/session`,
				{ headers: { Authorization: `Bearer ${teoToken}` } },
			);
			expect(
				((await kickedSession.json()) as { session: unknown }).session,
			).toBeNull();

			// Empty seat clears the unseated seat's token, reminder, shroud and alignment.
			menu = await openSeatMenu(st.page, 1);
			await menu.getByTestId("menu-empty-seat").click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toHaveCount(0);
			await expect(
				seatLocator(st.page, 1).getByTestId("shroud"),
			).toHaveCount(0);
			await expect(
				seatLocator(player.page, 1).getByTestId("shroud"),
			).toHaveCount(0);
			stTable = await fetchSessionTable(host, stToken);
			const emptied = stTable.seats.find((seat) => seat.seatNumber === 1);
			expect(emptied?.character).toBeUndefined();
			expect(emptied?.reminders ?? []).toEqual([]);
			expect(emptied?.shrouded ?? false).toBe(false);
			expect(emptied?.alignment ?? null).toBeNull();

			await expect
				.poll(() => ackedCommands(st.capture, "character.assign").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(st.capture, "alignment.set").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(st.capture, "reminder.add").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(st.capture, "shroud.set").length)
				.toBe(2);
			await expect
				.poll(() => ackedCommands(st.capture, "seat.unseat").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(st.capture, "seat.kick").length)
				.toBe(1);
			await expect
				.poll(() => ackedCommands(st.capture, "seat.empty").length)
				.toBe(1);

			expect(
				ackedCommands(st.capture, "alignment.set")[0]?.payload,
			).toMatchObject({ seatNumber: 1, alignment: "evil" });
			expect(
				ackedCommands(st.capture, "reminder.add")[0]?.payload,
			).toMatchObject({
				seatNumber: 1,
				reminder: { kind: "custom", text: "Checked" },
			});
			const shroudCommands = ackedCommands(st.capture, "shroud.set");
			expect(shroudCommands.map((command) => command.payload)).toMatchObject(
				[
					{ seatNumber: 1, shrouded: true },
					{ seatNumber: 3, shrouded: true },
				],
			);
			for (const command of shroudCommands) {
				expect(JSON.stringify(command.payload)).not.toMatch(
					/cause|kill|execute/i,
				);
			}
			const commandNames = st.capture.wsSent
				.map(parseMessage)
				.filter((message) => message?.type === "command")
				.map((message) => String(message?.command));
			expect(
				commandNames.some((name) => /kill|execute|cause/i.test(name)),
			).toBe(false);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});

	for (const viewport of variants) {
		test(`storyteller night view with a shroud and the seat menu at ${viewport.name} width`, async ({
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

				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				const shroudMenu = await openSeatMenu(page, 3);
				await shroudMenu.getByTestId("menu-kill").click();
				await expect(
					seatLocator(page, 3).getByTestId("shroud"),
				).toBeVisible();

				const menu = await openSeatMenu(page, 1);
				await expect(menu.getByTestId("menu-wake")).toBeEnabled();
				await expect(menu.getByTestId("menu-message")).toBeEnabled();

				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`storyteller-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixelRatio: 0.01,
					},
				);
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}
});
