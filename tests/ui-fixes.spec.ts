
import {
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	DESKTOP,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { clickSeatTile, seatLocator } from "./helpers/ui.js";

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
			await expect(page.locator(hideSelector)).toBeVisible();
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

		expect(phone.capture.errors).toEqual([]);
	} finally {
		for (const context of contexts) await context.close();
		await host.stop();
	}
});

