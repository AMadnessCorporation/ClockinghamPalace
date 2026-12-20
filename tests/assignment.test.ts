import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { CharacterToken } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "innocent",
};
const COOK: CharacterToken = { id: "cook", name: "Cook", type: "innocent" };
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "innocent",
};
const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "stranger",
};
const DEVIL: CharacterToken = {
	id: "devil",
	name: "Devil",
	type: "boss-monster",
};

type SeatView = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	reminders?: Array<{ id: string; kind: string; text: string }>;
	shrouded?: boolean;
	alignment?: string;
};

type TableView = {
	seatCount: number;
	participants: Array<{
		name: string;
		role: string;
		seatNumber: number | null;
	}>;
	seats: SeatView[];
	setup?: {
		bag: CharacterToken[];
		bluffs: Array<CharacterToken | null>;
	};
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
	const dir = mkdtempSync(join(tmpdir(), "clockingham-assignment-"));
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

function setup(options: {
	dataDir: string;
	seatCount: number;
	players: Array<{ name: string; seat: number }>;
}) {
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
	const spectator = table.join({ name: "Sora", role: "spectator" });
	if (!storyteller.ok || !spectator.ok) {
		throw new Error("join failed");
	}
	const players: Array<{ name: string; token: string; seatId: string }> = [];
	for (const player of options.players) {
		const joined = table.join({ name: player.name, role: "player" });
		if (!joined.ok) throw new Error(`join ${player.name} failed`);
		const claimed = table.claimSeat(joined.token, player.seat);
		expect(claimed).toMatchObject({ ok: true });
		players.push({
			name: player.name,
			token: joined.token,
			seatId: joined.participant.seatId,
		});
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		spectatorToken: spectator.token,
		players,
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
		clientMessageId: `assignment-${commandCounter}`,
	});
}

function viewOf(table: Table, token: string): TableView {
	const view = table.viewFor(token);
	expect(view).not.toBeNull();
	return (view ?? {}) as unknown as TableView;
}

function seatAt(view: TableView, seatNumber: number): SeatView {
	const seat = view.seats.find((candidate) => candidate.seatNumber === seatNumber);
	expect(seat, `seat ${seatNumber}`).toBeDefined();
	return seat ?? { seatNumber };
}

function pendingAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

