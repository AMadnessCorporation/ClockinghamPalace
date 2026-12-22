import { existsSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptCharacter } from "../packages/engine/src/index.js";
import { listCommands } from "../packages/host/src/commands.js";
import { createTable, type Table } from "../packages/host/src/index.js";
import { openLibrary } from "../packages/host/src/library.js";
import { packScripts } from "../packages/host/src/pack.js";

/**
 * Invented characters for these tests. The script lists ids only, so it
 * resolves through the library, and its _meta night order reverses the numbers.
 */
const LAMPLIGHTER: ScriptCharacter = {
	id: "lamplighter",
	name: "Lamplighter",
	team: "townsfolk",
	ability: "Each night, point at a player: you learn if they are evil.",
	firstNight: 10,
	firstNightReminder: "The Lamplighter points at a player.",
	reminders: ["Checked"],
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
	firstNight: 20,
	firstNightReminder: "The Bell Ringer learns a wrong name.",
	reminders: [],
	remindersGlobal: ["Wrong name"],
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

const HOLLOW_KING: ScriptCharacter = {
	id: "hollow_king",
	name: "Hollow King",
	team: "demon",
	ability: "Each night, choose a player: they are hollowed.",
	reminders: [],
	remindersGlobal: [],
	setup: false,
	special: [],
	jinxes: [],
};

const HARBOUR = [
	{ id: "_meta", name: "Harbour Lights", author: "Mira Ostro", firstNight: ["bell_ringer", "lamplighter"] },
	LAMPLIGHTER.id,
	BELL_RINGER.id,
	MOTH_CATCHER.id,
	HOLLOW_KING.id,
];

const QUAY = [
	{ id: "_meta", name: "Quay At Dawn", author: "Mira Ostro" },
	LAMPLIGHTER.id,
	HOLLOW_KING.id,
];

const file = (...entries: unknown[]) => JSON.stringify(entries);

type ScriptTable = Table & {
	scriptId: string;
	scriptCharacters: ScriptCharacter[];
};

type View = {
	scriptName: string;
	setup?: { bag: Array<{ id: string }>; bluffs: Array<{ id: string } | null> };
	seats: Array<{ seatNumber: number; character?: { id: string } }>;
	[key: string]: unknown;
};

const tempDirs: string[] = [];
const tables: Table[] = [];
let commandCounter = 0;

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
	const dir = mkdtempSync(join(tmpdir(), "clockingham-script-choice-"));
	tempDirs.push(dir);
	return dir;
}

function track(table: Table): ScriptTable {
	tables.push(table);
	return table as ScriptTable;
}

function cmd(table: Table, token: string, type: string, payload: Record<string, unknown> = {}) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `script-choice-${commandCounter}-${type}`,
	});
}

function joinAs(table: Table, name: string, role: "storyteller" | "player") {
	const result = table.join({
		name,
		role,
		...(role === "storyteller" ? { hostToken: table.hostToken } : {}),
	});
	if (!result.ok) throw new Error(`join failed for ${name}`);
	return result.token;
}

function viewOf(table: Table, token: string): View {
	const view = table.viewFor(token);
	if (!view) throw new Error("view missing");
	return view as unknown as View;
}

/** A data folder whose library holds the two invented scripts, and a table on it. */
function tableWithScripts() {
	const dataDir = tempDataDir();
	const library = openLibrary({ dataDir });
	expect(
		library.importFiles([file(...HARBOUR), file(...QUAY), JSON.stringify([LAMPLIGHTER, BELL_RINGER, MOTH_CATCHER, HOLLOW_KING])]),
	).toMatchObject({
		status: "imported",
	});
	const scriptIds = library.scripts().map((script) => ({
		id: script.id,
		name: script.meta?.name ?? "",
	}));
	const harbour = scriptIds.find((script) => script.name === "Harbour Lights")?.id ?? "";
	const quay = scriptIds.find((script) => script.name === "Quay At Dawn")?.id ?? "";
	const table = track(createTable({ name: "Thornfield", seatCount: 5, dataDir, library }));
	const storyteller = joinAs(table, "Rae", "storyteller");
	const player = joinAs(table, "Ines", "player");
	return { dataDir, library, table, storyteller, player, harbour, quay };
}

function events(dataDir: string) {
	const db = new DatabaseSync(join(dataDir, "table.sqlite"));
	try {
		const rows = db
			.prepare("SELECT seq, type, payload_json FROM events ORDER BY seq")
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			seq: Number(row.seq),
			type: String(row.type),
			payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
		}));
	} finally {
		db.close();
	}
}

