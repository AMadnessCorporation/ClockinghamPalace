import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type Browser,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";

const TOKEN_A = {
	id: "laundry-attendant",
	name: "Laundry Attendant",
	type: "innocent",
} as const;
const TOKEN_B = {
	id: "bookkeeper",
	name: "Bookkeeper",
	type: "innocent",
} as const;

type JsonMessage = Record<string, unknown> & { type?: string };

type JsonResponse = {
	status: number;
	body: Record<string, unknown>;
};

const STORYTELLER_COMMANDS: readonly {
	command: string;
	payload: Record<string, unknown>;
	httpPath: string;
	httpBody: Record<string, unknown>;
}[] = [
	{
		command: "seat.add",
		payload: {},
		httpPath: "seats/add",
		httpBody: {},
	},
	{
		command: "seat.remove",
		payload: { seatNumber: 6 },
		httpPath: "seats/remove",
		httpBody: { seatNumber: 6 },
	},
	{
		command: "character.assign",
		payload: {
			seatNumber: 1,
			character: TOKEN_A,
			shownCharacter: TOKEN_B,
		},
		httpPath: "seats/character",
		httpBody: {
			seatNumber: 1,
			character: TOKEN_A,
			shownCharacter: TOKEN_B,
		},
	},
	{
		command: "undo",
		payload: { seq: 0 },
		httpPath: "undo",
		httpBody: { seq: 0 },
	},
];

class TestSocket {
	private ws: WebSocket;
	readonly received: JsonMessage[] = [];
	private waiters = new Set<() => void>();

	private constructor(ws: WebSocket) {
		this.ws = ws;
		ws.addEventListener("message", (event) => {
			const data = (event as MessageEvent).data;
			if (typeof data === "string") {
				this.push(data);
				return;
			}
			if (data instanceof ArrayBuffer) {
				this.push(Buffer.from(data).toString("utf8"));
				return;
			}
			void (data as Blob).text().then((text) => this.push(text));
		});
	}

	private push(text: string): void {
		try {
			this.received.push(JSON.parse(text) as JsonMessage);
		} catch {
			this.received.push({ raw: text });
		}
		for (const waiter of [...this.waiters]) waiter();
	}

	static async connect(url: string, token: string): Promise<TestSocket> {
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
		const socket = new TestSocket(ws);
		socket.send({ type: "auth", token });
		await socket.waitFor((message) => message.type === "welcome");
		return socket;
	}

	send(message: Record<string, unknown>): void {
		this.ws.send(JSON.stringify(message));
	}

	async waitFor(
		predicate: (message: JsonMessage) => boolean,
		from = 0,
		timeoutMs = 5000,
	): Promise<JsonMessage> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			for (let i = from; i < this.received.length; i += 1) {
				if (predicate(this.received[i])) return this.received[i];
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				throw new Error(
					`Timed out waiting for WebSocket message. Received since ${from}: ${JSON.stringify(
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

	async ping(): Promise<void> {
		const from = this.received.length;
		this.send({ type: "ping" });
		await this.waitFor((message) => message.type === "pong", from);
	}

	close(): void {
		this.ws.close();
	}
}

type PageCapture = {
	sent: JsonMessage[];
	received: JsonMessage[];
	errors: string[];
};

function parseFrame(payload: unknown): JsonMessage {
	const text =
		typeof payload === "string"
			? payload
			: Buffer.from(payload as Uint8Array).toString("utf8");
	try {
		return JSON.parse(text) as JsonMessage;
	} catch {
		return { raw: text };
	}
}

function attachPageCapture(page: Page): PageCapture {
	const capture: PageCapture = { sent: [], received: [], errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framesent", (frame) => capture.sent.push(parseFrame(frame.payload)));
		ws.on("framereceived", (frame) =>
			capture.received.push(parseFrame(frame.payload)),
		);
	});
	return capture;
}

async function request(
	baseUrl: string,
	method: "GET" | "POST",
	path: string,
	options: { token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
	const headers: Record<string, string> = {};
	if (options.token) headers.Authorization = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(`${baseUrl}${path}`, {
		method,
		headers,
		body:
			options.body === undefined ? undefined : JSON.stringify(options.body),
	});
	const parsed = (await res.json()) as unknown;
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Unexpected response body from ${path}`);
	}
	return { status: res.status, body: parsed as Record<string, unknown> };
}

