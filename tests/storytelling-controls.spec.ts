import {
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	type CapturedTraffic,
	DESKTOP,
	joinPlayer,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { seatLocator } from "./helpers/ui.js";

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
	return capture.wsFrames
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === type,
		);
}

function sentCommands(capture: CapturedTraffic): Array<Record<string, unknown>> {
	return capture.wsSent
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command",
		);
}

function ackedCommands(
	capture: CapturedTraffic,
	name: string,
): Array<Record<string, unknown>> {
	const acks = new Set(
		messagesOfType(capture, "ack")
			.filter((message) => message.ok === true)
			.map((message) => String(message?.clientMessageId)),
	);
	return sentCommands(capture).filter(
		(message) =>
			message.command === name &&
			acks.has(String(message.clientMessageId)),
	);
}

function lastView(capture: CapturedTraffic): Record<string, unknown> | null {
	const frames = capture.wsFrames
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

async function authTokenOf(capture: CapturedTraffic): Promise<string> {
	await expect
		.poll(() => capture.wsSent.some((raw) => parseMessage(raw)?.type === "auth"))
		.toBe(true);
	const auth = capture.wsSent
		.map(parseMessage)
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
	const clientMessageId = `controls-${wsCommandCounter}`;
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

async function apiJoin(
	host: RunningHost,
	name: string,
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name, role: "player" }),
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

async function openControlsMenu(
	page: Page,
	phone = false,
): Promise<Locator> {
	if (phone) {
		await page.getByTestId("toolbar-more").click();
		await expect(page.getByTestId("toolbar-more-menu")).toBeVisible();
	}
	await page.getByTestId("storytelling-controls").click();
	const menu = page.getByTestId("storytelling-controls-menu");
	await expect(menu).toBeVisible();
	return menu;
}

async function seedGameState(
	host: RunningHost,
	token: string,
	options: { nomination?: boolean; pointing?: boolean } = {},
): Promise<void> {
	await wsCommand(host, token, "character.assign", {
		seatNumber: 1,
		character: { id: "hero", name: "Hero", type: "townsfolk" },
	});
	await wsCommand(host, token, "character.assign", {
		seatNumber: 2,
		character: {
			id: "clairvoyant",
			name: "Clairvoyant",
			type: "townsfolk",
		},
	});
	await wsCommand(host, token, "bluff.set", {
		slot: 0,
		character: { id: "peeping-tom", name: "Peeping Tom", type: "townsfolk" },
	});
	await wsCommand(host, token, "reminder.add", {
		seatNumber: 1,
		reminder: { kind: "custom", text: "Checked" },
	});
	await wsCommand(host, token, "shroud.set", {
		seatNumber: 2,
		shrouded: true,
		publish: true,
	});
	await wsCommand(host, token, "timer.start", {
		durationSeconds: 300,
		title: "Discussion",
	});
	await wsCommand(host, token, "phase.set", { phase: "night" });
	await wsCommand(host, token, "seat.wake", { seatNumbers: [1] });
	await wsCommand(host, token, "night-card.send", {
		recipientNames: ["Ines"],
		message: [{ kind: "icon", icon: "good" }],
	});
	if (options.pointing) await wsCommand(host, token, "pointing.open", {});
	if (options.nomination) {
		await wsCommand(host, token, "nomination.open", {
			nominatorSeat: 1,
			nomineeSeat: 2,
		});
	}
}

async function expectSeededUi(
	page: Page,
	inesPage: Page,
): Promise<void> {
	await expect(
		seatLocator(page, 1).getByTestId("token-official"),
	).toHaveText("Hero");
	await expect(
		seatLocator(page, 1).getByTestId("reminder-count-badge"),
	).toBeVisible();
	await expect(seatLocator(page, 2).getByTestId("shroud")).toBeVisible();
	await expect(page.getByTestId("timer-display")).toContainText("Discussion");
	await expect(
		seatLocator(page, 1).getByTestId("awake-eye"),
	).toBeVisible();
	await expect(inesPage.getByTestId("player-night-card")).toBeVisible();
}

function redMarker(styles: string[]): boolean {
	return styles.some((style) => style.includes("255, 107, 122"));
}

test.describe("M3a.3 storytelling controls menu", () => {
	test("the storyteller toolbar shows one Storytelling controls button and no separate Pointing or Assign roles buttons, on desktop and phone", async ({
		browser,
	}) => {
		for (const variant of [
			{ name: "desktop", viewport: DESKTOP },
			{ name: "phone", viewport: PHONE },
		] as const) {
			const host = await startHost({ name: "Thornfield", seats: 5 });
			let context: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
				null;
			try {
				const st = await joinStoryteller(
					browser,
					host,
					"Rae",
					variant.viewport,
				);
				context = st.context;
				const page = st.page;
				const topbar = page.locator(".topbar");
				if (variant.name === "desktop") {
					await expect(
						page.getByRole("button", {
							name: "Storytelling controls",
							exact: true,
						}),
					).toHaveCount(1);
					await expect(
						page.getByTestId("storytelling-controls"),
					).toBeVisible();
					await expect(page.getByTestId("storytelling-controls")).toHaveText(
						"Storytelling controls",
					);
					for (const name of [
						"Pointing",
						"Assign roles",
						"Shuffle seats",
						"Clear game",
					]) {
						await expect(
							topbar.getByRole("button", { name, exact: true }),
							name,
						).toHaveCount(0);
					}
					await expect(page.getByTestId("toolbar-pointing")).toHaveCount(0);
					await expect(page.getByTestId("assign-roles")).toHaveCount(0);
				} else {
					await expect(page.getByTestId("storytelling-controls")).toBeHidden();
					await expect(topbar.locator("button:visible")).toHaveCount(2);
					const more = page.getByTestId("toolbar-more");
					await more.click();
					const menu = page.getByTestId("toolbar-more-menu");
					await expect(menu).toBeVisible();
					const controls = menu.getByTestId("storytelling-controls");
					await expect(controls).toBeVisible();
					await expect(controls).toHaveText("Storytelling controls");
					for (const name of ["Pointing", "Assign roles"]) {
						await expect(
							menu.getByRole("button", { name, exact: true }),
							name,
						).toHaveCount(0);
					}
					await expect(menu.getByTestId("toolbar-pointing")).toHaveCount(0);
					await expect(menu.getByTestId("assign-roles")).toHaveCount(0);

					await controls.click();
					const controlsMenu = page.getByTestId(
						"storytelling-controls-menu",
					);
					await expect(controlsMenu).toBeVisible();
					for (const [id, label] of [
						["clear-game", "Clear game"],
						["toolbar-pointing", "Pointing"],
						["assign-roles", "Assign roles"],
						["shuffle-seats", "Shuffle seats"],
						["undo-button", "Undo last action"],
					] as const) {
						await expect(controlsMenu.getByTestId(id), id).toBeVisible();
						await expect(controlsMenu.getByTestId(id), id).toHaveText(label);
					}
					await page.keyboard.press("Escape");
					await expect(controlsMenu).toHaveCount(0);
					const box = await topbar.boundingBox();
					expect(box).not.toBeNull();
					expect(box?.height ?? 999).toBeLessThanOrEqual(72);
				}
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		}
	});

	test("the Storytelling controls menu lists Clear game in red, Pointing, Assign roles, Shuffle seats and Undo", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		try {
			const st = await joinStoryteller(browser, host);
			context = st.context;
			const menu = await openControlsMenu(st.page);
			await expect(menu.locator("button")).toHaveText([
				"Clear game",
				"Pointing",
				"Assign roles",
				"Shuffle seats",
				"Undo last action",
			]);
			for (const [id, label] of [
				["clear-game", "Clear game"],
				["toolbar-pointing", "Pointing"],
				["assign-roles", "Assign roles"],
				["shuffle-seats", "Shuffle seats"],
				["undo-button", "Undo last action"],
			] as const) {
				const item = menu.getByTestId(id);
				await expect(item, id).toBeVisible();
				await expect(item, id).toHaveText(label);
				await expect(item, id).toBeEnabled();
			}
			const clearStyles = await menu
				.getByTestId("clear-game")
				.evaluate((element) => {
					const style = getComputedStyle(element);
					return [
						style.color,
						style.backgroundColor,
						style.borderTopColor,
					];
				});
			expect(redMarker(clearStyles)).toBe(true);

			await st.page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("Clear game opens a warning popup; Cancel and Esc each close it and change nothing", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		let inesContext: Awaited<ReturnType<typeof joinPlayer>>["context"] | null =
			null;
		let teoContext: Awaited<ReturnType<typeof joinPlayer>>["context"] | null =
			null;
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayer(browser, host, "Teo", 2);
			teoContext = teo.context;
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			await seedGameState(host, await authTokenOf(st.capture));
			await expectSeededUi(st.page, ines.page);
			const dialog = st.page.getByTestId("clear-game-dialog");
			const viewBefore = String(lastView(st.capture)?.gameId ?? "");
			expect(viewBefore.length).toBeGreaterThan(0);
			const commandsBefore = sentCommands(st.capture).length;

			let menu = await openControlsMenu(st.page);
			await menu.getByTestId("clear-game").click();
			await expect(dialog).toBeVisible();
			await expect(
				st.page.getByRole("dialog", { name: "Clear game" }),
			).toBeVisible();
			await expect(dialog).toContainText(/clear all game state/i);
			const cancel = dialog.getByTestId("cancel-clear-game");
			const confirm = dialog.getByTestId("confirm-clear-game");
			await expect(cancel).toHaveText("Cancel");
			await expect(confirm).toHaveText("Confirm");
			const confirmStyles = await confirm.evaluate((element) => {
				const style = getComputedStyle(element);
				return [style.color, style.backgroundColor, style.borderTopColor];
			});
			expect(redMarker(confirmStyles)).toBe(true);

			// Cancel closes the popup and changes nothing.
			await cancel.click();
			await expect(dialog).toHaveCount(0);
			expect(sentCommands(st.capture)).toHaveLength(commandsBefore);
			expect(String(lastView(st.capture)?.gameId)).toBe(viewBefore);
			await expectSeededUi(st.page, ines.page);

			// Esc closes the popup and changes nothing.
			menu = await openControlsMenu(st.page);
			await menu.getByTestId("clear-game").click();
			await expect(dialog).toBeVisible();
			await st.page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			expect(sentCommands(st.capture)).toHaveLength(commandsBefore);
			expect(String(lastView(st.capture)?.gameId)).toBe(viewBefore);
			await expectSeededUi(st.page, ines.page);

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

	test("Confirm clears the game like New game and every player stays seated", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		let inesContext: Awaited<ReturnType<typeof joinPlayer>>["context"] | null =
			null;
		let teoContext: Awaited<ReturnType<typeof joinPlayer>>["context"] | null =
			null;
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const teo = await joinPlayer(browser, host, "Teo", 2);
			teoContext = teo.context;
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			await seedGameState(host, await authTokenOf(st.capture), {
				pointing: true,
				nomination: true,
			});
			await expectSeededUi(st.page, ines.page);
			await expect(st.page.getByTestId("pointing-panel")).toBeVisible();
			await expect(st.page.getByTestId("nomination-clock")).toBeVisible();
			const oldGameId = String(lastView(st.capture)?.gameId ?? "");
			expect(oldGameId.length).toBeGreaterThan(0);

			const menu = await openControlsMenu(st.page);
			await menu.getByTestId("clear-game").click();
			const dialog = st.page.getByTestId("clear-game-dialog");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("confirm-clear-game").click();
			await expect(dialog).toHaveCount(0);

			await expect
				.poll(() => messagesOfType(st.capture, "new_game").length)
				.toBeGreaterThan(0);
			const newGame = messagesOfType(st.capture, "new_game")[0];
			expect(typeof newGame?.gameId).toBe("string");
			expect(newGame?.gameId).not.toBe(oldGameId);
			await expect
				.poll(() => String(lastView(st.capture)?.gameId))
				.toBe(newGame?.gameId);
			await expect
				.poll(() => String(lastView(ines.capture)?.gameId))
				.toBe(newGame?.gameId);
			await expect
				.poll(() => String(lastView(teo.capture)?.gameId))
				.toBe(newGame?.gameId);

			// Every reset surface is clear.
			await expect(st.page.getByTestId("token-official")).toHaveCount(0);
			await expect(st.page.getByTestId("reminder-count-badge")).toHaveCount(0);
			await expect(st.page.getByTestId("shroud")).toHaveCount(0);
			await expect(st.page.getByTestId("timer-display")).toHaveCount(0);
			await expect(st.page.getByTestId("awake-eye")).toHaveCount(0);
			await expect(st.page.getByTestId("pointing-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("nomination-clock")).toHaveCount(0);
			await expect(st.page.getByTestId("nomination-panel")).toHaveCount(0);
			await expect(st.page.getByTestId("victory-banner")).toHaveCount(0);
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"day",
			);
			const setupAfter = (
				lastView(st.capture) as {
					setup?: { bag?: unknown[]; bluffs?: unknown[] };
				} | null
			)?.setup;
			expect(setupAfter?.bluffs).toEqual([null, null, null]);
			expect(setupAfter?.bag ?? []).toEqual([]);

			// Everyone stays seated on every screen.
			for (const [page, name, seatNumber] of [
				[st.page, "Ines", 1],
				[st.page, "Teo", 2],
				[ines.page, "Ines", 1],
				[teo.page, "Teo", 2],
			] as const) {
				const seat = seatLocator(page, seatNumber);
				await expect(seat).toHaveAttribute("data-occupied", "true");
				await expect(seat.getByTestId("seat-nameplate")).toContainText(name);
			}
			await expect(st.page.getByTestId("seat")).toHaveCount(5);
			for (const page of [ines.page, teo.page]) {
				await expect(page.getByTestId("join-screen")).toBeHidden();
				await expect(page.getByTestId("player-night-card")).toHaveCount(0);
				await expect(page.getByTestId("shroud")).toHaveCount(0);
				await expect(page.getByTestId("timer-display")).toHaveCount(0);
				await expect(page.getByTestId("victory-banner")).toHaveCount(0);
			}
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

	test("Undo is an item in the Storytelling controls menu, not a toolbar button, and it undoes the last action", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		try {
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const page = st.page;
			const token = await authTokenOf(st.capture);
			const chip = () =>
				seatLocator(page, 1)
					.locator('[data-testid="reminder-chip"][data-reminder-text="Checked"]')
					.first();
			const placeReminder = async () => {
				await wsCommand(host, token, "reminder.add", {
					seatNumber: 1,
					reminder: { kind: "custom", text: "Checked" },
				});
				await expect(chip()).toBeVisible();
			};

			// On the board: no Undo button on the toolbar, only the menu item.
			await placeReminder();
			await expect(page.locator(".topbar").getByTestId("undo-button")).toHaveCount(
				0,
			);
			await expect(page.getByTestId("undo-button")).toHaveCount(0);
			let menu = await openControlsMenu(page);
			const undo = menu.getByTestId("undo-button");
			await expect(undo).toHaveText("Undo last action");
			await expect(undo).toBeEnabled();
			await undo.click();
			const dialog = page.getByTestId("undo-confirm");
			await expect(dialog).toBeVisible();
			await expect(dialog).toContainText("Rae");
			await expect(menu).toHaveCount(0);
			await dialog.getByTestId("cancel-undo").click();
			await expect(dialog).toHaveCount(0);
			await expect(chip()).toBeVisible();

			await openControlsMenu(page);
			await page
				.getByTestId("storytelling-controls-menu")
				.getByTestId("undo-button")
				.click();
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("confirm-undo").click();
			await expect(dialog).toHaveCount(0);
			await expect(chip()).toHaveCount(0);

			// With the role assignment screen open the same item works.
			await placeReminder();
			menu = await openControlsMenu(page);
			await menu.getByTestId("assign-roles").click();
			await expect(page.getByTestId("setup-screen")).toBeVisible();
			menu = await openControlsMenu(page);
			await menu.getByTestId("undo-button").click();
			await expect(dialog).toBeVisible();
			await expect(dialog).toContainText("Rae");
			await dialog.getByTestId("confirm-undo").click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByTestId("setup-screen")).toBeVisible();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await host.stop();
		}
	});

	test("Pointing and Assign roles open the same screens as before", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		let inesContext: Awaited<ReturnType<typeof joinPlayer>>["context"] | null =
			null;
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			inesContext = ines.context;
			const st = await joinStoryteller(browser, host);
			stContext = st.context;

			let menu = await openControlsMenu(st.page);
			await menu.getByTestId("assign-roles").click();
			const setup = st.page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			await expect(setup).toHaveAttribute("data-step", "characters");
			await st.page.keyboard.press("Escape");
			await expect(setup).toHaveCount(0);

			menu = await openControlsMenu(st.page);
			await menu.getByTestId("toolbar-pointing").click();
			await expect(st.page.getByTestId("pointing-panel")).toBeVisible();
			await expect(ines.page.getByTestId("pointing-panel")).toHaveCount(0);
			await st.page
				.getByTestId("pointing-panel")
				.getByTestId("pointing-close")
				.click();
			await expect(st.page.getByTestId("pointing-panel")).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await inesContext?.close();
			await host.stop();
		}
	});

	test("Shuffle seats is clickable between games and moves each seat's pieces with it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 8 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		try {
			const names = [
				"Ines",
				"Teo",
				"Bram",
				"Juno",
				"Priya",
				"Odile",
				"Kit",
				"Sora",
			];
			for (let index = 0; index < names.length; index += 1) {
				const token = await apiJoin(host, names[index] as string);
				await apiClaim(host, token, index + 1);
			}
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const raeToken = await authTokenOf(st.capture);
			await wsCommand(host, raeToken, "character.assign", {
				seatNumber: 1,
				character: { id: "hero", name: "Hero", type: "townsfolk" },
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
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toHaveText("Hero");
			await expect(
				seatLocator(st.page, 1).getByTestId("reminder-count-badge"),
			).toBeVisible();
			await expect(seatLocator(st.page, 2).getByTestId("shroud")).toBeVisible();

			const readSeatNames = async (): Promise<string[]> => {
				const result: string[] = [];
				for (let seatNumber = 1; seatNumber <= 8; seatNumber += 1) {
					result.push(
						(
							await seatLocator(st.page, seatNumber)
								.locator(".seat-name")
								.innerText()
						).trim(),
					);
				}
				return result;
			};
			const before = await readSeatNames();
			expect(before).toEqual(names);

			const menu = await openControlsMenu(st.page);
			await menu.getByTestId("shuffle-seats").click();
			await expect
				.poll(() => ackedCommands(st.capture, "seat.shuffle").length)
				.toBeGreaterThan(0);
			await expect
				.poll(async () => JSON.stringify(await readSeatNames()))
				.not.toBe(JSON.stringify(before));
			const after = await readSeatNames();
			expect([...after].sort()).toEqual([...before].sort());

			// The hero token, the reminder and the shroud moved with their seats.
			const heroSeat = after.indexOf(names[0] as string) + 1;
			const shroudedSeat = after.indexOf(names[1] as string) + 1;
			await expect(
				seatLocator(st.page, heroSeat).getByTestId("token-official"),
			).toHaveText("Hero");
			await expect(
				seatLocator(st.page, heroSeat)
					.locator('[data-testid="reminder-chip"]')
					.first(),
			).toHaveAttribute("data-reminder-text", "Checked");
			await expect(
				seatLocator(st.page, shroudedSeat).getByTestId("shroud"),
			).toBeVisible();
			for (let seatNumber = 1; seatNumber <= 8; seatNumber += 1) {
				const token = seatLocator(st.page, seatNumber).getByTestId(
					"token-official",
				);
				if (seatNumber === heroSeat) {
					await expect(token).toHaveCount(1);
				} else {
					await expect(token).toHaveCount(0);
				}
			}
			expect(st.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await host.stop();
		}
	});

	test("Shuffle seats is disabled during a game and enabled again after the victory reveal", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: Awaited<ReturnType<typeof joinStoryteller>>["context"] | null =
			null;
		try {
			const st = await joinStoryteller(browser, host);
			stContext = st.context;
			const raeToken = await authTokenOf(st.capture);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			let menu = await openControlsMenu(st.page);
			await expect(menu.getByTestId("shuffle-seats")).toBeDisabled();
			await expect(menu.getByTestId("assign-roles")).toHaveCount(0);
			await expect(menu.getByTestId("clear-game")).toBeEnabled();
			await expect(menu.getByTestId("toolbar-pointing")).toBeVisible();
			await menu
				.getByTestId("shuffle-seats")
				.evaluate((element) => (element as HTMLButtonElement).click());
			await st.page.waitForTimeout(200);
			expect(ackedCommands(st.capture, "seat.shuffle")).toHaveLength(0);
			await st.page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);

			// After the victory reveal the table is between games again.
			await wsCommand(host, raeToken, "reveal.start", {
				countdownSeconds: 300,
			});
			await expect(st.page.getByTestId("reveal-panel")).toBeVisible();
			await st.page.keyboard.press("w");
			const panel = st.page.getByTestId("game-result-panel");
			await expect(panel).toBeVisible();
			await panel.getByTestId("victory-good").click();
			await expect(panel).toHaveCount(0);
			await expect(st.page.getByTestId("victory-banner")).toBeVisible();

			menu = await openControlsMenu(st.page);
			await expect(menu.getByTestId("shuffle-seats")).toBeEnabled();
			await st.page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await host.stop();
		}
	});
});