describe("choosing the script in setup", () => {
	it("is a storyteller command", () => {
		expect(listCommands()).toContainEqual({ type: "script.set", role: "storyteller" });
	});

	it("starts a new host with Issues Arising when no script has been chosen", () => {
		const { table, storyteller } = tableWithScripts();
		const builtIn = packScripts()[0];
		expect(viewOf(table, storyteller).scriptName).toBe("Issues Arising");
		expect(table.scriptCharacters.map((character) => character.id)).toEqual(
			builtIn?.characters.map((character) => character.id),
		);
	});

	it("a player cannot choose the script", () => {
		const { table, player, harbour } = tableWithScripts();
		expect(cmd(table, player, "script.set", { scriptId: harbour })).toMatchObject({ ok: false });
	});

	it("refuses a script the host does not have", () => {
		const { table, storyteller } = tableWithScripts();
		expect(cmd(table, storyteller, "script.set", { scriptId: "script-999" })).toMatchObject({ ok: false });
		expect(viewOf(table, storyteller).scriptName).toBe("Issues Arising");
	});

	it("gives the table the chosen script's characters and logs a script.set event", () => {
		const { dataDir, table, storyteller, player, harbour } = tableWithScripts();
		expect(cmd(table, storyteller, "script.set", { scriptId: harbour })).toEqual({ ok: true });
		expect(table.scriptId).toBe(harbour);
		expect(table.scriptCharacters.map((character) => character.id)).toEqual([
			"lamplighter",
			"bell_ringer",
			"moth_catcher",
			"hollow_king",
		]);
		// The characters are the library's full objects, not the script file's ids.
		expect(table.scriptCharacters[0]?.reminders).toEqual(["Checked"]);
		expect(viewOf(table, storyteller).scriptName).toBe("Harbour Lights");
		expect(viewOf(table, player).scriptName).toBe("Harbour Lights");
		expect(events(dataDir)).toContainEqual(
			expect.objectContaining({
				type: "script.set",
				payload: expect.objectContaining({ scriptName: "Harbour Lights", actorName: "Rae" }),
			}),
		);
	});

	it("changing the script clears the bag, the bluffs and the assigned characters", () => {
		const { table, storyteller, harbour, quay } = tableWithScripts();
		const lamplighter = { id: "lamplighter", name: "Lamplighter", type: "townsfolk" };
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		cmd(table, storyteller, "bag.add", { character: lamplighter });
		cmd(table, storyteller, "bluff.set", { slot: 0, character: lamplighter });
		cmd(table, storyteller, "character.assign", { seatNumber: 2, character: lamplighter });
		const before = viewOf(table, storyteller);
		expect(before.setup?.bag).toHaveLength(1);
		expect(before.setup?.bluffs[0]?.id).toBe("lamplighter");
		expect(before.seats.find((seat) => seat.seatNumber === 2)?.character?.id).toBe("lamplighter");

		expect(cmd(table, storyteller, "script.set", { scriptId: quay })).toEqual({ ok: true });
		const after = viewOf(table, storyteller);
		expect(after.scriptName).toBe("Quay At Dawn");
		expect(after.setup).toEqual({ bag: [], bluffs: [null, null, null] });
		expect(after.seats.every((seat) => seat.character === undefined)).toBe(true);
	});

	it("is refused once characters are distributed, and allowed again after New game", () => {
		const { table, storyteller, harbour, quay } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		expect(cmd(table, storyteller, "distribute")).toEqual({ ok: true });
		const refused = cmd(table, storyteller, "script.set", { scriptId: quay });
		expect(refused).toMatchObject({ ok: false });
		expect("message" in refused && refused.message).toMatch(/distribute characters/i);
		expect(viewOf(table, storyteller).scriptName).toBe("Harbour Lights");

		expect(cmd(table, storyteller, "game.new", { force: true })).toEqual({ ok: true });
		expect(cmd(table, storyteller, "script.set", { scriptId: quay })).toEqual({ ok: true });
		expect(viewOf(table, storyteller).scriptName).toBe("Quay At Dawn");
	});

	it("New game keeps the script", () => {
		const { table, storyteller, player, harbour } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		const characters = table.scriptCharacters;
		expect(cmd(table, storyteller, "game.new", { force: true })).toEqual({ ok: true });
		expect(table.scriptId).toBe(harbour);
		expect(table.scriptCharacters).toEqual(characters);
		expect(viewOf(table, player).scriptName).toBe("Harbour Lights");
	});

	it("undo puts back the previous script and what the change cleared", () => {
		const { table, storyteller, harbour, quay } = tableWithScripts();
		const lamplighter = { id: "lamplighter", name: "Lamplighter", type: "townsfolk" };
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		cmd(table, storyteller, "bag.add", { character: lamplighter });
		expect(cmd(table, storyteller, "script.set", { scriptId: quay })).toEqual({ ok: true });
		const pending = table.pendingUndo(storyteller);
		expect(pending).toMatchObject({ ok: true, action: { type: "script.set", actorName: "Rae" } });
		const seq = pending.ok ? (pending.action?.seq ?? -1) : -1;
		expect(table.undo(storyteller, seq)).toEqual({ ok: true });
		const view = viewOf(table, storyteller);
		expect(view.scriptName).toBe("Harbour Lights");
		expect(view.setup?.bag.map((token) => token.id)).toEqual(["lamplighter"]);
	});

	it("a deleted or edited library character does not change a running game or a saved one", () => {
		const { dataDir, library, table, storyteller, harbour } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		const frozen = table.scriptCharacters;
		table.close();

		// A later import replaces the library's Lamplighter with different ability text.
		expect(
			library.importFiles(
				[file({ ...LAMPLIGHTER, ability: "Each night, you learn nothing." })],
				{ lamplighter: "replace" },
			),
		).toMatchObject({ status: "imported" });
		expect(library.deleteScript(harbour)).toBe(true);
		expect(library.deleteCharacter("bell_ringer")).toBe("deleted");

		const restarted = track(createTable({ dataDir, library }));
		expect(restarted.scriptCharacters).toEqual(frozen);
		expect(viewOf(restarted, joinAs(restarted, "Nova", "storyteller")).scriptName).toBe("Harbour Lights");
	});

	it("a saved table resumes with the same characters after a restart", () => {
		const { dataDir, library, table, storyteller, harbour } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		const frozen = table.scriptCharacters;
		table.close();
		const restarted = track(createTable({ dataDir, library }));
		expect(restarted.scriptId).toBe(harbour);
		expect(restarted.scriptCharacters).toEqual(frozen);
	});

	it("a saved record without a script resumes with Issues Arising, not the last chosen script", () => {
		const { dataDir, library, table, storyteller, harbour } = tableWithScripts();
		expect(cmd(table, storyteller, "script.set", { scriptId: harbour })).toEqual({ ok: true });
		table.stop();
		table.close();
		const db = new DatabaseSync(join(dataDir, "table.sqlite"));
		try {
			const row = db
				.prepare("SELECT record_json FROM table_record WHERE id = 1")
				.get() as { record_json: string };
			const record = JSON.parse(row.record_json) as Record<string, unknown>;
			delete record.script;
			db.prepare("UPDATE table_record SET record_json = ? WHERE id = 1").run(
				JSON.stringify(record),
			);
		} finally {
			db.close();
		}
		const restarted = track(createTable({ dataDir, library }));
		const builtIn = packScripts()[0];
		expect(restarted.scriptId).toBe("issues-arising");
		expect(restarted.scriptCharacters.map((character) => character.id)).toEqual(
			builtIn?.characters.map((character) => character.id),
		);
	});

	it("a stopped or new table on this host starts with the script last chosen here", () => {
		const { dataDir, library, table, storyteller, harbour } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		table.stop();
		table.close();

		const stopped = track(createTable({ dataDir, library }));
		expect(stopped.scriptId).toBe(harbour);
		stopped.close();

		// A table with no saved record on this host.
		unlinkSync(join(dataDir, "table.sqlite"));
		const fresh = track(createTable({ dataDir, library }));
		expect(fresh.scriptId).toBe(harbour);
		expect(fresh.scriptCharacters.map((character) => character.id)).toContain("moth_catcher");
	});

	it("keeps the choice on this host even when its script is later deleted", () => {
		const { dataDir, library, table, storyteller, harbour } = tableWithScripts();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		table.stop();
		table.close();
		expect(library.deleteScript(harbour)).toBe(true);

		const stopped = track(createTable({ dataDir, library }));
		expect(stopped.scriptCharacters.map((character) => character.id)).toContain("bell_ringer");
	});
});

