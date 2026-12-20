import { resolve } from "node:path";
import {
	type BrowserContext,
	expect,
	type FrameLocator,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";

type ViewerRole = "storyteller" | "player" | "spectator";

type Viewer = {
	token: string;
	role: ViewerRole;
	name: string;
	seatNumber: number | null;
};

type ScenarioMeta = {
	tableId: string;
	gameId: string;
	viewers: Viewer[];
};

type Capture = {
	frames: string[];
	sent: string[];
	connections: number;
};

type SeatInfo = {
	seat: number;
	name: string;
	officialId: string;
	officialName: string;
};

const CARD_FOR_CARA = { id: "peeping-tom", name: "Peeping Tom" } as const;

function displayedToken(seat: SeatInfo): { id: string; name: string } {
	return seat.seat === 3
		? CARD_FOR_CARA
		: { id: seat.officialId, name: seat.officialName };
}

const SEATS: readonly SeatInfo[] = [
	{
		seat: 1,
		name: "Ana",
		officialId: "clairvoyant",
		officialName: "Clairvoyant",
	},
	{
		seat: 2,
		name: "Ben",
		officialId: "devil",
		officialName: "Devil",
	},
	{
		seat: 3,
		name: "Cara",
		officialId: "alcoholic",
		officialName: "Alcoholic",
	},
	{
		seat: 4,
		name: "Dev",
		officialId: "aristocrat",
		officialName: "Aristocrat",
	},
	{
		seat: 5,
		name: "Eli",
		officialId: "introvert",
		officialName: "Introvert",
	},
	{
		seat: 6,
		name: "Fay",
		officialId: "cook",
		officialName: "Cook",
	},
	{
		seat: 7,
		name: "Gus",
		officialId: "friar",
		officialName: "Friar",
	},
];

const PLAYER_NAMES = SEATS.map((seat) => seat.name);
const ALL_NAMES = ["Rae", "Quinn", ...PLAYER_NAMES];
const WHISPER_TEXT = "Meet me behind the mill";

// The table view shows every viewer side by side. This viewport makes each of
// the nine panes wider than the phone breakpoint so the desktop board renders.
const TABLE_VIEW = { width: 16000, height: 1100 };

function parseMessage(raw: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

let wsCommandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCommandCounter += 1;
	const clientMessageId = `walkthrough-${wsCommandCounter}`;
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

function attachTableCapture(
	page: Page,
	tableId: string,
	viewers: Viewer[],
): Map<string, Capture> {
	const captures = new Map<string, Capture>(
		viewers.map((viewer) => [
			viewer.name,
			{ frames: [], sent: [], connections: 0 },
		]),
	);
	const tokenToName = new Map(
		viewers.map((viewer) => [viewer.token, viewer.name]),
	);
	const tablePaths = [
		`/api/tables/${tableId}/ws`,
		`/api/tables/${encodeURIComponent(tableId)}/ws`,
	];
	page.on("websocket", (ws) => {
		if (!tablePaths.some((path) => ws.url().includes(path))) return;
		let owner: string | null = null;
		let pending: string[] = [];
		ws.on("framesent", (frame) => {
			const raw = String(frame.payload);
			if (!owner) {
				const parsed = parseMessage(raw);
				if (parsed?.type === "auth" && typeof parsed.token === "string") {
					const name = tokenToName.get(parsed.token);
					if (name) {
						owner = name;
						const capture = captures.get(name);
						if (capture) {
							capture.connections += 1;
							capture.sent.push(raw);
							for (const buffered of pending) capture.frames.push(buffered);
							 pending = [];
						}
						return;
					}
				}
			}
			if (owner) captures.get(owner)?.sent.push(raw);
		});
		ws.on("framereceived", (frame) => {
			const raw = String(frame.payload);
			if (owner) captures.get(owner)?.frames.push(raw);
			else pending.push(raw);
		});
	});
	return captures;
}

function paneTitle(viewer: Viewer): string {
	if (viewer.role === "storyteller") return `Storyteller · ${viewer.name}`;
	if (viewer.role === "player") {
		return `Seat ${viewer.seatNumber} · ${viewer.name}`;
	}
	return `Spectator · ${viewer.name}`;
}

function paneFor(page: Page, title: string): FrameLocator {
	return page
		.locator('[data-testid="scenario-pane"]')
		.filter({ hasText: title })
		.frameLocator("iframe");
}

function seatIn(frame: FrameLocator, seatNumber: number): Locator {
	return frame.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
}

async function focusFrame(frame: FrameLocator): Promise<void> {
	await frame.locator("body").click({ position: { x: 1, y: 1 } });
}

async function pressKey(frame: FrameLocator, key: string): Promise<void> {
	const body = frame.locator("body");
	await focusFrame(frame);
	await body.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement && active !== document.body) {
			active.blur();
		}
	});
	await body.press(key);
}

async function clickSeatTileIn(
	frame: FrameLocator,
	seatNumber: number,
): Promise<void> {
	const seat = seatIn(frame, seatNumber);
	const tile = seat.getByTestId("seat-tile");
	await expect(tile).toBeVisible();
	const box = await tile.boundingBox();
	if (!box) throw new Error(`Seat ${seatNumber} tile has no bounding box`);
	let position = { x: box.width / 2, y: box.height / 2 };
	const token = seat.getByTestId("token-official");
	if ((await token.count()) > 0) {
		const tokenBox = await token.boundingBox();
		if (tokenBox) {
			const candidates = [
				{ x: box.width * 0.1, y: box.height * 0.1 },
				{ x: box.width * 0.9, y: box.height * 0.1 },
				{ x: box.width * 0.1, y: box.height * 0.9 },
				{ x: box.width * 0.9, y: box.height * 0.9 },
			];
			const outside = candidates.find((candidate) => {
				const absX = box.x + candidate.x;
				const absY = box.y + candidate.y;
				return (
					absX < tokenBox.x - 2 ||
					absX > tokenBox.x + tokenBox.width + 2 ||
					absY < tokenBox.y - 2 ||
					absY > tokenBox.y + tokenBox.height + 2
				);
			});
			if (outside) position = outside;
		}
	}
	await tile.click({ position });
}

async function openSeatMenuIn(
	frame: FrameLocator,
	seatNumber: number,
): Promise<Locator> {
	await clickSeatTileIn(frame, seatNumber);
	const menu = frame.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("data-seat", String(seatNumber));
	return menu;
}

async function wakeViaSeatMenu(
	frame: FrameLocator,
	seatNumber: number,
): Promise<void> {
	const menu = await openSeatMenuIn(frame, seatNumber);
	await menu.getByTestId("menu-wake").click();
	await expect(frame.getByTestId("seat-menu")).toHaveCount(0);
	await expect(seatIn(frame, seatNumber).getByTestId("awake-eye")).toBeVisible();
}

