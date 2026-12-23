import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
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

type WsMessage = Record<string, unknown> & { type?: string };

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

async function openSeatMenu(page: Page, seatNumber: number) {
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
) {
	const menu = await openSeatMenu(page, nominatorSeat);
	await menu.getByTestId("menu-nominate").click();
	await expect(page.getByTestId("seat-menu")).toHaveCount(0);
	await clickSeatTile(page, nomineeSeat);
	const panel = page.getByTestId("nomination-panel");
	await expect(panel).toBeVisible();
	return panel;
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

class WsClient {
	readonly received: WsMessage[] = [];
	private waiters = new Set<() => void>();

	private constructor(private readonly ws: WebSocket) {
		ws.addEventListener("message", (event) => {
			const data = (event as MessageEvent).data;
			const push = (text: string) => {
				try {
					this.received.push(JSON.parse(text) as WsMessage);
				} catch {
					this.received.push({ raw: text });
				}
				for (const waiter of [...this.waiters]) waiter();
			};
			if (typeof data === "string") {
				push(data);
			} else if (data instanceof ArrayBuffer) {
				push(Buffer.from(data).toString("utf8"));
			} else {
				void (data as Blob).text().then(push);
			}
		});
	}

	static async connect(host: RunningHost, token: string): Promise<WsClient> {
		const url = `${host.url.replace(/^http/, "ws")}/api/tables/${host.tableId}/ws`;
		const ws = new WebSocket(url);
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("WS open timeout")), 5000);
			ws.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			ws.addEventListener(
				"error",
				() => {
					clearTimeout(timer);
					reject(new Error("WS connection error"));
				},
				{ once: true },
			);
		});
		const client = new WsClient(ws);
		client.send({ type: "auth", token });
		await client.waitFor((message) => message.type === "welcome");
		return client;
	}

	send(message: Record<string, unknown>): void {
		this.ws.send(JSON.stringify(message));
	}

	async waitFor(
		predicate: (message: WsMessage) => boolean,
		from = 0,
		timeoutMs = 5000,
	): Promise<WsMessage> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			for (let i = from; i < this.received.length; i += 1) {
				if (predicate(this.received[i])) return this.received[i];
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				throw new Error(
					`Timed out waiting for WebSocket message. Received: ${JSON.stringify(
						this.received.slice(from),
					)}`,
				);
			}
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					this.waiters.delete(done);
					resolve();
				}, remaining);
				const done = () => {
					clearTimeout(timer);
					this.waiters.delete(done);
					resolve();
				};
				this.waiters.add(done);
			});
		}
	}

	async command(
		command: string,
		payload: Record<string, unknown> = {},
	): Promise<WsMessage> {
		wsCounter += 1;
		const clientMessageId = `vote-spec-${wsCounter}-${command}`;
		const from = this.received.length;
		this.send({ type: "command", command, payload, clientMessageId });
		const response = await this.waitFor(
			(message) =>
				(message.type === "ack" || message.type === "reject") &&
				message.clientMessageId === clientMessageId,
			from,
		);
		expect(response.type, JSON.stringify(response)).toBe("ack");
		return response;
	}

	close(): void {
		this.ws.close();
	}
}

// A player's own tile opens its menu; its hand item is the vote during a nomination.
async function voteFromOwnTile(page: Page): Promise<void> {
	await seatLocator(page, 1).getByTestId("seat-tile").click();
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toHaveAttribute("data-seat", "1");
	await menu.getByTestId("menu-hand").click();
	await expect(menu).toHaveCount(0);
}

async function setVotingSpeed(
	host: RunningHost,
	page: Page,
	seconds: number,
): Promise<void> {
	const token = await pageToken(page, host.tableId);
	const client = await WsClient.connect(host, token);
	try {
		await client.command("nomination.speed", { seconds });
	} finally {
		client.close();
	}
}

