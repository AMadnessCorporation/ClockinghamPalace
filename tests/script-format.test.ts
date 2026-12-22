import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type GameCharacter,
	hasSpecial,
	readScript,
	reminderEffect,
	SCRIPT_TEAMS,
	TEAM_NAMES,
	tokenFor,
	toTeam,
	writeScript,
} from "../packages/engine/src/index.js";
import { openEventStore } from "../packages/host/src/event-store.js";
import { createTable, type Table } from "../packages/host/src/index.js";
import { packCharacters, packRooms } from "../packages/host/src/pack.js";

const root = resolve(import.meta.dirname, "..");
const packDir = resolve(root, "packs", "issues-arising");
const scriptPath = resolve(packDir, "scripts", "issues-arising.json");

/**
 * The Issues Arising characters as they were before the script format, taken
 * from the last commit that held them in packs/issues-arising/characters (one
 * file per character) with only the removed id-hash field left out.
 */
type OldCharacter = {
	id: string;
	name: string;
	team: string;
	ability: string;
	reminders?: string[];
	globalReminders?: string[];
	reminderEffects?: Record<string, Record<string, unknown>>;
	flags?: string[];
	setupModifier?: boolean;
	bagDisabled?: boolean;
	night?: { first?: number; other?: number };
	instructions?: { first?: string; other?: string };
};
const OLD_CHARACTERS: OldCharacter[] = JSON.parse(
	readFileSync(
		resolve(import.meta.dirname, "fixtures", "issues-arising-before-script.json"),
		"utf8",
	),
);

const byJson = (entries: unknown[]) =>
	[...entries].map((entry) => JSON.stringify(entry)).sort();

function scriptFile(): unknown {
	return JSON.parse(readFileSync(scriptPath, "utf8"));
}

describe("script format: the built-in Issues Arising script", () => {
	it("is the pack's scripts/ folder, with no characters folder", () => {
		expect(existsSync(scriptPath)).toBe(true);
		expect(existsSync(resolve(packDir, "characters"))).toBe(false);
	});

	it("starts with a _meta entry and holds the 22 characters and 5 Drifters", () => {
		const { meta, characters } = readScript(scriptFile());
		expect(meta).toMatchObject({ id: "_meta", name: "Issues Arising" });
		expect(String(meta?.author).length).toBeGreaterThan(0);
		expect(characters).toHaveLength(27);
		const counts: Record<string, number> = {};
		for (const character of characters) {
			counts[character.team] = (counts[character.team] ?? 0) + 1;
		}
		expect(counts).toEqual({
			townsfolk: 13,
			outsider: 4,
			minion: 4,
			demon: 1,
			traveller: 5,
		});
	});

	it("keeps every character's old data, mapped field by field", () => {
		const { characters } = readScript(scriptFile());
		const byId = new Map(characters.map((character) => [character.id, character]));
		expect([...byId.keys()].sort()).toEqual(OLD_CHARACTERS.map((c) => c.id).sort());
		for (const old of OLD_CHARACTERS) {
			const character = byId.get(old.id);
			expect(character, old.id).toMatchObject({
				id: old.id,
				name: old.name,
				team: old.team === "drifter" ? "traveller" : old.team,
				ability: old.ability,
				reminders: old.reminders ?? [],
				remindersGlobal: old.globalReminders ?? [],
				setup: old.setupModifier === true,
				jinxes: [],
			});
			expect(character?.firstNight, `${old.id} firstNight`).toBe(old.night?.first);
			expect(character?.otherNight, `${old.id} otherNight`).toBe(old.night?.other);
			expect(character?.firstNightReminder, `${old.id} firstNightReminder`).toBe(
				old.instructions?.first,
			);
			expect(character?.otherNightReminder, `${old.id} otherNightReminder`).toBe(
				old.instructions?.other,
			);
			// A reveal rule binds to the first global reminder, so it must stay first.
			if (old.globalReminders?.length) {
				expect(character?.remindersGlobal[0]).toBe(old.globalReminders[0]);
			}
			for (const [label, effect] of Object.entries(old.reminderEffects ?? {})) {
				expect(reminderEffect(character, label), `${old.id} ${label}`).toEqual(effect);
			}
			expect(reminderEffect(character, "No Such Reminder"), old.id).toBeUndefined();
		}
	});

	it("maps the old flags, reminder effects and bag rule to special entries", () => {
		const { characters } = readScript(scriptFile());
		const flagSpecial: Record<string, unknown> = {
			pointing: { type: "ability", name: "pointing" },
			grimoire: { type: "signal", name: "grimoire", time: "night" },
			"secret-vote": { type: "vote", name: "hidden" },
		};
		for (const old of OLD_CHARACTERS) {
			const expected: unknown[] = (old.flags ?? []).map((flag) => flagSpecial[flag]);
			for (const effect of Object.values(old.reminderEffects ?? {})) {
				if (typeof effect.voteMultiplier === "number") {
					expected.push({
						type: "vote",
						name: "multiplier",
						value: effect.voteMultiplier,
					});
				}
				if (effect.revealRule === "replace-character") {
					expected.push({ type: "reveal", name: "replace-character" });
				}
			}
			if (old.bagDisabled === true) {
				expected.push({ type: "selection", name: "bag-disabled" });
			}
			const character = characters.find((candidate) => candidate.id === old.id);
			expect(byJson(character?.special ?? []), old.id).toEqual(byJson(expected));
		}
	});

	it("writes back the same file it read", () => {
		const file = scriptFile();
		expect(writeScript(readScript(file))).toEqual(file);
	});
});

