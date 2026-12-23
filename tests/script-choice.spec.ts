import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ScriptCharacter } from "../packages/engine/src/index.js";
import {
	DESKTOP,
	joinPlayer,
	joinStoryteller,
	PHONE,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";

/**
 * Invented characters. The script file lists ids only and its _meta night
 * order reverses the characters' numbers.
 */
const CHARACTERS: ScriptCharacter[] = [
	{
		id: "lamplighter",
		name: "Lamplighter",
		team: "townsfolk",
		ability: "Each night, point at a player: you learn if they are evil.",
		firstNight: 10,
		firstNightReminder: "The Lamplighter points at a player.",
		reminders: [],
		remindersGlobal: [],
		setup: false,
		special: [],
		jinxes: [],
	},
	{
		id: "bell_ringer",
		name: "Bell Ringer",
		team: "outsider",
		ability: "You start knowing one wrong name.",
		firstNight: 20,
		firstNightReminder: "The Bell Ringer learns a wrong name.",
		reminders: [],
		remindersGlobal: [],
		setup: false,
		special: [],
		jinxes: [],
	},
	{
		id: "moth_catcher",
		name: "Moth Catcher",
		team: "minion",
		ability: "Each night, point at a player: they see moths.",
		reminders: [],
		remindersGlobal: [],
		setup: false,
		special: [],
		jinxes: [],
	},
	{
		id: "hollow_king",
		name: "Hollow King",
		team: "demon",
		ability: "Each night, choose a player: they are hollowed.",
		reminders: [],
		remindersGlobal: [],
		setup: false,
		special: [],
		jinxes: [],
	},
];

const HARBOUR = JSON.stringify([
	{
		id: "_meta",
		name: "Harbour Lights",
		author: "Mira Ostro",
		firstNight: ["bell_ringer", "lamplighter"],
	},
	...CHARACTERS.map((character) => character.id),
]);

const QUAY = JSON.stringify([
	{ id: "_meta", name: "Quay At Dawn", author: "Mira Ostro" },
	"lamplighter",
	"hollow_king",
]);

const tempDirs: string[] = [];

test.afterAll(async () => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

async function startWithScripts(): Promise<RunningHost> {
	const dataDir = mkdtempSync(join(tmpdir(), "clockingham-script-choice-"));
	tempDirs.push(dataDir);
	const host = await startHost({ extraArgs: ["--data-dir", dataDir] });
	const response = await fetch(`${host.url}/api/library/import`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ files: [HARBOUR, QUAY, JSON.stringify(CHARACTERS)] }),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ status: "imported" });
	return host;
}

async function storedToken(page: Page): Promise<string> {
	return page.evaluate(() => {
		for (let i = 0; i < window.localStorage.length; i += 1) {
			const key = window.localStorage.key(i);
			if (!key?.startsWith("clockingham:")) continue;
			try {
				const parsed = JSON.parse(window.localStorage.getItem(key) ?? "") as {
					token?: unknown;
				};
				if (typeof parsed.token === "string") return parsed.token;
			} catch {
				// Not a session entry.
			}
		}
		throw new Error("No stored session");
	});
}

let commandCounter = 0;

function wsCommand(
	host: RunningHost,
	token: string,
	command: string,
	payload: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	commandCounter += 1;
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
			const message = JSON.parse(String((event as MessageEvent).data)) as Record<
				string,
				unknown
			>;
			if (message.type === "welcome") {
				ws.send(
					JSON.stringify({
						type: "command",
						command,
						payload,
						clientMessageId: `script-choice-${commandCounter}`,
					}),
				);
			} else if (message.type === "ack" || message.type === "reject") {
				clearTimeout(timer);
				ws.close();
				resolve(message);
			}
		});
	});
}

async function openScriptStep(page: Page) {
	await page.keyboard.press("2");
	const select = page.getByTestId("setup-script-select");
	await expect(select).toBeVisible();
	return select;
}

async function openBagStep(page: Page) {
	await page.keyboard.press("5");
	await expect(page.getByTestId("setup-layout")).toBeVisible();
}