async function sendTableCommand(
	host: RunningHost,
	page: Page,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<void> {
	const token = await pageToken(page, host.tableId);
	const client = await WsClient.connect(host, token);
	try {
		await client.command(command, payload);
	} finally {
		client.close();
	}
}

type SeatVoteState = {
	state: "hand" | "count" | "x" | "none";
	count?: string;
};

async function seatVoteStates(
	page: Page,
	seatCount = 5,
): Promise<Record<number, SeatVoteState>> {
	return page.evaluate((count) => {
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
	page: Page,
	seatCount: number,
	timeoutMs: number,
): Promise<number[]> {
	const order: number[] = [];
	const seen = new Set<number>();
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const states = await seatVoteStates(page, seatCount);
		for (let seat = 1; seat <= seatCount; seat += 1) {
			const state = states[seat]?.state;
			if ((state === "count" || state === "x") && !seen.has(seat)) {
				seen.add(seat);
				order.push(seat);
			}
		}
		if (seen.size === seatCount) return order;
		await page.waitForTimeout(50);
	}
	throw new Error(`Sweep did not finish: ${JSON.stringify(order)}`);
}

test.describe("M1d.2 vote sweep", () => {
	test("Countdown sweeps from the nominee's left ending on the nominee, locks hands, shows gold hands, orange counts and purple X, and syncs co-storytellers", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const quinn = await joinStorytellerPage(browser, host, {
				name: "Quinn",
			});
			contexts.push(quinn.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			contexts.push(priya.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			contexts.push(teo.context);
			await expect(rae.page.getByTestId("seat")).toHaveCount(5);

			await setVotingSpeed(host, rae.page, 2);
			const panel = await openNomination(rae.page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			const orderPromise = recordSweepOrder(quinn.page, 5, 30_000);
			orderPromise.catch(() => {});
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();
			await expect(rae.page.getByTestId("vote-mark")).toBeDisabled();
			await expect(ines.page.getByTestId("vote-card")).toBeVisible();
			await expect(priya.page.getByTestId("vote-card")).toBeVisible();

			// Ines raises and lowers with her own tile's menu and Space, then raises with Hand up.
			await voteFromOwnTile(ines.page);
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[0]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(
				seatLocator(quinn.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(seatLocator(ines.page, 1)).toHaveAttribute(
				"aria-label",
				/hand raised/i,
			);
			await voteFromOwnTile(ines.page);
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(2);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[1]?.payload,
			).toMatchObject({ raised: false });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(3);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[2]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(4);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[3]?.payload,
			).toMatchObject({ raised: false });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(5);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[4]?.payload,
			).toMatchObject({ raised: true });

			// Priya raises and lowers with Hand up and Hand down, then stays raised.
			await priya.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(priya.capture, "nomination.hand").length)
				.toBe(1);
			expect(
				ackedCommands(priya.capture, "nomination.hand")[0]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(priya.page, 2).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await priya.page.getByTestId("vote-hand-down").click();
			await expect
				.poll(() => ackedCommands(priya.capture, "nomination.hand").length)
				.toBe(2);
			expect(
				ackedCommands(priya.capture, "nomination.hand")[1]?.payload,
			).toMatchObject({ raised: false });
			await expect(
				seatLocator(priya.page, 2).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await priya.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(priya.capture, "nomination.hand").length)
				.toBe(3);

			expect(await orderPromise).toEqual([3, 4, 5, 1, 2]);

			for (const page of [rae.page, quinn.page, ines.page, priya.page]) {
				const pageCard = page.getByTestId("vote-card");
				await expect(pageCard.getByTestId("vote-card-nominator")).toContainText(
					"Ines",
				);
				await expect(pageCard.getByTestId("vote-card-nominee")).toContainText(
					"Priya",
				);
				await expect(pageCard.getByTestId("vote-card-majority")).toContainText(
					"3",
				);
			}
			for (const page of [rae.page, ines.page]) {
				const box = await page.getByTestId("vote-card").boundingBox();
				expect(box).not.toBeNull();
				expect((box?.x ?? 0) > 1440 / 2).toBe(true);
				expect((box?.y ?? 0) > 900 / 2).toBe(true);
			}
			for (const page of [ines.page, priya.page]) {
				for (const testid of [
					"vote-pause",
					"vote-restart",
					"vote-mark",
					"vote-close",
				]) {
					await expect(page.getByTestId(testid)).toHaveCount(0);
				}
			}
			for (const [testid, label] of [
				["vote-pause", "Pause"],
				["vote-restart", "Restart"],
				["vote-mark", "Mark"],
				["vote-close", "Close"],
			] as const) {
				await expect(rae.page.getByTestId(testid)).toHaveText(label);
				await expect(quinn.page.getByTestId(testid)).toHaveText(label);
			}

			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-x"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 4).getByTestId("seat-vote-x"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 5).getByTestId("seat-vote-x"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1");
			await expect(
				seatLocator(rae.page, 2).getByTestId("seat-vote-count"),
			).toHaveText("2");
			for (const page of [rae.page, quinn.page, ines.page]) {
				await expect(
					seatLocator(page, 3).getByTestId("seat-vote-x"),
				).toBeVisible();
				await expect(
					seatLocator(page, 4).getByTestId("seat-vote-x"),
				).toBeVisible();
				await expect(
					seatLocator(page, 5).getByTestId("seat-vote-x"),
				).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("seat-vote-count"),
				).toHaveText("1");
				await expect(
					seatLocator(page, 2).getByTestId("seat-vote-count"),
				).toHaveText("2");
				await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					"2",
				);
			}

			// A locked seat can no longer change its hand.
			await ines.page.keyboard.press("Space");
			await ines.page.waitForTimeout(200);
			expect(ackedCommands(ines.capture, "nomination.hand")).toHaveLength(5);
			await expect(ines.page.getByTestId("vote-hand-up")).toBeDisabled();
			await expect(ines.page.getByTestId("vote-hand-down")).toBeDisabled();
			await teo.page.keyboard.press("Space");
			await teo.page.waitForTimeout(200);
			expect(ackedCommands(teo.capture, "nomination.hand")).toHaveLength(0);

			await rae.page.getByTestId("vote-mark").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.mark").length)
				.toBe(1);
			await expect(rae.page.getByTestId("vote-card")).toHaveAttribute(
				"data-marked",
				"true",
			);

			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(1);
			for (const page of [
				rae.page,
				quinn.page,
				ines.page,
				priya.page,
				teo.page,
			]) {
				await expect(page.getByTestId("vote-card")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-short")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-hand")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-count")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-x")).toHaveCount(0);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("players can raise and lower hands before the count, and an early hand counts when the sweep reaches that seat", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			contexts.push(priya.context);

			await setVotingSpeed(host, rae.page, 0.25);
			await openNomination(rae.page, 1, 2);
			await expect(rae.page.getByTestId("clock-hand-short")).toHaveAttribute(
				"data-seat",
				"1",
			);
			for (const testid of ["vote-hand-up", "vote-hand-down"]) {
				await expect(ines.page.getByTestId(testid)).toBeVisible();
				await expect(ines.page.getByTestId(testid)).toBeEnabled();
			}

			// Before Countdown: Space, Hand up/down and clicking your own token raise and lower your hand.
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[0]?.payload,
			).toMatchObject({ raised: true });
			for (const page of [ines.page, rae.page, priya.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("seat-vote-hand"),
				).toBeVisible();
			}
			await expect(seatLocator(ines.page, 1)).toHaveAttribute(
				"aria-label",
				/hand raised/i,
			);

			await voteFromOwnTile(ines.page);
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(2);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[1]?.payload,
			).toMatchObject({ raised: false });
			for (const page of [ines.page, rae.page, priya.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("seat-vote-hand"),
				).toHaveCount(0);
			}

			// Raise again with Hand up before the count and leave it raised.
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(3);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[2]?.payload,
			).toMatchObject({ raised: true });

			await rae.page.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 15_000 });
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1");
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1");

			// The hand locks once the sweep reaches the seat.
			await ines.page.keyboard.press("Space");
			await ines.page.waitForTimeout(200);
			expect(ackedCommands(ines.capture, "nomination.hand")).toHaveLength(3);
			await expect(ines.page.getByTestId("vote-hand-up")).toBeDisabled();
			await expect(ines.page.getByTestId("vote-hand-down")).toBeDisabled();
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Countdown shows a 3-2-1 countdown to everyone before the sweep starts, and hands can still move during it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			contexts.push(priya.context);

			await setVotingSpeed(host, rae.page, 0.25);
			const panel = await openNomination(rae.page, 1, 2);
			const startedAt = Date.now();
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);

			for (const page of [rae.page, ines.page, priya.page]) {
				const display = page.getByTestId("nomination-countdown-display");
				await expect(display).toBeVisible();
				await expect(display).toHaveClass(/pointing-countdown-display/);
				await expect(display).toHaveText(/^[123]$/);
				await expect(display).toHaveText(/^[12]$/, { timeout: 2500 });
			}

			// Hands still move during the countdown.
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[0]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(2);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[1]?.payload,
			).toMatchObject({ raised: false });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(3);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[2]?.payload,
			).toMatchObject({ raised: true });

			// No seat locks before the 3-second countdown ends.
			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-x"),
			).toBeVisible({ timeout: 5_000 });
			expect(Date.now() - startedAt).toBeGreaterThanOrEqual(2800);
			for (const page of [rae.page, ines.page, priya.page]) {
				await expect(
					page.getByTestId("nomination-countdown-display"),
				).toHaveCount(0);
			}

			// The hand raised during the countdown counts when the sweep reaches Ines.
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1");
			await expect(
				seatLocator(priya.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1");
			await expect(ines.page.getByTestId("vote-hand-up")).toBeDisabled();
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(priya.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Pause freezes the sweep, Space lets the storyteller mark or unmark the player whose turn it is, Restart clears hands and Close ends the vote", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Priya", 2],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			contexts.push(teo.context);

			await setVotingSpeed(host, rae.page, 4);
			const panel = await openNomination(rae.page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(teo.page.getByTestId("vote-card")).toBeVisible();
			await rae.page.getByTestId("vote-pause").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.pause").length)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "nomination.pause")[0]?.payload,
			).toMatchObject({ paused: true });
			await expect(rae.page.getByTestId("vote-pause")).toHaveText("Resume");

			const before = await seatVoteStates(rae.page);
			const longBefore = await rae.page
				.getByTestId("clock-hand-long")
				.getAttribute("data-seat");
			await rae.page.waitForTimeout(500);
			expect(await seatVoteStates(rae.page)).toEqual(before);
			await expect(rae.page.getByTestId("clock-hand-long")).toHaveAttribute(
				"data-seat",
				longBefore ?? "",
			);

			// Storyteller Space marks and unmarks the player whose turn it is (seat 3).
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("Space");
			await expect
				.poll(
					() => ackedCommands(rae.capture, "nomination.turn-hand").length,
				)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "nomination.turn-hand")[0]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(teo.page, 3).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await rae.page.keyboard.press("Space");
			await expect
				.poll(
					() => ackedCommands(rae.capture, "nomination.turn-hand").length,
				)
				.toBe(2);
			expect(
				ackedCommands(rae.capture, "nomination.turn-hand")[1]?.payload,
			).toMatchObject({ raised: false });
			await expect(
				seatLocator(teo.page, 3).getByTestId("seat-vote-hand"),
			).toHaveCount(0);
			await rae.page.keyboard.press("Space");
			await expect
				.poll(
					() => ackedCommands(rae.capture, "nomination.turn-hand").length,
				)
				.toBe(3);
			await expect(
				seatLocator(teo.page, 3).getByTestId("seat-vote-hand"),
			).toBeVisible();

			await rae.page.getByTestId("vote-pause").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.pause").length)
				.toBe(2);
			expect(
				ackedCommands(rae.capture, "nomination.pause")[1]?.payload,
			).toMatchObject({ paused: false });
			await expect(rae.page.getByTestId("vote-pause")).toHaveText("Pause");

			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await teo.page.keyboard.press("Space");
			await teo.page.waitForTimeout(200);
			expect(ackedCommands(teo.capture, "nomination.hand")).toHaveLength(0);
			await expect(teo.page.getByTestId("vote-hand-up")).toBeDisabled();

			await rae.page.getByTestId("vote-restart").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.restart").length)
				.toBe(1);
			for (const page of [rae.page, teo.page]) {
				await expect(page.getByTestId("seat-vote-hand")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-count")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-x")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					"2",
				);
			}

			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(1);
			for (const page of [rae.page, ines.page, teo.page]) {
				await expect(page.getByTestId("vote-card")).toHaveCount(0);
				await expect(page.getByTestId("clock-hand-long")).toHaveCount(0);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a prominent warning tells a player with a focused text box that Space is typing rather than voting", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await ines.page.keyboard.press("Enter");
			const envelope = seatLocator(ines.page, 2).getByTestId(
				"whisper-envelope",
			);
			await expect(envelope).toBeVisible();
			await envelope.click();
			const composer = ines.page.locator(
				'[data-testid="whisper-composer"][data-recipient="Priya"]',
			);
			await expect(composer).toBeVisible();
			const field = composer.locator("input, textarea").first();
			await expect(field).toBeFocused();

			await setVotingSpeed(host, rae.page, 10);
			const panel = await openNomination(rae.page, 2, 3);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);

			const warning = ines.page.getByTestId("vote-typing-warning");
			await expect(warning).toBeVisible();
			await expect(warning).toHaveAttribute("role", "alert");
			await expect(warning).toContainText(/Space/i);
			await expect(warning).toContainText(/typing/i);
			await expect(warning).toContainText(/voting/i);
			await expect(field).toBeFocused();

			await ines.page.keyboard.press("Space");
			await expect(field).toHaveValue(" ");
			expect(ackedCommands(ines.capture, "nomination.hand")).toHaveLength(0);
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toHaveCount(0);

			await field.blur();
			await expect(warning).toBeHidden();
			expect(ines.capture.errors).toEqual([]);
			expect(rae.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a dead player with no white vote token can still raise a hand and have it counted", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			const menu = await openSeatMenu(rae.page, 1);
			await menu.getByTestId("menu-kill").click();
			await expect(
				seatLocator(ines.page, 1).getByTestId("shroud"),
			).toBeVisible();

			const panel = await openNomination(rae.page, 2, 3);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(ines.page.getByTestId("vote-card")).toBeVisible();
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			expect(
				ackedCommands(ines.capture, "nomination.hand")[0]?.payload,
			).toMatchObject({ raised: true });
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(
				seatLocator(ines.page, 1).getByTestId("shroud"),
			).toBeVisible();
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("players and spectators never receive storyteller-only voting speed while seeing the public vote", async () => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const sockets: WsClient[] = [];
		try {
			const stToken = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const playerToken = await apiJoin(host, {
				name: "Ines",
				role: "player",
			});
			await apiClaim(host, playerToken, 1);
			const spectatorToken = await apiJoin(host, {
				name: "Sora",
				role: "player",
			});
			const stSocket = await WsClient.connect(host, stToken);
			const playerSocket = await WsClient.connect(host, playerToken);
			const spectatorSocket = await WsClient.connect(host, spectatorToken);
			sockets.push(stSocket, playerSocket, spectatorSocket);

			await stSocket.command("nomination.speed", { seconds: 0.25 });
			await stSocket.command("nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			});
			await stSocket.command("nomination.start");
			await playerSocket.command("nomination.hand", { raised: true });

			await expect
				.poll(() => JSON.stringify(playerSocket.received))
				.toContain('"counted":true');
			await expect
				.poll(() => JSON.stringify(spectatorSocket.received))
				.toContain('"counted":true');
			await expect
				.poll(() => JSON.stringify(stSocket.received))
				.toContain('"votingSpeed":0.25');

			for (const socket of [playerSocket, spectatorSocket]) {
				const serialized = JSON.stringify(socket.received);
				expect(serialized).not.toContain("votingSpeed");
				expect(serialized).toContain('"nomination"');
				expect(serialized).toContain('"raised":true');
			}
			expect(JSON.stringify(stSocket.received)).toContain('"votingSpeed":0.25');
		} finally {
			for (const socket of sockets) socket.close();
			await host.stop();
		}
	});

	test("storytellers adjust voting speed in 0.25 s steps and co-storytellers see it", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const quinn = await joinStorytellerPage(browser, host, {
				name: "Quinn",
			});
			contexts.push(quinn.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await setVotingSpeed(host, rae.page, 1);
			const panel = await openNomination(rae.page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();

			await expect(rae.page.getByTestId("vote-speed")).toContainText("1");
			await expect(quinn.page.getByTestId("vote-speed")).toContainText("1");
			await expect(ines.page.getByTestId("vote-speed")).toHaveCount(0);

			await rae.page.getByTestId("vote-speed-up").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.speed").length)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "nomination.speed")[0]?.payload,
			).toMatchObject({ seconds: 1.25 });
			await expect(rae.page.getByTestId("vote-speed")).toContainText("1.25");
			await expect(quinn.page.getByTestId("vote-speed")).toContainText(
				"1.25",
			);

			await rae.page.getByTestId("vote-speed-up").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.speed").length)
				.toBe(2);
			expect(
				ackedCommands(rae.capture, "nomination.speed")[1]?.payload,
			).toMatchObject({ seconds: 1.5 });
			await expect(quinn.page.getByTestId("vote-speed")).toContainText("1.5");

			await quinn.page.getByTestId("vote-speed-down").click();
			await expect
				.poll(() => ackedCommands(quinn.capture, "nomination.speed").length)
				.toBe(1);
			expect(
				ackedCommands(quinn.capture, "nomination.speed")[0]?.payload,
			).toMatchObject({ seconds: 1.25 });
			await expect(rae.page.getByTestId("vote-speed")).toContainText("1.25");

			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(1);
			expect(rae.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	async function prepareFrozenVoteScreen(
		browser: Browser,
		host: RunningHost,
		viewport: { width: number; height: number },
	) {
		await seededTable(host, [
			["Priya", 2],
			["Bram", 4],
			["Juno", 5],
		]);
		const rae = await joinStorytellerPage(browser, host, { viewport });
		const ines = await joinPlayerPage(browser, host, "Ines", 1, viewport);
		const teo = await joinPlayerPage(browser, host, "Teo", 3, viewport);
		await setVotingSpeed(host, rae.page, 2.5);
		const panel = await openNomination(rae.page, 1, 2);
		await panel.getByTestId("nomination-countdown").click();
		await expect
			.poll(() => ackedCommands(rae.capture, "nomination.start").length)
			.toBe(1);
		await expect(teo.page.getByTestId("vote-card")).toBeVisible();
		await expect(ines.page.getByTestId("vote-card")).toBeVisible();
		await teo.page.keyboard.press("Space");
		await expect
			.poll(() => ackedCommands(teo.capture, "nomination.hand").length)
			.toBe(1);
		await ines.page.getByTestId("vote-hand-up").click();
		await expect
			.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
			.toBe(1);

		await expect(
			seatLocator(rae.page, 5).getByTestId("seat-vote-x"),
		).toBeVisible({ timeout: 15_000 });
		await rae.page.getByTestId("vote-pause").click();
		await expect
			.poll(() => ackedCommands(rae.capture, "nomination.pause").length)
			.toBe(1);
		await expect(rae.page.getByTestId("vote-pause")).toHaveText("Resume");

		await expect(
			seatLocator(rae.page, 3).getByTestId("seat-vote-count"),
		).toHaveText("1");
		await expect(
			seatLocator(rae.page, 4).getByTestId("seat-vote-x"),
		).toBeVisible();
		await expect(
			seatLocator(rae.page, 5).getByTestId("seat-vote-x"),
		).toBeVisible();
		await expect(
			seatLocator(rae.page, 1).getByTestId("seat-vote-hand"),
		).toBeVisible();
		await expect(
			seatLocator(rae.page, 2).getByTestId("seat-vote-hand"),
		).toHaveCount(0);
		await expect(rae.page.getByTestId("clock-hand-long")).toHaveAttribute(
			"data-seat",
			"5",
		);
		return { rae, ines, teo };
	}

	const desktop = { width: 1440, height: 900 };
	const phone = { width: 390, height: 844 };

test("the player vote card moves by its handle, cannot leave the screen, keeps its place through a re-render and resets on a double-click", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Teo", 3],
				["Bram", 4],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const priya = await joinPlayerPage(browser, host, "Priya", 2);
			contexts.push(priya.context);
			await openNomination(rae.page, 1, 2);

			const card = ines.page.getByTestId("vote-card");
			await expect(card).toBeVisible();
			await expect(card).toHaveAttribute("data-movable", "vote-card");
			const defaultBox = await card.boundingBox();
			expect(defaultBox).not.toBeNull();

			const drag = await dragPanel(ines.page, card, "vote-card", -260, -300);
			expectPanelMoved(drag, -260, -300);
			expect(
				await storedPanelPosition(ines.page, host.tableId, "vote-card"),
			).not.toBeNull();
			// Each viewer's positions are their own.
			expect(
				await storedPanelPosition(priya.page, host.tableId, "vote-card"),
			).toBeNull();

			// A re-render (raising a hand) keeps the place.
			await ines.page.keyboard.press("Space");
			await expect(
				seatLocator(ines.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			expectSamePlace(drag.after, await card.boundingBox());

			await dragPanel(ines.page, card, "vote-card", 5000, 5000);
			await expectPanelOnScreen(ines.page, card);

			await panelHandle(ines.page, "vote-card").dblclick();
			expectSamePlace(defaultBox, await card.boundingBox());
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("vote, vote-mid and phone-vote at desktop width have visual baselines", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const { rae, ines } = await prepareFrozenVoteScreen(
				browser,
				host,
				desktop,
			);
			contexts.push(rae.context, ines.context);
			await expect(ines.page.getByTestId("seat")).toHaveCount(5);
			for (const page of [ines.page, rae.page]) {
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
			}
			await expect(ines.page).toHaveScreenshot("vote-desktop.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			await expect(rae.page).toHaveScreenshot("vote-mid-desktop.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			await expect(ines.page).toHaveScreenshot("phone-vote-desktop.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("vote, vote-mid and phone-vote at phone width have visual baselines and 44 px touch targets", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const { rae, ines } = await prepareFrozenVoteScreen(
				browser,
				host,
				phone,
			);
			contexts.push(rae.context, ines.context);
			await expect(ines.page.getByTestId("vote-hint")).toHaveCount(0);
			await expect(
				ines.page.getByText(
					"Tap your token, or use Hand up and Hand down to raise or lower your hand. It locks when the clock hand reaches you.",
				),
			).toHaveCount(0);
			for (const locator of [
				ines.page.getByTestId("vote-hand-up"),
				ines.page.getByTestId("vote-hand-down"),
				rae.page.getByTestId("vote-pause"),
				rae.page.getByTestId("vote-restart"),
				rae.page.getByTestId("vote-mark"),
				rae.page.getByTestId("vote-close"),
			]) {
				await expect(locator).toBeVisible();
				const box = await locator.boundingBox();
				expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
				expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
			}
			for (const page of [ines.page, rae.page]) {
				const box = await page.getByTestId("vote-card").boundingBox();
				expect(box).not.toBeNull();
				expect(
					(box?.x ?? 0) + (box?.width ?? 0) > phone.width / 2,
				).toBe(true);
				expect((box?.y ?? 0) > phone.height / 2).toBe(true);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
			}
			await expect(ines.page).toHaveScreenshot("vote-phone.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			await expect(rae.page).toHaveScreenshot("vote-mid-phone.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			await expect(ines.page).toHaveScreenshot("phone-vote-phone.png", {
				animations: "disabled",
				maxDiffPixels: 20,
			});
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});

test.describe("M1d.3 ghost votes, multipliers and marking", () => {
	async function joinApiPlayers(
		host: RunningHost,
		names: Array<[string, number]>,
	): Promise<Record<number, string>> {
		const tokens: Record<number, string> = {};
		for (const [name, seatNumber] of names) {
			const token = await apiJoin(host, { name, role: "player" });
			await apiClaim(host, token, seatNumber);
			tokens[seatNumber] = token;
		}
		return tokens;
	}

	async function sendHand(
		host: RunningHost,
		token: string,
		raised = true,
	): Promise<void> {
		const client = await WsClient.connect(host, token);
		try {
			await client.command("nomination.hand", { raised });
		} finally {
			client.close();
		}
	}

	async function storytellerCommand(
		host: RunningHost,
		page: Page,
		command: string,
		payload: Record<string, unknown> = {},
	): Promise<void> {
		const token = await pageToken(page, host.tableId);
		const client = await WsClient.connect(host, token);
		try {
			await client.command(command, payload);
		} finally {
			client.close();
		}
	}

	async function placeToken(
		page: Page,
		seatNumber: number,
		characterId: string,
	): Promise<void> {
		const menu = await openSeatMenu(page, seatNumber);
		await menu.getByTestId("menu-change-character").click();
		const editor = page.getByTestId("token-editor");
		await expect(editor).toBeVisible();
		await editor
			.locator(
				`[data-testid="character-option"][data-character-id="${characterId}"]`,
			)
			.click();
		await page.getByTestId("close-token-editor").click();
		await expect(page.getByTestId("token-editor")).toBeHidden();
	}

	async function addReminderOption(
		page: Page,
		seatNumber: number,
		text: string,
	): Promise<void> {
		await seatLocator(page, seatNumber).getByTestId("add-reminder").click();
		const picker = page.getByTestId("reminder-picker");
		await expect(picker).toBeVisible();
		await picker
			.locator(
				`[data-testid="reminder-option"][data-reminder-text="${text}"]`,
			)
			.click();
		await expect(picker).toBeHidden();
	}

	test("storyteller Space marks the nominee after the sweep, V shows today's nominations with the highest count and ties marking nobody, and dusk clears them", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const tokens = await joinApiPlayers(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host, {
				name: "Rae",
			});
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const inesToken = await pageToken(ines.page, host.tableId);

			await setVotingSpeed(host, rae.page, 0.5);
			const first = await openNomination(rae.page, 1, 2);
			await first.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await Promise.all([
				sendHand(host, tokens[3] ?? ""),
				sendHand(host, tokens[4] ?? ""),
				sendHand(host, tokens[5] ?? ""),
			]);
			await expect(rae.page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 10_000,
			});
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.mark").length)
				.toBe(1);
			await expect(rae.page.getByTestId("vote-card")).toHaveAttribute(
				"data-marked",
				"true",
			);

			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("v");
			const panel = rae.page.getByTestId("nominations-panel");
			await expect(panel).toBeVisible();
			const entries = panel.getByTestId("nominations-entry");
			await expect(entries).toHaveCount(1);
			await expect(entries.first()).toHaveAttribute(
				"data-nominee-seat",
				"2",
			);
			await expect(entries.first()).toHaveAttribute("data-votes", "3");
			await expect(entries.first()).toHaveAttribute("data-marked", "true");
			await expect(panel.getByTestId("nominations-highest")).toContainText(
				"Priya",
			);
			await expect(panel.getByTestId("nominations-highest")).toContainText(
				"3",
			);
			await ines.page.mouse.click(5, 5);
			await ines.page.keyboard.press("v");
			const playerPanel = ines.page.getByTestId("nominations-panel");
			await expect(playerPanel).toBeVisible();
			await expect(
				playerPanel.getByTestId("nominations-entry"),
			).toHaveCount(1);
			await ines.page.keyboard.press("Escape");
			await expect(playerPanel).toHaveCount(0);
			await rae.page.keyboard.press("Escape");
			await expect(panel).toHaveCount(0);

			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(1);
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);

			const second = await openNomination(rae.page, 2, 4);
			await second.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(2);
			await Promise.all([
				sendHand(host, inesToken),
				sendHand(host, tokens[3] ?? ""),
				sendHand(host, tokens[5] ?? ""),
			]);
			await expect(
				seatLocator(rae.page, 4).getByTestId("seat-vote-x"),
			).toBeVisible({ timeout: 10_000 });
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.mark").length)
				.toBe(2);

			await rae.page.keyboard.press("v");
			await expect(panel).toBeVisible();
			await expect(entries).toHaveCount(2);
			for (let index = 0; index < 2; index += 1) {
				await expect(entries.nth(index)).toHaveAttribute(
					"data-marked",
					"false",
				);
			}
			const highest = panel.getByTestId("nominations-highest");
			await expect(highest).toContainText(/tie/i);
			await expect(highest).toContainText(/nobody marked/i);
			await expect(highest).toContainText("3");
			await rae.page.keyboard.press("Escape");
			await expect(panel).toHaveCount(0);

			await storytellerCommand(host, rae.page, "phase.set", {
				phase: "night",
			});
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("v");
			await expect(panel).toBeVisible();
			await expect(entries).toHaveCount(0);
			await expect(panel.getByTestId("nominations-empty")).toBeVisible();
			await rae.page.keyboard.press("Escape");
			await ines.page.mouse.click(5, 5);
			await ines.page.keyboard.press("v");
			await expect(playerPanel).toBeVisible();
			await expect(
				playerPanel.getByTestId("nominations-entry"),
			).toHaveCount(0);
			await expect(
				playerPanel.getByTestId("nominations-empty"),
			).toBeVisible();
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a dead player's white ghost-vote token appears when counted, blocks another raise, and the storyteller ghost-votes panel returns one, moves and returns all", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const tokens = await joinApiPlayers(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host, {
				name: "Rae",
			});
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			for (const seatNumber of [1, 2]) {
				const menu = await openSeatMenu(rae.page, seatNumber);
				await menu.getByTestId("menu-kill").click();
			}
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("shroud"),
				).toBeVisible();
				await expect(
					seatLocator(page, 2).getByTestId("shroud"),
				).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
				await expect(
					seatLocator(page, 2).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}

			await setVotingSpeed(host, rae.page, 0.5);
			const first = await openNomination(rae.page, 3, 4);
			await first.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await ines.page.mouse.click(5, 5);
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toBeVisible();
				await expect(
					seatLocator(page, 2).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(1);
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);

			const second = await openNomination(rae.page, 3, 4);
			await second.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(2);
			await expect(ines.page.getByTestId("vote-hand-up")).toBeDisabled();
			await expect(ines.page.getByTestId("vote-hand-down")).toBeDisabled();
			await ines.page.keyboard.press("Space");
			await ines.page.waitForTimeout(400);
			expect(ackedCommands(ines.capture, "nomination.hand")).toHaveLength(1);

			const openGhostVotes = async (seatNumber: number) => {
				const menu = await openSeatMenu(rae.page, seatNumber);
				await menu.getByTestId("menu-ghost-votes").click();
				const panel = rae.page.getByTestId("ghost-votes-panel");
				await expect(panel).toBeVisible();
				return panel;
			};

			let ghostPanel = await openGhostVotes(1);
			await ghostPanel.getByTestId("ghost-votes-return").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "ghost-votes").length)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "ghost-votes")[0]?.payload,
			).toMatchObject({ action: "return", seatNumber: 1 });
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			await expect(ines.page.getByTestId("vote-hand-up")).toBeEnabled();
			await ines.page.mouse.click(5, 5);
			await ines.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(2);
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(
				seatLocator(rae.page, 1).getByTestId("ghost-vote-token"),
			).toBeVisible();
			await rae.page.getByTestId("vote-close").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.close").length)
				.toBe(2);
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);

			ghostPanel = await openGhostVotes(1);
			await ghostPanel.getByTestId("ghost-votes-move-seat").selectOption("2");
			await ghostPanel.getByTestId("ghost-votes-move").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "ghost-votes").length)
				.toBe(2);
			expect(
				ackedCommands(rae.capture, "ghost-votes")[1]?.payload,
			).toMatchObject({ action: "move", seatNumber: 1, targetSeat: 2 });
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
				await expect(
					seatLocator(page, 2).getByTestId("ghost-vote-token"),
				).toBeVisible();
			}

			ghostPanel = await openGhostVotes(2);
			await ghostPanel.getByTestId("ghost-votes-return-all").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "ghost-votes").length)
				.toBe(3);
			expect(
				ackedCommands(rae.capture, "ghost-votes")[2]?.payload,
			).toMatchObject({ action: "return-all" });
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
				await expect(
					seatLocator(page, 2).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(tokens[2]).toBeTruthy();
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a 3 Votes and a Negative Vote reminder placed from the pack adjust the running count while placed", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const tokens = await joinApiPlayers(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host, {
				name: "Rae",
			});
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await placeToken(rae.page, 3, "poboy");
			await placeToken(rae.page, 4, "bandit");
			await addReminderOption(rae.page, 3, "3 Votes");
			await addReminderOption(rae.page, 4, "Negative Vote");

			await setVotingSpeed(host, rae.page, 0.5);
			const panel = await openNomination(rae.page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await Promise.all([
				sendHand(host, tokens[3] ?? ""),
				sendHand(host, tokens[4] ?? ""),
			]);
			await expect(
				seatLocator(rae.page, 2).getByTestId("seat-vote-x"),
			).toBeVisible({ timeout: 10_000 });
			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-count"),
			).toHaveText("3");
			await expect(
				seatLocator(rae.page, 4).getByTestId("seat-vote-count"),
			).toHaveText("2");
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});


