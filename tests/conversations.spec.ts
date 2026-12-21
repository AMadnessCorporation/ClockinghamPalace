import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	acceptRequest,
	type attachCapture,
	conversationRow,
	DESKTOP,
	expectInSquare,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	memberSquare,
	PHONE,
	requestCard,
	requestChatFromSeatMenu,
	requestChatWithEnter,
	requestStorytellerChat,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { expectSpectatorsOnlyInUsersOverlayData } from "./helpers/spectator-leak.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

// Pin the masked request countdown and progress bar boxes so captures are deterministic.
const STABLE_REQUEST_STYLE =
	'[data-testid="request-countdown"] { display: inline-block; width: 3em; overflow: hidden; } [data-testid="request-progress"] { width: 100% !important; }';

function initialsOf(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return "?";
	if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
	return (words[0][0] + words[1][0]).toUpperCase();
}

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

async function joinApiStoryteller(
	host: RunningHost,
	name = "Rae",
): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name,
				role: "storyteller",
				hostToken: host.hostToken,
			}),
		},
	);
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

async function openHostTable(
	browser: Browser,
	name: string,
	seats: number,
	players: string[],
): Promise<{
	host: RunningHost;
	pages: Record<string, Page>;
	captures: Record<string, ReturnType<typeof attachCapture>>;
	contexts: BrowserContext[];
	close: () => Promise<void>;
}> {
	const host = await startHost({ name, seats });
	const contexts: BrowserContext[] = [];
	const pages: Record<string, Page> = {};
	const captures: Record<string, ReturnType<typeof attachCapture>> = {};
	try {
		for (let index = 0; index < players.length; index += 1) {
			const joined = await joinPlayer(
				browser,
				host,
				players[index],
				index + 1,
			);
			contexts.push(joined.context);
			pages[players[index]] = joined.page;
			captures[players[index]] = joined.capture;
		}
		return {
			host,
			pages,
			captures,
			contexts,
			close: async () => {
				for (const context of contexts) await context.close();
				await host.stop();
			},
		};
	} catch (error) {
		for (const context of contexts) await context.close();
		await host.stop();
		throw error;
	}
}

async function overlayIsTranslucent(page: Page): Promise<boolean> {
	return page.getByTestId("conversation-overlay").evaluate((element) => {
		const style = window.getComputedStyle(element);
		const alphaOf = (value: string): number => {
			const match = value.match(/rgba?\(([^)]+)\)/);
			if (!match) return 1;
			const parts = (match[1] ?? "").split(",");
			return parts.length > 3 ? Number(parts[3]) : 1;
		};
		if (alphaOf(style.backgroundColor) < 1) return true;
		return /rgba\([^)]*,\s*0?\.\d+\s*\)/.test(style.backgroundImage);
	});
}

async function expectOverlayLayout(page: Page, names: string[]) {
	const overlay = page.getByTestId("conversation-overlay");
	await expect(overlay).toBeVisible();
	expect(await overlayIsTranslucent(page), "overlay should be translucent").toBe(
		true,
	);
	const boardBox = await page.getByTestId("board").boundingBox();
	const overlayBox = await overlay.boundingBox();
	expect(boardBox).not.toBeNull();
	expect(overlayBox).not.toBeNull();
	if (boardBox && overlayBox) {
		expect(overlayBox.width).toBeGreaterThan(boardBox.width * 0.6);
		expect(overlayBox.height).toBeGreaterThan(boardBox.height * 0.6);
	}
	const boxes: Array<{ x: number; y: number; width: number; height: number }> =
		[];
	for (const name of names) {
		const square = memberSquare(page, name);
		await expect(square).toBeVisible();
		const box = await square.boundingBox();
		expect(box, `${name} square`).not.toBeNull();
		if (!box) continue;
		expect(box.width).toBeGreaterThanOrEqual(44);
		expect(box.height).toBeGreaterThanOrEqual(44);
		const ratio = box.width / box.height;
		expect(ratio).toBeGreaterThan(0.8);
		expect(ratio).toBeLessThan(1.25);
		const text = (await square.innerText()).replace(/\s+/g, " ").trim();
		expect(text).toContain(initialsOf(name));
		expect(text).toContain(name);
		boxes.push(box);
		if (boardBox) {
			const cx = box.x + box.width / 2;
			const cy = box.y + box.height / 2;
			expect(cx).toBeGreaterThanOrEqual(boardBox.x);
			expect(cx).toBeLessThanOrEqual(boardBox.x + boardBox.width);
			expect(cy).toBeGreaterThanOrEqual(boardBox.y);
			expect(cy).toBeLessThanOrEqual(boardBox.y + boardBox.height);
		}
	}
	for (let i = 0; i < boxes.length; i += 1) {
		for (let j = i + 1; j < boxes.length; j += 1) {
			const a = boxes[i];
			const b = boxes[j];
			if (!a || !b) continue;
			const dx = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2));
			const dy = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2));
			expect(Math.max(dx, dy)).toBeGreaterThan(20);
		}
	}
	if (boardBox && boxes.length > 0) {
		const avgX =
			boxes.reduce((sum, box) => sum + box.x + box.width / 2, 0) /
			boxes.length;
		const avgY =
			boxes.reduce((sum, box) => sum + box.y + box.height / 2, 0) /
			boxes.length;
		const boardCx = boardBox.x + boardBox.width / 2;
		const boardCy = boardBox.y + boardBox.height / 2;
		expect(Math.abs(avgX - boardCx)).toBeLessThan(boardBox.width * 0.3);
		expect(Math.abs(avgY - boardCy)).toBeLessThan(boardBox.height * 0.35);
	}
	await expect(
		overlay.locator(
			'[data-testid="token-official"], [data-testid="token-shown"], [data-testid="reminder-chip"], [data-testid="reminder-count-badge"], [data-testid="shroud"], [data-testid="reminder-stack"]',
		),
	).toHaveCount(0);
}