describe("M1b.2 assignment: random draw", () => {
	it("draws the bag onto occupied seats, keeps the bag, logs it, rebuilds and undoes without leaking to players", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, spectatorToken, players } = setup({
			dataDir,
			seatCount: 7,
			players: [
				{ name: "Juno", seat: 1 },
				{ name: "Ines", seat: 3 },
				{ name: "Teo", seat: 5 },
				{ name: "Bram", seat: 7 },
			],
		});
		const bag = [CLAIRVOYANT, COOK, DEVIL, PEEPING_TOM];
		for (const character of bag) {
			expect(
				send(table, stToken, "bag.add", { character }),
			).toMatchObject({ ok: true });
		}
		expect(send(table, stToken, "bag.draw", {})).toMatchObject({ ok: true });

		const view = viewOf(table, stToken);
		const drawnSeats = [1, 3, 5, 7].map((seatNumber) =>
			seatAt(view, seatNumber),
		);
		for (const seat of drawnSeats) {
			expect(seat.character, `seat ${seat.seatNumber}`).toBeDefined();
			expect(seat.shownCharacter).toEqual(seat.character);
		}
		expect(
			drawnSeats.map((seat) => seat.character?.id).sort(),
		).toEqual(bag.map((character) => character.id).sort());
		for (const emptySeat of [2, 4, 6]) {
			expect(seatAt(view, emptySeat).character).toBeUndefined();
		}
		expect(view.setup?.bag).toEqual(bag);
		expect(view.setup?.bluffs).toEqual([null, null, null]);

		for (const token of [players[0].token, spectatorToken]) {
			const otherView = table.viewFor(token);
			expect(otherView).not.toBeNull();
			expect(Object.hasOwn(otherView ?? {}, "setup")).toBe(false);
			const serialized = JSON.stringify(otherView);
			for (const hidden of [
				...bag.flatMap((character) => [character.id, character.name]),
				"bag",
				"bluffs",
				"officialToken",
				"shownCharacter",
			]) {
				expect(serialized, `leaked ${hidden}`).not.toContain(hidden);
			}
		}
		const publicSerialized = JSON.stringify(table.publicState());
		for (const character of bag) {
			expect(publicSerialized).not.toContain(character.name);
		}

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("bag.draw");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toContain("Rae");

		const gameId = table.gameId;
		const beforeClose = viewOf(table, stToken);
		table.close();

		const events = storedEvents(dataDir);
		const drawEvent = events.find((event) => event.type === "bag.draw");
		expect(drawEvent).toBeDefined();
		expect(drawEvent?.gameId).toBe(gameId);
		expect(drawEvent?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(JSON.stringify(drawEvent?.audience)).toContain("storyteller");

		const reopened = createTable({
			name: "Thornfield",
			seatCount: 7,
			dataDir,
		});
		try {
			expect(viewOf(reopened, stToken)).toEqual(beforeClose);
			expect(
				send(reopened, stToken, "undo", { seq: drawEvent?.seq ?? -1 }),
			).toMatchObject({ ok: true });
			const undone = viewOf(reopened, stToken);
			for (const seatNumber of [1, 3, 5, 7]) {
				expect(seatAt(undone, seatNumber).character).toBeUndefined();
			}
			expect(undone.setup?.bag).toEqual(bag);
		} finally {
			reopened.close();
		}
	});

	it("assigns by hand, by random draw and by random draw then edits", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
				{ name: "Juno", seat: 3 },
			],
		});
		const bag = [COOK, CLAIRVOYANT, DEVIL];
		for (const character of bag) {
			expect(
				send(table, stToken, "bag.add", { character }),
			).toMatchObject({ ok: true });
		}

		// Manual assignment sets both tokens to the chosen character.
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: CLAIRVOYANT,
			}),
		).toMatchObject({ ok: true });
		let view = viewOf(table, stToken);
		expect(seatAt(view, 1)).toMatchObject({
			character: COOK,
			shownCharacter: COOK,
		});
		expect(seatAt(view, 2)).toMatchObject({
			character: CLAIRVOYANT,
			shownCharacter: CLAIRVOYANT,
		});
		expect(seatAt(view, 3).character).toBeUndefined();
		expect(view.setup?.bag).toEqual(bag);

		// Random draw reassigns every occupied seat from the bag.
		expect(send(table, stToken, "bag.draw", {})).toMatchObject({ ok: true });
		view = viewOf(table, stToken);
		const drawn = [1, 2, 3].map((seatNumber) => {
			const seat = seatAt(view, seatNumber);
			expect(seat.character).toBeDefined();
			expect(seat.shownCharacter).toEqual(seat.character);
			return seat.character as CharacterToken;
		});
		expect(drawn.map((character) => character.id).sort()).toEqual(
			bag.map((character) => character.id).sort(),
		);

		// Random then manual edit: set the Shown token apart on one seat.
		const editedOfficial = drawn[0];
		const editedShown = drawn.find((character) => character.id !== editedOfficial.id);
		expect(editedShown).toBeDefined();
		if (!editedShown) return;
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: editedOfficial,
				shownCharacter: editedShown,
			}),
		).toMatchObject({ ok: true });
		view = viewOf(table, stToken);
		expect(seatAt(view, 1)).toMatchObject({
			character: editedOfficial,
			shownCharacter: editedShown,
		});
		expect(seatAt(view, 2).character).toEqual(drawn[1]);
		expect(seatAt(view, 3).character).toEqual(drawn[2]);
		expect(view.setup?.bag).toEqual(bag);

		// Setting Shown back to match keeps the Official token.
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: editedOfficial,
				shownCharacter: null,
			}),
		).toMatchObject({ ok: true });
		expect(seatAt(viewOf(table, stToken), 1)).toMatchObject({
			character: editedOfficial,
			shownCharacter: editedOfficial,
		});
	});

	it("keeps the perceived token in the bag and sets the true token at assignment", () => {
		const dataDir = tempDataDir();
		const { table, stToken, players } = setup({
			dataDir,
			seatCount: 6,
			players: [{ name: "Juno", seat: 3 }],
		});
		expect(
			send(table, stToken, "bag.add", { character: PEEPING_TOM }),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "bag.draw", {})).toMatchObject({ ok: true });
		let view = viewOf(table, stToken);
		expect(seatAt(view, 3)).toMatchObject({
			character: PEEPING_TOM,
			shownCharacter: PEEPING_TOM,
		});
		expect(view.setup?.bag).toEqual([PEEPING_TOM]);

		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 3,
				character: ALCOHOLIC,
				shownCharacter: PEEPING_TOM,
			}),
		).toMatchObject({ ok: true });
		view = viewOf(table, stToken);
		expect(seatAt(view, 3)).toMatchObject({
			character: ALCOHOLIC,
			shownCharacter: PEEPING_TOM,
		});
		expect(view.setup?.bag).toEqual([PEEPING_TOM]);
		expect(view.setup?.bag.some((character) => character.id === "alcoholic")).toBe(
			false,
		);
		const playerView = JSON.stringify(table.viewFor(players[0].token));
		for (const hidden of [
			"alcoholic",
			"Alcoholic",
			"peeping-tom",
			"Peeping Tom",
			"officialToken",
			"shownCharacter",
		]) {
			expect(playerView, `leaked ${hidden}`).not.toContain(hidden);
		}
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		const assign = events
			.filter((event) => event.type === "character.assign")
			.at(-1);
		expect(assign?.gameId).toBe(gameId);
		expect(assign?.payload).toMatchObject({
			seatNumber: 3,
			officialToken: ALCOHOLIC,
			shownToken: PEEPING_TOM,
		});
		expect(JSON.stringify(assign?.audience)).toContain("storyteller");
	});
});