async function wakeViaNightOrder(
	frame: FrameLocator,
	tab: "first" | "other",
	characterId: string,
	holderName: string,
): Promise<void> {
	const nightOrder = frame.getByTestId("right-panel").getByTestId("night-order");
	await expect(nightOrder).toBeVisible();
	const tabButton = nightOrder.getByTestId(`night-order-tab-${tab}`);
	await expect(tabButton).toBeVisible();
	if ((await tabButton.getAttribute("aria-pressed")) !== "true") {
		await tabButton.click();
	}
	await expect(tabButton).toHaveAttribute("aria-pressed", "true");
	const step = nightOrder.locator(
		`[data-testid="night-order-step"][data-character-id="${characterId}"]`,
	);
	await expect(step).toBeVisible();
	const holder = step.getByTestId("night-order-holder");
	await expect(holder).toContainText(holderName);
	await holder.click();
	await expect(step.getByTestId("night-order-complete")).toBeVisible();
}

async function openNightCard(
	frame: FrameLocator,
	seatNumber: number,
): Promise<Locator> {
	const eye = seatIn(frame, seatNumber).getByTestId("awake-eye");
	await expect(eye).toBeVisible();
	await eye.click();
	const card = frame.getByTestId("night-card");
	await expect(card).toBeVisible();
	return card;
}

function headingButton(card: Locator, heading: string): Locator {
	return card.locator(
		`[data-testid="night-card-heading"][data-heading="${heading}"]`,
	);
}

function iconButton(card: Locator, icon: string): Locator {
	return card.locator(`[data-testid="night-icon"][data-icon="${icon}"]`);
}

async function suggestionNames(chip: Locator): Promise<Array<string | null>> {
	return chip
		.getByTestId("night-card-suggestion")
		.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-name")),
		);
}

async function sendOpenNightCard(
	frame: FrameLocator,
	card: Locator,
): Promise<void> {
	await card.getByTestId("night-card-send").click();
	await expect(frame.getByTestId("night-card")).toHaveCount(0);
}

async function replyGotIt(frame: FrameLocator): Promise<void> {
	const panel = frame.getByTestId("player-night-card");
	await expect(panel).toBeVisible();
	await panel
		.locator('[data-testid="player-night-reply"][data-reply="got-it"]')
		.click();
	await panel.getByTestId("player-night-send").click();
	await expect(panel).toHaveCount(0);
}

async function replyWithPlayerPicks(
	frame: FrameLocator,
	picks: number[],
): Promise<void> {
	const panel = frame.getByTestId("player-night-card");
	await expect(panel).toBeVisible();
	await panel
		.locator('[data-testid="player-night-reply"][data-reply="player"]')
		.click();
	await expect(panel.getByTestId("player-night-pick-hint")).toBeVisible();
	for (const seatNumber of picks) {
		const name = SEATS.find((seat) => seat.seat === seatNumber)?.name;
		if (!name) throw new Error(`Unknown seat ${seatNumber}`);
		await clickSeatTileIn(frame, seatNumber);
		await expect(
			panel.locator(
				`[data-testid="player-night-response-chip"][data-kind="player"][data-name="${name}"]`,
			),
		).toBeVisible();
	}
	await panel.getByTestId("player-night-send").click();
	await expect(panel).toHaveCount(0);
}

function requestCard(
	frame: FrameLocator,
	direction: "incoming" | "outgoing",
	name: string,
): Locator {
	return frame.locator(
		`[data-testid="request-card"][data-direction="${direction}"][data-name="${name}"]`,
	);
}

function memberSquare(frame: FrameLocator, name: string): Locator {
	return frame.locator(
		`[data-testid="conversation-member"][data-name="${name}"]`,
	);
}

async function executeSeat(
	frame: FrameLocator,
	seatNumber: number,
): Promise<void> {
	const menu = await openSeatMenuIn(frame, seatNumber);
	await menu.getByTestId("menu-kill").click();
	await expect(frame.getByTestId("seat-menu")).toHaveCount(0);
}

type SeatVoteState = {
	state: "hand" | "count" | "x" | "none";
	count?: string;
};

async function seatVoteStates(
	frame: FrameLocator,
	seatCount: number,
): Promise<Record<number, SeatVoteState>> {
	return frame.locator("body").evaluate((_body, count) => {
		const result: Record<string, SeatVoteState> = {};
		for (let seatNumber = 1; seatNumber <= count; seatNumber += 1) {
			const seat = document.querySelector(
				`[data-testid="seat"][data-seat="${seatNumber}"]`,
			);
			const countEl = seat?.querySelector('[data-testid="seat-vote-count"]');
			const xEl = seat?.querySelector('[data-testid="seat-vote-x"]');
			const handEl = seat?.querySelector('[data-testid="seat-vote-hand"]');
			if (countEl) {
				result[seatNumber] = {
					state: "count",
					count: (countEl.textContent ?? "").trim(),
				};
			} else if (xEl) {
				result[seatNumber] = { state: "x" };
			} else if (handEl) {
				result[seatNumber] = { state: "hand" };
			} else {
				result[seatNumber] = { state: "none" };
			}
		}
		return result;
	}, seatCount) as Promise<Record<number, SeatVoteState>>;
}

async function recordSweepOrder(
	frame: FrameLocator,
	seatCount: number,
	timeoutMs: number,
	page: Page,
): Promise<number[]> {
	const order: number[] = [];
	const seen = new Set<number>();
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const states = await seatVoteStates(frame, seatCount);
		for (let seat = 1; seat <= seatCount; seat += 1) {
			const state = states[seat]?.state;
			if ((state === "count" || state === "x") && !seen.has(seat)) {
				seen.add(seat);
				order.push(seat);
			}
		}
		if (seen.size === seatCount) return order;
		await page.waitForTimeout(40);
	}
	throw new Error(`Sweep did not finish: ${JSON.stringify(order)}`);
}

function ackedCommands(
	captures: Map<string, Capture>,
	name: string,
	command: string,
): Array<Record<string, unknown>> {
	const capture = captures.get(name);
	if (!capture) return [];
	const acks = new Set(
		capture.frames
			.map(parseMessage)
			.filter((message) => message?.type === "ack" && message.ok === true)
			.map((message) => String(message?.clientMessageId)),
	);
	return capture.sent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command" &&
				message.command === command &&
				acks.has(String(message.clientMessageId)),
		);
}

function receivedOfType(
	captures: Map<string, Capture>,
	name: string,
	type: string,
): Array<Record<string, unknown>> {
	return (captures.get(name)?.frames ?? [])
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> => message?.type === type,
		);
}

function eventViews(
	captures: Map<string, Capture>,
	name: string,
): Array<Record<string, unknown>> {
	return (captures.get(name)?.frames ?? [])
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				(message?.type === "event" || message?.type === "welcome") &&
				typeof message.view === "object" &&
				message.view !== null,
		)
		.map((message) => message.view as Record<string, unknown>);
}