async function expectButtonsUnderSquares(page: Page) {
	const add = page.getByTestId("conversation-add-player");
	const leave = page.getByTestId("conversation-leave");
	await expect(add).toBeVisible();
	await expect(leave).toBeVisible();
	await expect(add).toContainText(/add player/i);
	await expect(leave).toContainText(/leave/i);
	const squares = page.getByTestId("conversation-member");
	const count = await squares.count();
	let lowestBottom = 0;
	for (let index = 0; index < count; index += 1) {
		const box = await squares.nth(index).boundingBox();
		if (box) lowestBottom = Math.max(lowestBottom, box.y + box.height);
	}
	expect(lowestBottom).toBeGreaterThan(0);
	for (const button of [add, leave]) {
		const box = await button.boundingBox();
		expect(box).not.toBeNull();
		if (box) expect(box.y).toBeGreaterThanOrEqual(lowestBottom - 4);
	}
}

async function seatTileStyles(
	page: Page,
	seatNumbers: number[],
): Promise<
	Array<{
		seat: number;
		className: string;
		style: string | null;
		opacity: string;
		filter: string;
		dimmed: string | null;
	}>
> {
	const result = [];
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
		// A broadcast can replace the board between locator resolution and
		// evaluate; a detached element reports empty computed styles.
		for (let attempt = 0; attempt < 10 && !styles.opacity; attempt += 1) {
			await page.waitForTimeout(50);
			styles = await read();
		}
		result.push(styles);
	}
	return result;
}

function expectNoDimming(
	styles: Array<{
		seat: number;
		className: string;
		style: string | null;
		opacity: string;
		filter: string;
		dimmed: string | null;
	}>,
) {
	for (const tile of styles) {
		expect(tile.className, `seat ${tile.seat} class`).not.toMatch(/dim/i);
		expect(tile.dimmed, `seat ${tile.seat} data-dimmed`).toBeNull();
		expect(tile.opacity, `seat ${tile.seat} opacity`).toBe("1");
		expect(tile.filter, `seat ${tile.seat} filter`).toBe("none");
	}
}

