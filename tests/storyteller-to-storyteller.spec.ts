import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
	memberSquare,
	requestCard,
	requestStorytellerChat,
} from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";
import { seatLocator } from "./helpers/ui.js";

function storytellerTile(page: Page, name: string): Locator {
	return page.locator(".storyteller-tile").filter({ hasText: name });
}

async function messageStoryteller(page: Page, name: string): Promise<void> {
	const tile = storytellerTile(page, name);
	await expect(tile).toBeVisible();
	await tile.click();
	const menu = page.getByTestId("storyteller-menu");
	await expect(menu).toBeVisible();
	const message = menu.getByTestId("menu-message");
	await expect(message).toBeVisible();
	await message.click();
	await expect(menu).toHaveCount(0);
}

function textPanel(page: Page): Locator {
	return page.getByTestId("text-panel");
}

function textTab(page: Page, name: string): Locator {
	return textPanel(page).locator(
		`[data-testid="text-tab"][data-tab="${name}"]`,
	);
}

function textMessage(page: Page, text: string): Locator {
	return textPanel(page)
		.getByTestId("text-message")
		.filter({ hasText: text });
}

async function selectTextTab(page: Page, name: string): Promise<void> {
	const tab = textTab(page, name);
	await expect(tab, `text tab ${name}`).toBeVisible();
	await tab.click();
	await expect(tab).toHaveAttribute("data-current", "true");
}

async function sendText(page: Page, text: string): Promise<void> {
	const input = page.getByTestId("text-input");
	await expect(input).toBeVisible();
	await input.fill(text);
	await page.getByTestId("text-send").click();
}

async function tabNames(page: Page): Promise<string[]> {
	return textPanel(page)
		.locator('[data-testid="text-tab"]')
		.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-tab") ?? ""),
		);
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

type SessionView = {
	conversations: unknown[];
	requests: unknown[];
	text: {
		tabs?: string[];
		messages?: Array<{
			text?: string;
			tab?: string;
			from?: string;
			to?: string;
		}>;
	} | null;
};

async function readSessionView(page: Page): Promise<SessionView> {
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
			table?: {
				conversations?: unknown[];
				requests?: unknown[];
				text?: SessionView["text"];
			};
		};
		return {
			conversations: body.table?.conversations ?? [],
			requests: body.table?.requests ?? [],
			text: body.table?.text ?? null,
		};
	});
}

async function expectNoChatLeak(
	page: Page,
	capture: CapturedTraffic,
	label: string,
): Promise<void> {
	expect(collectChatLeaks(capture), `${label} wire leak`).toEqual([]);
	const state = await readSessionView(page);
	expect(state.conversations, `${label} session conversations`).toEqual([]);
	expect(state.requests, `${label} session requests`).toEqual([]);
}