test.describe("M1d.4 secret vote and exile mode", () => {
	async function joinApiPlayers(
		host: RunningHost,
		names: Array<[string, number]>,
	): Promise<Record<number, string>> {
		const tokens: Record<number, string> = {};
		for (const [name, seatNumber] of names) {
			const token = await apiJoin(host, { name, role: "player" });
			await apiClaim(host, token, seatNumber);
			tokens[seatNumber] = token;
		}
		return tokens;
	}

	async function sendHand(
		host: RunningHost,
		token: string,
		raised = true,
	): Promise<void> {
		const client = await WsClient.connect(host, token);
		try {
			await client.command("nomination.hand", { raised });
		} finally {
			client.close();
		}
	}

	async function storytellerCommand(
		host: RunningHost,
		page: Page,
		command: string,
		payload: Record<string, unknown> = {},
	): Promise<void> {
		const token = await pageToken(page, host.tableId);
		const client = await WsClient.connect(host, token);
		try {
			await client.command(command, payload);
		} finally {
			client.close();
		}
	}

	async function joinStorytellerWithSecretVoteFlag(
		browser: Browser,
		host: RunningHost,
	) {
		const context = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		await context.route("**/characters", async (route) => {
			const response = await route.fetch();
			const body = (await response.json()) as {
				characters?: Array<Record<string, unknown>>;
			};
			if (Array.isArray(body.characters) && body.characters.length > 0) {
				body.characters = body.characters.map((character, index) => {
					if (index !== 0) return character;
					return {
						...character,
						special: [
							...(Array.isArray(character.special)
								? (character.special as unknown[])
								: []),
							{ type: "vote", name: "hidden" },
						],
					};
				});
			}
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(body),
			});
		});
		const page = await context.newPage();
		const capture = attachCapture(page);
		const packResponse = page.waitForResponse(
			(response) =>
				response.url().endsWith("/characters") && response.status() === 200,
		);
		await page.goto(host.hostUrl);
		await page.getByLabel(/display name/i).fill("Rae");
		await page
			.getByRole("button", { name: /join as storyteller/i })
			.click();
		await expect(page.getByTestId("join-screen")).toBeHidden();
		await expect(page.getByTestId("board")).toBeVisible();
		await packResponse;
		return { context, page, capture };
	}

	type NominationRecord = Record<string, unknown>;

	function nominationFrames(traffic: CapturedTraffic): NominationRecord[] {
		return traffic.wsFrames
			.map(parseMessage)
			.filter((message): message is WsMessage => message?.type === "event")
			.map((message) => {
				const view = message.view as Record<string, unknown> | undefined;
				return view?.nomination as NominationRecord | undefined;
			})
			.filter(
				(nomination): nomination is NominationRecord =>
					typeof nomination === "object" && nomination !== null,
			);
	}

	function nominationFramesFromMessages(
		messages: WsMessage[],
	): NominationRecord[] {
		return messages
			.filter((message) => message.type === "event")
			.map((message) => {
				const view = message.view as Record<string, unknown> | undefined;
				return view?.nomination as NominationRecord | undefined;
			})
			.filter(
				(nomination): nomination is NominationRecord =>
					typeof nomination === "object" && nomination !== null,
			);
	}

	async function recordClockSeats(
		page: Page,
		timeoutMs: number,
	): Promise<string[]> {
		const seen: string[] = [];
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const seat = await page
				.getByTestId("clock-hand-long")
				.getAttribute("data-seat")
				.catch(() => null);
			if (seat && seen[seen.length - 1] !== seat) seen.push(seat);
			if (seen.length >= 3) break;
			await page.waitForTimeout(50);
		}
		return seen;
	}

	test("Secret vote toggle appears in the storyteller vote panel only when the script has a secret-vote character", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Ines", 1],
				["Priya", 2],
			]);
			const plain = await joinStorytellerPage(browser, host, {
				name: "Nell",
			});
			contexts.push(plain.context);
			let panel = await openNomination(plain.page, 1, 2);
			await expect(panel.getByTestId("nomination-secret")).toHaveCount(0);
			await expect(panel.getByTestId("nomination-exile")).toBeVisible();
			await panel.getByTestId("nomination-close").click();
			await expect(plain.page.getByTestId("nomination-panel")).toHaveCount(0);

			const rae = await joinStorytellerWithSecretVoteFlag(browser, host);
			contexts.push(rae.context);
			panel = await openNomination(rae.page, 1, 2);
			const toggle = panel.getByTestId("nomination-secret");
			await expect(toggle).toBeVisible();
			await expect(panel).toContainText("Secret vote");
			await toggle.check();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.secret").length)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "nomination.secret")[0]?.payload,
			).toMatchObject({ enabled: true });
			expect(plain.capture.errors).toEqual([]);
			expect(rae.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("in a secret vote players see the clock sweep with no hands, badges or tally while storytellers see both and nothing leaks", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		const sockets: WsClient[] = [];
		try {
			const tokens = await joinApiPlayers(host, [
				["Priya", 2],
				["Bram", 4],
				["Juno", 5],
			]);
			const soraToken = await apiJoin(host, {
				name: "Sora",
				role: "player",
			});
			const rae = await joinStorytellerWithSecretVoteFlag(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			contexts.push(teo.context);
			const soraSocket = await WsClient.connect(host, soraToken);
			sockets.push(soraSocket);

			await setVotingSpeed(host, rae.page, 0.5);
			const panel = await openNomination(rae.page, 1, 2);
			await panel.getByTestId("nomination-secret").check();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.secret").length)
				.toBe(1);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("vote-card")).toBeVisible();
				await expect(page.getByTestId("clock-hand-long")).toBeVisible();
			}
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();
			await rae.page.getByTestId("vote-pause").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveAttribute(
				"data-paused",
				"true",
			);

			await teo.page.mouse.click(5, 5);
			await teo.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(teo.capture, "nomination.hand").length)
				.toBe(1);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await sendHand(host, tokens[4] ?? "");
			await sendHand(host, tokens[5] ?? "");

			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 4).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("seat-vote-hand")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-count")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-x")).toHaveCount(0);
			}

			const sweep = recordClockSeats(ines.page, 15_000);
			await rae.page.getByTestId("vote-pause").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveAttribute(
				"data-paused",
				"false",
			);
			const seenSeats = await sweep;
			expect(seenSeats.length).toBeGreaterThanOrEqual(2);
			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(rae.page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 10_000,
			});
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("seat-vote-hand")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-count")).toHaveCount(0);
				await expect(page.getByTestId("seat-vote-x")).toHaveCount(0);
			}
			await expect(
				seatLocator(rae.page, 4).getByTestId("seat-vote-count"),
			).toHaveText("2");
			await expect(
				seatLocator(rae.page, 5).getByTestId("seat-vote-count"),
			).toHaveText("3");
			await expect(
				seatLocator(rae.page, 2).getByTestId("seat-vote-x"),
			).toBeVisible();
			await rae.page.getByTestId("vote-mark").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveAttribute(
				"data-marked",
				"true",
			);
			await ines.page.mouse.click(5, 5);
			await ines.page.keyboard.press("v");
			const playerNominations = ines.page.getByTestId("nominations-panel");
			await expect(playerNominations).toBeVisible();
			await expect(
				playerNominations.getByTestId("nominations-entry"),
			).toHaveCount(1);
			const playerEntryText =
				(await playerNominations
					.getByTestId("nominations-entry")
					.textContent()) ?? "";
			expect(playerEntryText).not.toMatch(/\bvotes?\b/i);
			const playerHighestText =
				(await playerNominations
					.getByTestId("nominations-highest")
					.textContent()) ?? "";
			expect(playerHighestText).not.toMatch(/\d+\s+votes?/i);
			await ines.page.keyboard.press("Escape");
			await expect(playerNominations).toHaveCount(0);
			await rae.page.mouse.click(5, 5);
			await rae.page.keyboard.press("v");
			const storytellerNominations = rae.page.getByTestId(
				"nominations-panel",
			);
			await expect(storytellerNominations).toBeVisible();
			await expect(
				storytellerNominations.getByTestId("nominations-entry"),
			).toContainText("4 votes");
			await expect(
				storytellerNominations.getByTestId("nominations-highest"),
			).toContainText("4");
			await rae.page.keyboard.press("Escape");
			await expect(storytellerNominations).toHaveCount(0);

			const inesNoms = nominationFrames(ines.capture).filter(
				(nomination) => nomination.secret === true,
			);
			expect(inesNoms.length).toBeGreaterThan(0);
			for (const nomination of inesNoms) {
				expect(nomination).not.toHaveProperty("yesCount");
				const votes = nomination.votes as
					| Record<string, Record<string, unknown>>
					| undefined;
				if (votes) {
					expect(Object.keys(votes)).toEqual(["1"]);
					for (const vote of Object.values(votes)) {
						expect(vote).not.toHaveProperty("count");
					}
				}
			}
			const teoNoms = nominationFrames(teo.capture).filter(
				(nomination) => nomination.secret === true,
			);
			expect(teoNoms.length).toBeGreaterThan(0);
			for (const nomination of teoNoms) {
				expect(nomination).not.toHaveProperty("yesCount");
				const votes = nomination.votes as
					| Record<string, Record<string, unknown>>
					| undefined;
				if (votes) {
					expect(Object.keys(votes)).toEqual(["3"]);
					for (const vote of Object.values(votes)) {
						expect(vote).not.toHaveProperty("count");
					}
				}
			}
			const soraNoms = nominationFramesFromMessages(
				soraSocket.received,
			).filter((nomination) => nomination.secret === true);
			expect(soraNoms.length).toBeGreaterThan(0);
			for (const nomination of soraNoms) {
				expect(nomination).not.toHaveProperty("votes");
				expect(nomination).not.toHaveProperty("yesCount");
				expect(JSON.stringify(nomination)).not.toMatch(
					/votes|yesCount|counted|raised|"count"/,
				);
			}
			const raeNoms = nominationFrames(rae.capture).filter(
				(nomination) => nomination.secret === true,
			);
			expect(
				raeNoms.some(
					(nomination) =>
						typeof nomination.yesCount === "number" &&
						nomination.yesCount > 0,
				),
			).toBe(true);
			expect(
				raeNoms.some((nomination) => {
					const votes = nomination.votes as
						| Record<string, Record<string, unknown>>
						| undefined;
					return (
						votes !== undefined &&
						Object.values(votes).some(
							(vote) =>
								vote.raised === true &&
								vote.counted === true &&
								typeof vote.count === "number",
						)
					);
				}),
			).toBe(true);

			await rae.page.getByTestId("vote-close").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("in a secret vote a dead player's white ghost-vote token appears at dusk, not when the vote is counted", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerWithSecretVoteFlag(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);

			const menu = await openSeatMenu(rae.page, 1);
			await menu.getByTestId("menu-kill").click();
			for (const page of [rae.page, ines.page]) {
				await expect(seatLocator(page, 1).getByTestId("shroud")).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}

			await setVotingSpeed(host, rae.page, 0.5);
			const panel = await openNomination(rae.page, 3, 4);
			await panel.getByTestId("nomination-secret").check();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.secret").length)
				.toBe(1);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(rae.page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 10_000,
			});
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			await rae.page.getByTestId("vote-close").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}

			await storytellerCommand(host, rae.page, "phase.set", {
				phase: "night",
			});
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toBeVisible();
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("exile mode sets the threshold to half of all players and a dead player can support without spending a ghost vote", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seededTable(host, [
				["Priya", 2],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host, {
				name: "Rae",
			});
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			contexts.push(teo.context);

			for (const seatNumber of [1, 2]) {
				const menu = await openSeatMenu(rae.page, seatNumber);
				await menu.getByTestId("menu-kill").click();
			}
			for (const page of [rae.page, ines.page, teo.page]) {
				await expect(seatLocator(page, 1).getByTestId("shroud")).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}

			await setVotingSpeed(host, rae.page, 0.5);
			const panel = await openNomination(rae.page, 3, 4);
			await expect(panel.getByTestId("nomination-majority")).toHaveText(
				"2 votes",
			);
			const exileToggle = panel.getByTestId("nomination-exile");
			await expect(exileToggle).toBeVisible();
			await exileToggle.check();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.exile").length)
				.toBe(1);
			expect(
				ackedCommands(rae.capture, "nomination.exile")[0]?.payload,
			).toMatchObject({ enabled: true });
			await expect(panel.getByTestId("nomination-majority")).toHaveText(
				"3 votes",
			);
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(ines.page.getByTestId("vote-card")).toBeVisible();

			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await teo.page.mouse.click(5, 5);
			await teo.page.keyboard.press("Space");
			await expect
				.poll(() => ackedCommands(teo.capture, "nomination.hand").length)
				.toBe(1);
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-count"),
			).toHaveText("1", { timeout: 10_000 });
			await expect(rae.page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 10_000,
			});
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("seat-vote-count"),
				).toBeVisible();
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			await rae.page.getByTestId("vote-close").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);
			for (const page of [rae.page, ines.page]) {
				await expect(
					seatLocator(page, 1).getByTestId("ghost-vote-token"),
				).toHaveCount(0);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});

