import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	DESKTOP,
	joinPlayer,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	seatLocator,
} from "./helpers/ui.js";

const TOUCH_PHONE = { hasTouch: true, isMobile: true };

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

async function apiJoinPlayer(
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<void> {
	const token = await apiJoin(host, name, "player");
	await apiClaim(host, token, seatNumber);
}

async function openBottomTab(page: Page, label: string): Promise<void> {
	await page
		.getByTestId("bottom-tabs")
		.locator(`[data-tab="${label}"]`)
		.click();
}

async function scrollToTop(page: Page, selector: string, top: number): Promise<number> {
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
	return top;
}

async function scrollTopOf(page: Page, selector: string): Promise<number> {
	return page
		.locator(selector)
		.evaluate((element) => Math.round(element.scrollTop));
}

async function markSameNode(page: Page, selector: string): Promise<void> {
	await page.evaluate((query) => {
		const element = document.querySelector(query);
		if (!element) throw new Error(`Missing ${query}`);
		const probes = (
			window as unknown as { __phoneScrollProbes?: Record<string, Element> }
		).__phoneScrollProbes;
		const store = probes ?? {};
		store[query] = element;
		(
			window as unknown as { __phoneScrollProbes?: Record<string, Element> }
		).__phoneScrollProbes = store;
	}, selector);
}

async function expectSameNode(page: Page, selector: string): Promise<void> {
	const same = await page.evaluate((query) => {
		const probes = (
			window as unknown as { __phoneScrollProbes?: Record<string, Element> }
		).__phoneScrollProbes;
		return (
			probes?.[query] !== undefined &&
			document.querySelector(query) === probes[query]
		);
	}, selector);
	expect(same, `${selector} was rebuilt`).toBe(true);
}

async function sendPhaseUpdates(
	desktop: Page,
	phone: Page,
	count: number,
): Promise<void> {
	const indicator = phone.getByTestId("phase-indicator");
	const desktopIndicator = desktop.getByTestId("phase-indicator");
	let current = (await indicator.getAttribute("data-phase")) ?? "day";
	await blurActive(desktop);
	for (let index = 0; index < count; index += 1) {
		current = current === "day" ? "night" : "day";
		await desktop.keyboard.press("n");
		await expect(desktopIndicator).toHaveAttribute("data-phase", current);
		await expect(indicator).toHaveAttribute("data-phase", current);
	}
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

async function blurActive(page: Page): Promise<void> {
	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}
	});
}

