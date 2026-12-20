import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	joinPlayer,
	joinStoryteller,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	ensureGameStarted,
	seatLocator,
} from "./helpers/ui.js";

async function apiJoin(
	host: RunningHost,
	name: string,
	role: "player" | "spectator",
): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role }),
		},
	);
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
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/claim`,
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

async function pageToken(page: Page, tableId: string): Promise<string> {
	const token = await page.evaluate((id) => {
		const raw = window.localStorage.getItem(`clockingham:${id}`);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { token?: unknown };
		return typeof parsed.token === "string" ? parsed.token : null;
	}, tableId);
	if (!token) throw new Error("session token missing");
	return token;
}

let wsCounter = 0;

function sendWsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCounter += 1;
	const clientMessageId = `morph-${wsCounter}`;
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
					reject(new Error(`WebSocket command ${command} rejected`));
				}
			}
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error(`WebSocket command ${command} failed`));
		});
	});
}

async function markNode(locator: Locator, name: string): Promise<void> {
	await locator.evaluate((node, key) => {
		const holder = window as unknown as {
			__morphProbes?: Record<string, Element>;
		};
		if (!holder.__morphProbes) holder.__morphProbes = {};
		holder.__morphProbes[key] = node;
	}, name);
}

async function expectSameNode(
	locator: Locator,
	name: string,
	description: string,
): Promise<void> {
	const same = await locator.evaluate((node, key) => {
		const holder = window as unknown as {
			__morphProbes?: Record<string, Element>;
		};
		return holder.__morphProbes?.[key] === node;
	}, name);
	expect(same, `${description} was rebuilt`).toBe(true);
}

async function selectTextTab(page: Page, name: string): Promise<void> {
	const tab = page.locator(
		`[data-testid="text-panel"] [data-testid="text-tab"][data-tab="${name}"]`,
	);
	await expect(tab).toBeVisible();
	if ((await tab.getAttribute("data-current")) !== "true") {
		await tab.click();
	}
}

async function composerState(page: Page): Promise<{
	focused: boolean;
	value: string;
	start: number;
	end: number;
}> {
	return page.evaluate(() => {
		const field = document.querySelector<HTMLInputElement>(
			'[data-testid="text-input"]',
		);
		if (!field) throw new Error("text input missing");
		return {
			focused: document.activeElement === field,
			value: field.value,
			start: field.selectionStart ?? -1,
			end: field.selectionEnd ?? -1,
		};
	});
}

async function scrollToY(
	page: Page,
	selector: string,
	top: number,
): Promise<void> {
	const target = page.locator(selector);
	await expect(target).toBeVisible();
	await expect
		.poll(() =>
			target.evaluate((element) => element.scrollHeight > element.clientHeight),
		)
		.toBe(true);
	await target.evaluate((element, value) => {
		element.scrollTop = value;
	}, top);
	await expect
		.poll(() => target.evaluate((element) => Math.round(element.scrollTop)))
		.toBe(top);
}

async function scrollY(page: Page, selector: string): Promise<number> {
	return page
		.locator(selector)
		.evaluate((element) => Math.round(element.scrollTop));
}

async function sendPhaseUpdate(desktop: Page, target: Page): Promise<void> {
	const sourceIndicator = desktop.getByTestId("phase-indicator");
	const targetIndicator = target.getByTestId("phase-indicator");
	const current = (await targetIndicator.getAttribute("data-phase")) ?? "day";
	const next = current === "day" ? "night" : "day";
	await desktop.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}
	});
	await desktop.keyboard.press("n");
	await expect(sourceIndicator).toHaveAttribute("data-phase", next);
	await expect(targetIndicator).toHaveAttribute("data-phase", next);
}

async function openNomination(
	page: Page,
	nominatorSeat: number,
	nomineeSeat: number,
): Promise<Locator> {
	await ensureGameStarted(page);
	await clickSeatTile(page, nominatorSeat);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-nominate").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	await clickSeatTile(page, nomineeSeat);
	const panel = page.getByTestId("nomination-panel");
	await expect(panel).toBeVisible();
	return panel;
}

test.describe("C5 DOM morphing", () => {
	test("typing in the text box while state updates arrive keeps focus and the caret", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			await selectTextTab(ines.page, "Public");
			await selectTextTab(rae.page, "Public");

			const raeInput = rae.page.getByTestId("text-input");
			await expect(raeInput).toBeVisible();
			await raeInput.fill("morph first");
			await rae.page.getByTestId("text-send").click();
			const firstMessage = ines.page
				.getByTestId("text-message")
				.filter({ hasText: "morph first" });
			await expect(firstMessage).toBeVisible();
			await markNode(firstMessage, "first-message");

			const input = ines.page.getByTestId("text-input");
			await expect(input).toBeVisible();
			await input.click();
			await ines.page.keyboard.type("helo");
			await expect(input).toHaveValue("helo");
			await input.evaluate((node) => {
				const field = node as HTMLInputElement;
				field.focus();
				field.setSelectionRange(2, 2);
			});
			await markNode(input, "composer");

			await raeInput.fill("morph ping");
			await rae.page.getByTestId("text-send").click();
			await expect(
				ines.page
					.getByTestId("text-message")
					.filter({ hasText: "morph ping" }),
			).toBeVisible();

			await expectSameNode(input, "composer", "text composer");
			await expectSameNode(firstMessage, "first-message", "existing message");
			let state = await composerState(ines.page);
			expect(state.focused, "composer lost focus").toBe(true);
			expect(state.value).toBe("helo");
			expect(state.start).toBe(2);
			expect(state.end).toBe(2);

			await input.evaluate((node) => {
				const field = node as HTMLInputElement;
				field.focus();
				field.setSelectionRange(1, 3);
			});
			await raeInput.fill("morph pong");
			await rae.page.getByTestId("text-send").click();
			await expect(
				ines.page
					.getByTestId("text-message")
					.filter({ hasText: "morph pong" }),
			).toBeVisible();

			await expectSameNode(input, "composer", "text composer");
			state = await composerState(ines.page);
			expect(state.focused, "composer lost focus").toBe(true);
			expect(state.value).toBe("helo");
			expect(state.start).toBe(1);
			expect(state.end).toBe(3);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("scroll positions survive updates in scrolling panels", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const rae = await joinStoryteller(browser, host, "Rae", {
				width: 1200,
				height: 520,
			});
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			await rae.page.keyboard.press("5");
			const setupSelector = '[data-testid="setup-screen"]';
			await expect(rae.page.locator(setupSelector)).toBeVisible();
			await expect
				.poll(() => rae.page.getByTestId("setup-character").count())
				.toBeGreaterThan(0);
			await scrollToY(rae.page, setupSelector, 160);
			await markNode(rae.page.locator(setupSelector), "setup");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, setupSelector)).toBe(160);
			await expectSameNode(
				rae.page.locator(setupSelector),
				"setup",
				"setup screen",
			);
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.locator(setupSelector)).toHaveCount(0);

			await rae.page.keyboard.press("/");
			const shortcutsSelector = '[data-testid="shortcuts-overlay"]';
			await expect(rae.page.locator(shortcutsSelector)).toBeVisible();
			await scrollToY(rae.page, shortcutsSelector, 80);
			await markNode(rae.page.locator(shortcutsSelector), "shortcuts");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, shortcutsSelector)).toBe(80);
			await expectSameNode(
				rae.page.locator(shortcutsSelector),
				"shortcuts",
				"shortcuts overlay",
			);
			await rae.page.keyboard.press("Escape");
			await expect(rae.page.locator(shortcutsSelector)).toHaveCount(0);

			const characterIds = [
				"clairvoyant",
				"detective",
				"bookkeeper",
				"laundry-attendant",
				"adulterer",
				"bandit",
			];
			for (const [index, characterId] of characterIds.entries()) {
				await assignCharacterOnBoard(rae.page, index + 1, characterId);
				await expect(
					seatLocator(rae.page, index + 1).getByTestId("token-official"),
				).toBeVisible();
			}

			await seatLocator(rae.page, 1).getByTestId("add-reminder").click();
			const pickerSelector = '[data-testid="reminder-picker"]';
			await expect(rae.page.locator(pickerSelector)).toBeVisible();
			await scrollToY(rae.page, pickerSelector, 120);
			await markNode(rae.page.locator(pickerSelector), "picker");
			await sendPhaseUpdate(quinn.page, rae.page);
			expect(await scrollY(rae.page, pickerSelector)).toBe(120);
			await expectSameNode(
				rae.page.locator(pickerSelector),
				"picker",
				"reminder picker",
			);

			await rae.page
				.locator(pickerSelector)
				.getByTestId("reminder-option")
				.first()
				.click();
			await expect(rae.page.locator(pickerSelector)).toHaveCount(0);
			const chipSelector =
				'[data-testid="seat"][data-seat="1"] [data-testid="reminder-chip"]';
			await expect(rae.page.locator(chipSelector)).toBeVisible();
			await markNode(rae.page.locator(chipSelector), "reminder-chip");
			await sendPhaseUpdate(quinn.page, rae.page);
			await expectSameNode(
				rae.page.locator(chipSelector),
				"reminder-chip",
				"reminder chip",
			);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the vote clock's long hand is the same element across sweep steps", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const names = ["Ines", "Priya", "Teo", "Bram", "Juno"];
			for (const [index, name] of names.entries()) {
				const token = await apiJoin(host, name, "player");
				await apiClaim(host, token, index + 1);
			}
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const token = await pageToken(rae.page, host.tableId);
			await sendWsCommand(host, token, "nomination.speed", { seconds: 0.5 });
			const panel = await openNomination(rae.page, 1, 2);
			const longHand = rae.page.getByTestId("clock-hand-long");
			await expect(longHand).toHaveAttribute("data-seat", "2");
			await markNode(longHand, "long-hand");

			await panel.getByTestId("nomination-countdown").click();
			await expect(
				rae.page.getByTestId("nomination-countdown-display"),
			).toBeVisible();
			await expect(longHand).toHaveAttribute("data-seat", "3", {
				timeout: 15_000,
			});
			await expectSameNode(longHand, "long-hand", "vote clock long hand");
			await expect(longHand).toHaveAttribute("data-seat", "4", {
				timeout: 5_000,
			});
			await expectSameNode(longHand, "long-hand", "vote clock long hand");
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("an open seat menu stays open through an unrelated update", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const token = await apiJoin(host, "Ines", "player");
			await apiClaim(host, token, 1);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			await clickSeatTile(rae.page, 1);
			const menu = rae.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "1");
			await markNode(menu, "seat-menu");
			const seatOneTile = seatLocator(rae.page, 1).getByTestId("seat-tile");
			await markNode(seatOneTile, "seat-one-tile");

			await assignCharacterOnBoard(quinn.page, 2, "hero");
			await expect(
				seatLocator(rae.page, 2).getByTestId("token-official"),
			).toBeVisible();

			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "1");
			await expectSameNode(menu, "seat-menu", "seat menu");
			await expectSameNode(seatOneTile, "seat-one-tile", "seat tile");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a seat claimed while a player watches stays clickable", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			await assignCharacterOnBoard(rae.page, 2, "hero");
			const token = await pageToken(rae.page, host.tableId);
			await sendWsCommand(host, token, "seating.set", { locked: true });
			const seat = seatLocator(ines.page, 2);
			await expect
				.poll(() =>
					seat
						.getByTestId("seat-tile")
						.evaluate((element) => element.tagName),
				)
				.toBe("DIV");
			const teoToken = await apiJoin(host, "Teo", "player");
			await apiClaim(host, teoToken, 2);
			await expect(seat).toHaveAttribute("data-occupied", "true");
			await expect(seat.getByTestId("seat-tile")).toContainText("Teo");

			await clickSeatTile(ines.page, 2);
			const menu = ines.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-seat", "2");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
