import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	attachCapture,
	type CapturedTraffic,
	DESKTOP,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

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

function attachErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	return errors;
}

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		pronouns?: string;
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

async function seedPlayers(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<void> {
	for (const [name, seatNumber] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seatNumber);
	}
}

function authTokenOf(capture: CapturedTraffic): string {
	const auth = capture.wsSent
		.map((raw) => {
			try {
				return JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return null;
			}
		})
		.find((message) => message?.type === "auth");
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
	const clientMessageId = `tiles-${wsCommandCounter}`;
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
					reject(
						new Error(
							`WebSocket command ${command} rejected: ${String(message.code)} ${String(message.message)}`,
						),
					);
				}
			}
		});
	});
}

async function joinStorytellerWithMic(
	browser: Browser,
	host: RunningHost,
	name = "Rae",
): Promise<{ context: BrowserContext; page: Page; capture: CapturedTraffic }> {
	const context = await browser.newContext({
		viewport: DESKTOP,
		permissions: ["microphone"],
	});
	await context.addInitScript(installFakeMicTone);
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /join as storyteller/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture };
}

async function joinPlayerWithMic(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<{ context: BrowserContext; page: Page; capture: CapturedTraffic }> {
	const context = await browser.newContext({
		viewport: DESKTOP,
		permissions: ["microphone"],
	});
	await context.addInitScript(installFakeMicTone);
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

function installFakeMicTone(): void {
	const holder = window as unknown as {
		__setFakeMicTone?: (on: boolean) => void;
	};
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices) return;
	mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
		if (!constraints?.audio) {
			throw new Error("expected an audio-only request");
		}
		const ctx = new AudioContext();
		void ctx.resume().catch(() => {});
		const oscillator = ctx.createOscillator();
		oscillator.type = "sine";
		oscillator.frequency.value = 440;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const destination = ctx.createMediaStreamDestination();
		oscillator.connect(gain);
		gain.connect(destination);
		oscillator.start();
		holder.__setFakeMicTone = (on: boolean) => {
			gain.gain.value = on ? 0.4 : 0;
		};
		return destination.stream;
	};
}

