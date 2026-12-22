import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { nightOrder, type ScriptCharacter } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";
import { openLibrary } from "../packages/host/src/library.js";
import { packCharacters } from "../packages/host/src/pack.js";
import {
	baseUrlFrom,
	root,
	runCommand,
	startHostProcess,
} from "./helpers/library-host.js";

/**
 * Invented characters for these tests. "Clockwork Mouse" is named so an
 * id-only entry finds it by name alone.
 */
const LAMPLIGHTER: ScriptCharacter = {
	id: "lamplighter",
	name: "Lamplighter",
	team: "townsfolk",
	ability: "Each night, point at a player: you learn if they are evil.",
	firstNight: 12,
	otherNight: 8,
	firstNightReminder: "The Lamplighter points at a player.",
	reminders: ["Checked"],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const CLOCKWORK_MOUSE: ScriptCharacter = {
	id: "mouse",
	name: "Clockwork Mouse",
	team: "outsider",
	ability: "You wind down at dusk.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const TAVERN_DWELLER: ScriptCharacter = {
	id: "homebrewtroublebrewingdrunk",
	name: "Tavern Dweller",
	team: "outsider",
	ability: "Each dawn, you learn one wrong fact about a player.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const SECOND_MOUSE: ScriptCharacter = {
	...CLOCKWORK_MOUSE,
	id: "windup_mouse",
	ability: "You wind down at dawn.",
};

const KETTLE: ScriptCharacter = {
	id: "kettle",
	name: "Kettle",
	team: "minion",
	ability: "Each night, choose a player: they whistle.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

/** A character of each storyteller-only type: stored by the library, never used in a game until V2. */
const LANTERN_KEEPER: ScriptCharacter = {
	id: "lantern_keeper",
	name: "Lantern Keeper",
	team: "fabled",
	ability: "Once per game, name a player: they learn a fact.",
	firstNight: 1,
	otherNight: 2,
	firstNightReminder: "The Lantern Keeper points at a player.",
	otherNightReminder: "The Lantern Keeper points at a player.",
	reminders: ["Lit"],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const BELL_RINGER: ScriptCharacter = {
	id: "bell_ringer",
	name: "Bell Ringer",
	team: "loric",
	ability: "Once per game, ring the bell: the day ends early.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const STORYTELLER_ONLY_TERMS = ["lantern_keeper", "Lantern Keeper", "bell_ringer", "Bell Ringer"];

const file = (...entries: unknown[]) => JSON.stringify(entries);
const meta = (name: string, extra: Record<string, unknown> = {}) => ({
	id: "_meta",
	name,
	...extra,
});

type Library = ReturnType<typeof openLibrary>;
type ListedCharacter = ScriptCharacter & { builtin?: boolean };

const tempDirs: string[] = [];
const tables: Table[] = [];

afterEach(() => {
	for (const table of tables.splice(0)) {
		try {
			table.close();
		} catch {
			// Already closed.
		}
	}
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-library-"));
	tempDirs.push(dir);
	return dir;
}

/** The library's own characters, by id, in the order they were imported. */
function userCharacters(library: Library): Record<string, ListedCharacter> {
	const out: Record<string, ListedCharacter> = {};
	for (const entry of library.characters()) {
		if (!entry.builtin) out[entry.character.id] = entry.character;
	}
	return out;
}

function ids(library: Library, id: string): string[] {
	const script = library.scripts().find((candidate) => candidate.id === id);
	return script?.characterIds ?? [];
}

function folderSnapshot(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const sub of ["characters", "scripts"]) {
		const path = join(dir, sub);
		if (!existsSync(path)) continue;
		for (const name of readdirSync(path).sort()) {
			out[`${sub}/${name}`] = readFileSync(join(path, name), "utf8");
		}
	}
	return out;
}

describe("the character library: resolution steps", () => {
	it("saves a full character and lists it with the built-ins", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const result = library.importFiles([file(LAMPLIGHTER)]);
		expect(result).toMatchObject({ status: "imported" });
		expect(library.characters().map((entry) => entry.character.id)).toContain(
			"lamplighter",
		);
		expect(library.scripts()).toEqual([]);
		// The pack's script characters are part of the library.
		for (const character of packCharacters()) {
			expect(
				library
					.characters()
					.find((entry) => entry.character.id === character.id),
			).toMatchObject({ builtin: true, character });
		}
	});

	it("resolves an id-only entry by exact id, as a string or as an object with only id", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(LAMPLIGHTER)])).toMatchObject({
			status: "imported",
		});
		const result = library.importFiles([
			file(meta("Night A"), "lamplighter", { id: "lamplighter" }),
		]);
		expect(result).toMatchObject({
			status: "imported",
			resolved: [
				{ entry: "lamplighter", id: "lamplighter" },
				{ entry: "lamplighter", id: "lamplighter" },
			],
		});
	});

	it("resolves an id-only entry by exact id, whatever the character's name", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(TAVERN_DWELLER)])).toMatchObject({
			status: "imported",
		});
		expect(
			library.importFiles([file(meta("Night B"), "homebrewtroublebrewingdrunk")]),
		).toMatchObject({
			status: "imported",
			resolved: [
				{ entry: "homebrewtroublebrewingdrunk", id: "homebrewtroublebrewingdrunk" },
			],
		});
	});

	it("resolves an id-only entry by normalised name, whatever the character's id", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(CLOCKWORK_MOUSE)])).toMatchObject({
			status: "imported",
		});

		const result = library.importFiles([file(meta("Night B"), "clockwork_mouse")]);
		expect(result).toMatchObject({
			status: "imported",
			resolved: [{ entry: "clockwork_mouse", id: "mouse" }],
		});
		// An id that no character is named after stays unresolved.
		expect(library.importFiles([file("homebrew_brewing")])).toMatchObject({
			status: "unresolved",
			ids: ["homebrew_brewing"],
		});
	});

	it("rejects an import with unresolved ids and saves nothing", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const result = library.importFiles([
			file(meta("Night C"), "lamplighter", "nobody_here", "still_nobody"),
		]);
		expect(result).toEqual({
			status: "unresolved",
			ids: ["lamplighter", "nobody_here", "still_nobody"],
		});
		expect(library.scripts()).toEqual([]);
		expect(Object.keys(userCharacters(library))).toEqual([]);
	});

	it("prefers the most recently imported character when several match by name", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(
			library.importFiles([file(CLOCKWORK_MOUSE), file(SECOND_MOUSE)]),
		).toMatchObject({ status: "imported" });
		const result = library.importFiles([file(meta("One"), "clockwork_mouse")]);
		expect(result).toMatchObject({
			status: "imported",
			resolved: [{ entry: "clockwork_mouse", id: "windup_mouse" }],
		});
	});
});

