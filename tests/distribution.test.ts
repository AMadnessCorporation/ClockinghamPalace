import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { CharacterToken } from "../packages/engine/src/index.js";
import { listCommands } from "../packages/host/src/commands.js";
import { createTable } from "../packages/host/src/index.js";
import type { Table } from "../packages/host/src/types.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};
const COOK: CharacterToken = { id: "cook", name: "Cook", type: "townsfolk" };
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
};
const FRIAR: CharacterToken = { id: "friar", name: "Friar", type: "townsfolk" };
const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "outsider",
};
const DEVIL: CharacterToken = {
	id: "devil",
	name: "Devil",
	type: "demon",
};

type Notice =
	| { kind: "character"; character: CharacterToken }
	| { kind: "alignment"; alignment: "good" | "evil" | null };

type SeatView = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	acknowledged?: boolean;
	alignment?: string;
	shrouded?: boolean;
	reminders?: Array<{ id: string; kind: string; text: string }>;
};

type TableView = {
	seatCount: number;
	distributed?: boolean;
	seatingLocked?: boolean;
	notice?: Notice;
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
	const dir = mkdtempSync(join(tmpdir(), "clockingham-distribution-"));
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
	const spectator = table.join({ name: "Sora", role: "player" });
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
		clientMessageId: `distribution-${commandCounter}`,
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

describe("M1b.3 distribution: explicit distribute, privacy and seating lock", () => {
	it("keeps tokens hidden until Distribute, then shows each player only their own character token and locks seating", () => {
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, players } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
				{ name: "Juno", seat: 3 },
			],
		});
		const maraJoined = table.join({ name: "Mara", role: "player" });
		expect(maraJoined.ok).toBe(true);
		if (!maraJoined.ok) return;
		const ines = players[0];
		const teo = players[1];
		const juno = players[2];

		expect(listCommands()).toContainEqual({
			type: "character.acknowledge",
			role: "player",
		});
		expect(listCommands()).toContainEqual({
			type: "distribute",
			role: "storyteller",
		});
		expect(listCommands()).toContainEqual({
			type: "seating.set",
			role: "storyteller",
		});

		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 3,
				character: DEVIL,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 1,
				alignment: "evil",
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "bag.add", { character: CLAIRVOYANT })).toMatchObject({
			ok: true,
		});
		expect(
			send(table, stToken, "bluff.set", { slot: 0, character: CLAIRVOYANT }),
		).toMatchObject({ ok: true });

		// Before distribution the storyteller sees everything and players can move seats.
		const beforeSt = viewOf(table, stToken);
		expect(beforeSt.distributed).toBe(false);
		expect(beforeSt.seatingLocked).toBe(false);
		expect(seatAt(beforeSt, 1)).toMatchObject({
			character: ALCOHOLIC,
			alignment: "evil",
		});
		expect(seatAt(beforeSt, 1).shownCharacter).toBeUndefined();
		expect(
			send(table, ines.token, "seat.claim", { seatNumber: 5 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, ines.token, "seat.claim", { seatNumber: 1 }),
		).toMatchObject({ ok: true });

		const hiddenTerms = [
			...[ALCOHOLIC, COOK, DEVIL, CLAIRVOYANT].flatMap((character) => [
				character.id,
				character.name,
			]),
			"officialToken",
			"shownCharacter",
			"bag",
			"bluffs",
			"alignment",
			"notice",
		];
		for (const token of [
			ines.token,
			teo.token,
			juno.token,
			maraJoined.token,
			spectatorToken,
		]) {
			const view = viewOf(table, token);
			expect(view.distributed, "distributed before distribute").toBe(false);
			expect(view.seatingLocked).toBe(false);
			const serialized = JSON.stringify(view);
			for (const term of hiddenTerms) {
				expect(serialized, `leaked ${term} before distribute`).not.toContain(
					term,
				);
			}
		}
		const publicBefore = JSON.stringify(table.publicState());
		for (const term of hiddenTerms) {
			expect(publicBefore, `public leaked ${term}`).not.toContain(term);
		}

		// A player cannot acknowledge before distribution and nobody but a storyteller can distribute.
		expect(send(table, ines.token, "character.acknowledge", {})).toMatchObject({
			ok: false,
		});
		for (const token of [ines.token, spectatorToken]) {
			expect(send(table, token, "distribute", {})).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
			expect(
				send(table, token, "seating.set", { locked: false }),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}

		// Distribution is explicit and locks seating.
		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		const stView = viewOf(table, stToken);
		expect(stView.distributed).toBe(true);
		expect(stView.seatingLocked).toBe(true);
		expect(seatAt(stView, 1)).toMatchObject({
			character: ALCOHOLIC,
			alignment: "evil",
		});
		expect(seatAt(stView, 1).shownCharacter).toBeUndefined();
		expect(table.publicState().seatingLocked).toBe(true);

		// Each seated player sees only their own character and their own alignment.
		const inesView = viewOf(table, ines.token);
		expect(inesView.distributed).toBe(true);
		expect(inesView.seatingLocked).toBe(true);
		const inesSeat = seatAt(inesView, 1);
		expect(inesSeat.shownCharacter).toEqual(ALCOHOLIC);
		expect(Object.hasOwn(inesSeat, "character")).toBe(false);
		expect(inesSeat.alignment).toBe("evil");
		expect(inesSeat.acknowledged).toBeUndefined();
		for (const otherSeat of [2, 3, 5, 6]) {
			const seat = seatAt(inesView, otherSeat);
			expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			expect(Object.hasOwn(seat, "character")).toBe(false);
			expect(Object.hasOwn(seat, "alignment")).toBe(false);
		}
		const inesSerialized = JSON.stringify(inesView);
		expect(inesSerialized).toContain("Alcoholic");
		for (const hidden of [
			"cook",
			"Cook",
			"devil",
			"Devil",
			"clairvoyant",
			"Clairvoyant",
			"officialToken",
			"bag",
			"bluffs",
		]) {
			expect(inesSerialized, `Ines leaked ${hidden}`).not.toContain(hidden);
		}
		expect(inesSerialized).not.toContain('"character"');

		const teoView = viewOf(table, teo.token);
		expect(seatAt(teoView, 2).shownCharacter).toEqual(COOK);
		expect(Object.hasOwn(seatAt(teoView, 2), "character")).toBe(false);
		expect(Object.hasOwn(seatAt(teoView, 2), "alignment")).toBe(false);
		expect(seatAt(teoView, 1).shownCharacter).toBeUndefined();
		expect(seatAt(teoView, 1).alignment).toBeUndefined();
		const teoSerialized = JSON.stringify(teoView);
		for (const hidden of [
			"alcoholic",
			"Alcoholic",
			"peeping-tom",
			"Peeping Tom",
			"devil",
			"Devil",
			"clairvoyant",
			"Clairvoyant",
			"officialToken",
			"bag",
			"bluffs",
			"alignment",
		]) {
			expect(teoSerialized, `Teo leaked ${hidden}`).not.toContain(hidden);
		}

		const junoView = viewOf(table, juno.token);
		expect(seatAt(junoView, 3).shownCharacter).toEqual(DEVIL);
		const junoSerialized = JSON.stringify(junoView);
		for (const hidden of [
			"alcoholic",
			"Alcoholic",
			"peeping-tom",
			"Peeping Tom",
			"cook",
			"Cook",
			"officialToken",
			"bag",
			"bluffs",
		]) {
			expect(junoSerialized, `Juno leaked ${hidden}`).not.toContain(hidden);
		}

		for (const token of [maraJoined.token, spectatorToken]) {
			const view = viewOf(table, token);
			expect(view.distributed).toBe(true);
			expect(view.seatingLocked).toBe(true);
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "alignment")).toBe(false);
				expect(Object.hasOwn(seat, "acknowledged")).toBe(false);
			}
			const serialized = JSON.stringify(view);
			for (const hidden of [
				"alcoholic",
				"Alcoholic",
				"peeping-tom",
				"Peeping Tom",
				"cook",
				"Cook",
				"devil",
				"Devil",
				"clairvoyant",
				"Clairvoyant",
				"officialToken",
				"shownCharacter",
				"bag",
				"bluffs",
				"alignment",
			]) {
				expect(serialized, `leaked ${hidden} to non-seated viewer`).not.toContain(
					hidden,
				);
			}
		}
		const publicAfter = JSON.stringify(table.publicState());
		for (const hidden of [
			"alcoholic",
			"Alcoholic",
			"peeping-tom",
			"Peeping Tom",
			"cook",
			"Cook",
			"devil",
			"Devil",
			"officialToken",
			"shownCharacter",
			"bag",
			"bluffs",
		]) {
			expect(publicAfter, `public leaked ${hidden}`).not.toContain(hidden);
		}

		// Seating is locked: seated players cannot move, unseated players and late joiners cannot claim.
		expect(
			send(table, ines.token, "seat.claim", { seatNumber: 5 }),
		).toMatchObject({ ok: false, code: "SEATING_LOCKED" });
		expect(table.claimSeat(ines.token, 5)).toMatchObject({
			ok: false,
			code: "SEATING_LOCKED",
		});
		expect(table.verifySession(ines.token)?.seatNumber).toBe(1);
		expect(
			send(table, maraJoined.token, "seat.claim", { seatNumber: 4 }),
		).toMatchObject({ ok: false, code: "SEATING_LOCKED" });
		const lateJoined = table.join({ name: "Late", role: "player" });
		expect(lateJoined.ok).toBe(true);
		if (!lateJoined.ok) return;
		expect(
			send(table, lateJoined.token, "seat.claim", { seatNumber: 4 }),
		).toMatchObject({ ok: false, code: "SEATING_LOCKED" });

		// The storyteller can unlock seating again.
		expect(
			send(table, stToken, "seating.set", { locked: false }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "seating.set", { locked: "no" }),
		).toMatchObject({ ok: false });
		expect(viewOf(table, ines.token).seatingLocked).toBe(false);
		expect(
			send(table, maraJoined.token, "seat.claim", { seatNumber: 4 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "seating.set", { locked: true }),
		).toMatchObject({ ok: true });
		expect(
			send(table, maraJoined.token, "seat.claim", { seatNumber: 5 }),
		).toMatchObject({ ok: false, code: "SEATING_LOCKED" });

		// Each seated player privately acknowledges their character.
		expect(
			send(table, maraJoined.token, "character.acknowledge", {}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			send(table, spectatorToken, "character.acknowledge", {}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			send(table, ines.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });
		expect(seatAt(viewOf(table, ines.token), 1).acknowledged).toBe(true);
		expect(seatAt(viewOf(table, stToken), 1).acknowledged).toBe(true);
		expect(seatAt(viewOf(table, stToken), 2).acknowledged).toBeUndefined();
		expect(seatAt(viewOf(table, teo.token), 2).acknowledged).toBeUndefined();
		expect(JSON.stringify(viewOf(table, teo.token))).not.toContain(
			"acknowledged",
		);
		expect(JSON.stringify(viewOf(table, spectatorToken))).not.toContain(
			"acknowledged",
		);
		// Mara moved to seat 4, which has no assigned token; nothing is revealed or acknowledged there.
		expect(seatAt(viewOf(table, maraJoined.token), 4).shownCharacter).toBeUndefined();
		expect(
			Object.hasOwn(seatAt(viewOf(table, maraJoined.token), 4), "acknowledged"),
		).toBe(false);
	});

	it("shows a player the character of the card they were sent on Distribute, otherwise their seat's token", () => {
		const dataDir = tempDataDir();
		const { table, stToken, players } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
			],
		});
		const ines = players[0];
		const teo = players[1];
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [
					{
						kind: "card",
						heading: "You are",
						values: [
							{
								kind: "character",
								id: "peeping-tom",
								name: "Peeping Tom",
								type: "townsfolk",
							},
						],
					},
				],
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		expect(seatAt(viewOf(table, ines.token), 1).shownCharacter).toEqual(
			PEEPING_TOM,
		);
		expect(JSON.stringify(viewOf(table, ines.token))).not.toContain(ALCOHOLIC.name);
		expect(seatAt(viewOf(table, teo.token), 2).shownCharacter).toEqual(COOK);
		expect(seatAt(viewOf(table, teo.token), 1).shownCharacter).toBeUndefined();
	});

	it("clears acknowledgements and notices on redistribute and when a player moves into a seat", () => {
		const dataDir = tempDataDir();
		const { table, stToken, players } = setup({
			dataDir,
			seatCount: 6,
			players: [{ name: "Ines", seat: 1 }],
		});
		const ines = players[0];
		const maraJoined = table.join({ name: "Mara", role: "player" });
		expect(maraJoined.ok).toBe(true);
		if (!maraJoined.ok) return;

		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 1,
				alignment: "evil",
				notify: true,
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, ines.token).notice).toBeUndefined();

		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		const firstDistributed = viewOf(table, ines.token);
		expect(firstDistributed.notice).toBeUndefined();
		expect(seatAt(firstDistributed, 1).acknowledged).toBeUndefined();
		expect(
			send(table, ines.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });
		expect(seatAt(viewOf(table, ines.token), 1).acknowledged).toBe(true);

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("distribute");
		expect(send(table, stToken, "undo", { seq: pending.seq })).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, ines.token).distributed).toBe(false);
		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		const redistributed = viewOf(table, ines.token);
		expect(redistributed.distributed).toBe(true);
		expect(seatAt(redistributed, 1).shownCharacter).toEqual(COOK);
		expect(seatAt(redistributed, 1).acknowledged).toBeUndefined();
		expect(redistributed.notice).toBeUndefined();

		// Moving out of a seat clears the old seat's acknowledgement for whoever claims it next.
		expect(
			send(table, ines.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "seating.set", { locked: false }),
		).toMatchObject({ ok: true });
		expect(
			send(table, ines.token, "seat.claim", { seatNumber: 2 }),
		).toMatchObject({ ok: true });
		expect(seatAt(viewOf(table, stToken), 1).acknowledged).toBeUndefined();
		expect(
			send(table, maraJoined.token, "seat.claim", { seatNumber: 1 }),
		).toMatchObject({ ok: true });
		const maraSeat = seatAt(viewOf(table, maraJoined.token), 1);
		expect(maraSeat.shownCharacter).toEqual(COOK);
		expect(maraSeat.acknowledged).toBeUndefined();
		expect(viewOf(table, maraJoined.token).notice).toBeUndefined();

		// The player who moved to a new seat has nothing acknowledged for the new seat.
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: DEVIL,
			}),
		).toMatchObject({ ok: true });
		const movedSeat = seatAt(viewOf(table, ines.token), 2);
		expect(movedSeat.shownCharacter).toEqual(DEVIL);
		expect(movedSeat.acknowledged).toBeUndefined();
	});

	it("logs distribution and acknowledgements, rebuilds from disk and undoes distribution", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, players } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
			],
		});
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		expect(
			send(table, players[0].token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });

		const pending = pendingAction(table, stToken);
		expect(pending.type).toBe("distribute");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toContain("Rae");

		const gameId = table.gameId;
		const beforeSt = viewOf(table, stToken);
		const beforeInes = viewOf(table, players[0].token);
		const beforeTeo = viewOf(table, players[1].token);
		table.close();

		const events = storedEvents(dataDir);
		const distributeEvent = events.find((event) => event.type === "distribute");
		expect(distributeEvent).toBeDefined();
		expect(distributeEvent?.gameId).toBe(gameId);
		expect(distributeEvent?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(JSON.stringify(distributeEvent?.audience)).toContain("all");

		const ackEvent = events.find(
			(event) => event.type === "character.acknowledge",
		);
		expect(ackEvent).toBeDefined();
		expect(ackEvent?.payload).toMatchObject({
			actorName: "Ines",
			seatNumber: 1,
		});
		expect(JSON.stringify(ackEvent?.audience)).toContain("storyteller");
		expect(JSON.stringify(ackEvent?.audience)).toContain(players[0].seatId);
		expect(JSON.stringify(ackEvent?.payload)).not.toContain("Alcoholic");

		const reopened = createTable({
			name: "Thornfield",
			seatCount: 6,
			dataDir,
		});
		try {
			expect(withoutDisconnectMarks(viewOf(reopened, stToken))).toEqual(beforeSt);
			expect(withoutDisconnectMarks(viewOf(reopened, players[0].token))).toEqual(beforeInes);
			expect(withoutDisconnectMarks(viewOf(reopened, players[1].token))).toEqual(beforeTeo);
			const action = pendingAction(reopened, stToken);
			expect(action.type).toBe("distribute");
			expect(
				send(reopened, stToken, "undo", { seq: action.seq }),
			).toMatchObject({ ok: true });
			const undoneSt = withoutDisconnectMarks(viewOf(reopened, stToken));
			expect(undoneSt.distributed).toBe(false);
			expect(undoneSt.seatingLocked).toBe(false);
			expect(seatAt(undoneSt, 1).character).toEqual(ALCOHOLIC);
			expect(seatAt(undoneSt, 1).shownCharacter).toBeUndefined();
			const undoneInes = withoutDisconnectMarks(viewOf(reopened, players[0].token));
			expect(undoneInes.distributed).toBe(false);
			const serialized = JSON.stringify(undoneInes);
			for (const hidden of [
				"alcoholic",
				"Alcoholic",
				"peeping-tom",
				"Peeping Tom",
				"shownCharacter",
				"officialToken",
			]) {
				expect(serialized, `undo leaked ${hidden}`).not.toContain(hidden);
			}
			expect(
				send(reopened, players[0].token, "seat.claim", { seatNumber: 5 }),
			).toMatchObject({ ok: true });
		} finally {
			reopened.close();
		}
	});
});