async function expectTextNotDelivered(
	page: Page,
	capture: CapturedTraffic,
	label: string,
	secret: string,
): Promise<void> {
	await page.waitForTimeout(200);
	const wire = [...capture.wsFrames, ...capture.apiBodies].join("\n");
	expect(wire, `${label} wire leaked text`).not.toContain(secret);
	expect(
		await page.locator("body").innerText(),
		`${label} DOM leaked text`,
	).not.toContain(secret);
	const state = await readSessionView(page);
	expect(JSON.stringify(state.text), `${label} session text`).not.toContain(
		secret,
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

function expectNoDimming(styles: Array<{ seat: number } & TileStyle>): void {
	for (const tile of styles) {
		expect(tile.className, `seat ${tile.seat} class`).not.toMatch(/dim/i);
		expect(tile.dimmed, `seat ${tile.seat} data-dimmed`).toBeNull();
		expect(tile.opacity, `seat ${tile.seat} opacity`).toBe("1");
		expect(tile.filter, `seat ${tile.seat} filter`).toBe("none");
	}
}

function sqliteFile(dataDir: string): string {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	return join(dataDir, files[0] ?? "");
}

function storedEventPayloads(dataDir: string): string[] {
	const db = new DatabaseSync(sqliteFile(dataDir));
	try {
		const rows = db
			.prepare("SELECT payload_json FROM events ORDER BY seq")
			.all() as unknown as Array<{ payload_json: unknown }>;
		return rows.map((row) => String(row.payload_json));
	} finally {
		db.close();
	}
}

test.describe("M1f.5 storyteller to storyteller", () => {
	test("a storyteller requests another storyteller from their tile menu, and accepting opens a private conversation", async ({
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
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const wren = await joinStoryteller(browser, host, "Wren");
			contexts.push(wren.context);

			// A storyteller's own tile opens no menu.
			await storytellerTile(rae.page, "Rae").click();
			await expect(rae.page.getByTestId("storyteller-menu")).toHaveCount(0);

			await requestStorytellerChat(rae.page, "Quinn");
			const outgoing = requestCard(rae.page, "outgoing", "Quinn");
			const incoming = requestCard(quinn.page, "incoming", "Rae");
			await expect(outgoing).toBeVisible();
			await expect(incoming).toBeVisible();
			const countdown = incoming.getByTestId("request-countdown");
			await expect(countdown).toBeVisible();
			const first = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(first).toBeGreaterThanOrEqual(8);
			expect(first).toBeLessThanOrEqual(10);
			await expect
				.poll(
					async () =>
						Number((await countdown.innerText()).replace(/[^\d]/g, "")),
					{ timeout: 4_000 },
				)
				.toBeLessThan(first);
			const second = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(second).toBeGreaterThanOrEqual(1);
			for (const outsider of [ines, teo, sora, wren]) {
				await expect(outsider.page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(requestCard(rae.page, "incoming", "Quinn")).toHaveCount(0);
			await expect(requestCard(quinn.page, "outgoing", "Rae")).toHaveCount(0);

			await acceptRequest(quinn.page, "Rae");
			for (const page of [rae.page, quinn.page]) {
				const overlay = page.getByTestId("conversation-overlay");
				await expect(overlay).toBeVisible();
				await expect(
					overlay.locator('[data-testid="conversation-member"]'),
				).toHaveCount(2);
				await expect(memberSquare(page, "Rae")).toBeVisible();
				await expect(memberSquare(page, "Quinn")).toBeVisible();
				await expect(
					conversationRow(page, ["Rae", "Quinn"]),
				).toHaveAttribute("data-current", "true");
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			for (const outsider of [ines, teo, sora, wren]) {
				await expect(
					outsider.page.getByTestId("conversation-overlay"),
				).toHaveCount(0);
				await expect(
					outsider.page.getByTestId("conversation-row"),
				).toHaveCount(0);
			}

			await rae.page.getByTestId("conversation-leave").click();
			await expectInSquare(rae.page);
			await expect(rae.page.getByTestId("conversation-row")).toHaveCount(0);
			await expect(
				quinn.page.getByTestId("conversation-overlay"),
			).toBeVisible();
			await quinn.page.keyboard.press("Backspace");
			await expectInSquare(quinn.page);
			await expect(quinn.page.getByTestId("conversation-row")).toHaveCount(0);
			for (const participant of [ines, teo, sora, rae, quinn, wren]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a storyteller-to-storyteller request can be declined and expires after 10 seconds", async ({
		browser,
	}) => {
		test.setTimeout(40_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			// Declining leaves both out of any conversation.
			await requestStorytellerChat(rae.page, "Quinn");
			const declined = requestCard(quinn.page, "incoming", "Rae");
			await expect(declined).toBeVisible();
			await declined.getByTestId("request-decline").click();
			for (const page of [rae.page, quinn.page]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}

			// The request expires after 10 seconds with a visible countdown.
			await requestStorytellerChat(rae.page, "Quinn");
			const outgoing = requestCard(rae.page, "outgoing", "Quinn");
			const incoming = requestCard(quinn.page, "incoming", "Rae");
			await expect(outgoing).toBeVisible();
			await expect(incoming).toBeVisible();
			const countdown = incoming.getByTestId("request-countdown");
			await expect(countdown).toBeVisible();
			const first = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(first).toBeGreaterThanOrEqual(8);
			expect(first).toBeLessThanOrEqual(10);
			await expect
				.poll(
					async () =>
						Number((await countdown.innerText()).replace(/[^\d]/g, "")),
					{ timeout: 4_000 },
				)
				.toBeLessThan(first);
			const second = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(second).toBeGreaterThanOrEqual(1);
			await rae.page.waitForTimeout(1_500);
			await expect(outgoing).toBeVisible();
			await expect(outgoing).toHaveCount(0, { timeout: 10_000 });
			await expect(incoming).toHaveCount(0, { timeout: 5_000 });
			for (const page of [rae.page, quinn.page]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}
			for (const participant of [rae, quinn]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("leak check: players, spectators and a third storyteller receive nothing about a conversation between two storytellers", async ({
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
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const wren = await joinStoryteller(browser, host, "Wren");
			contexts.push(wren.context);

			const outsiders = [ines, teo, sora, wren] as const;
			const boardsBefore = new Map<Page, string>();
			const tilesBefore = new Map<
				Page,
				Array<{ seat: number } & TileStyle>
			>();
			for (const outsider of outsiders) {
				boardsBefore.set(
					outsider.page,
					await outsider.page.getByTestId("board").innerHTML(),
				);
				tilesBefore.set(
					outsider.page,
					await seatTileStyles(outsider.page, [1, 2]),
				);
			}

			await requestStorytellerChat(rae.page, "Quinn");
			await expect(requestCard(quinn.page, "incoming", "Rae")).toBeVisible();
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
				await expectNoChatLeak(outsider.page, outsider.capture, label);
			}

			await acceptRequest(quinn.page, "Rae");
			for (const page of [rae.page, quinn.page]) {
				await expect(page.getByTestId("conversation-overlay")).toBeVisible();
				await expect(
					conversationRow(page, ["Rae", "Quinn"]),
				).toHaveAttribute("data-current", "true");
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
				).not.toContainText("Quinn");
				expect(
					await outsider.page.getByTestId("board").innerHTML(),
					`${label} board changed`,
				).toBe(boardsBefore.get(outsider.page));
				const tilesAfter = await seatTileStyles(outsider.page, [1, 2]);
				expect(tilesAfter, `${label} tile styles`).toEqual(
					tilesBefore.get(outsider.page),
				);
				expectNoDimming(tilesAfter);
				await expectNoChatLeak(outsider.page, outsider.capture, label);
			}
			for (const participant of [ines, teo, sora, rae, quinn, wren]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a storyteller sends a direct text to another storyteller; it reaches that storyteller's inbox and spectators' whisper stream and nowhere else", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-st-direct-"));
		const host = await startHost({
			name: "Thornfield",
			seats: 6,
			extraArgs: ["--data-dir", dataDir],
		});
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
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const wren = await joinStoryteller(browser, host, "Wren");
			contexts.push(wren.context);

			const secret = "st-direct-secret-771";
			const reply = "st-direct-reply-772";

			await messageStoryteller(rae.page, "Quinn");
			const composer = rae.page.locator(
				'[data-testid="whisper-composer"][data-recipient="Quinn"]',
			);
			await expect(composer).toBeVisible();
			await expect(composer.getByTestId("text-input")).toHaveAttribute(
				"maxlength",
				"300",
			);
			await sendText(rae.page, secret);
			await expect(textTab(rae.page, "Quinn")).toHaveAttribute(
				"data-current",
				"true",
			);
			await expect(textMessage(rae.page, secret)).toBeVisible();

			const quinnRaeTab = textTab(quinn.page, "Rae");
			await expect(quinnRaeTab).toBeVisible();
			await expect(quinnRaeTab).toHaveAttribute("data-unread", "1");
			await quinnRaeTab.click();
			await expect(quinnRaeTab).toHaveAttribute("data-current", "true");
			await expect(textMessage(quinn.page, secret)).toBeVisible();

			const replyComposer = quinn.page.locator(
				'[data-testid="whisper-composer"][data-recipient="Rae"]',
			);
			await expect(replyComposer).toBeVisible();
			await sendText(quinn.page, reply);
			await expect(textMessage(quinn.page, reply)).toBeVisible();
			await expect(textMessage(rae.page, reply)).toBeVisible();

			await selectTextTab(sora.page, "Whispers");
			const streamRow = textMessage(sora.page, secret);
			await expect(streamRow).toBeVisible();
			await expect(streamRow).toContainText("Rae");
			await expect(streamRow).toContainText("Quinn");
			const replyRow = textMessage(sora.page, reply);
			await expect(replyRow).toBeVisible();
			await expect(replyRow).toContainText("Quinn");
			await expect(replyRow).toContainText("Rae");
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			for (const outsider of [ines, teo, wren]) {
				const label =
					outsider === ines ? "Ines" : outsider === teo ? "Teo" : "Wren";
				await expectTextNotDelivered(
					outsider.page,
					outsider.capture,
					label,
					secret,
				);
				await expectTextNotDelivered(
					outsider.page,
					outsider.capture,
					label,
					reply,
				);
			}
			expect(await tabNames(wren.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			const payloads = storedEventPayloads(dataDir);
			expect(
				payloads.some((payload) => payload.includes(secret)),
				"storyteller direct message stored in the game log",
			).toBe(true);
			expect(
				payloads.some((payload) => payload.includes(reply)),
				"storyteller direct reply stored in the game log",
			).toBe(true);

			await quinn.page.reload();
			await expect(quinn.page.getByTestId("board")).toBeVisible();
			await selectTextTab(quinn.page, "Rae");
			await expect(textMessage(quinn.page, secret)).toBeVisible();
			await expect(textMessage(quinn.page, reply)).toBeVisible();

			for (const participant of [ines, teo, sora, rae, quinn, wren]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	test("storyteller 1, 2 and 3 accept waiting requests from other storytellers before setup", async ({
		browser,
	}) => {
		test.setTimeout(75_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const wren = await joinStoryteller(browser, host, "Wren");
			contexts.push(wren.context);
			const tess = await joinStoryteller(browser, host, "Tess");
			contexts.push(tess.context);

			const requestNames = () =>
				rae.page
					.locator(
						'[data-testid="request-card"][data-direction="incoming"]',
					)
					.evaluateAll((elements) =>
						elements.map((element) => element.getAttribute("data-name")),
					);
			const leaveBoth = async (partner: Page) => {
				await rae.page.keyboard.press("Backspace");
				await expect(rae.page.getByTestId("conversation-overlay")).toHaveCount(
					0,
				);
				await partner.keyboard.press("Backspace");
				await expect(partner.getByTestId("conversation-overlay")).toHaveCount(
					0,
				);
			};
			const expectAccepted = async (
				partner: { page: Page; name: string },
				others: Page[],
			) => {
				await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
				for (const page of [rae.page, partner.page]) {
					const overlay = page.getByTestId("conversation-overlay");
					await expect(overlay).toBeVisible();
					await expect(memberSquare(page, "Rae")).toBeVisible();
					await expect(memberSquare(page, partner.name)).toBeVisible();
					await expect(page.getByTestId("request-card")).toHaveCount(0);
				}
				for (const page of others) {
					await expect(
						page.getByTestId("conversation-overlay"),
					).toHaveCount(0);
					await expect(page.getByTestId("request-card")).toHaveCount(0);
				}
			};

			// Key 1 accepts the first waiting request instead of opening seats.
			await requestStorytellerChat(quinn.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Quinn")).toBeVisible();
			await requestStorytellerChat(wren.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Wren")).toBeVisible();
			await requestStorytellerChat(tess.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Tess")).toBeVisible();
			expect(await requestNames()).toEqual(["Quinn", "Wren", "Tess"]);
			await rae.page.keyboard.press("1");
			await expectAccepted(
				{ page: quinn.page, name: "Quinn" },
				[wren.page, tess.page],
			);
			await leaveBoth(quinn.page);

			// Key 2 accepts the second waiting request instead of edition setup.
			await requestStorytellerChat(wren.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Wren")).toBeVisible();
			await requestStorytellerChat(tess.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Tess")).toBeVisible();
			await requestStorytellerChat(quinn.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Quinn")).toBeVisible();
			expect(await requestNames()).toEqual(["Wren", "Tess", "Quinn"]);
			await rae.page.keyboard.press("2");
			await expectAccepted(
				{ page: tess.page, name: "Tess" },
				[wren.page, quinn.page],
			);
			await leaveBoth(tess.page);

			// Key 3 accepts the third waiting request instead of reading rules.
			await requestStorytellerChat(tess.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Tess")).toBeVisible();
			await requestStorytellerChat(quinn.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Quinn")).toBeVisible();
			await requestStorytellerChat(wren.page, "Rae");
			await expect(requestCard(rae.page, "incoming", "Wren")).toBeVisible();
			expect(await requestNames()).toEqual(["Tess", "Quinn", "Wren"]);
			await rae.page.keyboard.press("3");
			await expectAccepted(
				{ page: wren.page, name: "Wren" },
				[quinn.page, tess.page],
			);
			await leaveBoth(wren.page);

			for (const participant of [rae, quinn, wren, tess]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