function checkLeakChecks(
	captures: Map<string, Capture>,
	viewers: Viewer[],
): void {
	const storytellers = viewers.filter((viewer) => viewer.role === "storyteller");
	const players = viewers.filter((viewer) => viewer.role === "player");

	const cardRecipients = new Map<string, Set<string>>();
	for (const storyteller of storytellers) {
		for (const view of eventViews(captures, storyteller.name)) {
			const cards = view.nightCards;
			if (!Array.isArray(cards)) continue;
			for (const rawCard of cards) {
				const card = rawCard as Record<string, unknown>;
				const recipients = card.recipients;
				if (!Array.isArray(recipients)) continue;
				cardRecipients.set(
					String(card.id),
					new Set(
						recipients.map((entry) =>
							String((entry as Record<string, unknown>).name),
						),
					),
				);
			}
		}
	}

	for (const player of players) {
		const capture = captures.get(player.name);
		if (!capture) throw new Error(`Missing capture for ${player.name}`);
		const ownSeatNumber = player.seatNumber;
		if (ownSeatNumber === null) throw new Error("Player is unseated");
		const isWhisperParty = player.name === "Ben" || player.name === "Cara";

		for (const raw of capture.frames) {
			const message = parseMessage(raw);
			if (!message) continue;

			if (!isWhisperParty) {
				expect(raw, `${player.name} received whisper text`).not.toContain(
					WHISPER_TEXT,
				);
				if (message.type === "envelope") {
					expect(message, `${player.name} envelope carries text`).not.toHaveProperty(
						"text",
					);
					expect(typeof message.size).toBe("number");
				}
			}

			if (message.type !== "event" && message.type !== "welcome") continue;
			const view = message.view;
			if (!view || typeof view !== "object") continue;
			const table = view as Record<string, unknown>;

			for (const hiddenKey of [
				"setup",
				"votingSpeed",
				"nominationRequests",
				"lastWokenSeat",
				"grimoireAccess",
			]) {
				expect(
					table[hiddenKey],
					`${player.name} received storyteller-only ${hiddenKey}`,
				).toBeUndefined();
			}
			for (const hiddenField of [
				'"officialToken"',
				'"reminders"',
				'"recipients"',
				'"cardWaiting"',
				'"cardReplied"',
			]) {
				expect(raw, `${player.name} frame leaked ${hiddenField}`).not.toContain(
					hiddenField,
				);
			}

			const reveal = table.reveal as { revealedSeats?: unknown } | undefined;
			const revealed = new Set<number>(
				reveal && Array.isArray(reveal.revealedSeats)
					? reveal.revealedSeats.map(Number)
					: [],
			);
			const revealActive = reveal !== undefined;
			const seats = Array.isArray(table.seats)
				? (table.seats as Array<Record<string, unknown>>)
				: [];
			for (const seat of seats) {
				const seatNumber = Number(seat.seatNumber);
				expect(Object.hasOwn(seat, "character"), `${player.name} saw a character token`).toBe(
					false,
				);
				expect(Object.hasOwn(seat, "reminders"), `${player.name} saw reminders`).toBe(
					false,
				);
				expect(Object.hasOwn(seat, "awake"), `${player.name} saw a wake`).toBe(false);
				expect(Object.hasOwn(seat, "wokenBy"), `${player.name} saw a waker`).toBe(
					false,
				);
				expect(Object.hasOwn(seat, "cardWaiting"), `${player.name} saw cardWaiting`).toBe(
					false,
				);
				expect(Object.hasOwn(seat, "cardReplied"), `${player.name} saw cardReplied`).toBe(
					false,
				);
				if (seatNumber !== ownSeatNumber) {
					expect(
						seat.shownCharacter,
						`${player.name} saw seat ${seatNumber}'s shown token`,
					).toBeUndefined();
				}
				if (seat.revealedCharacter !== undefined) {
					expect(
						revealed.has(seatNumber),
						`${player.name} saw seat ${seatNumber} revealed before its turn`,
					).toBe(true);
				}
			}
			if (revealActive) {
				for (const seatNumber of revealed) {
					const seat = seats.find(
						(candidate) => Number(candidate.seatNumber) === seatNumber,
					);
					expect(
						seat?.revealedCharacter,
						`${player.name} is missing revealed seat ${seatNumber}`,
					).toBeDefined();
				}
			}
			if (table.phase === "night") {
				const fay = seats.find((seat) => Number(seat.seatNumber) === 6);
				expect(
					fay?.shrouded,
					`${player.name} saw Fay's night shroud before dawn`,
				).not.toBe(true);
			}
			if (Array.isArray(table.nightCards)) {
				for (const rawCard of table.nightCards) {
					const card = rawCard as Record<string, unknown>;
					expect(
						card.recipients,
						`${player.name} saw card recipients`,
					).toBeUndefined();
					const recipients = cardRecipients.get(String(card.id));
					expect(
						recipients,
						`${player.name} received card ${card.id} absent from storyteller frames`,
					).toBeDefined();
					expect(
						recipients?.has(player.name),
						`${player.name} received another seat's night card`,
					).toBe(true);
					const answers = card.answers;
					if (Array.isArray(answers)) {
						for (const rawAnswer of answers) {
							const answer = rawAnswer as Record<string, unknown>;
							expect(
								answer.name,
								`${player.name} received another seat's answer`,
							).toBe(player.name);
						}
					}
				}
			}
			for (const reminder of [
				"Red Herring",
				"Is The Alcoholic",
				"Safe",
			]) {
				expect(raw, `${player.name} leaked reminder ${reminder}`).not.toContain(
					reminder,
				);
			}

			// Hidden tokens never leave the host to a player before their seat
			// is revealed (and never another seat's token). A player's own card
			// character is theirs to see.
			for (const seat of SEATS) {
				const display = displayedToken(seat);
				let forbidden: string[] = [];
				if (seat.seat === ownSeatNumber) {
					if (revealActive) {
						if (revealed.has(seat.seat)) continue;
						forbidden = [seat.officialId, seat.officialName];
						if (display.id !== seat.officialId) {
							forbidden = [seat.officialId, seat.officialName];
						}
					} else if (display.id !== seat.officialId) {
						forbidden = [seat.officialId, seat.officialName];
					}
				} else {
					if (revealActive && revealed.has(seat.seat)) continue;
					forbidden = [
						seat.officialId,
						seat.officialName,
						display.id,
						display.name,
					];
				}
				for (const term of forbidden) {
					expect(
						raw,
						`${player.name} frame leaked ${term} for seat ${seat.seat}`,
					).not.toContain(term);
				}
			}
		}
	}
}

