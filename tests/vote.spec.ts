import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	clickSeatTile,
	ensureGameStarted,
	seatLocator,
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
		role: "storyteller" | "player" | "spectator";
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

			// Ines raises and lowers with her own tile and Space, then raises with Hand up.
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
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
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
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

			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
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
				role: "spectator",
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
				maxDiffPixelRatio: 0.01,
			});
			await expect(rae.page).toHaveScreenshot("vote-mid-desktop.png", {
				animations: "disabled",
				maxDiffPixelRatio: 0.01,
			});
			await expect(ines.page).toHaveScreenshot("phone-vote-desktop.png", {
				animations: "disabled",
				maxDiffPixelRatio: 0.01,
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
				maxDiffPixelRatio: 0.01,
			});
			await expect(rae.page).toHaveScreenshot("vote-mid-phone.png", {
				animations: "disabled",
				maxDiffPixelRatio: 0.01,
			});
			await expect(ines.page).toHaveScreenshot("phone-vote-phone.png", {
				animations: "disabled",
				maxDiffPixelRatio: 0.01,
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
						flags: [
							...(Array.isArray(character.flags)
								? (character.flags as unknown[])
								: []),
							"secret-vote",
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
				role: "spectator",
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
