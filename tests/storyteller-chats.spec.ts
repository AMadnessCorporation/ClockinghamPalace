import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	acceptRequest,
	type CapturedTraffic,
	conversationRow,
	DESKTOP,
	expectInSquare,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	memberSquare,
	PHONE,
	requestCard,
	requestStorytellerChat,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

async function joinApiPlayer(
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "player" }),
		},
	);
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	const claim = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${data.token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(claim.status).toBe(200);
	return data.token;
}

async function expectConversation(page: Page, names: string[]) {
	const overlay = page.getByTestId("conversation-overlay");
	await expect(overlay).toBeVisible();
	await expect(
		overlay.locator('[data-testid="conversation-member"]'),
	).toHaveCount(names.length);
	for (const name of names) {
		await expect(memberSquare(page, name), `${name} member square`).toBeVisible();
	}
	await expect(conversationRow(page, names)).toHaveAttribute(
		"data-current",
		"true",
	);
}

async function expectAloneInConversation(page: Page, name: string) {
	const overlay = page.getByTestId("conversation-overlay");
	await expect(overlay).toBeVisible();
	await expect(
		overlay.locator('[data-testid="conversation-member"]'),
	).toHaveCount(1);
	await expect(memberSquare(page, name), `${name} member square`).toBeVisible();
	await expect(conversationRow(page, [name])).toHaveAttribute(
		"data-current",
		"true",
	);
}

async function expectOutOfConversation(page: Page, remaining: string[][] = []) {
	await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
	await expectInSquare(page);
	if (remaining.length === 0) {
		await expect(page.getByTestId("conversation-row")).toHaveCount(0);
		return;
	}
	for (const names of remaining) {
		const row = conversationRow(page, names);
		await expect(row, `row ${names.join(", ")}`).toBeVisible();
		await expect(row).not.toHaveAttribute("data-current", "true");
	}
	await expect(page.getByTestId("conversation-row")).toHaveCount(
		remaining.length,
	);
}

type TileStyle = {
	className: string;
	style: string | null;
	opacity: string;
	filter: string;
	dimmed: string | null;
};

async function seatTileStyles(
	page: Page,
	seatNumbers: number[],
): Promise<Array<{ seat: number } & TileStyle>> {
	const result: Array<{ seat: number } & TileStyle> = [];
	for (const seatNumber of seatNumbers) {
		const tile = seatLocator(page, seatNumber).getByTestId("seat-tile");
		const read = () =>
			tile.evaluate((element, seat) => {
				const style = window.getComputedStyle(element);
				return {
					seat,
					className: element.getAttribute("class") ?? "",
					style: element.getAttribute("style"),
					opacity: style.opacity,
					filter: style.filter,
					dimmed:
						element.getAttribute("data-dimmed") ??
						element.closest("[data-dimmed]")?.getAttribute("data-dimmed") ??
						null,
				};
			}, seatNumber);
		let styles = await read();
		for (let attempt = 0; attempt < 10 && !styles.opacity; attempt += 1) {
			await page.waitForTimeout(50);
			styles = await read();
		}
		result.push(styles);
	}
	return result;
}

function expectNoDimming(styles: Array<{ seat: number } & TileStyle>) {
	for (const tile of styles) {
		expect(tile.className, `seat ${tile.seat} class`).not.toMatch(/dim/i);
		expect(tile.dimmed, `seat ${tile.seat} data-dimmed`).toBeNull();
		expect(tile.opacity, `seat ${tile.seat} opacity`).toBe("1");
		expect(tile.filter, `seat ${tile.seat} filter`).toBe("none");
	}
}

function collectChatLeaks(capture: CapturedTraffic): string[] {
	const leaks: string[] = [];
	const inspect = (value: unknown, path: string): void => {
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				inspect(item, `${path}[${index}]`);
			});
			return;
		}
		if (!value || typeof value !== "object") return;
		const object = value as Record<string, unknown>;
		if (
			Array.isArray(object.conversations) &&
			object.conversations.length > 0
		) {
			leaks.push(
				`${path}.conversations=${JSON.stringify(object.conversations)}`,
			);
		}
		if (Array.isArray(object.requests) && object.requests.length > 0) {
			leaks.push(`${path}.requests=${JSON.stringify(object.requests)}`);
		}
		for (const [key, child] of Object.entries(object)) {
			inspect(child, `${path}.${key}`);
		}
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