test.describe("M1e.4 full walkthrough", () => {
	test("the full seven-player walkthrough from docs/walkthrough.md runs in table view with two storytellers and passes every leak check", async ({
		browser,
	}) => {
		test.setTimeout(360_000);
		const scenarioFile = resolve(root, "scenarios/walkthrough-setup.json");
		const host: RunningHost = await startHost({
			extraArgs: ["--scenario", scenarioFile],
		});
		let context: BrowserContext | null = null;
		try {
			const metaRes = await fetch(`${host.url}/api/dev/scenario`);
			expect(metaRes.status).toBe(200);
			const meta = (await metaRes.json()) as ScenarioMeta;
			expect(meta.viewers).toHaveLength(9);
			const storytellers = meta.viewers.filter(
				(viewer) => viewer.role === "storyteller",
			);
			expect(storytellers.map((viewer) => viewer.name)).toEqual([
				"Rae",
				"Quinn",
			]);
			const players = meta.viewers.filter(
				(viewer) => viewer.role === "player",
			);
			expect(players).toHaveLength(7);
			for (const seat of SEATS) {
				const player = players.find(
					(viewer) => viewer.seatNumber === seat.seat,
				);
				expect(player?.name).toBe(seat.name);
			}

			context = await browser.newContext({ viewport: TABLE_VIEW });
			const page = await context.newPage();
			page.setDefaultTimeout(30_000);
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			const captures = attachTableCapture(page, meta.tableId, meta.viewers);

			await page.goto(`${host.url}/scenario`);
			await expect(page.getByTestId("scenario-pane")).toHaveCount(9);
			await expect
				.poll(
					() =>
						meta.viewers.filter((viewer) =>
							(captures.get(viewer.name)?.frames ?? []).some(
								(raw) => parseMessage(raw)?.type === "welcome",
							),
						).length,
					{ timeout: 15_000 },
				)
				.toBe(9);

			const panes: Record<string, FrameLocator> = {};
			for (const viewer of meta.viewers) {
				panes[viewer.name] = paneFor(page, paneTitle(viewer));
				await expect(panes[viewer.name]?.getByTestId("board")).toBeVisible();
			}
			const rae = panes.Rae;
			const quinn = panes.Quinn;
			if (!rae || !quinn) throw new Error("Storyteller panes missing");
			const raeSetupToken = storytellers.find(
				(viewer) => viewer.name === "Rae",
			)?.token;
			if (!raeSetupToken) throw new Error("Missing Rae token");

			await test.step("Setup: bluffs and Distribute", async () => {
				for (const frame of [rae, quinn]) {
					for (const seat of SEATS) {
						await expect(
							seatIn(frame, seat.seat).getByTestId("token-official"),
						).toHaveText(seat.officialName);
					}
					await expect(
						seatIn(frame, 3).getByTestId("token-shown"),
					).toHaveCount(0);
					await expect(
						seatIn(frame, 3).getByTestId("reminder-count-badge"),
					).toHaveText("1");
					await expect(
						seatIn(frame, 7).getByTestId("reminder-count-badge"),
					).toHaveText("1");
				}
				for (const seat of SEATS) {
					await expect(
						seatIn(panes[seat.name] ?? rae, seat.seat).getByTestId("token-own"),
					).toHaveCount(0);
				}

				// Before distributing, send Cara the character card she believes she is.
				await wsCommand(host, raeSetupToken, "seat.wake", {
					seatNumbers: [3],
				});
				await expect(seatIn(rae, 3).getByTestId("awake-eye")).toBeVisible();
				const caraSetupCard = await openNightCard(rae, 3);
				await headingButton(caraSetupCard, "you-are").click();
				const setupPicker = caraSetupCard.getByTestId(
					"night-card-character-picker",
				);
				await expect(setupPicker).toBeVisible();
				await setupPicker
					.locator(
						'[data-testid="night-card-character-option"][data-character-id="peeping-tom"]',
					)
					.click();
				await expect(
					caraSetupCard.getByTestId("night-message-chip").last(),
				).toContainText("Peeping Tom");
				await sendOpenNightCard(rae, caraSetupCard);
				const caraSetupPanel = panes.Cara?.getByTestId("player-night-card");
				if (!caraSetupPanel) throw new Error("Missing Cara pane");
				await expect(caraSetupPanel).toBeVisible();
				await caraSetupPanel.getByTestId("player-night-card-close").click();
				await expect(caraSetupPanel).toHaveCount(0);

				await pressKey(rae, "5");
				const setup = rae.getByTestId("setup-screen");
				await expect(setup).toBeVisible();
				for (const [index, id] of ["hero", "bookkeeper", "swordsman"].entries()) {
					await rae
						.locator(`[data-testid="bluff-select"][data-slot="${index}"]`)
						.selectOption(id);
				}
				await setup.getByTestId("distribute-characters").click();
				await expect(
					setup.getByTestId("distribute-characters"),
				).toBeDisabled();
				await pressKey(rae, "Escape");
				await expect(setup).toHaveCount(0);

				for (const seat of SEATS) {
					const frame = panes[seat.name];
					if (!frame) throw new Error(`Missing pane for ${seat.name}`);
					await expect(frame.getByTestId("character-reveal")).toHaveCount(0);
					await expect(frame.getByTestId("acknowledge-character")).toHaveCount(0);
					await expect(
						seatIn(frame, seat.seat).getByTestId("token-own"),
					).toHaveText(displayedToken(seat).name);
					await expect(frame.getByTestId("your-character")).toContainText(
						displayedToken(seat).name,
					);
				}
				await expect(panes.Cara?.getByTestId("board")).not.toContainText(
					"Alcoholic",
				);
				await expect
					.poll(() => ackedCommands(captures, "Rae", "distribute").length)
					.toBe(1);
			});

			await test.step("First night: Rae wakes Dev and sends This is the Demon to Ben", async () => {
				await pressKey(rae, "n");
				await expect(rae.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await expect(quinn.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wakeViaSeatMenu(rae, 4);
				await expect(
					seatIn(quinn, 4).getByTestId("awake-eye"),
				).toBeVisible();

				const card = await openNightCard(rae, 4);
				await headingButton(card, "this-is-the-demon").click();
				const chip = card.getByTestId("night-message-chip").last();
				await expect(chip).toHaveAttribute(
					"data-chip-label",
					"This is the Demon",
				);
				expect(await suggestionNames(chip)).toEqual(["Ben"]);
				await sendOpenNightCard(rae, card);

				const panel = panes.Dev?.getByTestId("player-night-card");
				if (!panel) throw new Error("Missing Dev pane");
				await expect(panel).toBeVisible();
				await expect(
					panel
						.getByTestId("player-night-chip")
						.filter({ hasText: "This is the Demon" }),
				).toBeVisible();
				await expect(
					panel.getByTestId("player-night-chip").filter({ hasText: "Ben" }),
				).toBeVisible();
				await expect(
					seatIn(rae, 4).getByTestId("card-waiting"),
				).toBeVisible();
				await expect(
					seatIn(quinn, 4).getByTestId("card-waiting"),
				).toBeVisible();
			});

			await test.step("First night: Rae wakes Ben and sends Minions and the bluffs", async () => {
				await wakeViaSeatMenu(rae, 2);
				const card = await openNightCard(rae, 2);
				await headingButton(card, "these-are-your-minions").click();
				let chip = card.getByTestId("night-message-chip").last();
				await expect(chip).toHaveAttribute(
					"data-chip-label",
					"These are your Minions",
				);
				expect(await suggestionNames(chip)).toEqual(["Dev"]);
				await headingButton(card, "these-characters-are-not-in-play").click();
				chip = card.getByTestId("night-message-chip").last();
				await expect(chip).toHaveAttribute(
					"data-chip-label",
					"These characters are not in play",
				);
				expect(await suggestionNames(chip)).toEqual([
					"Hero",
					"Bookkeeper",
					"Swordsman",
				]);
				await sendOpenNightCard(rae, card);

				const panel = panes.Ben?.getByTestId("player-night-card");
				if (!panel) throw new Error("Missing Ben pane");
				await expect(panel).toBeVisible();
				await expect(panel).toContainText("These are your Minions");
				await expect(panel).toContainText("Dev");
				await expect(panel).toContainText(
					"These characters are not in play",
				);
				for (const bluff of ["Hero", "Bookkeeper", "Swordsman"]) {
					await expect(panel).toContainText(bluff);
				}
			});

			await test.step("First night: Quinn wakes Fay and Cara and sends 0 to each", async () => {
				await wakeViaNightOrder(quinn, "first", "cook", "Fay");
				await expect(seatIn(quinn, 6).getByTestId("awake-eye")).toBeVisible();
				await expect(panes.Fay?.getByTestId("woke-banner")).toHaveCount(0);
				const fayCard = await openNightCard(quinn, 6);
				await iconButton(fayCard, "0").click();
				await expect(fayCard.getByTestId("night-message-chip")).toHaveAttribute(
					"data-chip-label",
					"0",
				);
				await sendOpenNightCard(quinn, fayCard);
				const fayPanel = panes.Fay?.getByTestId("player-night-card");
				if (!fayPanel) throw new Error("Missing Fay pane");
				await expect(fayPanel).toBeVisible();
				await expect(
					fayPanel.getByTestId("player-night-chip").filter({ hasText: "0" }),
				).toBeVisible();

				await wakeViaSeatMenu(quinn, 3);
				await expect(panes.Cara?.getByTestId("woke-banner")).toHaveCount(0);
				const caraCard = await openNightCard(quinn, 3);
				await iconButton(caraCard, "0").click();
				await sendOpenNightCard(quinn, caraCard);
				const caraPanel = panes.Cara?.getByTestId("player-night-card");
				if (!caraPanel) throw new Error("Missing Cara pane");
				await expect(caraPanel).toBeVisible();
				await expect(
					caraPanel.getByTestId("player-night-chip").filter({ hasText: "0" }),
				).toBeVisible();
				await expect(
					seatIn(rae, 6).getByTestId("card-waiting"),
				).toBeVisible();
				await expect(
					seatIn(rae, 3).getByTestId("card-waiting"),
				).toBeVisible();
			});

			await test.step("First night: Rae wakes Ana, Ana picks Eli and Gus, Rae sends Yes", async () => {
				await wakeViaNightOrder(rae, "first", "clairvoyant", "Ana");
				await expect(panes.Ana?.getByTestId("woke-banner")).toHaveCount(0);
				const card = await openNightCard(rae, 1);
				await headingButton(card, "make-a-choice").click();
				await sendOpenNightCard(rae, card);

				const ana = panes.Ana;
				if (!ana) throw new Error("Missing Ana pane");
				await expect(ana.getByTestId("player-night-card")).toBeVisible();
				await replyWithPlayerPicks(ana, [5, 7]);

				const cardAgain = await openNightCard(rae, 1);
				await iconButton(cardAgain, "yes").click();
				await expect(
					cardAgain.getByTestId("night-message-chip"),
				).toHaveAttribute("data-chip-label", "Yes");
				await sendOpenNightCard(rae, cardAgain);
				const panel = ana.getByTestId("player-night-card");
				await expect(panel).toBeVisible();
				await expect(
					panel.getByTestId("player-night-chip").filter({ hasText: "Yes" }),
				).toBeVisible();
			});

			await test.step("First night: everyone replies Got it", async () => {
				for (const name of ["Dev", "Ben", "Fay", "Cara", "Ana"]) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await replyGotIt(frame);
				}
				for (const seatNumber of [4, 2, 6, 3, 1]) {
					await expect(
						seatIn(rae, seatNumber).getByTestId("card-replied"),
					).toBeVisible();
					await expect(
						seatIn(quinn, seatNumber).getByTestId("card-replied"),
					).toBeVisible();
				}
				await expect
					.poll(() => ackedCommands(captures, "Ana", "night-card.reply").length)
					.toBe(2);
				for (const frame of [rae, quinn]) {
					const card = await openNightCard(frame, 4);
					const sent = card.getByTestId("night-card-sent-entry");
					await expect(sent).toContainText("This is the Demon");
					await expect(sent).toContainText("Ben");
					await card.getByTestId("night-card-close").click();
					await expect(frame.getByTestId("night-card")).toHaveCount(0);
				}
			});

			await test.step("Day 1: Ana and Fay talk in a private conversation", async () => {
				await rae.getByTestId("dawn-button").click();
				await expect(rae.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				const ana = panes.Ana;
				const fay = panes.Fay;
				if (!ana || !fay) throw new Error("Missing panes");
				const menu = await openSeatMenuIn(ana, 6);
				await menu.getByTestId("menu-request-chat").click();
				await expect(ana.getByTestId("seat-menu")).toHaveCount(0);
				await expect(requestCard(fay, "incoming", "Ana")).toBeVisible();
				await pressKey(fay, "1");
				await expect(requestCard(fay, "incoming", "Ana")).toHaveCount(0);
				for (const frame of [ana, fay]) {
					await expect(frame.getByTestId("conversation-overlay")).toBeVisible();
					await expect(memberSquare(frame, "Ana")).toBeVisible();
					await expect(memberSquare(frame, "Fay")).toBeVisible();
				}
				for (const name of ["Ben", "Dev", "Eli", "Gus", "Rae", "Quinn"]) {
					await expect(
						panes[name]?.getByTestId("conversation-overlay"),
					).toHaveCount(0);
				}
				await pressKey(ana, "Backspace");
				await expect(ana.getByTestId("conversation-overlay")).toHaveCount(0);
				// Fay stays in the conversation alone until she leaves too.
				await expect(fay.getByTestId("conversation-overlay")).toBeVisible();
				await expect(memberSquare(fay, "Fay")).toBeVisible();
				await expect(memberSquare(fay, "Ana")).toHaveCount(0);
				await pressKey(fay, "Backspace");
				for (const frame of [ana, fay]) {
					await expect(frame.getByTestId("conversation-overlay")).toHaveCount(
						0,
					);
					const voice = frame.getByTestId("voice-panel");
					await expect(voice).toBeVisible();
					await expect(voice).toContainText("Private Conversations");
					await expect(voice).toContainText("Rooms");
					await expect(frame.getByTestId("square-card")).toHaveCount(0);
					await expect(voice).not.toContainText("You're in the town square");
					await expect(voice).not.toContainText(
						"Everyone in the square hears you",
					);
				}
			});

			await test.step("Day 1: Ben whispers to Cara", async () => {
				const ben = panes.Ben;
				const cara = panes.Cara;
				if (!ben || !cara) throw new Error("Missing panes");
				await pressKey(ben, "Enter");
				const envelope = seatIn(ben, 3).getByTestId("whisper-envelope");
				await expect(envelope).toBeVisible();
				await envelope.click();
				const composer = ben.locator(
					'[data-testid="whisper-composer"][data-recipient="Cara"]',
				);
				await expect(composer).toBeVisible();
				const input = ben.getByTestId("text-input");
				await input.fill(WHISPER_TEXT);
				await ben.getByTestId("text-send").click();
				await expect(
					ben
						.getByTestId("text-panel")
						.getByTestId("text-message")
						.filter({ hasText: WHISPER_TEXT }),
				).toBeVisible();
				const tab = cara
					.getByTestId("text-panel")
					.locator('[data-testid="text-tab"][data-tab="Ben"]');
				await expect(tab).toBeVisible();
				await expect(tab).toHaveAttribute("data-unread", "1");
				await tab.click();
				await expect(tab).toHaveAttribute("data-current", "true");
				await expect(
					cara
						.getByTestId("text-panel")
						.getByTestId("text-message")
						.filter({ hasText: WHISPER_TEXT }),
				).toBeVisible();
				for (const name of ["Ana", "Dev", "Eli", "Fay", "Gus"]) {
					await expect(panes[name]?.locator("body")).not.toContainText(
						WHISPER_TEXT,
					);
				}
			});

			await test.step("Day 1: Fay nominates Eli, the sweep counts 4, Rae marks and executes Eli", async () => {
				const fay = panes.Fay;
				if (!fay) throw new Error("Missing Fay pane");
				const menu = await openSeatMenuIn(fay, 5);
				await menu.getByTestId("menu-i-nominate").click();
				await expect(fay.getByTestId("seat-menu")).toHaveCount(0);
				const request = rae.getByTestId("nomination-request");
				await expect(request).toBeVisible();
				await expect(request).toContainText("Fay");
				await expect(request).toContainText("Eli");
				await request.getByTestId("nomination-request-confirm").click();
				const panel = rae.getByTestId("nomination-panel");
				await expect(panel).toBeVisible();
				await expect(panel.getByTestId("nomination-nominator")).toContainText(
					"Fay",
				);
				await expect(panel.getByTestId("nomination-nominee")).toContainText(
					"Eli",
				);
				await expect(panel.getByTestId("nomination-majority")).toContainText(
					"4 votes",
				);
				for (const frame of [rae, quinn, panes.Ana]) {
					if (!frame) continue;
					await expect(frame.getByTestId("clock-hand-short")).toHaveAttribute(
						"data-seat",
						"6",
					);
					await expect(frame.getByTestId("clock-hand-long")).toHaveAttribute(
						"data-seat",
						"5",
					);
				}
				await panel.getByTestId("nomination-countdown").click();
				const orderPromise = recordSweepOrder(rae, 7, 20_000, page);
				orderPromise.catch(() => {});
				await expect(fay.getByTestId("vote-card")).toBeVisible();
				await focusFrame(fay);
				await fay.locator("body").press("Space");
				for (const name of ["Gus", "Ana", "Cara"]) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(frame.getByTestId("vote-card")).toBeVisible();
					await pressKey(frame, "Space");
				}
				await expect(rae.getByTestId("vote-mark")).toBeEnabled({
					timeout: 15_000,
				});
				expect(await orderPromise).toEqual([6, 7, 1, 2, 3, 4, 5]);
				await expect(
					seatIn(rae, 6).getByTestId("seat-vote-count"),
				).toHaveText("1");
				await expect(
					seatIn(rae, 7).getByTestId("seat-vote-count"),
				).toHaveText("2");
				await expect(
					seatIn(rae, 1).getByTestId("seat-vote-count"),
				).toHaveText("3");
				await expect(
					seatIn(rae, 3).getByTestId("seat-vote-count"),
				).toHaveText("4");
				for (const seatNumber of [2, 4, 5]) {
					await expect(
						seatIn(rae, seatNumber).getByTestId("seat-vote-x"),
					).toBeVisible();
				}
				for (const name of ["Fay", "Gus", "Ana", "Cara"]) {
					await expect
						.poll(
							() => ackedCommands(captures, name, "nomination.hand").length,
						)
						.toBe(1);
				}
				await pressKey(rae, "Space");
				await expect(rae.getByTestId("vote-card")).toHaveAttribute(
					"data-marked",
					"true",
				);
				await expect
					.poll(() => ackedCommands(captures, "Rae", "nomination.mark").length)
					.toBe(1);
				await rae.getByTestId("vote-close").click();
				await expect(rae.getByTestId("vote-card")).toHaveCount(0);

				await executeSeat(rae, 5);
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(seatIn(frame, 5).getByTestId("shroud")).toBeVisible();
					await expect(
						seatIn(frame, 5).getByTestId("ghost-vote-token"),
					).toHaveCount(0);
				}
			});

			await test.step("Night 2: Gus picks Ana and Rae places the Safe reminder", async () => {
				await pressKey(rae, "n");
				await expect(rae.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await wakeViaNightOrder(rae, "other", "friar", "Gus");
				await expect(panes.Gus?.getByTestId("woke-banner")).toHaveCount(0);
				const card = await openNightCard(rae, 7);
				await headingButton(card, "make-a-choice").click();
				await sendOpenNightCard(rae, card);
				const gus = panes.Gus;
				if (!gus) throw new Error("Missing Gus pane");
				await expect(gus.getByTestId("player-night-card")).toBeVisible();
				await replyWithPlayerPicks(gus, [1]);

				await seatIn(rae, 1).getByTestId("add-reminder").click();
				const picker = rae.getByTestId("reminder-picker");
				await expect(picker).toBeVisible();
				await picker
					.locator('[data-testid="reminder-option"][data-reminder-text="Safe"]')
					.click();
				await expect(picker).toBeHidden();
				for (const frame of [rae, quinn]) {
					await expect(
						seatIn(frame, 1).getByTestId("reminder-count-badge"),
					).toBeVisible();
				}
				for (const name of PLAYER_NAMES) {
					await expect(
						seatIn(panes[name] ?? rae, 1).getByTestId("reminder-count-badge"),
					).toHaveCount(0);
				}
			});

			await test.step("Night 2: Ben picks Fay and Rae shrouds Fay, storytellers only until dawn", async () => {
				await wakeViaNightOrder(rae, "other", "devil", "Ben");
				const card = await openNightCard(rae, 2);
				await headingButton(card, "make-a-choice").click();
				await sendOpenNightCard(rae, card);
				const ben = panes.Ben;
				if (!ben) throw new Error("Missing Ben pane");
				await expect(ben.getByTestId("player-night-card")).toBeVisible();
				await replyWithPlayerPicks(ben, [6]);

				const raeToken = storytellers.find(
					(viewer) => viewer.name === "Rae",
				)?.token;
				if (!raeToken) throw new Error("Missing Rae token");
				await wsCommand(host, raeToken, "shroud.set", {
					seatNumber: 6,
					shrouded: true,
				});
				for (const frame of [rae, quinn]) {
					await expect(
						seatIn(frame, 6).getByTestId("shroud"),
					).toBeVisible();
				}
				for (const name of PLAYER_NAMES) {
					await expect(
						seatIn(panes[name] ?? rae, 6).getByTestId("shroud"),
					).toHaveCount(0);
				}
			});

			await test.step("Night 2: Cara is sent 1", async () => {
				await wakeViaSeatMenu(rae, 3);
				const card = await openNightCard(rae, 3);
				await iconButton(card, "1").click();
				await sendOpenNightCard(rae, card);
				const panel = panes.Cara?.getByTestId("player-night-card");
				if (!panel) throw new Error("Missing Cara pane");
				await expect(panel).toBeVisible();
				await expect(
					panel.getByTestId("player-night-chip").filter({ hasText: "1" }),
				).toBeVisible();
			});

			await test.step("Night 2: Ana picks Ben and Dev, Rae sends Yes, and Rae chats with Ana before dawn", async () => {
				await wakeViaNightOrder(rae, "other", "clairvoyant", "Ana");
				const card = await openNightCard(rae, 1);
				await headingButton(card, "make-a-choice").click();
				await sendOpenNightCard(rae, card);
				const ana = panes.Ana;
				if (!ana) throw new Error("Missing Ana pane");
				await expect(ana.getByTestId("player-night-card")).toBeVisible();
				await replyWithPlayerPicks(ana, [2, 4]);

				const cardAgain = await openNightCard(rae, 1);
				await iconButton(cardAgain, "yes").click();
				await sendOpenNightCard(rae, cardAgain);
				const panel = ana.getByTestId("player-night-card");
				await expect(panel).toBeVisible();
				await expect(
					panel
						.getByTestId("player-night-chip")
						.filter({ hasText: "Yes" })
						.last(),
				).toBeVisible();
				await panel.getByTestId("player-night-card-close").click();
				await expect(panel).toHaveCount(0);

				const raeTile = ana
					.locator(".storyteller-tile")
					.filter({ hasText: "Rae" });
				await expect(raeTile).toBeVisible();
				await raeTile.click();
				const request = ana.getByTestId("menu-request-chat");
				await expect(request).toBeVisible();
				await request.click();
				await expect(request).toHaveCount(0);
				await expect(requestCard(rae, "incoming", "Ana")).toBeVisible();
				await pressKey(rae, "1");
				await expect(requestCard(rae, "incoming", "Ana")).toHaveCount(0);
				for (const frame of [rae, ana]) {
					await expect(frame.getByTestId("conversation-overlay")).toBeVisible();
					await expect(memberSquare(frame, "Rae")).toBeVisible();
					await expect(memberSquare(frame, "Ana")).toBeVisible();
				}
				for (const name of ["Ben", "Cara", "Dev", "Eli", "Fay", "Gus"]) {
					await expect(
						panes[name]?.getByTestId("conversation-overlay"),
					).toHaveCount(0);
				}
				await pressKey(rae, "Backspace");
				await expect(rae.getByTestId("conversation-overlay")).toHaveCount(0);
				// Ana stays in the conversation alone until she leaves too.
				await expect(ana.getByTestId("conversation-overlay")).toBeVisible();
				await expect(memberSquare(ana, "Ana")).toBeVisible();
				await expect(memberSquare(ana, "Rae")).toHaveCount(0);
				await pressKey(ana, "Backspace");
				for (const frame of [rae, ana]) {
					await expect(frame.getByTestId("conversation-overlay")).toHaveCount(
						0,
					);
				}
			});

			await test.step("Night 2: at dawn Fay's shroud shows to everyone", async () => {
				await rae.getByTestId("dawn-button").click();
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(frame.getByTestId("phase-indicator")).toHaveAttribute(
						"data-phase",
						"day",
					);
					await expect(seatIn(frame, 6).getByTestId("shroud")).toBeVisible();
					await expect(
						seatIn(frame, 6).getByTestId("ghost-vote-token"),
					).toHaveCount(0);
				}
			});

			await test.step("Day 2: Ana nominates Ben, ghost vote, mark and execute", async () => {
				const ana = panes.Ana;
				if (!ana) throw new Error("Missing Ana pane");
				const menu = await openSeatMenuIn(ana, 2);
				await menu.getByTestId("menu-i-nominate").click();
				await expect(ana.getByTestId("seat-menu")).toHaveCount(0);
				const request = rae.getByTestId("nomination-request");
				await expect(request).toBeVisible();
				await expect(request).toContainText("Ana");
				await expect(request).toContainText("Ben");
				await request.getByTestId("nomination-request-confirm").click();
				const panel = rae.getByTestId("nomination-panel");
				await expect(panel.getByTestId("nomination-nominator")).toContainText(
					"Ana",
				);
				await expect(panel.getByTestId("nomination-nominee")).toContainText(
					"Ben",
				);
				await expect(panel.getByTestId("nomination-majority")).toContainText(
					"3 votes",
				);
				await panel.getByTestId("nomination-countdown").click();
				const orderPromise = recordSweepOrder(rae, 7, 20_000, page);
				orderPromise.catch(() => {});
				const cara = panes.Cara;
				if (!cara) throw new Error("Missing Cara pane");
				await expect(cara.getByTestId("vote-card")).toBeVisible();
				await focusFrame(cara);
				await cara.locator("body").press("Space");
				for (const name of ["Eli", "Gus", "Ana"]) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(frame.getByTestId("vote-card")).toBeVisible();
					await pressKey(frame, "Space");
				}
				await expect(rae.getByTestId("vote-mark")).toBeEnabled({
					timeout: 15_000,
				});
				expect(await orderPromise).toEqual([3, 4, 5, 6, 7, 1, 2]);
				await expect(
					seatIn(rae, 3).getByTestId("seat-vote-count"),
				).toHaveText("1");
				await expect(
					seatIn(rae, 4).getByTestId("seat-vote-x"),
				).toBeVisible();
				await expect(
					seatIn(rae, 5).getByTestId("seat-vote-count"),
				).toHaveText("2");
				await expect(
					seatIn(rae, 6).getByTestId("seat-vote-x"),
				).toBeVisible();
				await expect(
					seatIn(rae, 7).getByTestId("seat-vote-count"),
				).toHaveText("3");
				await expect(
					seatIn(rae, 1).getByTestId("seat-vote-count"),
				).toHaveText("4");
				await expect(
					seatIn(rae, 2).getByTestId("seat-vote-x"),
				).toBeVisible();
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(
						seatIn(frame, 5).getByTestId("ghost-vote-token"),
					).toBeVisible();
					await expect(
						seatIn(frame, 6).getByTestId("ghost-vote-token"),
					).toHaveCount(0);
				}
				for (const [name, expected] of [
					["Cara", 2],
					["Eli", 1],
					["Gus", 2],
					["Ana", 2],
				] as const) {
					await expect
						.poll(
							() => ackedCommands(captures, name, "nomination.hand").length,
						)
						.toBe(expected);
				}
				await pressKey(rae, "Space");
				await expect(rae.getByTestId("vote-card")).toHaveAttribute(
					"data-marked",
					"true",
				);
				await expect
					.poll(() => ackedCommands(captures, "Rae", "nomination.mark").length)
					.toBe(2);
				await rae.getByTestId("vote-close").click();
				await expect(rae.getByTestId("vote-card")).toHaveCount(0);

				await executeSeat(rae, 2);
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(seatIn(frame, 2).getByTestId("shroud")).toBeVisible();
					await expect(
						seatIn(frame, 2).getByTestId("ghost-vote-token"),
					).toHaveCount(0);
					await expect(
						seatIn(frame, 5).getByTestId("ghost-vote-token"),
					).toBeVisible();
					await expect(
						seatIn(frame, 6).getByTestId("ghost-vote-token"),
					).toHaveCount(0);
				}

				// Before the reveal, player boards show only their own displayed
				// character token and no reminders.
				for (const seat of SEATS) {
					const frame = panes[seat.name];
					if (!frame) throw new Error(`Missing ${seat.name} pane`);
					const boardText = await frame.getByTestId("board").innerText();
					const display = displayedToken(seat);
					expect(boardText).toContain(display.name);
					if (display.id !== seat.officialId) {
						expect(boardText).not.toContain(seat.officialName);
					}
					for (const token of SEATS) {
						if (token.seat === seat.seat) continue;
						expect(boardText).not.toContain(token.officialName);
						expect(boardText).not.toContain(displayedToken(token).name);
					}
					for (const reminder of ["Red Herring", "Is The Alcoholic", "Safe"]) {
						expect(boardText).not.toContain(reminder);
					}
				}
			});

			await test.step("End: grimoire reveal halts after two seats and resumes, Good Wins, New game", async () => {
				await pressKey(rae, "g");
				const panel = rae.getByTestId("reveal-panel");
				await expect(panel).toBeVisible();
				await expect(panel).toHaveAttribute("data-phase", "countdown");
				await expect(panel).toHaveAttribute("data-phase", "revealing", {
					timeout: 12_000,
				});
				await rae.locator("body").evaluate(async () => {
					const deadline = Date.now() + 5_000;
					while (Date.now() < deadline) {
						const revealed = document.querySelectorAll(
							'[data-testid="seat"][data-revealed="true"]',
						);
						if (revealed.length >= 2) {
							const halt = document.querySelector(
								'[data-testid="reveal-halt"]',
							);
							if (halt instanceof HTMLElement) {
								halt.click();
								return;
							}
						}
						await new Promise((resolve) => setTimeout(resolve, 20));
					}
					throw new Error("Reveal never reached two seats");
				});
				await expect(panel).toHaveAttribute("data-phase", "halted");
				const revealedSeats = () =>
					rae
						.locator('[data-testid="seat"][data-revealed="true"]')
						.evaluateAll((elements) =>
							elements.map((element) =>
								Number(element.getAttribute("data-seat")),
							),
						);
				expect(await revealedSeats()).toEqual([1, 2]);
				await page.waitForTimeout(1_300);
				expect(await revealedSeats()).toEqual([1, 2]);
				for (const frame of [rae, panes.Ana]) {
					if (!frame) continue;
					await expect(
						seatIn(frame, 1).getByTestId("token-reveal"),
					).toHaveAttribute("data-character-id", "clairvoyant");
					await expect(
						seatIn(frame, 2).getByTestId("token-reveal"),
					).toHaveAttribute("data-character-id", "devil");
					for (const seatNumber of [3, 4, 5, 6, 7]) {
						await expect(
							seatIn(frame, seatNumber).getByTestId("token-reveal"),
						).toHaveCount(0);
					}
				}
				await expect
					.poll(() => ackedCommands(captures, "Rae", "reveal.halt").length)
					.toBe(1);
				await panel.getByTestId("reveal-resume").click();
				await expect(panel).toHaveAttribute("data-phase", "revealing");
				await expect(panel).toHaveAttribute("data-phase", "complete", {
					timeout: 15_000,
				});
				for (const frame of [rae, quinn, panes.Cara, panes.Gus]) {
					if (!frame) continue;
					for (const seat of SEATS) {
						const token = seatIn(frame, seat.seat).getByTestId("token-reveal");
						await expect(token).toBeVisible();
						await expect(token).toHaveAttribute(
							"data-character-id",
							seat.officialId,
						);
						await expect(token).toContainText(seat.officialName);
					}
					await expect(frame.getByTestId("token-face-down")).toHaveCount(0);
				}

				await pressKey(rae, "w");
				const chooser = rae.getByTestId("game-result-panel");
				await expect(chooser).toBeVisible();
				await chooser.getByTestId("victory-good").click();
				await expect(chooser).toHaveCount(0);
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					const banner = frame.getByTestId("victory-banner");
					await expect(banner).toBeVisible();
					await expect(banner).toHaveAttribute("data-winner", "good");
					await expect(frame.getByTestId("victory-title")).toHaveText(
						"Good Wins",
					);
				}
				await expect
					.poll(() => ackedCommands(captures, "Rae", "victory.show").length)
					.toBeGreaterThanOrEqual(1);

				await rae.getByTestId("new-game-button").click();
				const dialog = rae.getByTestId("new-game-dialog");
				await expect(dialog).toBeVisible();
				await expect(dialog.getByTestId("new-game-pack")).toHaveValue(
					"issues-arising",
				);
				await dialog.getByTestId("confirm-new-game").click();
				await expect(dialog).toHaveCount(0);
				await expect
					.poll(
						() =>
							meta.viewers.filter(
								(viewer) =>
									receivedOfType(captures, viewer.name, "new_game").length > 0,
							).length,
						{ timeout: 10_000 },
					)
					.toBe(9);
				const newGameIds = meta.viewers.map((viewer) =>
					String(receivedOfType(captures, viewer.name, "new_game")[0]?.gameId),
				);
				expect(new Set(newGameIds).size).toBe(1);
				expect(newGameIds[0]).not.toBe(meta.gameId);
				for (const viewer of meta.viewers) {
					const newGame = receivedOfType(captures, viewer.name, "new_game")[0];
					expect(newGame?.packId).toBe("issues-arising");
					expect(String(newGame?.manifestHash)).toMatch(/^[0-9a-f]{64}$/);
					expect(captures.get(viewer.name)?.connections).toBe(1);
					const lastView = eventViews(captures, viewer.name).at(-1);
					expect(lastView?.gameId).toBe(newGameIds[0]);
					expect(lastView?.tableId).toBe(meta.tableId);
				}
				for (const name of ALL_NAMES) {
					const frame = panes[name];
					if (!frame) throw new Error(`Missing ${name} pane`);
					await expect(frame.getByTestId("victory-banner")).toHaveCount(0);
					await expect(frame.getByTestId("token-official")).toHaveCount(0);
					await expect(frame.getByTestId("token-reveal")).toHaveCount(0);
					await expect(frame.getByTestId("shroud")).toHaveCount(0);
					await expect(frame.getByTestId("ghost-vote-token")).toHaveCount(0);
					await expect(frame.getByTestId("reminder-count-badge")).toHaveCount(
						0,
					);
					await expect(frame.getByTestId("token-own")).toHaveCount(0);
					await expect(frame.getByTestId("player-night-card")).toHaveCount(0);
					await expect(frame.getByTestId("phase-indicator")).toHaveAttribute(
						"data-phase",
						"day",
					);
					await expect(frame.getByTestId("seat")).toHaveCount(7);
					for (const seat of SEATS) {
						const seatElement = seatIn(frame, seat.seat);
						await expect(seatElement).toHaveAttribute("data-occupied", "true");
						await expect(
							seatElement.getByTestId("seat-nameplate"),
						).toContainText(seat.name);
					}
				}
				await expect(rae.getByTestId("new-game-button")).toHaveCount(0);
				await expect(quinn.getByTestId("new-game-button")).toHaveCount(0);
			});

			checkLeakChecks(captures, meta.viewers);
			expect(errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});
});
