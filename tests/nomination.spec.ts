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
	clickSeatTile,
	dragPanel,
	ensureGameStarted,
	expectPanelMoved,
	expectPanelOnScreen,
	expectSamePlace,
	panelHandle,
	seatLocator,
	storedPanelPosition,
} from "./helpers/ui.js";

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = {
		wsFrames: [],
		wsSent: [],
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

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		role: "storyteller" | "player";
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

async function seededTable(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<void> {
	for (const [name, seatNumber] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seatNumber);
	}
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	options: {
		name?: string;
		viewport?: { width: number; height: number };
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(options.name ?? "Rae");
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
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openSeatMenu(page: Page, seatNumber: number): Promise<Locator> {
	await ensureGameStarted(page);
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("data-seat", String(seatNumber));
	return menu;
}

async function openNomination(
	page: Page,
	nominatorSeat: number,
	nomineeSeat: number,
): Promise<Locator> {
	const menu = await openSeatMenu(page, nominatorSeat);
	await menu.getByTestId("menu-nominate").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	await clickSeatTile(page, nomineeSeat);
	const panel = page.getByTestId("nomination-panel");
	await expect(panel).toBeVisible();
	return panel;
}

async function dragHandToSeat(
	page: Page,
	hand: "short" | "long",
	seatNumber: number,
): Promise<void> {
	const handLocator = page.getByTestId(`clock-hand-${hand}`);
	await expect(handLocator).toBeVisible();
	const box = await handLocator.boundingBox();
	if (!box) throw new Error(`${hand} hand has no box`);
	const tile = seatLocator(page, seatNumber).getByTestId("seat-tile");
	const tileBox = await tile.boundingBox();
	if (!tileBox) throw new Error(`seat ${seatNumber} tile has no box`);
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(
		tileBox.x + tileBox.width / 2,
		tileBox.y + tileBox.height / 2,
		{ steps: 10 },
	);
	await page.mouse.up();
}

test.describe("M1d.1 opening a nomination", () => {
	test("the nominate flow opens the panel with both hands for storyteller and players, and Close cancels", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;

			const menu = await openSeatMenu(st.page, 1);
			const nominate = menu.getByTestId("menu-nominate");
			await expect(nominate).toHaveText("Nominate");
			await nominate.click();
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(st.page.getByTestId("nomination-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("clock-hand-short")).toHaveCount(0);
			await clickSeatTile(st.page, 3);

			const panel = st.page.getByTestId("nomination-panel");
			await expect(panel).toBeVisible();
			await expect(panel).toContainText("Nomination");
			await expect(panel.getByTestId("nomination-nominator")).toContainText(
				"Ines",
			);
			await expect(panel.getByTestId("nomination-nominee")).toContainText(
				"Teo",
			);
			const clock = st.page.getByTestId("nomination-clock");
			await expect(clock).toBeVisible();
			await expect(
				clock.getByTestId("clock-hand-short"),
			).toHaveAttribute("data-seat", "1");
			await expect(
				clock.getByTestId("clock-hand-long"),
			).toHaveAttribute("data-seat", "3");
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.open").length)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.open")[0]?.payload,
			).toMatchObject({ nominatorSeat: 1, nomineeSeat: 3 });

			for (const player of [ines, priya]) {
				await expect(
					player.page.getByTestId("clock-hand-short"),
				).toHaveAttribute("data-seat", "1");
				await expect(
					player.page.getByTestId("clock-hand-long"),
				).toHaveAttribute("data-seat", "3");
				await expect(
					player.page.getByTestId("nomination-panel"),
				).toHaveCount(0);
			}

			await panel.getByTestId("nomination-close").click();
			await expect(st.page.getByTestId("nomination-panel")).toHaveCount(0);
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
				await expect(page.getByTestId("nomination-clock")).toHaveCount(0);
			}
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.close").length)
				.toBe(1);
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await priyaContext?.close();
			await host.stop();
		}
	});

test("the storyteller vote panel moves by its title, cannot leave the screen, keeps its place when closed and reopened, and a double-click on the title resets it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Ines", 1],
				["Juno", 2],
			]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const panel = await openNomination(st.page, 1, 2);
			await expect(panel).toHaveAttribute("data-movable", "nomination-panel");
			const defaultBox = await panel.boundingBox();
			expect(defaultBox).not.toBeNull();

			const sentBefore = st.capture.wsSent.length;
			const drag = await dragPanel(st.page, panel, "nomination-panel", -320, -260);
			expectPanelMoved(drag, -320, -260);
			expect(st.capture.wsSent.slice(sentBefore).join("\n")).not.toContain(
				"position",
			);
			expect(
				await storedPanelPosition(st.page, host.tableId, "nomination-panel"),
			).not.toBeNull();

			await dragPanel(st.page, panel, "nomination-panel", -5000, -5000);
			await expectPanelOnScreen(st.page, panel);
			const cornerBox = await panel.boundingBox();

			// Closing the nomination and opening another keeps the place.
			await panel.getByTestId("nomination-close").click();
			await expect(panel).toHaveCount(0);
			await openNomination(st.page, 1, 2);
			await expect(panel).toBeVisible();
			expectSamePlace(cornerBox, await panel.boundingBox());

			await panelHandle(st.page, "nomination-panel").dblclick();
			expectSamePlace(defaultBox, await panel.boundingBox());
			expect(
				await storedPanelPosition(st.page, host.tableId, "nomination-panel"),
			).toBeNull();
			expect(st.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Close in the storyteller's nomination panel clears the clock from every screen between votes", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;
			const pages = [st.page, ines.page, priya.page];

			const panel = await openNomination(st.page, 1, 2);
			for (const page of pages) {
				await expect(page.getByTestId("clock-hand-short")).toBeVisible();
				await expect(page.getByTestId("clock-hand-long")).toBeVisible();
			}
			await panel.getByTestId("nomination-close").click();
			await expect(st.page.getByTestId("nomination-panel")).toHaveCount(0);
			for (const page of pages) {
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
				await expect(page.getByTestId("nomination-clock")).toHaveCount(0);
			}

			// The next vote shows only its own clock hands.
			const next = await openNomination(st.page, 3, 4);
			for (const page of pages) {
				await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
					"data-seat",
					"3",
				);
				await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					"4",
				);
			}
			await next.getByTestId("nomination-close").click();
			for (const page of pages) {
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await priyaContext?.close();
			await host.stop();
		}
	});

	test("the storyteller can change nominator and nominee in the panel and drag either hand before Countdown", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const panel = await openNomination(page, 1, 3);
			await expect(panel.getByTestId("nomination-nominator")).toContainText(
				"Ines",
			);
			await expect(panel.getByTestId("nomination-nominee")).toContainText(
				"Teo",
			);
			await expect(panel).not.toContainText(
				"Drag either clock hand to another seat to fix a misclick. Both lock when the countdown starts.",
			);
			await expect(panel.getByTestId("nomination-countdown")).toBeVisible();
			await expect(page.getByTestId("clock-hand-short")).toBeVisible();
			await expect(page.getByTestId("clock-hand-long")).toBeVisible();

			await panel.getByTestId("nomination-change-nominator").click();
			await clickSeatTile(page, 5);
			await expect(panel.getByTestId("nomination-nominator")).toContainText(
				"Juno",
			);
			await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"5",
			);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.nominator").length)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.nominator")[0]?.payload,
			).toMatchObject({ seatNumber: 5 });

			await panel.getByTestId("nomination-change-nominee").click();
			await clickSeatTile(page, 4);
			await expect(panel.getByTestId("nomination-nominee")).toContainText(
				"Bram",
			);
			await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
				"data-seat",
				"4",
			);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.nominee").length)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.nominee")[0]?.payload,
			).toMatchObject({ seatNumber: 4 });

			await dragHandToSeat(page, "short", 2);
			await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"2",
			);
			await expect(panel.getByTestId("nomination-nominator")).toContainText(
				"Priya",
			);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.nominator").length)
				.toBe(2);
			expect(
				ackedCommands(st.capture, "nomination.nominator")[1]?.payload,
			).toMatchObject({ seatNumber: 2 });

			await dragHandToSeat(page, "long", 5);
			await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
				"data-seat",
				"5",
			);
			await expect(panel.getByTestId("nomination-nominee")).toContainText(
				"Juno",
			);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.nominee").length)
				.toBe(2);
			expect(
				ackedCommands(st.capture, "nomination.nominee")[1]?.payload,
			).toMatchObject({ seatNumber: 5 });
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("No nominator hides the short hand and unchecking it shows the short hand again", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const panel = await openNomination(page, 1, 3);
			const checkbox = panel.getByTestId("nomination-no-nominator");
			await expect(checkbox).not.toBeChecked();
			await expect(panel).toContainText("No nominator");
			await expect(panel).not.toContainText(
				"Hides the short hand, for nominations opened by an ability or for exiles.",
			);

			await checkbox.check();
			await expect(page.getByTestId("clock-hand-short")).toBeHidden();
			await expect(page.getByTestId("clock-hand-long")).toBeVisible();
			await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
				"data-seat",
				"3",
			);
			await expect(panel).toBeVisible();
			await expect
				.poll(
					() =>
						ackedCommands(st.capture, "nomination.no-nominator").length,
				)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.no-nominator")[0]?.payload,
			).toMatchObject({ enabled: true });

			await checkbox.uncheck();
			await expect(page.getByTestId("clock-hand-short")).toBeVisible();
			await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"1",
			);
			await expect
				.poll(
					() =>
						ackedCommands(st.capture, "nomination.no-nominator").length,
				)
				.toBe(2);
			expect(
				ackedCommands(st.capture, "nomination.no-nominator")[1]?.payload,
			).toMatchObject({ enabled: false });
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("Majority is editable before Countdown", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const panel = await openNomination(page, 1, 3);
			await expect(panel.getByTestId("nomination-majority")).toContainText(
				/3 votes/,
			);

			await panel.getByTestId("nomination-majority-edit").click();
			const input = panel.getByTestId("nomination-majority-input");
			await expect(input).toBeVisible();
			await input.fill("4");
			await panel.getByTestId("nomination-majority-save").click();
			await expect(panel.getByTestId("nomination-majority")).toContainText(
				/4 votes/,
			);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.majority").length)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.majority")[0]?.payload,
			).toMatchObject({ majority: 4 });
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("Countdown locks the hands and replaces the before-count panel with the vote card", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const panel = await openNomination(page, 1, 3);

			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.start").length)
				.toBe(1);

			await expect(page.getByTestId("nomination-panel")).toHaveCount(0);
			for (const control of [
				"nomination-change-nominator",
				"nomination-change-nominee",
				"nomination-no-nominator",
				"nomination-majority-edit",
			]) {
				await expect(page.getByTestId(control)).toHaveCount(0);
			}
			const card = page.getByTestId("vote-card");
			await expect(card).toBeVisible();
			await expect(card.getByTestId("vote-card-nominator")).toContainText(
				"Ines",
			);
			await expect(card.getByTestId("vote-card-nominee")).toContainText(
				"Teo",
			);
			await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"1",
			);

			await expect(page.getByTestId("clock-hand-short")).not.toHaveClass(
				/draggable/,
			);
			await expect(page.getByTestId("clock-hand-long")).not.toHaveClass(
				/draggable/,
			);
			await dragHandToSeat(page, "short", 4);
			await page.waitForTimeout(200);
			await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"1",
			);
			await expect(card.getByTestId("vote-card-nominator")).toContainText(
				"Ines",
			);
			expect(ackedCommands(st.capture, "nomination.nominator")).toHaveLength(
				0,
			);

			await dragHandToSeat(page, "long", 5);
			await page.waitForTimeout(200);
			await expect(card.getByTestId("vote-card-nominee")).toContainText(
				"Teo",
			);
			expect(ackedCommands(st.capture, "nomination.nominee")).toHaveLength(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("I nominate is only a request for storyteller confirmation and players never receive it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let priyaContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			priyaContext = priya.context;
			await expect(st.page.getByTestId("board")).toBeVisible();

			const stMark = st.capture.wsFrames.length;
			const inesMark = ines.capture.wsFrames.length;
			const priyaMark = priya.capture.wsFrames.length;
			const menu = await openSeatMenu(ines.page, 3);
			const nominate = menu.getByTestId("menu-i-nominate");
			await expect(nominate).toHaveText("I nominate");
			await nominate.click();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.request").length)
				.toBe(1);
			expect(
				ackedCommands(ines.capture, "nomination.request")[0]?.payload,
			).toMatchObject({ nomineeSeat: 3 });

			for (const player of [ines, priya]) {
				await expect(player.page.getByTestId("nomination-panel")).toHaveCount(
					0,
				);
				await expect(player.page.getByTestId("clock-hand-short")).toHaveCount(
					0,
				);
				await expect(player.page.getByTestId("clock-hand-long")).toHaveCount(
					0,
				);
				await expect(
					player.page.getByTestId("nomination-request"),
				).toHaveCount(0);
			}
			await expect(st.page.getByTestId("nomination-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("clock-hand-short")).toHaveCount(0);

			const request = st.page.getByTestId("nomination-request");
			await expect(request).toBeVisible();
			await expect(request).toContainText("Ines");
			await expect(request).toContainText("Teo");

			await expect
				.poll(() => st.capture.wsFrames.length)
				.toBeGreaterThan(stMark);
			await expect
				.poll(() => ines.capture.wsFrames.length)
				.toBeGreaterThan(inesMark);
			await expect
				.poll(() => priya.capture.wsFrames.length)
				.toBeGreaterThan(priyaMark);
			expect(
				st.capture.wsFrames.slice(stMark).join("\n"),
			).toContain("nominationRequests");
			for (const player of [ines, priya]) {
				const mark = player === ines ? inesMark : priyaMark;
				expect(
					player.capture.wsFrames.slice(mark).join("\n"),
				).not.toMatch(/nominationRequests|nominatorSeat|nomineeSeat/);
			}

			await request.getByTestId("nomination-request-confirm").click();
			await expect(st.page.getByTestId("nomination-request")).toHaveCount(0);
			const panel = st.page.getByTestId("nomination-panel");
			await expect(panel).toBeVisible();
			await expect(panel.getByTestId("nomination-nominator")).toContainText(
				"Ines",
			);
			await expect(panel.getByTestId("nomination-nominee")).toContainText(
				"Teo",
			);
			for (const page of [st.page, ines.page, priya.page]) {
				await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
					"data-seat",
					"1",
				);
				await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					"3",
				);
			}
			await expect(ines.page.getByTestId("nomination-panel")).toHaveCount(0);
			await expect(priya.page.getByTestId("nomination-panel")).toHaveCount(0);
			await expect
				.poll(() => ackedCommands(st.capture, "nomination.open").length)
				.toBe(1);
			expect(
				ackedCommands(st.capture, "nomination.open")[0]?.payload,
			).toMatchObject({ nominatorSeat: 1, nomineeSeat: 3 });
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await priyaContext?.close();
			await host.stop();
		}
	});

	test("dusk clears the open nomination and its hands from every view", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await seededTable(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			await openNomination(st.page, 1, 3);
			await expect(ines.page.getByTestId("clock-hand-short")).toBeVisible();

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const page of [st.page, ines.page]) {
				await expect(page.getByTestId("nomination-panel")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
			}

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			for (const page of [st.page, ines.page]) {
				await expect(page.getByTestId("nomination-panel")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`storyteller vote panel before the count at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				await seededTable(host, [
					["Ines", 1],
					["Priya", 2],
					["Teo", 3],
					["Bram", 4],
					["Juno", 5],
				]);
				const st = await joinStorytellerPage(browser, host, {
					viewport: { width: viewport.width, height: viewport.height },
				});
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(5);
				await openNomination(page, 1, 2);
				await expect(page.getByTestId("clock-hand-short")).toHaveAttribute(
					"data-seat",
					"1",
				);
				await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					"2",
				);
				if (viewport.name === "phone") {
					for (const target of [
						page.getByTestId("nomination-countdown"),
						page.getByTestId("nomination-close"),
						page.getByTestId("nomination-change-nominator"),
						page.getByTestId("nomination-change-nominee"),
						page.getByTestId("nomination-majority-edit"),
					]) {
						const box = await target.boundingBox();
						expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
						expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
					}
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`vote-st-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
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