describe("the character library: files imported together are one batch", () => {
	it("takes every full character first, so entries resolve in any order", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const result = library.importFiles([
			file(meta("Mixed"), "kettle", KETTLE, "lamplighter", LAMPLIGHTER),
		]);
		expect(result).toMatchObject({
			status: "imported",
			resolved: [
				{ entry: "kettle", id: "kettle" },
				{ entry: "lamplighter", id: "lamplighter" },
			],
		});
		expect(ids(library, (result as { script: { id: string } }).script.id)).toEqual([
			"kettle",
			"kettle",
			"lamplighter",
			"lamplighter",
		]);
	});

	it("resolves an id-only entry against a full character in another file of the same batch, in either file order", () => {
		for (const order of [
			[file(meta("Two files"), "kettle"), file(KETTLE)],
			[file(KETTLE), file(meta("Two files"), "kettle")],
		]) {
			const library = openLibrary({ dataDir: tempDataDir() });
			const result = library.importFiles(order);
			expect(result).toMatchObject({
				status: "imported",
				resolved: [{ entry: "kettle", id: "kettle" }],
			});
			expect(Object.keys(userCharacters(library))).toEqual(["kettle"]);
		}
	});

	it("rejects only ids unresolved after the whole batch", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const result = library.importFiles([
			file(meta("Batch"), "kettle", "missing_one"),
			file(KETTLE),
		]);
		expect(result).toEqual({ status: "unresolved", ids: ["missing_one"] });
		expect(Object.keys(userCharacters(library))).toEqual([]);
	});

	it("reuses a library character with the same normalised name and ability text instead of adding a copy", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(LAMPLIGHTER)])).toMatchObject({
			status: "imported",
		});
		const sameCharacter: ScriptCharacter = {
			...LAMPLIGHTER,
			id: "homebrewlamplighter",
			name: "Lamp Lighter!",
		};
		const result = library.importFiles([file(meta("Again"), sameCharacter)]);
		expect(result).toMatchObject({
			status: "imported",
			added: [],
			resolved: [{ entry: "homebrewlamplighter", id: "lamplighter" }],
		});
		expect(Object.keys(userCharacters(library))).toEqual(["lamplighter"]);
	});
});

