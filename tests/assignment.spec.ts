import { execFileSync } from "node:child_process";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";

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

function commandsSent(
	capture: CapturedTraffic,
	from = 0,
): Array<Record<string, unknown>> {
	return capture.sent
		.slice(from)
		.map(parseMessage)
		.filter(
			(message): message is Record<string, unknown> =>
				message?.type === "command",
		);
}

async function waitForNextEvent(
	capture: CapturedTraffic,
	from: number,
): Promise<void> {
	await expect
		.poll(() =>
			capture.received
				.slice(from)
				.map(parseMessage)
				.some((message) => message?.type === "event"),
		)
		.toBe(true);
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	options: {
		viewport?: { width: number; height: number };
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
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
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

async function joinPlayerViaApi(
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<string> {
	const joinRes = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name, role: "player" }),
	});
	expect(joinRes.ok).toBe(true);
	const joined = (await joinRes.json()) as { token: string };
	const claimRes = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${joined.token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(claimRes.ok).toBe(true);
	return joined.token;
}

function setupScreen(page: Page): Locator {
	return page.getByTestId("setup-screen");
}

function characterRow(page: Page, id: string): Locator {
	return setupScreen(page).locator(
		`[data-testid="setup-character"][data-character-id="${id}"]`,
	);
}

function addButton(page: Page, id: string): Locator {
	return characterRow(page, id).getByTestId("setup-character-add");
}

async function openSetup(page: Page): Promise<Locator> {
	await page.keyboard.press("5");
	const setup = setupScreen(page);
	await expect(setup).toBeVisible();
	await expect(setup).toHaveAttribute("data-step", "characters");
	await expect(setup.getByTestId("setup-character").first()).toBeVisible();
	return setup;
}

async function openSeatEditor(page: Page): Promise<Locator> {
	await page.keyboard.press("1");
	const setup = setupScreen(page);
	await expect(setup).toBeVisible();
	await expect(setup).toHaveAttribute("data-step", "seats");
	const editor = setup.getByTestId("seat-editor");
	await expect(editor).toBeVisible();
	return editor;
}

function bagChip(page: Page, id: string): Locator {
	return setupScreen(page).locator(
		`[data-testid="setup-bag-chip"][data-character-id="${id}"]`,
	);
}

async function addCharacter(page: Page, id: string): Promise<void> {
	const before = await bagChip(page, id).count();
	await addButton(page, id).click();
	await expect(bagChip(page, id)).toHaveCount(before + 1);
}

function bluffSelect(page: Page, slot: number): Locator {
	return setupScreen(page).locator(
		`[data-testid="bluff-select"][data-slot="${slot}"]`,
	);
}

function setupSeatRow(page: Page, seatNumber: number): Locator {
	return setupScreen(page).locator(
		`[data-testid="setup-seat-row"][data-seat="${seatNumber}"]`,
	);
}

function seatOfficial(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId("setup-seat-official");
}

function seatShown(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId("setup-seat-shown");
}

function officialSelect(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId(
		"setup-seat-official-select",
	);
}

function shownSelect(page: Page, seatNumber: number): Locator {
	return setupSeatRow(page, seatNumber).getByTestId("setup-seat-shown-select");
}

const CHARACTER_NAMES: Record<string, string> = {
	clairvoyant: "Clairvoyant",
	devil: "Devil",
	cook: "Cook",
	altruist: "Altruist",
};

