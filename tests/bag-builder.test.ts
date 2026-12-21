import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { CharacterToken } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";

const root = resolve(import.meta.dirname, "..");
const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};
const INTROVERT: CharacterToken = {
	id: "introvert",
	name: "Introvert",
	type: "outsider",
};
const ARISTOCRAT: CharacterToken = {
	id: "aristocrat",
	name: "Aristocrat",
	type: "minion",
};
const DEVIL: CharacterToken = {
	id: "devil",
	name: "Devil",
	type: "demon",
};
const BANDIT: CharacterToken = {
	id: "bandit",
	name: "Bandit",
	type: "drifter",
};
const OFF_SCRIPT: CharacterToken = {
	id: "lamplighter",
	name: "Lamplighter",
	type: "townsfolk",
};
const HERO: CharacterToken = { id: "hero", name: "Hero", type: "townsfolk" };
const BOOKKEEPER: CharacterToken = {
	id: "bookkeeper",
	name: "Bookkeeper",
	type: "townsfolk",
};
const SWORDSMAN: CharacterToken = {
	id: "swordsman",
	name: "Swordsman",
	type: "townsfolk",
};

type SetupView = {
	setup?: {
		bag: CharacterToken[];
		bluffs: Array<CharacterToken | null>;
	};
};

type PackCharacter = {
	id: string;
	name: string;
	team: string;
	setupModifier?: boolean;
	bagDisabled?: boolean;
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-bag-"));
	tempDirs.push(dir);
	return dir;
}

function storedEvents(dataDir: string): StoredEvent[] {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
	try {
		const rows = db
			.prepare(
				"SELECT game_id, seq, type, payload_json, audience_json FROM events ORDER BY seq",
			)
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			gameId: String(row.game_id),
			seq: Number(row.seq),
			type: String(row.type),
			payload: JSON.parse(String(row.payload_json)) as Record<
				string,
				unknown
			>,
			audience: JSON.parse(String(row.audience_json)) as unknown,
		}));
	} finally {
		db.close();
	}
}

function setup(options: { dataDir: string; seatCount?: number }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: options.seatCount ?? 12,
		dataDir: options.dataDir,
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	const player = table.join({ name: "Ines", role: "player" });
	const spectator = table.join({ name: "Sora", role: "player" });
	if (!storyteller.ok || !player.ok || !spectator.ok) {
		throw new Error("join failed");
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		playerToken: player.token,
		spectatorToken: spectator.token,
	};
}

let commandCounter = 0;

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown>,
) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `bag-${commandCounter}`,
	});
}

function setupView(table: Table, token: string): SetupView {
	return (table.viewFor(token) ?? {}) as unknown as SetupView;
}

function pendingAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

describe("M1b.1 bag builder: seed pack flags", () => {
	it("marks setup-modifier and never-in-the-bag characters in the seed pack", () => {
		const characters = readdirSync(packCharactersDir)
			.filter((file) => file.endsWith(".json"))
			.sort()
			.map(
				(file) =>
					JSON.parse(
						readFileSync(join(packCharactersDir, file), "utf8"),
					) as PackCharacter,
			);
		const byId = new Map(characters.map((character) => [character.id, character]));

		expect(
			characters
				.filter((character) => character.setupModifier === true)
				.map((character) => character.id)
				.sort(),
		).toEqual(["alcoholic", "aristocrat"]);
		expect(
			characters
				.filter((character) => character.bagDisabled === true)
				.map((character) => character.id),
		).toEqual(["alcoholic"]);
		expect(byId.get("cook")?.setupModifier).not.toBe(true);
		expect(byId.get("cook")?.bagDisabled).not.toBe(true);
	});
});