test.describe("M1f.1 private conversations", () => {
	test("a request shows a countdown on both sides and expires at 10 seconds", async ({
		browser,
	}) => {
		test.setTimeout(30_000);
		const table = await openHostTable(browser, "Thornfield", 5, [
			"Ines",
			"Teo",
		]);
		try {
			const pageInes = table.pages.Ines;
			const pageTeo = table.pages.Teo;
			if (!pageInes || !pageTeo) throw new Error("pages missing");
			await requestChatFromSeatMenu(pageInes, 2);
			const outgoing = requestCard(pageInes, "outgoing", "Teo");
			const incoming = requestCard(pageTeo, "incoming", "Ines");
			await expect(outgoing).toBeVisible();
			await expect(incoming).toBeVisible();
			const countdown = outgoing.getByTestId("request-countdown");
			await expect(countdown).toBeVisible();
			await expect(
				incoming.getByTestId("request-countdown"),
			).toBeVisible();
			const first = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(first).toBeGreaterThanOrEqual(8);
			expect(first).toBeLessThanOrEqual(10);
			await pageInes.waitForTimeout(1_300);
			const second = Number(
				(await countdown.innerText()).replace(/[^\d]/g, ""),
			);
			expect(second).toBeLessThan(first);
			expect(second).toBeGreaterThanOrEqual(1);
			await pageInes.waitForTimeout(1_500);
			await expect(outgoing).toBeVisible();
			await expect(outgoing).toHaveCount(0, { timeout: 10_000 });
			await expect(incoming).toHaveCount(0, { timeout: 5_000 });
			await expect(pageInes.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			await expect(pageInes.getByTestId("conversation-row")).toHaveCount(0);
			expect(table.captures.Ines?.errors ?? []).toEqual([]);
			expect(table.captures.Teo?.errors ?? []).toEqual([]);
		} finally {
			await table.close();
		}
	});

	test("accepting joins both at once, declines other incoming requests, and cancels outgoing requests", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await openHostTable(browser, "Thornfield", 6, [
			"Ines",
			"Teo",
			"Juno",
			"Bram",
			"Odile",
		]);
		try {
			const { Ines, Teo, Juno, Bram, Odile } = table.pages;
			if (!Ines || !Teo || !Juno || !Bram || !Odile) {
				throw new Error("pages missing");
			}

			// Teo has two incoming requests (Juno and Ines) and an outgoing
			// request to Bram. Accepting Ines joins Ines and Teo at once,
			// declines Juno's incoming and cancels Teo's outgoing.
			await requestChatFromSeatMenu(Juno, 2);
			await expect(requestCard(Teo, "incoming", "Juno")).toBeVisible();
			await requestChatFromSeatMenu(Teo, 4);
			await expect(requestCard(Bram, "incoming", "Teo")).toBeVisible();
			await requestChatFromSeatMenu(Ines, 2);
			await expect(requestCard(Teo, "incoming", "Ines")).toBeVisible();
			await expect(requestCard(Teo, "outgoing", "Bram")).toBeVisible();

			await acceptRequest(Teo, "Ines");
			for (const page of [Ines, Teo]) {
				await expectOverlayLayout(page, ["Ines", "Teo"]);
				await expect(
					conversationRow(page, ["Ines", "Teo"]),
				).toHaveAttribute("data-current", "true");
			}
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			for (const page of [Juno, Bram]) {
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
			}
			await expect(conversationRow(Bram, ["Ines", "Teo"])).toBeVisible();
			await expect(conversationRow(Juno, ["Ines", "Teo"])).toBeVisible();

			// When Juno's outgoing request to Bram is accepted, Juno's other
			// outgoing request to Odile is cancelled.
			await requestChatFromSeatMenu(Juno, 4);
			await expect(requestCard(Bram, "incoming", "Juno")).toBeVisible();
			await requestChatFromSeatMenu(Juno, 5);
			await expect(requestCard(Odile, "incoming", "Juno")).toBeVisible();
			await expect(requestCard(Juno, "outgoing", "Bram")).toBeVisible();
			await expect(requestCard(Juno, "outgoing", "Odile")).toBeVisible();
			await acceptRequest(Bram, "Juno");
			for (const page of [Juno, Bram]) {
				await expectOverlayLayout(page, ["Juno", "Bram"]);
			}
			for (const page of [Juno, Bram, Odile]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(Odile.getByTestId("conversation-overlay")).toHaveCount(0);

			// Declining leaves everyone where they were.
			await requestChatFromSeatMenu(Odile, 1);
			await expect(requestCard(Ines, "incoming", "Odile")).toBeVisible();
			await expect(Teo.getByTestId("request-card")).toHaveCount(0);
			const decline = requestCard(Ines, "incoming", "Odile").getByTestId(
				"request-decline",
			);
			await decline.click();
			await expect(Ines.getByTestId("request-card")).toHaveCount(0);
			await expect(Odile.getByTestId("request-card")).toHaveCount(0);
			await expect(Odile.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectOverlayLayout(Ines, ["Ines", "Teo"]);
			await expect(
				memberSquare(Ines, "Odile"),
			).toHaveCount(0);
			for (const name of Object.keys(table.captures)) {
				expect(table.captures[name]?.errors ?? []).toEqual([]);
			}
		} finally {
			await table.close();
		}
	});

	test("keys 1, 2 and 3 accept waiting requests in order", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await openHostTable(browser, "Thornfield", 6, [
			"Ines",
			"Teo",
			"Juno",
			"Bram",
			"Odile",
		]);
		try {
			const { Ines, Teo, Juno, Bram, Odile } = table.pages;
			if (!Ines || !Teo || !Juno || !Bram || !Odile) {
				throw new Error("pages missing");
			}

			// Key 1 accepts the first waiting request.
			await requestChatFromSeatMenu(Ines, 3);
			await expect(requestCard(Juno, "incoming", "Ines")).toBeVisible();
			await requestChatFromSeatMenu(Teo, 3);
			await expect(requestCard(Juno, "incoming", "Teo")).toBeVisible();
			await requestChatFromSeatMenu(Bram, 3);
			await expect(requestCard(Juno, "incoming", "Bram")).toBeVisible();
			const names = await Juno.getByTestId("request-card").evaluateAll(
				(elements) => elements.map((element) => element.getAttribute("data-name")),
			);
			expect(names).toEqual(["Ines", "Teo", "Bram"]);
			await Juno.keyboard.press("1");
			await expectOverlayLayout(Juno, ["Juno", "Ines"]);
			await expectOverlayLayout(Ines, ["Juno", "Ines"]);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(Bram.getByTestId("conversation-overlay")).toHaveCount(0);
			await Juno.keyboard.press("Backspace");
			await expect(Juno.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectOverlayLayout(Ines, ["Ines"]);
			await expect(memberSquare(Ines, "Juno")).toHaveCount(0);
			await Ines.keyboard.press("Backspace");
			await expect(Ines.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(Ines.getByTestId("conversation-row")).toHaveCount(0);

			// Key 2 accepts the second waiting request.
			await requestChatFromSeatMenu(Teo, 3);
			await expect(requestCard(Juno, "incoming", "Teo")).toBeVisible();
			await requestChatFromSeatMenu(Bram, 3);
			await expect(requestCard(Juno, "incoming", "Bram")).toBeVisible();
			await requestChatFromSeatMenu(Odile, 3);
			await expect(requestCard(Juno, "incoming", "Odile")).toBeVisible();
			await Juno.keyboard.press("2");
			await expectOverlayLayout(Juno, ["Juno", "Bram"]);
			await expectOverlayLayout(Bram, ["Juno", "Bram"]);
			for (const page of [Juno, Teo, Bram, Odile]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(Odile.getByTestId("conversation-overlay")).toHaveCount(0);
			await Juno.keyboard.press("Backspace");
			await expect(Juno.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectOverlayLayout(Bram, ["Bram"]);
			await expect(memberSquare(Bram, "Juno")).toHaveCount(0);

			// Key 3 accepts the third waiting request.
			await requestChatFromSeatMenu(Teo, 3);
			await expect(requestCard(Juno, "incoming", "Teo")).toBeVisible();
			await requestChatFromSeatMenu(Odile, 3);
			await expect(requestCard(Juno, "incoming", "Odile")).toBeVisible();
			await requestChatFromSeatMenu(Ines, 3);
			await expect(requestCard(Juno, "incoming", "Ines")).toBeVisible();
			await Juno.keyboard.press("3");
			await expectOverlayLayout(Juno, ["Juno", "Ines"]);
			await expectOverlayLayout(Ines, ["Juno", "Ines"]);
			for (const page of [Juno, Ines, Teo, Odile]) {
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(Odile.getByTestId("conversation-overlay")).toHaveCount(0);
			for (const name of Object.keys(table.captures)) {
				expect(table.captures[name]?.errors ?? []).toEqual([]);
			}
		} finally {
			await table.close();
		}
	});

	test("storyteller key 2 accepts the second waiting request before opening setup", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			await requestStorytellerChat(ines.page, "Rae");
			await expect(
				requestCard(st.page, "incoming", "Ines"),
			).toBeVisible();
			await requestStorytellerChat(teo.page, "Rae");
			await expect(requestCard(st.page, "incoming", "Teo")).toBeVisible();

			// Key 2 accepts the second waiting request instead of opening the
			// storyteller's edition setup step.
			await st.page.keyboard.press("2");
			await expect(st.page.getByTestId("setup-screen")).toHaveCount(0);
			await expectOverlayLayout(st.page, ["Rae", "Teo"]);
			await expectOverlayLayout(teo.page, ["Rae", "Teo"]);
			await expect(st.page.getByTestId("request-card")).toHaveCount(0);
			await expect(ines.page.getByTestId("request-card")).toHaveCount(0);
			await expect(ines.page.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			for (const player of [ines, teo, st]) {
				expect(player.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("adding a third member sends a request and accepting joins the same conversation", async ({
		browser,
	}) => {
		const table = await openHostTable(browser, "Thornfield", 5, [
			"Ines",
			"Teo",
			"Juno",
		]);
		try {
			const { Ines, Teo, Juno } = table.pages;
			if (!Ines || !Teo || !Juno) throw new Error("pages missing");
			await startConversation(Ines, "Ines", Teo, "Teo", 2);
			await Ines.getByTestId("conversation-add-player").click();
			const menu = Ines.getByTestId("conversation-add-menu");
			await expect(menu).toBeVisible();
			await expect(
				menu.locator('[data-testid="conversation-add-option"]'),
			).toHaveCount(1);
			await expect(
				menu.locator(
					'[data-testid="conversation-add-option"][data-name="Ines"]',
				),
			).toHaveCount(0);
			await expect(
				menu.locator(
					'[data-testid="conversation-add-option"][data-name="Teo"]',
				),
			).toHaveCount(0);
			await menu
				.locator(
					'[data-testid="conversation-add-option"][data-name="Juno"]',
				)
				.click();
			await expect(menu).toHaveCount(0);
			await expect(requestCard(Ines, "outgoing", "Juno")).toBeVisible();
			await expect(requestCard(Juno, "incoming", "Ines")).toBeVisible();
			await expect(Teo.getByTestId("request-card")).toHaveCount(0);
			await acceptRequest(Juno, "Ines");
			for (const page of [Ines, Teo, Juno]) {
				await expectOverlayLayout(page, ["Ines", "Teo", "Juno"]);
				await expect(conversationRow(page, ["Ines", "Teo", "Juno"])).toHaveCount(
					1,
				);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			for (const name of Object.keys(table.captures)) {
				expect(table.captures[name]?.errors ?? []).toEqual([]);
			}
		} finally {
			await table.close();
		}
	});

	test("a non-member joins through a member, and only that member can accept or decline", async ({
		browser,
	}) => {
		const table = await openHostTable(browser, "Thornfield", 5, [
			"Ines",
			"Teo",
			"Juno",
		]);
		try {
			const { Ines, Teo, Juno } = table.pages;
			if (!Ines || !Teo || !Juno) throw new Error("pages missing");
			await startConversation(Ines, "Ines", Teo, "Teo", 2);

			// Juno asks Ines, who is in the conversation. Teo must not see an
			// incoming request and pressing 1 as Teo must do nothing.
			await requestChatFromSeatMenu(Juno, 1);
			await expect(requestCard(Ines, "incoming", "Juno")).toBeVisible();
			await expect(requestCard(Juno, "outgoing", "Ines")).toBeVisible();
			await expect(Teo.getByTestId("request-card")).toHaveCount(0);
			await Teo.keyboard.press("1");
			await expect(Teo.getByTestId("conversation-overlay")).toBeVisible();
			await expect(memberSquare(Teo, "Juno")).toHaveCount(0);
			await expect(requestCard(Ines, "incoming", "Juno")).toBeVisible();

			// Ines declines; Juno stays out.
			await requestCard(Ines, "incoming", "Juno")
				.getByTestId("request-decline")
				.click();
			await expect(Ines.getByTestId("request-card")).toHaveCount(0);
			await expect(Juno.getByTestId("request-card")).toHaveCount(0);
			await expect(Juno.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectOverlayLayout(Ines, ["Ines", "Teo"]);

			// Juno asks again and Ines accepts; Juno joins the same conversation.
			await requestChatFromSeatMenu(Juno, 1);
			await acceptRequest(Ines, "Juno");
			for (const page of [Ines, Teo, Juno]) {
				await expectOverlayLayout(page, ["Ines", "Teo", "Juno"]);
				await expect(conversationRow(page, ["Ines", "Teo", "Juno"])).toHaveCount(
					1,
				);
			}
			for (const name of Object.keys(table.captures)) {
				expect(table.captures[name]?.errors ?? []).toEqual([]);
			}
		} finally {
			await table.close();
		}
	});

	test("Leave, Backspace and T return the leaver to the square, cancel outgoing requests, and keep a conversation open when one member is left", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const table = await openHostTable(browser, "Thornfield", 6, [
			"Ines",
			"Teo",
			"Juno",
			"Bram",
		]);
		try {
			const { Ines, Teo, Juno, Bram } = table.pages;
			if (!Ines || !Teo || !Juno || !Bram) throw new Error("pages missing");

			// Leave button: the leaver returns to the square and the remaining
			// member stays in the conversation until they choose to leave.
			await startConversation(Ines, "Ines", Teo, "Teo", 2);
			await Ines.getByTestId("conversation-leave").click();
			await expect(Ines.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Ines);
			await expectOverlayLayout(Teo, ["Teo"]);
			await expect(memberSquare(Teo, "Ines")).toHaveCount(0);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(conversationRow(page, ["Teo"])).toBeVisible();
				await expect(page.getByTestId("conversation-row")).toHaveCount(1);
			}
			// The remaining member can wait there, then leave when they choose.
			await Teo.waitForTimeout(200);
			await expectOverlayLayout(Teo, ["Teo"]);
			await Teo.keyboard.press("Backspace");
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Teo);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}

			// Backspace leaves the presser in the square and keeps the
			// conversation open for the remaining member.
			await startConversation(Teo, "Teo", Juno, "Juno", 3);
			await Teo.keyboard.press("Backspace");
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Teo);
			await expectOverlayLayout(Juno, ["Juno"]);
			await expect(conversationRow(Teo, ["Juno"])).toBeVisible();
			await Juno.getByTestId("conversation-leave").click();
			await expect(Juno.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Juno);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}

			// With three members, leaving keeps the conversation going for the
			// others and cancels the leaver's outgoing add request.
			await startConversation(Ines, "Ines", Teo, "Teo", 2);
			await Ines.getByTestId("conversation-add-player").click();
			await Ines.locator(
				'[data-testid="conversation-add-option"][data-name="Juno"]',
			).click();
			await expect(requestCard(Juno, "incoming", "Ines")).toBeVisible();
			await acceptRequest(Juno, "Ines");
			for (const page of [Ines, Teo, Juno]) {
				await expectOverlayLayout(page, ["Ines", "Teo", "Juno"]);
			}
			await Ines.getByTestId("conversation-add-player").click();
			await Ines.locator(
				'[data-testid="conversation-add-option"][data-name="Bram"]',
			).click();
			await expect(requestCard(Bram, "incoming", "Ines")).toBeVisible();
			await Ines.getByTestId("conversation-leave").click();
			await expect(Ines.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Ines);
			await expect(Bram.getByTestId("request-card")).toHaveCount(0);
			await expect(Ines.getByTestId("request-card")).toHaveCount(0);
			for (const page of [Teo, Juno]) {
				await expectOverlayLayout(page, ["Teo", "Juno"]);
				await expect(memberSquare(page, "Ines")).toHaveCount(0);
			}
			// Now only one member is left, so the conversation stays open for
			// Juno until they choose to leave.
			await Teo.keyboard.press("Backspace");
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Teo);
			await expectOverlayLayout(Juno, ["Juno"]);
			await expect(memberSquare(Juno, "Teo")).toHaveCount(0);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(conversationRow(page, ["Juno"])).toBeVisible();
				await expect(page.getByTestId("conversation-row")).toHaveCount(1);
			}
			await Juno.keyboard.press("Backspace");
			await expect(Juno.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Juno);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}

			// T shows the town square for the presser through the shared
			// keymap; the remaining member leaves with their own T.
			await startConversation(Bram, "Bram", Teo, "Teo", 2);
			await Bram.keyboard.press("t");
			await expect(Bram.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Bram);
			await expectOverlayLayout(Teo, ["Teo"]);
			await expect(conversationRow(Bram, ["Teo"])).toBeVisible();
			await Teo.keyboard.press("t");
			await expect(Teo.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(Teo);
			for (const page of [Ines, Teo, Juno, Bram]) {
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
			}
			for (const name of Object.keys(table.captures)) {
				expect(table.captures[name]?.errors ?? []).toEqual([]);
			}
		} finally {
			await table.close();
		}
	});

	test("hovering shows no icons, Enter shows both icons on every other player tile, and the seat menu requests a chat", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 7 });
		const contexts: BrowserContext[] = [];
		try {
			const names = ["Ines", "Teo", "Juno", "Bram", "Odile", "Kit"];
			const seatNumbers = [1, 2, 3, 4, 5, 7];
			const joined: Array<{
				context: BrowserContext;
				page: Page;
				capture: ReturnType<typeof attachCapture>;
			}> = [];
			for (let index = 0; index < names.length; index += 1) {
				const name = names[index];
				const seatNumber = seatNumbers[index];
				if (!name || seatNumber === undefined) continue;
				const player = await joinPlayer(browser, host, name, seatNumber);
				contexts.push(player.context);
				joined.push(player);
			}
			const ines = joined[0];
			if (!ines) throw new Error("Ines missing");
			const pageInes = ines.page;

			// The player's seat menu has the request action.
			await clickSeatTile(pageInes, 3);
			const menu = pageInes.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-request-chat").click();
			await expect(requestCard(pageInes, "outgoing", "Juno")).toBeVisible();
			const juno = joined[2];
			if (!juno) throw new Error("Juno missing");
			await expect(requestCard(juno.page, "incoming", "Ines")).toBeVisible();
			await requestCard(pageInes, "outgoing", "Juno")
				.getByTestId("request-cancel")
				.click();
			await expect(pageInes.getByTestId("request-card")).toHaveCount(0);
			await expect(juno.page.getByTestId("request-card")).toHaveCount(0);

			// Hovering any occupied tile never shows chat or whisper icons.
			for (const seatNumber of seatNumbers) {
				await seatLocator(pageInes, seatNumber)
					.getByTestId("seat-tile")
					.hover();
				await expect(pageInes.getByTestId("chat-bubble")).toHaveCount(0);
				await expect(pageInes.getByTestId("whisper-envelope")).toHaveCount(
					0,
				);
			}
			await pageInes.mouse.move(1, 1);

			// Enter: both icons on every other occupied tile, never on own or
			// the empty seat. Whispers go only to adjacent seats, so the
			// envelope shows only on seats 2 and 7.
			await pageInes.keyboard.press("Enter");
			await expect(pageInes.getByTestId("chat-bubble")).toHaveCount(5);
			await expect(pageInes.getByTestId("whisper-envelope")).toHaveCount(2);
			for (const seatNumber of [2, 3, 4, 5, 7]) {
				const tile = seatLocator(pageInes, seatNumber).getByTestId(
					"seat-tile",
				);
				await expect(
					tile.getByTestId("chat-bubble"),
					`bubble on seat ${seatNumber}`,
				).toBeVisible();
			}
			for (const seatNumber of [2, 7]) {
				await expect(
					seatLocator(pageInes, seatNumber).getByTestId("whisper-envelope"),
					`envelope on adjacent seat ${seatNumber}`,
				).toBeVisible();
			}
			for (const seatNumber of [1, 3, 4, 5, 6]) {
				await expect(
					seatLocator(pageInes, seatNumber).getByTestId("whisper-envelope"),
					`no envelope on seat ${seatNumber}`,
				).toHaveCount(0);
			}
			await expect(
				seatLocator(pageInes, 1).getByTestId("chat-bubble"),
			).toHaveCount(0);
			await expect(
				seatLocator(pageInes, 6).getByTestId("chat-bubble"),
			).toHaveCount(0);

			// Clicking the bubble sends the request.
			await seatLocator(pageInes, 2)
				.getByTestId("chat-bubble")
				.click();
			await expect(requestCard(pageInes, "outgoing", "Teo")).toBeVisible();
			const teo = joined[1];
			if (!teo) throw new Error("Teo missing");
			await expect(requestCard(teo.page, "incoming", "Ines")).toBeVisible();
			await expect(pageInes.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			await requestCard(pageInes, "outgoing", "Teo")
				.getByTestId("request-cancel")
				.click();
			await expect(pageInes.getByTestId("request-card")).toHaveCount(0);
			await expect(teo.page.getByTestId("request-card")).toHaveCount(0);

			// Storytellers see both icons on every occupied player seat.
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			await st.page.keyboard.press("Enter");
			await expect(st.page.getByTestId("chat-bubble")).toHaveCount(6);
			await expect(st.page.getByTestId("whisper-envelope")).toHaveCount(6);
			for (const seatNumber of seatNumbers) {
				const tile = seatLocator(st.page, seatNumber).getByTestId("seat-tile");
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
				seatLocator(st.page, 6).getByTestId("chat-bubble"),
			).toHaveCount(0);
			await expect(
				seatLocator(st.page, 6).getByTestId("whisper-envelope"),
			).toHaveCount(0);
			await expect(st.page.locator(".storyteller-row").getByTestId("chat-bubble")).toHaveCount(0);
			await expect(
				st.page.locator(".storyteller-row").getByTestId("whisper-envelope"),
			).toHaveCount(0);
			for (const player of [...joined, st]) {
				expect(player.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("clicking the envelope opens a whisper composer for that player, not a chat request", async ({
		browser,
	}) => {
		const table = await openHostTable(browser, "Thornfield", 6, [
			"Ines",
			"Bram",
			"Teo",
		]);
		try {
			const { Ines, Teo, Bram } = table.pages;
			if (!Ines || !Teo || !Bram) throw new Error("pages missing");
			await Ines.keyboard.press("Enter");
			const envelope = seatLocator(Ines, 2).getByTestId("whisper-envelope");
			await expect(envelope).toBeVisible();
			await envelope.click();
			const composer = Ines.locator(
				'[data-testid="whisper-composer"][data-recipient="Bram"]',
			);
			await expect(composer).toBeVisible();
			await expect(composer).toContainText(/Bram/);
			const field = composer.locator("input, textarea").first();
			await expect(field).toBeFocused();
			await expect(Ines.getByTestId("request-card")).toHaveCount(0);
			await expect(Teo.getByTestId("request-card")).toHaveCount(0);
			await expect(Bram.getByTestId("request-card")).toHaveCount(0);
			await expect(Ines.getByTestId("conversation-overlay")).toHaveCount(0);
			expect(table.captures.Ines?.errors ?? []).toEqual([]);
			expect(table.captures.Teo?.errors ?? []).toEqual([]);
			expect(table.captures.Bram?.errors ?? []).toEqual([]);
		} finally {
			await table.close();
		}
	});

	test("the overlay shows each member's square with no tokens or reminders, buttons under the squares, and storytellers join by clicking the conversation", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);

			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await ines.page.getByTestId("conversation-add-player").click();
			await ines.page
				.locator(
					'[data-testid="conversation-add-option"][data-name="Juno"]',
				)
				.click();
			await acceptRequest(juno.page, "Ines");
			for (const page of [ines.page, teo.page, juno.page]) {
				await expectOverlayLayout(page, ["Ines", "Teo", "Juno"]);
			}
			await expectButtonsUnderSquares(ines.page);

			// Storyteller joins any conversation by clicking it; members see
			// the storyteller join with no request.
			await expect(conversationRow(st.page, ["Ines", "Teo", "Juno"])).toBeVisible();
			await st.page
				.getByTestId("conversation-row")
				.filter({ hasText: "Ines" })
				.click();
			await expectOverlayLayout(st.page, ["Rae", "Ines", "Teo", "Juno"]);
			await expectButtonsUnderSquares(st.page);
			await expect(st.page.getByTestId("request-card")).toHaveCount(0);
			await expect(ines.page.getByTestId("request-card")).toHaveCount(0);
			await expectOverlayLayout(ines.page, ["Rae", "Ines", "Teo", "Juno"]);
			await expect(
				st.page.getByTestId("conversation-row").filter({ hasText: "Ines" }),
			).toHaveAttribute("data-current", "true");

			// Storyteller leaves; the three players keep their conversation.
			await st.page.keyboard.press("Backspace");
			await expect(st.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(st.page);
			for (const page of [ines.page, teo.page, juno.page]) {
				await expectOverlayLayout(page, ["Ines", "Teo", "Juno"]);
				await expect(memberSquare(page, "Rae")).toHaveCount(0);
			}
			for (const player of [ines, teo, juno, st]) {
				expect(player.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player outside sees no change to the board, Voice lists members to everyone except spectators, and a spectator listens invisibly", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const bram = await joinPlayer(browser, host, "Bram", 4);
			contexts.push(bram.context);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);

			const boardBefore = await bram.page.getByTestId("board").innerHTML();
			const bramTilesBefore = await seatTileStyles(bram.page, [1, 2, 3, 4]);
			const inesTilesBefore = await seatTileStyles(ines.page, [1, 2, 3, 4]);

			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);

			for (const page of [
				ines.page,
				teo.page,
				bram.page,
				st.page,
				sora.page,
			]) {
				const row = conversationRow(page, ["Ines", "Teo"]);
				await expect(row).toBeVisible();
				await expect(row).not.toContainText("Sora");
				await expect(page.getByTestId("voice-panel")).not.toContainText(
					"Sora",
				);
			}
			await expect(
				conversationRow(ines.page, ["Ines", "Teo"]),
			).toHaveAttribute("data-current", "true");
			await expect(
				conversationRow(teo.page, ["Ines", "Teo"]),
			).toHaveAttribute("data-current", "true");
			await expect(
				conversationRow(bram.page, ["Ines", "Teo"]),
			).not.toHaveAttribute("data-current", "true");
			await expect(
				conversationRow(st.page, ["Ines", "Teo"]),
			).not.toHaveAttribute("data-current", "true");
			const currentRow = conversationRow(ines.page, ["Ines", "Teo"]);
			await expect(currentRow).not.toContainText("you are here");
			await expect(currentRow).toContainText("Ines, Teo");
			const otherRow = conversationRow(bram.page, ["Ines", "Teo"]);
			const [currentBorder, otherBorder] = await Promise.all([
				currentRow.evaluate((element) => getComputedStyle(element).borderColor),
				otherRow.evaluate((element) => getComputedStyle(element).borderColor),
			]);
			expect(currentBorder).not.toBe(otherBorder);

			// The outsider's board is byte-for-byte unchanged and nothing dims.
			await expect(bram.page.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			expect(await bram.page.getByTestId("board").innerHTML()).toBe(
				boardBefore,
			);
			expect(await seatTileStyles(bram.page, [1, 2, 3, 4])).toEqual(
				bramTilesBefore,
			);
			expectNoDimming(await seatTileStyles(bram.page, [1, 2, 3, 4]));
			expectNoDimming(await seatTileStyles(ines.page, [1, 2, 3, 4]));
			const inesTilesAfter = await seatTileStyles(ines.page, [1, 2, 3, 4]);
			for (let index = 0; index < inesTilesBefore.length; index += 1) {
				expect(inesTilesAfter[index]?.className).toBe(
					inesTilesBefore[index]?.className,
				);
				expect(inesTilesAfter[index]?.style).toBe(
					inesTilesBefore[index]?.style,
				);
			}
			for (const player of [ines, teo, bram]) {
				expectSpectatorsOnlyInUsersOverlayData(player.capture, ["Sora"]);
			}

			// The spectator hears by clicking the conversation row, is never
			// shown the overlay, is never listed and cannot request.
			const row = conversationRow(sora.page, ["Ines", "Teo"]);
			await row.click();
			await expect(row).toHaveAttribute("data-listening", "true");
			await sora.page.waitForTimeout(200);
			for (const player of [ines, teo, bram]) {
				await expect(
					conversationRow(player.page, ["Ines", "Teo"]),
				).not.toContainText("Sora");
				await expect(
					player.page.getByTestId("voice-panel"),
				).not.toContainText("Sora");
				expectSpectatorsOnlyInUsersOverlayData(player.capture, ["Sora"]);
			}
			await expect(sora.page.getByTestId("conversation-overlay")).toHaveCount(
				0,
			);
			await expect(sora.page.getByTestId("board")).not.toContainText("Sora");
			await expect(sora.page.getByTestId("voice-panel")).not.toContainText(
				"Sora",
			);
			await expect(conversationRow(sora.page, ["Ines", "Teo"])).not.toContainText(
				"Sora",
			);
			await expect(conversationRow(bram.page, ["Ines", "Teo"])).not.toContainText(
				"Sora",
			);
			await expect(conversationRow(st.page, ["Ines", "Teo"])).not.toContainText(
				"Sora",
			);
			await sora.page.keyboard.press("Enter");
			await expect(sora.page.getByTestId("chat-bubble")).toHaveCount(0);
			await expect(sora.page.getByTestId("whisper-envelope")).toHaveCount(0);
			await expect(sora.page.getByTestId("request-card")).toHaveCount(0);
			for (const player of [ines, teo, juno, bram, st, sora]) {
				expect(player.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("dusk ends conversations and cancels pending requests", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);

			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await ines.page.getByTestId("conversation-add-player").click();
			await ines.page
				.locator(
					'[data-testid="conversation-add-option"][data-name="Juno"]',
				)
				.click();
			await expect(requestCard(juno.page, "incoming", "Ines")).toBeVisible();

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
				await expectInSquare(page);
			}
			for (const page of [ines.page, teo.page, juno.page, st.page]) {
				await expect(page.getByTestId("conversation-row")).toHaveCount(0);
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}
			for (const player of [ines, teo, juno, st]) {
				expect(player.capture.errors).toEqual([]);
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
		test(`conversation screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiStoryteller(host);
				await joinApiPlayer(host, "Bram", 4);
				await joinApiPlayer(host, "Odile", 5);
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
				await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
				await ines.page.getByTestId("conversation-add-player").click();
				await ines.page
					.locator(
						'[data-testid="conversation-add-option"][data-name="Juno"]',
					)
					.click();
				await acceptRequest(juno.page, "Ines");
				await expectOverlayLayout(ines.page, ["Ines", "Teo", "Juno"]);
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

		test(`main screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiStoryteller(host);
				await joinApiPlayer(host, "Bram", 4);
				await joinApiPlayer(host, "Odile", 5);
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
				await startConversation(teo.page, "Teo", juno.page, "Juno", 3);
				if (variant.name === "phone") {
					await ines.page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^voice$/i })
						.click();
					await expect(
						conversationRow(ines.page, ["Teo", "Juno"]),
					).toBeVisible();
					await ines.page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^board$/i })
						.click();
					await expect(ines.page.getByTestId("voice-panel")).toBeHidden();
				} else {
					await expect(
						conversationRow(ines.page, ["Teo", "Juno"]),
					).toBeVisible();
				}
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await expect(ines.page).toHaveScreenshot(
					`main-${variant.name}.png`,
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

		test(`phone-voice screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiStoryteller(host);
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
				const bram = await joinPlayer(browser, host, "Bram", 4);
				contexts.push(bram.context);
				const odile = await joinPlayer(browser, host, "Odile", 5);
				contexts.push(odile.context);
				await startConversation(bram.page, "Bram", odile.page, "Odile", 5);
				await requestChatWithEnter(teo.page, 1);
				await requestChatFromSeatMenu(ines.page, 3);
				if (variant.name === "phone") {
					await ines.page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^voice$/i })
						.click();
					await expect(ines.page.getByTestId("voice-panel")).toBeVisible();
				}
				await expect(
					requestCard(ines.page, "incoming", "Teo"),
				).toBeVisible();
				await expect(
					requestCard(ines.page, "outgoing", "Juno"),
				).toBeVisible();
				await expect(
					conversationRow(ines.page, ["Bram", "Odile"]),
				).toBeVisible();
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await ines.page.addStyleTag({ content: STABLE_REQUEST_STYLE });
				await expect(ines.page).toHaveScreenshot(
					`phone-voice-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [
							ines.page.getByTestId("request-countdown"),
							ines.page.getByTestId("request-progress"),
						],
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
