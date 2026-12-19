import { execFileSync } from "node:child_process";
import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	DESKTOP,
	PHONE,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
} from "./helpers/conversations.js";
import { type RunningHost, root, startHost } from "./helpers/host.js";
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

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		pronouns?: string;
		role: "storyteller" | "player" | "spectator";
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
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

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
			const soraCentre = sora.page.locator(".center-prompt");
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
				"toolbar-pointing",
				"reveal-grimoire",
				"undo-button",
				"game-result-button",
				"new-game-button",
				"open-users",
			]) {
				await expect(page.getByTestId(id)).toBeHidden();
			}
			await expect(page.locator('[data-action="add-seat"]')).toBeHidden();
			await expect(page.locator('[data-action="remove-seat"]')).toBeHidden();
			await expect(page.locator('[data-action="copy-link"]')).toBeHidden();

			// Every other action lives in the More menu.
			await moreButton.click();
			const menu = page.getByTestId("toolbar-more-menu");
			await expect(menu).toBeVisible();
			for (const id of [
				"toolbar-pointing",
				"reveal-grimoire",
				"undo-button",
				"game-result-button",
				"new-game-button",
				"open-users",
			]) {
				await expect(menu.getByTestId(id), id).toBeVisible();
			}
			await expect(menu.locator('[data-action="add-seat"]')).toBeVisible();
			await expect(menu.locator('[data-action="remove-seat"]')).toBeVisible();
			await expect(menu.locator('[data-action="copy-link"]')).toBeVisible();
			await menu.getByTestId("open-users").click();
			await expect(page.getByTestId("users-overlay")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("users-overlay")).toBeHidden();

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
});
