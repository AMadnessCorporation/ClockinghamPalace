import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScriptCharacter } from "../packages/engine/src/index.js";
import { packCharacters } from "../packages/host/src/pack.js";
import { runCommand } from "./helpers/desktop-host.js";
import {
	baseUrlFrom,
	root,
	startHostProcess,
} from "./helpers/library-host.js";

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

const BELL_RINGER: ScriptCharacter = {
	id: "bell_ringer",
	name: "Bell Ringer",
	team: "outsider",
	ability: "You start knowing one wrong name.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const MOTH_CATCHER: ScriptCharacter = {
	id: "moth_catcher",
	name: "Moth Catcher",
	team: "minion",
	ability: "Each night, point at a player: they see moths.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const CHANGED_LANTERN: ScriptCharacter = {
	...LANTERN_KEEPER,
	ability: "Each night, you learn nothing.",
};

const CHARACTERS = [LANTERN_KEEPER, BELL_RINGER, MOTH_CATCHER];
const IDs = CHARACTERS.map((character) => character.id);

const scriptFile = JSON.stringify([
	{ id: "_meta", name: "Harbour Lights", author: "Mira Ostro" },
	...IDs,
]);
const charactersFile = JSON.stringify(CHARACTERS);
const unresolvedFile = JSON.stringify([
	{ id: "_meta", name: "Broken Harbour" },
	"lantern_keeper",
	"nobody_home",
]);
const conflictingFile = JSON.stringify([
	{ id: "_meta", name: "Harbour Lights Revised", author: "Mira Ostro" },
	CHANGED_LANTERN,
	"bell_ringer",
	"moth_catcher",
]);

type ListedScript = {
	id: string;
	name: string | null;
	author: string | null;
	characterIds: string[];
	builtin: boolean;
};

type LibraryList = {
	characters: Array<ScriptCharacter & { builtin: boolean }>;
	scripts: ListedScript[];
};

const tempDirs: string[] = [];

afterAll(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), `cp-desktop-scripts-${prefix}-`));
	tempDirs.push(dir);
	return dir;
}