test.describe("phone scrolling", () => {
	test("phone Characters list keeps its scroll position and node across state updates", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 8 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const phone = await joinStoryteller(
				browser,
				host,
				"Kit",
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;

			await openBottomTab(phone.page, "Characters");
			await expect(phone.page.getByTestId("character-reference")).toBeVisible();
			await expect
				.poll(() => phone.page.getByTestId("reference-character").count())
				.toBeGreaterThan(0);

			const panelSelector = '[data-testid="character-reference"]';
			const listSelector = '[data-testid="character-reference-list"]';
			await scrollToTop(phone.page, listSelector, 240);
			await markSameNode(phone.page, panelSelector);
			await markSameNode(phone.page, listSelector);

			await sendPhaseUpdates(desktop.page, phone.page, 4);

			expect(await scrollTopOf(phone.page, listSelector)).toBe(240);
			await expectSameNode(phone.page, panelSelector);
			await expectSameNode(phone.page, listSelector);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});

	test("phone Night order list keeps its scroll position across state updates and content changes", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const playerNames = ["Ines", "Teo", "Bram", "Juno", "Odile"];
			const firstNightCharacters = [
				"clairvoyant",
				"cook",
				"detective",
				"bookkeeper",
				"peeping-tom",
			];
			for (const [index, name] of playerNames.entries()) {
				await apiJoinPlayer(host, name, index + 1);
			}
			const phone = await joinStoryteller(
				browser,
				host,
				"Kit",
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;

			for (const [index, characterId] of firstNightCharacters.entries()) {
				await assignCharacterOnBoard(phone.page, index + 1, characterId);
			}
			await blurActive(phone.page);
			await phone.page.keyboard.press("n");
			await expect(phone.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await openBottomTab(phone.page, "Night order");
			const stepsSelector = ".night-order-steps";
			await expect(
				phone.page.locator(
					'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
				),
			).toBeVisible();
			await scrollToTop(phone.page, stepsSelector, 120);
			await markSameNode(phone.page, '[data-testid="night-order"]');
			await markSameNode(phone.page, stepsSelector);

			await sendPhaseUpdates(desktop.page, phone.page, 2);

			expect(await scrollTopOf(phone.page, stepsSelector)).toBe(120);
			await expectSameNode(phone.page, '[data-testid="night-order"]');
			await expectSameNode(phone.page, stepsSelector);

			await clickSeatTile(desktop.page, 1);
			const menu = desktop.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-wake").click();
			await expect(
				phone.page
					.locator(
						'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
					)
					.getByTestId("night-order-complete"),
			).toBeVisible();

			expect(await scrollTopOf(phone.page, stepsSelector)).toBe(120);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});

	test("phone text thread keeps its scroll position across updates and new messages", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const phone = await joinPlayer(
				browser,
				host,
				"Ines",
				1,
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;

			await openBottomTab(phone.page, "Text");
			await selectTextTab(phone.page, "Public");
			await selectTextTab(desktop.page, "Public");
			const input = desktop.page.getByTestId("text-input");
			const send = desktop.page.getByTestId("text-send");
			for (let index = 0; index < 8; index += 1) {
				await input.fill(`scroll message ${index}`);
				await send.click();
			}
			await expect(
				phone.page
					.getByTestId("text-message")
					.filter({ hasText: "scroll message 7" }),
			).toBeAttached();

			const messagesSelector =
				'[data-testid="text-panel"] .text-messages';
			await scrollToTop(phone.page, messagesSelector, 120);
			await markSameNode(phone.page, '[data-testid="text-panel"]');
			await markSameNode(phone.page, messagesSelector);

			await blurActive(desktop.page);
			await sendPhaseUpdates(desktop.page, phone.page, 2);

			expect(await scrollTopOf(phone.page, messagesSelector)).toBe(120);
			await expectSameNode(phone.page, '[data-testid="text-panel"]');
			await expectSameNode(phone.page, messagesSelector);

			await input.fill("one more message");
			await send.click();
			await expect(
				phone.page
					.getByTestId("text-message")
					.filter({ hasText: "one more message" }),
			).toBeAttached();

			expect(await scrollTopOf(phone.page, messagesSelector)).toBe(120);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});

	test("Users overlay keeps its scroll position and node across updates", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const phone = await joinStoryteller(
				browser,
				host,
				"Kit",
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;
			for (let index = 0; index < 70; index += 1) {
				await apiJoin(host, `Spectator ${index}`, "spectator");
			}

			await blurActive(phone.page);
			await phone.page.keyboard.press("u");
			const overlaySelector = '[data-testid="users-overlay"]';
			const overlay = phone.page.locator(overlaySelector);
			await expect(overlay).toBeVisible();
			await expect
				.poll(() => overlay.getByTestId("users-chip").count())
				.toBe(72);

			await scrollToTop(phone.page, overlaySelector, 150);
			await markSameNode(phone.page, overlaySelector);

			await assignCharacterOnBoard(phone.page, 1, "clairvoyant");
			await expect(
				seatLocator(phone.page, 1).getByTestId("token-official"),
			).toBeVisible();

			expect(await scrollTopOf(phone.page, overlaySelector)).toBe(150);
			await expectSameNode(phone.page, overlaySelector);

			await apiJoin(host, "Late Spectator", "spectator");
			await expect
				.poll(() => overlay.getByTestId("users-chip").count())
				.toBe(73);

			expect(await scrollTopOf(phone.page, overlaySelector)).toBe(150);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});

	test("seat menu keeps its scroll position and node across updates", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await apiJoinPlayer(host, "Ines", 1);
			const phone = await joinStoryteller(browser, host, "Kit", {
				width: 1440,
				height: 420,
			});
			context = phone.context;
			await assignCharacterOnBoard(phone.page, 1, "hero");
			await blurActive(phone.page);
			await phone.page.keyboard.press("n");
			await expect(phone.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await clickSeatTile(phone.page, 1);
			const menuSelector = '[data-testid="seat-menu"]';
			const menu = phone.page.locator(menuSelector);
			await expect(menu).toBeVisible();
			const box = await menu.boundingBox();
			expect(box).not.toBeNull();
			if (box) {
				expect(box.y).toBeGreaterThanOrEqual(0);
				expect(box.y + box.height).toBeLessThanOrEqual(420 + 0.5);
			}
			await scrollToTop(phone.page, menuSelector, 80);
			await markSameNode(phone.page, menuSelector);

			await assignCharacterOnBoard(phone.page, 2, "introvert");
			await expect(
				seatLocator(phone.page, 2).getByTestId("token-official"),
			).toBeVisible();

			expect(await scrollTopOf(phone.page, menuSelector)).toBe(80);
			await expectSameNode(phone.page, menuSelector);

			await blurActive(phone.page);
			await phone.page.keyboard.press("n");
			await expect(phone.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			expect(await scrollTopOf(phone.page, menuSelector)).toBe(80);

			const anchor = seatLocator(phone.page, 1).getByTestId("seat-tile");
			const beforeAnchor = await anchor.boundingBox();
			await phone.page.setViewportSize({ width: 1000, height: 420 });
			await expect
				.poll(async () => (await anchor.boundingBox())?.x ?? 0)
				.not.toBe(beforeAnchor?.x ?? 0);
			await assignCharacterOnBoard(phone.page, 3, "bookkeeper");
			await expect(
				seatLocator(phone.page, 3).getByTestId("token-official"),
			).toBeVisible();
			const anchorBox = await anchor.boundingBox();
			const menuBox = await menu.boundingBox();
			expect(anchorBox).not.toBeNull();
			expect(menuBox).not.toBeNull();
			if (anchorBox && menuBox) {
				const expectedLeft = Math.max(
					8,
					Math.min(
						1000 - menuBox.width - 8,
						anchorBox.x + anchorBox.width / 2 - menuBox.width / 2,
					),
				);
				let expectedTop = anchorBox.y + anchorBox.height + 6;
				if (expectedTop + menuBox.height > 420 - 8) {
					expectedTop = Math.max(8, anchorBox.y - menuBox.height - 6);
				}
				expect(Math.abs(menuBox.x - expectedLeft)).toBeLessThanOrEqual(1);
				expect(Math.abs(menuBox.y - expectedTop)).toBeLessThanOrEqual(1);
			}
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("updates during a smooth scroll on a phone do not interrupt the scroll", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const playerNames = ["Ines", "Teo", "Bram", "Juno", "Odile"];
			const firstNightCharacters = [
				"clairvoyant",
				"cook",
				"detective",
				"bookkeeper",
				"peeping-tom",
			];
			for (const [index, name] of playerNames.entries()) {
				await apiJoinPlayer(host, name, index + 1);
			}
			const phone = await joinStoryteller(
				browser,
				host,
				"Kit",
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;
			for (const [index, characterId] of firstNightCharacters.entries()) {
				await assignCharacterOnBoard(phone.page, index + 1, characterId);
			}
			await sendPhaseUpdates(desktop.page, phone.page, 1);

			await openBottomTab(phone.page, "Night order");
			const stepsSelector = ".night-order-steps";
			const steps = phone.page.locator(stepsSelector);
			await expect(
				phone.page.locator(
					'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
				),
			).toBeVisible();
			await expect
				.poll(() =>
					steps.evaluate(
						(element) => element.scrollHeight - element.clientHeight,
					),
				)
				.toBeGreaterThan(150);
			const maxScroll = await steps.evaluate(
				(element) => element.scrollHeight - element.clientHeight,
			);
			const target = Math.min(200, maxScroll - 20);
			await steps.evaluate((element) => {
				element.scrollTop = 0;
			});
			await expect.poll(() => scrollTopOf(phone.page, stepsSelector)).toBe(0);

			await clickSeatTile(desktop.page, 1);
			const menu = desktop.page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();

			await steps.evaluate((element, top) => {
				element.scrollTo({ top, behavior: "smooth" });
			}, target);
			await menu.getByTestId("menu-wake").click();
			await expect(
				phone.page
					.locator(
						'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
					)
					.getByTestId("night-order-complete"),
			).toBeVisible();

			await expect
				.poll(async () => {
					const first = await scrollTopOf(phone.page, stepsSelector);
					await phone.page.waitForTimeout(60);
					const second = await scrollTopOf(phone.page, stepsSelector);
					return first === second;
				})
				.toBe(true);
			expect(
				Math.abs((await scrollTopOf(phone.page, stepsSelector)) - target),
			).toBeLessThanOrEqual(2);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});

	test("updates during a touch drag on a phone do not reset the scroll position", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 8 });
		let phoneContext: BrowserContext | null = null;
		let desktopContext: BrowserContext | null = null;
		try {
			const phone = await joinStoryteller(
				browser,
				host,
				"Kit",
				PHONE,
				TOUCH_PHONE,
			);
			phoneContext = phone.context;
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			desktopContext = desktop.context;

			await openBottomTab(phone.page, "Characters");
			await expect
				.poll(() => phone.page.getByTestId("reference-character").count())
				.toBeGreaterThan(0);
			const listSelector = '[data-testid="character-reference-list"]';
			await scrollToTop(phone.page, listSelector, 0);
			const list = phone.page.locator(listSelector);
			const box = await list.boundingBox();
			expect(box).not.toBeNull();
			if (!box) throw new Error("Characters list has no box");
			const x = box.x + box.width / 2;
			let y = box.y + box.height * 0.75;

			const client = await phone.context.newCDPSession(phone.page);
			await client.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x, y, id: 1 }],
			});
			for (let index = 0; index < 6; index += 1) {
				y -= 14;
				await client.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x, y, id: 1 }],
				});
				await phone.page.waitForTimeout(10);
			}
			await expect
				.poll(() => scrollTopOf(phone.page, listSelector))
				.toBeGreaterThan(0);
			const mid = await scrollTopOf(phone.page, listSelector);
			await markSameNode(phone.page, listSelector);

			await blurActive(desktop.page);
			await desktop.page.keyboard.press("n");
			await expect(
				desktop.page.getByTestId("phase-indicator"),
			).toHaveAttribute("data-phase", "night");
			await phone.page.waitForTimeout(200);
			await expectSameNode(phone.page, listSelector);
			const afterUpdate = await scrollTopOf(phone.page, listSelector);
			expect(afterUpdate).toBeGreaterThanOrEqual(mid - 2);

			for (let index = 0; index < 8; index += 1) {
				y -= 14;
				await client.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x, y, id: 1 }],
				});
				await phone.page.waitForTimeout(10);
			}
			await client.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			});
			const final = await scrollTopOf(phone.page, listSelector);
			expect(final).toBeGreaterThan(afterUpdate);
			await expect(phone.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
		} finally {
			await phoneContext?.close();
			await desktopContext?.close();
			await host.stop();
		}
	});
});
