import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import { listCommands } from "../packages/host/src/commands.js";
import { createTable } from "../packages/host/src/index.js";

const root = resolve(import.meta.dirname, "..");
const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

const COOK: CharacterToken = { id: "cook", name: "Cook", type: "townsfolk" };
const TOXIN_MIXER: CharacterToken = {
	id: "toxin-mixer",
	name: "Toxin Mixer",
	type: "minion",
};
const DEVIL: CharacterToken = {
	id: "devil",
	name: "Devil",
	type: "demon",
};
const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "outsider",
};
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
};
const BANDIT: CharacterToken = {
	id: "bandit",
	name: "Bandit",
	type: "drifter",
};
const OFF_PACK: CharacterToken = {
	id: "lamplighter",
	name: "Lamplighter",
	type: "townsfolk",
};

type SeedPackCharacter = {
	id: string;
	name: string;
	team: CharacterToken["type"];
};

function seedPackTokens(): CharacterToken[] {
	return readdirSync(packCharactersDir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const character = JSON.parse(
				readFileSync(join(packCharactersDir, file), "utf8"),
			) as SeedPackCharacter;
			return {
				id: character.id,
				name: character.name,
				type: character.team,
			};
		});
}

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-tokens-"));
	tempDirs.push(dir);
	return dir;
}