async function readSessionChatState(
	page: Page,
): Promise<{ conversations: unknown[]; requests: unknown[] }> {
	return page.evaluate(async () => {
		const sessions = Object.keys(window.localStorage)
			.filter((key) => key.startsWith("clockingham:"))
			.map((key) => {
				try {
					return JSON.parse(window.localStorage.getItem(key) ?? "") as {
						tableId?: string;
						token?: string;
					};
				} catch {
					return null;
				}
			})
			.filter(
				(value): value is { tableId: string; token: string } =>
					typeof value?.tableId === "string" &&
					typeof value?.token === "string",
			);
		const session = sessions[0];
		if (!session) throw new Error("stored session missing");
		const res = await fetch(
			`/api/tables/${encodeURIComponent(session.tableId)}/session`,
			{ headers: { Authorization: `Bearer ${session.token}` } },
		);
		const body = (await res.json()) as {
			table?: { conversations?: unknown[]; requests?: unknown[] };
		};
		return {
			conversations: body.table?.conversations ?? [],
			requests: body.table?.requests ?? [],
		};
	});
}

async function expectNoChatLeak(
	page: Page,
	capture: CapturedTraffic,
	label: string,
): Promise<void> {
	expect(collectChatLeaks(capture), `${label} wire leak`).toEqual([]);
	const state = await readSessionChatState(page);
	expect(state.conversations, `${label} session conversations`).toEqual([]);
	expect(state.requests, `${label} session requests`).toEqual([]);
}

