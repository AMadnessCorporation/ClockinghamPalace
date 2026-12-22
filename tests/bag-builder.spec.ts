import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, startHost } from "./helpers/host.js";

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

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	options: {
		viewport?: { width: number; height: number };
		prepare?: (page: Page) => Promise<void>;
	} = {},
) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
	});
	const page = await context.newPage();
	const capture = attachCapture(page);
	if (options.prepare) await options.prepare(page);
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

function removeButton(page: Page, id: string): Locator {
	return characterRow(page, id).getByTestId("setup-character-remove");
}

async function openSetup(page: Page): Promise<Locator> {
	await page.keyboard.press("5");
	const setup = setupScreen(page);
	await expect(setup).toBeVisible();
	await expect(setup).toHaveAttribute("data-step", "characters");
	await expect(setup.getByTestId("setup-character").first()).toBeVisible();
	return setup;
}

function countCell(page: Page, type: string): Locator {
	return setupScreen(page).locator(
		`[data-testid="setup-count"][data-type="${type}"]`,
	);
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

test.describe("M1b.1 bag builder", () => {
	test("lists characters by type and adds duplicates and off-script characters without enforcing or auto-adjusting reference counts", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 12 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const setup = await openSetup(page);
			await expect(setup).not.toContainText(
				"Duplicates and characters off the script are allowed.",
			);
			await expect(setup.getByTestId("setup-bag")).toBeVisible();

			const groups = await setup
				.getByTestId("setup-character-group")
				.evaluateAll((elements) =>
					elements.map((element) => ({
						type: element.getAttribute("data-type") ?? "",
						text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
					})),
				);
			expect(groups.map((group) => group.type)).toEqual([
				"townsfolk",
				"outsider",
				"minion",
				"demon",
				"traveller",
			]);
			const expectedHeadings: Record<string, RegExp> = {
				townsfolk: /Townsfolk/i,
				outsider: /Outsiders/i,
				minion: /Minions/i,
				"demon": /Demon/i,
				traveller: /Drifters/i,
			};
			for (const group of groups) {
				expect(group.text, group.type).toMatch(expectedHeadings[group.type]);
				expect(group.text, group.type).toContain("+");
			}
			await expect(setup.getByTestId("setup-character")).toHaveCount(27);
			await expect(characterRow(page, "cook")).toContainText("Cook");
			await expect(characterRow(page, "bandit")).toContainText("Bandit");

			// Setup-modifier indicator and never-in-the-bag note.
			await expect(
				characterRow(page, "aristocrat").getByTestId(
					"setup-modifier-indicator",
				),
			).toHaveText("!");
			await expect(
				characterRow(page, "alcoholic").getByTestId(
					"setup-modifier-indicator",
				),
			).toHaveText("!");
			await expect(
				characterRow(page, "cook").getByTestId("setup-modifier-indicator"),
			).toHaveCount(0);
			await expect(characterRow(page, "alcoholic")).toContainText(
				/never in the bag/i,
			);
			await expect(addButton(page, "alcoholic")).toBeEnabled();

			// Reference counts for a 12-player table.
			await expect(setup.getByTestId("setup-counts")).toContainText(
				/reference only/i,
			);
			await expect(setup.getByTestId("setup-counts")).toContainText(/12/);
			const expectedBefore: Record<string, number> = {
				townsfolk: 7,
				outsider: 2,
				minion: 2,
				"demon": 1,
			};
			for (const [type, expected] of Object.entries(expectedBefore)) {
				await expect(countCell(page, type), type).toHaveAttribute(
					"data-selected",
					"0",
				);
				await expect(countCell(page, type), type).toHaveAttribute(
					"data-expected",
					String(expected),
				);
			}

			// Duplicates and more than the reference count are allowed.
			for (let index = 0; index < 8; index += 1) {
				await addCharacter(page, "clairvoyant");
			}
			await expect(bagChip(page, "clairvoyant")).toHaveCount(8);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"8",
			);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-expected",
				"7",
			);
			await addCharacter(page, "devil");
			await addCharacter(page, "devil");
			await expect(countCell(page, "demon")).toHaveAttribute(
				"data-selected",
				"2",
			);
			await expect(countCell(page, "demon")).toHaveAttribute(
				"data-expected",
				"1",
			);
			await addCharacter(page, "bandit");
			await expect(bagChip(page, "bandit")).toContainText("Bandit");

			// Off-script characters can be added with a chosen type.
			await setup.getByTestId("bag-offscript-name").fill("Lamplighter");
			await setup
				.getByTestId("bag-offscript-type")
				.selectOption("townsfolk");
			await setup.getByTestId("bag-offscript-add").click();
			await expect(bagChip(page, "lamplighter")).toContainText("Lamplighter");
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"9",
			);

			// Reference counts stay fixed and are never adjusted for the setup modifier.
			for (const [type, expected] of Object.entries(expectedBefore)) {
				await expect(countCell(page, type), type).toHaveAttribute(
					"data-expected",
					String(expected),
				);
			}
			await addCharacter(page, "aristocrat");
			await expect(countCell(page, "minion")).toHaveAttribute(
				"data-expected",
				"2",
			);

			const bagCommands = commandsSent(st.capture).filter(
				(command) => command.command === "bag.add",
			);
			expect(bagCommands.length).toBe(13);
			expect(bagCommands.at(-1)?.payload).toMatchObject({
				character: {
					id: "aristocrat",
					name: "Aristocrat",
					type: "minion",
				},
			});
			expect(
				bagCommands.some(
					(command) =>
						(command.payload as { character?: { name?: string } }).character
							?.name === "Lamplighter",
				),
			).toBe(true);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("removes one copy of a character from the bag at a time and never goes below zero", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 12 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			context = st.context;
			const page = st.page;
			const setup = await openSetup(page);
			await addCharacter(page, "clairvoyant");
			await addCharacter(page, "clairvoyant");
			await expect(bagChip(page, "clairvoyant")).toHaveCount(2);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"2",
			);

			const remove = removeButton(page, "clairvoyant");
			await expect(remove).toBeVisible();
			await expect(remove).toHaveAccessibleName(
				/remove clairvoyant from the bag/i,
			);
			await expect(remove).toBeEnabled();
			await remove.click();
			await expect(bagChip(page, "clairvoyant")).toHaveCount(1);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"1",
			);
			await remove.click();
			await expect(bagChip(page, "clairvoyant")).toHaveCount(0);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"0",
			);
			await expect(setup.getByTestId("setup-bag")).toContainText(
				"No characters in the bag yet.",
			);

			// A further click does nothing and the bag stays at zero.
			await expect(remove).toBeDisabled();
			await remove.evaluate((button) => (button as HTMLButtonElement).click());
			await expect(bagChip(page, "clairvoyant")).toHaveCount(0);
			await expect(countCell(page, "townsfolk")).toHaveAttribute(
				"data-selected",
				"0",
			);

			const removeCommands = commandsSent(st.capture).filter(
				(command) => command.command === "bag.remove",
			);
			expect(removeCommands).toHaveLength(2);
			expect(removeCommands[0]?.payload).toMatchObject({
				character: {
					id: "clairvoyant",
					name: "Clairvoyant",
					type: "townsfolk",
				},
			});
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("offers only Townsfolk and Outsiders as Demon bluffs and keeps setup data off player screens", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 7 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			await openSetup(st.page);

			const bluffs = setupScreen(st.page).getByTestId("bluff-select");
			await expect(bluffs).toHaveCount(3);
			for (const slot of [0, 1, 2]) {
				const select = bluffSelect(st.page, slot);
				await expect(select).toHaveAttribute("data-slot", String(slot));
			}
			await bluffSelect(st.page, 0).selectOption("hero");
			await expect(bluffSelect(st.page, 0)).toHaveValue("hero");
			await bluffSelect(st.page, 1).selectOption("bookkeeper");
			await expect(bluffSelect(st.page, 1)).toHaveValue("bookkeeper");
			await bluffSelect(st.page, 2).selectOption("introvert");
			await expect(bluffSelect(st.page, 2)).toHaveValue("introvert");

			// Bluff options come from Townsfolk and Outsiders only.
			const options = await bluffSelect(st.page, 0)
				.locator("option")
				.evaluateAll((elements) =>
					elements.map((element) => (element as HTMLOptionElement).value),
				);
			expect(options).toEqual(
				expect.arrayContaining([
					"hero",
					"bookkeeper",
					"introvert",
					"cook",
					"peeping-tom",
				]),
			);
			for (const excluded of [
				"bandit",
				"devil",
				"aristocrat",
				"toxin-mixer",
				"spook",
			]) {
				expect(options, excluded).not.toContain(excluded);
			}

			const bluffCommands = commandsSent(st.capture).filter(
				(command) => command.command === "bluff.set",
			);
			expect(bluffCommands.map((command) => command.payload)).toEqual([
				{ slot: 0, character: { id: "hero", name: "Hero", type: "townsfolk" } },
				{
					slot: 1,
					character: {
						id: "bookkeeper",
						name: "Bookkeeper",
						type: "townsfolk",
					},
				},
				{
					slot: 2,
					character: {
						id: "introvert",
						name: "Introvert",
						type: "outsider",
					},
				},
			]);

			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			await player.page.keyboard.press("5");
			await expect(setupScreen(player.page)).toHaveCount(0);
			const playerText = await player.page.getByTestId("board").innerText();
			for (const hidden of ["Hero", "Bookkeeper", "Introvert", "Demon bluffs"]) {
				expect(playerText).not.toContain(hidden);
			}
			const playerTraffic = player.capture.received.join("\n");
			for (const hidden of ["Hero", "Bookkeeper", "Introvert", "bluffs"]) {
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

	test("Regulars and House Rules never appear in the bag builder or bluff options", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 7 });
		let context: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host, {
				prepare: async (page) => {
					await page.route("**/api/tables/*/characters", async (route) => {
						const response = await route.fetch();
						const body = (await response.json()) as {
							characters: Array<Record<string, unknown>>;
						};
						body.characters.push(
							{
								id: "regular-one",
								name: "Regular One",
								team: "regular",
								reminders: [],
								remindersGlobal: [],
							},
							{
								id: "house-rule-one",
								name: "House Rule One",
								team: "house-rule",
								reminders: [],
								remindersGlobal: [],
							},
						);
						await route.fulfill({ response, json: body });
					});
				},
			});
			context = st.context;
			const page = st.page;
			const setup = await openSetup(page);
			await expect(characterRow(page, "cook")).toBeVisible();
			await expect(setup.getByTestId("setup-character")).toHaveCount(27);
			await expect(characterRow(page, "regular-one")).toHaveCount(0);
			await expect(characterRow(page, "house-rule-one")).toHaveCount(0);
			await expect(setup).not.toContainText("Regular One");
			await expect(setup).not.toContainText("House Rule One");

			const bluffOptions = await setup
				.getByTestId("bluff-select")
				.first()
				.locator("option")
				.evaluateAll((elements) =>
					elements.map((element) => (element as HTMLOptionElement).value),
				);
			expect(bluffOptions).not.toContain("regular-one");
			expect(bluffOptions).not.toContain("house-rule-one");
			expect(bluffOptions).not.toContain("regular");
			expect(bluffOptions).not.toContain("house-rule");

			const offScriptTypes = await setup
				.getByTestId("bag-offscript-type")
				.locator("option")
				.evaluateAll((elements) =>
					elements.map((element) => (element as HTMLOptionElement).value),
				);
			expect(offScriptTypes).toEqual([
				"townsfolk",
				"outsider",
				"minion",
				"demon",
				"traveller",
			]);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("keys 2, 3 and 5 switch setup steps through the shared keymap", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 12 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			const st = await joinStorytellerPage(browser, host);
			stContext = st.context;
			const player = await joinPlayerPage(browser, host, "Ines", 1);
			playerContext = player.context;
			const sentMark = st.capture.sent.length;

			await openSetup(st.page);
			await expect(setupScreen(st.page)).toHaveAttribute(
				"data-step",
				"characters",
			);
			await expect(
				setupScreen(st.page).getByTestId("bag-offscript-name"),
			).toBeVisible();

			await st.page.keyboard.press("2");
			await expect(setupScreen(st.page)).toHaveAttribute("data-step", "edition");
			await expect(
				setupScreen(st.page).getByTestId("setup-script-select"),
			).toBeVisible();
			await expect(setupScreen(st.page)).toContainText(/Issues Arising/);

			await st.page.keyboard.press("3");
			await expect(setupScreen(st.page)).toHaveAttribute("data-step", "rules");
			await expect(setupScreen(st.page)).toContainText(/read the rules/i);

			await st.page.keyboard.press("5");
			await expect(setupScreen(st.page)).toHaveAttribute(
				"data-step",
				"characters",
			);
			await expect(
				setupScreen(st.page).getByTestId("setup-bag"),
			).toBeVisible();

			const nameInput = setupScreen(st.page).getByTestId("bag-offscript-name");
			await nameInput.focus();
			await st.page.keyboard.press("2");
			await expect(nameInput).toHaveValue("2");
			await expect(setupScreen(st.page)).toHaveAttribute(
				"data-step",
				"characters",
			);
			await st.page.keyboard.press("Escape");
			await expect(setupScreen(st.page)).toHaveAttribute(
				"data-step",
				"characters",
			);
			await nameInput.fill("");
			await nameInput.blur();

			await st.page.keyboard.press("Escape");
			await expect(setupScreen(st.page)).toHaveCount(0);

			await st.page.keyboard.press("2");
			await expect(setupScreen(st.page)).toHaveAttribute("data-step", "edition");
			await st.page.keyboard.press("Escape");
			await expect(setupScreen(st.page)).toHaveCount(0);

			expect(commandsSent(st.capture, sentMark)).toEqual([]);

			const playerMark = player.capture.sent.length;
			for (const key of ["2", "3", "5"]) {
				await player.page.keyboard.press(key);
			}
			await expect(setupScreen(player.page)).toHaveCount(0);
			expect(commandsSent(player.capture, playerMark)).toEqual([]);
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
		test(`storyteller setup screen at ${viewport.name} width`, async ({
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
				await openSetup(page);
				await expect(characterRow(page, "cook")).toBeVisible();

				for (const id of [
					"laundry-attendant",
					"cook",
					"peeping-tom",
					"clairvoyant",
					"gravedigger",
					"friar",
					"troubled-soul",
					"unwed-youth",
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
