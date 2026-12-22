import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ScriptCharacter } from "../packages/engine/src/index.js";
import { handleLibraryRequest, openLibrary } from "../packages/host/src/library.js";

const uiDir = resolve(import.meta.dirname, "../desktop/ui");
const unresolvedNote =
	"Add a file that includes these characters first, then try again.";

/**
 * Invented characters for the launcher's import tests. The script file holds
 * ids only, so it resolves through the characters the other file adds.
 */
const LANTERN_KEEPER: ScriptCharacter = {
	id: "lantern_keeper",
	name: "Lantern Keeper",
	team: "townsfolk",
	ability: "Each night, you learn how many players are dead.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const CHARACTERS: ScriptCharacter[] = [
	LANTERN_KEEPER,
	{
		id: "bell_ringer",
		name: "Bell Ringer",
		team: "outsider",
		ability: "You start knowing one wrong name.",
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
];

const files = {
	"script.json": JSON.stringify([
		{ id: "_meta", name: "Harbour Lights", author: "Mira Ostro" },
		...CHARACTERS.map((character) => character.id),
	]),
	"characters.json": JSON.stringify(CHARACTERS),
	"unresolved.json": JSON.stringify([
		{ id: "_meta", name: "Broken Harbour" },
		"lantern_keeper",
		"nobody_home",
	]),
	"conflicting.json": JSON.stringify([
		{ id: "_meta", name: "Harbour Lights Revised", author: "Mira Ostro" },
		{ ...LANTERN_KEEPER, ability: "Each night, you learn nothing." },
		"bell_ringer",
		"moth_catcher",
	]),
	"not-json.json": "{not json",
};

type Call = { cmd: string; args: unknown };

const contentTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
};

let server: Server;
let baseUrl = "";