describe("what the script choice sends", () => {
	it("gives players and spectators the script's name and no storyteller-only data", () => {
		const { table, storyteller, player, harbour } = tableWithScripts();
		const spectator = joinAs(table, "Sol", "player");
		cmd(table, storyteller, "bag.add", {
			character: { id: "lamplighter", name: "Lamplighter", type: "townsfolk" },
		});
		cmd(table, storyteller, "script.set", { scriptId: harbour });

		for (const token of [player, spectator]) {
			const view = viewOf(table, token);
			expect(view.scriptName).toBe("Harbour Lights");
			const json = JSON.stringify(view);
			expect(json).not.toContain('"setup"');
			expect(json).not.toContain('"bag"');
			expect(json).not.toContain('"special"');
			expect(json).not.toContain('"reminders"');
			expect(json).not.toContain('"remindersGlobal"');
			expect(json).not.toContain("lamplighter");
		}
		expect(JSON.stringify(table.publicState())).not.toContain("lamplighter");
	});

	it("leaves the host's library files as they are", () => {
		const { dataDir, table, storyteller, harbour } = tableWithScripts();
		const snapshot = () =>
			["characters", "scripts"].flatMap((sub) =>
				readdirSync(join(dataDir, sub)).sort().map((name) => join(sub, name)),
			);
		const before = snapshot();
		cmd(table, storyteller, "script.set", { scriptId: harbour });
		expect(snapshot()).toEqual(before);
		expect(existsSync(join(dataDir, "last-script.json"))).toBe(true);
	});
});