function storedEvents(dataDir: string): Array<{
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
}> {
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

function storytellerTable(options: { seatCount: number; dataDir: string }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: options.seatCount,
		dataDir: options.dataDir,
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	const player = table.join({ name: "Ines", role: "player" });
	const spectator = table.join({ name: "Sora", role: "spectator" });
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

let assignCounter = 0;

function assignToken(
	table: ReturnType<typeof createTable>,
	token: string,
	seatNumber: number,
	character: CharacterToken | null,
	clientMessageId?: string,
) {
	assignCounter += 1;
	return table.command(token, {
		type: "character.assign",
		payload: {
			seatNumber,
			character,
		},
		clientMessageId: clientMessageId ?? `assign-${assignCounter}`,
	});
}

describe("M1a.3 character tokens: command list, seed pack and duplicates", () => {
	it("registers character.assign as a storyteller command", () => {
		const commands = listCommands();
		expect(commands).toContainEqual({
			type: "character.assign",
			role: "storyteller",
		});
	});

	it("accepts every seed pack character including Drifters, off-pack tokens and duplicates, and logs every action", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } =
			storytellerTable({ seatCount: 20, dataDir });
		const packTokens = seedPackTokens();

		expect(packTokens).toHaveLength(27);
		expect(new Set(packTokens.map((token) => token.type))).toEqual(
			new Set(["townsfolk", "outsider", "minion", "demon", "drifter"]),
		);
		expect(packTokens).toContainEqual(BANDIT);

		for (const token of packTokens) {
			expect(
				assignToken(table, stToken, 1, token, `pack-${token.id}`),
				`placing ${token.id}`,
			).toMatchObject({ ok: true });
		}
		const lastPackToken = packTokens[packTokens.length - 1];
		expect(
			table.viewFor(stToken)?.seats[0],
			"the last placed pack token is the seat's one token",
		).toMatchObject({
			seatNumber: 1,
			character: lastPackToken,
		});
		expect(
			Object.hasOwn(table.viewFor(stToken)?.seats[0] ?? {}, "shownCharacter"),
		).toBe(false);

		expect(assignToken(table, stToken, 2, OFF_PACK)).toMatchObject({
			ok: true,
		});
		expect(assignToken(table, stToken, 3, COOK)).toMatchObject({ ok: true });
		expect(assignToken(table, stToken, 4, COOK)).toMatchObject({ ok: true });
		const stView = table.viewFor(stToken);
		expect(stView?.seats[1].character).toEqual(OFF_PACK);
		expect(stView?.seats[2].character).toEqual(COOK);
		expect(stView?.seats[3].character).toEqual(COOK);

		// Swap one duplicate; the other duplicate is untouched.
		expect(assignToken(table, stToken, 3, TOXIN_MIXER)).toMatchObject({
			ok: true,
		});
		const afterSwap = table.viewFor(stToken);
		expect(afterSwap?.seats[2].character).toEqual(TOXIN_MIXER);
		expect(Object.hasOwn(afterSwap?.seats[2] ?? {}, "shownCharacter")).toBe(false);
		expect(afterSwap?.seats[3].character).toEqual(COOK);

		// Remove a token by clearing the seat.
		expect(assignToken(table, stToken, 4, null)).toMatchObject({ ok: true });
		expect(table.viewFor(stToken)?.seats[3].character).toBeUndefined();
		expect(Object.hasOwn(table.viewFor(stToken)?.seats[3] ?? {}, "shownCharacter")).toBe(false);

		// Non-storytellers cannot change tokens.
		for (const token of [playerToken, spectatorToken]) {
			expect(
				table.command(token, {
					type: "character.assign",
					payload: { seatNumber: 5, character: DEVIL },
					clientMessageId: "forbidden-token",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}
		expect(
			table.command(stToken, {
				type: "character.assign",
				payload: {
					seatNumber: 5,
					character: { id: "regular-one", name: "Regular", type: "regular" },
				},
				clientMessageId: "bad-type",
			}),
		).toMatchObject({ ok: false, code: "INVALID_CHARACTER" });
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(events.every((event) => event.type === "character.assign")).toBe(
			true,
		);
		expect(events.map((event) => event.seq)).toEqual(
			events.map((_, index) => index),
		);
		expect(events).toHaveLength(32);
		for (const event of events) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
		const banditEvent = events.find(
			(event) =>
				(event.payload.officialToken as { id?: string } | null)?.id ===
				"bandit",
		);
		expect(banditEvent?.payload).toMatchObject({
			seatNumber: 1,
			officialToken: { id: "bandit", type: "drifter" },
		});
		expect(events.at(-1)?.payload).toMatchObject({
			seatNumber: 4,
			officialToken: null,
		});
	});

	it("places, swaps and removes tokens at 5 and 20 seats", () => {
		for (const seatCount of [5, 20]) {
			const dataDir = tempDataDir();
			const { table, stToken } = storytellerTable({ seatCount, dataDir });

			expect(assignToken(table, stToken, 1, COOK)).toMatchObject({ ok: true });
			expect(assignToken(table, stToken, 2, COOK)).toMatchObject({ ok: true });
			expect(assignToken(table, stToken, 3, BANDIT)).toMatchObject({
				ok: true,
			});
			expect(assignToken(table, stToken, seatCount, DEVIL)).toMatchObject({
				ok: true,
			});
			expect(assignToken(table, stToken, seatCount - 1, OFF_PACK)).toMatchObject(
				{ ok: true },
			);
			let view = table.viewFor(stToken);
			expect(view?.seats).toHaveLength(seatCount);
			expect(view?.seats[0]).toMatchObject({ character: COOK });
			expect(view?.seats[1]).toMatchObject({ character: COOK });
			expect(view?.seats[2]).toMatchObject({ character: BANDIT });
			expect(view?.seats[seatCount - 1]).toMatchObject({ character: DEVIL });
			expect(view?.seats[seatCount - 2]).toMatchObject({
				character: OFF_PACK,
			});
			for (const seat of view?.seats ?? []) {
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			}

			expect(assignToken(table, stToken, 1, TOXIN_MIXER)).toMatchObject({
				ok: true,
			});
			expect(assignToken(table, stToken, 2, null)).toMatchObject({ ok: true });
			view = table.viewFor(stToken);
			expect(view?.seats[0].character).toEqual(TOXIN_MIXER);
			expect(view?.seats[1].character).toBeUndefined();
			expect(Object.hasOwn(view?.seats[1] ?? {}, "shownCharacter")).toBe(false);
			expect(view?.seats[2].character).toEqual(BANDIT);
			table.close();

			const events = storedEvents(dataDir);
			expect(events).toHaveLength(7);
			expect(events.map((event) => event.type)).toEqual([
				"character.assign",
				"character.assign",
				"character.assign",
				"character.assign",
				"character.assign",
				"character.assign",
				"character.assign",
			]);
			expect(events[5].payload).toMatchObject({
				seatNumber: 1,
				officialToken: { id: "toxin-mixer" },
			});
			expect(events[6].payload).toMatchObject({
				seatNumber: 2,
				officialToken: null,
			});
		}
	});
});

describe("M1a.3 character tokens: one token per seat", () => {
	it("assigns one character token per seat with no Shown state", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = storytellerTable({ seatCount: 5, dataDir });

		expect(assignToken(table, stToken, 1, ALCOHOLIC)).toMatchObject({
			ok: true,
		});
		expect(assignToken(table, stToken, 2, COOK)).toMatchObject({ ok: true });
		expect(table.viewFor(stToken)?.seats.slice(0, 2)).toEqual([
			{ seatNumber: 1, character: ALCOHOLIC },
			{ seatNumber: 2, character: COOK },
		]);

		// Changing a seat's character replaces its only token.
		expect(assignToken(table, stToken, 1, COOK)).toMatchObject({
			ok: true,
		});
		expect(table.viewFor(stToken)?.seats[0]).toEqual({
			seatNumber: 1,
			character: COOK,
		});
		table.close();

		const events = storedEvents(dataDir);
		expect(events[0].payload).toMatchObject({
			seatNumber: 1,
			officialToken: ALCOHOLIC,
		});
		expect(Object.hasOwn(events[0].payload, "shownToken")).toBe(false);
	});
});

describe("M1a.3 character tokens: players see no tokens yet", () => {
	const tokenTerms = [ALCOHOLIC, COOK, BANDIT, OFF_PACK].flatMap((token) => [
		token.id,
		token.name,
	]);

	function expectNoTokenData(view: unknown) {
		const serialized = JSON.stringify(view);
		for (const term of tokenTerms) {
			expect(serialized, `leaked ${term}`).not.toContain(term);
		}
		expect(serialized).not.toContain('"character"');
		expect(serialized).not.toContain('"shownCharacter"');
		expect(serialized).not.toContain('"officialToken"');
	}

	it("projects no token data to players, spectators or public viewers", () => {
		const state: FullTableState = {
			tableId: "tbl-tokens",
			gameId: "game-tokens",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: [
				{
					seatId: "st-secret",
					name: "Rae",
					role: "storyteller",
					seatNumber: null,
				},
				...["Ines", "Teo", "Juno", "Bram", "Odile"].map((name, index) => ({
					seatId: `p${index + 1}-secret`,
					name,
					role: "player" as const,
					seatNumber: index + 1,
				})),
				{
					seatId: "sp-secret",
					name: "Sora",
					role: "spectator",
					seatNumber: null,
				},
			],
			seatTokens: new Map([
				[1, { officialToken: ALCOHOLIC }],
				[2, { officialToken: COOK }],
				[3, { officialToken: BANDIT }],
				[4, { officialToken: OFF_PACK }],
				[5, { officialToken: COOK }],
			]),
		};

		for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
			const view = projectTableView(state, {
				role: "player",
				seatId: `p${seatNumber}-secret`,
				seatNumber,
			});
			expect(view.seats).toHaveLength(5);
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			}
			expectNoTokenData(view);
		}
		for (const viewer of [
			{ role: "player" as const, seatId: "p-unseated", seatNumber: null },
			{ role: "spectator" as const, seatId: "sp-secret" },
			{ role: "public" as const },
		]) {
			const view = projectTableView(state, viewer);
			for (const seat of view.seats) {
				expect(seat.character).toBeUndefined();
				expect(seat.shownCharacter).toBeUndefined();
			}
			expectNoTokenData(view);
		}

		const storytellerView = projectTableView(state, {
			role: "storyteller",
			seatId: "st-secret",
		});
		const serializedSt = JSON.stringify(storytellerView);
		expect(storytellerView.seats[0]).toMatchObject({
			character: ALCOHOLIC,
		});
		expect(storytellerView.seats[1]).toMatchObject({
			character: COOK,
		});
		for (const seat of storytellerView.seats) {
			expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
		}
		for (const term of tokenTerms) {
			expect(serializedSt).toContain(term);
		}
	});

	it("sends no token data to seated players, spectators or public endpoints before distribution", () => {
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken } = storytellerTable({
			seatCount: 5,
			dataDir,
		});
		const players = ["Ana", "Teo", "Juno", "Bram", "Odile"].map((name) => {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			return joined;
		});
		for (let index = 0; index < players.length; index += 1) {
			expect(table.claimSeat(players[index].token, index + 1).ok).toBe(true);
		}
		expect(assignToken(table, stToken, 1, ALCOHOLIC).ok).toBe(true);
		expect(assignToken(table, stToken, 2, COOK).ok).toBe(true);
		expect(assignToken(table, stToken, 3, BANDIT).ok).toBe(true);
		expect(assignToken(table, stToken, 4, OFF_PACK).ok).toBe(true);
		expect(assignToken(table, stToken, 5, COOK).ok).toBe(true);

		for (const player of players) {
			const view = table.viewFor(player.token);
			expect(view).not.toBeNull();
			if (!view) continue;
			expect(view.seats).toHaveLength(5);
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			}
			expectNoTokenData(view);
		}
		expectNoTokenData(table.viewFor(spectatorToken));
		expectNoTokenData(table.publicState());
		expect(table.viewFor("bad-token")).toBeNull();

		const stView = table.viewFor(stToken);
		expect(stView?.seats[0]).toMatchObject({
			character: ALCOHOLIC,
		});
		expect(stView?.seats[1]).toMatchObject({
			character: COOK,
		});
		for (const seat of stView?.seats ?? []) {
			expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
		}
		expect(stView?.seats[2].character).toEqual(BANDIT);
		expect(stView?.seats[3].character).toEqual(OFF_PACK);
		table.close();
	});
});