async function joinViaHttp(
	host: RunningHost,
	name: string,
	role: "storyteller" | "player" | "spectator",
): Promise<string> {
	const res = await request(host.url, "POST", `/api/tables/${host.tableId}/join`, {
		body: {
			name,
			role,
			...(role === "storyteller" ? { hostToken: host.hostToken } : {}),
		},
	});
	expect(res.status).toBe(200);
	return res.body.token as string;
}

async function readStoredToken(page: Page): Promise<string> {
	const token = await page.evaluate(() => {
		for (let i = 0; i < window.localStorage.length; i += 1) {
			const key = window.localStorage.key(i);
			if (!key?.startsWith("clockingham:")) continue;
			const raw = window.localStorage.getItem(key);
			if (!raw) continue;
			try {
				const parsed = JSON.parse(raw) as { token?: unknown };
				if (typeof parsed.token === "string" && parsed.token.length > 0) {
					return parsed.token;
				}
			} catch {
				// Ignore non-JSON values.
			}
		}
		return null;
	});
	expect(token).toBeTruthy();
	return token as string;
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
): Promise<{
	context: Awaited<ReturnType<Browser["newContext"]>>;
	page: Page;
	capture: PageCapture;
	token: string;
}> {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 800 },
	});
	const page = await context.newPage();
	const capture = attachPageCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture, token: await readStoredToken(page) };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
): Promise<{
	context: Awaited<ReturnType<Browser["newContext"]>>;
	page: Page;
	capture: PageCapture;
	token: string;
}> {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 800 },
	});
	const page = await context.newPage();
	const capture = attachPageCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture, token: await readStoredToken(page) };
}

function wsUrl(host: RunningHost): string {
	return `${host.url.replace(/^http/, "ws")}/api/tables/${host.tableId}/ws`;
}

function lastEventSeq(capture: PageCapture): number | null {
	for (let i = capture.received.length - 1; i >= 0; i -= 1) {
		const message = capture.received[i];
		if (message.type === "event" && typeof message.seq === "number") {
			return message.seq;
		}
	}
	return null;
}

function lastEventSeatCount(capture: PageCapture): number | null {
	for (let i = capture.received.length - 1; i >= 0; i -= 1) {
		const message = capture.received[i];
		if (message.type !== "event") continue;
		const view = message.view as { seatCount?: unknown } | undefined;
		if (typeof view?.seatCount === "number") return view.seatCount;
	}
	return null;
}

function lastEventView(capture: PageCapture): Record<string, unknown> | null {
	for (let i = capture.received.length - 1; i >= 0; i -= 1) {
		const message = capture.received[i];
		if (message.type === "event" && typeof message.view === "object") {
			return message.view as Record<string, unknown>;
		}
	}
	return null;
}

function sqliteEvents(dataDir: string): Array<{
	seq: number;
	type: string;
	payload: Record<string, unknown>;
}> {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
	try {
		const rows = db
			.prepare("SELECT seq, type, payload_json FROM events ORDER BY seq")
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			seq: Number(row.seq),
			type: String(row.type),
			payload: JSON.parse(String(row.payload_json)) as Record<
				string,
				unknown
			>,
		}));
	} finally {
		db.close();
	}
}