test.describe("choosing the script in setup", () => {
	let host: RunningHost;

	test.beforeAll(async () => {
		host = await startWithScripts();
	});
	test.afterAll(async () => {
		await host.stop();
	});

	test("the storyteller picks a script and every character list follows it", async ({
		browser,
	}) => {
		const st = await joinStoryteller(browser, host, "Rae");
		const page = st.page;
		try {
			const select = await openScriptStep(page);
			await expect(select).toBeEnabled();
			await expect(select).toHaveValue("issues-arising");
			const labels = await select.locator("option").allTextContents();
			expect(labels).toEqual(
				expect.arrayContaining(["Issues Arising", "Harbour Lights", "Quay At Dawn"]),
			);
			await select.selectOption({ label: "Harbour Lights" });

			// The bag builder lists the chosen script's characters and nothing else.
			await openBagStep(page);
			await expect(page.locator("#setup-script h2")).toHaveText("Script: Harbour Lights");
			const listed = await page
				.getByTestId("setup-character")
				.evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-character-id") ?? ""),
				);
			expect(listed.sort()).toEqual([
				"bell_ringer",
				"hollow_king",
				"lamplighter",
				"moth_catcher",
			]);
			const bluffs = await page
				.getByTestId("bluff-select")
				.first()
				.locator("option")
				.allTextContents();
			expect(bluffs).toEqual(["None", "Lamplighter", "Bell Ringer"]);

			// The character reference and the night order follow the script and its night order.
			await page.keyboard.press("c");
			await expect(page.getByTestId("character-reference-title")).toHaveText(
				"Harbour Lights",
			);
			expect(
				await page
					.getByTestId("reference-character")
					.evaluateAll((elements: Element[]) =>
						elements.map((element) => element.getAttribute("data-character-id") ?? ""),
					),
			).toEqual(["lamplighter", "bell_ringer", "moth_catcher", "hollow_king"]);
			await page.keyboard.press("o");
			const steps = page.locator('[data-testid="night-order-step"][data-character-id]');
			await expect(steps).toHaveCount(2);
			expect(
				await steps.evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-character-id") ?? ""),
				),
			).toEqual(["bell_ringer", "lamplighter"]);

			// Co-storytellers see the choice without reloading.
			const other = await joinStoryteller(browser, host, "Tomas");
			try {
				await other.page.keyboard.press("5");
				await expect(other.page.locator("#setup-script h2")).toHaveText(
					"Script: Harbour Lights",
				);
			} finally {
				await other.context.close();
			}
		} finally {
			await st.context.close();
		}
	});

	test("changing the script asks first and then clears the bag", async ({ browser }) => {
		const st = await joinStoryteller(browser, host, "Mira");
		const page = st.page;
		try {
			await page.keyboard.press("5");
			await page
				.locator(
					'[data-testid="setup-character-add"][data-character-id="lamplighter"]',
				)
				.click();
			await expect(page.getByTestId("setup-bag-chip")).toHaveCount(1);

			let select = await openScriptStep(page);
			await select.selectOption({ label: "Quay At Dawn" });
			const dialog = page.getByTestId("script-change-confirm");
			await expect(dialog).toBeVisible();
			await expect(dialog).toContainText(/bag/i);
			await page.getByTestId("cancel-script-change").click();
			await expect(dialog).toHaveCount(0);
			expect(await select.inputValue()).not.toBe("");

			select = await openScriptStep(page);
			await select.selectOption({ label: "Quay At Dawn" });
			await page.getByTestId("confirm-script-change").click();
			await expect(dialog).toHaveCount(0);
			await openBagStep(page);
			await expect(page.locator("#setup-script h2")).toHaveText("Script: Quay At Dawn");
			await expect(page.getByTestId("setup-bag-empty")).toBeVisible();

			// Back to Harbour Lights with an empty bag: nothing to clear, no question.
			select = await openScriptStep(page);
			await select.selectOption({ label: "Harbour Lights" });
			await openBagStep(page);
			await expect(page.locator("#setup-script h2")).toHaveText("Script: Harbour Lights");
			await expect(page.getByTestId("script-change-confirm")).toHaveCount(0);
		} finally {
			await st.context.close();
		}
	});

	test("a player sees the chosen script's name and characters as soon as it is chosen", async ({
		browser,
	}) => {
		const player = await joinPlayer(browser, host, "Ines", 2);
		const st = await joinStoryteller(browser, host, "Sol");
		try {
			await player.page.keyboard.press("c");
			await expect(player.page.getByTestId("character-reference-title")).toHaveText(
				"Harbour Lights",
			);
			await expect(player.page.getByTestId("reference-character")).toHaveCount(4);

			const select = await openScriptStep(st.page);
			await select.selectOption({ label: "Quay At Dawn" });
			await expect(player.page.getByTestId("character-reference-title")).toHaveText(
				"Quay At Dawn",
			);
			expect(
				await player.page
					.getByTestId("reference-character")
					.evaluateAll((elements: Element[]) =>
						elements.map((element) => element.getAttribute("data-character-id") ?? ""),
					),
			).toEqual(["lamplighter", "hollow_king"]);
			await player.page.keyboard.press("u");
			await expect(player.page.getByTestId("users-script")).toContainText(
				"Quay At Dawn",
			);

			// Nothing storyteller-only reaches the player about the choice.
			const body = player.capture.apiBodies.join("\n") + player.capture.wsFrames.join("\n");
			expect(body).not.toContain('"special"');
			expect(body).not.toContain('"remindersGlobal"');
			expect(player.capture.errors).toEqual([]);
		} finally {
			await player.context.close();
			await st.context.close();
		}
	});

	test("the script cannot be changed after Distribute characters, and New game keeps it", async ({
		browser,
	}) => {
		const st = await joinStoryteller(browser, host, "Ada");
		const page = st.page;
		try {
			const token = await storedToken(page);
			await page.keyboard.press("5");
			await expect(page.getByTestId("setup-layout")).toBeVisible();
			await page.locator("#distribute-characters").click();
			await expect(page.getByTestId("setup-screen")).toHaveCount(0);
			const select = await openScriptStep(page);
			await expect(select).toBeDisabled();
			const refused = await wsCommand(
				host,
				token,
				"script.set",
				{ scriptId: "issues-arising" },
			);
			expect(refused).toMatchObject({ type: "reject" });

			await wsCommand(host, token, "phase.set", { phase: "night" });
			await wsCommand(host, token, "reveal.start", { countdownSeconds: 300 });
			await page.getByTestId("game-result-button").click();
			await page.getByTestId("game-result-panel").getByTestId("victory-good").click();
			await page.getByTestId("new-game-button").click();
			await page.getByTestId("new-game-dialog").getByTestId("confirm-new-game").click();
			// Wait for the new game's state to arrive before reopening setup.
			await expect(page.getByTestId("setup-screen")).toHaveCount(0);
			const afterNewGame = await openScriptStep(page);
			await expect(afterNewGame).toBeEnabled();
			await openBagStep(page);
			await expect(page.locator("#setup-script h2")).toHaveText("Script: Quay At Dawn");
		} finally {
			await st.context.close();
		}
	});

	test("the script choice works on a phone", async ({ browser }) => {
		const st = await joinStoryteller(browser, host, "Kit", PHONE, {
			hasTouch: true,
			isMobile: true,
		});
		try {
			const select = await openScriptStep(st.page);
			await expect(select).toBeVisible();
			await select.selectOption({ label: "Harbour Lights" });
			await openBagStep(st.page);
			await expect(st.page.locator("#setup-script h2")).toHaveText(
				"Script: Harbour Lights",
			);
		} finally {
			await st.context.close();
		}
	});
});