describe("the character library: conflicts", () => {
	const CHANGED: ScriptCharacter = { ...LAMPLIGHTER, ability: "Each night, you learn nothing." };

	it("returns a conflict for a full character whose id exists with different data, and saves nothing until it is resolved", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(LAMPLIGHTER)])).toMatchObject({
			status: "imported",
		});
		const result = library.importFiles([file(meta("Change"), CHANGED)]);
		expect(result).toMatchObject({
			status: "conflicts",
			conflicts: [{ id: "lamplighter", incoming: CHANGED }],
		});
		expect(userCharacters(library).lamplighter?.ability).toBe(
			LAMPLIGHTER.ability,
		);
		expect(library.scripts()).toEqual([]);
	});

	it("treats the same normalised name with different ability text as a conflict", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(LAMPLIGHTER)])).toMatchObject({
			status: "imported",
		});
		const result = library.importFiles([
			file({ ...CHANGED, id: "other_lamplighter" }),
		]);
		expect(result).toMatchObject({
			status: "conflicts",
			conflicts: [{ id: "lamplighter" }],
		});
	});

	it("replaces the library character when the caller chooses replace", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		library.importFiles([file(LAMPLIGHTER)]);
		const result = library.importFiles([file(meta("Change"), CHANGED)], {
			lamplighter: "replace",
		});
		expect(result).toMatchObject({ status: "imported" });
		const characters = userCharacters(library);
		expect(Object.keys(characters)).toEqual(["lamplighter"]);
		expect(characters.lamplighter?.ability).toBe(CHANGED.ability);
		// The replaced character leaves the library's list, not only its folder.
		expect(
			library.characters().filter((entry) => entry.character.id === "lamplighter"),
		).toEqual([expect.objectContaining({ builtin: false, character: CHANGED })]);
	});

	it("keeps both characters when the caller chooses keep, giving the new one a -2 id", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		library.importFiles([file(LAMPLIGHTER)]);
		library.importFiles([file(LAMPLIGHTER)]);
		expect(library.importFiles([file(meta("Change"), CHANGED)], {
			lamplighter: "keep",
		})).toMatchObject({
			status: "imported",
			added: [{ id: "lamplighter-2" }],
			resolved: [{ entry: "lamplighter", id: "lamplighter-2" }],
		});
		expect(Object.keys(userCharacters(library)).sort()).toEqual([
			"lamplighter",
			"lamplighter-2",
		]);
		// A third version conflicts with both copies; keeping both gives it -3.
		expect(
			library.importFiles(
				[file({ ...CHANGED, ability: "Nothing at all." })],
				{ lamplighter: "keep", "lamplighter-2": "keep" },
			),
		).toMatchObject({ status: "imported", added: [{ id: "lamplighter-3" }] });
		expect(Object.keys(userCharacters(library)).sort()).toEqual([
			"lamplighter",
			"lamplighter-2",
			"lamplighter-3",
		]);
	});

	it("never replaces a built-in: a conflicting upload is always kept as a copy", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const builtin = packCharacters()[0];
		const changed: ScriptCharacter = { ...builtin, ability: "A changed ability." };
		const result = library.importFiles([file(changed)]);
		expect(result).toMatchObject({
			status: "imported",
			added: [{ id: `${builtin.id}-2` }],
		});
		expect(
			library
				.characters()
				.find((entry) => entry.character.id === builtin.id),
		).toMatchObject({ builtin: true, character: builtin });
	});
});

