import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
} from "@playwright/test";
import type { RunningHost } from "./host.js";
import { clickSeatTile, seatLocator } from "./ui.js";

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };

export type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	apiBodies: string[];
	errors: string[];
};

export function attachCapture(page: Page): CapturedTraffic {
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

type JoinedPage = {
	context: BrowserContext;
	page: Page;
	capture: CapturedTraffic;
};

export type DeviceOptions = {
	hasTouch?: boolean;
	isMobile?: boolean;
};

export async function joinPlayer(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	viewport = DESKTOP,
	device: DeviceOptions = {},
): Promise<JoinedPage> {
	const context = await browser.newContext({ viewport, ...device });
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
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

export async function joinStoryteller(
	browser: Browser,
	host: RunningHost,
	name = "Rae",
	viewport = DESKTOP,
	device: DeviceOptions = {},
	prepare?: (page: Page) => Promise<void>,
): Promise<JoinedPage> {
	const context = await browser.newContext({ viewport, ...device });
	const page = await context.newPage();
	const capture = attachCapture(page);
	if (prepare) await prepare(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

export async function joinSpectator(
	browser: Browser,
	host: RunningHost,
	name: string,
	viewport = DESKTOP,
	device: DeviceOptions = {},
): Promise<JoinedPage> {
	const context = await browser.newContext({ viewport, ...device });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

export function requestCard(
	page: Page,
	direction: "incoming" | "outgoing",
	name: string,
): Locator {
	return page.locator(
		`[data-testid="request-card"][data-direction="${direction}"][data-name="${name}"]`,
	);
}

export function conversationRow(page: Page, names: string[]): Locator {
	let locator = page.getByTestId("conversation-row");
	for (const name of names) {
		locator = locator.filter({ hasText: name });
	}
	return locator;
}

export function memberSquare(page: Page, name: string): Locator {
	return page.locator(
		`[data-testid="conversation-member"][data-name="${name}"]`,
	);
}

export async function expectInSquare(page: Page): Promise<void> {
	const voice = page.getByTestId("voice-panel");
	await expect(voice).toBeVisible();
	await expect(voice).toContainText("Private Conversations");
	await expect(voice).toContainText("Rooms");
	await expect(page.getByTestId("square-card")).toHaveCount(0);
	await expect(voice).not.toContainText("You're in the town square");
	await expect(voice).not.toContainText("Everyone in the square hears you");
	await expect(voice).not.toContainText(
		"Everyone in the town square still hears you. Cameras are off.",
	);
}

export async function requestChatFromSeatMenu(
	page: Page,
	seatNumber: number,
): Promise<void> {
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-request-chat").click();
	await expect(menu).toHaveCount(0);
}

export async function requestStorytellerChat(
	page: Page,
	storytellerName = "Rae",
): Promise<void> {
	const tile = page
		.locator(".storyteller-tile")
		.filter({ hasText: storytellerName });
	await expect(tile).toBeVisible();
	await tile.click();
	const request = page.getByTestId("menu-request-chat");
	await expect(request).toBeVisible();
	await request.click();
	await expect(page.getByTestId("menu-request-chat")).toHaveCount(0);
}

export async function requestChatWithEnter(
	page: Page,
	seatNumber: number,
): Promise<void> {
	await page.keyboard.press("Enter");
	const bubble = seatLocator(page, seatNumber).getByTestId("chat-bubble");
	await expect(bubble).toBeVisible();
	await bubble.click();
}

export async function acceptRequest(
	page: Page,
	fromName: string,
): Promise<void> {
	const card = requestCard(page, "incoming", fromName);
	await expect(card).toBeVisible();
	await card.getByTestId("request-accept").click();
	await expect(requestCard(page, "incoming", fromName)).toHaveCount(0);
}

export async function startConversation(
	pageA: Page,
	nameA: string,
	pageB: Page,
	nameB: string,
	seatNumberB: number,
): Promise<void> {
	await requestChatFromSeatMenu(pageA, seatNumberB);
	// The outgoing card can be in a hidden phone sheet, so only require it to
	// exist in the DOM here.
	await expect(requestCard(pageA, "outgoing", nameB)).toHaveCount(1);
	await acceptRequest(pageB, nameA);
	await expect(pageA.getByTestId("conversation-overlay")).toBeVisible();
	await expect(pageB.getByTestId("conversation-overlay")).toBeVisible();
}