describe("M1b.1 bag builder: bag and bluffs through the command list", () => {
	it("adds duplicates, off-script characters and any number of characters without enforcing reference counts", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });

		for (let index = 0; index < 8; index += 1) {
			expect(
				send(table, stToken, "bag.add", { character: CLAIRVOYANT }),
			).toMatchObject({ ok: true });
		}
		expect(
			send(table, stToken, "bag.add", { character: OFF_SCRIPT }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.add", { character: DEVIL }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.add", { character: DEVIL }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.add", { character: BANDIT }),
		).toMatchObject({ ok: true });

		const view = setupView(table, stToken);
		expect(view.setup?.bag).toHaveLength(12);
		expect(
			view.setup?.bag.filter((character) => character.id === "clairvoyant"),
		).toHaveLength(8);
		expect(view.setup?.bag).toContainEqual(OFF_SCRIPT);
		expect(
			view.setup?.bag.filter((character) => character.id === "devil"),
		).toHaveLength(2);
		expect(view.setup?.bag).toContainEqual(BANDIT);
		expect(view.setup?.bluffs).toEqual([null, null, null]);

		const wren = table.join({
			name: "Wren",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		expect(wren.ok).toBe(true);
		if (!wren.ok) return;
		expect(setupView(table, wren.token).setup).toEqual(view.setup);

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("bag.add");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toContain("Rae");

		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual(
			Array.from({ length: 12 }, () => "bag.add"),
		);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(events.map((event) => event.seq)).toEqual(
			events.map((_, index) => index),
		);
		for (const event of events) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
		expect(events[8].payload).toMatchObject({
			character: OFF_SCRIPT,
		});
	});

	it("removes one copy of a character at a time and never drops below zero", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		expect(
			send(table, stToken, "bag.add", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.add", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.remove", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });
		expect(setupView(table, stToken).setup?.bag).toEqual([CLAIRVOYANT]);
		expect(
			send(table, stToken, "bag.remove", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });
		expect(setupView(table, stToken).setup?.bag).toEqual([]);
		expect(
			send(table, stToken, "bag.remove", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: false });
		expect(setupView(table, stToken).setup?.bag).toEqual([]);

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("bag.remove");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toContain("Rae");

		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"bag.add",
			"bag.add",
			"bag.remove",
			"bag.remove",
		]);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		for (const event of events.slice(2)) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
				character: CLAIRVOYANT,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}

		const reopened = createTable({
			name: "Thornfield",
			seatCount: 12,
			dataDir,
		});
		try {
			expect(setupView(reopened, stToken).setup?.bag).toEqual([]);
			const latest = pendingAction(reopened, stToken);
			expect(latest.type).toBe("bag.remove");
			expect(send(reopened, stToken, "undo", { seq: latest.seq })).toMatchObject(
				{ ok: true },
			);
			expect(setupView(reopened, stToken).setup?.bag).toEqual([
				CLAIRVOYANT,
			]);
		} finally {
			reopened.close();
		}
	});

	it("rejects Regulars and House Rules from the bag and from the bluffs", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });

		for (const type of ["regular", "house-rule"] as const) {
			const character = {
				id: `${type}-one`,
				name: type === "regular" ? "Regular One" : "House Rule One",
				type,
			};
			expect(
				send(table, stToken, "bag.add", { character }),
			).toMatchObject({ ok: false, code: "INVALID_CHARACTER" });
			expect(
				send(table, stToken, "bluff.set", { slot: 0, character }),
			).toMatchObject({ ok: false, code: "INVALID_CHARACTER" });
		}
		expect(setupView(table, stToken).setup).toEqual({
			bag: [],
			bluffs: [null, null, null],
		});
		expect(storedEvents(dataDir)).toEqual([]);
		table.close();
	});

	it("offers only Townsfolk and Outsiders as Demon bluffs and rejects other types", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });

		expect(
			send(table, stToken, "bluff.set", { slot: 0, character: HERO }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bluff.set", { slot: 1, character: BOOKKEEPER }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bluff.set", { slot: 2, character: INTROVERT }),
		).toMatchObject({ ok: true });
		expect(setupView(table, stToken).setup?.bluffs).toEqual([
			HERO,
			BOOKKEEPER,
			INTROVERT,
		]);

		for (const [slot, character] of [
			[1, DEVIL],
			[1, ARISTOCRAT],
			[1, BANDIT],
		] as const) {
			expect(
				send(table, stToken, "bluff.set", { slot, character }),
				character.type,
			).toMatchObject({ ok: false });
		}
		expect(setupView(table, stToken).setup?.bluffs).toEqual([
			HERO,
			BOOKKEEPER,
			INTROVERT,
		]);

		// Off-script Townsfolk are allowed too.
		expect(
			send(table, stToken, "bluff.set", { slot: 1, character: OFF_SCRIPT }),
		).toMatchObject({ ok: true });
		expect(setupView(table, stToken).setup?.bluffs).toEqual([
			HERO,
			OFF_SCRIPT,
			INTROVERT,
		]);

		expect(
			send(table, stToken, "bluff.set", { slot: 2, character: null }),
		).toMatchObject({ ok: true });
		expect(setupView(table, stToken).setup?.bluffs).toEqual([
			HERO,
			OFF_SCRIPT,
			null,
		]);

		expect(
			send(table, stToken, "bluff.set", { slot: 3, character: HERO }),
		).toMatchObject({ ok: false });

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("bluff.set");
		expect(pending.actorName).toBe("Rae");
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"bluff.set",
			"bluff.set",
			"bluff.set",
			"bluff.set",
			"bluff.set",
		]);
		expect(events[0].payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			slot: 0,
			character: HERO,
		});
		expect(events[4].payload).toMatchObject({ slot: 2, character: null });
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(
			events.every((event) =>
				JSON.stringify(event.audience).includes("storyteller"),
			),
		).toBe(true);
	});

	it("clears a bluff of another type that a table already holds when rebuilt from its saved log", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		expect(
			send(table, stToken, "bluff.set", { slot: 0, character: HERO }),
		).toMatchObject({ ok: true });
		const gameId = table.gameId;
		table.close();

		const db = new DatabaseSync(join(dataDir, "table.sqlite"));
		try {
			const insert = db.prepare(
				"INSERT INTO events (game_id, seq, timestamp, type, payload_json, audience_json) VALUES (?, ?, ?, ?, ?, ?)",
			);
			insert.run(
				gameId,
				1,
				Date.now(),
				"bluff.set",
				JSON.stringify({
					actorSeatId: stSeatId,
					actorName: "Rae",
					slot: 1,
					character: ARISTOCRAT,
				}),
				JSON.stringify(["storyteller"]),
			);
			insert.run(
				gameId,
				2,
				Date.now(),
				"bluff.set",
				JSON.stringify({
					actorSeatId: stSeatId,
					actorName: "Rae",
					slot: 2,
					character: BANDIT,
				}),
				JSON.stringify(["storyteller"]),
			);
		} finally {
			db.close();
		}

		const reopened = createTable({ name: "Thornfield", seatCount: 12, dataDir });
		try {
			expect(setupView(reopened, stToken).setup?.bluffs).toEqual([
				HERO,
				null,
				null,
			]);
		} finally {
			reopened.close();
		}
	});

	it("documents that only Townsfolk and Outsiders are offered as bluffs in the setup notes", () => {
		const operations = readFileSync(
			resolve(root, "docs/storyteller-operations.md"),
			"utf8",
		);
		const bluffLine =
			operations
				.split("\n")
				.find((line) => /bluffs/i.test(line) && /pick/i.test(line)) ?? "";
		expect(bluffLine).toMatch(/Demon bluffs/i);
		expect(bluffLine).toMatch(/Townsfolk/i);
		expect(bluffLine).toMatch(/Outsiders/i);
		expect(operations).toMatch(/bluff[^.\n]*cleared|cleared[^.\n]*bluff/i);
	});

	it("never sends bag or bluff data to players, spectators or public state", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			dataDir,
		});
		expect(
			send(table, stToken, "bag.add", { character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "bag.add", { character: ARISTOCRAT })).toMatchObject(
			{ ok: true },
		);
		expect(
			send(table, stToken, "bluff.set", { slot: 0, character: HERO }),
		).toMatchObject({ ok: true });

		for (const view of [
			table.viewFor(playerToken),
			table.viewFor(spectatorToken),
		]) {
			expect(view).not.toBeNull();
			expect(Object.hasOwn(view ?? {}, "setup")).toBe(false);
			const serialized = JSON.stringify(view);
			for (const hidden of [
				CLAIRVOYANT.id,
				CLAIRVOYANT.name,
				ARISTOCRAT.id,
				ARISTOCRAT.name,
				HERO.id,
				HERO.name,
				"bag",
				"bluffs",
			]) {
				expect(serialized, `leaked ${hidden}`).not.toContain(hidden);
			}
		}
		const publicSerialized = JSON.stringify(table.publicState());
		for (const hidden of [CLAIRVOYANT.name, ARISTOCRAT.name, HERO.name]) {
			expect(publicSerialized).not.toContain(hidden);
		}
		table.close();
	});

	it("rebuilds bag and bluffs from the log and undoes bag additions and bluff choices", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		expect(send(table, stToken, "bag.add", { character: CLAIRVOYANT })).toMatchObject(
			{ ok: true },
		);
		expect(send(table, stToken, "bag.add", { character: DEVIL })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "bag.add", { character: INTROVERT })).toMatchObject(
			{ ok: true },
		);
		expect(
			send(table, stToken, "bluff.set", { slot: 0, character: HERO }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bluff.set", { slot: 2, character: SWORDSMAN }),
		).toMatchObject({ ok: true });
		const before = setupView(table, stToken).setup;
		expect(before).toEqual({
			bag: [CLAIRVOYANT, DEVIL, INTROVERT],
			bluffs: [HERO, null, SWORDSMAN],
		});
		table.close();

		const reopened = createTable({ name: "Thornfield", seatCount: 12, dataDir });
		try {
			expect(setupView(reopened, stToken).setup).toEqual(before);
			const latest = pendingAction(reopened, stToken);
			expect(latest.type).toBe("bluff.set");
			expect(send(reopened, stToken, "undo", { seq: latest.seq })).toMatchObject(
				{ ok: true },
			);
			expect(setupView(reopened, stToken).setup?.bluffs).toEqual([
				HERO,
				null,
				null,
			]);
			expect(setupView(reopened, stToken).setup?.bag).toEqual([
				CLAIRVOYANT,
				DEVIL,
				INTROVERT,
			]);

			const earlierBluff = pendingAction(reopened, stToken);
			expect(earlierBluff.type).toBe("bluff.set");
			expect(send(reopened, stToken, "undo", { seq: earlierBluff.seq })).toMatchObject(
				{ ok: true },
			);
			expect(setupView(reopened, stToken).setup?.bluffs).toEqual([
				null,
				null,
				null,
			]);

			const latestBag = pendingAction(reopened, stToken);
			expect(latestBag.type).toBe("bag.add");
			expect(latestBag.description).toContain("Rae");
			expect(send(reopened, stToken, "undo", { seq: latestBag.seq })).toMatchObject(
				{ ok: true },
			);
			expect(setupView(reopened, stToken).setup?.bag).toEqual([
				CLAIRVOYANT,
				DEVIL,
			]);
		} finally {
			reopened.close();
		}
	});
});
