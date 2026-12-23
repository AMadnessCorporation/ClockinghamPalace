
import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { packCharacters } from "../packages/host/src/pack.js";
import {
	DESKTOP,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

type Rgba = { r: number; g: number; b: number; a: number };

const DAY_BACKGROUND: Rgba = { r: 244, g: 236, b: 219, a: 1 };

function parseCssColor(value: string): Rgba | null {
	const rgb = value.match(
		/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i,
	);
	if (rgb) {
		return {
			r: Number(rgb[1]),
			g: Number(rgb[2]),
			b: Number(rgb[3]),
			a: rgb[4] === undefined ? 1 : Number(rgb[4]),
		};
	}
	const hex = value.match(/#([0-9a-f]{6})/i);
	if (hex) {
		return {
			r: Number.parseInt(hex[1].slice(0, 2), 16),
			g: Number.parseInt(hex[1].slice(2, 4), 16),
			b: Number.parseInt(hex[1].slice(4, 6), 16),
			a: 1,
		};
	}
	return null;
}

function relativeLuminance(color: Rgba): number {
	const channels = [color.r, color.g, color.b]
		.map((channel) => channel / 255)
		.map((channel) =>
			channel <= 0.04045
				? channel / 12.92
				: ((channel + 0.055) / 1.055) ** 2.4,
		);
	return (
		0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
	);
}

function contrastAgainstDay(value: string): number {
	const parsed = parseCssColor(value);
	if (!parsed) throw new Error(`Could not parse colour: ${value}`);
	const alpha = parsed.a;
	const composited: Rgba = {
		r: parsed.r * alpha + DAY_BACKGROUND.r * (1 - alpha),
		g: parsed.g * alpha + DAY_BACKGROUND.g * (1 - alpha),
		b: parsed.b * alpha + DAY_BACKGROUND.b * (1 - alpha),
		a: 1,
	};
	const foreground = relativeLuminance(composited);
	const background = relativeLuminance(DAY_BACKGROUND);
	return (
		(Math.max(foreground, background) + 0.05) /
		(Math.min(foreground, background) + 0.05)
	);
}

async function boardDirectLabels(
	page: Page,
): Promise<Array<{ text: string; color: string; className: string }>> {
	return page.evaluate(() => {
		const board = document.querySelector('[data-testid="board"]');
		if (!board) return [];
		const painted = (element: Element) => {
			const style = window.getComputedStyle(element);
			const background = style.backgroundColor;
			if (
				background &&
				!/^(transparent|rgba\(\s*0,\s*0,\s*0,\s*0\s*\))$/i.test(background)
			) {
				return true;
			}
			return style.backgroundImage !== "none";
		};
		const labels: Array<{ text: string; color: string; className: string }> =
			[];
		for (const element of board.querySelectorAll("*")) {
			const ownText = Array.from(element.childNodes)
				.filter((node) => node.nodeType === Node.TEXT_NODE)
				.map((node) => node.textContent ?? "")
				.join(" ")
				.trim();
			if (!ownText) continue;
			const rect = element.getBoundingClientRect();
			if (rect.width === 0 || rect.height === 0) continue;
			const style = window.getComputedStyle(element);
			if (
				style.display === "none" ||
				style.visibility === "hidden" ||
				Number(style.opacity) === 0
			) {
				continue;
			}
			let node: Element | null = element;
			let hidden = false;
			let onPaintedSurface = false;
			while (node && node !== board.parentElement) {
				const nodeStyle = window.getComputedStyle(node);
				if (
					nodeStyle.display === "none" ||
					nodeStyle.visibility === "hidden" ||
					Number(nodeStyle.opacity) === 0
				) {
					hidden = true;
					break;
				}
				if (painted(node)) {
					onPaintedSurface = true;
					break;
				}
				node = node.parentElement;
			}
			if (hidden || onPaintedSurface) continue;
			labels.push({
				text: ownText,
				color: style.color,
				className: element.className.toString(),
			});
		}
		return labels;
	});
}

type PackCharacter = ReturnType<typeof packCharacters>[number];

function readPackCharacters() {
	return packCharacters();
}

function expectedNightOrder(type: "first" | "other"): PackCharacter[] {
	return readPackCharacters()
		.filter((character) => {
			if (character.team === "traveller") return false;
			const instruction = (type === "first" ? character.firstNightReminder : character.otherNightReminder);
			return typeof instruction === "string" && instruction.trim().length > 0;
		})
		.sort((a, b) => {
			const diff = ((type === "first" ? a.firstNight : a.otherNight) ?? 0) - ((type === "first" ? b.firstNight : b.otherNight) ?? 0);
			return diff !== 0 ? diff : a.id.localeCompare(b.id);
		});
}

function expectedPickerCharacterIds(): string[] {
	const groups: ReadonlyArray<[string, string]> = [
		["townsfolk", "Townsfolk"],
		["outsider", "Outsiders"],
		["minion", "Minions"],
		["demon", "Demon"],
		["traveller", "Drifters"],
	];
	const characters = readPackCharacters();
	return groups.flatMap(([type]) =>
		characters
			.filter((character) => character.team === type)
			.map((character) => character.id),
	);
}

async function expectBoardDirectLabelsContrast(page: Page): Promise<void> {
	const labels = await boardDirectLabels(page);
	expect(
		labels.some((label) => label.className.includes("storyteller-name")),
		"scanner sees the storyteller name drawn on the board",
	).toBe(true);
	expect(
		labels.some((label) => label.className.includes("storyteller-role")),
		"scanner sees the Storyteller label drawn on the board",
	).toBe(true);
	for (const label of labels) {
		expect(
			contrastAgainstDay(label.color),
			`on-board label "${label.text}" (${label.className}) colour ${label.color} against #f4ecdb`,
		).toBeGreaterThanOrEqual(4.5);
	}
}

function countBadge(page: Page, seatNumber: number) {
	return seatLocator(page, seatNumber).getByTestId("reminder-count-badge");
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
		body: JSON.stringify({
			...body,
			...(body.role === "storyteller" && !body.hostToken
				? { hostToken: host.hostToken }
				: {}),
		}),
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

let wsCommandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	wsCommandCounter += 1;
	const clientMessageId = `m1i1-${wsCommandCounter}`;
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
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error(`WebSocket command ${command} failed`));
		});
	});
}

async function apiStoryteller(
	host: RunningHost,
	name = "Quinn",
): Promise<string> {
	return apiJoin(host, { name, role: "storyteller" });
}

async function joinUnseatedPlayer(
	browser: Parameters<typeof joinPlayer>[0],
	host: RunningHost,
	name: string,
	viewport = DESKTOP,
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page };
}