describe("the character library: scripts", () => {
	it("saves a script for a file with a _meta entry or id-only entries, and none for a plain array of full characters", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		library.importFiles([file(KETTLE)]);
		const withMeta = library.importFiles([
			file(meta("Kettle Night", { author: "Ines" }), "kettle"),
		]);
		const withoutMeta = library.importFiles([file("kettle", KETTLE)]);
		const scriptId = (withMeta as { script: { id: string } }).script.id;
		expect(library.scripts()).toEqual([
			{
				id: scriptId,
				meta: { id: "_meta", name: "Kettle Night", author: "Ines" },
				characterIds: ["kettle"],
			},
			{
				id: (withoutMeta as { script: { id: string } }).script.id,
				meta: null,
				characterIds: ["kettle", "kettle"],
			},
		]);
	});

	it("exports a script in the homebrew format with every character as a full object, and re-importing it gives the same script", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const imported = library.importFiles([
			file(
				meta("Kettle Night", { author: "Ines", firstNight: ["kettle"] }),
				KETTLE,
				"kettle",
			),
		]) as { script: { id: string } };
		const exported = library.exportScript(imported.script.id);
		expect(exported?.[0]).toEqual({
			id: "_meta",
			name: "Kettle Night",
			author: "Ines",
			firstNight: ["kettle"],
		});
		expect(exported).toHaveLength(3);
		for (const entry of exported?.slice(1) ?? []) {
			expect(entry).toMatchObject({ id: "kettle", name: "Kettle", team: "minion" });
		}

		const again = library.importFiles([JSON.stringify(exported)]) as {
			status: string;
			added: unknown[];
			script: { id: string };
		};
		expect(again.status).toBe("imported");
		// Every character matches the library, so nothing is added again.
		expect(again.added).toEqual([]);
		const script = library.scripts().find((candidate) => candidate.id === again.script.id);
		expect(script?.meta).toEqual(library.scripts()[0]?.meta);
		expect(script?.characterIds).toEqual(["kettle", "kettle"]);
	});

	it("deletes a script, and a library character only when no script uses it", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const { script } = library.importFiles([file(meta("Kettle Night"), KETTLE)]) as {
			script: { id: string };
		};
		expect(library.deleteCharacter("kettle")).toBe("in use");
		expect(library.deleteCharacter(packCharacters()[0].id)).toBe("builtin");
		expect(library.deleteCharacter("nobody")).toBe("not found");
		expect(library.deleteScript(script.id)).toBe(true);
		expect(library.deleteScript(script.id)).toBe(false);
		expect(library.deleteCharacter("kettle")).toBe("deleted");
		expect(userCharacters(library)).toEqual({});
	});
});