describe("script format: behaviour of the Issues Arising characters", () => {
	const { characters } = readScript(scriptFile());
	const ids = (test: (character: (typeof characters)[number]) => boolean) =>
		characters.filter(test).map((character) => character.id);

	it("keeps pointing, the grimoire signal and the hidden vote on special entries", () => {
		expect(ids((c) => hasSpecial(c, "ability", "pointing"))).toEqual(["hero"]);
		expect(ids((c) => hasSpecial(c, "signal", "grimoire"))).toEqual(["spook"]);
		expect(ids((c) => hasSpecial(c, "vote", "hidden"))).toEqual([]);
	});

	it("keeps the vote multipliers on their reminders", () => {
		const bandit = characters.find((c) => c.id === "bandit");
		const poboy = characters.find((c) => c.id === "poboy");
		expect(reminderEffect(bandit, "Negative Vote")).toEqual({ voteMultiplier: -1 });
		expect(reminderEffect(poboy, "3 Votes")).toEqual({ voteMultiplier: 3 });
		expect(reminderEffect(characters.find((c) => c.id === "cook"), "x")).toBeUndefined();
	});

	it("keeps the replace-character reveal rule on the Alcoholic's global reminder", () => {
		const alcoholic = characters.find((c) => c.id === "alcoholic");
		expect(alcoholic?.remindersGlobal[0]).toBe("Is The Alcoholic");
		expect(reminderEffect(alcoholic, "Is The Alcoholic")).toEqual({
			revealRule: "replace-character",
		});
		expect(hasSpecial(alcoholic, "reveal", "replace-character")).toBe(true);
	});

	it("keeps bag-disabled and setup", () => {
		expect(ids((c) => hasSpecial(c, "selection", "bag-disabled"))).toEqual(["alcoholic"]);
		expect(ids((c) => c.setup === true).sort()).toEqual(["alcoholic", "aristocrat"]);
	});

	it("gives Drifters the traveller team and Drifter display name", () => {
		const bandit = characters.find((c) => c.id === "bandit");
		expect(tokenFor(bandit as GameCharacter | undefined)).toEqual({
			id: "bandit",
			name: "Bandit",
			type: "traveller",
		});
		expect(TEAM_NAMES.traveller).toBe("Drifter");
		expect(TEAM_NAMES).toEqual({
			townsfolk: "Townsfolk",
			outsider: "Outsiders",
			minion: "Minions",
			demon: "Demon",
			traveller: "Drifter",
		});
		expect([...SCRIPT_TEAMS]).toEqual([
			"townsfolk",
			"outsider",
			"minion",
			"demon",
			"traveller",
		]);
		expect(toTeam("drifter")).toBe("traveller");
		expect(toTeam("traveller")).toBe("traveller");
		expect(toTeam("farmer")).toBeNull();
	});
});

