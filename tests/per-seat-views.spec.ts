import { execFileSync } from "node:child_process";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";

type CharacterSpec = {
	id: string;
	name: string;
	type: "innocent" | "stranger" | "henchman" | "boss-monster";
};

const FIVE_PLAYERS = [
	{
		name: "Ines",
		character: {
			id: "laundry-attendant",
			name: "Laundry Attendant",
			type: "innocent",
		},
	},
	{
		name: "Teo",
		character: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
	},
	{
		name: "Juno",
		character: { id: "detective", name: "Detective", type: "innocent" },
	},
	{
		name: "Bram",
		character: { id: "toxin-mixer", name: "Toxin Mixer", type: "henchman" },
	},
	{
		name: "Odile",
		character: { id: "devil", name: "Devil", type: "boss-monster" },
	},
] as const satisfies readonly { name: string; character: CharacterSpec }[];

const ALCOHOLIC: CharacterSpec = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "stranger",
};

const ALTRUIST: CharacterSpec = {
	id: "altruist",
	name: "Altruist",
	type: "innocent",
};

type TrafficCapture = {
	wsFrames: string[];
	apiBodies: string[];
	errors: string[];
};

function attachCapture(page: Page): TrafficCapture {
	const capture: TrafficCapture = { wsFrames: [], apiBodies: [], errors: [] };
	page.on("pageerror", (err) => capture.errors.push(err.message));
	page.on("console", (msg) => {
		if (msg.type() === "error") capture.errors.push(msg.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framereceived", (frame) => {
			capture.wsFrames.push(String(frame.payload));
		});
	});
	page.on("response", (res) => {
		if (!res.url().includes("/api/")) return;
		void res
			.text()
			.then((body) => {
				capture.apiBodies.push(body);
			})
			.catch(() => {
				// Ignore responses whose body is unavailable (e.g. closed streams).
			});
	});
	return capture;
}

// The script reference is public to every role (Characters and Night order tabs).
function withoutScriptReference(bodies: string[]): string {
	return bodies
		.filter((body) => {
			try {
				const parsed = JSON.parse(body) as {
					characters?: Array<{ ability?: unknown }>;
				};
				return !(
					Array.isArray(parsed.characters) &&
					parsed.characters.some(
						(character) => typeof character.ability === "string",
					)
				);
			} catch {
				return true;
			}
		})
		.join("\n");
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

async function assignCharacter(
	host: RunningHost,
	token: string,
	seatNumber: number,
	character: CharacterSpec | null,
	shownCharacter?: CharacterSpec | null,
): Promise<Response> {
	return fetch(`${host.url}/api/tables/${host.tableId}/seats/character`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			seatNumber,
			character,
			...(shownCharacter !== undefined ? { shownCharacter } : {}),
		}),
	});
}

function decodeTokenPayload(token: string): { seatId?: string; role?: string } {
	try {
		const encoded = token.split(".")[0] ?? "";
		return JSON.parse(
			Buffer.from(encoded, "base64url").toString("utf8"),
		) as { seatId?: string; role?: string };
	} catch {
		return {};
	}
}

async function runWsCommand(
	page: Page,
	host: RunningHost,
	token: string,
	command: {
		command: string;
		payload?: Record<string, unknown>;
		clientMessageId: string;
	},
): Promise<Record<string, unknown>[]> {
	return page.evaluate(
		async ({ tableId, token, command }) => {
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(
				`${proto}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`,
			);
			const received: Record<string, unknown>[] = [];
			return await new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("WebSocket command timed out"));
				}, 5000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ type: "auth", token }));
				});
				ws.addEventListener("message", (event) => {
					const message = JSON.parse(String(event.data)) as Record<
						string,
						unknown
					>;
					received.push(message);
					if (message.type === "welcome") {
						ws.send(JSON.stringify({ type: "command", ...command }));
					} else if (
						(message.type === "ack" || message.type === "reject") &&
						message.clientMessageId === command.clientMessageId
					) {
						clearTimeout(timer);
						ws.close();
						resolve(received);
					}
				});
				ws.addEventListener("error", () => {
					clearTimeout(timer);
					reject(new Error("WebSocket command failed"));
				});
			});
		},
		{ tableId: host.tableId, token, command },
	);
}