describe("the host's library API for the launcher", () => {
	beforeAll(async () => {
		await runCommand("npm run build", [], { cwd: root, shell: true });
	}, 200_000);

	async function startHost(dataDir: string) {
		const host = await startHostProcess(
			["--port", "0", "--data-dir", dataDir],
			{ env: { CLOCKINGHAM_EXIT_ON_STDIN_CLOSE: "1" }, stdin: "pipe" },
		);
		await host.waitFor(/Host link: /);
		return { host, base: baseUrlFrom(host.output()) };
	}

	async function post(base: string, path: string, body: unknown) {
		const response = await fetch(`${base}${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: response.status, body: await response.json() };
	}

	const list = async (base: string): Promise<LibraryList> =>
		(await (await fetch(`${base}/api/library`)).json()) as LibraryList;

	it("lists the built-in script first, marked as built-in, with its author and character count", async () => {
		const { host, base } = await startHost(tempDir("list"));
		try {
			const before = await list(base);
			expect(before.scripts).toHaveLength(1);
			expect(before.scripts[0]).toMatchObject({
				builtin: true,
				name: "Issues Arising",
				author: "ClockinghamPalace",
			});
			expect(before.scripts[0]?.characterIds).toHaveLength(
				packCharacters().length,
			);

			await post(base, "/api/library/import", { files: [scriptFile, charactersFile] });
			const after = await list(base);
			expect(after.scripts).toHaveLength(2);
			expect(after.scripts[1]).toMatchObject({
				builtin: false,
				name: "Harbour Lights",
				author: "Mira Ostro",
				characterIds: IDs,
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("reports an import per file: the characters added, the entries resolved and the script saved, in any file order", async () => {
		const byFile = {
			[scriptFile]: {
				added: [],
				resolved: CHARACTERS.map((character) => ({
					entry: character.id,
					id: character.id,
				})),
				script: { meta: { name: "Harbour Lights" } },
			},
			[charactersFile]: {
				added: CHARACTERS.map((character) => ({ id: character.id })),
				resolved: [],
				script: null,
			},
		};
		for (const files of [
			[scriptFile, charactersFile],
			[charactersFile, scriptFile],
		]) {
			const { host, base } = await startHost(tempDir("files"));
			try {
				const imported = await post(base, "/api/library/import", { files });
				expect(imported.status).toBe(200);
				expect(imported.body.status).toBe("imported");
				expect(imported.body.files).toHaveLength(2);
				expect(imported.body.files[0]).toMatchObject(byFile[files[0] ?? ""]);
				expect(imported.body.files[1]).toMatchObject(byFile[files[1] ?? ""]);
			} finally {
				await host.stop();
			}
		}
	}, 120_000);

	it("exports a built-in script, and its file re-imports cleanly", async () => {
		const { host, base } = await startHost(tempDir("export"));
		try {
			const builtin = (await list(base)).scripts[0];
			if (!builtin) throw new Error("No built-in script listed");
			const response = await fetch(
				`${base}/api/library/scripts/${builtin.id}/export`,
			);
			expect(response.status).toBe(200);
			const exported = (await response.json()) as Array<{ id?: string; name?: string }>;
			expect(exported[0]).toMatchObject({ id: "_meta", name: "Issues Arising" });
			expect(exported).toHaveLength(builtin.characterIds.length + 1);

			const again = await post(base, "/api/library/import", {
				files: [JSON.stringify(exported)],
			});
			expect(again.body).toMatchObject({ status: "imported", added: [] });
			expect(again.body.files[0].added).toEqual([]);
			const after = await list(base);
			expect(after.scripts).toHaveLength(2);
			expect(after.scripts[1]).toMatchObject({
				builtin: false,
				name: "Issues Arising",
				characterIds: builtin.characterIds,
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("refuses to delete a built-in script", async () => {
		const { host, base } = await startHost(tempDir("delete"));
		try {
			const builtin = (await list(base)).scripts[0];
			if (!builtin) throw new Error("No built-in script listed");
			const deleted = await fetch(`${base}/api/library/scripts/${builtin.id}`, {
				method: "DELETE",
			});
			expect(deleted.status).toBe(403);
			expect(await deleted.json()).toEqual({ error: "BUILTIN" });
			expect((await list(base)).scripts).toEqual([builtin]);
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("answers one library request without starting a table, and leaves table.sqlite alone", async () => {
		const dataDir = tempDir("request");
		const savedGame = join(dataDir, "table.sqlite");
		writeFileSync(savedGame, "a saved game from a host that crashed");
		const request = async (value: unknown) => {
			const host = await startHostProcess(
				["--library-request", "--data-dir", dataDir],
				{ stdin: "pipe" },
			);
			host.child.stdin?.end(`${JSON.stringify(value)}\n`);
			expect(await host.exited, host.output()).toBe(0);
			const line = host
				.output()
				.split(/\r?\n/)
				.map((entry) => entry.trim())
				.filter((entry) => entry.startsWith("{"))
				.at(-1);
			expect(line, `no answer in:\n${host.output()}`).toBeDefined();
			return JSON.parse(line ?? "{}");
		};

		const imported = await request({
			method: "POST",
			path: "/api/library/import",
			body: { files: [scriptFile, charactersFile] },
		});
		expect(imported.status).toBe(200);
		expect(imported.body).toMatchObject({ status: "imported" });

		const listed = await request({ method: "GET", path: "/api/library" });
		expect(listed.status).toBe(200);
		expect(listed.body.scripts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "Harbour Lights", builtin: false }),
			]),
		);

		const invalid = await request({
			method: "POST",
			path: "/api/library/import",
			body: { files: ["not json"] },
		});
		expect(invalid).toMatchObject({ status: 400, body: { status: "invalid" } });

		expect(readdirSync(join(dataDir, "scripts"))).toHaveLength(1);
		expect(readdirSync(join(dataDir, "characters"))).toHaveLength(3);
		expect(readFileSync(savedGame, "utf8")).toBe(
			"a saved game from a host that crashed",
		);
	}, 60_000);
});

describe("the launcher's file picker", () => {
	const srcTauri = resolve(root, "desktop/src-tauri");
	const rust = () =>
		[
			...readdirSync(join(srcTauri, "src"))
				.filter((name) => name.endsWith(".rs"))
				.map((name) => readFileSync(join(srcTauri, "src", name), "utf8")),
		]
			.join("\n");

	it("allows only the open dialog, and the picker offers .json files and several files", () => {
		expect(readFileSync(join(srcTauri, "Cargo.toml"), "utf8")).toMatch(
			/tauri-plugin-dialog/,
		);
		const capability = JSON.parse(
			readFileSync(join(srcTauri, "capabilities/default.json"), "utf8"),
		) as { permissions?: string[] };
		expect([...(capability.permissions ?? [])].sort()).toEqual([
			"core:default",
			"dialog:allow-open",
		]);
		expect(rust()).toMatch(/tauri_plugin_dialog::init\(\)/);
		expect(rust()).toMatch(/add_filter\(\s*"[^"]*"\s*,\s*&\["json"\]\s*\)/);
		expect(rust()).toMatch(/multiple\(true\)|pick_files\(/);
	});

	it("has the commands behind the Scripts section", () => {
		const source = rust();
		for (const command of [
			"pick_script_files",
			"list_scripts",
			"import_files",
			"export_script",
			"delete_script",
		]) {
			expect(source, command).toContain(command);
		}
	});
});

const appEnabled = process.env.DESKTOP_APP_TEST === "1";
const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
const appBinary = join(root, "desktop/src-tauri/target/debug", exe("clockingham-desktop"));

function cargoEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	const bin = join(homedir(), ".cargo", "bin");
	if (existsSync(bin)) env.PATH = `${bin}${delimiter}${env.PATH ?? ""}`;
	return env;
}

type ProbeOp =
	| { op: "import"; paths: string[]; choices?: Record<string, "replace" | "keep"> }
	| { op: "list" }
	| { op: "export"; id: string; dir: string }
	| { op: "delete"; id: string };

type ProbeAnswer = { ok?: unknown; error?: string };

/**
 * Runs library operations through the launcher binary with no table running.
 * The answers come back in the order of the operations.
 */
async function launchProbe(ops: ProbeOp[]): Promise<{
	answers: ProbeAnswer[];
	dataDir: string;
	output: string;
}> {
	const base = tempDir("probe");
	const home = join(base, "home");
	const xdg = join(base, "xdg");
	const appdata = join(base, "appdata");
	const exportDir = join(base, "exports");
	for (const dir of [home, xdg, appdata, exportDir]) {
		mkdirSync(dir, { recursive: true });
	}
	const request = join(base, "ops.json");
	writeFileSync(request, JSON.stringify({ ops: ops.map((op) => ({ ...op, dir: exportDir })) }));

	const env = cargoEnv();
	for (const key of [
		"PORT",
		"DATA_DIR",
		"NODE_OPTIONS",
		"TURN_URL",
		"TURN_URLS",
		"TURN_USERNAME",
		"TURN_CREDENTIAL",
		"TURN_KEY_ID",
		"TURN_KEY_API_TOKEN",
		"CLOCKINGHAM_EXIT_ON_STDIN_CLOSE",
		"CLOCKINGHAM_FAKE_TUNNEL_DIR",
		"CLOCKINGHAM_FAKE_HOST_OUT",
		"CLOCKINGHAM_FAKE_HOST_EXIT",
	]) {
		delete env[key];
	}
	env.HOME = home;
	env.USERPROFILE = home;
	env.XDG_DATA_HOME = xdg;
	env.APPDATA = appdata;
	env.LOCALAPPDATA = appdata;
	env.CLOCKINGHAM_LIBRARY_PROBE = request;

	const child: ChildProcess = spawn(appBinary, ["--library-probe"], {
		cwd: base,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const exitCode = await new Promise<number | null>((resolveExit) => {
		const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
		child.once("exit", (code) => {
			clearTimeout(timer);
			resolveExit(code);
		});
	});
	const output = `stdout:\n${stdout}\nstderr:\n${stderr}`;
	expect(exitCode, `probe exit code. ${output}`).toBe(0);
	const answers = stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as ProbeAnswer);
	expect(answers, `one answer per operation. ${output}`).toHaveLength(ops.length);
	const dataDir =
		process.platform === "darwin"
			? join(home, "Library", "Application Support", "clockingham-palace")
			: process.platform === "win32"
				? join(appdata, "clockingham-palace")
				: join(xdg, "clockingham-palace");
	return { answers, dataDir, output };
}

function writeScripts(dir: string, names: string[]): string[] {
	const scripts = join(dir, "picked");
	mkdirSync(scripts);
	return names.map((name, index) => {
		const path = join(scripts, `pick-${index}-${name}`);
		writeFileSync(
			path,
			{
				script: scriptFile,
				characters: charactersFile,
				unresolved: unresolvedFile,
				conflicting: conflictingFile,
			}[name] ?? "not json",
		);
		return path;
	});
}

describe.skipIf(!appEnabled)("the launcher's Scripts section with no table running", () => {
	beforeAll(async () => {
		if (!appEnabled) return;
		await runCommand("npm run build", [], {
			cwd: root,
			env: cargoEnv(),
			shell: true,
		});
		await runCommand(
			process.execPath,
			[join(root, "scripts/desktop/prepare.mjs")],
			{ cwd: root, env: cargoEnv() },
		);
		await runCommand(
			process.env.CARGO ?? "cargo",
			["build", "--manifest-path", join(root, "desktop/src-tauri/Cargo.toml")],
			{ cwd: join(root, "desktop/src-tauri"), env: cargoEnv() },
		);
		expect(existsSync(appBinary), `app binary at ${appBinary}`).toBe(true);
	}, 1_500_000);

	it("sends every chosen file as one batch in any order, and the list shows the script", async () => {
		for (const names of [
			["script", "characters"],
			["characters", "script"],
		]) {
			const paths = writeScripts(tempDir("picked"), names);
			const probe = await launchProbe([
				{ op: "import", paths },
				{ op: "list" },
			]);
			const imported = probe.answers[0]?.ok as
				| { status: string; files: unknown[] }
				| undefined;
			expect(probe.answers[0]?.error, probe.output).toBeUndefined();
			expect(imported?.status).toBe("imported");
			expect(imported?.files).toHaveLength(2);
			const listed = probe.answers[1]?.ok as LibraryList | undefined;
			expect(listed?.scripts).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						name: "Harbour Lights",
						author: "Mira Ostro",
						builtin: false,
						characterIds: IDs,
					}),
				]),
			);
			// The characters reached the host as contents: a path is not JSON.
			expect(readdirSync(join(probe.dataDir, "characters"))).toHaveLength(3);
			expect(readdirSync(join(probe.dataDir, "scripts"))).toHaveLength(1);
			expect(existsSync(join(probe.dataDir, "table.sqlite"))).toBe(false);
		}
	}, 240_000);

	it("reports unresolved ids, takes Replace or Keep both, exports and re-imports, and refuses to delete a built-in", async () => {
		const paths = writeScripts(tempDir("mixed"), [
			"unresolved",
			"characters",
			"conflicting",
		]);
		const [unresolved, characters, conflicting] = paths as [string, string, string];
		const probe = await launchProbe([
			{ op: "import", paths: [unresolved] },
			{ op: "list" },
			{ op: "import", paths: [characters] },
			{ op: "import", paths: [conflicting] },
			{ op: "import", paths: [conflicting], choices: { lantern_keeper: "keep" } },
			{ op: "list" },
			{ op: "export", id: "issues-arising", dir: "" },
			{ op: "delete", id: "issues-arising" },
			{ op: "list" },
		]);
		const [first, , , conflict, kept, afterKeep, exported, deleted, final] =
			probe.answers;
		expect(first?.ok, probe.output).toEqual({
			status: "unresolved",
			ids: ["lantern_keeper", "nobody_home"],
		});
		expect((probe.answers[1]?.ok as LibraryList | undefined)?.scripts).toHaveLength(
			1,
		);

		expect(conflict?.ok, probe.output).toMatchObject({
			status: "conflicts",
			conflicts: [
				{
					id: "lantern_keeper",
					existing: { ability: LANTERN_KEEPER.ability },
					incoming: { ability: CHANGED_LANTERN.ability },
				},
			],
		});
		expect(kept?.ok, probe.output).toMatchObject({
			status: "imported",
			added: [{ id: "lantern_keeper-2" }],
		});
		expect(
			(afterKeep?.ok as LibraryList | undefined)?.scripts.map((script) => [
				script.name,
				script.builtin,
			]),
		).toEqual([
			["Issues Arising", true],
			["Harbour Lights Revised", false],
		]);

		const exportPath = exported?.ok as string | undefined;
		expect(typeof exportPath, probe.output).toBe("string");
		expect(JSON.parse(readFileSync(exportPath ?? "", "utf8"))[0]).toMatchObject({
			id: "_meta",
			name: "Issues Arising",
		});
		const again = await launchProbe([
			{ op: "import", paths: [exportPath ?? ""] },
			{ op: "delete", id: "issues-arising" },
			{ op: "list" },
		]);
		expect(again.answers[0]?.ok, again.output).toMatchObject({
			status: "imported",
			added: [],
		});
		expect(again.answers[1]?.error, again.output).toBeTruthy();
		expect(
			(again.answers[2]?.ok as LibraryList | undefined)?.scripts.filter(
				(script) => script.builtin,
			),
		).toHaveLength(1);
		expect(deleted?.error, probe.output).toBeTruthy();
		expect(final?.ok && (final.ok as LibraryList).scripts).toHaveLength(2);
	}, 240_000);

	it("reports a file it cannot use and saves nothing from that batch", async () => {
		const paths = writeScripts(tempDir("bad"), ["characters", "bad"]);
		const probe = await launchProbe([
			{ op: "import", paths },
			{ op: "import", paths: [join(tempDir("missing"), "gone.json")] },
			{ op: "list" },
		]);
		expect(probe.answers[0]?.ok, probe.output).toMatchObject({
			status: "invalid",
		});
		expect(probe.answers[1]?.error, probe.output).toBeTruthy();
		expect((probe.answers[2]?.ok as LibraryList | undefined)?.characters).toHaveLength(
			packCharacters().length,
		);
	}, 240_000);
});