test.describe("M1f.3 storyteller chats", () => {
	test("a player requests a storyteller, accept opens the chat, and one member leaving leaves the other in the conversation until they leave", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			await requestStorytellerChat(ines.page, "Rae");
			const outgoing = requestCard(ines.page, "outgoing", "Rae");
			const incoming = requestCard(rae.page, "incoming", "Ines");
			await expect(outgoing).toBeVisible();
			await expect(incoming).toBeVisible();
			const countdown = incoming.getByTestId("request-countdown");
			await expect(countdown).toBeVisible();
			const first = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(first).toBeGreaterThanOrEqual(8);
			expect(first).toBeLessThanOrEqual(10);
			await rae.page.waitForTimeout(1_300);
			const second = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(second).toBeLessThan(first);
			expect(second).toBeGreaterThanOrEqual(1);
			await expect(teo.page.getByTestId("request-card")).toHaveCount(0);

			await rae.page.keyboard.press("1");
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(teo.page.getByTestId("conversation-row")).toHaveCount(0);

			// Ines leaves; Rae stays in the conversation until she leaves too.
			await ines.page.getByTestId("conversation-leave").click();
			await expectOutOfConversation(ines.page);
			await expectAloneInConversation(rae.page, "Rae");
			await rae.page.getByTestId("conversation-leave").click();
			for (const page of [ines.page, rae.page]) {
				await expectOutOfConversation(page);
			}

			// A second cycle accepts with the button and leaves with Backspace;
			// here the player is the one left in the conversation.
			await requestStorytellerChat(ines.page, "Rae");
			await acceptRequest(rae.page, "Ines");
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
			}
			await rae.page.keyboard.press("Backspace");
			await expectOutOfConversation(rae.page, [["Ines"]]);
			await expectAloneInConversation(ines.page, "Ines");
			await ines.page.getByTestId("conversation-leave").click();
			for (const page of [ines.page, rae.page]) {
				await expectOutOfConversation(page);
			}
			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("storyteller 1, 2 and 3 accept waiting chat requests before setup", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 7 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			const requestNames = () =>
				rae.page
					.locator(
						'[data-testid="request-card"][data-direction="incoming"]',
					)
					.evaluateAll((elements) =>
						elements.map((element) => element.getAttribute("data-name")),
					);

			// Key 1 accepts the first waiting request instead of opening seats.
			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await requestStorytellerChat(teo.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Teo")).toBeVisible();
			expect(await requestNames()).toEqual(["Ines", "Teo"]);
			await rae.page.keyboard.press("1");
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			for (const page of [rae.page, ines.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await rae.page.keyboard.press("Backspace");
			await expectOutOfConversation(rae.page, [["Ines"]]);
			await expectAloneInConversation(ines.page, "Ines");
			await ines.page.keyboard.press("Backspace");
			for (const page of [rae.page, ines.page]) {
				await expectOutOfConversation(page);
			}

			// Key 2 accepts the second waiting request instead of edition setup.
			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await requestStorytellerChat(teo.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Teo")).toBeVisible();
			expect(await requestNames()).toEqual(["Ines", "Teo"]);
			await rae.page.keyboard.press("2");
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			for (const page of [rae.page, teo.page]) {
				await expectConversation(page, ["Rae", "Teo"]);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(ines.page.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			await rae.page.keyboard.press("Backspace");
			await expectOutOfConversation(rae.page, [["Teo"]]);
			await expectAloneInConversation(teo.page, "Teo");
			await teo.page.keyboard.press("Backspace");
			for (const page of [rae.page, teo.page]) {
				await expectOutOfConversation(page);
			}

			// Key 3 accepts the third waiting request instead of reading rules.
			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await requestStorytellerChat(teo.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Teo")).toBeVisible();
			await requestStorytellerChat(juno.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Juno")).toBeVisible();
			expect(await requestNames()).toEqual(["Ines", "Teo", "Juno"]);
			await rae.page.keyboard.press("3");
			await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
			for (const page of [rae.page, juno.page]) {
				await expectConversation(page, ["Rae", "Juno"]);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
			}
			await rae.page.keyboard.press("Backspace");
			await expectOutOfConversation(rae.page, [["Juno"]]);
			await expectAloneInConversation(juno.page, "Juno");
			await juno.page.keyboard.press("Backspace");
			for (const page of [rae.page, juno.page]) {
				await expectOutOfConversation(page);
			}
			for (const participant of [ines, teo, juno, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a storyteller's new chat replaces their old one and never pulls in another player", async ({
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
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			// Ines is in a player conversation when she requests the storyteller.
			// Accepting opens a new chat and leaves Juno in the old conversation
			// alone.
			await startConversation(ines.page, "Ines", juno.page, "Juno", 3);
			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await rae.page.keyboard.press("1");
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
				await expect(memberSquare(page, "Juno")).toHaveCount(0);
			}
			await expectAloneInConversation(juno.page, "Juno");

			// Teo requests Rae while Rae is in the chat with Ines. It opens a
			// new chat with Teo, and Ines stays in the old chat alone, never
			// pulled into Teo's storyteller chat.
			await requestStorytellerChat(teo.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Teo")).toBeVisible();
			await rae.page.keyboard.press("1");
			for (const page of [rae.page, teo.page]) {
				await expectConversation(page, ["Rae", "Teo"]);
				await expect(memberSquare(page, "Ines")).toHaveCount(0);
			}
			await expectAloneInConversation(ines.page, "Ines");
			await expectAloneInConversation(juno.page, "Juno");
			await ines.page.keyboard.press("Backspace");
			await expectOutOfConversation(ines.page, [["Juno"]]);

			// The storyteller can start a chat from a player's seat icon; the
			// player leaves their conversation and the storyteller does not
			// join that old chat.
			await rae.page.keyboard.press("Backspace");
			await expectOutOfConversation(rae.page, [["Juno"], ["Teo"]]);
			await expectAloneInConversation(teo.page, "Teo");
			await startConversation(ines.page, "Ines", juno.page, "Juno", 3);
			await rae.page.keyboard.press("Enter");
			const bubble = seatLocator(rae.page, 1).getByTestId("chat-bubble");
			await expect(bubble).toBeVisible();
			await bubble.click();
			await expect(requestCard(rae.page, "outgoing", "Ines")).toBeVisible();
			await expect(requestCard(ines.page, "incoming", "Rae")).toBeVisible();
			await acceptRequest(ines.page, "Rae");
			for (const page of [rae.page, ines.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
				await expect(memberSquare(page, "Juno")).toHaveCount(0);
			}
			await expectAloneInConversation(juno.page, "Juno");

			for (const participant of [ines, teo, juno, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("two storytellers run separate chats at the same time", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await rae.page.keyboard.press("1");
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
			}

			await requestStorytellerChat(teo.page, "Quinn");
			await expect(requestCard(quinn.page, "incoming", "Teo")).toBeVisible();
			await quinn.page.keyboard.press("1");
			for (const page of [teo.page, quinn.page]) {
				await expectConversation(page, ["Quinn", "Teo"]);
			}

			// Both chats stay open at once, with no cross-membership or Voice
			// entries on the other chat's pages.
			for (const [page, names] of [
				[ines.page, ["Rae", "Ines"]],
				[rae.page, ["Rae", "Ines"]],
				[teo.page, ["Quinn", "Teo"]],
				[quinn.page, ["Quinn", "Teo"]],
			] as const) {
				await expectConversation(page, [...names]);
				await expect(page.getByTestId("conversation-row")).toHaveCount(1);
			}
			for (const [page, other] of [
				[ines.page, ["Quinn", "Teo"]],
				[rae.page, ["Quinn", "Teo"]],
				[teo.page, ["Rae", "Ines"]],
				[quinn.page, ["Rae", "Ines"]],
			] as const) {
				await expect(conversationRow(page, [...other])).toHaveCount(0);
			}
			await expect(memberSquare(ines.page, "Teo")).toHaveCount(0);
			await expect(memberSquare(teo.page, "Ines")).toHaveCount(0);

			// Leaving one chat does not disturb the other: the remaining member
			// in each stays in the conversation until they leave too.
			await ines.page.getByTestId("conversation-leave").click();
			await expectOutOfConversation(ines.page);
			await expectAloneInConversation(rae.page, "Rae");
			for (const page of [teo.page, quinn.page]) {
				await expectConversation(page, ["Quinn", "Teo"]);
			}
			await teo.page.keyboard.press("Backspace");
			await expectOutOfConversation(teo.page);
			await expectAloneInConversation(quinn.page, "Quinn");
			await expectAloneInConversation(rae.page, "Rae");

			for (const participant of [ines, teo, rae, quinn]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Enter shows both icons on every other player's tile, never on the player's own tile", async ({
		browser,
	}) => {
		test.setTimeout(30_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host);
			contexts.push(rae.context);

			await ines.page.keyboard.press("Enter");
			await expect(ines.page.getByTestId("chat-bubble")).toHaveCount(1);
			await expect(ines.page.getByTestId("whisper-envelope")).toHaveCount(2);
			const teoFromInes = seatLocator(ines.page, 2).getByTestId("seat-tile");
			await expect(teoFromInes.getByTestId("chat-bubble")).toBeVisible();
			await expect(teoFromInes.getByTestId("whisper-envelope")).toBeVisible();
			const inesFromInes = seatLocator(ines.page, 1).getByTestId("seat-tile");
			await expect(inesFromInes.getByTestId("chat-bubble")).toHaveCount(0);
			await expect(inesFromInes.getByTestId("whisper-envelope")).toHaveCount(0);
			await expect(
				ines.page.locator(".storyteller-row").getByTestId("chat-bubble"),
			).toHaveCount(0);
			await expect(
				ines.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(1);

			await teo.page.keyboard.press("Enter");
			await expect(teo.page.getByTestId("chat-bubble")).toHaveCount(1);
			await expect(teo.page.getByTestId("whisper-envelope")).toHaveCount(2);
			const inesFromTeo = seatLocator(teo.page, 1).getByTestId("seat-tile");
			await expect(inesFromTeo.getByTestId("chat-bubble")).toBeVisible();
			await expect(inesFromTeo.getByTestId("whisper-envelope")).toBeVisible();
			const teoFromTeo = seatLocator(teo.page, 2).getByTestId("seat-tile");
			await expect(teoFromTeo.getByTestId("chat-bubble")).toHaveCount(0);
			await expect(teoFromTeo.getByTestId("whisper-envelope")).toHaveCount(0);
			await expect(
				teo.page.locator(".storyteller-row").getByTestId("chat-bubble"),
			).toHaveCount(0);
			await expect(
				teo.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(1);

			await rae.page.keyboard.press("Enter");
			await expect(rae.page.getByTestId("chat-bubble")).toHaveCount(2);
			await expect(rae.page.getByTestId("whisper-envelope")).toHaveCount(2);
			for (const seatNumber of [1, 2]) {
				const tile = seatLocator(rae.page, seatNumber).getByTestId("seat-tile");
				await expect(
					tile.getByTestId("chat-bubble"),
					`storyteller bubble on seat ${seatNumber}`,
				).toBeVisible();
				await expect(
					tile.getByTestId("whisper-envelope"),
					`storyteller envelope on seat ${seatNumber}`,
				).toBeVisible();
			}
			await expect(
				rae.page.locator(".storyteller-row").getByTestId("chat-bubble"),
			).toHaveCount(0);
			await expect(
				rae.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(0);

			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("leak check: other players and co-storytellers receive nothing about a storyteller request or chat, and a spectator sees only the chat", async ({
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
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			const outsiders = [teo, juno, quinn] as const;
			const boardsBefore = new Map<Page, string>();
			const tilesBefore = new Map<Page, Array<{ seat: number } & TileStyle>>();
			for (const outsider of [...outsiders, sora]) {
				boardsBefore.set(
					outsider.page,
					await outsider.page.getByTestId("board").innerHTML(),
				);
				tilesBefore.set(
					outsider.page,
					await seatTileStyles(outsider.page, [1, 2, 3]),
				);
			}

			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			for (const outsider of outsiders) {
				const label = outsider.page.url();
				await expect(
					outsider.page.getByTestId("request-card"),
					`${label} request card`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("conversation-overlay"),
					`${label} overlay`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("conversation-row"),
					`${label} conversation row`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("voice-panel"),
					`${label} voice panel`,
				).not.toContainText("Ines");
				await expectNoChatLeak(outsider.page, outsider.capture, label);
			}
			await expect(
				sora.page.getByTestId("request-card"),
				"spectator request card",
			).toHaveCount(0);
			await expect(
				sora.page.getByTestId("conversation-overlay"),
				"spectator overlay",
			).toHaveCount(0);
			await expect(
				sora.page.getByTestId("conversation-row"),
				"spectator conversation row",
			).toHaveCount(0);
			await expect(
				sora.page.getByTestId("voice-panel"),
				"spectator voice panel",
			).not.toContainText("Ines");
			await expectNoChatLeak(sora.page, sora.capture, "spectator before chat");

			await rae.page.keyboard.press("1");
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
			}
			for (const outsider of outsiders) {
				const label = outsider.page.url();
				await expect(
					outsider.page.getByTestId("request-card"),
					`${label} request card`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("conversation-overlay"),
					`${label} overlay`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("conversation-row"),
					`${label} conversation row`,
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("voice-panel"),
					`${label} voice panel`,
				).not.toContainText("Rae");
				await expect(
					outsider.page.getByTestId("voice-panel"),
					`${label} voice panel`,
				).not.toContainText("Ines");
				expect(
					await outsider.page.getByTestId("board").innerHTML(),
					`${label} board changed`,
				).toBe(boardsBefore.get(outsider.page));
				const tilesAfter = await seatTileStyles(outsider.page, [1, 2, 3]);
				expect(tilesAfter, `${label} tile styles`).toEqual(
					tilesBefore.get(outsider.page),
				);
				expectNoDimming(tilesAfter);
				await expectNoChatLeak(outsider.page, outsider.capture, label);
			}
			const spectatorRow = conversationRow(sora.page, ["Rae", "Ines"]);
			await expect(spectatorRow).toBeVisible();
			await expect(spectatorRow).not.toContainText("Sora");
			await expect(
				sora.page.getByTestId("voice-panel"),
			).not.toContainText("Sora");
			await expect(
				sora.page.getByTestId("conversation-overlay"),
				"spectator overlay",
			).toHaveCount(0);
			await expect(
				sora.page.getByTestId("request-card"),
				"spectator request card",
			).toHaveCount(0);
			await expect(
				seatLocator(sora.page, 1).getByTestId("seat-tile"),
			).toHaveAttribute("data-conversation", "true");
			for (const seat of [2, 3]) {
				await expect(
					seatLocator(sora.page, seat).getByTestId("seat-tile"),
				).not.toHaveAttribute("data-conversation", "true");
			}
			const soraTilesAfter = await seatTileStyles(sora.page, [1, 2, 3]);
			expectNoDimming(soraTilesAfter);
			const spectatorState = await readSessionChatState(sora.page);
			expect(spectatorState.requests).toEqual([]);
			const listedConversations = spectatorState.conversations as Array<{
				members?: Array<{ name?: string }>;
			}>;
			expect(listedConversations).toHaveLength(1);
			const listedMembers = (
				listedConversations[0]?.members ?? []
			)
				.map((member) => member.name)
				.sort();
			expect(listedMembers).toEqual(["Ines", "Rae"]);
			expectNoDimming(await seatTileStyles(ines.page, [1, 2, 3]));

			for (const participant of [ines, teo, juno, sora, rae, quinn]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a seated player outside the chat still sees nothing of it", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			const boardBefore = await teo.page.getByTestId("board").innerHTML();
			const tilesBefore = await seatTileStyles(teo.page, [1, 2]);

			await requestStorytellerChat(ines.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Ines")).toBeVisible();
			await acceptRequest(rae.page, "Ines");
			for (const page of [ines.page, rae.page]) {
				await expectConversation(page, ["Rae", "Ines"]);
			}

			await expect(
				conversationRow(sora.page, ["Rae", "Ines"]),
			).toBeVisible();
			await expect(teo.page.getByTestId("request-card")).toHaveCount(0);
			await expect(
				teo.page.getByTestId("conversation-overlay"),
			).toHaveCount(0);
			await expect(teo.page.getByTestId("conversation-row")).toHaveCount(0);
			await expect(teo.page.getByTestId("voice-panel")).not.toContainText(
				"Rae",
			);
			await expect(teo.page.getByTestId("voice-panel")).not.toContainText(
				"Ines",
			);
			expect(await teo.page.getByTestId("board").innerHTML()).toBe(
				boardBefore,
			);
			const tilesAfter = await seatTileStyles(teo.page, [1, 2]);
			expect(tilesAfter).toEqual(tilesBefore);
			expectNoDimming(tilesAfter);
			await expectNoChatLeak(
				teo.page,
				teo.capture,
				"seated player outside",
			);
			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", viewport: DESKTOP },
		{ name: "phone", viewport: PHONE },
	] as const;

	for (const variant of variants) {
		test(`storyteller conversation screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Bram", 4);
				await joinApiPlayer(host, "Odile", 5);
				const rae = await joinStoryteller(browser, host, "Rae");
				contexts.push(rae.context);
				const ines = await joinPlayer(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				contexts.push(ines.context);
				const teo = await joinPlayer(browser, host, "Teo", 2);
				contexts.push(teo.context);
				const juno = await joinPlayer(browser, host, "Juno", 3);
				contexts.push(juno.context);

				await requestStorytellerChat(ines.page, "Rae");
				await expect(
					requestCard(rae.page, "incoming", "Ines"),
				).toBeVisible();
				await rae.page.keyboard.press("1");
				for (const page of [ines.page, rae.page]) {
					await expectConversation(page, ["Rae", "Ines"]);
				}
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await expect(ines.page).toHaveScreenshot(
					`conversation-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(ines.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`night-wake screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Bram", 4);
				await joinApiPlayer(host, "Odile", 5);
				const rae = await joinStoryteller(browser, host, "Rae");
				contexts.push(rae.context);
				const ines = await joinPlayer(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				contexts.push(ines.context);
				const teo = await joinPlayer(browser, host, "Teo", 2);
				contexts.push(teo.context);
				const juno = await joinPlayer(browser, host, "Juno", 3);
				contexts.push(juno.context);

				await rae.page.keyboard.press("n");
				await expect(
					ines.page.getByTestId("phase-indicator"),
				).toHaveAttribute("data-phase", "night");
				await clickSeatTile(rae.page, 1);
				const menu = rae.page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-wake").click();
				await expect(
					seatLocator(rae.page, 1).getByTestId("awake-eye"),
				).toBeVisible();
				await expect(ines.page.getByTestId("woke-banner")).toHaveCount(0);
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await expect(ines.page).toHaveScreenshot(
					`night-wake-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(ines.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});
	}
});