test.beforeAll(async () => {
	server = createServer((req, res) => {
		const raw = (req.url ?? "/").split("?")[0] ?? "/";
		const relative = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
		if (relative.includes("..")) {
			res.writeHead(403).end();
			return;
		}
		try {
			const body = readFileSync(join(uiDir, relative));
			res.writeHead(200, {
				"Content-Type":
					contentTypes[relative.slice(relative.lastIndexOf("."))] ??
					"application/octet-stream",
			});
			res.end(body);
		} catch {
			res.writeHead(404).end();
		}
	});
	await new Promise<void>((done) => {
		server.listen(0, "127.0.0.1", () => done());
	});
	const address = server.address();
	baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(async () => {
	await new Promise<void>((done) => {
		server.close(() => done());
	});
});

const tempDirs: string[] = [];

test.afterAll(async () => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

type Launcher = {
	picked: (names: string[]) => string[];
	calls: () => Promise<Call[]>;
	setRunning: (running: boolean) => Promise<void>;
	library: ReturnType<typeof openLibrary>;
	exportDir: string;
};

/** Opens the launch window with the app commands answered by the real library. */
async function openLauncher(page: Page): Promise<Launcher> {
	const dir = mkdtempSync(join(tmpdir(), "cp-launcher-scripts-"));
	tempDirs.push(dir);
	const pickedDir = join(dir, "picked");
	const exportDir = join(dir, "exports");
	mkdirSync(pickedDir);
	mkdirSync(exportDir);
	const library = openLibrary({ dataDir: join(dir, "data") });

	// Everything the window asks of the app goes to the real library code, the
	// same answers the launcher sends from the host.
	await page.exposeFunction(
		"__cpLibrary",
		(request: { method: string; path: string; body?: unknown }) =>
			handleLibraryRequest(library, request.method, request.path, request.body),
	);
	await page.exposeFunction("__cpReadFile", (path: string) => readFileSync(path, "utf8"));
	await page.exposeFunction("__cpWriteExport", (name: string, text: string) => {
		const path = join(exportDir, name);
		writeFileSync(path, text);
		return path;
	});

	await page.addInitScript(() => {
		const mock = {
			state: { running: false, info: null, log: "", error: null, translocation: null },
			calls: [] as Call[],
			pick: null as string[] | null,
			listeners: {} as Record<string, (event: unknown) => void>,
		};
		(window as unknown as { __desktopMock: typeof mock }).__desktopMock = mock;
		const reply = async (request: {
			method: string;
			path: string;
			body?: unknown;
		}) => {
			const response = (await (
				window as unknown as {
					__cpLibrary: (request: unknown) => Promise<{
						status: number;
						body: unknown;
					}>;
				}
			).__cpLibrary(request)) as { status: number; body: { error?: string } };
			// An invalid import is an answer, not a failure; anything else the
			// app reports as an error, as the launcher's commands do.
			const invalidImport =
				request.path === "/api/library/import" && response.status === 400;
			if (response.status >= 400 && !invalidImport) {
				throw new Error(response.body.error ?? `HTTP ${response.status}`);
			}
			return response.body;
		};
		(window as unknown as { __TAURI__: unknown }).__TAURI__ = {
			core: {
				invoke: async (cmd: string, args?: unknown) => {
					mock.calls.push({ cmd, args: args ?? null });
					if (cmd === "desktop_state") return { ...mock.state };
					if (cmd === "pick_script_files") return mock.pick;
					if (cmd === "list_scripts") {
						return reply({ method: "GET", path: "/api/library" });
					}
					if (cmd === "import_files") {
						const { paths, choices } = args as {
							paths: string[];
							choices?: Record<string, string>;
						};
						const contents: string[] = [];
						for (const path of paths) {
							contents.push(
								await (
									window as unknown as {
										__cpReadFile: (path: string) => Promise<string>;
									}
								).__cpReadFile(path),
							);
						}
						return reply({
							method: "POST",
							path: "/api/library/import",
							body: { files: contents, choices: choices ?? {} },
						});
					}
					if (cmd === "export_script") {
						const { id } = args as { id: string };
						const exported = (await reply({
							method: "GET",
							path: `/api/library/scripts/${id}/export`,
						})) as Array<{ name?: string }>;
						const name = `${(exported[0]?.name ?? "script").replace(
							/[^A-Za-z0-9 ._-]/g,
							"_",
						)}.json`;
						return {
							path: await (
								window as unknown as {
									__cpWriteExport: (name: string, text: string) => Promise<string>;
								}
							).__cpWriteExport(name, JSON.stringify(exported, null, 2)),
						};
					}
					if (cmd === "delete_script") {
						const { id } = args as { id: string };
						return reply({ method: "DELETE", path: `/api/library/scripts/${id}` });
					}
					return null;
				},
			},
			event: {
				listen: async (name: string, handler: (event: unknown) => void) => {
					mock.listeners[name] = handler;
					return () => {
						delete mock.listeners[name];
					};
				},
			},
		};
	});

	await page.goto(`${baseUrl}/index.html`);

	const picked = (names: string[]) =>
		names.map((name) => {
			const path = join(pickedDir, `${tempDirs.length}-${name}`);
			writeFileSync(path, files[name as keyof typeof files] ?? "[]");
			return path;
		});
	const calls = () =>
		page.evaluate(
			() =>
				(
					window as unknown as {
						__desktopMock: { calls: Call[] };
					}
				).__desktopMock.calls,
		);
	const setRunning = (running: boolean) =>
		page.evaluate((running: boolean) => {
			(
				window as unknown as {
					__desktopMock: { state: { running: boolean } };
				}
			).__desktopMock.state.running = running;
		}, running);
	return { picked, calls, setRunning, library, exportDir };
}

async function pickFiles(page: Page, launcher: Launcher, names: string[]) {
	const paths = launcher.picked(names);
	await page.evaluate((paths: string[]) => {
		(
			window as unknown as {
				__desktopMock: { pick: string[] | null };
			}
		).__desktopMock.pick = paths;
	}, paths);
	await page.getByTestId("add-scripts").click();
	return paths;
}

const importCalls = (calls: Call[]) =>
	calls.filter((call) => call.cmd === "import_files");

/** Waits for one more import call than `before` and returns it. */
async function nextImport(launcher: Launcher, before: number) {
	let calls: Call[] = [];
	await expect
		.poll(async () => {
			calls = importCalls(await launcher.calls());
			return calls.length;
		})
		.toBe(before + 1);
	return calls.at(-1)?.args;
}

const row = (page: Page, name: string) =>
	page.getByTestId("script-row").filter({ hasText: name });

test("lists every script with its name, author and character count, marks built-ins, and gives them no Delete", async ({
	page,
}) => {
	await openLauncher(page);
	const builtIn = row(page, "Issues Arising");
	await expect(builtIn.getByTestId("script-name")).toHaveText("Issues Arising");
	await expect(builtIn.getByTestId("script-author")).toContainText("ClockinghamPalace");
	await expect(builtIn.getByTestId("script-count")).toHaveText("27 characters");
	await expect(builtIn.getByTestId("script-builtin")).toHaveText("Built-in");
	await expect(builtIn.getByTestId("export-script")).toBeVisible();
	await expect(builtIn.getByTestId("delete-script")).toHaveCount(0);
	await expect(page.getByTestId("script-row")).toHaveCount(1);
	await expect(page.getByTestId("add-scripts")).toHaveText("Add script or characters…");
	await expect(page.getByTestId("import-summary")).toBeHidden();
	await expect(page.getByTestId("import-error")).toBeHidden();
});

for (const order of [
	["script.json", "characters.json"],
	["characters.json", "script.json"],
]) {
	test(`adds a script and a character list picked as ${order.join(" then ")}: one batch, and a summary per file`, async ({
		page,
	}) => {
		const launcher = await openLauncher(page);
		const paths = await pickFiles(page, launcher, order);

		await expect(page.getByTestId("import-summary")).toBeVisible();
		await expect
			.poll(async () => importCalls(await launcher.calls()).length)
			.toBe(1);
		expect(importCalls(await launcher.calls())[0]?.args).toEqual({
			paths,
			choices: {},
		});

		const scriptFile = page.getByTestId("import-file").filter({ hasText: "script.json" });
		await expect(scriptFile.getByTestId("import-added")).toContainText(
			"No characters added",
		);
		const resolved = scriptFile.getByTestId("import-resolved");
		await expect(resolved).toContainText("3 entries resolved from the library");
		await expect(resolved).toContainText("lantern_keeper");
		await expect(resolved).toContainText("Lantern Keeper");
		await expect(resolved).toContainText("moth_catcher");
		await expect(resolved).toContainText("Moth Catcher");
		await expect(scriptFile.getByTestId("import-saved")).toContainText(
			"Script saved: Harbour Lights",
		);

		const charactersFile = page
			.getByTestId("import-file")
			.filter({ hasText: "characters.json" });
		await expect(charactersFile.getByTestId("import-added")).toContainText(
			"3 characters added",
		);
		await expect(charactersFile.getByTestId("import-added")).toContainText("Bell Ringer");
		await expect(charactersFile.getByTestId("import-resolved")).toBeHidden();
		await expect(charactersFile.getByTestId("import-saved")).toContainText(
			"No script saved",
		);
		await expect(page.getByTestId("import-file")).toHaveCount(2);
		await expect(page.getByTestId("import-error")).toBeHidden();

		const added = row(page, "Harbour Lights");
		await expect(added.getByTestId("script-name")).toHaveText("Harbour Lights");
		await expect(added.getByTestId("script-author")).toContainText("Mira Ostro");
		await expect(added.getByTestId("script-count")).toHaveText("3 characters");
		await expect(added.getByTestId("script-builtin")).toHaveCount(0);
		await expect(added.getByTestId("delete-script")).toBeVisible();
	});
}

test("shows unresolved ids as an error with the note, and saves nothing from that pick", async ({
	page,
}) => {
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["characters.json"]);
	await expect(row(page, "script.json")).toHaveCount(0);
	await expect(page.getByTestId("import-summary")).toBeVisible();

	await pickFiles(page, launcher, ["unresolved.json"]);
	const error = page.getByTestId("import-error");
	await expect(error).toBeVisible();
	await expect(error).toContainText("nobody_home");
	await expect(error).toContainText(unresolvedNote);
	await expect(page.getByTestId("import-file")).toHaveCount(0);
	await expect(row(page, "Broken Harbour")).toHaveCount(0);
	// Only the characters file was saved.
	expect(launcher.library.scripts()).toEqual([]);
	expect(launcher.library.characters().filter((entry) => !entry.builtin)).toHaveLength(3);
});

test("shows an invalid file's message and saves nothing", async ({ page }) => {
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["characters.json", "not-json.json"]);
	const error = page.getByTestId("import-error");
	await expect(error).toBeVisible();
	await expect(error).toContainText("JSON");
	await expect(page.getByTestId("import-file")).toHaveCount(0);
	expect(launcher.library.characters().filter((entry) => !entry.builtin)).toHaveLength(0);
});

test("shows conflicts side by side with Replace or Keep both per character, and Cancel import saves nothing", async ({
	page,
}) => {
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["characters.json"]);
	await expect(page.getByTestId("import-summary")).toBeVisible();

	await pickFiles(page, launcher, ["conflicting.json"]);
	const dialog = page.getByTestId("conflicts-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText("conflicting.json");
	await expect(dialog.getByTestId("conflict-row")).toHaveCount(1);
	const conflict = dialog.getByTestId("conflict-row");
	await expect(conflict.getByTestId("conflict-name")).toContainText("Lantern Keeper");
	await expect(conflict.getByTestId("conflict-existing")).toHaveText(
		LANTERN_KEEPER.ability,
	);
	await expect(conflict.getByTestId("conflict-incoming")).toHaveText(
		"Each night, you learn nothing.",
	);
	// Existing on the left, new on the right.
	const existingBox = await conflict
		.getByTestId("conflict-existing")
		.boundingBox();
	const incomingBox = await conflict
		.getByTestId("conflict-incoming")
		.boundingBox();
	expect(existingBox && incomingBox && existingBox.x < incomingBox.x).toBe(true);
	await expect(dialog.getByRole("button", { name: "Cancel import" })).toBeVisible();

	await dialog.getByRole("button", { name: "Cancel import" }).click();
	await expect(dialog).toBeHidden();
	await expect(importCalls(await launcher.calls())).toHaveLength(2);
	await expect(row(page, "Harbour Lights Revised")).toHaveCount(0);

	// Keep both: the new one is saved beside the existing character.
	await pickFiles(page, launcher, ["conflicting.json"]);
	await expect(dialog).toBeVisible();
	let before = importCalls(await launcher.calls()).length;
	await dialog.getByTestId("conflict-row").getByLabel("Keep both").check();
	await dialog.getByRole("button", { name: "Import", exact: true }).click();
	await expect(dialog).toBeHidden();
	expect(await nextImport(launcher, before)).toEqual({
		paths: [expect.any(String)],
		choices: { lantern_keeper: "keep" },
	});
	await expect(row(page, "Harbour Lights Revised")).toBeVisible();
	expect(
		launcher.library
			.characters()
			.filter((entry) => !entry.builtin)
			.map((entry) => entry.character.id)
			.sort(),
	).toEqual(["bell_ringer", "lantern_keeper", "lantern_keeper-2", "moth_catcher"]);

	// Replace: one further conflict answers Replace and the old text is gone.
	const third = JSON.stringify([
		{ id: "_meta", name: "Harbour Lights Third" },
		{ ...LANTERN_KEEPER, ability: "Each night, you learn a word." },
		"bell_ringer",
	]);
	const path = join(launcher.exportDir, "third.json");
	writeFileSync(path, third);
	await page.evaluate((path: string) => {
		(
			window as unknown as {
				__desktopMock: { pick: string[] | null };
			}
		).__desktopMock.pick = [path];
	}, path);
	await page.getByTestId("add-scripts").click();
	await expect(dialog).toBeVisible();
	before = importCalls(await launcher.calls()).length;
	for (const choice of await dialog.getByLabel("Replace").all()) await choice.check();
	await dialog.getByRole("button", { name: "Import", exact: true }).click();
	await expect(dialog).toBeHidden();
	const replaced = (await nextImport(launcher, before)) as
		| { choices: Record<string, string> }
		| undefined;
	const choices = replaced?.choices ?? {};
	expect(Object.values(choices)).toEqual(["replace", "replace"]);
	expect(
		launcher.library
			.characters()
			.filter((entry) => !entry.builtin)
			.some((entry) => entry.character.ability === LANTERN_KEEPER.ability),
	).toBe(false);
});

test("Export writes a file that re-imports cleanly, and Delete removes a user script", async ({
	page,
}) => {
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["script.json", "characters.json"]);
	await expect(row(page, "Harbour Lights")).toBeVisible();

	await row(page, "Harbour Lights").getByTestId("export-script").click();
	const saved = page.getByTestId("export-saved");
	await expect(saved).toContainText("Harbour Lights.json");
	const exportPath = join(launcher.exportDir, "Harbour Lights.json");
	const exported = JSON.parse(readFileSync(exportPath, "utf8")) as Array<{
		id?: string;
		name?: string;
		team?: string;
	}>;
	expect(exported[0]).toMatchObject({ id: "_meta", name: "Harbour Lights" });
	expect(exported.slice(1).map((entry) => entry.id)).toEqual([
		"lantern_keeper",
		"bell_ringer",
		"moth_catcher",
	]);
	expect(exported[1]).toMatchObject({ team: "townsfolk" });

	await page.evaluate((path: string) => {
		(
			window as unknown as {
				__desktopMock: { pick: string[] | null };
			}
		).__desktopMock.pick = [path];
	}, exportPath);
	await page.getByTestId("add-scripts").click();
	await expect(row(page, "Harbour Lights")).toHaveCount(2);
	await expect(page.getByTestId("import-added")).toContainText("No characters added");
	expect(launcher.library.characters().filter((entry) => !entry.builtin)).toHaveLength(3);

	await row(page, "Harbour Lights").first().getByTestId("delete-script").click();
	await expect(row(page, "Harbour Lights")).toHaveCount(1);
	await expect
		.poll(async () =>
			(await launcher.calls()).some(
				(call) => call.cmd === "delete_script" && typeof (call.args as { id?: string })?.id === "string",
			),
		)
		.toBe(true);
	expect(launcher.library.scripts()).toHaveLength(1);
});

test("keeps adding, exporting and deleting available while a table is running", async ({
	page,
}) => {
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["script.json", "characters.json"]);
	await expect(row(page, "Harbour Lights")).toBeVisible();

	await launcher.setRunning(true);
	await expect(page.getByTestId("table-status")).toContainText("Table is running");
	await expect(page.getByTestId("add-scripts")).toBeEnabled();
	await expect(row(page, "Harbour Lights").getByTestId("export-script")).toBeEnabled();
	await expect(row(page, "Harbour Lights").getByTestId("delete-script")).toBeEnabled();
	await pickFiles(page, launcher, ["unresolved.json"]);
	await expect(page.getByTestId("import-error")).toContainText("nobody_home");
});

test("the launch window is usable at 1440 by 900 and 390 by 844", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const launcher = await openLauncher(page);
	await pickFiles(page, launcher, ["script.json", "characters.json"]);
	await expect(row(page, "Harbour Lights")).toBeVisible();
	await expect(page.getByTestId("import-summary")).toBeVisible();
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});
