import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import { seatLocator } from "./helpers/ui.js";

// The fake microphone's beep randomly toggles speaking borders; pin them for the picture.
const STABLE_SPEAKING_STYLE =
	".storyteller-tile.speaking .storyteller-square { border-color: #8a7bd8 !important; } " +
	".seat-tile.occupied.speaking:not(.mine) { border-color: #3a2c52 !important; } " +
	".seat-tile.occupied.mine.speaking { border-color: #6ea8ff !important; }";

test.use({
	launchOptions: {
		args: [
			...launchArgs,
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

type CapturedTraffic = {
	sent: string[];
	received: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = { sent: [], received: [], errors: [] };
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framesent", (frame) => capture.sent.push(String(frame.payload)));
		ws.on("framereceived", (frame) =>
			capture.received.push(String(frame.payload)),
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

function messagesOfType(
	capture: CapturedTraffic,
	type: string,
): Array<Record<string, unknown>> {
	return capture.received
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === type,
		);
}

function sentMessagesOfType(
	capture: CapturedTraffic,
	type: string,
): Array<Record<string, unknown>> {
	return capture.sent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === type,
		);
}

function ackedCommands(
	capture: CapturedTraffic,
	name: string,
): Array<Record<string, unknown>> {
	const acks = new Set(
		capture.received
			.map(parseMessage)
			.filter((message) => message?.type === "ack" && message.ok === true)
			.map((message) => String(message?.clientMessageId)),
	);
	return capture.sent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command" &&
				message.command === name &&
				acks.has(String(message.clientMessageId)),
		);
}

function lastView(
	capture: CapturedTraffic,
): Record<string, unknown> | null {
	const frames = capture.received
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				(message?.type === "event" || message?.type === "welcome") &&
				typeof message.view === "object" &&
				message.view !== null,
		);
	const last = frames.at(-1);
	return last ? (last.view as Record<string, unknown>) : null;
}

function authTokenOf(capture: CapturedTraffic): string {
	const auth = sentMessagesOfType(capture, "auth")[0];
	if (typeof auth?.token !== "string") {
		throw new Error("No auth token captured");
	}
	return auth.token;
}

let wsCommandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCommandCounter += 1;
	const clientMessageId = `seed-${wsCommandCounter}`;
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
				typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8");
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
					reject(
						new Error(
							`WebSocket command ${command} rejected: ${String(message.code)} ${String(message.message)}`,
						),
					);
				}
			}
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error(`WebSocket command ${command} failed`));
		});
	});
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

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({
		viewport,
		permissions: ["microphone"],
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	await expect
		.poll(() => sentMessagesOfType(capture, "auth").length)
		.toBe(1);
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
	const context = await browser.newContext({
		viewport,
		permissions: ["microphone"],
	});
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
	await expect
		.poll(() => sentMessagesOfType(capture, "auth").length)
		.toBe(1);
	return { context, page, capture };
}

async function joinSpectatorPage(browser: Browser, host: RunningHost) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill("Sora");
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	await expect
		.poll(() => sentMessagesOfType(capture, "auth").length)
		.toBe(1);
	return { context, page, capture };
}

async function commsPeerConnected(page: Page): Promise<boolean> {
	return page.evaluate(async () => {
		const api = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<{
						peers?: Array<{ connectionState?: string }>;
					}>;
				};
			}
		).__clockinghamComms;
		if (!api) return false;
		const diag = await api.getDiagnostics();
		return (diag.peers ?? []).some(
			(peer) => peer.connectionState === "connected",
		);
	});
}

async function startGameAndReveal(
	host: RunningHost,
	token: string,
): Promise<void> {
	await wsCommand(host, token, "phase.set", { phase: "night" });
	await wsCommand(host, token, "phase.set", { phase: "day" });
	await wsCommand(host, token, "reveal.start", { countdownSeconds: 300 });
}