describe("M1b.2 assignment: seat editor", () => {
	it("reorders and shuffles seats with everything on them, logging, rebuilding and undoing", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, players } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
				{ name: "Juno", seat: 3 },
			],
		});
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: CLAIRVOYANT,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 3,
				character: DEVIL,
				shownCharacter: PEEPING_TOM,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "reminder.add", {
				seatNumber: 3,
				reminder: { kind: "custom", text: "Checked" },
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 3,
				alignment: "evil",
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "shroud.set", {
				seatNumber: 3,
				shrouded: true,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "bag.add", { character: COOK }),
		).toMatchObject({ ok: true });

		const original = viewOf(table, stToken);
		expect(
			send(table, stToken, "seat.reorder", {
				seatNumber: 3,
				direction: "up",
			}),
		).toMatchObject({ ok: true });
		const reordered = viewOf(table, stToken);
		expect(seatAt(reordered, 1)).toMatchObject({ character: COOK });
		expect(seatAt(reordered, 2)).toMatchObject({
			character: DEVIL,
			shownCharacter: PEEPING_TOM,
			alignment: "evil",
			shrouded: true,
		});
		expect(seatAt(reordered, 2).reminders?.map((reminder) => reminder.text)).toEqual(
			["Checked"],
		);
		expect(seatAt(reordered, 3)).toMatchObject({ character: CLAIRVOYANT });
		expect(
			reordered.participants.find((participant) => participant.name === "Juno")
				?.seatNumber,
		).toBe(2);
		expect(
			reordered.participants.find((participant) => participant.name === "Teo")
				?.seatNumber,
		).toBe(3);
		expect(table.verifySession(players[2].token)?.seatNumber).toBe(2);
		expect(reordered.setup).toEqual(original.setup);

		const pendingBeforeInvalid = pendingAction(table, stToken);
		expect(
			send(table, stToken, "seat.reorder", {
				seatNumber: 1,
				direction: "up",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			send(table, stToken, "seat.reorder", {
				seatNumber: 6,
				direction: "down",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			send(table, stToken, "seat.reorder", {
				seatNumber: 99,
				direction: "up",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(pendingAction(table, stToken).seq).toBe(pendingBeforeInvalid.seq);

		const beforeShuffle = viewOf(table, stToken);
		expect(send(table, stToken, "seat.shuffle", {})).toMatchObject({
			ok: true,
		});
		const shuffled = viewOf(table, stToken);
		const seatOf = (stateView: TableView, name: string) =>
			stateView.participants.find((participant) => participant.name === name)
				?.seatNumber;
		const expectedContents: Array<{
			name: string;
			official: CharacterToken;
			shown?: CharacterToken;
		}> = [
			{ name: "Ines", official: COOK },
			{ name: "Teo", official: CLAIRVOYANT },
			{ name: "Juno", official: DEVIL, shown: PEEPING_TOM },
		];
		const occupied: number[] = [];
		for (const expected of expectedContents) {
			const seatNumber = seatOf(shuffled, expected.name);
			expect(seatNumber).not.toBeNull();
			expect(seatNumber).not.toBeUndefined();
			if (seatNumber === null || seatNumber === undefined) continue;
			occupied.push(seatNumber);
			const seat = seatAt(shuffled, seatNumber);
			expect(seat.character).toEqual(expected.official);
			expect(seat.shownCharacter).toEqual(expected.shown ?? expected.official);
			if (expected.name === "Juno") {
				expect(seat.reminders?.map((reminder) => reminder.text)).toEqual([
					"Checked",
				]);
				expect(seat.alignment).toBe("evil");
				expect(seat.shrouded).toBe(true);
			}
		}
		expect(new Set(occupied).size).toBe(3);
		expect(shuffled.seats).toHaveLength(6);
		expect(shuffled.setup).toEqual(beforeShuffle.setup);

		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		for (const type of ["seat.reorder", "seat.shuffle"]) {
			const event = events.find((candidate) => candidate.type === type);
			expect(event, type).toBeDefined();
			expect(event?.gameId).toBe(gameId);
			expect(event?.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event?.audience), type).toContain("storyteller");
		}

		const reopened = createTable({
			name: "Thornfield",
			seatCount: 6,
			dataDir,
		});
		try {
			expect(viewOf(reopened, stToken)).toEqual(shuffled);
			const shuffleAction = pendingAction(reopened, stToken);
			expect(shuffleAction.type).toBe("seat.shuffle");
			expect(
				send(reopened, stToken, "undo", { seq: shuffleAction.seq }),
			).toMatchObject({ ok: true });
			expect(viewOf(reopened, stToken)).toEqual(beforeShuffle);
			const reorderAction = pendingAction(reopened, stToken);
			expect(reorderAction.type).toBe("seat.reorder");
			expect(
				send(reopened, stToken, "undo", { seq: reorderAction.seq }),
			).toMatchObject({ ok: true });
			expect(viewOf(reopened, stToken)).toEqual(original);
		} finally {
			reopened.close();
		}
	});
});