test.describe("tiles and seat menu", () => {
	test("desktop left and right panels each close with a visible control and reopen with a visible control", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const viewer = await joinSpectator(browser, host, "Mo");
			context = viewer.context;
			const page = viewer.page;
			const errors = attachErrors(page);
			const voicePanel = page.getByTestId("voice-panel");
			const rightPanel = page.getByTestId("right-panel");
			await expect(voicePanel).toBeVisible();
			await expect(rightPanel).toBeVisible();

			await voicePanel.getByRole("button", { name: /hide/i }).click();
			await expect(voicePanel).toBeHidden();
			const restoreLeft = page.getByRole("button", {
				name: /show panel/i,
			});
			await expect(restoreLeft).toBeVisible();
			await restoreLeft.click();
			await expect(voicePanel).toBeVisible();

			await rightPanel.getByRole("button", { name: /hide/i }).click();
			await expect(rightPanel).toBeHidden();
			const restoreRight = page.getByRole("button", {
				name: /show panel/i,
			});
			await expect(restoreRight).toBeVisible();
			await restoreRight.click();
			await expect(rightPanel).toBeVisible();

			expect(errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("the seat editor's remove button removes the highest empty seat, shifts players down and refuses when every seat is occupied", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 7 });
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 5],
				["Odile", 7],
			]);
			const st = await joinStoryteller(browser, host);
			context = st.context;
			const page = st.page;
			const errors = attachErrors(page);
			await page.keyboard.press("1");
			const editor = page.getByTestId("seat-editor");
			await expect(editor).toBeVisible();
			const rows = editor.getByTestId("seat-editor-row");
			await expect(rows).toHaveCount(7);

			// Seats 4 and 6 are empty: Remove takes seat 6 and Odile moves from 7 to 6.
			await rows.nth(0).getByTestId("seat-editor-remove").click();
			await expect(rows).toHaveCount(6);
			await expect(rows.nth(0)).toContainText("Ines");
			await expect(rows.nth(4)).toContainText("Bram");
			await expect(rows.nth(5)).toContainText("Odile");
			expect(errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}

		const fullHost = await startHost({ name: "Thornfield", seats: 6 });
		let fullContext: BrowserContext | null = null;
		try {
			await seedPlayers(fullHost, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
				["Kit", 6],
			]);
			const st = await joinStoryteller(browser, fullHost);
			fullContext = st.context;
			const page = st.page;
			await page.keyboard.press("1");
			const editor = page.getByTestId("seat-editor");
			const rows = editor.getByTestId("seat-editor-row");
			await expect(rows).toHaveCount(6);
			await rows.nth(0).getByTestId("seat-editor-remove").click();
			await expect(page.getByRole("alert")).toBeVisible();
			await expect(rows).toHaveCount(6);
			await expect(rows.nth(0)).toContainText("Ines");
		} finally {
			await fullContext?.close();
			await fullHost.stop();
		}
	});

	test("a muted player or storyteller shows a muted marker on their tile on every screen", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let teoContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerWithMic(browser, host);
			stContext = st.context;
			const ines = await joinPlayerWithMic(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayer(browser, host, "Teo", 2);
			teoContext = teo.context;
			const errors = [
				...attachErrors(st.page),
				...attachErrors(ines.page),
				...attachErrors(teo.page),
			];
			const pages = [st.page, ines.page, teo.page];

			const inesTile = (page: Page) =>
				seatLocator(page, 1).getByTestId("seat-tile");
			const storytellerTile = (page: Page) =>
				page.locator(".storyteller-tile").filter({ hasText: "Rae" });

			for (const page of pages) {
				await expect(seatLocator(page, 1).getByTestId("muted-marker")).toHaveCount(0);
			}

			await ines.page
				.getByTestId("voice-panel")
				.getByRole("button", { name: /^mute$/i })
				.click();
			for (const page of pages) {
				const marker = seatLocator(page, 1).getByTestId("muted-marker");
				await expect(marker).toBeVisible();
				await expect(marker).toHaveAttribute("aria-label", /muted/i);
			}
			// The muted tile keeps its normal border (blue on your own tile,
			// default for others) and is not amber or desaturated.
			await expect(inesTile(ines.page)).toHaveCSS(
				"border-top-color",
				"rgb(110, 168, 255)",
			);
			await expect(inesTile(teo.page)).not.toHaveClass(/speaking/);
			expect(
				await inesTile(teo.page).evaluate(
					(element) => window.getComputedStyle(element).filter,
				),
			).toBe("none");
			const markerColor = await seatLocator(st.page, 1)
				.getByTestId("muted-marker")
				.evaluate((element) => window.getComputedStyle(element).color);
			const match = markerColor.match(/rgba?\(([^)]+)\)/);
			expect(match).not.toBeNull();
			if (match) {
				const parts = match[1].split(/[,\s/]+/).map(Number);
				expect(
					Math.abs((parts[0] ?? 0) - 240) < 45 &&
						Math.abs((parts[1] ?? 0) - 180) < 50 &&
						Math.abs((parts[2] ?? 0) - 90) < 50,
				).toBe(false);
			}

			await ines.page
				.getByTestId("voice-panel")
				.getByRole("button", { name: /^unmute$/i })
				.click();
			for (const page of pages) {
				await expect(
					seatLocator(page, 1).getByTestId("muted-marker"),
				).toHaveCount(0);
			}

			await st.page
				.getByTestId("voice-panel")
				.getByRole("button", { name: /^mute$/i })
				.click();
			for (const page of pages) {
				const marker = storytellerTile(page).getByTestId("muted-marker");
				await expect(marker).toBeVisible();
				await expect(marker).toHaveAttribute("aria-label", /muted/i);
			}
			await st.page
				.getByTestId("voice-panel")
				.getByRole("button", { name: /^unmute$/i })
				.click();
			for (const page of pages) {
				await expect(
					storytellerTile(page).getByTestId("muted-marker"),
				).toHaveCount(0);
			}

			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await teoContext?.close();
			await host.stop();
		}
	});

	test("outside a game the seat menu has only moderator actions and reveal and victory controls do nothing", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await seedPlayers(host, [["Teo", 2]]);
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const page = st.page;
			const errors = [...attachErrors(page), ...attachErrors(ines.page)];
			const commandsSent = (name: string) =>
				st.capture.wsSent
					.map((raw) => {
						try {
							return JSON.parse(raw) as Record<string, unknown>;
						} catch {
							return null;
						}
					})
					.filter(
						(message) => message?.type === "command" && message.command === name,
					).length;

			// Outside a game: chat, message and the moderator actions only.
			await clickSeatTile(page, 1);
			const menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			const texts = (
				await menu.locator(".seat-menu-item:visible").allTextContents()
			).map((text) => text.trim());
			expect(texts).toEqual([
				"Request private chat",
				"Message",
				"Kick",
				"Empty seat",
				"Unseat",
			]);
			for (const id of [
				"menu-wake",
				"menu-change-character",
				"menu-change-alignment",
				"menu-add-reminder",
				"menu-ghost-votes",
				"menu-kill",
				"menu-nominate",
			]) {
				await expect(menu.getByTestId(id)).toHaveCount(0);
			}
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);

			// Outside a game: Reveal grimoire and G do nothing.
			const revealButton = page.getByTestId("reveal-grimoire");
			if ((await revealButton.count()) > 0) await revealButton.click();
			await page.keyboard.press("g");
			await page.waitForTimeout(200);
			await expect(page.getByTestId("reveal-panel")).toHaveCount(0);
			expect(commandsSent("reveal.start")).toBe(0);

			// Victory cannot start before a grimoire reveal either.
			await page.keyboard.press("w");
			await page.waitForTimeout(150);
			await expect(page.getByTestId("game-result-panel")).toHaveCount(0);
			await page.getByTestId("game-result-button").click();
			await expect(page.getByTestId("game-result-panel")).toHaveCount(0);

			// During a game the seat menu is unchanged.
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(page, 1);
			const gameMenu = page.getByTestId("seat-menu");
			await expect(gameMenu).toBeVisible();
			for (const id of [
				"menu-wake",
				"menu-change-character",
				"menu-change-alignment",
				"menu-add-reminder",
				"menu-kill",
				"menu-unseat",
				"menu-kick",
				"menu-empty-seat",
			]) {
				await expect(gameMenu.getByTestId(id)).toBeVisible();
			}
			await page.keyboard.press("Escape");

			// During a game, but before any grimoire reveal, victory does nothing.
			await page.keyboard.press("w");
			await page.waitForTimeout(150);
			await expect(page.getByTestId("game-result-panel")).toHaveCount(0);
			await page.getByTestId("game-result-button").click();
			await expect(page.getByTestId("game-result-panel")).toHaveCount(0);

			// G starts a reveal during a game; victory is then allowed.
			await page.keyboard.press("g");
			await expect(page.getByTestId("reveal-panel")).toBeVisible();
			await page.keyboard.press("w");
			await expect(page.getByTestId("game-result-panel")).toBeVisible();
			await expect(page.getByTestId("victory-good")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("game-result-panel")).toHaveCount(0);

			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("Wake is shown in the seat menu only at night", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			await seedPlayers(host, [["Teo", 2]]);
			const st = await joinStoryteller(browser, host);
			context = st.context;
			const page = st.page;
			const errors = attachErrors(page);

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(page, 2);
			let menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-wake")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);

			await page.getByTestId("dawn-button").click();
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await clickSeatTile(page, 2);
			menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-wake")).toHaveCount(0);
			await expect(menu.getByTestId("menu-nominate")).toBeVisible();
			await page.keyboard.press("Escape");

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(page, 2);
			menu = page.getByTestId("seat-menu");
			await expect(menu.getByTestId("menu-wake")).toBeVisible();
			expect(errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("clicking a tile never changes a shroud; Kill and Resurrect replace Execute and clear the shroud", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await seedPlayers(host, [["Teo", 2]]);
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const page = st.page;
			const errors = [...attachErrors(page), ...attachErrors(ines.page)];
			await wsCommand(host, authTokenOf(st.capture), "character.assign", {
				seatNumber: 1,
				character: {
					id: "clairvoyant",
					name: "Clairvoyant",
					type: "townsfolk",
				},
			});
			await expect(
				seatLocator(page, 1).getByTestId("token-official"),
			).toContainText("Clairvoyant");
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			// No hover preview and clicking the token only opens the menu.
			await expect(page.getByTestId("shroud-preview")).toHaveCount(0);
			await seatLocator(page, 1).getByTestId("token-official").hover();
			await expect(page.getByTestId("shroud-preview")).toHaveCount(0);
			await seatLocator(page, 1).getByTestId("token-official").click();
			await page.waitForTimeout(200);
			for (const seatPage of [page, ines.page]) {
				await expect(
					seatLocator(seatPage, 1).getByTestId("shroud"),
				).toHaveCount(0);
			}
			if ((await page.getByTestId("seat-menu").count()) > 0) {
				await page.keyboard.press("Escape");
				await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			}

			await clickSeatTile(page, 1);
			let menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-execute")).toHaveCount(0);
			await expect(menu.getByTestId("menu-kill")).toBeVisible();
			await expect(menu.getByTestId("menu-resurrect")).toHaveCount(0);
			const beforeOrder = (
				await menu.locator(".seat-menu-item:visible").allTextContents()
			).map((text) => text.trim());
			const killIndex = beforeOrder.indexOf("Kill");
			expect(killIndex).toBeGreaterThanOrEqual(0);
			await menu.getByTestId("menu-kill").click();
			for (const seatPage of [page, ines.page]) {
				await expect(
					seatLocator(seatPage, 1).getByTestId("shroud"),
				).toBeVisible();
			}

			await clickSeatTile(page, 1);
			menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-kill")).toHaveCount(0);
			await expect(menu.getByTestId("menu-execute")).toHaveCount(0);
			await expect(menu.getByTestId("menu-resurrect")).toBeVisible();
			const afterOrder = (
				await menu.locator(".seat-menu-item:visible").allTextContents()
			).map((text) => text.trim());
			expect(afterOrder.indexOf("Resurrect")).toBe(killIndex);
			await menu.getByTestId("menu-resurrect").click();
			for (const seatPage of [page, ines.page]) {
				await expect(
					seatLocator(seatPage, 1).getByTestId("shroud"),
				).toHaveCount(0);
			}

			await clickSeatTile(page, 1);
			menu = page.getByTestId("seat-menu");
			await expect(menu.getByTestId("menu-kill")).toBeVisible();
			await expect(menu.getByTestId("menu-resurrect")).toHaveCount(0);
			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("dawn clears the awake-eye marker and the raised-hand marker with its open vote", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		try {
			await seedPlayers(host, [
				["Teo", 2],
				["Juno", 3],
			]);
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const page = st.page;
			const errors = [...attachErrors(page), ...attachErrors(ines.page)];
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(page, 1);
			await page.getByTestId("seat-menu").getByTestId("menu-wake").click();
			await expect(
				seatLocator(page, 1).getByTestId("awake-eye"),
			).toBeVisible();
			await seatLocator(page, 1).getByTestId("awake-eye").click();
			const card = page.getByTestId("night-card");
			await expect(card).toBeVisible();
			await card
				.locator('[data-testid="night-icon"][data-icon="got-it"]')
				.click();
			await card.getByTestId("night-card-send").click();
			await expect(page.getByTestId("night-card")).toHaveCount(0);
			await expect(
				seatLocator(page, 1).getByTestId("awake-eye"),
			).toBeVisible();

			const stToken = authTokenOf(st.capture);
			await wsCommand(host, stToken, "nomination.speed", { seconds: 10 });
			await wsCommand(host, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 2,
			});
			await wsCommand(host, stToken, "nomination.start");
			await wsCommand(host, authTokenOf(ines.capture), "nomination.hand", {
				raised: true,
			});
			for (const seatPage of [page, ines.page]) {
				await expect(
					seatLocator(seatPage, 1).getByTestId("seat-vote-hand"),
				).toBeVisible();
				await expect(seatPage.getByTestId("vote-card")).toBeVisible();
			}

			await page.getByTestId("dawn-button").click();
			for (const seatPage of [page, ines.page]) {
				await expect(seatPage.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expect(seatPage.getByTestId("vote-card")).toHaveCount(0);
				await expect(
					seatLocator(seatPage, 1).getByTestId("seat-vote-hand"),
				).toHaveCount(0);
				await expect(
					seatPage.locator('[data-testid="awake-eye"]'),
				).toHaveCount(0);
			}
			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("On the block badge appears for the marked nominee, stays until kill or day end, and ties mark nobody", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let inesContext: BrowserContext | null = null;
		let soraContext: BrowserContext | null = null;
		try {
			await seedPlayers(host, [
				["Teo", 2],
				["Priya", 3],
				["Bram", 4],
				["Juno", 5],
			]);
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const sora = await joinSpectator(browser, host, "Sora");
			soraContext = sora.context;
			const page = st.page;
			const errors = [
				...attachErrors(page),
				...attachErrors(ines.page),
				...attachErrors(sora.page),
			];
			const stToken = authTokenOf(st.capture);
			const inesToken = authTokenOf(ines.capture);
			const pages = [page, ines.page, sora.page];

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await page.getByTestId("dawn-button").click();
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);

			const openNomination = async (nominator: number, nominee: number) => {
				await clickSeatTile(page, nominator);
				const menu = page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-nominate").click();
				await expect(page.getByTestId("seat-menu")).toHaveCount(0);
				await clickSeatTile(page, nominee);
				const panel = page.getByTestId("nomination-panel");
				await expect(panel).toBeVisible();
				return panel;
			};
			const markVote = async (options: {
				speed: number;
				raiseHand: boolean;
			}) => {
				await wsCommand(host, stToken, "nomination.speed", {
					seconds: options.speed,
				});
				await page.getByTestId("nomination-countdown").click();
				await expect(page.getByTestId("vote-card")).toBeVisible();
				if (options.raiseHand) {
					await wsCommand(host, inesToken, "nomination.hand", {
						raised: true,
					});
				}
				await expect(page.getByTestId("vote-mark")).toBeEnabled({
					timeout: 10_000,
				});
				await page.getByTestId("vote-mark").click();
				await expect(page.getByTestId("vote-card")).toHaveAttribute(
					"data-marked",
					"true",
				);
			};
			const badge = (target: Page, seatNumber: number) =>
				seatLocator(target, seatNumber).getByText("On the block", {
					exact: true,
				});

			// Day 1, first nomination: the single highest nominee gets the badge.
			await openNomination(1, 3);
			await markVote({ speed: 0.25, raiseHand: false });
			for (const target of pages) {
				await expect(badge(target, 3)).toBeVisible();
				await expect(
					target.getByText("On the block", { exact: true }),
				).toHaveCount(1);
			}
			const card = page.getByTestId("vote-card");
			await expect(card.getByText("Votes needed", { exact: true })).toBeVisible();
			await expect(card.getByTestId("vote-card-majority")).toBeVisible();

			// Killing the marked player removes the badge.
			await clickSeatTile(page, 3);
			const killMenu = page.getByTestId("seat-menu");
			await expect(killMenu).toBeVisible();
			await killMenu.getByTestId("menu-kill").click();
			for (const target of pages) {
				await expect(
					target.getByText("On the block", { exact: true }),
				).toHaveCount(0);
			}

			// A higher count marks its nominee until the day ends.
			await openNomination(1, 4);
			await markVote({ speed: 0.25, raiseHand: true });
			for (const target of pages) {
				await expect(badge(target, 4)).toBeVisible();
			}
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const target of pages) {
				await expect(
					target.getByText("On the block", { exact: true }),
				).toHaveCount(0);
			}

			// Day 2: two nominations tied for the highest mark nobody.
			await page.getByTestId("dawn-button").click();
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await openNomination(1, 2);
			await markVote({ speed: 0.25, raiseHand: false });
			for (const target of pages) {
				await expect(badge(target, 2)).toBeVisible();
			}
			await openNomination(4, 5);
			await markVote({ speed: 0.25, raiseHand: false });
			for (const target of pages) {
				await expect(
					target.getByText("On the block", { exact: true }),
				).toHaveCount(0);
			}
			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await soraContext?.close();
			await host.stop();
		}
	});

});