async function showResult(
	page: Page,
	mode: "w" | "button",
	winner: "good" | "evil",
): Promise<void> {
	if (mode === "w") {
		await page.keyboard.press("w");
	} else {
		await page.getByTestId("game-result-button").click();
	}
	const panel = page.getByTestId("game-result-panel");
	await expect(panel).toBeVisible();
	await panel
		.getByTestId(winner === "good" ? "victory-good" : "victory-evil")
		.click();
	await expect(panel).toHaveCount(0);
}

test.describe("M1e.3 victory reveal and New game", () => {
	test("W and the Game result button show Good Wins blue or Evil Wins red on every screen without naming the announcer, and dismiss", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let soraContext: BrowserContext | null = null;
		try {
			for (const [name, seat] of [
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seat);
			}
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const spectator = await joinSpectatorPage(browser, host);
			soraContext = spectator.context;

			// Storyteller only: the button is absent and W does nothing for players.
			await expect(st.page.getByTestId("game-result-button")).toHaveText(
				"Game result",
			);
			// New game only appears after the storyteller has shown the win result.
			await expect(st.page.getByTestId("new-game-button")).toHaveCount(0);
			const playerCommandMark = sentMessagesOfType(
				ines.capture,
				"command",
			).length;
			const spectatorCommandMark = sentMessagesOfType(
				spectator.capture,
				"command",
			).length;
			for (const page of [ines.page, spectator.page]) {
				await expect(page.getByTestId("game-result-button")).toHaveCount(0);
				await page.keyboard.press("w");
				await page.waitForTimeout(200);
				await expect(page.getByTestId("game-result-panel")).toHaveCount(0);
				await expect(page.getByTestId("victory-banner")).toHaveCount(0);
			}
			expect(
				sentMessagesOfType(ines.capture, "command").length,
			).toBe(playerCommandMark);
			expect(
				sentMessagesOfType(spectator.capture, "command").length,
			).toBe(spectatorCommandMark);

			// Victory is refused before a grimoire reveal has started.
			const noVictoryMark = sentMessagesOfType(st.capture, "command").filter(
				(message) => message.command === "victory.show",
			).length;
			await st.page.getByTestId("game-result-button").click();
			await expect(st.page.getByTestId("game-result-panel")).toHaveCount(0);
			await st.page.keyboard.press("w");
			await st.page.waitForTimeout(150);
			await expect(st.page.getByTestId("game-result-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("victory-banner")).toHaveCount(0);
			expect(
				sentMessagesOfType(st.capture, "command").filter(
					(message) => message.command === "victory.show",
				).length,
			).toBe(noVictoryMark);
			await startGameAndReveal(host, authTokenOf(st.capture));
			await expect(st.page.getByTestId("reveal-panel")).toBeVisible();

			// W opens the result chooser; Esc closes it.
			await st.page.keyboard.press("w");
			const panel = st.page.getByTestId("game-result-panel");
			await expect(panel).toBeVisible();
			await expect(panel.getByTestId("victory-good")).toHaveText("Good Wins");
			await expect(panel.getByTestId("victory-evil")).toHaveText("Evil Wins");
			await st.page.keyboard.press("Escape");
			await expect(panel).toHaveCount(0);
			await expect(st.page.getByTestId("victory-banner")).toHaveCount(0);
			// Escape also cancels the reveal countdown; wait for that before starting again.
			await expect(st.page.getByTestId("reveal-panel")).toHaveCount(0);
			await startGameAndReveal(host, authTokenOf(st.capture));
			await expect(st.page.getByTestId("reveal-panel")).toBeVisible();

			// W -> Good Wins: full-board blue banner on every screen.
			await showResult(st.page, "w", "good");
			for (const page of [st.page, ines.page, spectator.page]) {
				const banner = page.getByTestId("victory-banner");
				await expect(banner).toBeVisible();
				await expect(banner).toHaveAttribute("data-winner", "good");
				const title = page.getByTestId("victory-title");
				await expect(title).toHaveText("Good Wins");
				await expect(title).toHaveCSS("color", "rgb(110, 168, 255)");
				await expect(page.getByTestId("victory-announced-by")).toHaveCount(0);
				await expect(banner).not.toContainText("Rae");
				await expect(banner).not.toContainText("Announced by");
			}
			const { boardBox, bannerBox } = await st.page.evaluate(() => {
				const rect = (selector: string) => {
					const element = document.querySelector(selector);
					if (!element) return null;
					const box = element.getBoundingClientRect();
					return { x: box.x, y: box.y, width: box.width, height: box.height };
				};
				return {
					boardBox: rect('[data-testid="board"]'),
					bannerBox: rect('[data-testid="victory-banner"]'),
				};
			});
			expect(boardBox).toBeTruthy();
			expect(bannerBox).toBeTruthy();
			if (boardBox && bannerBox) {
				expect(bannerBox.x).toBeLessThanOrEqual(
					boardBox.x + boardBox.width * 0.05,
				);
				expect(bannerBox.x + bannerBox.width).toBeGreaterThanOrEqual(
					boardBox.x + boardBox.width * 0.95,
				);
				expect(bannerBox.width).toBeGreaterThanOrEqual(boardBox.width * 0.9);
			}

			await expect(st.page.getByTestId("new-game-button")).toBeVisible();
			// Dismiss from the banner for every screen.
			await expect(st.page.getByTestId("victory-dismiss")).toBeVisible();
			await st.page.getByTestId("victory-dismiss").click();
			for (const page of [st.page, ines.page, spectator.page]) {
				await expect(page.getByTestId("victory-banner")).toHaveCount(0);
			}
			await expect(st.page.getByTestId("new-game-button")).toBeVisible();

			// Game result button -> Evil Wins: red banner on every screen.
			await showResult(st.page, "button", "evil");
			for (const page of [st.page, ines.page, spectator.page]) {
				const banner = page.getByTestId("victory-banner");
				await expect(banner).toBeVisible();
				await expect(banner).toHaveAttribute("data-winner", "evil");
				const title = page.getByTestId("victory-title");
				await expect(title).toHaveText("Evil Wins");
				await expect(title).toHaveCSS("color", "rgb(255, 107, 122)");
				await expect(page.getByTestId("victory-announced-by")).toHaveCount(0);
				await expect(banner).not.toContainText("Rae");
				await expect(banner).not.toContainText("Announced by");
			}
			await st.page.getByTestId("victory-dismiss").click();
			for (const page of [st.page, ines.page, spectator.page]) {
				await expect(page.getByTestId("victory-banner")).toHaveCount(0);
			}

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(spectator.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await soraContext?.close();
			await host.stop();
		}
	});

	test("New game archives, resets every per-game state at a new game id, keeps seats and audio, broadcasts new_game and hot-swaps pack assets without reloading", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		try {
			for (const [name, seat] of [
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seat);
			}
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const ines = await joinPlayerPage(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayerPage(browser, host, "Teo", 2);
			teoContext = teo.context;
			const raeToken = authTokenOf(st.capture);

			// Mesh audio is up before the new game.
			await expect
				.poll(() => commsPeerConnected(ines.page), { timeout: 20_000 })
				.toBe(true);
			await expect
				.poll(() => commsPeerConnected(teo.page), { timeout: 20_000 })
				.toBe(true);

			await expect
				.poll(() => typeof lastView(st.capture)?.gameId)
				.toBe("string");
			const oldGameId = lastView(st.capture)?.gameId;
			expect(typeof oldGameId).toBe("string");
			const joinUrlBefore = await st.page
				.locator('[data-action="copy-link"]')
				.getAttribute("data-join-url");
			expect(joinUrlBefore).toBeTruthy();

			// Fill the old game with state that New game must clear.
			await wsCommand(host, raeToken, "character.assign", {
				seatNumber: 1,
				character: { id: "hero", name: "Hero", type: "townsfolk" },
			});
			await wsCommand(host, raeToken, "character.assign", {
				seatNumber: 2,
				character: {
					id: "clairvoyant",
					name: "Clairvoyant",
					type: "townsfolk",
				},
			});
			await wsCommand(host, raeToken, "reminder.add", {
				seatNumber: 1,
				reminder: { kind: "custom", text: "Checked" },
			});
			await wsCommand(host, raeToken, "shroud.set", {
				seatNumber: 2,
				shrouded: true,
				publish: true,
			});
			await wsCommand(host, raeToken, "timer.start", {
				durationSeconds: 300,
				title: "Discussion",
			});
			await wsCommand(host, raeToken, "phase.set", { phase: "night" });
			await wsCommand(host, raeToken, "seat.wake", { seatNumbers: [1] });
			await wsCommand(host, raeToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "good" }],
			});
			await wsCommand(host, raeToken, "pointing.open", {});
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toHaveText("Hero");
			await expect(
				seatLocator(st.page, 1).getByTestId("reminder-count-badge"),
			).toBeVisible();
			await expect(seatLocator(st.page, 2).getByTestId("shroud")).toBeVisible();
			await expect(st.page.getByTestId("timer-display")).toContainText(
				"Discussion",
			);
			await expect(
				seatLocator(st.page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await expect(st.page.getByTestId("pointing-panel")).toBeVisible();
			await expect(ines.page.getByTestId("player-night-card")).toBeVisible();
			await expect(ines.page.getByTestId("timer-display")).toBeVisible();
			await expect(seatLocator(ines.page, 2).getByTestId("shroud")).toBeVisible();
			await wsCommand(host, raeToken, "reveal.start", {
				countdownSeconds: 300,
			});
			await expect(st.page.getByTestId("reveal-panel")).toBeVisible();

			await showResult(st.page, "w", "good");
			for (const page of [st.page, ines.page, teo.page]) {
				await expect(page.getByTestId("victory-banner")).toBeVisible();
			}

			// Keep the board from reloading, and change the pack response so a hot-swap is visible.
			for (const page of [st.page, ines.page, teo.page]) {
				await page.evaluate(() => {
					(window as unknown as { __noReloadMarker?: string }).__noReloadMarker =
						"kept";
				});
			}
			await st.page.keyboard.press("5");
			const setup = st.page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			await expect(
				setup.getByTestId("setup-character").filter({ hasText: "Hero" }),
			).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(setup).toHaveCount(0);

			let swapPack = false;
			let charactersRequests = 0;
			await st.context.route(
				`**/api/tables/${host.tableId}/characters`,
				async (route) => {
					charactersRequests += 1;
					const response = await route.fetch();
					const body = (await response.json()) as {
						characters?: Array<{ name?: string }>;
					};
					if (swapPack && Array.isArray(body.characters)) {
						body.characters = body.characters.map((character, index) =>
							index === 0
								? { ...character, name: "Reloaded Character" }
								: character,
						);
					}
					await route.fulfill({ response, json: body });
				},
			);

			await st.page.getByTestId("new-game-button").click();
			const dialog = st.page.getByTestId("new-game-dialog");
			await expect(dialog).toBeVisible();
			const packSelect = dialog.getByTestId("new-game-pack");
			await expect(packSelect).toHaveValue("issues-arising");
			await expect(
				packSelect.locator('option[value="issues-arising"]'),
			).toHaveText("Issues Arising");
			expect(charactersRequests).toBe(0);
			swapPack = true;
			await dialog.getByTestId("confirm-new-game").click();
			await expect(dialog).toHaveCount(0);

			// Clients receive new_game with the pack id and manifest hash.
			for (const capture of [
				st.capture,
				ines.capture,
				teo.capture,
			]) {
				await expect
					.poll(() => messagesOfType(capture, "new_game").length)
					.toBeGreaterThan(0);
			}
			const newGame = messagesOfType(st.capture, "new_game")[0];
			const playerNewGame = messagesOfType(ines.capture, "new_game")[0];
			const otherNewGame = messagesOfType(teo.capture, "new_game")[0];
			expect(newGame).toBeTruthy();
			expect(playerNewGame).toBeTruthy();
			expect(otherNewGame).toBeTruthy();
			const newGameId = newGame?.gameId;
			expect(typeof newGameId).toBe("string");
			expect(newGameId).not.toBe(oldGameId);
			expect(newGame?.packId).toBe("issues-arising");
			expect(String(newGame?.manifestHash)).toMatch(/^[0-9a-f]{64}$/);
			expect(playerNewGame?.gameId).toBe(newGameId);
			expect(playerNewGame?.packId).toBe("issues-arising");
			expect(playerNewGame?.manifestHash).toBe(newGame?.manifestHash);
			expect(otherNewGame?.gameId).toBe(newGameId);
			expect(otherNewGame?.packId).toBe("issues-arising");
			expect(otherNewGame?.manifestHash).toBe(newGame?.manifestHash);
			await expect
				.poll(() => lastView(st.capture)?.gameId)
				.toBe(newGameId);
			await expect
				.poll(() => lastView(ines.capture)?.gameId)
				.toBe(newGameId);
			expect(ackedCommands(st.capture, "game.new")).toMatchObject([
				{ payload: { packId: "issues-arising" } },
			]);

			// Every reset surface is clear on every screen.
			await expect(st.page.getByTestId("new-game-button")).toHaveCount(0);
			await expect(st.page.getByTestId("token-official")).toHaveCount(0);
			await expect(st.page.getByTestId("reminder-count-badge")).toHaveCount(0);
			await expect(st.page.getByTestId("shroud")).toHaveCount(0);
			await expect(st.page.getByTestId("timer-display")).toHaveCount(0);
			await expect(st.page.getByTestId("awake-eye")).toHaveCount(0);
			await expect(st.page.getByTestId("pointing-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("victory-banner")).toHaveCount(0);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			for (const [page, name, seat] of [
				[ines.page, "Ines", 1],
				[teo.page, "Teo", 2],
			] as const) {
				await expect(page.getByTestId("player-night-card")).toHaveCount(0);
				await expect(page.getByTestId("timer-display")).toHaveCount(0);
				await expect(page.getByTestId("shroud")).toHaveCount(0);
				await expect(page.getByTestId("victory-banner")).toHaveCount(0);
				const seatElement = seatLocator(page, seat);
				await expect(seatElement).toHaveAttribute("data-occupied", "true");
				await expect(
					seatElement.getByTestId("seat-nameplate"),
				).toContainText(name);
				await expect(page.getByTestId("join-screen")).toBeHidden();
			}
			await expect(
				st.page.locator('[data-action="copy-link"]'),
			).toHaveAttribute("data-join-url", joinUrlBefore ?? "");
			for (const page of [st.page, ines.page, teo.page]) {
				expect(
					await page.evaluate(
						() =>
							(window as unknown as { __noReloadMarker?: string })
								.__noReloadMarker,
					),
				).toBe("kept");
			}
			expect(sentMessagesOfType(st.capture, "auth")).toHaveLength(1);
			expect(sentMessagesOfType(ines.capture, "auth")).toHaveLength(1);
			expect(sentMessagesOfType(teo.capture, "auth")).toHaveLength(1);
			await expect(st.page.getByTestId("seat")).toHaveCount(5);
			await expect(
				seatLocator(st.page, 1).getByTestId("seat-nameplate"),
			).toContainText("Ines");
			await expect(
				seatLocator(st.page, 2).getByTestId("seat-nameplate"),
			).toContainText("Teo");
			await expect(st.page.locator(".storyteller-name")).toHaveText("Rae");

			// Mesh audio stayed connected without re-authenticating.
			await ines.page.waitForTimeout(500);
			expect(await commsPeerConnected(ines.page)).toBe(true);
			expect(await commsPeerConnected(teo.page)).toBe(true);

			// The storyteller's pack characters hot-swapped with no reload.
			await st.page.keyboard.press("5");
			await expect(st.page.getByTestId("setup-screen")).toBeVisible();
			await expect
				.poll(() => charactersRequests)
				.toBeGreaterThanOrEqual(1);
			await expect(
				st.page
					.getByTestId("setup-character")
					.filter({ hasText: "Reloaded Character" }),
			).toBeVisible();
			expect(
				await st.page.evaluate(
					() =>
						(window as unknown as { __noReloadMarker?: string })
							.__noReloadMarker,
				),
			).toBe("kept");

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`victory screen at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				for (const [name, seat] of [
					["Ines", 1],
					["Teo", 2],
					["Juno", 3],
					["Bram", 4],
					["Odile", 5],
				] as const) {
					const token = await apiJoin(host, { name, role: "player" });
					await apiClaim(host, token, seat);
				}
				const st = await joinStorytellerPage(browser, host, {
					width: viewport.width,
					height: viewport.height,
				});
				context = st.context;
				const page = st.page;
				const raeToken = authTokenOf(st.capture);
				await wsCommand(host, raeToken, "character.assign", {
					seatNumber: 1,
					character: {
						id: "clairvoyant",
						name: "Clairvoyant",
						type: "townsfolk",
					},
				});
				await wsCommand(host, raeToken, "character.assign", {
					seatNumber: 2,
					character: { id: "devil", name: "Devil", type: "demon" },
				});
				await wsCommand(host, raeToken, "character.assign", {
					seatNumber: 3,
					character: { id: "cook", name: "Cook", type: "townsfolk" },
				});
				await wsCommand(host, raeToken, "character.assign", {
					seatNumber: 4,
					character: { id: "hero", name: "Hero", type: "townsfolk" },
				});
				await wsCommand(host, raeToken, "character.assign", {
					seatNumber: 5,
					character: { id: "peeping-tom", name: "Peeping Tom", type: "townsfolk" },
				});
				await wsCommand(host, raeToken, "reminder.add", {
					seatNumber: 3,
					reminder: { kind: "custom", text: "Poisoned" },
				});
				await wsCommand(host, raeToken, "shroud.set", {
					seatNumber: 5,
					shrouded: true,
					publish: true,
				});
				await expect(
					seatLocator(page, 1).getByTestId("token-official"),
				).toHaveText("Clairvoyant");
				await expect(
					seatLocator(page, 2).getByTestId("token-official"),
				).toHaveText("Devil");
				await expect(
					seatLocator(page, 3).getByTestId("reminder-count-badge"),
				).toBeVisible();
				await expect(seatLocator(page, 5).getByTestId("shroud")).toBeVisible();
				await startGameAndReveal(host, raeToken);
				await expect(page.getByTestId("reveal-panel")).toBeVisible();

				await showResult(page, "w", "evil");
				await expect(page.getByTestId("victory-banner")).toHaveAttribute(
					"data-winner",
					"evil",
				);
				await expect(page.getByTestId("victory-title")).toHaveText(
					"Evil Wins",
				);
				await expect(page.getByTestId("victory-announced-by")).toHaveCount(0);
				await expect(page.getByTestId("victory-banner")).not.toContainText(
					"Rae",
				);
				await expect(page.getByTestId("victory-banner")).not.toContainText(
					"Announced by",
				);
				if (viewport.name === "phone") {
					const dismiss = page.getByTestId("victory-dismiss");
					const box = await dismiss.boundingBox();
					expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
					expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await page.addStyleTag({ content: STABLE_SPEAKING_STYLE });
				await expect(page).toHaveScreenshot(
					`victory-${viewport.name}.png`,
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