test.describe("M1a.2 command list", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("a player cannot run any storyteller command over HTTP or WebSocket", async () => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const sockets: TestSocket[] = [];
		try {
			const stToken = await joinViaHttp(host, "Rae", "storyteller");
			const playerToken = await joinViaHttp(host, "Ines", "player");
			const spectatorToken = await joinViaHttp(host, "Sora", "spectator");

			const stSocket = await TestSocket.connect(wsUrl(host), stToken);
			const playerSocket = await TestSocket.connect(wsUrl(host), playerToken);
			const spectatorSocket = await TestSocket.connect(
				wsUrl(host),
				spectatorToken,
			);
			sockets.push(stSocket, playerSocket, spectatorSocket);
			for (const socket of sockets) await socket.ping();

			const before = await request(
				host.url,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: stToken },
			);
			expect(before.status).toBe(200);
			const beforeView = before.body.table;
			expect((beforeView as { seatCount: number }).seatCount).toBe(6);

			for (const { command, payload } of STORYTELLER_COMMANDS) {
				for (const [role, socket] of [
					["player", playerSocket],
					["spectator", spectatorSocket],
				] as const) {
					const clientMessageId = `${role}-${command}`;
					const marks = sockets.map((s) => s.received.length);

					socket.send({
						type: "command",
						command,
						payload,
						clientMessageId,
					});
					const reject = await socket.waitFor(
						(message) =>
							(message.type === "reject" || message.type === "ack") &&
							message.clientMessageId === clientMessageId,
					);
					expect(reject.type).toBe("reject");
					expect(reject.code).toBe("FORBIDDEN");
					expect(
						socket.received.some(
							(message) =>
								message.type === "ack" &&
								message.clientMessageId === clientMessageId,
						),
					).toBe(false);

					for (const s of sockets) await s.ping();
					for (let i = 0; i < sockets.length; i += 1) {
						const events = sockets[i].received
							.slice(marks[i])
							.filter((message) => message.type === "event");
						expect(
							events,
							`${role} ${command} caused an event broadcast`,
						).toEqual([]);
					}
				}

				const route = STORYTELLER_COMMANDS.find(
					(entry) => entry.command === command,
				);
				if (!route) throw new Error(`missing route for ${command}`);
				for (const token of [playerToken, spectatorToken]) {
					const res = await request(
						host.url,
						"POST",
						`/api/tables/${host.tableId}/${route.httpPath}`,
						{ token, body: route.httpBody },
					);
					expect(res.status).toBe(403);
				}
				const anonymous = await request(
					host.url,
					"POST",
					`/api/tables/${host.tableId}/${route.httpPath}`,
					{ body: route.httpBody },
				);
				expect(anonymous.status).toBe(401);
			}

			const after = await request(
				host.url,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: stToken },
			);
			expect(after.body.table).toEqual(beforeView);

			// Unknown commands are rejected, not ignored or accepted.
			playerSocket.send({
				type: "command",
				command: "seat.explode",
				payload: {},
				clientMessageId: "unknown-1",
			});
			const unknown = await playerSocket.waitFor(
				(message) => message.clientMessageId === "unknown-1",
			);
			expect(unknown.type).toBe("reject");
			expect(unknown.code).toBe("UNKNOWN_COMMAND");

			// Storytellers cannot run player commands either.
			stSocket.send({
				type: "command",
				command: "seat.claim",
				payload: { seatNumber: 2 },
				clientMessageId: "st-claim",
			});
			const stClaim = await stSocket.waitFor(
				(message) => message.clientMessageId === "st-claim",
			);
			expect(stClaim.type).toBe("reject");
			expect(stClaim.code).toBe("FORBIDDEN");

			// A player command is accepted from a player and broadcasts the result.
			playerSocket.send({
				type: "command",
				command: "seat.claim",
				payload: { seatNumber: 2 },
				clientMessageId: "claim-1",
			});
			const ack = await playerSocket.waitFor(
				(message) =>
					message.type === "ack" && message.clientMessageId === "claim-1",
			);
			expect(ack.type).toBe("ack");
			const broadcast = await stSocket.waitFor((message) => {
				if (message.type !== "event") return false;
				const view = message.view as
					| { participants?: Array<{ name?: string; seatNumber?: unknown }> }
					| undefined;
				return Boolean(
					view?.participants?.some(
						(participant) =>
							participant.name === "Ines" && participant.seatNumber === 2,
					),
				);
			});
			expect(broadcast.type).toBe("event");
			const playerSession = await request(
				host.url,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: playerToken },
			);
			expect(playerSession.status).toBe(200);
			expect(
				(playerSession.body.session as { seatNumber: number }).seatNumber,
			).toBe(2);
		} finally {
			for (const socket of sockets) socket.close();
			await host.stop();
		}
	});

	test("two storytellers acting at once end in the same state on every screen", async ({
		browser,
	}) => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-commands-"));
		const host = await startHost({
			name: "Thornfield",
			seats: 6,
			extraArgs: ["--data-dir", dataDir],
		});
		const contexts: Array<Awaited<ReturnType<Browser["newContext"]>>> = [];
		const sockets: TestSocket[] = [];
		try {
			const rae = await joinStorytellerPage(browser, host, "Rae");
			contexts.push(rae.context);
			const wren = await joinStorytellerPage(browser, host, "Wren");
			contexts.push(wren.context);
			const ines = await joinPlayerPage(browser, host, "Ines");
			contexts.push(ines.context);

			// The player has no storyteller controls.
			await expect(
				ines.page.locator('[data-action="add-seat"]'),
			).toHaveCount(0);
			await expect(
				ines.page.locator('[data-action="remove-seat"]'),
			).toHaveCount(0);

			// Ines takes seat 1.
			await ines.page
				.locator('[data-testid="seat"][data-seat="1"]')
				.getByRole("button")
				.click();
			await expect(
				ines.page.locator('[data-testid="seat"][data-seat="1"]'),
			).toHaveAttribute("data-occupied", "true");

			// Both storytellers add a seat at the same time through the panel buttons.
			const raeSentMark = rae.capture.sent.length;
			const wrenSentMark = wren.capture.sent.length;
			await Promise.all([
				rae.page.locator('[data-action="add-seat"]').click(),
				wren.page.locator('[data-action="add-seat"]').click(),
			]);
			for (const page of [rae.page, wren.page, ines.page]) {
				await expect(page.locator('[data-testid="seat"]')).toHaveCount(8);
			}

			for (const [name, capture, mark] of [
				["Rae", rae.capture, raeSentMark],
				["Wren", wren.capture, wrenSentMark],
			] as const) {
				const command = capture.sent
					.slice(mark)
					.find(
						(message) =>
							message.type === "command" && message.command === "seat.add",
					);
				expect(
					command,
					`${name}'s Add seat button should send a command`,
				).toBeDefined();
				expect(typeof command?.clientMessageId).toBe("string");
				expect(String(command?.clientMessageId).length).toBeGreaterThan(0);
				expect(
					capture.received.some(
						(message) =>
							message.type === "ack" &&
							message.clientMessageId === command?.clientMessageId,
					),
				).toBe(true);
			}

			await expect
				.poll(() => lastEventSeatCount(rae.capture))
				.toBe(8);
			await expect
				.poll(() => lastEventSeatCount(wren.capture))
				.toBe(8);
			await expect
				.poll(() => lastEventSeatCount(ines.capture))
				.toBe(8);
			expect(lastEventSeq(rae.capture)).toBe(lastEventSeq(wren.capture));
			expect(lastEventSeq(rae.capture)).toBe(lastEventSeq(ines.capture));

			// The two storyteller screens show the same board.
			expect(await rae.page.getByTestId("board").innerText()).toBe(
				await wren.page.getByTestId("board").innerText(),
			);
			for (let seatNumber = 1; seatNumber <= 8; seatNumber += 1) {
				const occupied = await rae.page
					.locator(
						`[data-testid="seat"][data-seat="${seatNumber}"]`,
					)
					.getAttribute("data-occupied");
				expect(
					await wren.page
						.locator(
							`[data-testid="seat"][data-seat="${seatNumber}"]`,
						)
						.getAttribute("data-occupied"),
				).toBe(occupied);
				expect(
					await ines.page
						.locator(
							`[data-testid="seat"][data-seat="${seatNumber}"]`,
						)
						.getAttribute("data-occupied"),
				).toBe(occupied);
			}

			// Both storytellers act on the table at once through separate sockets.
			// The two commands have different results depending on which the host
			// receives first, so the log order decides where the token must end up.
			const raeSocket = await TestSocket.connect(wsUrl(host), rae.token);
			const wrenSocket = await TestSocket.connect(wsUrl(host), wren.token);
			sockets.push(raeSocket, wrenSocket);

			wrenSocket.send({
				type: "command",
				command: "character.assign",
				payload: { seatNumber: 4, character: TOKEN_A },
				clientMessageId: "wren-assign-4",
			});
			raeSocket.send({
				type: "command",
				command: "seat.remove",
				payload: { seatNumber: 2 },
				clientMessageId: "rae-remove-2",
			});
			const wrenAck = await wrenSocket.waitFor(
				(message) =>
					message.clientMessageId === "wren-assign-4" &&
					(message.type === "ack" || message.type === "reject"),
			);
			const raeAck = await raeSocket.waitFor(
				(message) =>
					message.clientMessageId === "rae-remove-2" &&
					(message.type === "ack" || message.type === "reject"),
			);
			expect(wrenAck.type).toBe("ack");
			expect(raeAck.type).toBe("ack");

			const events = sqliteEvents(dataDir);
			const assignEvent = events.find(
				(event) =>
					event.type === "character.assign" &&
					event.payload.seatNumber === 4,
			);
			const removeEvent = events.find(
				(event) =>
					event.type === "seat.remove" && event.payload.seatNumber === 2,
			);
			expect(assignEvent).toBeDefined();
			expect(removeEvent).toBeDefined();
			if (!assignEvent || !removeEvent) return;
			expect(assignEvent.seq).not.toBe(removeEvent.seq);
			const expectedTokenSeat =
				assignEvent.seq < removeEvent.seq ? 3 : 4;
			const otherSeat = expectedTokenSeat === 3 ? 4 : 3;

			for (const page of [rae.page, wren.page, ines.page]) {
				await expect(page.locator('[data-testid="seat"]')).toHaveCount(7);
			}
			for (const page of [rae.page, wren.page]) {
				await expect(
					page.locator(
						`[data-testid="seat"][data-seat="${expectedTokenSeat}"]`,
					),
				).toContainText(TOKEN_A.name);
				await expect(
					page.locator(`[data-testid="seat"][data-seat="${otherSeat}"]`),
				).not.toContainText(TOKEN_A.name);
			}
			// Players never see another seat's token.
			expect(await ines.page.getByTestId("board").innerText()).not.toContain(
				TOKEN_A.name,
			);

			await expect
				.poll(() => lastEventSeatCount(rae.capture))
				.toBe(7);
			await expect
				.poll(() => lastEventSeatCount(wren.capture))
				.toBe(7);
			await expect
				.poll(() => lastEventSeatCount(ines.capture))
				.toBe(7);
			expect(lastEventSeq(rae.capture)).toBe(lastEventSeq(wren.capture));
			expect(lastEventSeq(rae.capture)).toBe(lastEventSeq(ines.capture));

			const raeLast = lastEventView(rae.capture);
			const wrenLast = lastEventView(wren.capture);
			expect(raeLast).toEqual(wrenLast);

			const raeSession = await request(
				host.url,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: rae.token },
			);
			const wrenSession = await request(
				host.url,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: wren.token },
			);
			expect(raeSession.body.table).toEqual(wrenSession.body.table);
			const raeTable = raeSession.body.table as {
				seatCount: number;
				seats: Array<{ seatNumber: number; character?: { id?: string } }>;
			};
			expect(raeTable.seatCount).toBe(7);
			expect(
				raeTable.seats.find(
					(seat) => seat.seatNumber === expectedTokenSeat,
				)?.character?.id,
			).toBe(TOKEN_A.id);
			expect(
				raeTable.seats.find((seat) => seat.seatNumber === otherSeat)
					?.character,
			).toBeUndefined();

			expect(await rae.page.getByTestId("board").innerText()).toBe(
				await wren.page.getByTestId("board").innerText(),
			);
			expect(rae.capture.errors).toEqual([]);
			expect(wren.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});
});