test.describe("the script dropdown on the role assignment screen", () => {
	let host: RunningHost;

	test.beforeAll(async () => {
		host = await startWithScripts();
	});
	test.afterAll(async () => {
		await host.stop();
	});

	async function openRoleAssignment(page: Page) {
		await page.keyboard.press("5");
		await expect(page.getByTestId("setup-layout")).toBeVisible();
		return page.getByTestId("setup-script-dropdown");
	}

	test("it lists every script with the current one shown, and choosing one updates every character list", async ({
		browser,
	}) => {
		const st = await joinStoryteller(browser, host, "Noor");
		const page = st.page;
		try {
			const dropdown = await openRoleAssignment(page);
			await expect(dropdown).toBeVisible();
			await expect(dropdown).toBeEnabled();
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Issues Arising",
			);
			expect(await dropdown.locator("option").allTextContents()).toEqual(
				expect.arrayContaining([
					"Issues Arising",
					"Harbour Lights",
					"Quay At Dawn",
				]),
			);

			await dropdown.selectOption({ label: "Harbour Lights" });
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);
			await expect(page.locator("#setup-script h2")).toHaveText(
				"Script: Harbour Lights",
			);
			// The bag builder, the bluffs and each seat's character menu follow.
			await expect(
				await page
					.getByTestId("setup-character")
					.evaluateAll((elements) =>
						elements.map((element) => element.getAttribute("data-character-id") ?? ""),
					),
			).toEqual(
				expect.arrayContaining([
					"lamplighter",
					"bell_ringer",
					"moth_catcher",
					"hollow_king",
				]),
			);
			await expect(page.getByTestId("setup-character")).toHaveCount(4);
			await expect(
				await page
					.getByTestId("bluff-select")
					.first()
					.locator("option")
					.allTextContents(),
			).toEqual(["None", "Lamplighter", "Bell Ringer"]);
			await expect(
				await page
					.locator('[data-testid="setup-seat-row"][data-seat="1"]')
					.getByTestId("setup-seat-official-select")
					.locator("option")
					.allTextContents(),
			).toEqual(["None", "Lamplighter", "Bell Ringer", "Moth Catcher", "Hollow King"]);

			// The character reference and the night order follow too.
			await page.keyboard.press("c");
			await expect(page.getByTestId("character-reference-title")).toHaveText(
				"Harbour Lights",
			);
			await page.keyboard.press("o");
			await expect(
				page.locator('[data-testid="night-order-step"][data-character-id]'),
			).toHaveCount(2);
			await page.keyboard.press("c");

			await dropdown.selectOption({ label: "Quay At Dawn" });
			await expect(page.locator("#setup-script h2")).toHaveText(
				"Script: Quay At Dawn",
			);
			expect(
				await page
					.getByTestId("setup-character")
					.evaluateAll((elements) =>
						elements.map((element) => element.getAttribute("data-character-id") ?? ""),
					),
			).toEqual(["lamplighter", "hollow_king"]);
			await expect(page.getByTestId("character-reference-title")).toHaveText(
				"Quay At Dawn",
			);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await st.context.close();
		}
	});

	test("it asks before clearing the bag", async ({ browser }) => {
		const st = await joinStoryteller(browser, host, "Mira");
		const page = st.page;
		try {
			const dropdown = await openRoleAssignment(page);
			// An empty bag means nothing to clear, so this switches straight over.
			await dropdown.selectOption({ label: "Harbour Lights" });
			await expect(page.getByTestId("script-change-confirm")).toHaveCount(0);
			await page
				.locator(
					'[data-testid="setup-character-add"][data-character-id="lamplighter"]',
				)
				.click();
			await expect(page.getByTestId("setup-bag-chip")).toHaveCount(1);

			await dropdown.selectOption({ label: "Quay At Dawn" });
			const dialog = page.getByTestId("script-change-confirm");
			await expect(dialog).toBeVisible();
			await expect(dialog).toContainText(/bag/i);
			await page.getByTestId("cancel-script-change").click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByTestId("setup-bag-chip")).toHaveCount(1);
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);

			await dropdown.selectOption({ label: "Quay At Dawn" });
			await expect(dialog).toBeVisible();
			await page.getByTestId("confirm-script-change").click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByTestId("setup-bag-empty")).toBeVisible();
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Quay At Dawn",
			);

			// Leave Harbour Lights chosen for the next test.
			await dropdown.selectOption({ label: "Harbour Lights" });
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await st.context.close();
		}
	});

	test("the dropdown works on a phone", async ({ browser }) => {
		const st = await joinStoryteller(browser, host, "Kit", PHONE, {
			hasTouch: true,
			isMobile: true,
		});
		try {
			const dropdown = await openRoleAssignment(st.page);
			await expect(dropdown).toBeVisible();
			await dropdown.selectOption({ label: "Quay At Dawn" });
			await expect(st.page.locator("#setup-script h2")).toHaveText(
				"Script: Quay At Dawn",
			);
			expect(st.capture.errors).toEqual([]);
		} finally {
			await st.context.close();
		}
	});

	test("it stays visible but locked after Distribute characters, while the role assignment controls keep working", async ({
		browser,
	}) => {
		const st = await joinStoryteller(browser, host, "Ada");
		const page = st.page;
		try {
			const dropdown = await openRoleAssignment(page);
			// The phone test chose another script; the bag is empty, so this asks nothing.
			await dropdown.selectOption({ label: "Harbour Lights" });
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);
			await page.locator("#distribute-characters").click();
			// Distribute characters closes setup; 5 reopens it for later changes.
			await expect(page.getByTestId("setup-screen")).toHaveCount(0);
			await page.keyboard.press("5");
			await expect(page.getByTestId("setup-screen")).toBeVisible();
			await expect(page.getByTestId("distribute-characters")).toBeDisabled();

			await expect(dropdown).toBeVisible();
			await expect(dropdown).toBeDisabled();
			await expect(page.getByTestId("setup-screen")).toContainText(
				"cannot be changed after Distribute characters",
			);
			// It looks disabled and the keyboard cannot change it.
			expect(
				Number(await dropdown.evaluate((element) => getComputedStyle(element).opacity)),
			).toBeLessThan(0.9);
			await dropdown.focus();
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("ArrowUp");
			await page.keyboard.press("Tab");
			// A locked dropdown cannot even take keyboard focus.
			expect(
				await dropdown.evaluate((element) => document.activeElement === element),
			).toBe(false);
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);
			await expect(page.locator("#setup-script h2")).toHaveText(
				"Script: Harbour Lights",
			);

			// Only the script is locked: tokens can still be set by hand and the bag edited.
			const row = page.locator('[data-testid="setup-seat-row"][data-seat="1"]');
			const tokenSelect = row.getByTestId("setup-seat-official-select");
			await expect(tokenSelect).toBeEnabled();
			await tokenSelect.selectOption({ label: "Bell Ringer" });
			await expect(row.getByTestId("setup-seat-official")).toHaveText(
				"Bell Ringer",
			);
			const add = page.locator(
				'[data-testid="setup-character-add"][data-character-id="moth_catcher"]',
			);
			await expect(add).toBeEnabled();
			await add.click();
			await expect(page.getByTestId("setup-bag-chip")).toHaveCount(1);
			await page
				.locator(
					'[data-testid="setup-character-remove"][data-character-id="moth_catcher"]',
				)
				.click();
			await expect(page.getByTestId("setup-bag-empty")).toBeVisible();
			expect(st.capture.errors).toEqual([]);
		} finally {
			await st.context.close();
		}
	});

	test("it shows the current script when the screen opens before the script list has loaded", async ({
		browser,
	}) => {
		// The previous test leaves Harbour Lights chosen, which is not the last option.
		let releaseList = () => {};
		const listReleased = new Promise<void>((resolve) => {
			releaseList = resolve;
		});
		const st = await joinStoryteller(
			browser,
			host,
			"Rae",
			DESKTOP,
			{},
			async (page) => {
				await page.route("**/api/tables/*/characters", async (route) => {
					await listReleased;
					await route.continue();
				});
			},
		);
		const page = st.page;
		try {
			const dropdown = await openRoleAssignment(page);
			await expect(dropdown.locator("option")).toHaveCount(0);
			releaseList();
			await expect(dropdown.locator("option")).toHaveCount(3);
			await expect(dropdown.locator("option:checked")).toHaveText(
				"Harbour Lights",
			);
			expect(st.capture.errors).toEqual([]);
		} finally {
			releaseList();
			await st.context.close();
		}
	});

});
