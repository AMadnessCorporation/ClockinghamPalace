import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { expectSpectatorsOnlyInUsersOverlayData } from "./helpers/spectator-leak.js";
import { seatLocator } from "./helpers/ui.js";

// Pin the connection value box so its mask covers the same area on every run.
const STABLE_CONNECTION_STYLE =
	".users-connection { display: inline-flex; justify-content: flex-end; width: 140px; }";

type PackCharacter = {
	id: string;
	name: string;
	team: string;
	ability: string;
};

const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

function readPack(): PackCharacter[] {
	return readdirSync(packCharactersDir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map(
			(file) =>
				JSON.parse(
					readFileSync(resolve(packCharactersDir, file), "utf8"),
				) as PackCharacter,
		);
}

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	apiBodies: string[];
	errors: string[];
};

function attachCapture(page: Page): CapturedTraffic {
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

async function joinApiParticipant(
	host: RunningHost,
	name: string,
	role: "storyteller" | "player",
	seatNumber?: number,
): Promise<string> {
	const token = await apiJoin(host, {
		name,
		role,
		...(role === "storyteller" ? { hostToken: host.hostToken } : {}),
	});
	if (seatNumber !== undefined) await apiClaim(host, token, seatNumber);
	return token;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport = DESKTOP,
) {
	const context = await browser.newContext({
		viewport,
		permissions: ["clipboard-read", "clipboard-write"],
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
	return { context, page, capture };
}

async function joinPlayerPage(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
	viewport = DESKTOP,
) {
	const context = await browser.newContext({
		viewport,
		permissions: ["clipboard-read", "clipboard-write"],
	});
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

async function expectGroup(
	overlay: Locator,
	key: string,
	count: number,
	names: string[],
): Promise<void> {
	const group = overlay.getByTestId(`users-group-${key}`);
	await expect(group).toBeVisible();
	await expect(group).toContainText(new RegExp(key, "i"));
	await expect(group).toContainText(new RegExp(`\\b${count}\\b`));
	for (const name of names) {
		await expect(group).toContainText(name);
	}
}

function squash(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

test.describe("M1a.8 users overlay and right tab", () => {
	test("the left panel lists nobody and U or the Users button opens the overlay with rows, groups and counts", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const joinUrl = await st.page
				.locator('[data-action="copy-link"]')
				.first()
				.getAttribute("data-join-url");
			expect(joinUrl).toBeTruthy();

			await joinApiParticipant(host, "Quinn", "storyteller");
			await joinApiParticipant(host, "Ines", "player", 1);
			await joinApiParticipant(host, "Teo", "player", 2);
			await joinApiParticipant(host, "Sora", "player");
			await joinApiParticipant(host, "Tam", "player");

			const voice = st.page.getByTestId("voice-panel");
			await expect(voice).toBeVisible();
			await expect(voice).toContainText(/voice/i);
			await expect(voice).toContainText(/text/i);
			for (const name of ["Rae", "Quinn", "Ines", "Teo", "Sora", "Tam"]) {
				await expect(voice).not.toContainText(name);
			}

			await st.page.keyboard.press("u");
			const overlay = st.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			await expect(overlay).toHaveAttribute("role", "dialog");
			await expect(overlay).toContainText("Thornfield");

			const copy = overlay.getByRole("button", { name: /copy link/i });
			await expect(copy).toBeVisible();
			await copy.click();
			await expect
				.poll(() => st.page.evaluate(() => navigator.clipboard.readText()))
				.toBe(joinUrl);

			const connection = overlay.getByTestId("users-host-connection");
			await expect(connection).toBeVisible();
			await expect(connection).toContainText(/connected/i);
			await expect(connection).toContainText(/\d+\s*ms/i);
			await expect(overlay).toContainText(/open to new players/i);

			const grimoire = overlay.getByTestId("users-grimoire-access");
			await expect(grimoire).toBeVisible();
			await expect(grimoire).toContainText(/grimoire access/i);
			await expect(grimoire).toContainText(/ask/i);

			const script = overlay.getByTestId("users-script");
			await expect(script).toContainText(/script/i);
			await expect(script).toContainText("Issues Arising");
			const phase = overlay.getByTestId("users-phase");
			await expect(phase).toContainText(/phase/i);
			await expect(phase).toContainText(/day|setup/i);

			await expectGroup(overlay, "storytellers", 2, ["Rae", "Quinn"]);
			await expectGroup(overlay, "players", 2, ["Ines", "Teo"]);
			await expectGroup(overlay, "spectators", 2, ["Sora", "Tam"]);

			await st.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();

			await st.page.getByTestId("open-users").click();
			await expect(overlay).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await st.page.keyboard.press("u");
			await expect(overlay).toBeVisible();
			await expect(overlay.getByTestId("users-phase")).toContainText(/night/i);
			await st.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await host.stop();
		}
	});

	test("a player's overlay lists spectators, hides grimoire access, and spectator names reach the player only in the overlay data", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let playerContext: BrowserContext | null = null;
		try {
			await joinApiParticipant(host, "Rae", "storyteller");
			await joinApiParticipant(host, "Sora", "player");
			await joinApiParticipant(host, "Tam", "player");
			await joinApiParticipant(host, "Teo", "player", 2);

			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const voice = player.page.getByTestId("voice-panel");
			for (const name of ["Rae", "Ines", "Teo", "Sora", "Tam"]) {
				await expect(voice).not.toContainText(name);
			}

			await player.page.keyboard.press("u");
			const overlay = player.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			await expectGroup(overlay, "storytellers", 1, ["Rae"]);
			await expectGroup(overlay, "players", 2, ["Ines", "Teo"]);
			await expectGroup(overlay, "spectators", 2, ["Sora", "Tam"]);
			await expect(overlay).not.toContainText(
				/spectators are listed here for storytellers only/i,
			);
			await expect(overlay.getByTestId("users-grimoire-access")).toHaveCount(
				0,
			);
			await expect(overlay).not.toContainText(/grimoire access/i);
			await expect(overlay.getByTestId("users-script")).toContainText(
				"Issues Arising",
			);
			await expect(overlay.getByTestId("users-phase")).toContainText(/phase/i);
			await expect(
				overlay.getByTestId("users-host-connection"),
			).toContainText(/\d+\s*ms/i);
			await expect(overlay).toContainText(/open to new players/i);

			await expect
				.poll(() => player.capture.wsFrames.length)
				.toBeGreaterThan(0);
			await expect
				.poll(() => player.capture.apiBodies.length)
				.toBeGreaterThan(0);
			await player.page.waitForTimeout(100);

			const allWire = [
				...player.capture.wsFrames,
				...player.capture.apiBodies,
			].join("\n");
			expect(allWire).not.toMatch(/grimoire[\s_-]*access/i);
			expectSpectatorsOnlyInUsersOverlayData(player.capture, ["Sora", "Tam"]);

			const boardText = await player.page.getByTestId("board").innerText();
			expect(boardText).not.toContain("Sora");
			expect(boardText).not.toContain("Tam");

			await player.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();
			const tableText = await player.page.getByTestId("table").innerText();
			expect(tableText).not.toContain("Sora");
			expect(tableText).not.toContain("Tam");

			for (const endpoint of [
				`${host.url}/api/table`,
				`${host.url}/api/tables/${host.tableId}`,
			]) {
				const res = await fetch(endpoint);
				expect(res.status).toBe(200);
				const raw = await res.text();
				expect(raw).not.toContain("Sora");
				expect(raw).not.toContain("Tam");
				expect(raw).not.toMatch(/grimoire[\s_-]*access/i);
			}
			expect(player.capture.errors).toEqual([]);
		} finally {
			await playerContext?.close();
			await host.stop();
		}
	});

	test("C and O switch the right tab between the character reference and the night order", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let playerContext: BrowserContext | null = null;
		try {
			await joinApiParticipant(host, "Rae", "storyteller");
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const page = player.page;

			const rightPanel = page.getByTestId("right-panel");
			await expect(rightPanel).toBeVisible();
			await expect(
				rightPanel.getByTestId("night-order"),
			).toBeVisible();
			await expect(rightPanel).toContainText(/night order/i);
			await expect(rightPanel.getByTestId("character-reference")).toHaveCount(
				0,
			);
			await expect(
				rightPanel.getByRole("button", { name: /characters/i }),
			).toBeVisible();
			await expect(
				rightPanel.getByRole("button", { name: /night order/i }),
			).toBeVisible();

			await page.keyboard.press("c");
			const reference = page.getByTestId("character-reference");
			await expect(reference).toBeVisible();
			await expect(reference).toContainText("Issues Arising");
			await expect(reference).not.toContainText(
				"Scroll for every type, then Drifters",
			);
			await expect(reference.getByTestId("character-reference-list")).toBeVisible();
			await expect(
				rightPanel.getByTestId("night-order"),
			).toHaveCount(0);

			const groups = reference.getByTestId("reference-group");
			await expect(groups).toHaveCount(5);
			const groupInfo = await groups.evaluateAll((elements) =>
				elements.map((element) => ({
					type: (element as HTMLElement).dataset.type ?? "",
					text: element.textContent ?? "",
				})),
			);
			expect(groupInfo.map((group) => group.type)).toEqual([
				"townsfolk",
				"outsider",
				"minion",
				"demon",
				"drifter",
			]);
			const headings = [
				/townsfolk/i,
				/outsiders/i,
				/minions/i,
				/demon/i,
				/drifters/i,
			];
			for (let index = 0; index < headings.length; index += 1) {
				expect(groupInfo[index].text).toMatch(headings[index]);
			}

			const pack = readPack();
			const expectedTypes = [
				"townsfolk",
				"outsider",
				"minion",
				"demon",
				"drifter",
			];
			for (const type of expectedTypes) {
				const expected = pack.filter(
					(character) => character.team === type,
				);
				const group = reference.locator(
					`[data-testid="reference-group"][data-type="${type}"]`,
				);
				const entries = group.getByTestId("reference-character");
				await expect(entries).toHaveCount(expected.length);
				for (const character of expected) {
					const entry = group.locator(
						`[data-testid="reference-character"][data-character-id="${character.id}"]`,
					);
					await expect(entry, `${type}: ${character.id}`).toHaveCount(1);
					const entryText = squash(await entry.innerText());
					expect(entryText).toContain(squash(character.name));
					expect(entryText).toContain(squash(character.ability));
					const icon = entry.getByTestId("reference-character-icon");
					await expect(icon).toBeVisible();
					const iconInfo = await icon.evaluate((element) => {
						const box = element.getBoundingClientRect();
						return {
							text: (element.textContent ?? "").trim(),
							hasGraphic: element.querySelector("svg, img") !== null,
							width: box.width,
							height: box.height,
						};
					});
					expect(
						iconInfo.text.length > 0 || iconInfo.hasGraphic,
						`${character.id} icon should be drawn`,
					).toBe(true);
					expect(iconInfo.width).toBeGreaterThanOrEqual(20);
					expect(iconInfo.height).toBeGreaterThanOrEqual(20);
				}
			}

			const list = reference.getByTestId("character-reference-list");
			await expect(list).toBeVisible();
			const scrollInfo = await list.evaluate((element) => ({
				overflowY: window.getComputedStyle(element).overflowY,
				scrollHeight: element.scrollHeight,
				clientHeight: element.clientHeight,
			}));
			expect(["auto", "scroll"]).toContain(scrollInfo.overflowY);
			expect(scrollInfo.scrollHeight).toBeGreaterThan(scrollInfo.clientHeight);
			const drifter = reference.locator(
				'[data-testid="reference-character"][data-character-id="poboy"]',
			);
			await drifter.scrollIntoViewIfNeeded();
			await expect(drifter).toBeInViewport();

			await page.keyboard.press("o");
			await expect(
				rightPanel.getByTestId("night-order"),
			).toBeVisible();
			await expect(reference).toHaveCount(0);

			await rightPanel.getByRole("button", { name: /characters/i }).click();
			await expect(reference).toBeVisible();
			await rightPanel.getByRole("button", { name: /night order/i }).click();
			await expect(
				rightPanel.getByTestId("night-order"),
			).toBeVisible();
			expect(player.capture.errors).toEqual([]);
		} finally {
			await playerContext?.close();
			await host.stop();
		}
	});

	test("character descriptions and night order steps clear the scrollbar without clipping at desktop and phone widths", async ({
		browser,
	}) => {
		for (const variant of [
			{ name: "desktop", viewport: DESKTOP },
			{ name: "phone", viewport: PHONE },
		] as const) {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let playerContext: BrowserContext | null = null;
			try {
				await joinApiParticipant(host, "Rae", "storyteller");
				const player = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				playerContext = player.context;
				const page = player.page;
				if (variant.name === "phone") {
					await page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^characters/i })
						.click();
				} else {
					await page.keyboard.press("c");
				}
				const reference = page.getByTestId("character-reference");
				await expect(reference).toBeVisible();
				const entries = await reference
					.getByTestId("character-reference-list")
					.evaluate((list) => {
						const listRect = list.getBoundingClientRect();
						return Array.from(
							list.querySelectorAll<HTMLElement>(
								'[data-testid="reference-character"]',
							),
						).map((entry) => {
							const ability = entry.querySelector<HTMLElement>(
								".reference-character-ability",
							);
							const rect = entry.getBoundingClientRect();
							return {
								gap: listRect.right - rect.right,
								clipped:
									ability !== null &&
									ability.scrollWidth > ability.clientWidth + 1,
							};
						});
					});
				expect(entries.length).toBeGreaterThan(0);
				for (const entry of entries) {
					expect(entry.clipped).toBe(false);
					expect(entry.gap).toBeGreaterThanOrEqual(15);
				}

				if (variant.name === "phone") {
					await page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^night order/i })
						.click();
				} else {
					await page.keyboard.press("o");
				}
				const nightOrder = page.getByTestId("night-order");
				await expect(nightOrder).toBeVisible();
				const steps = await nightOrder.evaluate((element) => {
					const stepsEl = element.querySelector<HTMLElement>(
						".night-order-steps",
					);
					if (!stepsEl) throw new Error("night-order-steps missing");
					const stepsRect = stepsEl.getBoundingClientRect();
					return Array.from(
						stepsEl.querySelectorAll<HTMLElement>(
							'[data-testid="night-order-step"]',
						),
					).map((step) => {
						const rect = step.getBoundingClientRect();
						return {
							gap: stepsRect.right - rect.right,
							overflow: step.scrollWidth > step.clientWidth + 1,
						};
					});
				});
				expect(steps.length).toBeGreaterThan(0);
				for (const step of steps) {
					expect(step.overflow).toBe(false);
					expect(step.gap).toBeGreaterThanOrEqual(15);
				}
				expect(player.capture.errors).toEqual([]);
			} finally {
				await playerContext?.close();
				await host.stop();
			}
		}
	});

	test("on phones the panels open as bottom-tab sheets and U opens the overlay", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let playerContext: BrowserContext | null = null;
		try {
			await joinApiParticipant(host, "Rae", "storyteller");
			await joinApiParticipant(host, "Teo", "player", 2);
			await joinApiParticipant(host, "Sora", "player");
			const player = await joinPlayerPage(browser, host, "Ines", 1, PHONE);
			playerContext = player.context;
			const page = player.page;

			const bottomTabs = page.getByTestId("bottom-tabs");
			await expect(bottomTabs).toBeVisible();
			await expect(page.getByTestId("voice-panel")).toBeHidden();
			await expect(page.getByTestId("right-panel")).toBeHidden();
			for (const name of [
				/^board$/i,
				/^voice$/i,
				/^text$/i,
				/^characters/i,
				/^night order/i,
			]) {
				await expect(
					bottomTabs.getByRole("button", { name }),
					String(name),
				).toBeVisible();
			}

			await bottomTabs.getByRole("button", { name: /^characters/i }).click();
			const reference = page.getByTestId("character-reference");
			await expect(reference).toBeVisible();
			await expect(reference).toContainText("Issues Arising");

			await bottomTabs.getByRole("button", { name: /^night order/i }).click();
			await expect(
				page.getByTestId("night-order"),
			).toBeVisible();
			await expect(reference).toHaveCount(0);

			await page.keyboard.press("c");
			await expect(reference).toBeVisible();
			await page.keyboard.press("o");
			await expect(
				page.getByTestId("night-order"),
			).toBeVisible();
			await bottomTabs.getByRole("button", { name: /^board$/i }).click();
			await expect(page.getByTestId("right-panel")).toBeHidden();

			await bottomTabs.getByRole("button", { name: /^voice$/i }).click();
			const voice = page.getByTestId("voice-panel");
			await expect(voice).toBeVisible();
			for (const name of ["Rae", "Ines", "Teo", "Sora"]) {
				await expect(voice).not.toContainText(name);
			}
			await bottomTabs.getByRole("button", { name: /^board$/i }).click();
			await expect(voice).toBeHidden();

			await page.getByTestId("open-users").click();
			const overlay = page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			const box = await overlay.boundingBox();
			expect(box).not.toBeNull();
			if (box) {
				expect(box.x).toBeGreaterThanOrEqual(0);
				expect(box.y).toBeGreaterThanOrEqual(0);
				expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width + 1);
				expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height + 1);
			}
			await expect(overlay.getByTestId("users-script")).toContainText(
				"Issues Arising",
			);
			await expect(overlay.getByTestId("users-phase")).toContainText(/phase/i);
			await expectGroup(overlay, "players", 2, ["Ines", "Teo"]);
			await expectGroup(overlay, "spectators", 1, ["Sora"]);
			await expect(overlay).not.toContainText(
				/spectators are listed here for storytellers only/i,
			);
			await page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();
			const phoneTableText = await page.getByTestId("table").innerText();
			expect(phoneTableText).not.toContain("Sora");
			expect(player.capture.errors).toEqual([]);
		} finally {
			await playerContext?.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", viewport: DESKTOP },
		{ name: "phone", viewport: PHONE },
	] as const;

	for (const variant of variants) {
		test(`main screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			let playerContext: BrowserContext | null = null;
			try {
				await joinApiParticipant(host, "Rae", "storyteller");
				await joinApiParticipant(host, "Quinn", "storyteller");
				await joinApiParticipant(host, "Teo", "player", 2);
				await joinApiParticipant(host, "Juno", "player", 3);
				await joinApiParticipant(host, "Bram", "player", 4);
				await joinApiParticipant(host, "Sora", "player");
				await joinApiParticipant(host, "Tam", "player");
				const player = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				playerContext = player.context;
				const page = player.page;
				if (variant.name === "desktop") {
					await expect(page.getByTestId("right-panel")).toBeVisible();
					await expect(
						page.getByTestId("night-order"),
					).toBeVisible();
				} else {
					await expect(page.getByTestId("right-panel")).toBeHidden();
					await expect(page.getByTestId("bottom-tabs")).toBeVisible();
				}
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(`main-${variant.name}.png`, {
					animations: "disabled",
					maxDiffPixels: 20,
				});
				expect(player.capture.errors).toEqual([]);
			} finally {
				await playerContext?.close();
				await host.stop();
			}
		});

		test(`users overlay at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			let playerContext: BrowserContext | null = null;
			try {
				await joinApiParticipant(host, "Rae", "storyteller");
				await joinApiParticipant(host, "Quinn", "storyteller");
				await joinApiParticipant(host, "Teo", "player", 2);
				await joinApiParticipant(host, "Juno", "player", 3);
				await joinApiParticipant(host, "Bram", "player", 4);
				await joinApiParticipant(host, "Sora", "player");
				await joinApiParticipant(host, "Tam", "player");
				const player = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				playerContext = player.context;
				const page = player.page;
				await page.keyboard.press("u");
				const overlay = page.getByTestId("users-overlay");
				await expect(overlay).toBeVisible();
				await expect(
					overlay.getByTestId("users-host-connection"),
				).toContainText(/\d+\s*ms/i);
				await expectGroup(overlay, "players", 4, ["Ines", "Teo"]);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await page.addStyleTag({ content: STABLE_CONNECTION_STYLE });
				await expect(page).toHaveScreenshot(
					`users-overlay-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [page.locator(".users-connection")],
					},
				);
				expect(player.capture.errors).toEqual([]);
			} finally {
				await playerContext?.close();
				await host.stop();
			}
		});

		test(`characters reference at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 7 });
			let playerContext: BrowserContext | null = null;
			try {
				await joinApiParticipant(host, "Rae", "storyteller");
				await joinApiParticipant(host, "Quinn", "storyteller");
				await joinApiParticipant(host, "Teo", "player", 2);
				await joinApiParticipant(host, "Juno", "player", 3);
				await joinApiParticipant(host, "Bram", "player", 4);
				await joinApiParticipant(host, "Sora", "player");
				await joinApiParticipant(host, "Tam", "player");
				const player = await joinPlayerPage(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				playerContext = player.context;
				const page = player.page;
				await page.keyboard.press("c");
				const reference = page.getByTestId("character-reference");
				await expect(reference).toBeVisible();
				await expect(reference).toContainText("Poboy");
				const list = reference.getByTestId("character-reference-list");
				await list.evaluate((element) => {
					element.scrollTop = 0;
				});
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`characters-reference-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(player.capture.errors).toEqual([]);
			} finally {
				await playerContext?.close();
				await host.stop();
			}
		});
	}
});
