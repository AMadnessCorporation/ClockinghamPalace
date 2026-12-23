import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	acceptRequest,
	type CapturedTraffic,
	conversationRow,
	expectInSquare,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
	requestCard,
	requestChatFromSeatMenu,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

type SessionView = {
	participants: Array<{ name: string; role: string; room?: string }>;
	conversations: Array<{ id: string; members: Array<{ name: string }> }>;
	requests: Array<{ id: string; name: string }>;
};

async function storedToken(page: Page): Promise<string> {
	return page.evaluate(() => {
		for (let index = 0; index < window.localStorage.length; index += 1) {
			const key = window.localStorage.key(index);
			if (!key?.startsWith("clockingham:")) continue;
			try {
				const parsed = JSON.parse(
					window.localStorage.getItem(key) ?? "",
				) as { token?: unknown };
				if (typeof parsed.token === "string") return parsed.token;
			} catch {
				// Ignore values that are not JSON.
			}
		}
		throw new Error("stored session missing");
	});
}

async function sessionView(
	host: RunningHost,
	token: string,
): Promise<SessionView> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/session`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	expect(res.status).toBe(200);
	return ((await res.json()) as { table: SessionView }).table;
}

// A second socket for an existing session, to send frames the client no longer sends.
async function socketFrames(
	page: Page,
	tableId: string,
	token: string,
	frame: Record<string, unknown>,
	waitForReply: boolean,
): Promise<Array<Record<string, unknown>>> {
	return page.evaluate(
		async ({ token, frame, waitForReply, tableId }) => {
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(
				`${proto}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`,
			);
			const received: Array<Record<string, unknown>> = [];
			return await new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("WebSocket timed out"));
				}, 5000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ type: "auth", token }));
				});
				ws.addEventListener("message", (event) => {
					const message = JSON.parse(String(event.data)) as Record<
						string,
						unknown
					>;
					if (message.type === "welcome") {
						ws.send(JSON.stringify(frame));
						if (!waitForReply) {
							setTimeout(() => {
								clearTimeout(timer);
								ws.close();
								resolve(received);
							}, 400);
						}
						return;
					}
					received.push(message);
					if (
						waitForReply &&
						(message.type === "ack" || message.type === "reject")
					) {
						clearTimeout(timer);
						ws.close();
						resolve(received);
					}
				});
				ws.addEventListener("error", () => {
					clearTimeout(timer);
					reject(new Error("WebSocket error"));
				});
			});
		},
		{ token, frame, waitForReply, tableId },
	);
}

async function commandOverSocket(
	page: Page,
	tableId: string,
	token: string,
	command: string,
	payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const replies = await socketFrames(
		page,
		tableId,
		token,
		{ type: "command", command, payload, clientMessageId: "pt1-socket" },
		true,
	);
	return (
		replies.find((reply) => reply.type === "ack" || reply.type === "reject") ??
		{}
	);
}

async function frameOverSocket(
	page: Page,
	tableId: string,
	token: string,
	frame: Record<string, unknown>,
): Promise<void> {
	await socketFrames(page, tableId, token, frame, false);
}

function textMessage(page: Page, text: string): Locator {
	return page
		.getByTestId("text-panel")
		.getByTestId("text-message")
		.filter({ hasText: text });
}

async function selectTextTab(page: Page, name: string): Promise<void> {
	const tab = page
		.getByTestId("text-panel")
		.locator(`[data-testid="text-tab"][data-tab="${name}"]`);
	await tab.click();
	await expect(tab).toHaveAttribute("data-current", "true");
}

async function sendText(page: Page, text: string): Promise<void> {
	await page.getByTestId("text-input").fill(text);
	await page.getByTestId("text-send").click();
}

type TileLook = {
	conversation: string | null;
	dimmed: string | null;
	opacity: string;
	outlineColor: string;
	outlineStyle: string;
	outlineWidth: string;
	background: string;
};

async function tileLooks(page: Page, seatNumber: number): Promise<TileLook> {
	return seatLocator(page, seatNumber)
		.getByTestId("seat-tile")
		.evaluate((element) => {
			const style = window.getComputedStyle(element);
			return {
				conversation: element.getAttribute("data-conversation"),
				dimmed: element.getAttribute("data-dimmed"),
				opacity: style.opacity,
				outlineColor: style.outlineColor,
				outlineStyle: style.outlineStyle,
				outlineWidth: style.outlineWidth,
				background: `${style.backgroundColor}|${style.backgroundImage}`,
			};
		});
}

const AMBER = "rgb(240, 180, 90)";

// A player in a room has the room mark and a tile that names the room.
async function expectRoomTile(page: Page, seatNumber: number) {
	const seat = seatLocator(page, seatNumber);
	await expect(seat.getByTestId("seat-tile")).toHaveAttribute("data-dimmed", "true");
	await expect(seat.getByTestId("room-marker")).toHaveText("Tavern");
}

// Outside a conversation the room look dims the tile, as before this chunk.
async function expectDimmedTile(page: Page, seatNumber: number) {
	await expect
		.poll(async () =>
			seatLocator(page, seatNumber)
				.getByTestId("seat-tile")
				.evaluate((element) => Number(window.getComputedStyle(element).opacity) < 1),
		)
		.toBe(true);
}

async function expectConversationTile(page: Page, seatNumber: number) {
	const look = await tileLooks(page, seatNumber);
	expect(look, `seat ${seatNumber} conversation mark`).toMatchObject({
		conversation: "true",
		outlineColor: AMBER,
		outlineStyle: "solid",
	});
	expect(Number.parseFloat(look.outlineWidth)).toBeGreaterThanOrEqual(2);
}

function collectChatLeaks(capture: CapturedTraffic): string[] {
	const leaks: string[] = [];
	const inspect = (value: unknown, path: string) => {
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				inspect(item, `${path}[${index}]`);
			});
			return;
		}
		if (!value || typeof value !== "object") return;
		const object = value as Record<string, unknown>;
		if (Array.isArray(object.conversations) && object.conversations.length > 0) {
			leaks.push(`${path}.conversations=${JSON.stringify(object.conversations)}`);
		}
		if (Array.isArray(object.requests) && object.requests.length > 0) {
			leaks.push(`${path}.requests=${JSON.stringify(object.requests)}`);
		}
		for (const [key, child] of Object.entries(object)) inspect(child, `${path}.${key}`);
	};
	for (const text of [...capture.wsFrames, ...capture.apiBodies]) {
		try {
			inspect(JSON.parse(text), "wire");
		} catch {
			// Not a JSON frame.
		}
	}
	return leaks;
}

function roomRow(page: Page, room: string): Locator {
	return page.locator(`[data-action="room-${room}"]`);
}

test.describe("PT1 playtest fixes: chat and seats", () => {
	test("public and spectator messages show the sender's name on every screen, including the sender's own", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			const publicText = "board-greeting-one";
			await selectTextTab(ines.page, "Public");
			await sendText(ines.page, publicText);
			for (const page of [ines.page, teo.page, sora.page, rae.page]) {
				await selectTextTab(page, "Public");
				await expect(textMessage(page, publicText)).toBeVisible();
				await expect(textMessage(page, publicText).locator(".text-message-from")).toHaveText(
					/^Ines/,
				);
			}

			const spectatorText = "side-notes-two";
			await selectTextTab(sora.page, "Spectators");
			await sendText(sora.page, spectatorText);
			await selectTextTab(rae.page, "Spectators");
			await expect(textMessage(rae.page, spectatorText).locator(".text-message-from")).toHaveText(
				/^Sora/,
			);
			await expect(textMessage(sora.page, spectatorText).locator(".text-message-from")).toHaveText(
				/^Sora/,
			);
			await expect(teo.page.getByTestId("text-panel")).not.toContainText(spectatorText);
			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("before the game the storyteller requests a chat and messages a seated player from the seat menu and the Enter icons", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			await expect(rae.page.getByTestId("phase-indicator")).toContainText(/setup/i);

			// Seat menu: Request private chat.
			await clickSeatTile(rae.page, 1);
			const menu = rae.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-request-chat")).toBeVisible();
			await expect(menu.getByTestId("menu-message")).toBeVisible();
			await menu.getByTestId("menu-request-chat").click();
			await expect(requestCard(rae.page, "outgoing", "Ines")).toBeVisible();
			await acceptRequest(ines.page, "Rae");
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("conversation-overlay")).toBeVisible();
				await expect(page.getByTestId("conversation-member")).toHaveCount(2);
			}
			await ines.page.getByTestId("conversation-leave").click();
			await expectInSquare(ines.page);
			await rae.page.keyboard.press("Backspace");
			await expectInSquare(rae.page);

			// Seat menu: Message opens the player's thread and the text arrives.
			await clickSeatTile(rae.page, 1);
			await rae.page.getByTestId("seat-menu").getByTestId("menu-message").click();
			await expect(rae.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(
				rae.page.locator('[data-testid="whisper-composer"][data-recipient="Ines"]'),
			).toBeVisible();
			await sendText(rae.page, "pre-game-note");
			await selectTextTab(ines.page, "Rae");
			await expect(textMessage(ines.page, "pre-game-note")).toBeVisible();
			await expect(teo.page.getByTestId("text-panel")).not.toContainText("pre-game-note");

			// Enter icons: the bubble requests a chat with the other seated player.
			await rae.page.keyboard.press("Enter");
			const bubble = seatLocator(rae.page, 2).getByTestId("chat-bubble");
			await expect(bubble).toBeVisible();
			await bubble.click();
			await expect(requestCard(rae.page, "outgoing", "Teo")).toBeVisible();
			await expect(requestCard(teo.page, "incoming", "Rae")).toBeVisible();

			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("clicking or tapping outside an open seat menu or storyteller menu closes it without triggering what was under the click", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			// Storyteller seat menu: a click on another seat closes it and does not open that seat's menu.
			await clickSeatTile(rae.page, 1);
			await expect(rae.page.locator("#seat-menu-1")).toBeVisible();
			await clickSeatTile(rae.page, 2);
			await expect(rae.page.getByTestId("seat-menu")).toHaveCount(0);
			await clickSeatTile(rae.page, 2);
			await expect(rae.page.locator("#seat-menu-2")).toBeVisible();
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.getByTestId("seat-menu")).toHaveCount(0);

			// Storyteller menu: a click on a seat closes it without opening a seat menu.
			await rae.page.locator(".storyteller-tile").filter({ hasText: "Quinn" }).click();
			await expect(rae.page.getByTestId("storyteller-menu")).toBeVisible();
			await clickSeatTile(rae.page, 2);
			await expect(rae.page.getByTestId("storyteller-menu")).toHaveCount(0);
			await expect(rae.page.getByTestId("seat-menu")).toHaveCount(0);

			// Player storyteller menu: a click on the player's own tile closes it and does not raise a hand.
			await ines.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await expect(ines.page.getByTestId("storyteller-menu")).toBeVisible();
			await clickSeatTile(ines.page, 1);
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);
			await expect(seatLocator(ines.page, 1).getByTestId("seat-vote-hand")).toHaveCount(0);
			await expect(seatLocator(teo.page, 1).getByTestId("seat-vote-hand")).toHaveCount(0);

			// Player seat menu: a click on the storyteller's tile closes it without opening that menu.
			await clickSeatTile(ines.page, 2);
			await expect(ines.page.locator("#seat-menu-2")).toBeVisible();
			await ines.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);

			// The board still answers the next click.
			await ines.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await expect(ines.page.getByTestId("storyteller-menu")).toBeVisible();
			await ines.page.getByTestId("board").click({ position: { x: 700, y: 440 } });
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);

			// Clicking the text box with a menu open closes the menu and still
			// leaves the text box ready to type in.
			await ines.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await expect(ines.page.getByTestId("storyteller-menu")).toBeVisible();
			await ines.page.getByTestId("text-input").click();
			await expect(ines.page.getByTestId("storyteller-menu")).toHaveCount(0);
			await expect(ines.page.getByTestId("text-input")).toBeFocused();

			// A tap outside closes a phone player's menu too.
			const phone = await joinPlayer(browser, host, "Juno", 3, PHONE, {
				hasTouch: true,
				isMobile: true,
			});
			contexts.push(phone.context);
			const raeTile = phone.page.locator(".storyteller-tile").filter({ hasText: "Rae" });
			await raeTile.tap();
			await expect(phone.page.getByTestId("storyteller-menu")).toBeVisible();
			await seatLocator(phone.page, 3).getByTestId("seat-tile").tap();
			await expect(phone.page.getByTestId("storyteller-menu")).toHaveCount(0);
			await expect(seatLocator(phone.page, 3).getByTestId("seat-vote-hand")).toHaveCount(0);

			for (const participant of [ines, teo, rae, quinn, phone]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a seated player leaves their own seat before Distribute characters, and after that only the storyteller can", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const inesToken = await storedToken(ines.page);

			// The host lets a player unseat only themselves.
			const other = await commandOverSocket(rae.page, host.tableId, inesToken, "seat.leave", { seatNumber: 2 });
			expect(other).toMatchObject({ type: "reject", code: "NOT_YOUR_SEAT" });
			const storytellerOnly = await commandOverSocket(rae.page, host.tableId, inesToken, "seat.unseat", { seatNumber: 1 });
			expect(storytellerOnly).toMatchObject({ type: "reject", code: "FORBIDDEN" });
			await expect(seatLocator(rae.page, 1)).toHaveAttribute("data-occupied", "true");

			// Leave seat from the player's own seat menu.
			await clickSeatTile(ines.page, 1);
			const menu = ines.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-leave-seat")).toHaveText("Leave seat");
			await menu.getByTestId("menu-leave-seat").click();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(seatLocator(ines.page, 1)).toHaveAttribute("data-occupied", "false");
			await expect(seatLocator(rae.page, 1)).toHaveAttribute("data-occupied", "false");
			await expect(ines.page.getByTestId("board")).toContainText("Pick a seat");
			await expect(ines.page.getByTestId("conversation-overlay")).toHaveCount(0);

			// Ines sits back down.
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
			await expect(seatLocator(rae.page, 1)).toHaveAttribute("data-occupied", "true");

			// After Distribute characters there is no Leave seat and the host refuses.
			await rae.page.keyboard.press("5");
			await rae.page.getByTestId("distribute-characters").click();
			// The host's reply closes setup; reopened, the button is still disabled.
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			await rae.page.keyboard.press("5");
			await expect(rae.page.getByTestId("distribute-characters")).toBeDisabled();
			await rae.page.keyboard.press("Escape");
			await clickSeatTile(ines.page, 1);
			await expect(ines.page.getByTestId("seat-menu")).toBeVisible();
			await expect(ines.page.getByTestId("menu-leave-seat")).toHaveCount(0);
			const afterDistribute = await commandOverSocket(rae.page, host.tableId, inesToken, "seat.leave", { seatNumber: 1 });
			expect(afterDistribute).toMatchObject({ type: "reject" });
			await expect(seatLocator(rae.page, 1)).toHaveAttribute("data-occupied", "true");

			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player in a private conversation gets an amber tile outline and tint that only people who can see the conversation receive, and a player in a room keeps the room look", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const bram = await joinPlayer(browser, host, "Bram", 3);
			contexts.push(bram.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			const plain = await tileLooks(teo.page, 1);
			expect(plain.conversation).toBeNull();

			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			for (const [page, label] of [
				[ines.page, "Ines"],
				[teo.page, "Teo"],
				[bram.page, "Bram"],
				[sora.page, "Sora"],
				[rae.page, "Rae"],
			] as const) {
				for (const seat of [1, 2]) {
					await expectConversationTile(page, seat);
				}
				const outside = await tileLooks(page, 3);
				expect(outside.conversation, `${label} seat 3`).toBeNull();
				expect(outside.background, `${label} seat 3 tint`).toBe(plain.background);
			}
			const marked = await tileLooks(bram.page, 1);
			expect(marked.background).not.toBe(plain.background);
			for (const participant of [ines, teo, bram, sora, rae]) {
				expect((await tileLooks(participant.page, 1)).dimmed).toBeNull();
			}

			// Leaving takes the mark off everywhere.
			await ines.page.getByTestId("conversation-leave").click();
			for (const page of [ines.page, bram.page]) {
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
				await expect
					.poll(async () => (await tileLooks(page, 1)).conversation)
					.toBeNull();
			}
			await expect
				.poll(async () => (await tileLooks(bram.page, 1)).conversation)
				.toBeNull();
			// The remaining member leaves too, ending the conversation.
			await teo.page.keyboard.press("Backspace");
			await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(teo.page);
			for (const outsider of [ines, bram]) {
				await expect
					.poll(async () => (await tileLooks(outsider.page, 2)).conversation)
					.toBeNull();
			}

			// A storyteller chat marks nothing for players outside it and sends them nothing.
			const boardsBefore = new Map<Page, string>();
			for (const outsider of [ines, bram]) {
				boardsBefore.set(outsider.page, await outsider.page.getByTestId("board").innerHTML());
				outsider.capture.wsFrames.length = 0;
				outsider.capture.apiBodies.length = 0;
			}
			await teo.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await teo.page.getByTestId("menu-request-chat").click();
			await acceptRequest(rae.page, "Teo");
			await expect(rae.page.getByTestId("conversation-overlay")).toBeVisible();
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
			await expectConversationTile(rae.page, 2);
			await expectConversationTile(teo.page, 2);
			await expectConversationTile(sora.page, 2);
			for (const outsider of [ines, bram]) {
				const label = outsider === ines ? "Ines" : "Bram";
				await expect(outsider.page.getByTestId("conversation-overlay")).toHaveCount(0);
				expect((await tileLooks(outsider.page, 2)).conversation).toBeNull();
				expect(await outsider.page.getByTestId("board").innerHTML()).toBe(boardsBefore.get(outsider.page));
				expect(collectChatLeaks(outsider.capture), `${label} leak`).toEqual([]);
			}
			await expect(
				sora.page.locator('[data-testid="conversation-row"]').filter({ hasText: "Teo" }),
			).toBeVisible();
			// A room changes the tile for everyone, with no conversation mark.
			await teo.page.getByTestId("conversation-leave").click();
			await rae.page.keyboard.press("Backspace");
			await expect(
				rae.page.locator('[data-testid="conversation-row"]').filter({ hasText: "Teo" }),
			).toHaveCount(0);
			for (const outsider of [ines, teo]) {
				outsider.capture.wsFrames.length = 0;
				outsider.capture.apiBodies.length = 0;
			}
			await roomRow(bram.page, "Tavern").click();
			await expect(roomRow(bram.page, "Tavern")).toContainText("Bram");
			for (const page of [ines.page, teo.page, bram.page, sora.page, rae.page]) {
				await expectRoomTile(page, 3);
				await expectDimmedTile(page, 3);
				expect((await tileLooks(page, 3)).conversation).toBeNull();
			}

			// In a room and a storyteller chat at once: the conversation look wins
			// for those who see the chat, the tile still reads as in the room, and
			// the players outside the chat learn nothing about it.
			await bram.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await bram.page.getByTestId("menu-request-chat").click();
			await acceptRequest(rae.page, "Bram");
			for (const page of [bram.page, rae.page]) {
				await expect(page.getByTestId("conversation-overlay")).toBeVisible();
				await expectConversationTile(page, 3);
				const look = await tileLooks(page, 3);
				expect(look.dimmed).toBe("true");
				expect(Number.parseFloat(look.opacity)).toBe(1);
				await expectRoomTile(page, 3);
			}
			for (const page of [ines.page, teo.page]) {
				expect((await tileLooks(page, 3)).conversation).toBeNull();
				await expectRoomTile(page, 3);
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
			}
			expect(collectChatLeaks(ines.capture), "Ines leak").toEqual([]);
			expect(collectChatLeaks(teo.capture), "Teo leak").toEqual([]);

			// Leaving the room and the chat clears both.
			await rae.page.keyboard.press("Backspace");
			await bram.page.getByTestId("conversation-leave").click();
			await roomRow(bram.page, "square").click();
			for (const page of [ines.page, bram.page]) {
				await expect
					.poll(async () => {
						const look = await tileLooks(page, 3);
						return `${look.dimmed}|${look.conversation}`;
					})
					.toBe("null|null");
				await expect(seatLocator(page, 3).getByTestId("room-marker")).toHaveCount(0);
			}

			for (const participant of [ines, teo, bram, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("tapping your own tile always opens its own menu, whose hand item raises and lowers a hand, in every phase and mode except a night-card pick", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const ownMenu = () => ines.page.getByTestId("seat-menu");
			const ownTile = () => seatLocator(ines.page, 1).getByTestId("seat-tile");

			// Night: the menu opens with no night card yet.
			await rae.page.keyboard.press("n");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await ownTile().click();
			await expect(ownMenu()).toHaveAttribute("data-seat", "1");
			await expect(ownMenu().getByTestId("menu-night-card")).toHaveCount(0);
			await expect(ownMenu().getByTestId("menu-hand")).toHaveText("Raise hand");
			await ines.page.keyboard.press("Escape");

			// Day: the hand item raises and lowers a hand; Space still works.
			await rae.page.getByTestId("dawn-button").click();
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await ownTile().click();
			await expect(ownMenu().getByTestId("menu-hand")).toHaveText("Raise hand");
			await ownMenu().getByTestId("menu-hand").click();
			await expect(ownMenu()).toHaveCount(0);
			await expect(seatLocator(teo.page, 1).getByTestId("seat-vote-hand")).toBeVisible();
			await ownTile().click();
			await expect(ownMenu().getByTestId("menu-hand")).toHaveText("Lower hand");
			await ownMenu().getByTestId("menu-hand").click();
			await expect(seatLocator(ines.page, 1).getByTestId("seat-vote-hand")).toHaveCount(0);
			await ines.page.keyboard.press("Space");
			await expect(seatLocator(ines.page, 1).getByTestId("seat-vote-hand")).toBeVisible();
			await expect(seatLocator(teo.page, 1).getByTestId("seat-vote-hand")).toBeVisible();
			await ines.page.keyboard.press("Space");
			await expect(seatLocator(ines.page, 1).getByTestId("seat-vote-hand")).toHaveCount(0);
			await expect(seatLocator(teo.page, 1).getByTestId("seat-vote-hand")).toHaveCount(0);

			// A frozen pointing round: the own tile still opens the menu and
			// nothing points at the player's own seat.
			await rae.page.getByTestId("storytelling-controls").click();
			await rae.page.getByTestId("toolbar-pointing").click();
			const panel = rae.page.getByTestId("pointing-panel");
			await panel.getByTestId("pointing-countdown").click();
			await expect(ines.page.getByTestId("pointing-countdown-display")).toHaveText(
				"FREEZE",
				{ timeout: 20_000 },
			);
			await ownTile().click();
			await expect(ownMenu()).toHaveAttribute("data-seat", "1");
			await expect(ownMenu().getByTestId("menu-hand")).toHaveText("Raise hand");
			await expect(seatLocator(rae.page, 1).getByTestId("pointing-hand")).toHaveCount(0);
			await ines.page.keyboard.press("Escape");
			await panel.getByTestId("pointing-close").click();

			// A night card adds a Night card item that opens the card; in pick
			// mode the own tile picks the player instead of opening the menu.
			await rae.page.keyboard.press("n");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(rae.page, 1);
			await rae.page.getByTestId("menu-wake").click();
			const eye = seatLocator(rae.page, 1).getByTestId("awake-eye");
			await expect(eye).toBeVisible();
			await eye.click();
			const card = rae.page.getByTestId("night-card");
			await card
				.locator('[data-testid="night-card-heading"][data-heading="make-a-choice"]')
				.click();
			await card.getByTestId("night-card-send").click();
			const playerCard = ines.page.getByTestId("player-night-card");
			await expect(playerCard).toBeVisible();
			await playerCard.getByTestId("player-night-card-close").click();
			await expect(playerCard).toHaveCount(0);
			await ownTile().click();
			await ownMenu().getByTestId("menu-night-card").click();
			await expect(playerCard).toBeVisible();
			await playerCard
				.locator('[data-testid="player-night-reply"][data-reply="player"]')
				.click();
			await expect(ines.page.getByTestId("player-night-pick-hint")).toBeVisible();
			await ownTile().click();
			await expect(
				ines.page
					.locator('[data-testid="player-night-response-chip"]')
					.filter({ hasText: "Ines" }),
			).toBeVisible();
			await expect(ownMenu()).toHaveCount(0);

			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("at night players cannot request or accept private conversations or enter rooms, night ends player conversations and rooms, and storyteller chats carry on", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const bram = await joinPlayer(browser, host, "Bram", 3);
			contexts.push(bram.context);
			const juno = await joinPlayer(browser, host, "Juno", 4);
			contexts.push(juno.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);
			const inesToken = await storedToken(ines.page);
			const teoToken = await storedToken(teo.page);

			// By day everything is open.
			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await teo.page.getByTestId("conversation-leave").click();
			await ines.page.getByTestId("conversation-leave").click();
			await expectInSquare(ines.page);
			// A request still waiting when night falls.
			await requestChatFromSeatMenu(bram.page, 1);
			await expect(requestCard(ines.page, "incoming", "Bram")).toBeVisible();
			await roomRow(bram.page, "Tavern").click();
			await expect(roomRow(bram.page, "Tavern")).toContainText("Bram");
			await juno.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await juno.page.getByTestId("menu-request-chat").click();
			await acceptRequest(rae.page, "Juno");
			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await expect(conversationRow(rae.page, ["Ines", "Teo"])).toBeVisible();

			// Night.
			await rae.page.keyboard.press("n");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute("data-phase", "night");
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
				await expectInSquare(page);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(bram.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(bram.page);
			await expect(
				rae.page.locator('[data-testid="conversation-row"]').filter({ hasText: "Ines" }),
			).toHaveCount(0);
			await expect(juno.page.getByTestId("conversation-overlay")).toBeVisible();
			await expect(juno.page.getByTestId("conversation-add-player")).toHaveCount(0);
			await expect(
				rae.page.locator('[data-testid="conversation-row"]').filter({ hasText: "Juno" }),
			).toBeVisible();

			// The client hides the request buttons and disables the rooms.
			await clickSeatTile(ines.page, 2);
			await expect(ines.page.getByTestId("seat-menu")).toBeVisible();
			await expect(ines.page.getByTestId("menu-request-chat")).toHaveCount(0);
			await ines.page.keyboard.press("Escape");
			await ines.page.keyboard.press("Enter");
			await expect(ines.page.getByTestId("chat-bubble")).toHaveCount(0);
			await expect(seatLocator(ines.page, 2).getByTestId("whisper-envelope")).toBeVisible();
			for (const room of ["Tavern", "Orchard", "Mill", "Chapel"]) {
				await expect(roomRow(ines.page, room)).toBeDisabled();
			}
			await expect(roomRow(rae.page, "Tavern")).toBeEnabled();

			// The host refuses a player's request and room change sent behind the client's back.
			const before = await sessionView(host, teoToken);
			await frameOverSocket(rae.page, host.tableId, inesToken, { type: "chat", action: "request", toName: "Teo" });
			await frameOverSocket(rae.page, host.tableId, inesToken, { type: "set_room", room: "Tavern" });
			const after = await sessionView(host, teoToken);
			expect(after.requests).toEqual([]);
			expect(after.conversations.map((conversation) => conversation.members)).toEqual(
				before.conversations.map((conversation) => conversation.members),
			);
			const inesAfter = (await sessionView(host, inesToken)).participants.find(
				(participant) => participant.name === "Ines",
			);
			expect(inesAfter?.room ?? "square").toBe("square");
			await expectInSquare(ines.page);

			// A storyteller chat still starts at night.
			await teo.page.locator(".storyteller-tile").filter({ hasText: "Rae" }).click();
			await teo.page.getByTestId("menu-request-chat").click();
			await acceptRequest(rae.page, "Teo");
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();

			// Leaving still works.
			await teo.page.getByTestId("conversation-leave").click();
			await expectInSquare(teo.page);

			// Dawn opens requests and rooms again.
			await rae.page.keyboard.press("n");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute("data-phase", "day");
			await clickSeatTile(ines.page, 2);
			await expect(ines.page.getByTestId("menu-request-chat")).toBeVisible();
			await ines.page.keyboard.press("Escape");
			await expect(roomRow(ines.page, "Tavern")).toBeEnabled();
			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);

			for (const participant of [ines, teo, bram, juno, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