describe("script format: reading and writing other scripts", () => {
	const unknown: Record<string, unknown> = {
		id: "keeper",
		name: "Keeper",
		team: "traveller",
		ability: "You keep a thing.",
		image: "images/keeper.webp",
		edition: "home",
		special: [
			{ type: "ability", name: "open-eyes" },
			{ type: "vote", name: "public" },
			{ type: "signal", name: "lantern", time: "day" },
			{ type: "reminder", name: "kept", global: true },
		],
		jinxes: [{ id: "sailor", reason: "They fight." }],
	};

	it("keeps unknown special entries and fields as data that does nothing", () => {
		const { characters } = readScript([
			{ id: "_meta", name: "Test" },
			unknown,
			{ id: "plain", name: "Plain", team: "townsfolk", ability: "" },
		]);
		expect(characters).toHaveLength(2);
		const keeper = characters[0];
		for (const field of ["image", "edition", "special", "jinxes"] as const) {
			expect(keeper[field], field).toEqual(unknown[field]);
		}
		expect(hasSpecial(keeper, "ability", "pointing")).toBe(false);
		expect(hasSpecial(keeper, "ability", "open-eyes")).toBe(true);
		expect(reminderEffect(keeper, "kept")).toBeUndefined();
		const plain = characters[1];
		expect(plain).toMatchObject({
			reminders: [],
			remindersGlobal: [],
			setup: false,
			special: [],
			jinxes: [],
		});
	});

	it("turns 0 night orders into no action and pairs into labels", () => {
		const { characters } = readScript([
			{
				id: "watch",
				name: "Watch",
				team: "townsfolk",
				ability: "",
				firstNight: 0,
				otherNight: 12,
				reminders: ["Seen", { id: "seen-two", label: "Seen Twice" }],
			},
		]);
		expect(characters[0]?.firstNight).toBeUndefined();
		expect(characters[0]?.otherNight).toBe(12);
		expect(characters[0]?.reminders).toEqual(["Seen", "Seen Twice"]);
	});

	it("writes a _meta entry first and then full character objects", () => {
		const script = readScript([unknown]);
		const written = writeScript({ ...script, meta: { id: "_meta", name: "Test", author: "Me" } });
		expect(written[0]).toEqual({ id: "_meta", name: "Test", author: "Me" });
		// Every character is written as a full object, so defaults are filled in.
		expect(written[1]).toMatchObject(unknown);
		expect(written[1]).toMatchObject({ reminders: [], setup: false });
		expect(written).toHaveLength(2);
	});

	it("rejects files that are not scripts", () => {
		expect(() => readScript({ id: "keeper" })).toThrow();
		// A bare id needs the character library, which is not built yet.
		expect(() => readScript(["keeper"])).toThrow(/keeper/);
		expect(() => readScript([{ id: "keeper", name: "Keeper" }])).toThrow(/team/);
		expect(() => readScript([{ id: "keeper", name: "Keeper", team: "farmer" }])).toThrow(/team/);
	});
});

describe("the host loads the pack and its script separately", () => {
	it("serves the script characters in the new format and the rooms from the pack", () => {
		expect(packCharacters()).toEqual(readScript(scriptFile()).characters);
		expect(packRooms()).toEqual(["Tavern", "Orchard", "Mill", "Chapel"]);
	});
});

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

describe("a table saved before the script format", () => {
	it("replays a log that stores drifter tokens and reminder effects", () => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-old-table-"));
		tempDirs.push(dataDir);
		const first = createTable({ name: "Thornfield", seatCount: 5, dataDir });
		const gameId = first.gameId;
		first.close();

		// Written the way an older host wrote them.
		const store = openEventStore(dataDir);
		store.appendEvent(
			gameId,
			"character.assign",
			{
				actorSeatId: "st",
				actorName: "Rae",
				seatNumber: 1,
				officialToken: { id: "bandit", name: "Bandit", type: "drifter" },
				notify: false,
			},
			["storyteller"],
		);
		store.appendEvent(
			gameId,
			"reminder.add",
			{
				seatNumber: 1,
				reminder: {
					id: "r1",
					kind: "character",
					text: "3 Votes",
					sourceCharacterId: "poboy",
					effects: { voteMultiplier: 3 },
				},
			},
			["storyteller"],
		);
		store.close();

		const table = createTable({ dataDir });
		tables.push(table);
		const joined = table.join({ name: "Rae", role: "storyteller", hostToken: table.hostToken });
		if (!joined.ok) throw new Error("storyteller join failed");
		const view = table.viewFor(joined.token) as unknown as {
			seats: Array<{ seatNumber: number; character?: { id: string; type: string }; reminders?: Array<{ text: string; effects?: unknown }> }>;
		};
		expect(view.seats[0]?.character).toEqual({ id: "bandit", name: "Bandit", type: "traveller" });
		expect(view.seats[0]?.reminders?.[0]).toMatchObject({
			text: "3 Votes",
			effects: { voteMultiplier: 3 },
		});
	});
});

describe("character id hashes", () => {
	it("remain nowhere outside the old-data fixture", () => {
		const skip = new Set(["node_modules", "dist", ".git", "test-results", "fixtures"]);
		const walk = (dir: string): string[] => {
			const files: string[] = [];
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				if (skip.has(entry.name)) continue;
				const full = join(dir, entry.name);
				if (entry.isDirectory()) files.push(...walk(full));
				else if (statSync(full).isFile()) files.push(full);
			}
			return files;
		};
		const offenders = ["packages", "packs", "tests", "scripts", "scenarios"]
			.flatMap((dir) => walk(resolve(root, dir)))
			.filter((file) =>
				readFileSync(file, "utf8").includes(["id", "Hash"].join("")),
			);
		expect(offenders).toEqual([]);
	});
});