describe("the character library: the two storyteller-only types", () => {
	it("imports a file holding both types whole and saves them to the library and the script", () => {
		const dataDir = tempDataDir();
		const library = openLibrary({ dataDir });
		const result = library.importFiles([
			file(meta("Lantern Night"), LANTERN_KEEPER, KETTLE, BELL_RINGER),
		]) as { status: string; added: ScriptCharacter[]; script: { id: string } };
		expect(result.status).toBe("imported");
		expect(result.added.map((character) => character.id)).toEqual([
			"lantern_keeper",
			"kettle",
			"bell_ringer",
		]);
		expect(ids(library, result.script.id)).toEqual(["lantern_keeper", "kettle", "bell_ringer"]);
		const reopened = openLibrary({ dataDir });
		expect(userCharacters(reopened).lantern_keeper?.team).toBe("fabled");
		expect(userCharacters(reopened).bell_ringer?.team).toBe("loric");
	});

	it("resolves id-only entries that refer to them", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const result = library.importFiles([
			file(meta("Lantern Night"), "lantern_keeper", { id: "bell_ringer" }, "bell_ringer"),
			file(LANTERN_KEEPER, BELL_RINGER),
		]) as { status: string; added: ScriptCharacter[]; script: { id: string } };
		expect(result.status).toBe("imported");
		expect(result.added.map((character) => character.id)).toEqual(["lantern_keeper", "bell_ringer"]);
		expect(ids(library, result.script.id)).toEqual(["lantern_keeper", "bell_ringer", "bell_ringer"]);
	});

	it("keeps them on export, and the exported file imports again", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const { script } = library.importFiles([
			file(meta("Lantern Night"), LANTERN_KEEPER, BELL_RINGER),
		]) as { script: { id: string } };
		const exported = library.exportScript(script.id) as Array<Record<string, unknown>>;
		expect(exported.map((entry) => [entry.id, entry.team])).toEqual([
			["_meta", undefined],
			["lantern_keeper", "fabled"],
			["bell_ringer", "loric"],
		]);
		const again = library.importFiles([JSON.stringify(exported)]) as {
			status: string;
			added: unknown[];
		};
		expect(again).toMatchObject({ status: "imported", added: [] });
	});

	it("never shows or uses them in a game: not the table's characters, any view or the bag", () => {
		const dataDir = tempDataDir();
		const library = openLibrary({ dataDir });
		const { script } = library.importFiles([
			file(meta("Lantern Night"), LANTERN_KEEPER, KETTLE, BELL_RINGER),
		]) as { script: { id: string } };
		const table = createTable({ name: "Thornfield", seatCount: 5, library });
		tables.push(table);
		const storyteller = table.join({ name: "Rae", role: "storyteller", hostToken: table.hostToken });
		const player = table.join({ name: "Ines", role: "player" });
		if (!storyteller.ok || !player.ok) throw new Error("join failed");
		expect(table.command(storyteller.token, { type: "script.set", payload: { scriptId: script.id } })).toMatchObject({ ok: true });

		expect(table.scriptCharacters.map((character) => character.id)).toEqual(["kettle"]);
		for (const view of [table.viewFor(storyteller.token), table.viewFor(player.token)]) {
			const wire = JSON.stringify(view ?? {});
			for (const term of STORYTELLER_ONLY_TERMS) {
				expect(wire, `view mentions ${term}`).not.toContain(term);
			}
		}
		expect(
			table.command(storyteller.token, {
				type: "bag.add",
				payload: { character: { id: "lantern_keeper", name: "Lantern Keeper", type: "fabled" } },
			}),
		).toMatchObject({ ok: false });
		expect(
			table.command(storyteller.token, {
				type: "bluff.set",
				payload: { slot: 0, character: { id: "bell_ringer", name: "Bell Ringer", type: "loric" } },
			}),
		).toMatchObject({ ok: false });

		// A restarted host rebuilds the table's script from the event log.
		table.close();
		const restarted = createTable({ dataDir, library });
		tables.push(restarted);
		expect(restarted.scriptCharacters.map((character) => character.id)).toEqual(["kettle"]);
	});
});