test.describe("M1a.3 per-seat views and leak check", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("leak check: 5 seated players each receive no token data over WebSocket and HTTP while storyteller sees all and spectator sees none", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			// Storyteller context
			const stContext = await browser.newContext({
				viewport: { width: 1280, height: 800 },
			});
			contexts.push(stContext);
			const stPage = await stContext.newPage();
			const stCapture = attachCapture(stPage);

			await stPage.goto(host.hostUrl);
			await stPage.getByLabel(/display name/i).fill("Rae");
			await stPage
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(stPage.getByTestId("join-screen")).toBeHidden();
			const stToken = await readStoredToken(stPage);

			// 5 seated player contexts
			const playerPages: Array<{
				name: string;
				seatNumber: number;
				character: CharacterSpec;
				page: Page;
				capture: TrafficCapture;
				token: string;
			}> = [];

			for (let i = 0; i < FIVE_PLAYERS.length; i += 1) {
				const spec = FIVE_PLAYERS[i];
				const seatNumber = i + 1;
				const ctx = await browser.newContext({
					viewport: { width: 1280, height: 800 },
				});
				contexts.push(ctx);
				const page = await ctx.newPage();
				const capture = attachCapture(page);

				await page.goto(host.joinUrl);
				await page.getByLabel(/display name/i).fill(spec.name);
				await page.getByRole("button", { name: /^join$/i }).click();
				await expect(page.getByTestId("join-screen")).toBeHidden();

				const seat = page.locator(
					`[data-testid="seat"][data-seat="${seatNumber}"]`,
				);
				await seat.getByRole("button").click();
				await expect(seat).toHaveAttribute("data-occupied", "true");
				await expect(seat).toContainText(spec.name);

				const token = await readStoredToken(page);
				playerPages.push({
					name: spec.name,
					seatNumber,
					character: spec.character,
					page,
					capture,
					token,
				});
			}

			// Spectator context
			const specContext = await browser.newContext({
				viewport: { width: 1280, height: 800 },
			});
			contexts.push(specContext);
			const specPage = await specContext.newPage();
			const specCapture = attachCapture(specPage);

			await specPage.goto(host.joinUrl);
			await specPage.getByLabel(/display name/i).fill("Sora");
			await specPage
				.getByRole("button", { name: /watch as spectator/i })
				.click();
			await expect(specPage.getByTestId("join-screen")).toBeHidden();

			// Storyteller assigns a distinct character to each of the 5 seats
			// through the command list, so command acks and broadcasts are on the wire.
			for (const player of playerPages) {
				const frames = await runWsCommand(stPage, host, stToken, {
					command: "character.assign",
					payload: {
						seatNumber: player.seatNumber,
						character: player.character,
					},
					clientMessageId: `assign-${player.seatNumber}`,
				});
				expect(
					frames.some(
						(message) =>
							message.type === "ack" &&
							message.clientMessageId === `assign-${player.seatNumber}`,
					),
				).toBe(true);
			}

			// Storyteller sees ALL 5 characters rendered live
			for (const player of playerPages) {
				const seat = stPage.locator(
					`[data-testid="seat"][data-seat="${player.seatNumber}"]`,
				);
				await expect(seat).toContainText(player.character.name);
			}

			// None of the 5 players sees any token data yet on the board
			for (const player of playerPages) {
				const pageText = await player.page.getByTestId("board").innerText();
				for (const entry of playerPages) {
					expect(pageText).not.toContain(entry.character.name);
					expect(pageText).not.toContain(entry.character.id);
				}
				expect(pageText).not.toContain("officialToken");
				expect(pageText).not.toContain("shownCharacter");
			}

			// Reloading seat 1 still receives and renders no token data
			const reloadedPlayer = playerPages[0];
			await reloadedPlayer.page.reload();
			await expect(
				reloadedPlayer.page.locator('[data-testid="seat"][data-seat="1"]'),
			).toBeVisible();
			expect(
				await reloadedPlayer.page.getByTestId("board").innerText(),
			).not.toContain(reloadedPlayer.character.name);

			// Players trying a storyteller command directly are rejected with no state change
			for (const player of playerPages) {
				const frames = await runWsCommand(player.page, host, player.token, {
					command: "character.assign",
					payload: {
						seatNumber: player.seatNumber === 1 ? 2 : 1,
						character: ALCOHOLIC,
						shownCharacter: ALTRUIST,
					},
					clientMessageId: `forbidden-${player.seatNumber}`,
				});
				const reject = frames.find(
					(message) =>
						message.type === "reject" &&
						message.clientMessageId === `forbidden-${player.seatNumber}`,
				);
				expect(reject).toBeDefined();
				expect(reject?.code).toBe("FORBIDDEN");
				expect(frames.some((message) => message.type === "ack")).toBe(false);
			}

			const stSeatId = decodeTokenPayload(stToken).seatId;
			expect(stSeatId).toBeTruthy();

			// Wire-level leak check across ALL recorded WebSocket frames and API responses
			for (const player of playerPages) {
				expect(
					player.capture.wsFrames.length,
					`${player.name} should receive WebSocket messages`,
				).toBeGreaterThan(0);

				const allWs = player.capture.wsFrames.join("\n");
				const allWire = [
					allWs,
					withoutScriptReference(player.capture.apiBodies),
				].join("\n");

				expect(allWire).not.toContain(stToken);
				expect(allWire).not.toContain(stSeatId);
				expect(allWire).not.toContain('"character"');
				expect(allWire).not.toContain("officialToken");
				expect(allWire).not.toContain("shownCharacter");
				expect(allWire).not.toContain(ALCOHOLIC.name);
				expect(allWire).not.toContain(ALCOHOLIC.id);
				expect(allWire).not.toContain(ALTRUIST.name);
				expect(allWire).not.toContain(ALTRUIST.id);

				for (const other of playerPages) {
					expect(
						allWire,
						`${player.name} leaked ${other.character.name}`,
					).not.toContain(other.character.name);
					expect(
						allWire,
						`${player.name} leaked ${other.character.id}`,
					).not.toContain(other.character.id);
					if (other.seatNumber === player.seatNumber) continue;
					expect(
						allWire,
						`${player.name} leaked ${other.name}'s auth token`,
					).not.toContain(other.token);
					const otherSeatId = decodeTokenPayload(other.token).seatId;
					expect(otherSeatId).toBeTruthy();
					expect(
						allWire,
						`${player.name} leaked ${other.name}'s seat id`,
					).not.toContain(otherSeatId);
				}
				expect(player.capture.errors).toEqual([]);
			}

			// Spectator never receives or renders ANY character token
			expect(specCapture.wsFrames.length).toBeGreaterThan(0);
			const specWire = [
				...specCapture.wsFrames,
				withoutScriptReference(specCapture.apiBodies),
			].join("\n");
			const specText = await specPage.getByTestId("board").innerText();
			expect(specWire).not.toContain(stSeatId);
			expect(specWire).not.toContain("officialToken");
			expect(specWire).not.toContain("shownCharacter");
			for (const player of playerPages) {
				expect(specWire).not.toContain(player.character.name);
				expect(specWire).not.toContain(player.character.id);
				expect(specWire).not.toContain(player.token);
				expect(specText).not.toContain(player.character.name);
			}
			expect(specCapture.errors).toEqual([]);
			expect(stCapture.errors).toEqual([]);

			// Public unauthenticated endpoints never leak any character tokens
			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const res = await fetch(endpoint);
				expect(res.status).toBe(200);
				const raw = await res.text();
				for (const player of playerPages) {
					expect(raw).not.toContain(player.character.name);
					expect(raw).not.toContain(player.character.id);
				}
			}

			// Unauthenticated WebSocket connection receives no table or character data
			const wsUrl = host.url.replace(/^http/, "ws");
			const unauthResult = await new Promise<{
				received: string[];
				closedCode: number;
			}>((resolveWs, rejectWs) => {
				const ws = new WebSocket(`${wsUrl}/api/tables/${host.tableId}/ws`);
				const received: string[] = [];
				const timer = setTimeout(() => {
					ws.close();
					rejectWs(new Error("Unauthenticated WebSocket did not close"));
				}, 5_000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ type: "auth", token: "bogus-token" }));
				});
				ws.addEventListener("message", (event) => {
					received.push(String(event.data));
				});
				ws.addEventListener("close", (event) => {
					clearTimeout(timer);
					resolveWs({ received, closedCode: event.code });
				});
				ws.addEventListener("error", () => {
					// Wait for close event.
				});
			});
			expect(unauthResult.received).toEqual([]);
			expect(unauthResult.closedCode).not.toBe(1000);
		} finally {
			for (const ctx of contexts) await ctx.close();
			await host.stop();
		}
	});

	test("disguised player receives no token data, never official, and cannot assign characters", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const stContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const playerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			const stPage = await stContext.newPage();
			const playerPage = await playerContext.newPage();
			const playerCapture = attachCapture(playerPage);

			await stPage.goto(host.hostUrl);
			await stPage.getByLabel(/display name/i).fill("Rae");
			await stPage
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(stPage.getByTestId("join-screen")).toBeHidden();
			const stToken = await readStoredToken(stPage);

			await playerPage.goto(host.joinUrl);
			await playerPage.getByLabel(/display name/i).fill("Ines");
			await playerPage.getByRole("button", { name: /^join$/i }).click();
			await expect(playerPage.getByTestId("join-screen")).toBeHidden();
			await playerPage
				.locator('[data-testid="seat"][data-seat="1"]')
				.getByRole("button")
				.click();
			await expect(
				playerPage.locator('[data-testid="seat"][data-seat="1"]'),
			).toHaveAttribute("data-occupied", "true");
			const playerToken = await readStoredToken(playerPage);

			// Player cannot assign characters via API or the command list
			const forbiddenRes = await assignCharacter(
				host,
				playerToken,
				1,
				ALTRUIST,
			);
			expect(forbiddenRes.status).toBe(403);
			const forbiddenCommand = await runWsCommand(
				playerPage,
				host,
				playerToken,
				{
					command: "character.assign",
					payload: {
						seatNumber: 1,
						character: ALCOHOLIC,
						shownCharacter: ALTRUIST,
					},
					clientMessageId: "player-assign",
				},
			);
			const reject = forbiddenCommand.find(
				(message) =>
					message.type === "reject" &&
					message.clientMessageId === "player-assign",
			);
			expect(reject).toBeDefined();
			expect(reject?.code).toBe("FORBIDDEN");
			expect(
				forbiddenCommand.some((message) => message.type === "ack"),
			).toBe(false);

			// Storyteller assigns Official: Alcoholic, Shown: Altruist to seat 1
			const okRes = await assignCharacter(host, stToken, 1, ALCOHOLIC, ALTRUIST);
			expect(okRes.status).toBe(200);

			// Player sees no tokens and NEVER receives Alcoholic or Altruist on the wire or DOM
			const playerSeat1 = playerPage.locator(
				'[data-testid="seat"][data-seat="1"]',
			);
			await expect(playerSeat1).not.toContainText(ALTRUIST.name);
			const playerText = await playerPage.getByTestId("board").innerText();
			expect(playerText).not.toContain(ALCOHOLIC.name);
			expect(playerText).not.toContain(ALTRUIST.name);

			const playerWire = [
				...playerCapture.wsFrames,
				withoutScriptReference(playerCapture.apiBodies),
			].join("\n");
			expect(playerWire).not.toContain(ALTRUIST.name);
			expect(playerWire).not.toContain(ALTRUIST.id);
			expect(playerWire).not.toContain(ALCOHOLIC.name);
			expect(playerWire).not.toContain(ALCOHOLIC.id);
			expect(playerWire).not.toContain('"character"');
			expect(playerWire).not.toContain("officialToken");
			expect(playerWire).not.toContain("shownCharacter");
			expect(playerWire).not.toContain(stToken);
			const stSeatId = decodeTokenPayload(stToken).seatId;
			expect(stSeatId).toBeTruthy();
			expect(playerWire).not.toContain(stSeatId);

			// Storyteller sees both the Official Alcoholic and Shown Altruist tokens on seat 1
			const stSeat1 = stPage.locator('[data-testid="seat"][data-seat="1"]');
			await expect(stSeat1).toContainText(ALCOHOLIC.name);
			await expect(stSeat1).toContainText(ALTRUIST.name);
			expect(playerCapture.errors).toEqual([]);
		} finally {
			await stContext.close();
			await playerContext.close();
			await host.stop();
		}
	});
});