describe("M1b.3 distribution: later token and alignment changes notify or not", () => {
	it("lets the storyteller change a token or alignment later and notify or not, without leaking", () => {
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, players } = setup({
			dataDir,
			seatCount: 6,
			players: [
				{ name: "Ines", seat: 1 },
				{ name: "Teo", seat: 2 },
				{ name: "Juno", seat: 3 },
			],
		});
		const ines = players[0];
		const teo = players[1];
		const juno = players[2];
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: DEVIL,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 3,
				character: PEEPING_TOM,
			}),
		).toMatchObject({ ok: true });
		// Ines was sent a character card, so she believes she is Peeping Tom.
		expect(
			send(table, stToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [
					{
						kind: "card",
						heading: "You are",
						values: [
							{
								kind: "character",
								id: "peeping-tom",
								name: "Peeping Tom",
								type: "townsfolk",
							},
						],
					},
				],
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "distribute", {})).toMatchObject({ ok: true });
		expect(
			send(table, ines.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });
		expect(
			send(table, teo.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });

		// Changing the real token with notify true tells Ines her perceived card character only.
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: FRIAR,
				notify: true,
			}),
		).toMatchObject({ ok: true });
		const inesNotified = viewOf(table, ines.token);
		expect(seatAt(inesNotified, 1).shownCharacter).toEqual(PEEPING_TOM);
		expect(inesNotified.notice).toEqual({
			kind: "character",
			character: PEEPING_TOM,
		});
		const inesSerialized = JSON.stringify(inesNotified);
		expect(inesSerialized).not.toContain("Friar");
		expect(inesSerialized).not.toContain("friar");
		const teoAfterNotify = viewOf(table, teo.token);
		expect(teoAfterNotify.notice).toBeUndefined();
		expect(JSON.stringify(teoAfterNotify)).not.toContain("Friar");
		expect(JSON.stringify(viewOf(table, juno.token))).not.toContain("Friar");
		expect(JSON.stringify(viewOf(table, spectatorToken))).not.toContain("Friar");
		expect(viewOf(table, stToken).notice).toBeUndefined();
		const stSeat = seatAt(viewOf(table, stToken), 1);
		expect(stSeat.character).toEqual(FRIAR);
		expect(stSeat.shownCharacter).toBeUndefined();

		// Changing the real token without notify updates silently.
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: FRIAR,
				notify: false,
			}),
		).toMatchObject({ ok: true });
		const inesSilent = viewOf(table, ines.token);
		expect(seatAt(inesSilent, 1).shownCharacter).toEqual(PEEPING_TOM);
		expect(inesSilent.notice).toBeUndefined();

		// Changing alignment without notify updates silently; with notify it shows the notice.
		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 1,
				alignment: "good",
				notify: false,
			}),
		).toMatchObject({ ok: true });
		const inesGood = viewOf(table, ines.token);
		expect(seatAt(inesGood, 1).alignment).toBe("good");
		expect(inesGood.notice).toBeUndefined();
		const teoGood = viewOf(table, teo.token);
		expect(teoGood.notice).toBeUndefined();
		expect(JSON.stringify(teoGood)).not.toContain("alignment");
		expect(JSON.stringify(teoGood)).not.toContain("good");
		expect(JSON.stringify(viewOf(table, spectatorToken))).not.toContain("good");

		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 1,
				alignment: "evil",
				notify: true,
			}),
		).toMatchObject({ ok: true });
		const inesEvil = viewOf(table, ines.token);
		expect(seatAt(inesEvil, 1).alignment).toBe("evil");
		expect(inesEvil.notice).toEqual({
			kind: "alignment",
			alignment: "evil",
		});
		const teoEvil = viewOf(table, teo.token);
		expect(teoEvil.notice).toBeUndefined();
		expect(
			teoEvil.seats.every((seat) => !Object.hasOwn(seat, "alignment")),
		).toBe(true);
		expect(JSON.stringify(teoEvil)).not.toContain("alignment");
		expect(Object.hasOwn(seatAt(viewOf(table, spectatorToken), 1), "alignment")).toBe(
			false,
		);

		// Acknowledging clears the notice and records the acknowledgement.
		expect(
			send(table, ines.token, "character.acknowledge", {}),
		).toMatchObject({ ok: true });
		const inesDismissed = viewOf(table, ines.token);
		expect(inesDismissed.notice).toBeUndefined();
		expect(seatAt(inesDismissed, 1).acknowledged).toBe(true);

		// Clearing alignment with notify sends a cleared alignment notice.
		expect(
			send(table, stToken, "alignment.set", {
				seatNumber: 1,
				alignment: null,
				notify: true,
			}),
		).toMatchObject({ ok: true });
		const inesCleared = viewOf(table, ines.token);
		expect(seatAt(inesCleared, 1).alignment).toBeUndefined();
		expect(inesCleared.notice).toEqual({
			kind: "alignment",
			alignment: null,
		});
		expect(
			JSON.stringify(viewOf(table, spectatorToken)),
		).not.toContain("notice");

		// The hidden token payloads stay storyteller-only even when notify is true.
		table.close();
		const events = storedEvents(dataDir);
		const notifiedAssign = events
			.filter(
				(event) =>
					event.type === "character.assign" &&
					event.payload.notify === true,
			)
			.at(-1);
		expect(notifiedAssign?.payload).toMatchObject({
			seatNumber: 1,
			officialToken: FRIAR,
			notify: true,
		});
		expect(Object.hasOwn(notifiedAssign?.payload ?? {}, "shownToken")).toBe(false);
		expect(notifiedAssign?.audience).toEqual(["storyteller"]);
		const notifiedAlignment = events
			.filter(
				(event) =>
					event.type === "alignment.set" && event.payload.notify === true,
			)
			.at(-1);
		expect(notifiedAlignment?.payload).toMatchObject({
			seatNumber: 1,
			alignment: null,
			notify: true,
		});
		expect(notifiedAlignment?.audience).toEqual(["storyteller"]);
	});
});