test.describe("M1b.2 assignment", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("key 1 opens the seat editor for storytellers only; it reorders, shuffles, adds up to 20 and removes seats", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			await joinPlayerViaApi(host, "Teo", 2);
			await joinPlayerViaApi(host, "Juno", 3);

			// Key 1 does nothing for players and sends no command.
			const playerMark = player.capture.sent.length;
			await player.page.keyboard.press("1");
			await expect(setupScreen(player.page)).toHaveCount(0);
			await expect(player.page.getByTestId("seat-editor")).toHaveCount(0);
			expect(commandsSent(player.capture, playerMark)).toEqual([]);

			const editor = await openSeatEditor(st.page);
			const rows = editor.getByTestId("seat-editor-row");
			const row = (seatNumber: number) =>
				editor.locator(
					`[data-testid="seat-editor-row"][data-seat="${seatNumber}"]`,
				);
			await expect(rows).toHaveCount(6);
			await expect(row(1)).toContainText("Ines");
			await expect(row(2)).toContainText("Teo");
			await expect(row(3)).toContainText("Juno");

			// Reorder: move seat 3 up to seat 2, then seat 2 up to seat 1.
			await row(3).getByTestId("seat-editor-move-up").click();
			await expect(row(2)).toContainText("Juno");
			await expect(row(3)).toContainText("Teo");
			await expect(row(1).getByTestId("seat-editor-move-up")).toBeDisabled();
			await expect(row(6).getByTestId("seat-editor-move-down")).toBeDisabled();
			await row(2).getByTestId("seat-editor-move-up").click();
			await expect(row(1)).toContainText("Juno");
			await expect(row(2)).toContainText("Ines");
			expect(
				commandsSent(st.capture)
					.filter((command) => command.command === "seat.reorder")
					.map((command) => command.payload),
			).toEqual([
				{ seatNumber: 3, direction: "up" },
				{ seatNumber: 2, direction: "up" },
			]);

			// Shuffle leaves every player on a distinct seat.
			const shuffleMark = st.capture.received.length;
			await editor.getByTestId("seat-editor-shuffle").click();
			await waitForNextEvent(st.capture, shuffleMark);
			expect(
				commandsSent(st.capture).some(
					(command) => command.command === "seat.shuffle",
				),
			).toBe(true);

			// Add seats up to the maximum of 20.
			const add = editor.getByTestId("seat-editor-add");
			await expect(add).toBeEnabled();
			for (let count = 7; count <= 20; count += 1) {
				await add.click();
				await expect(rows).toHaveCount(count);
			}
			await expect(add).toBeDisabled();
			const names = await rows.allTextContents();
			for (const name of ["Ines", "Teo", "Juno"]) {
				expect(
					names.filter((text) => text.includes(name)),
					name,
				).toHaveLength(1);
			}

			// Remove seats down to the minimum of 5.
			for (let count = 19; count >= 5; count -= 1) {
				const last = row(count + 1);
				await last.getByTestId("seat-editor-remove").click();
				await expect(rows).toHaveCount(count);
			}
			await expect(row(1).getByTestId("seat-editor-remove")).toBeDisabled();
			await expect(row(5).getByTestId("seat-editor-move-down")).toBeDisabled();
			await expect(add).toBeEnabled();

			const sent = commandsSent(st.capture);
			expect(
				sent.filter((command) => command.command === "seat.add"),
			).toHaveLength(14);
			expect(
				sent.filter((command) => command.command === "seat.remove"),
			).toHaveLength(15);

			await st.page.keyboard.press("Escape");
			await expect(setupScreen(st.page)).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});

	test("assigns the bag by manual drag, random draw and random draw then edit without leaking to players", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			await joinPlayerViaApi(host, "Teo", 2);
			await joinPlayerViaApi(host, "Juno", 3);

			const setup = await openSetup(st.page);
			await expect(setup.getByTestId("setup-seat-row")).toHaveCount(6);
			await expect(setupSeatRow(st.page, 1)).toContainText("Ines");
			await expect(setupSeatRow(st.page, 2)).toContainText("Teo");
			await expect(setupSeatRow(st.page, 3)).toContainText("Juno");
			for (const id of ["clairvoyant", "devil", "cook", "altruist"]) {
				await addCharacter(st.page, id);
			}

			// Manual assignment by dragging a bag token onto a seat row.
			await bagChip(st.page, "clairvoyant").dragTo(
				setupSeatRow(st.page, 1),
			);
			await expect(seatOfficial(st.page, 1)).toContainText("Clairvoyant");
			await expect(seatOfficial(st.page, 1)).toHaveAttribute(
				"data-character-id",
				"clairvoyant",
			);
			await expect(seatShown(st.page, 1)).toContainText("same");
			await bagChip(st.page, "devil").dragTo(setupSeatRow(st.page, 2));
			await expect(seatOfficial(st.page, 2)).toContainText("Devil");
			await expect(seatShown(st.page, 2)).toContainText("same");

			// Random draw reassigns every occupied seat from the bag.
			const drawMark = st.capture.received.length;
			await setup.getByTestId("draw-randomly").click();
			await waitForNextEvent(st.capture, drawMark);
			const bagIds = ["clairvoyant", "devil", "cook", "altruist"];
			const officialIds: string[] = [];
			for (const seatNumber of [1, 2, 3]) {
				const official = seatOfficial(st.page, seatNumber);
				await expect(official).toHaveAttribute(
					"data-character-id",
					/^(clairvoyant|devil|cook|altruist)$/,
				);
				officialIds.push(
					(await official.getAttribute("data-character-id")) ?? "",
				);
				await expect(seatShown(st.page, seatNumber)).toContainText("same");
			}
			expect(new Set(officialIds).size).toBe(3);
			for (const id of officialIds) {
				expect(bagIds).toContain(id);
			}
			for (const id of bagIds) {
				await expect(bagChip(st.page, id)).toHaveCount(1);
			}

			// Random then edit: set one seat's Shown token apart from its Official.
			const seat1OfficialId = officialIds[0] ?? "";
			const otherId =
				bagIds.find((id) => id !== seat1OfficialId) ?? "altruist";
			await shownSelect(st.page, 1).selectOption(otherId);
			await expect(seatOfficial(st.page, 1)).toHaveAttribute(
				"data-character-id",
				seat1OfficialId,
			);
			await expect(seatShown(st.page, 1)).toHaveAttribute(
				"data-character-id",
				otherId,
			);
			await expect(seatShown(st.page, 1)).toContainText(
				CHARACTER_NAMES[otherId] ?? "",
			);
			await expect(seatOfficial(st.page, 2)).toHaveAttribute(
				"data-character-id",
				officialIds[1] ?? "",
			);
			await expect(seatOfficial(st.page, 3)).toHaveAttribute(
				"data-character-id",
				officialIds[2] ?? "",
			);

			const sent = commandsSent(st.capture);
			expect(
				sent.some((command) => command.command === "bag.draw"),
			).toBe(true);
			const assigns = sent.filter(
				(command) => command.command === "character.assign",
			);
			expect(assigns.slice(0, 2).map((command) => command.payload)).toEqual([
				{
					seatNumber: 1,
					character: {
						id: "clairvoyant",
						name: "Clairvoyant",
						type: "innocent",
					},
				},
				{
					seatNumber: 2,
					character: { id: "devil", name: "Devil", type: "boss-monster" },
				},
			]);
			expect(assigns.at(-1)?.payload).toMatchObject({
				seatNumber: 1,
				character: { id: seat1OfficialId },
				shownCharacter: { id: otherId },
			});

			// Players receive no bag or token data.
			await expect(setupScreen(player.page)).toHaveCount(0);
			const playerTraffic = player.capture.received.join("\n");
			const playerText = await player.page.getByTestId("board").innerText();
			for (const hidden of [
				"Clairvoyant",
				"Devil",
				"Cook",
				"Altruist",
			]) {
				expect(playerTraffic).not.toContain(hidden);
				expect(playerText).not.toContain(hidden);
			}
			for (const hidden of ["bluffs", "officialToken", "shownCharacter"]) {
				expect(playerTraffic).not.toContain(hidden);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});

	test("sets Official and Shown apart on one seat and keeps the perceived token in the bag", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Juno", 3);
			playerContext = player.context;

			const setup = await openSetup(st.page);
			await addCharacter(st.page, "altruist");
			await bagChip(st.page, "altruist").dragTo(setupSeatRow(st.page, 3));
			await expect(seatOfficial(st.page, 3)).toContainText("Altruist");
			await expect(seatShown(st.page, 3)).toContainText("same");

			// Changing Official while matching keeps Shown matching.
			await officialSelect(st.page, 3).selectOption("alcoholic");
			await expect(seatOfficial(st.page, 3)).toHaveAttribute(
				"data-character-id",
				"alcoholic",
			);
			await expect(seatOfficial(st.page, 3)).toContainText("Alcoholic");
			await expect(seatShown(st.page, 3)).toContainText("same");

			// Set Shown to the perceived token that stays in the bag.
			await shownSelect(st.page, 3).selectOption("altruist");
			await expect(seatOfficial(st.page, 3)).toHaveAttribute(
				"data-character-id",
				"alcoholic",
			);
			await expect(seatShown(st.page, 3)).toHaveAttribute(
				"data-character-id",
				"altruist",
			);
			await expect(seatShown(st.page, 3)).toContainText("Altruist");
			const note = setup.getByTestId("setup-standin-note");
			await expect(note).toBeVisible();
			await expect(note).toContainText(
				"The Altruist token stands in for the Alcoholic",
			);
			await expect(note).toContainText(
				"Juno will think they are the Altruist",
			);
			await expect(bagChip(st.page, "altruist")).toHaveCount(1);
			await expect(bagChip(st.page, "alcoholic")).toHaveCount(0);

			// Matching unless set apart: picking "same" makes Shown match again.
			await shownSelect(st.page, 3).selectOption("");
			await expect(seatShown(st.page, 3)).toContainText("same");
			await expect(note).toHaveCount(0);
			await shownSelect(st.page, 3).selectOption("altruist");
			await expect(seatShown(st.page, 3)).toHaveAttribute(
				"data-character-id",
				"altruist",
			);

			const assigns = commandsSent(st.capture)
				.filter((command) => command.command === "character.assign")
				.map((command) => command.payload);
			expect(assigns.at(-1)).toMatchObject({
				seatNumber: 3,
				character: { id: "alcoholic" },
				shownCharacter: { id: "altruist" },
			});
			expect(
				assigns.some(
					(payload) =>
						(payload as { seatNumber?: number }).seatNumber === 3 &&
						(payload as { character?: { id?: string } }).character?.id ===
							"alcoholic" &&
						!(payload as { shownCharacter?: unknown }).shownCharacter,
				),
			).toBe(true);

			// Players receive no true or shown token data before distribution.
			const playerTraffic = player.capture.received.join("\n");
			const playerText = await player.page.getByTestId("board").innerText();
			for (const hidden of ["Alcoholic", "Altruist"]) {
				expect(playerTraffic).not.toContain(hidden);
				expect(playerText).not.toContain(hidden);
			}
			for (const hidden of ["officialToken", "shownCharacter", "bluffs"]) {
				expect(playerTraffic).not.toContain(hidden);
			}
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of variants) {
		test(`storyteller setup screen with assignment at ${viewport.name} width`, async ({
			browser,
		}) => {
			const host = await startHost({ name: "Thornfield", seats: 12 });
			let context: BrowserContext | null = null;
			try {
				const st = await joinStorytellerPage(browser, host, {
					viewport: { width: viewport.width, height: viewport.height },
				});
				context = st.context;
				const page = st.page;
				const players = [
					"Ines",
					"Teo",
					"Juno",
					"Mara",
					"Bram",
					"Odile",
					"Ash",
					"Kit",
					"Sol",
					"Priya",
					"Wes",
					"Lena",
				];
				for (let index = 0; index < players.length; index += 1) {
					await joinPlayerViaApi(host, players[index], index + 1);
				}
				const setup = await openSetup(page);
				await expect(characterRow(page, "cook")).toBeVisible();
				for (const id of [
					"laundry-attendant",
					"cook",
					"altruist",
					"clairvoyant",
					"gravedigger",
					"friar",
					"troubled-soul",
					"pure-maiden",
					"introvert",
					"toxin-mixer",
					"spook",
					"devil",
				]) {
					await addCharacter(page, id);
				}
				await bluffSelect(page, 0).selectOption("hero");
				await expect(bluffSelect(page, 0)).toHaveValue("hero");
				await bluffSelect(page, 1).selectOption("bookkeeper");
				await expect(bluffSelect(page, 1)).toHaveValue("bookkeeper");
				await bluffSelect(page, 2).selectOption("swordsman");
				await expect(bluffSelect(page, 2)).toHaveValue("swordsman");
				await expect(setupSeatRow(page, 12)).toContainText("Lena");

				const officials = [
					"laundry-attendant",
					"cook",
					"alcoholic",
					"gravedigger",
					"friar",
					"introvert",
					"clairvoyant",
					"troubled-soul",
					"devil",
					"toxin-mixer",
					"pure-maiden",
					"spook",
				];
				for (let seatNumber = 1; seatNumber <= 12; seatNumber += 1) {
					const id = officials[seatNumber - 1] ?? "";
					await officialSelect(page, seatNumber).selectOption(id);
					await expect(seatOfficial(page, seatNumber)).toHaveAttribute(
						"data-character-id",
						id,
					);
				}
				await shownSelect(page, 3).selectOption("altruist");
				await expect(seatShown(page, 3)).toHaveAttribute(
					"data-character-id",
					"altruist",
				);
				await expect(setup.getByTestId("setup-standin-note")).toContainText(
					"The Altruist token stands in for the Alcoholic",
				);

				await page.evaluate(() => {
					window.scrollTo(0, 0);
					for (const element of document.querySelectorAll("*")) {
						if (element instanceof HTMLElement) {
							element.scrollTop = 0;
							element.scrollLeft = 0;
						}
					}
				});
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`setup-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixelRatio: 0.01,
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