describe("night order", () => {
	const character = (
		id: string,
		name: string,
		team: ScriptCharacter["team"],
		firstNight?: number,
		otherNight?: number,
	): ScriptCharacter => ({
		id,
		name,
		team,
		ability: "",
		reminders: [],
		remindersGlobal: [],
		setup: false,
		special: [],
		jinxes: [],
		...(firstNight !== undefined ? { firstNight } : {}),
		...(otherNight !== undefined ? { otherNight } : {}),
	});

	it("sorts by firstNight and otherNight numbers, leaving out characters with no action", () => {
		const script = {
			meta: null,
			characters: [
				character("owl", "Owl", "townsfolk", 30, 20),
				character("bee", "Bee", "townsfolk", 10, 5),
				character("ant", "Ant", "demon", undefined, undefined),
			],
		};
		expect(nightOrder(script, "first")).toEqual(["bee", "owl"]);
		expect(nightOrder(script, "other")).toEqual(["bee", "owl"]);
	});

	it("uses the script's _meta arrays to override the number order when present", () => {
		const characters = [
			character("owl", "Owl", "townsfolk", 30, 20),
			character("bee", "Bee", "townsfolk", 10, 5),
			character("ant", "Ant", "demon", 1, 1),
		];
		const script = {
			meta: { id: "_meta" as const, name: "Mixed", firstNight: ["owl", "ant"], otherNight: ["ant", "bee"] },
			characters,
		};
		expect(nightOrder(script, "first")).toEqual(["owl", "ant"]);
		expect(nightOrder(script, "other")).toEqual(["ant", "bee"]);
	});
});

describe("the character library: validation", () => {
	it("rejects files that are not JSON arrays with a clear message", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles(['{"id":"kettle"}'])).toMatchObject({
			status: "invalid",
			message: expect.stringMatching(/array/i),
		});
		expect(library.importFiles(["not json"])).toMatchObject({ status: "invalid" });
	});

	it("rejects entries without a usable id", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file(7)])).toMatchObject({
			status: "invalid",
			message: expect.stringMatching(/id/i),
		});
		expect(library.importFiles([file({ name: "No Id", team: "townsfolk" })])).toMatchObject({
			status: "invalid",
		});
		expect(library.importFiles([file("")])).toMatchObject({ status: "invalid" });
		expect(library.importFiles([file({ ...KETTLE, id: "" })])).toMatchObject({
			status: "invalid",
		});
	});

	it("rejects characters whose team is not one of the five teams", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		expect(library.importFiles([file({ ...KETTLE, team: "neighbour" })])).toMatchObject({
			status: "invalid",
			message: expect.stringMatching(/team/i),
		});
	});

	it("rejects files over 300 entries", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const entries = Array.from({ length: 300 }, (_, index) => `entry_${index}`);
		expect(library.importFiles([file(meta("Big"), ...entries)])).toMatchObject({
			status: "unresolved",
		});
		expect(library.importFiles([file(meta("Too big"), ...entries, "one_more")])).toMatchObject({
			status: "invalid",
			message: expect.stringMatching(/300/),
		});
	});

	it("rejects files over 5 MB", () => {
		const library = openLibrary({ dataDir: tempDataDir() });
		const padding = "x".repeat(5 * 1024 * 1024);
		expect(library.importFiles([file(meta("Huge"), { ...KETTLE, ability: padding })])).toMatchObject({
			status: "invalid",
			message: expect.stringMatching(/5 MB/),
		});
		expect(Object.keys(userCharacters(library))).toEqual([]);
	});
});