test.describe("M1i.1 UI fixes", () => {
	test("day background: storyteller labels and every label drawn on the board clear 4.5:1 against #f4ecdb", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const stToken = await apiJoin(host, {
				name: "Quinn",
				role: "storyteller",
			});
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const player = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(player.context);
			const spectator = await joinSpectator(browser, host, "Sora");
			contexts.push(spectator.context);

			await expect(st.page.locator(".storyteller-name")).toHaveCount(2);
			await expect(
				st.page.locator(".storyteller-name").filter({ hasText: "Rae" }),
			).toBeVisible();
			await expect(st.page.locator(".storyteller-role")).toHaveCount(2);
			await expect(st.page.locator(".storyteller-role").first()).toHaveText(
				"Storyteller",
			);
			for (const page of [st.page, player.page, spectator.page]) {
				await expect(page.getByTestId("board")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expectBoardDirectLabelsContrast(page);
			}

			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await wsCommand(host, stToken, "phase.set", { phase: "day" });
			for (const page of [st.page, player.page, spectator.page]) {
				await expect(page.getByTestId("board")).toHaveAttribute(
					"data-phase",
					"day",
				);
				await expectBoardDirectLabelsContrast(page);
			}
			for (const joined of [st, player, spectator]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("board centre for players and spectators shows phase and day number, nominations line and alive and vote counts, drops Seat N and keeps Pick a seat in setup", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			for (const [name, seatNumber] of [
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seatNumber);
			}
			const stToken = await apiStoryteller(host);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const kit = await joinUnseatedPlayer(browser, host, "Kit");
			contexts.push(kit.context);

			const inesCentre = ines.page.locator(".center-prompt");
			const kitCentre = kit.page.locator(".center-prompt");

			// Setup: an unseated player still sees Pick a seat, and no centre shows Seat N.
			await expect(kitCentre).toBeVisible();
			await expect(kitCentre).toContainText("Pick a seat");
			await expect(inesCentre).toBeVisible();
			await expect(inesCentre).not.toContainText(/Seat \d+/i);

			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await wsCommand(host, stToken, "phase.set", { phase: "day" });
			for (const page of [ines.page, sora.page]) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"day",
				);
				const centre = page.locator(".center-prompt");
				await expect(centre).toContainText(/Day 1/i);
				await expect(centre).toContainText(/nominations/i);
				await expect(centre).toContainText(/\b5 alive\b/i);
				await expect(centre).toContainText(/\b5 votes\b/i);
				await expect(centre).not.toContainText(/Seat \d+/i);
				await expect(centre).not.toContainText(/Watching/i);
			}

			await wsCommand(host, stToken, "shroud.set", {
				seatNumber: 5,
				shrouded: true,
				publish: true,
			});
			for (const page of [ines.page, sora.page]) {
				const centre = page.locator(".center-prompt");
				await expect(centre).toContainText(/\b4 alive\b/i);
				await expect(centre).toContainText(/\b5 votes\b/i);
				await expect(centre).not.toContainText(/\b5 alive\b/i);
			}

			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			for (const page of [ines.page, sora.page]) {
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				const centre = page.locator(".center-prompt");
				await expect(centre).toContainText(/Night 2/i);
				await expect(centre).not.toContainText(/Nominations open/i);
				await expect(centre).toContainText(/\b4 alive\b/i);
				await expect(centre).toContainText(/\b5 votes\b/i);
			}

			await wsCommand(host, stToken, "phase.set", { phase: "day" });
			for (const page of [ines.page, sora.page]) {
				const centre = page.locator(".center-prompt");
				await expect(centre).toContainText(/Day 2/i);
				await expect(centre).toContainText(/nominations/i);
				await expect(centre).not.toContainText(/Seat \d+/i);
			}
			expect(ines.capture.errors).toEqual([]);
			expect(sora.capture.errors).toEqual([]);
			expect(kit.page.url()).toContain("/t/");
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("phone storyteller toolbar is one row with Night or Dawn visible and every other action in a More menu", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host, "Rae", PHONE);
			contexts.push(st.context);
			const page = st.page;
			// Leave setup so the phase pill is short and the game is on day 1.
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);

			const topbar = page.locator(".topbar");
			const nightButton = page.getByTestId("night-button");
			const moreButton = page.getByTestId("toolbar-more");
			await expect(nightButton).toBeVisible();
			await expect(nightButton).toHaveText(/night/i);
			await expect(page.getByTestId("dawn-button")).toBeHidden();
			await expect(moreButton).toBeVisible();
			await expect(moreButton).toHaveText(/more/i);

			// Only the phase action and More are visible in the toolbar row.
			await expect(topbar.locator("button:visible")).toHaveCount(2);
			const box = await topbar.boundingBox();
			expect(box).not.toBeNull();
			expect(box?.height ?? 999).toBeLessThanOrEqual(72);
			for (const id of [
				"storytelling-controls",
				"toolbar-pointing",
				"reveal-grimoire",
				"undo-button",
				"game-result-button",
				"open-users",
			]) {
				await expect(page.getByTestId(id)).toBeHidden();
			}
			for (const name of ["Pointing", "Assign roles"]) {
				await expect(
					topbar.getByRole("button", { name, exact: true }),
					name,
				).toHaveCount(0);
			}
			await expect(page.getByTestId("new-game-button")).toHaveCount(0);
			await expect(page.locator('[data-action="add-seat"]')).toBeHidden();
			await expect(page.locator('[data-action="remove-seat"]')).toBeHidden();
			await expect(page.locator('[data-action="copy-link"]')).toBeHidden();

			// Every other action lives in the More menu.
			await moreButton.click();
			const menu = page.getByTestId("toolbar-more-menu");
			await expect(menu).toBeVisible();
			for (const id of [
				"storytelling-controls",
				"reveal-grimoire",
				"game-result-button",
				"open-users",
			]) {
				await expect(menu.getByTestId(id), id).toBeVisible();
			}
			// Undo is an item in the Storytelling controls menu, not in More.
			await expect(menu.getByTestId("undo-button")).toHaveCount(0);
			await expect(menu.getByTestId("toolbar-pointing")).toHaveCount(0);
			await expect(menu.getByTestId("assign-roles")).toHaveCount(0);
			await expect(menu.getByTestId("new-game-button")).toHaveCount(0);
			await expect(menu.locator('[data-action="add-seat"]')).toBeVisible();
			await expect(menu.locator('[data-action="remove-seat"]')).toBeVisible();
			await expect(menu.locator('[data-action="copy-link"]')).toBeVisible();
			await menu.getByTestId("open-users").click();
			await expect(page.getByTestId("users-overlay")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("users-overlay")).toBeHidden();

			// The Storytelling controls button opens the actions menu on phone too.
			await moreButton.click();
			await expect(menu).toBeVisible();
			await menu.getByTestId("storytelling-controls").click();
			const controlsMenu = page.getByTestId("storytelling-controls-menu");
			await expect(controlsMenu).toBeVisible();
			for (const [id, label] of [
				["clear-game", "Clear game"],
				["toolbar-pointing", "Pointing"],
				["shuffle-seats", "Shuffle seats"],
				["undo-button", "Undo last action"],
			] as const) {
				await expect(controlsMenu.getByTestId(id), id).toBeVisible();
				await expect(controlsMenu.getByTestId(id), id).toHaveText(label);
			}
			await expect(controlsMenu.getByTestId("assign-roles")).toHaveCount(0);
			await expect(controlsMenu.getByTestId("shuffle-seats")).toBeDisabled();
			await page.keyboard.press("Escape");
			await expect(controlsMenu).toHaveCount(0);

			// The visible phase action switches between Night and Dawn.
			await nightButton.click();
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await expect(page.getByTestId("night-button")).toBeHidden();
			const dawnButton = page.getByTestId("dawn-button");
			await expect(dawnButton).toBeVisible();
			await expect(dawnButton).toHaveText(/dawn/i);
			await expect(topbar.locator("button:visible")).toHaveCount(2);
			await dawnButton.click();
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await expect(page.getByTestId("night-button")).toBeVisible();
			expect(st.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("phone table shape: seat ring is a circle sized to board width for 5 to 12 seats, at most 1.25x tall at 20, centred, with no overlapping tiles at any seat count", async ({
		browser,
	}) => {
		test.setTimeout(240_000);
		const failures: string[] = [];
		for (let seatCount = 5; seatCount <= 20; seatCount += 1) {
			const host = await startHost({ name: "Thornfield", seats: seatCount });
			let context: BrowserContext | null = null;
			try {
				const st = await joinStoryteller(browser, host, "Rae", PHONE);
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(seatCount);
				const layout = await page.evaluate(() => {
					const board = document.querySelector('[data-testid="board"]');
					const ellipse = document.querySelector(".ellipse");
					if (!board || !ellipse) return null;
					const boardRect = board.getBoundingClientRect();
					const eRect = ellipse.getBoundingClientRect();
					const tiles = Array.from(
						board.querySelectorAll('[data-testid="seat"]'),
					).map((seat) => {
						const rect = seat.getBoundingClientRect();
						return {
							seat: seat.getAttribute("data-seat"),
							left: rect.left,
							top: rect.top,
							right: rect.right,
							bottom: rect.bottom,
						};
					});
					const overlaps: string[] = [];
					for (let i = 0; i < tiles.length; i += 1) {
						for (let j = i + 1; j < tiles.length; j += 1) {
							const a = tiles[i];
							const b = tiles[j];
							const overlapX =
								Math.min(a.right, b.right) - Math.max(a.left, b.left);
							const overlapY =
								Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
							if (overlapX > 0.5 && overlapY > 0.5) {
								overlaps.push(`${a.seat}&${b.seat}`);
							}
						}
					}
					return {
						board: {
							width: boardRect.width,
							height: boardRect.height,
							cx: boardRect.left + boardRect.width / 2,
							cy: boardRect.top + boardRect.height / 2,
						},
						ellipse: {
							width: eRect.width,
							height: eRect.height,
							cx: eRect.left + eRect.width / 2,
							cy: eRect.top + eRect.height / 2,
						},
						overlaps,
					};
				});
				expect(layout, `seat count ${seatCount}`).not.toBeNull();
				if (!layout) continue;
				const ratio = layout.ellipse.height / layout.ellipse.width;
				if (seatCount <= 12) {
					expect(
						Math.abs(ratio - 1),
						`seat count ${seatCount} ring height/width ratio ${ratio}`,
					).toBeLessThanOrEqual(0.02);
				} else {
					expect(
						ratio,
						`seat count ${seatCount} ring height/width ratio ${ratio}`,
					).toBeGreaterThanOrEqual(0.98);
					expect(
						ratio,
						`seat count ${seatCount} ring height/width ratio ${ratio}`,
					).toBeLessThanOrEqual(1.25);
				}
				expect(
					layout.ellipse.width / layout.board.width,
					`seat count ${seatCount} ring sized to board width`,
				).toBeGreaterThanOrEqual(0.7);
				expect(layout.ellipse.width).toBeLessThanOrEqual(
					layout.board.width + 1,
				);
				expect(
					Math.abs(layout.ellipse.cx - layout.board.cx),
					`seat count ${seatCount} ring centred horizontally`,
				).toBeLessThanOrEqual(2);
				expect(
					Math.abs(layout.ellipse.cy - layout.board.cy),
					`seat count ${seatCount} ring centred vertically`,
				).toBeLessThanOrEqual(2);
				expect(
					layout.overlaps,
					`seat count ${seatCount} overlapping tiles`,
				).toEqual([]);
			} catch (error) {
				failures.push(
					`seat count ${seatCount}: ${error instanceof Error ? error.message : String(error)}`,
				);
			} finally {
				await context?.close();
				await host.stop();
			}
		}
		expect(failures).toEqual([]);
	});

	test("vote clock hands pivot at the centre of the table shape on desktop and phone, before and during the count", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			for (const [name, seatNumber] of [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seatNumber);
			}
			const stToken = await apiStoryteller(host);
			const desktop = await joinStoryteller(browser, host, "Rae", DESKTOP);
			contexts.push(desktop.context);
			const phone = await joinStoryteller(browser, host, "Ora", PHONE);
			contexts.push(phone.context);
			const ines = await joinUnseatedPlayer(browser, host, "InesPage");
			contexts.push(ines.context);

			const measure = async (page: Page) =>
				page.evaluate(() => {
					const board = document.querySelector('[data-testid="board"]');
					const ellipse = document.querySelector(".ellipse");
					const clock = document.querySelector(
						'[data-testid="nomination-clock"]',
					);
					if (!board || !ellipse || !clock) return null;
					const eRect = ellipse.getBoundingClientRect();
					const cRect = clock.getBoundingClientRect();
					const centre = {
						x: eRect.left + eRect.width / 2,
						y: eRect.top + eRect.height / 2,
					};
					const hands = ["short", "long"]
						.map((kind) => {
							const hand = document.querySelector<HTMLElement>(
								`[data-testid="clock-hand-${kind}"]`,
							);
							if (!hand) return null;
							const style = window.getComputedStyle(hand);
							const origin = style.transformOrigin.split(/\s+/).map((part) =>
								Number.parseFloat(part),
							);
							const originX = origin[0];
							const originY = origin[1];
							const parent = hand.offsetParent as HTMLElement | null;
							const parentRect = (parent ?? clock).getBoundingClientRect();
							return {
								kind,
								x: parentRect.left + hand.offsetLeft + originX,
								y: parentRect.top + hand.offsetTop + originY,
							};
						})
						.filter((hand): hand is { kind: string; x: number; y: number } =>
							Boolean(hand),
						);
					const prompt = document.querySelector(".center-prompt");
					const pRect = prompt?.getBoundingClientRect() ?? null;
					return {
						boardWidth: board.getBoundingClientRect().width,
						ellipse: {
							...centre,
							width: eRect.width,
							height: eRect.height,
						},
						clockCentre: {
							x: cRect.left + cRect.width / 2,
							y: cRect.top + cRect.height / 2,
						},
						hands,
						promptCentre: pRect
							? {
									x: pRect.left + pRect.width / 2,
									y: pRect.top + pRect.height / 2,
								}
							: null,
					};
				});

			const assertClockPivots = async (page: Page, label: string) => {
				const info = await measure(page);
				expect(info, label).not.toBeNull();
				if (!info) return;
				expect(info.hands).toHaveLength(2);
				expect(
					Math.abs(info.clockCentre.x - info.ellipse.x),
					`${label}: clock centre x at table centre`,
				).toBeLessThanOrEqual(1.5);
				expect(
					Math.abs(info.clockCentre.y - info.ellipse.y),
					`${label}: clock centre y at table centre`,
				).toBeLessThanOrEqual(1.5);
				for (const hand of info.hands) {
					expect(
						Math.abs(hand.x - info.ellipse.x),
						`${label}: ${hand.kind} hand pivot x at table centre`,
					).toBeLessThanOrEqual(1.5);
					expect(
						Math.abs(hand.y - info.ellipse.y),
						`${label}: ${hand.kind} hand pivot y at table centre`,
					).toBeLessThanOrEqual(1.5);
				}
				if (info.promptCentre) {
					expect(
						Math.abs(info.promptCentre.x - info.ellipse.x),
						`${label}: centre text follows table centre x`,
					).toBeLessThanOrEqual(2);
					expect(
						Math.abs(info.promptCentre.y - info.ellipse.y),
						`${label}: centre text follows table centre y`,
					).toBeLessThanOrEqual(2);
				}
			};

			await wsCommand(host, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			});
			for (const page of [desktop.page, phone.page]) {
				await expect(page.getByTestId("nomination-clock")).toBeVisible();
			}
			await assertClockPivots(desktop.page, "desktop before count");
			await assertClockPivots(phone.page, "phone before count");
			await expect(ines.page.locator(".center-prompt")).toBeVisible();
			await assertClockPivots(ines.page, "phone player before count");

			await wsCommand(host, stToken, "nomination.start", {});
			for (const page of [desktop.page, phone.page]) {
				await expect(page.getByTestId("vote-card")).toBeVisible();
			}
			await assertClockPivots(desktop.page, "desktop during count");
			await assertClockPivots(phone.page, "phone during count");
			for (const joined of [desktop, phone]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("night seat menu has Wake, Change character, Change alignment, Follow player and Empty seat, and hides Nominate until day", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const page = st.page;

			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await clickSeatTile(page, 1);
			let menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			for (const id of [
				"menu-wake",
				"menu-change-character",
				"menu-change-alignment",
				"menu-follow-player",
				"menu-empty-seat",
			]) {
				await expect(menu.getByTestId(id), id).toBeVisible();
			}
			await expect(menu.getByTestId("menu-follow-player")).toHaveText(
				/follow player/i,
			);
			await expect(menu.getByTestId("menu-nominate")).toBeHidden();
			const items = await menu
				.locator(".seat-menu-item:visible")
				.allTextContents();
			const order = items.map((text) => text.trim());
			const wake = order.indexOf("Wake");
			const changeCharacter = order.indexOf("Change character");
			const changeAlignment = order.indexOf("Change alignment");
			const followPlayer = order.indexOf("Follow player");
			const emptySeat = order.indexOf("Empty seat");
			expect(wake, JSON.stringify(order)).toBeGreaterThanOrEqual(0);
			expect(changeCharacter, JSON.stringify(order)).toBeGreaterThan(wake);
			expect(changeAlignment, JSON.stringify(order)).toBeGreaterThan(
				changeCharacter,
			);
			expect(followPlayer, JSON.stringify(order)).toBeGreaterThan(
				changeAlignment,
			);
			expect(emptySeat, JSON.stringify(order)).toBeGreaterThan(followPlayer);

			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			await page.keyboard.press("n");
			await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			await clickSeatTile(page, 1);
			menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await expect(menu.getByTestId("menu-nominate")).toBeVisible();
			await expect(menu.getByTestId("menu-wake")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("night card buttons never break a word, widening the grid or shrinking the label instead, at desktop and phone widths", async ({
		browser,
	}) => {
		for (const viewport of [DESKTOP, PHONE]) {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: BrowserContext | null = null;
			try {
				for (const [name, seatNumber] of [
					["Ines", 1],
					["Teo", 2],
					["Juno", 3],
					["Bram", 4],
					["Odile", 5],
				] as const) {
					const token = await apiJoin(host, { name, role: "player" });
					await apiClaim(host, token, seatNumber);
				}
				const st = await joinStoryteller(browser, host, "Rae", viewport);
				context = st.context;
				const page = st.page;
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);
				await clickSeatTile(page, 1);
				const seatMenu = page.getByTestId("seat-menu");
				await expect(seatMenu).toBeVisible();
				await seatMenu.getByTestId("menu-wake").click();
				await expect(page.getByTestId("seat-menu")).toHaveCount(0);
				await seatLocator(page, 1).getByTestId("awake-eye").click();
				const card = page.getByTestId("night-card");
				await expect(card).toBeVisible();
				const gridColumns = await card.evaluate((element) =>
					Array.from(
						element.querySelectorAll(".night-icon-row, .night-card-heading-row"),
					).map((row) => {
						const lefts = new Set(
							Array.from(row.children).map((child) =>
								Math.round(child.getBoundingClientRect().left),
							),
						);
						return { className: row.className, columns: lefts.size };
					}),
				);
				for (const row of gridColumns) {
					expect(
						row.columns,
						`${row.className} keeps a multi-column grid`,
					).toBeGreaterThanOrEqual(4);
				}

				const results = await card.evaluate((element) => {
					const buttons = Array.from(
						element.querySelectorAll<HTMLElement>(
							'[data-testid="night-icon"], [data-testid="night-card-heading"]',
						),
					);
					return buttons.map((button) => {
						const style = window.getComputedStyle(button);
						const words: Array<{
							word: string;
							rects: Array<{ top: number; left: number }>;
						}> = [];
						for (const node of Array.from(button.childNodes)) {
							if (node.nodeType !== Node.TEXT_NODE) continue;
							const text = node.textContent ?? "";
							for (const match of text.matchAll(/\S+/g)) {
								const range = document.createRange();
								range.setStart(node, match.index ?? 0);
								range.setEnd(node, (match.index ?? 0) + match[0].length);
								words.push({
									word: match[0],
									rects: Array.from(range.getClientRects()).map((rect) => ({
										top: rect.top,
										left: rect.left,
									})),
								});
							}
						}
						return {
							testid: button.dataset.testid,
							icon: button.dataset.icon ?? button.dataset.heading ?? "",
							text: (button.textContent ?? "").trim(),
							wordBreak: style.wordBreak,
							overflowWrap: style.overflowWrap,
							clientWidth: button.clientWidth,
							clientHeight: button.clientHeight,
							scrollWidth: button.scrollWidth,
							scrollHeight: button.scrollHeight,
							words,
						};
					});
				});
				expect(results.length).toBeGreaterThan(15);
				for (const result of results) {
					expect(
						["break-all", "break-word"],
						`${result.icon} word-break ${result.wordBreak}`,
					).not.toContain(result.wordBreak);
					expect(
						["anywhere", "break-word"],
						`${result.icon} overflow-wrap ${result.overflowWrap}`,
					).not.toContain(result.overflowWrap);
					expect(
						result.scrollWidth,
						`${result.icon} horizontal fit`,
					).toBeLessThanOrEqual(result.clientWidth + 1);
					expect(
						result.scrollHeight,
						`${result.icon} vertical fit`,
					).toBeLessThanOrEqual(result.clientHeight + 1);
					for (const word of result.words) {
						expect(word.rects.length, `${result.icon} "${word.word}" rects`)
							.toBeGreaterThan(0);
						const top = word.rects[0]?.top ?? 0;
						for (const rect of word.rects) {
							expect(
								Math.abs(rect.top - top),
								`${result.icon} breaks word "${word.word}" across lines`,
							).toBeLessThanOrEqual(1);
						}
					}
				}
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		}
	});

	test("storyteller tiles have no permanent amber border and are marked with a non-amber style", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await apiStoryteller(host, "Quinn");
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);

			const amber = { r: 240, g: 180, b: 90 };
			const parse = (color: string) => {
				const match = color.match(/rgba?\(([^)]+)\)/);
				if (!match) return null;
				const parts = match[1].split(/[,\s/]+/).map(Number);
				return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
			};
			const isAmber = (color: string) => {
				const value = parse(color);
				if (!value) return false;
				return (
					Math.abs(value.r - amber.r) < 45 &&
					Math.abs(value.g - amber.g) < 50 &&
					Math.abs(value.b - amber.b) < 50
				);
			};
			const isGoldName = (color: string) => {
				const value = parse(color);
				if (!value) return false;
				return value.r > value.g && value.g > value.b && value.r - value.b > 35;
			};

			const checkTiles = async (page: Page, label: string) => {
				const tiles = await page.locator(".storyteller-tile").evaluateAll(
					(elements) =>
						elements.map((tile) => {
							const square = tile.querySelector(".storyteller-square");
							const name = tile.querySelector(".storyteller-name");
							if (!square || !name) return null;
							const squareStyle = window.getComputedStyle(square);
							const nameStyle = window.getComputedStyle(name);
							return {
								borderColor: squareStyle.borderTopColor,
								borderWidth: Number.parseFloat(squareStyle.borderTopWidth),
								nameColor: nameStyle.color,
							};
						}),
				);
				expect(tiles.length, label).toBeGreaterThanOrEqual(2);
				for (const tile of tiles) {
					expect(tile, label).not.toBeNull();
					if (!tile) continue;
					expect(
						isAmber(tile.borderColor),
						`${label}: permanent amber border ${tile.borderColor}`,
					).toBe(false);
					const parsedBorder = parse(tile.borderColor);
					const hasOutline =
						tile.borderWidth > 0 &&
						parsedBorder !== null &&
						parsedBorder.a > 0 &&
						!isAmber(tile.borderColor);
					expect(
						hasOutline || isGoldName(tile.nameColor),
						`${label}: storyteller tile is marked with a non-amber outline or gold name`,
					).toBe(true);
				}
			};

			for (const page of [st.page, ines.page]) {
				await checkTiles(page, "day");
			}
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const page of [st.page, ines.page]) {
				await checkTiles(page, "night");
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("player night order shows the full script list with only that player's guessed names and no in-play or holder data", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const stToken = await apiStoryteller(host);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 3);
			contexts.push(teo.context);
			const tam = await joinSpectator(browser, host, "Tam");
			contexts.push(tam.context);
			const junoToken = await apiJoin(host, { name: "Juno", role: "player" });
			await apiClaim(host, junoToken, 2);
			const bramToken = await apiJoin(host, { name: "Bram", role: "player" });
			await apiClaim(host, bramToken, 4);
			const odileToken = await apiJoin(host, { name: "Odile", role: "player" });
			await apiClaim(host, odileToken, 5);

			await wsCommand(host, stToken, "character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await wsCommand(host, stToken, "character.assign", {
				seatNumber: 3,
				character: { id: "toxin-mixer", name: "Toxin Mixer", type: "minion" },
			});
			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await wsCommand(host, stToken, "seat.wake", { seatNumbers: [3] });

			const first = expectedNightOrder("first");
			const other = expectedNightOrder("other");
			expect(first.length).toBe(9);
			expect(other.length).toBe(10);

			const firstIds = async (page: Page) => {
				const nightOrder = page
					.getByTestId("right-panel")
					.getByTestId("night-order");
				await expect(nightOrder).toBeVisible();
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id]',
					),
				).toHaveCount(first.length);
				return nightOrder
					.locator(
						'[data-testid="night-order-step"][data-character-id]',
					)
					.evaluateAll((elements) =>
						elements.map((element) =>
							element.getAttribute("data-character-id"),
						),
					);
			};
			const otherIds = async (page: Page) => {
				const nightOrder = page
					.getByTestId("right-panel")
					.getByTestId("night-order");
				await nightOrder.getByTestId("night-order-tab-other").click();
				await expect(
					nightOrder.getByTestId("night-order-tab-other"),
				).toHaveAttribute("aria-pressed", "true");
				await expect(
					nightOrder.locator(
						'[data-testid="night-order-step"][data-character-id]',
					),
				).toHaveCount(other.length);
				return nightOrder
					.locator(
						'[data-testid="night-order-step"][data-character-id]',
					)
					.evaluateAll((elements) =>
						elements.map((element) =>
							element.getAttribute("data-character-id"),
						),
					);
			};

			// Storyteller sees holders, in-play and current data; save the list order.
			const stOrder = st.page
				.getByTestId("right-panel")
				.getByTestId("night-order");
			await expect(
				stOrder.locator(
					'[data-testid="night-order-step"][data-character-id="toxin-mixer"] [data-testid="night-order-holder"]',
				),
			).toContainText("Teo");
			const stFirstIds = await firstIds(st.page);
			expect(stFirstIds).toEqual(first.map((character) => character.id));

			// Player default right tab is the Night order, loaded without pressing C.
			const inesOrder = ines.page
				.getByTestId("right-panel")
				.getByTestId("night-order");
			await expect(inesOrder).toBeVisible();
			await expect(inesOrder).not.toContainText(
				/night order is available to the storytellers/i,
			);
			const inesFirstIds = await firstIds(ines.page);
			expect(inesFirstIds).toEqual(stFirstIds);
			const inesStepsText = await inesOrder.innerText();
			expect(inesStepsText).not.toMatch(/\b(?:Ines|Teo)\b/);

			// No in-play greying, holders, completion marks or current position for players.
			const stepAttributes = await inesOrder
				.locator('[data-testid="night-order-step"][data-character-id]')
				.evaluateAll((elements) =>
					elements.map((element) => ({
						id: element.getAttribute("data-character-id"),
						inPlay: element.getAttribute("data-in-play"),
						complete: element.getAttribute("data-complete"),
						current: element.getAttribute("data-current"),
						className: element.className,
						text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
					})),
				);
			for (const step of stepAttributes) {
				expect(step.inPlay, String(step.id)).toBeNull();
				expect(step.complete, String(step.id)).toBeNull();
				expect(step.current, String(step.id)).toBeNull();
				expect(step.className, String(step.id)).not.toMatch(
					/not-in-play|complete|current/,
				);
			}
			await expect(
				inesOrder.getByTestId("night-order-holder"),
			).toHaveCount(0);
			await expect(
				inesOrder.getByTestId("night-order-complete"),
			).toHaveCount(0);
			const inPlayStyle = await inesOrder
				.locator(
					'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
				)
				.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						opacity: style.opacity,
						color: style.color,
						backgroundColor: style.backgroundColor,
						borderColor: style.borderTopColor,
					};
				});
			const notInPlayStyle = await inesOrder
				.locator(
					'[data-testid="night-order-step"][data-character-id="cook"]',
				)
				.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						opacity: style.opacity,
						color: style.color,
						backgroundColor: style.backgroundColor,
						borderColor: style.borderTopColor,
					};
				});
			expect(inPlayStyle).toEqual(notInPlayStyle);
			const currentStyle = await inesOrder
				.locator(
					'[data-testid="night-order-step"][data-character-id="toxin-mixer"]',
				)
				.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						opacity: style.opacity,
						color: style.color,
						backgroundColor: style.backgroundColor,
						borderColor: style.borderTopColor,
					};
				});
			expect(currentStyle).toEqual(notInPlayStyle);

			// Other nights tab matches the storyteller order too.
			const stOtherIds = await otherIds(st.page);
			expect(stOtherIds).toEqual(other.map((character) => character.id));
			const inesOtherIds = await otherIds(ines.page);
			expect(inesOtherIds).toEqual(stOtherIds);

			// No "Guess a name" box: guessing works by tapping another player's token.
			await inesOrder.getByTestId("night-order-tab-first").click();
			await expect(
				inesOrder.getByTestId("night-order-tab-first"),
			).toHaveAttribute("aria-pressed", "true");
			await expect(inesOrder.locator("input")).toHaveCount(0);
			await expect(ines.page.getByPlaceholder("Guess a name")).toHaveCount(0);
			await expect(ines.page.getByLabel("Guess a name")).toHaveCount(0);
			await expect(
				ines.page.getByTestId("night-order-guess-input"),
			).toHaveCount(0);
			await expect(stOrder.locator("input")).toHaveCount(0);

			const picker = ines.page.getByTestId("guess-picker");
			const guessSeat = async (seatNumber: number, characterId: string) => {
				await seatLocator(ines.page, seatNumber)
					.getByTestId("guess-token")
					.click();
				await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
				await expect(picker).toBeVisible();
				await picker
					.locator(
						`[data-testid="character-option"][data-character-id="${characterId}"]`,
					)
					.click();
				await expect(picker).toHaveCount(0);
			};
			const wsSentMark = ines.capture.wsSent.length;
			const stMark = st.capture.wsFrames.length;
			const teoMark = teo.capture.wsFrames.length;

			// Tapping Odile's token opens the shared, grouped character picker.
			await seatLocator(ines.page, 5).getByTestId("guess-token").click();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(picker).toBeVisible();
			await expect(picker).toHaveAttribute("role", "dialog");
			await expect(picker.locator("h2")).toHaveCount(0);
			await expect(picker).not.toContainText(/guess for/i);
			const pickerLayout = await picker.evaluate((element) => ({
				hasCharacterPicker:
					element.querySelector(".character-picker") !== null,
				groups: Array.from(
					element.querySelectorAll(".character-group-heading"),
				).map((heading) => heading.textContent?.trim()),
				options: Array.from(
					element.querySelectorAll<HTMLElement>(
						'[data-testid="character-option"]',
					),
				).map((option) => option.dataset.characterId),
			}));
			expect(pickerLayout.hasCharacterPicker).toBe(true);
			expect(pickerLayout.groups).toEqual([
				"Townsfolk",
				"Outsiders",
				"Minions",
				"Demon",
				"Drifters",
			]);
			expect(pickerLayout.options).toEqual(expectedPickerCharacterIds());
			await picker
				.locator(
					'[data-testid="character-option"][data-character-id="clairvoyant"]',
				)
				.click();
			await expect(picker).toHaveCount(0);
			await guessSeat(2, "clairvoyant");
			await guessSeat(4, "toxin-mixer");
			const clairvoyantStep = inesOrder.locator(
				'[data-testid="night-order-step"][data-character-id="clairvoyant"]',
			);
			await expect(
				clairvoyantStep.getByTestId("night-order-guess"),
			).toHaveText(["Odile", "Juno"]);
			await expect(
				inesOrder
					.locator(
						'[data-testid="night-order-step"][data-character-id="toxin-mixer"]',
					)
					.getByTestId("night-order-guess"),
			).toHaveText(["Bram"]);
			await expect(
				seatLocator(ines.page, 5).getByTestId("guess-token"),
			).toContainText("Clairvoyant");
			await expect(
				seatLocator(ines.page, 2).getByTestId("guess-token"),
			).toContainText("Clairvoyant");
			await expect(
				seatLocator(ines.page, 4).getByTestId("guess-token"),
			).toContainText("Toxin Mixer");
			await expect(ines.page.getByTestId("claim-marker")).toHaveCount(0);
			await expect(ines.page.getByTestId("board")).not.toContainText("claim:");

			// Guesses persist across a tab round-trip and never leave this player's view.
			await inesOrder.getByTestId("night-order-tab-other").click();
			await expect(
				inesOrder.locator(
					'[data-testid="night-order-step"][data-character-id="clairvoyant"] [data-testid="night-order-guess"]',
				),
			).toHaveText(["Odile", "Juno"]);
			await inesOrder.getByTestId("night-order-tab-first").click();
			await expect(clairvoyantStep.getByTestId("night-order-guess")).toHaveText(
				["Odile", "Juno"],
			);

			const teoOrder = teo.page
				.getByTestId("right-panel")
				.getByTestId("night-order");
			await expect(teoOrder).toBeVisible();
			await expect(teoOrder.getByTestId("night-order-guess")).toHaveCount(0);
			await expect(teo.page.getByTestId("claim-marker")).toHaveCount(0);
			const teoText = await teoOrder.innerText();
			for (const guessed of ["Odile", "Juno", "Bram"]) {
				expect(teoText).not.toContain(guessed);
			}
			const stText = await stOrder.innerText();
			for (const guessed of ["Odile", "Juno", "Bram"]) {
				expect(stText).not.toContain(guessed);
			}
			await expect(stOrder.getByTestId("night-order-guess")).toHaveCount(0);
			await expect(st.page.getByTestId("claim-marker")).toHaveCount(0);
			await expect(st.page.getByTestId("guess-token")).toHaveCount(0);

			// Spectators see the same plain list with no guesses or claims.
			const tamOrder = tam.page
				.getByTestId("right-panel")
				.getByTestId("night-order");
			await expect(tamOrder).toBeVisible();
			await expect(
				tamOrder.locator(
					'[data-testid="night-order-step"][data-character-id]',
				),
			).toHaveCount(first.length);
			await expect(tamOrder.getByTestId("night-order-holder")).toHaveCount(0);
			await expect(
				tamOrder.getByTestId("night-order-complete"),
			).toHaveCount(0);
			await expect(tamOrder.getByTestId("night-order-guess")).toHaveCount(0);
			const tamSteps = await tamOrder
				.locator('[data-testid="night-order-step"][data-character-id]')
				.evaluateAll((elements) =>
					elements.map((element) => ({
						id: element.getAttribute("data-character-id"),
						inPlay: element.getAttribute("data-in-play"),
						complete: element.getAttribute("data-complete"),
						current: element.getAttribute("data-current"),
						className: element.className,
					})),
				);
			for (const step of tamSteps) {
				expect(step.inPlay, String(step.id)).toBeNull();
				expect(step.complete, String(step.id)).toBeNull();
				expect(step.current, String(step.id)).toBeNull();
				expect(step.className, String(step.id)).not.toMatch(
					/not-in-play|complete|current/,
				);
			}
			await expect(tam.page.getByTestId("guess-token")).toHaveCount(0);
			await expect(tam.page.getByTestId("claim-marker")).toHaveCount(0);
			const sentAfterMark = ines.capture.wsSent.slice(wsSentMark).join("\n");
			for (const guessed of ["Odile", "Juno", "Bram"]) {
				expect(sentAfterMark).not.toContain(guessed);
			}
			expect(sentAfterMark).not.toMatch(/claim|guess/i);
			for (const frame of [
				st.capture.wsFrames.slice(stMark).join("\n"),
				teo.capture.wsFrames.slice(teoMark).join("\n"),
			]) {
				expect(frame).not.toMatch(/claim\s*:|"claim"|"guess"/i);
			}

			// Leak check: the player's night-order view carries no in-play or holder data.
			const inesWire = ines.capture.wsFrames.join("\n");
			expect(inesWire).not.toMatch(
				/"inPlay"|"in-play"|"holder"|"holders"|"wokenBy"|"lastWokenSeat"/i,
			);
			expect(inesWire).not.toMatch(/"awake"\s*:/);
			expect(inesWire).not.toMatch(/toxin-mixer|toxin mixer/i);
			const teoWire = teo.capture.wsFrames.join("\n");
			expect(teoWire).not.toMatch(
				/"inPlay"|"in-play"|"holder"|"holders"|"wokenBy"|"lastWokenSeat"/i,
			);
			const apiWire = ines.capture.apiBodies.join("\n");
			expect(apiWire).not.toMatch(
				/"inPlay"|"in-play"|"holder"|"holders"|"wokenBy"|"lastWokenSeat"/i,
			);
			for (const joined of [st, ines, teo, tam]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player changes or removes a guess by tapping the token again and their own token keeps its existing behaviour", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const stToken = await apiStoryteller(host);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const inesOrder = ines.page
				.getByTestId("right-panel")
				.getByTestId("night-order");
			await expect(inesOrder).toBeVisible();
			const picker = ines.page.getByTestId("guess-picker");
			const teoSeat = seatLocator(ines.page, 2);
			const teoToken = teoSeat.getByTestId("guess-token");
			const altStep = inesOrder.locator(
				'[data-testid="night-order-step"][data-character-id="peeping-tom"]',
			);

			// Guess Teo as the Peeping Tom by tapping Teo's token.
			await expect(teoToken).toBeVisible();
			await teoToken.click();
			await expect(ines.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(picker).toBeVisible();
			await expect(picker.locator("h2")).toHaveCount(0);
			await expect(picker).not.toContainText(/guess for/i);
			await picker
				.locator(
					'[data-testid="character-option"][data-character-id="peeping-tom"]',
				)
				.click();
			await expect(picker).toHaveCount(0);
			await expect(teoToken).toContainText("Peeping Tom");
			await expect(teoSeat.getByTestId("claim-marker")).toHaveCount(0);
			await expect(teoSeat).not.toContainText("claim:");
			await expect(altStep.getByTestId("night-order-guess")).toHaveText([
				"Teo",
			]);

			// Tapping the token again changes the guess.
			await teoToken.click();
			await expect(picker).toBeVisible();
			await expect(picker.getByTestId("remove-guess")).toHaveText("Remove");
			await picker
				.locator(
					'[data-testid="character-option"][data-character-id="friar"]',
				)
				.click();
			await expect(picker).toHaveCount(0);
			await expect(teoToken).toContainText("Friar");
			await expect(teoToken).not.toContainText("Peeping Tom");
			await expect(teoSeat.getByTestId("claim-marker")).toHaveCount(0);
			await expect(altStep.getByTestId("night-order-guess")).toHaveCount(0);
			await inesOrder.getByTestId("night-order-tab-other").click();
			await expect(
				inesOrder.locator(
					'[data-testid="night-order-step"][data-character-id="friar"] [data-testid="night-order-guess"]',
				),
			).toHaveText(["Teo"]);

			// Tapping the token again can remove the guess.
			await teoToken.click();
			await expect(picker).toBeVisible();
			await expect(picker.getByTestId("remove-guess")).toHaveText("Remove");
			await picker.getByTestId("remove-guess").click();
			await expect(picker).toHaveCount(0);
			await expect(teoToken).not.toContainText("Friar");
			await expect(teoSeat.getByTestId("claim-marker")).toHaveCount(0);
			await expect(
				inesOrder.locator(
					'[data-testid="night-order-step"][data-character-id="friar"] [data-testid="night-order-guess"]',
				),
			).toHaveCount(0);

			// Own token keeps its existing behaviour: it has no guess target and its menu's Night card item opens the night card.
			await expect(
				seatLocator(ines.page, 1).getByTestId("guess-token"),
			).toHaveCount(0);
			await wsCommand(host, stToken, "phase.set", { phase: "night" });
			await wsCommand(host, stToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "got-it" }],
			});
			const panel = ines.page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await panel.getByTestId("player-night-card-close").click();
			await expect(panel).toHaveCount(0);
			await seatLocator(ines.page, 1).getByTestId("seat-tile").click();
			await ines.page.getByTestId("seat-menu").getByTestId("menu-night-card").click();
			await expect(panel).toBeVisible();
			await expect(picker).toHaveCount(0);
			await expect(teoSeat.getByTestId("claim-marker")).toHaveCount(0);
			for (const joined of [st, ines, teo, juno]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player's guessed token looks exactly like the official token for its character type", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const stToken = await apiStoryteller(host);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			for (const [name, seat] of [
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
				["Ash", 6],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seat);
			}
			const cases = [
				{
					seatNumber: 2,
					character: { id: "cook", name: "Cook", type: "townsfolk" },
				},
				{
					seatNumber: 3,
					character: { id: "alcoholic", name: "Alcoholic", type: "outsider" },
				},
				{
					seatNumber: 4,
					character: { id: "toxin-mixer", name: "Toxin Mixer", type: "minion" },
				},
				{
					seatNumber: 5,
					character: { id: "devil", name: "Devil", type: "demon" },
				},
				{
					seatNumber: 6,
					character: { id: "bandit", name: "Bandit", type: "traveller" },
				},
			] as const;
			for (const { seatNumber, character } of cases) {
				await wsCommand(host, stToken, "character.assign", {
					seatNumber,
					character,
				});
			}
			const tokenStyle = (locator: Locator) =>
				locator.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						borderStyle: style.borderTopStyle,
						borderColor: style.borderTopColor,
						backgroundImage: style.backgroundImage,
						backgroundColor: style.backgroundColor,
					};
				});
			for (const { seatNumber, character } of cases) {
				const official = seatLocator(st.page, seatNumber).getByTestId(
					"token-official",
				);
				await expect(official).toHaveText(character.name);
				const guessToken = seatLocator(ines.page, seatNumber).getByTestId(
					"guess-token",
				);
				await expect(guessToken).toBeVisible();
				await guessToken.click();
				const picker = ines.page.getByTestId("guess-picker");
				await expect(picker).toBeVisible();
				await picker
					.locator(
						`[data-testid="character-option"][data-character-id="${character.id}"]`,
					)
					.click();
				await expect(picker).toHaveCount(0);
				await expect(guessToken).toContainText(character.name);
				const [guessStyle, officialStyle] = await Promise.all([
					tokenStyle(guessToken),
					tokenStyle(official),
				]);
				expect(guessStyle, character.type).toEqual(officialStyle);
				expect(guessStyle.borderStyle, character.type).not.toBe("dashed");
			}
			for (const joined of [st, ines]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("users overlay lists spectators to storytellers, players and spectators", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await apiJoin(host, { name: "Quinn", role: "storyteller" });
			await apiJoin(host, { name: "Sora", role: "player" });
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const tam = await joinSpectator(browser, host, "Tam");
			contexts.push(tam.context);
			for (const [label, page] of [
				["storyteller", st.page],
				["player", ines.page],
				["spectator", tam.page],
			] as const) {
				await page.keyboard.press("u");
				const overlay = page.getByTestId("users-overlay");
				await expect(overlay, label).toBeVisible();
				const spectators = overlay.getByTestId("users-group-spectators");
				await expect(spectators, label).toContainText("Sora");
				await expect(spectators, label).toContainText("Tam");
				await expect(overlay).not.toContainText(
					/spectators are listed here for storytellers only/i,
				);
				await page.keyboard.press("Escape");
				await expect(overlay).toBeHidden();
			}
			for (const joined of [st, ines, tam]) {
				expect(joined.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("reminder chips show their source character and the reminder picker groups reminders under the character name", async ({
		browser,
	}) => {
		for (const viewport of [DESKTOP, PHONE]) {
			const phone = viewport.width <= 768;
			const host = await startHost({ name: "Thornfield", seats: 5 });
			const contexts: BrowserContext[] = [];
			try {
				for (const [name, seatNumber] of [
					["Ines", 1],
					["Teo", 2],
					["Juno", 3],
					["Bram", 4],
					["Odile", 5],
				] as const) {
					const token = await apiJoin(host, { name, role: "player" });
					await apiClaim(host, token, seatNumber);
				}
				const stToken = await apiStoryteller(host);
				const st = await joinStoryteller(browser, host, "Rae", viewport);
				contexts.push(st.context);
				const page = st.page;
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 1,
					character: {
						id: "laundry-attendant",
						name: "Laundry Attendant",
						type: "townsfolk",
					},
				});
				await wsCommand(host, stToken, "character.assign", {
					seatNumber: 2,
					character: { id: "detective", name: "Detective", type: "townsfolk" },
				});
				await expect(
					seatLocator(page, 1).getByTestId("token-official"),
				).toBeVisible();
				await expect(
					seatLocator(page, 2).getByTestId("token-official"),
				).toBeVisible();

				const addButton = seatLocator(page, 1).getByTestId("add-reminder");
				const openPicker = async () => {
					await addButton.click();
					const picker = page.getByTestId("reminder-picker");
					await expect(picker).toBeVisible();
					return picker;
				};
				let picker = await openPicker();
				const group = (id: string) =>
					picker.locator(
						`[data-testid="reminder-picker-group"][data-source-character-id="${id}"]`,
					);
				await expect(group("laundry-attendant")).toBeVisible();
				await expect(group("laundry-attendant")).toContainText(
					"Laundry Attendant",
				);
				await expect(
					group("laundry-attendant").locator(
						'[data-testid="reminder-option"][data-reminder-text="Wrong"]',
					),
				).toBeVisible();
				await expect(group("detective")).toBeVisible();
				await expect(group("detective")).toContainText("Detective");
				await expect(
					group("detective").locator(
						'[data-testid="reminder-option"][data-reminder-text="Wrong"]',
					),
				).toBeVisible();
				await expect(group("alcoholic")).toBeVisible();
				await expect(group("alcoholic")).toContainText("Alcoholic");
				await expect(
					group("alcoholic").locator(
						'[data-testid="reminder-option"][data-reminder-kind="global"][data-reminder-text="Is The Alcoholic"]',
					),
				).toBeVisible();

				await group("laundry-attendant")
					.locator(
						'[data-testid="reminder-option"][data-reminder-kind="character"][data-reminder-text="Wrong"]',
					)
					.click();
				await expect(picker).toBeHidden();
				picker = await openPicker();
				await group("detective")
					.locator(
						'[data-testid="reminder-option"][data-reminder-kind="character"][data-reminder-text="Wrong"]',
					)
					.click();
				await expect(picker).toBeHidden();
				picker = await openPicker();
				await group("alcoholic")
					.locator(
						'[data-testid="reminder-option"][data-reminder-kind="global"][data-reminder-text="Is The Alcoholic"]',
					)
					.click();
				await expect(picker).toBeHidden();
				picker = await openPicker();
				await picker.getByTestId("custom-reminder-input").fill("Checked 2");
				await picker.getByTestId("add-custom-reminder").click();
				await expect(picker).toBeHidden();

				const seat1 = seatLocator(page, 1);
				await expect(seat1.getByTestId("reminder-count-badge")).toHaveText(
					"4",
				);
				const chips = seat1.getByTestId("reminder-chip");
				await expect(chips).toHaveCount(4);
				const initialsInDom = await chips.evaluateAll((elements) =>
					elements.map((chip) => {
						const initialsElement = chip.querySelector(
							'[data-testid="reminder-source-initials"]',
						);
						const name = chip.querySelector(
							'[data-testid="reminder-source-name"]',
						);
						const text = chip.querySelector(
							'[data-testid="reminder-text"]',
						);
						return {
							kind: chip.getAttribute("data-reminder-kind"),
							reminderText: chip.getAttribute("data-reminder-text"),
							initials: (initialsElement?.textContent ?? "").trim(),
							name: (name?.textContent ?? "").trim(),
							text: (text?.textContent ?? "").trim(),
							id: chip.getAttribute("data-reminder-id"),
						};
					}),
				);
				const nonCustom = initialsInDom.filter(
					(chip) => chip.kind !== "custom",
				);
				expect(nonCustom).toHaveLength(3);
				const wrongChips = nonCustom.filter(
					(chip) => chip.reminderText === "Wrong",
				);
				expect(wrongChips).toHaveLength(2);
				expect(new Set(wrongChips.map((chip) => chip.id)).size).toBe(2);
				expect(wrongChips.map((chip) => chip.initials).sort()).toEqual([
					"DE",
					"LA",
				]);
				const globalChip = nonCustom.find(
					(chip) => chip.reminderText === "Is The Alcoholic",
				);
				expect(globalChip?.initials).toBe("AL");
				const customChip = initialsInDom.find(
					(chip) => chip.kind === "custom",
				);
				expect(customChip?.text).toBe("Checked 2");
				expect(customChip?.initials).toBe("");

				if (!phone) {
					await page.mouse.move(1, 1);
					await expect(
						seat1.locator('[data-testid="reminder-chip"]:visible'),
					).toHaveCount(4);
					const visible = await chips.evaluateAll((elements) =>
						elements.map((chip) => {
							const initialsElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-source-initials"]',
							);
							const nameElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-source-name"]',
							);
							const textElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-text"]',
							);
							const rect = (element: HTMLElement | null) =>
								element?.getBoundingClientRect() ?? null;
							const visibleBox = (element: HTMLElement | null) => {
								if (!element) return false;
								const style = window.getComputedStyle(element);
								const box = element.getBoundingClientRect();
								return (
									style.display !== "none" &&
									style.visibility !== "hidden" &&
									box.width > 0 &&
									box.height > 0
								);
							};
							const initialsStyle = initialsElement
								? window.getComputedStyle(initialsElement)
								: null;
							const chipStyle = window.getComputedStyle(chip);
							return {
								kind: chip.getAttribute("data-reminder-kind"),
								reminderText: chip.getAttribute("data-reminder-text"),
								initials: (initialsElement?.textContent ?? "").trim(),
								initialsVisible: visibleBox(initialsElement),
								nameVisible: visibleBox(nameElement),
								text: (textElement?.textContent ?? "").trim(),
								textVisible: visibleBox(textElement),
								textSize: textElement
									? Number.parseFloat(
											window.getComputedStyle(textElement).fontSize,
										)
									: 0,
								fontStyle: chipStyle.fontStyle,
								textFontStyle: textElement
									? window.getComputedStyle(textElement).fontStyle
									: "",
								borderStyle: chipStyle.borderStyle,
								outlineStyle: chipStyle.outlineStyle,
								initialsBox: rect(initialsElement),
								textBox: rect(textElement),
								initialsRadius: initialsStyle
									? Number.parseFloat(initialsStyle.borderTopLeftRadius)
									: 0,
							};
						}),
					);
					for (const chip of visible) {
						expect(chip.textVisible, `${chip.reminderText} text`).toBe(true);
						expect(chip.text).toBe(chip.reminderText);
						expect(
							chip.textSize,
							`${chip.reminderText} reminder text size`,
						).toBeGreaterThanOrEqual(11);
						expect(chip.nameVisible, `${chip.reminderText} full name`).toBe(
							false,
						);
						if (chip.kind !== "custom") {
							expect(chip.initialsVisible, `${chip.reminderText} initials`).toBe(
								true,
							);
							expect(chip.initials.length).toBe(2);
							expect(chip.initialsBox).not.toBeNull();
							expect(chip.textBox).not.toBeNull();
							if (chip.initialsBox && chip.textBox) {
								expect(
									Math.abs(chip.initialsBox.width - chip.initialsBox.height),
									`${chip.reminderText} round token`,
								).toBeLessThanOrEqual(2);
								expect(chip.initialsRadius).toBeGreaterThanOrEqual(
									chip.initialsBox.width / 2 - 1,
								);
								expect(
									chip.initialsBox.y + chip.initialsBox.height,
									`${chip.reminderText} text beneath the token`,
								).toBeLessThanOrEqual(chip.textBox.y + 2);
							}
						} else {
							expect(chip.initialsVisible).toBe(false);
							expect(`${chip.borderStyle} ${chip.outlineStyle}`).toContain(
								"dashed",
							);
							expect(
								chip.fontStyle === "italic" ||
									chip.textFontStyle === "italic",
								`${chip.reminderText} italic text`,
							).toBe(true);
						}
					}
					const visibleWrong = visible.filter(
						(chip) => chip.reminderText === "Wrong",
					);
					expect(visibleWrong.map((chip) => chip.initials).sort()).toEqual([
						"DE",
						"LA",
					]);
				} else {
					await countBadge(page, 1).click();
					const popup = page.getByTestId("reminder-popup");
					await expect(popup).toBeVisible();
					const popupChips = popup.getByTestId("reminder-chip");
					await expect(popupChips).toHaveCount(4);
					const visible = await popupChips.evaluateAll((elements) =>
						elements.map((chip) => {
							const initialsElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-source-initials"]',
							);
							const nameElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-source-name"]',
							);
							const textElement = chip.querySelector<HTMLElement>(
								'[data-testid="reminder-text"]',
							);
							const visibleBox = (element: HTMLElement | null) => {
								if (!element) return false;
								const style = window.getComputedStyle(element);
								const box = element.getBoundingClientRect();
								return (
									style.display !== "none" &&
									style.visibility !== "hidden" &&
									box.width > 0 &&
									box.height > 0
								);
							};
							const initialsStyle = initialsElement
								? window.getComputedStyle(initialsElement)
								: null;
							const initialsBox = initialsElement?.getBoundingClientRect();
							const textBox = textElement?.getBoundingClientRect();
							return {
								kind: chip.getAttribute("data-reminder-kind"),
								reminderText: chip.getAttribute("data-reminder-text"),
								id: chip.getAttribute("data-reminder-id"),
								initials: (initialsElement?.textContent ?? "").trim(),
								initialsVisible: visibleBox(initialsElement),
								nameVisible: visibleBox(nameElement),
								text: (textElement?.textContent ?? "").trim(),
								textVisible: visibleBox(textElement),
								initialsWidth: initialsBox?.width ?? 0,
								initialsHeight: initialsBox?.height ?? 0,
								initialsRadius: initialsStyle
									? Number.parseFloat(initialsStyle.borderTopLeftRadius)
									: 0,
								initialsRight: initialsBox?.right ?? 0,
								textLeft: textBox?.left ?? 0,
							};
						}),
					);
					for (const chip of visible) {
						expect(chip.textVisible, `${chip.reminderText} text`).toBe(true);
						if (chip.kind !== "custom") {
							expect(chip.initialsVisible, `${chip.reminderText} initials`).toBe(
								true,
							);
							expect(chip.initials.length).toBe(2);
							expect(chip.nameVisible).toBe(false);
							expect(
								Math.abs(chip.initialsWidth - chip.initialsHeight),
								`${chip.reminderText} circle`,
							).toBeLessThanOrEqual(2);
							expect(chip.initialsRadius).toBeGreaterThanOrEqual(
								chip.initialsWidth / 2 - 1,
							);
							expect(
								chip.initialsRight,
								`${chip.reminderText} initials before text`,
							).toBeLessThanOrEqual(chip.textLeft + 2);
						} else {
							expect(chip.initialsVisible).toBe(false);
							expect(chip.nameVisible).toBe(false);
						}
					}
					const visibleWrong = visible.filter(
						(chip) => chip.reminderText === "Wrong",
					);
					expect(visibleWrong).toHaveLength(2);
					expect(visibleWrong.map((chip) => chip.initials).sort()).toEqual([
						"DE",
						"LA",
					]);
					expect(new Set(visibleWrong.map((chip) => chip.id)).size).toBe(2);
				}
				expect(st.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		}
	});
});