test.describe("M1n.1 vote clock feel", () => {
	const desktop = { width: 1440, height: 900 };
	const phone = { width: 390, height: 844 };

	type HandMeasure = {
		hasSvg: boolean;
		length: number;
		ringDistance: number;
		mainTag: string | null;
		tapered: boolean;
		rounded: boolean;
		colourMatches: boolean;
	};

	type ClockMeasure = {
		hands: Record<"short" | "long", HandMeasure>;
		hubOk: boolean;
	} | null;

	type MotionLog = {
		handReplaced: boolean;
		steps: Array<{ from: string; to: string; at: number }>;
		handAnimations: Array<{ duration: number; easing: string }>;
		markerAnimations: Array<{
			seat: number;
			testid: string;
			duration: number;
			easing: string;
		}>;
		arcSamples: number[];
		arcStyle: {
			stroke: string;
			strokeOpacity: number;
			opacity: number;
			strokeWidth: number;
		} | null;
		angles: number[];
	};

	async function joinStorytellerWithOptions(
		browser: Browser,
		host: RunningHost,
		options: {
			reducedMotion?: "reduce";
			initScript?: () => void;
		} = {},
	) {
		const context = await browser.newContext({
			viewport: desktop,
			...(options.reducedMotion
				? { reducedMotion: options.reducedMotion }
				: {}),
		});
		const page = await context.newPage();
		if (options.initScript) await page.addInitScript(options.initScript);
		await page.goto(host.hostUrl);
		await page.getByLabel(/display name/i).fill("Rae");
		await page
			.getByRole("button", { name: /join as storyteller/i })
			.click();
		await expect(page.getByTestId("join-screen")).toBeHidden();
		await expect(page.getByTestId("board")).toBeVisible();
		return { context, page };
	}

	async function apiPlayers(
		host: RunningHost,
		names: Array<[string, number]>,
	): Promise<Record<number, string>> {
		const tokens: Record<number, string> = {};
		for (const [name, seatNumber] of names) {
			const token = await apiJoin(host, { name, role: "player" });
			await apiClaim(host, token, seatNumber);
			tokens[seatNumber] = token;
		}
		return tokens;
	}

	async function sendHand(
		host: RunningHost,
		token: string,
		raised = true,
	): Promise<void> {
		const client = await WsClient.connect(host, token);
		try {
			await client.command("nomination.hand", { raised });
		} finally {
			client.close();
		}
	}

	async function measureClock(page: Page): Promise<ClockMeasure> {
		return page.evaluate(() => {
			const ellipse = document.querySelector(".ellipse");
			const clock = document.querySelector<HTMLElement>(
				'[data-testid="nomination-clock"]',
			);
			if (!ellipse || !clock) return null;
			const eRect = ellipse.getBoundingClientRect();
			const rx = eRect.width / 2;
			const ry = eRect.height / 2;
			const seatCount =
				document.querySelectorAll('[data-testid="seat"]').length;
			const normalise = (value: string) => value.replace(/\s+/g, "");
			const readHand = (kind: "short" | "long") => {
				const hand = document.querySelector<HTMLElement>(
					`[data-testid="clock-hand-${kind}"]`,
				);
				if (!hand) {
					return {
						hasSvg: false,
						length: 0,
						ringDistance: 0,
						mainTag: null,
						tapered: false,
						rounded: false,
						colourMatches: false,
					};
				}
				const seatNumber = Number(hand.dataset.seat);
				const angle = ((seatNumber - 1) / seatCount) * Math.PI * 2;
				const sin = Math.sin(angle);
				const cos = Math.cos(angle);
				const ringDistance =
					1 / Math.sqrt((sin / rx) ** 2 + (cos / ry) ** 2);
				const svg = hand.matches("svg")
					? (hand as unknown as SVGSVGElement)
					: hand.querySelector("svg");
				if (!svg) {
					return {
						hasSvg: false,
						length: 0,
						ringDistance,
						mainTag: null,
						tapered: false,
						rounded: false,
						colourMatches: false,
					};
				}
				const box = svg.getBBox();
				const ctm = svg.getScreenCTM();
				const scaleX = ctm ? Math.hypot(ctm.a, ctm.c) : 1;
				const scaleY = ctm ? Math.hypot(ctm.b, ctm.d) : 1;
				const length = Math.max(box.height * scaleY, box.width * scaleX);
				const shapes = [
					...svg.querySelectorAll<SVGGeometryElement>(
						"path, polygon, rect, circle, ellipse, polyline",
					),
				];
				const boxes = shapes
					.map((shape) => ({ shape, box: shape.getBBox() }))
					.filter((entry) => entry.box.width > 0 && entry.box.height > 0)
					.sort(
						(a, b) =>
							b.box.width * b.box.height -
							a.box.width * a.box.height,
					);
				const main = boxes[0] ?? null;
				let tapered = false;
				if (main && typeof main.shape.isPointInFill === "function") {
					const b = main.box;
					const vertical = b.height >= b.width;
					const widthAt = (fraction: number) => {
						let min = Number.POSITIVE_INFINITY;
						let max = Number.NEGATIVE_INFINITY;
						for (let step = 0; step <= 60; step += 1) {
							const along = -0.05 + (1.1 * step) / 60;
							const x = vertical
								? b.x + along * b.width
								: b.x + fraction * b.width;
							const y = vertical
								? b.y + fraction * b.height
								: b.y + along * b.height;
							if (!main.shape.isPointInFill(new DOMPoint(x, y))) {
								continue;
							}
							const value = vertical ? x : y;
							min = Math.min(min, value);
							max = Math.max(max, value);
						}
						return Number.isFinite(min) ? max - min : 0;
					};
					const near = widthAt(0.15);
					const far = widthAt(0.85);
					if (near > 0 && far > 0) {
						tapered =
							Math.min(near, far) < Math.max(near, far) * 0.82;
					}
				}
				const expected = normalise(
					kind === "short"
						? "rgb(110, 168, 255)"
						: "rgb(240, 180, 90)",
				);
				let colourMatches = false;
				let rounded = false;
				for (const { shape } of boxes) {
					const style = getComputedStyle(shape);
					if (
						normalise(style.fill) === expected ||
						normalise(style.stroke) === expected
					) {
						colourMatches = true;
					}
					if (
						style.strokeLinecap === "round" ||
						style.strokeLinejoin === "round"
					) {
						rounded = true;
					}
				}
				if (main) {
					const d = main.shape.getAttribute("d") ?? "";
					if (/[CQASTcqast]/.test(d)) rounded = true;
				}
				return {
					hasSvg: true,
					length,
					ringDistance,
					mainTag: main ? main.shape.tagName.toLowerCase() : null,
					tapered,
					rounded,
					colourMatches,
				};
			};
			let hubOk = false;
			const hubElement = clock.querySelector<HTMLElement>(
				'[data-testid="clock-hub"]',
			);
			const cRect = clock.getBoundingClientRect();
			if (hubElement) {
				const hRect = hubElement.getBoundingClientRect();
				const dx = Math.abs(
					hRect.left +
						hRect.width / 2 -
						(cRect.left + cRect.width / 2),
				);
				const dy = Math.abs(
					hRect.top +
						hRect.height / 2 -
						(cRect.top + cRect.height / 2),
				);
				hubOk =
					hRect.width >= 4 &&
					hRect.width <= 28 &&
					hRect.height >= 4 &&
					hRect.height <= 28 &&
					dx <= 2 &&
					dy <= 2;
			} else {
				const before = getComputedStyle(clock, "::before");
				const width = Number.parseFloat(before.width);
				const height = Number.parseFloat(before.height);
				hubOk =
					before.content !== "none" &&
					before.content !== "normal" &&
					width >= 4 &&
					width <= 28 &&
					height >= 4 &&
					height <= 28;
			}
			return {
				hands: { short: readHand("short"), long: readHand("long") },
				hubOk,
			};
		});
	}

	async function startMotionWatcher(page: Page): Promise<void> {
		await page.evaluate(() => {
			const log = {
				handReplaced: false,
				steps: [] as Array<{ from: string; to: string; at: number }>,
				handAnimations: [] as Array<{ duration: number; easing: string }>,
				markerAnimations: [] as Array<{
					seat: number;
					testid: string;
					duration: number;
					easing: string;
				}>,
				arcSamples: [] as number[],
				arcStyle: null as {
					stroke: string;
					strokeOpacity: number;
					opacity: number;
					strokeWidth: number;
				} | null,
				angles: [] as number[],
			};
			(window as unknown as { __motionLog: typeof log }).__motionLog = log;
			let lastHand: Element | null = null;
			let lastSeat: string | null = null;
			let lastArc = Number.NaN;
			let lastAngle = Number.NaN;
			const seenHandAnimations = new WeakSet<Animation>();
			const seenMarkerAnimations = new WeakSet<Animation>();
			const started = performance.now();
			const tick = () => {
				const hand = document.querySelector<HTMLElement>(
					'[data-testid="clock-hand-long"]',
				);
				if (hand) {
					if (lastHand && hand !== lastHand) log.handReplaced = true;
					lastHand = hand;
					const seat = hand.getAttribute("data-seat");
					if (seat !== null) {
						if (lastSeat !== null && seat !== lastSeat) {
							log.steps.push({
								from: lastSeat,
								to: seat,
								at: performance.now() - started,
							});
						}
						lastSeat = seat;
					}
					for (const animation of hand.getAnimations()) {
						if (seenHandAnimations.has(animation)) continue;
						seenHandAnimations.add(animation);
						const timing = animation.effect?.getTiming();
						const duration =
							typeof timing?.duration === "number" ? timing.duration : 0;
						log.handAnimations.push({
							duration,
							easing: String(timing?.easing ?? ""),
						});
					}
					const transformSource =
						getComputedStyle(hand).transform !== "none"
							? hand
							: (hand.querySelector("svg") ?? hand);
					const transform = getComputedStyle(transformSource).transform;
					if (transform && transform !== "none") {
						const match = transform.match(/matrix\(([^)]+)\)/);
						if (match) {
							const [a, b] = match[1].split(",").map(Number);
							const angle = (Math.atan2(b, a) * 180) / Math.PI;
							if (
								Number.isNaN(lastAngle) ||
								Math.abs(angle - lastAngle) > 0.05
							) {
								lastAngle = angle;
								log.angles.push(Math.round(angle * 10) / 10);
							}
						}
					}
				}
				for (const marker of document.querySelectorAll<HTMLElement>(
					'[data-testid="seat-vote-count"], [data-testid="seat-vote-x"], [data-testid="seat-vote-hand"]',
				)) {
					for (const animation of marker.getAnimations()) {
						if (seenMarkerAnimations.has(animation)) continue;
						seenMarkerAnimations.add(animation);
						const timing = animation.effect?.getTiming();
						const duration =
							typeof timing?.duration === "number" ? timing.duration : 0;
						const seat = Number(
							marker
								.closest('[data-testid="seat"]')
								?.getAttribute("data-seat"),
						);
						log.markerAnimations.push({
							seat,
							testid: marker.getAttribute("data-testid") ?? "",
							duration,
							easing: String(timing?.easing ?? ""),
						});
					}
				}
				const arc = document.querySelector(
					'[data-testid="vote-progress-arc"]',
				);
				if (arc instanceof SVGGeometryElement) {
					const style = getComputedStyle(arc);
					if (!log.arcStyle) {
						log.arcStyle = {
							stroke: style.stroke,
							strokeOpacity: Number.parseFloat(style.strokeOpacity),
							opacity: Number.parseFloat(style.opacity),
							strokeWidth: Number.parseFloat(style.strokeWidth) || 0,
						};
					}
					const total = arc.getTotalLength();
					const dash = style.strokeDasharray;
					const offset = Number.parseFloat(style.strokeDashoffset) || 0;
					let visible = total;
					if (dash && dash !== "none") {
						const parts = dash
							.split(/[ ,]+/)
							.map(Number)
							.filter((value) => Number.isFinite(value));
						const dashLength = parts[0] ?? total;
						visible = Math.max(0, Math.min(total, dashLength - offset));
					}
					if (
						Number.isNaN(lastArc) ||
						Math.abs(visible - lastArc) > 0.5
					) {
						lastArc = visible;
						log.arcSamples.push(Math.round(visible * 10) / 10);
					}
				}
				if (performance.now() - started < 30_000) {
					requestAnimationFrame(tick);
				}
			};
			requestAnimationFrame(tick);
		});
	}

	async function readMotionLog(page: Page): Promise<MotionLog> {
		return page.evaluate(
			() =>
				(window as unknown as { __motionLog?: MotionLog }).__motionLog ?? {
					handReplaced: false,
					steps: [],
					handAnimations: [],
					markerAnimations: [],
					arcSamples: [],
					arcStyle: null,
					angles: [],
				},
		);
	}

	type TallyInfo = {
		text: string;
		color: string;
		fontSize: number;
		inBoard: boolean;
		x: number;
		y: number;
		centreX: number | null;
		centreY: number | null;
	} | null;

	async function readTally(page: Page): Promise<TallyInfo> {
		return page.evaluate(() => {
			const tally = document.querySelector<HTMLElement>(
				'[data-testid="vote-tally"]',
			);
			if (!tally) return null;
			const board = document.querySelector('[data-testid="board"]');
			const ellipse = document.querySelector(".ellipse");
			const rect = tally.getBoundingClientRect();
			const eRect = ellipse?.getBoundingClientRect();
			const style = getComputedStyle(tally);
			return {
				text: (tally.textContent ?? "").trim(),
				color: style.color,
				fontSize: Number.parseFloat(style.fontSize),
				inBoard: Boolean(board?.contains(tally)),
				x: rect.left + rect.width / 2,
				y: rect.top + rect.height / 2,
				centreX: eRect ? eRect.left + eRect.width / 2 : null,
				centreY: eRect ? eRect.top + eRect.height / 2 : null,
			};
		});
	}

	type OutlineMeasure = {
		present: boolean;
		length: number;
		fraction: number;
		startAngle: number | null;
		endAngle: number | null;
		midAngle: number | null;
		onRing: boolean;
		stroke: string;
		strokeWidth: number;
		strokeOpacity: number;
		opacity: number;
		ellipseBorder: string;
	};

	async function measureVoteOutline(page: Page): Promise<OutlineMeasure> {
		return page.evaluate(() => {
			const ellipse = document.querySelector<HTMLElement>(".ellipse");
			const border = ellipse ? getComputedStyle(ellipse).borderTopColor : "";
			const rect = ellipse?.getBoundingClientRect();
			const empty: OutlineMeasure = {
				present: false,
				length: 0,
				fraction: 0,
				startAngle: null,
				endAngle: null,
				midAngle: null,
				onRing: false,
				stroke: "",
				strokeWidth: 0,
				strokeOpacity: 1,
				opacity: 1,
				ellipseBorder: border,
			};
			if (!rect) return empty;
			const cx = rect.left + rect.width / 2;
			const cy = rect.top + rect.height / 2;
			const rx = rect.width / 2;
			const ry = rect.height / 2;
			if (rx <= 0 || ry <= 0) return empty;
			let perimeter = 0;
			let prevX = 0;
			let prevY = -ry;
			for (let step = 1; step <= 720; step += 1) {
				const angle = (step / 720) * Math.PI * 2;
				const x = rx * Math.sin(angle);
				const y = -ry * Math.cos(angle);
				perimeter += Math.hypot(x - prevX, y - prevY);
				prevX = x;
				prevY = y;
			}
			const arc = document.querySelector<SVGGeometryElement>(
				'[data-testid="vote-progress-arc"]',
			);
			if (!arc) return empty;
			const style = getComputedStyle(arc);
			const parsedStrokeOpacity = Number.parseFloat(style.strokeOpacity);
			const parsedOpacity = Number.parseFloat(style.opacity);
			const base = {
				present: true,
				stroke: style.stroke,
				strokeWidth: Number.parseFloat(style.strokeWidth) || 0,
				strokeOpacity: Number.isFinite(parsedStrokeOpacity)
					? parsedStrokeOpacity
					: 1,
				opacity: Number.isFinite(parsedOpacity) ? parsedOpacity : 1,
				ellipseBorder: border,
			};
			let length = 0;
			try {
				length = arc.getTotalLength();
			} catch {
				length = 0;
			}
			if (!(length > 0)) {
				return {
					...base,
					length: 0,
					fraction: 0,
					startAngle: null,
					endAngle: null,
					midAngle: null,
					onRing: false,
				};
			}
			const ctm = arc.getScreenCTM();
			const sample = (distance: number) => {
				const point = arc.getPointAtLength(distance);
				const screen = ctm
					? new DOMPoint(point.x, point.y).matrixTransform(ctm)
					: new DOMPoint(point.x, point.y);
				const dx = screen.x - cx;
				const dy = screen.y - cy;
				let degrees =
					(Math.atan2(dx / rx, -dy / ry) * 180) / Math.PI;
				if (degrees < 0) degrees += 360;
				return {
					degrees,
					radius: Math.hypot(dx / rx, dy / ry),
				};
			};
			const points = [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
				sample(length * fraction),
			);
			return {
				...base,
				length,
				fraction: length / perimeter,
				startAngle: points[0]?.degrees ?? null,
				endAngle: points[4]?.degrees ?? null,
				midAngle: points[2]?.degrees ?? null,
				onRing: points.every((point) => Math.abs(point.radius - 1) <= 0.03),
			};
		});
	}

	type StackingReport = {
		error: string | null;
		ringHits: number;
		tileHits: number;
		tokenHits: number;
		nameplateHits: number;
		storytellerHits: number;
		totalTokens: number;
		totalNameplates: number;
		violations: string[];
	};

	async function inspectOutlineStacking(page: Page): Promise<StackingReport> {
		return page.evaluate(() => {
			const emptyReport: StackingReport = {
				error: null,
				ringHits: 0,
				tileHits: 0,
				tokenHits: 0,
				nameplateHits: 0,
				storytellerHits: 0,
				totalTokens: 0,
				totalNameplates: 0,
				violations: [],
			};
			const board = document.querySelector<HTMLElement>(
				'[data-testid="board"]',
			);
			const arc = board?.querySelector<SVGGeometryElement>(
				'[data-testid="vote-progress-arc"]',
			);
			const svg = arc?.ownerSVGElement ?? null;
			if (!board || !arc || !svg) {
				return { ...emptyReport, error: "gold outline path missing" };
			}
			const length = arc.getTotalLength();
			if (!(length > 0)) {
				return { ...emptyReport, error: "gold outline is empty" };
			}
			const ctm = arc.getScreenCTM();
			if (!ctm) {
				return { ...emptyReport, error: "outline has no screen transform" };
			}
			const points: Array<{ x: number; y: number }> = [];
			const count = 1600;
			for (let index = 0; index < count; index += 1) {
				const point = arc.getPointAtLength((length * index) / count);
				const screen = new DOMPoint(point.x, point.y).matrixTransform(ctm);
				points.push({ x: screen.x, y: screen.y });
			}
			const groups = {
				tile: Array.from(
					board.querySelectorAll<HTMLElement>('[data-testid="seat-tile"]'),
				),
				token: Array.from(
					board.querySelectorAll<HTMLElement>(".seat-token"),
				),
				nameplate: Array.from(
					board.querySelectorAll<HTMLElement>(".seat-nameplate"),
				),
				storyteller: Array.from(
					board.querySelectorAll<HTMLElement>(".storyteller-tile"),
				),
			};
			const hitSets = {
				tile: new Set<Element>(),
				token: new Set<Element>(),
				nameplate: new Set<Element>(),
				storyteller: new Set<Element>(),
			};
			const violations: string[] = [];
			const targets: Element[] = [
				svg,
				arc,
				...(svg.parentElement ? [svg.parentElement] : []),
				...groups.tile,
				...groups.token,
				...groups.nameplate,
				...groups.storyteller,
			];
			const previous = targets.map((element) => ({
				element,
				value: (element as HTMLElement).style.pointerEvents,
			}));
			for (const element of targets) {
				(element as HTMLElement).style.pointerEvents = "auto";
			}
			let ringHits = 0;
			try {
				for (const point of points) {
					const stack = document.elementsFromPoint(point.x, point.y);
					const arcIndex = stack.indexOf(arc);
					if (arcIndex === -1) continue;
					ringHits += 1;
					for (const kind of [
						"tile",
						"token",
						"nameplate",
						"storyteller",
					] as const) {
						for (const candidate of groups[kind]) {
							const candidateIndex = stack.indexOf(candidate);
							if (candidateIndex === -1) continue;
							hitSets[kind].add(candidate);
							if (candidateIndex > arcIndex && violations.length < 12) {
								const seat = candidate
									.closest('[data-testid="seat"]')
									?.getAttribute("data-seat");
								violations.push(
									`${kind}${seat ? ` seat ${seat}` : ""} below outline at ${Math.round(point.x)},${Math.round(point.y)}`,
								);
							}
						}
					}
				}
			} finally {
				for (const { element, value } of previous) {
					(element as HTMLElement).style.pointerEvents = value;
				}
			}
			return {
				error: null,
				ringHits,
				tileHits: hitSets.tile.size,
				tokenHits: hitSets.token.size,
				nameplateHits: hitSets.nameplate.size,
				storytellerHits: hitSets.storyteller.size,
				totalTokens: groups.token.length,
				totalNameplates: groups.nameplate.length,
				violations,
			};
		});
	}

	function angleDifference(angle: number | null, expected: number): number {
		if (angle === null) return 180;
		const diff = ((angle - expected + 540) % 360) - 180;
		return Math.abs(diff);
	}

	function parseColour(
		value: string,
	): { r: number; g: number; b: number; a: number } | null {
		const match = value.match(/rgba?\(([^)]+)\)/);
		if (!match) return null;
		const parts = match[1]
			.split(/[ ,/]+/)
			.map(Number)
			.filter((part) => Number.isFinite(part));
		if (parts.length < 3) return null;
		return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
	}

	function isGold(value: string): boolean {
		const colour = parseColour(value);
		if (!colour) return false;
		return (
			Math.abs(colour.r - 240) <= 24 &&
			Math.abs(colour.g - 180) <= 24 &&
			Math.abs(colour.b - 90) <= 30
		);
	}

	function goldStrokeAlpha(style: {
		stroke: string;
		strokeOpacity: number;
		opacity: number;
	}): number {
		const colour = parseColour(style.stroke);
		if (!colour) return 0;
		return (
			(colour.a ?? 1) *
			(Number.isFinite(style.strokeOpacity) ? style.strokeOpacity : 1) *
			(Number.isFinite(style.opacity) ? style.opacity : 1)
		);
	}

	function installVoteSoundSpy(): void {
		const scope = window as unknown as {
			__voteSound?: Array<{ freq: number; when: number | null }>;
		};
		scope.__voteSound = [];
		const constructors: Array<typeof AudioContext> = [];
		const standard = window.AudioContext;
		const webkit = (
			window as unknown as { webkitAudioContext?: typeof AudioContext }
		).webkitAudioContext;
		if (standard) constructors.push(standard);
		if (webkit && webkit !== standard) constructors.push(webkit);
		for (const Ctor of constructors) {
			const originalCreate = Ctor.prototype.createOscillator;
			Ctor.prototype.createOscillator = function (this: AudioContext) {
				const oscillator = originalCreate.call(this);
				const frequency = oscillator.frequency as unknown as Record<
					string,
					unknown
				> & { value: number };
				let intended: number | null = null;
				for (const methodName of [
					"setValueAtTime",
					"linearRampToValueAtTime",
					"exponentialRampToValueAtTime",
				]) {
					const originalMethod = frequency[methodName];
					if (typeof originalMethod !== "function") continue;
					frequency[methodName] = (value: number, ...rest: unknown[]) => {
						intended = value;
						return (
							originalMethod as (
								this: unknown,
								value: number,
								...args: unknown[]
							) => unknown
						).call(frequency, value, ...rest);
					};
				}
				const originalStart = oscillator.start.bind(oscillator);
				(
					oscillator as unknown as { start: (when?: number) => void }
				).start = (when?: number) => {
					scope.__voteSound?.push({
						freq: intended ?? frequency.value,
						when: when ?? null,
					});
					originalStart(when);
				};
				return oscillator;
			};
		}
	}

	async function readVoteSounds(
		page: Page,
	): Promise<Array<{ freq: number; when: number | null }>> {
		return page.evaluate(
			() =>
				(
					window as unknown as {
						__voteSound?: Array<{ freq: number; when: number | null }>;
					}
				).__voteSound ?? [],
		);
	}

	test("Hand lengths scale with the table at 5 and 20 seats, on desktop and on phone", async ({
		browser,
	}) => {
		test.setTimeout(180_000);
		const failures: string[] = [];
		for (const seats of [5, 20]) {
			for (const [layout, viewport] of [
				["desktop", desktop],
				["phone", phone],
			] as const) {
				const host = await startHost({ name: "Thornfield", seats });
				let context: BrowserContext | null = null;
				try {
					await seededTable(host, [
						["Ines", 1],
						["Priya", 2],
					]);
					const st = await joinStorytellerPage(browser, host, { viewport });
					context = st.context;
					await expect(st.page.getByTestId("seat")).toHaveCount(seats);
					await openNomination(st.page, 1, 2);
					const geometry = await measureClock(st.page);
					expect(geometry, `${seats} ${layout}: clock`).not.toBeNull();
					if (!geometry) continue;
					const label = `${seats} seats ${layout}`;
					expect(geometry.hubOk, `${label}: centre hub`).toBe(true);
					for (const kind of ["short", "long"] as const) {
						const hand = geometry.hands[kind];
						expect(hand.hasSvg, `${label}: ${kind} hand is SVG`).toBe(true);
						expect(
							hand.mainTag,
							`${label}: ${kind} hand shape`,
						).not.toBeNull();
						expect(hand.tapered, `${label}: ${kind} hand tapered`).toBe(
							true,
						);
						expect(hand.rounded, `${label}: ${kind} hand rounded tip`).toBe(
							true,
						);
						expect(
							hand.colourMatches,
							`${label}: ${kind} hand colour`,
						).toBe(true);
						const ratio = hand.length / hand.ringDistance;
						const expected = kind === "short" ? 0.55 : 0.85;
						expect(
							Math.abs(ratio - expected),
							`${label}: ${kind} ratio ${ratio.toFixed(3)}`,
						).toBeLessThanOrEqual(0.1);
					}
					expect(geometry.hands.long.length).toBeGreaterThan(
						geometry.hands.short.length * 1.3,
					);
				} catch (error) {
					failures.push(
						`${seats} seats ${layout}: ${error instanceof Error ? error.message : String(error)}`,
					);
				} finally {
					await context?.close();
					await host.stop();
				}
			}
		}
		expect(failures).toEqual([]);
	});

	test("The tally counts correctly and turns gold when the majority is reached", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const tokens = await apiPlayers(host, [
				["Priya", 2],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayerPage(browser, host, "Teo", 3);
			contexts.push(teo.context);
			await setVotingSpeed(host, rae.page, 2);
			const panel = await openNomination(rae.page, 1, 2);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await teo.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(teo.capture, "nomination.hand").length)
				.toBe(1);
			await sendHand(host, tokens[4] ?? "");
			for (const seat of [1, 3, 4]) {
				await expect(
					seatLocator(rae.page, seat).getByTestId("seat-vote-hand"),
				).toBeVisible();
			}

			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(rae.page.getByTestId("nomination-countdown-display")).toBeVisible();
			await expect(rae.page.getByTestId("vote-card")).toBeVisible();
			await expect(ines.page.getByTestId("vote-card")).toBeVisible();
			await startMotionWatcher(rae.page);

			const raeTally = rae.page.getByTestId("vote-tally");
			const inesTally = ines.page.getByTestId("vote-tally");
			await Promise.all([
				expect(raeTally).toHaveText("0 of 3", { timeout: 10_000 }),
				expect(inesTally).toHaveText("0 of 3", { timeout: 10_000 }),
			]);
			const zero = await readTally(rae.page);
			expect(zero).not.toBeNull();
			if (zero) {
				expect(zero.inBoard).toBe(true);
				expect(zero.fontSize).toBeGreaterThanOrEqual(20);
				expect(zero.centreX).not.toBeNull();
				expect(Math.abs(zero.x - (zero.centreX ?? 0))).toBeLessThanOrEqual(80);
				expect(Math.abs(zero.y - (zero.centreY ?? 0))).toBeLessThanOrEqual(180);
				expect(isGold(zero.color)).toBe(false);
			}

			await expect(raeTally).toHaveText("1 of 3", { timeout: 10_000 });
			await expect(inesTally).toHaveText("1 of 3", { timeout: 10_000 });
			await expect(raeTally).toHaveText("2 of 3", { timeout: 10_000 });
			await expect(inesTally).toHaveText("2 of 3", { timeout: 10_000 });
			const two = await readTally(rae.page);
			expect(two).not.toBeNull();
			if (two) expect(isGold(two.color)).toBe(false);
			await expect(raeTally).toHaveText("3 of 3", { timeout: 10_000 });
			await expect(inesTally).toHaveText("3 of 3", { timeout: 10_000 });
			const three = await readTally(rae.page);
			const threePlayer = await readTally(ines.page);
			expect(three).not.toBeNull();
			expect(threePlayer).not.toBeNull();
			if (three) expect(isGold(three.color)).toBe(true);
			if (threePlayer) expect(isGold(threePlayer.color)).toBe(true);

			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveText(
					"3 votes · on the block",
					{ timeout: 15_000 },
				);
			}

			const log = await readMotionLog(rae.page);
			expect(log.steps.length).toBeGreaterThanOrEqual(4);
			expect(log.handReplaced).toBe(false);
			expect(log.handAnimations.length).toBeGreaterThanOrEqual(4);
			const easeOut =
				/(ease-out|cubic-bezier\(\s*0\s*,\s*0\s*,\s*0?\.58\s*,\s*1\s*\)|cubic-bezier\(\s*0\s*,\s*0\s*,\s*1\s*,\s*1\s*\))/;
			for (const animation of log.handAnimations) {
				expect(animation.duration).toBeGreaterThanOrEqual(100);
				expect(animation.duration).toBeLessThanOrEqual(250);
				expect(animation.easing).toMatch(easeOut);
			}
			const distinctAngles = new Set(
				log.angles.map((angle) => Math.round(angle * 2) / 2),
			);
			expect(distinctAngles.size).toBeGreaterThan(log.steps.length + 1);

			const lockedPulses = log.markerAnimations.filter(
				(animation) =>
					animation.testid === "seat-vote-count" ||
					animation.testid === "seat-vote-x",
			);
			for (let seat = 1; seat <= 5; seat += 1) {
				const pulses = lockedPulses.filter(
					(animation) => animation.seat === seat,
				);
				expect(pulses.length, `seat ${seat} lock pulse`).toBeGreaterThanOrEqual(1);
				expect(pulses.length, `seat ${seat} lock pulse once`).toBeLessThanOrEqual(2);
				for (const pulse of pulses) {
					expect(pulse.duration).toBeGreaterThanOrEqual(80);
					expect(pulse.duration).toBeLessThanOrEqual(600);
				}
			}
			expect(lockedPulses.some((pulse) => pulse.testid === "seat-vote-count")).toBe(true);
			expect(lockedPulses.some((pulse) => pulse.testid === "seat-vote-x")).toBe(true);

			expect(log.arcStyle, "gold outline style").not.toBeNull();
			if (log.arcStyle) {
				expect(isGold(log.arcStyle.stroke), "gold outline colour").toBe(true);
				expect(log.arcStyle.strokeWidth, "outline weight").toBeGreaterThan(0);
				expect(log.arcStyle.strokeWidth, "no separate band").toBeLessThanOrEqual(
					2.5,
				);
				expect(
					goldStrokeAlpha(log.arcStyle),
					"gold outline visibility",
				).toBeGreaterThan(0.6);
			}
			const arcSamples = log.arcSamples;
			expect(arcSamples.length).toBeGreaterThanOrEqual(3);
			expect(arcSamples[arcSamples.length - 1]).toBeGreaterThan(
				arcSamples[0] ?? 0,
			);
			let rises = 0;
			for (let i = 1; i < arcSamples.length; i += 1) {
				if (arcSamples[i] > arcSamples[i - 1]) rises += 1;
			}
			expect(rises).toBeGreaterThanOrEqual(3);

			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test('Both end texts: "N votes · on the block" and "N votes · not enough"', async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const tokens = await apiPlayers(host, [
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const rae = await joinStorytellerPage(browser, host);
			contexts.push(rae.context);
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			contexts.push(ines.context);
			await setVotingSpeed(host, rae.page, 0.5);

			let panel = await openNomination(rae.page, 1, 2);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(1);
			await sendHand(host, tokens[3] ?? "");
			await expect(
				seatLocator(rae.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await expect(
				seatLocator(rae.page, 3).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveText(
					"2 votes · not enough",
					{ timeout: 15_000 },
				);
			}
			await rae.page.waitForTimeout(400);
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveText(
					"2 votes · not enough",
				);
			}
			await rae.page.getByTestId("vote-close").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveCount(0);
			}

			panel = await openNomination(rae.page, 1, 2);
			await ines.page.getByTestId("vote-hand-up").click();
			await expect
				.poll(() => ackedCommands(ines.capture, "nomination.hand").length)
				.toBe(2);
			await sendHand(host, tokens[3] ?? "");
			await sendHand(host, tokens[4] ?? "");
			for (const seat of [1, 3, 4]) {
				await expect(
					seatLocator(rae.page, seat).getByTestId("seat-vote-hand"),
				).toBeVisible();
			}
			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(2);
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveText(
					"3 votes · on the block",
					{ timeout: 15_000 },
				);
			}
			await rae.page.getByTestId("vote-close").click();
			await expect(rae.page.getByTestId("vote-card")).toHaveCount(0);
			for (const page of [rae.page, ines.page]) {
				await expect(page.getByTestId("vote-tally")).toHaveCount(0);
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("The circle outline turns gold only behind the gold hand", async ({
		browser,
	}) => {
		test.setTimeout(180_000);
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
			const rae = await joinStorytellerPage(browser, host);
			context = rae.context;
			const page = rae.page;
			await setVotingSpeed(host, page, 2.5);
			const panel = await openNomination(page, 1, 2);

			const before = await measureVoteOutline(page);
			expect(before.fraction, "no gold outline before the sweep").toBe(0);
			expect(isGold(before.ellipseBorder), "normal outline before sweep").toBe(
				false,
			);

			await panel.getByTestId("nomination-countdown").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.start").length)
				.toBe(1);
			await expect(page.getByTestId("nomination-countdown-display")).toBeVisible();
			const start = await measureVoteOutline(page);
			expect(start.fraction, "no gold outline at the start").toBe(0);
			expect(isGold(start.ellipseBorder), "normal outline at the start").toBe(
				false,
			);

			await expect(
				seatLocator(page, 3).getByTestId("seat-vote-x"),
			).toBeVisible({ timeout: 15_000 });
			await page.getByTestId("vote-pause").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.pause").length)
				.toBe(1);
			await expect(page.getByTestId("vote-pause")).toHaveText("Resume");
			await expect(page.getByTestId("clock-hand-long")).toHaveAttribute(
				"data-seat",
				"3",
			);

			const oneSeat = await measureVoteOutline(page);
			expect(oneSeat.present, "gold outline one seat in").toBe(true);
			expect(oneSeat.fraction, "not a full ring one seat in").toBeLessThan(
				0.5,
			);
			expect(
				angleDifference(oneSeat.startAngle, 72),
				`starts at the hand's starting seat (${oneSeat.startAngle})`,
			).toBeLessThanOrEqual(2);
			expect(
				angleDifference(oneSeat.endAngle, 144),
				`ends at the hand (${oneSeat.endAngle})`,
			).toBeLessThanOrEqual(2);
			expect(
				angleDifference(oneSeat.midAngle, 108),
				`follows the clockwise side (${oneSeat.midAngle})`,
			).toBeLessThanOrEqual(2);
			if (oneSeat.startAngle !== null && oneSeat.endAngle !== null) {
				const span = (oneSeat.endAngle - oneSeat.startAngle + 360) % 360;
				expect(span, `covers one seat (${span})`).toBeGreaterThan(70);
				expect(span, `covers one seat (${span})`).toBeLessThan(74);
			}
			expect(oneSeat.onRing, "gold follows the circle outline").toBe(true);
			expect(isGold(oneSeat.stroke), "outline turns gold").toBe(true);
			expect(oneSeat.strokeWidth).toBeGreaterThan(0);
			expect(
				oneSeat.strokeWidth,
				"outline weight, not a separate band",
			).toBeLessThanOrEqual(2.5);
			expect(
				goldStrokeAlpha(oneSeat),
				"gold outline visibility",
			).toBeGreaterThan(0.6);
			expect(isGold(oneSeat.ellipseBorder), "normal outline stays normal").toBe(
				false,
			);

			await page.getByTestId("vote-pause").click();
			await expect
				.poll(() => ackedCommands(rae.capture, "nomination.pause").length)
				.toBe(2);
			await expect(page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 25_000,
			});

			const complete = await measureVoteOutline(page);
			expect(complete.present, "gold outline at the end").toBe(true);
			expect(complete.fraction).toBeGreaterThan(0.97);
			expect(complete.fraction).toBeLessThan(1.03);
			expect(complete.onRing, "full gold outline follows the circle").toBe(
				true,
			);
			expect(isGold(complete.stroke)).toBe(true);

			await page.getByTestId("vote-close").click();
			await expect(page.getByTestId("nomination-clock")).toHaveCount(0);
			const after = await measureVoteOutline(page);
			expect(after.fraction, "normal outline after close").toBe(0);
			expect(isGold(after.ellipseBorder)).toBe(false);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("Seat tiles, tokens and name labels sit above the circle outline at 5 and 20 seats, day and night", async ({
		browser,
	}) => {
		test.setTimeout(300_000);
		const failures: string[] = [];
		for (const seats of [5, 20]) {
			const host = await startHost({ name: "Thornfield", seats });
			let context: BrowserContext | null = null;
			try {
				await seededTable(host, [
					["Ines", 1],
					["Priya", 2],
					["Teo", 3],
				]);
				const rae = await joinStorytellerPage(browser, host);
				context = rae.context;
				const page = rae.page;
				await ensureGameStarted(page);
				await assignCharacterOnBoard(page, 1, "hero");
				await assignCharacterOnBoard(page, 2, "cook");
				await expect(
					seatLocator(page, 1).locator(".seat-token").first(),
				).toBeVisible();
				await expect(
					seatLocator(page, 2).locator(".seat-token").first(),
				).toBeVisible();
				for (const phase of ["day", "night"] as const) {
					try {
						if (phase === "night") {
							await sendTableCommand(host, page, "phase.set", {
								phase: "night",
							});
							await expect(page.getByTestId("board")).toHaveAttribute(
								"data-phase",
								"night",
							);
						}
						await setVotingSpeed(host, page, 0.25);
						await sendTableCommand(host, page, "nomination.open", {
							nominatorSeat: 1,
							nomineeSeat: 2,
						});
						await expect(page.getByTestId("nomination-clock")).toBeVisible();
						await sendTableCommand(host, page, "nomination.start");
						await expect(page.getByTestId("vote-mark")).toBeEnabled({
							timeout: 40_000,
						});
						const outline = await measureVoteOutline(page);
						expect(
							outline.fraction,
							`${seats} seats ${phase}: full gold outline`,
						).toBeGreaterThan(0.97);
						const report = await inspectOutlineStacking(page);
						expect(report.error, `${seats} seats ${phase}`).toBeNull();
						expect(
							report.ringHits,
							`${seats} seats ${phase}: outline sampled`,
						).toBeGreaterThan(0);
						expect(
							report.violations,
							`${seats} seats ${phase}: outline above a seat element`,
						).toEqual([]);
						expect(
							report.tileHits,
							`${seats} seats ${phase}: tile hits (${report.tileHits})`,
						).toBe(seats);
						expect(
							report.totalTokens,
							`${seats} seats ${phase}: tokens present`,
						).toBeGreaterThan(0);
						expect(
							report.totalNameplates,
							`${seats} seats ${phase}: name labels present`,
						).toBeGreaterThan(0);
						await page.getByTestId("vote-close").click();
						await expect(page.getByTestId("nomination-clock")).toHaveCount(0);
					} catch (error) {
						failures.push(
							`${seats} seats ${phase}: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
				}
			} finally {
				await context?.close();
				await host.stop();
			}
		}
		expect(failures).toEqual([]);
	});

	test("Reduced motion removes the animations", async ({ browser }) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const tokens = await apiPlayers(host, [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStorytellerWithOptions(browser, host, {
				reducedMotion: "reduce",
			});
			context = st.context;
			const page = st.page;
			await setVotingSpeed(host, page, 0.5);
			const panel = await openNomination(page, 1, 2);
			await sendHand(host, tokens[3] ?? "");
			await expect(
				seatLocator(page, 3).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await panel.getByTestId("nomination-countdown").click();
			await expect(page.getByTestId("vote-card")).toBeVisible();
			await startMotionWatcher(page);
			await expect(page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 20_000,
			});
			const log = await readMotionLog(page);
			expect(log.steps.length).toBeGreaterThanOrEqual(4);
			expect(log.handAnimations).toEqual([]);
			expect(log.markerAnimations).toEqual([]);
			expect(log.arcStyle, "progress arc still shown").not.toBeNull();
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("The sound toggle silences the tones", async ({ browser }) => {
		test.setTimeout(120_000);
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
			const st = await joinStorytellerWithOptions(browser, host, {
				initScript: installVoteSoundSpy,
			});
			context = st.context;
			const page = st.page;
			await page.keyboard.press("q");
			const settings = page.getByTestId("settings-panel");
			await expect(settings).toBeVisible();
			await expect(settings).toContainText("Vote sounds");
			const toggle = page.getByLabel("Vote sounds");
			await expect(toggle).toBeVisible();
			await expect(toggle).toBeChecked();
			await page.keyboard.press("Escape");
			await expect(settings).toBeHidden();

			await setVotingSpeed(host, page, 0.25);
			let panel = await openNomination(page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect(page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 20_000,
			});
			const onEvents = await readVoteSounds(page);
			expect(onEvents.length).toBeGreaterThanOrEqual(6);
			const counts = new Map<number, number>();
			for (const event of onEvents) {
				const key = Math.round(event.freq);
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
			expect(sorted[0]?.[1] ?? 0).toBeGreaterThanOrEqual(5);
			expect(sorted.length).toBeGreaterThanOrEqual(2);
			expect(
				Math.round(onEvents[onEvents.length - 1]?.freq ?? 0),
			).not.toBe(sorted[0]?.[0]);

			await page.getByTestId("vote-close").click();
			await expect(page.getByTestId("vote-card")).toHaveCount(0);
			await page.keyboard.press("q");
			await expect(settings).toBeVisible();
			await page.getByLabel("Vote sounds").uncheck();
			await expect(page.getByLabel("Vote sounds")).not.toBeChecked();
			await page.keyboard.press("Escape");
			await expect(settings).toBeHidden();
			await page.evaluate(() => {
				(window as unknown as { __voteSound?: unknown[] }).__voteSound = [];
			});
			panel = await openNomination(page, 1, 2);
			await panel.getByTestId("nomination-countdown").click();
			await expect(page.getByTestId("vote-mark")).toBeEnabled({
				timeout: 20_000,
			});
			expect(await readVoteSounds(page)).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});
});

test("PT2: each clock hand aims at its seat's actual centre at 1920x600, 1440x900 and 900x1000", async ({
	browser,
}) => {
	test.setTimeout(120_000);
	const host = await startHost({ name: "Thornfield", seats: 7 });
	const names = ["Ines", "Priya", "Teo", "Bram", "Juno", "Odile", "Cato"];
	await seededTable(
		host,
		names.map((name, index) => [name, index + 1] as [string, number]),
	);
	const failures: string[] = [];
	const st = await joinStorytellerPage(browser, host);
	try {
		st.page.setDefaultTimeout(10_000);
		await expect(st.page.getByTestId("seat")).toHaveCount(7);
		for (const viewport of [
			{ width: 1920, height: 600 },
			{ width: 1440, height: 900 },
			{ width: 900, height: 1000 },
		]) {
			await st.page.setViewportSize(viewport);
			const label = `${viewport.width}x${viewport.height}`;
			for (let nominee = 1; nominee <= 7; nominee += 1) {
				const panel = await openNomination(st.page, 1, nominee);
				await expect(st.page.getByTestId("clock-hand-long")).toHaveAttribute(
					"data-seat",
					String(nominee),
				);
				const result = await st.page.evaluate(() => {
					const report = (kind: "short" | "long") => {
						const hand = document.querySelector<HTMLElement>(
							`[data-testid="clock-hand-${kind}"]`,
						);
						const seatNumber = Number(hand?.dataset.seat);
						const tile = document.querySelector<HTMLElement>(
							`[data-testid="seat"][data-seat="${seatNumber}"] [data-testid="seat-tile"]`,
						);
						if (!hand || !tile) return null;
						const matrix = new DOMMatrix(getComputedStyle(hand).transform);
						const rotation =
							(Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
						// The hand turns about its transform-origin (the middle of
						// its bottom edge), read from its layout box so the
						// rotation itself does not move it.
						const parent = (hand.offsetParent ?? hand).getBoundingClientRect();
						const pivot = {
							x: parent.x + hand.offsetLeft + hand.offsetWidth / 2,
							y: parent.y + hand.offsetTop + hand.offsetHeight,
						};
						const tileBox = tile.getBoundingClientRect();
						const dx = tileBox.x + tileBox.width / 2 - pivot.x;
						const dy = tileBox.y + tileBox.height / 2 - pivot.y;
						const aimed = (Math.atan2(dx, -dy) * 180) / Math.PI;
						const difference = Math.abs(
							((rotation - aimed + 540) % 360) - 180,
						);
						return { seatNumber, rotation, aimed, difference };
					};
					return { short: report("short"), long: report("long") };
				});
				for (const kind of ["short", "long"] as const) {
					const hand = result?.[kind];
					expect(hand, `${label} ${kind} hand`).not.toBeNull();
					if (!hand) continue;
					if (hand.difference > 3) {
						failures.push(
							`${label} ${kind} hand seat ${hand.seatNumber}: rotation ${hand.rotation.toFixed(1)} aimed ${hand.aimed.toFixed(1)}`,
						);
					}
				}
				await panel.getByTestId("nomination-close").click();
				await expect(panel).toHaveCount(0);
			}
		}
	} finally {
		await st.context.close();
	}
	await host.stop();
	expect(failures).toEqual([]);
});