describe("the character library: the host's data folder", () => {
	it("keeps characters and scripts in characters/ and scripts/, separate from table.sqlite, and loads them back when reopened", () => {
		const dataDir = tempDataDir();
		const library = openLibrary({ dataDir });
		library.importFiles([file(meta("Kettle Night"), KETTLE)]);
		expect(readdirSync(join(dataDir, "characters")).length).toBe(1);
		expect(readdirSync(join(dataDir, "scripts")).length).toBe(1);
		expect(existsSync(join(dataDir, "table.sqlite"))).toBe(false);

		const reopened = openLibrary({ dataDir });
		expect(Object.keys(userCharacters(reopened))).toEqual(["kettle"]);
		expect(reopened.scripts()[0]?.characterIds).toEqual(["kettle"]);
	});

	it("is left unchanged by Stop table, New game, Clear game and a table restart", () => {
		const dataDir = tempDataDir();
		const library = openLibrary({ dataDir });
		library.importFiles([file(meta("Kettle Night"), KETTLE)]);
		const table = createTable({ name: "Thornfield", seatCount: 5, dataDir });
		tables.push(table);
		const before = folderSnapshot(dataDir);

		const storyteller = table.join({ name: "Rae", role: "storyteller", hostToken: table.hostToken });
		if (!storyteller.ok) throw new Error("storyteller join failed");
		// Clear game and New game are both game.new.
		for (const payload of [{ force: true }, { force: true }]) {
			expect(table.command(storyteller.token, { type: "game.new", payload })).toMatchObject({ ok: true });
		}
		table.stop();
		table.close();
		expect(folderSnapshot(dataDir)).toEqual(before);

		const restarted = createTable({ dataDir });
		tables.push(restarted);
		expect(folderSnapshot(dataDir)).toEqual(before);
		expect(Object.keys(userCharacters(openLibrary({ dataDir })))).toEqual(["kettle"]);
	});
});

describe("the desktop API for the library", () => {
	beforeAll(async () => {
		await runCommand("npm run build", [], { cwd: root, shell: true });
	}, 200_000);

	async function post(base: string, path: string, body: unknown) {
		const response = await fetch(`${base}${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: response.status, body: await response.json() };
	}

	it("imports, lists, exports and deletes over 127.0.0.1 only, and a restarted host loads the library back", async () => {
		const dataDir = tempDataDir();
		const start = async () => {
			const host = await startHostProcess(["--port", "0", "--data-dir", dataDir], {
				env: { CLOCKINGHAM_EXIT_ON_STDIN_CLOSE: "1" },
				stdin: "pipe",
			});
			await host.waitFor(/Host link: /);
			return host;
		};
		let host = await start();
		const base = baseUrlFrom(host.output());
		try {
			const imported = await post(base, "/api/library/import", {
				files: [file(meta("Kettle Night"), KETTLE)],
			});
			expect(imported.status).toBe(200);
			expect(imported.body).toMatchObject({ status: "imported", added: [{ id: "kettle" }] });

			const list = await (await fetch(`${base}/api/library`)).json();
			expect(list.scripts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "Kettle Night", characterIds: ["kettle"] }),
			]),
		);
			expect(list.characters).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: "kettle", builtin: false })]),
			);
			const scriptId = list.scripts.find(
				(script: { name: string | null }) => script.name === "Kettle Night",
			).id;

			const exported = await fetch(`${base}/api/library/scripts/${scriptId}/export`);
			expect(exported.headers.get("content-type")).toMatch(/json/);
			expect((await exported.json())[1]).toMatchObject({ id: "kettle", name: "Kettle" });

			// Stop table in the desktop app closes the host's standard input.
			host.child.stdin?.end();
			expect(await host.exited).toBe(0);
			host = await start();
			const again = baseUrlFrom(host.output());
			expect((await (await fetch(`${again}/api/library`)).json()).scripts).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: scriptId, characterIds: ["kettle"] }),
				]),
			);

			expect((await fetch(`${again}/api/library/characters/kettle`, { method: "DELETE" })).status).toBe(409);
			expect((await fetch(`${again}/api/library/scripts/${scriptId}`, { method: "DELETE" })).status).toBe(200);
			expect((await fetch(`${again}/api/library/characters/kettle`, { method: "DELETE" })).status).toBe(200);
			expect((await (await fetch(`${again}/api/library`)).json()).characters).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ id: "kettle" })]),
			);

			// The public tunnel address never serves the local-only routes.
			const spoofed = await fetch(`${again}/api/library`, {
				headers: { "x-forwarded-host": "someone.example.com" },
			});
			expect(spoofed.status).toBe(404);
			expect((await post(again, "/api/library/import", { files: ["not json"] })).status).toBe(400);
		} finally {
			await host.stop();
		}
	}, 60_000);
});