test("PT2: on the phone, switching between every tab and back to Board, hiding each sheet with its own button, leaves the layout as loaded", async ({
	browser,
}) => {
	test.setTimeout(90_000);
	const host = await startHost({ name: "Thornfield", seats: 7 });
	const contexts: BrowserContext[] = [];
	try {
		const phone = await joinPlayer(browser, host, "Ines", 1, PHONE, {
			hasTouch: true,
			isMobile: true,
		});
		contexts.push(phone.context);
		const page = phone.page;
		const layout = () =>
			page.evaluate(() => {
				const box = (element: Element | null) => {
					if (!element) return null;
					const rect = element.getBoundingClientRect();
					return [
						Math.round(rect.x),
						Math.round(rect.y),
						Math.round(rect.width),
						Math.round(rect.height),
					];
				};
				return {
					view: document.querySelector("#table-view")?.className,
					board: box(document.querySelector('[data-testid="board"]')),
					topbar: box(document.querySelector('[data-testid="topbar"]')),
					tabs: box(document.querySelector('[data-testid="bottom-tabs"]')),
					handCard: box(document.querySelector('[data-testid="hand-card"]')),
					seats: Array.from(
						document.querySelectorAll('[data-testid="seat"]'),
					).map((seat) => box(seat.querySelector('[data-testid="seat-tile"]'))),
				};
			});
		const loaded = await layout();
		expect(loaded.board?.[2]).toBe(390);
		expect(loaded.tabs?.[2]).toBe(390);
		const tab = (label: string) =>
			page
				.getByTestId("bottom-tabs")
				.getByRole("button", { name: label, exact: true })
				.tap();
		const expectBoard = async () => {
			await expect(page.getByTestId("bottom-tabs")).toContainText("Board");
			expect(await layout(), "board after returning").toEqual(loaded);
		};

		const sheets: Array<[string, string, string]> = [
			["Characters", "#right-panel-hide", "#character-reference"],
			["Night order", "#right-panel-hide", "#night-order"],
			[
				"Voice",
				'[data-testid="voice-panel"] [data-action="hide-panel"]',
				'[data-testid="voice-panel"]',
			],
		];
		// Open each sheet, close it with the button inside it, return to Board.
		for (const [label, hideSelector, contentSelector] of sheets) {
			await tab(label);
			await expect(page.locator(contentSelector)).toBeVisible();
			await expect
				.poll(async () => (await layout()).view)
				.toContain(label === "Voice" ? "sheet-open" : "right-sheet-open");
			await page.locator(hideSelector).tap();
			await expect(page.locator(contentSelector)).toBeHidden();
			await tab("Board");
			await expectBoard();
		}
		// Text has no button of its own: the Board tab leaves it.
		await tab("Text");
		await expect(page.getByTestId("text-input")).toBeVisible();
		await tab("Board");
		await expectBoard();

		// Every sheet still opens after being hidden once.
		await tab("Characters");
		await expect(page.locator("#character-reference")).toBeVisible();
		await tab("Night order");
		await expect(page.locator("#night-order")).toBeVisible();
		await tab("Voice");
		await expect(page.locator('[data-testid="voice-panel"]')).toBeVisible();
		await tab("Text");
		await expect(page.getByTestId("text-input")).toBeVisible();
		await tab("Characters");
		await expect(page.locator("#character-reference")).toBeVisible();
		await tab("Board");
		await expectBoard();

		// A wider window and back keeps it too.
		await page.setViewportSize({ width: 900, height: 844 });
		await tab("Characters");
		await expect(page.locator("#character-reference")).toBeVisible();
		await page.setViewportSize(PHONE);
		await tab("Board");
		await expectBoard();
		expect(phone.capture.errors).toEqual([]);
	} finally {
		for (const context of contexts) await context.close();
		await host.stop();
	}
});

