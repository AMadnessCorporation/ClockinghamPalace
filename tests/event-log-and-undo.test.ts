import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTable, type Table } from "../packages/host/src/index.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

type StoredEvent = {
	gameId: string;
	seq: number;
	timestamp: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

const TOKEN_A = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
} as const;
const TOKEN_B = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
} as const;
const TOKEN_C = {
	id: "devil",
	name: "Devil",
	type: "demon",
} as const;

const tempDirs: string[] = [];

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-events-"));
	tempDirs.push(dir);
	return dir;
}

function sqliteFile(dataDir: string): string {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	return join(dataDir, files[0] ?? "");
}

function eventColumns(dataDir: string): string[] {
	const db = new DatabaseSync(sqliteFile(dataDir));
	try {
		const rows = db
			.prepare("PRAGMA table_info(events)")
			.all() as unknown as Array<{ name: string }>;
		return rows.map((row) => row.name);
	} finally {
		db.close();
	}
}

function storedEvents(dataDir: string): StoredEvent[] {
	const db = new DatabaseSync(sqliteFile(dataDir));
	try {
		const rows = db
			.prepare(
				"SELECT game_id, seq, timestamp, type, payload_json, audience_json FROM events ORDER BY seq",
			)
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			gameId: String(row.game_id),
			seq: Number(row.seq),
			timestamp: Number(row.timestamp),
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
		seatCount: options.seatCount ?? 6,
		dataDir: options.dataDir,
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	if (!storyteller.ok) throw new Error("storyteller join failed");
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
	};
}

function latestAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

describe("M1a.1 event log and undo", () => {
	it("appends every storyteller action to SQLite with game id, seq, actor and audience", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		const player = table.join({ name: "Ines", role: "player" });
		expect(player.ok).toBe(true);
		const gameId = table.gameId;

		expect(table.addSeat(stToken).ok).toBe(true);
		expect(table.assignCharacter(stToken, 1, TOKEN_A).ok).toBe(true);
		table.close();

		expect(eventColumns(dataDir)).toEqual(
			expect.arrayContaining([
				"game_id",
				"seq",
				"timestamp",
				"type",
				"payload_json",
				"audience_json",
			]),
		);
		const events = storedEvents(dataDir);
		expect(events.length).toBeGreaterThanOrEqual(2);
		expect(events.map((event) => event.seq)).toEqual(
			events.map((_, index) => index),
		);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		for (let i = 0; i < events.length; i += 1) {
			expect(Number.isFinite(events[i].timestamp)).toBe(true);
			if (i > 0) {
				expect(events[i].timestamp).toBeGreaterThanOrEqual(
					events[i - 1].timestamp,
				);
			}
			expect(events[i].payload).not.toHaveProperty("reason");
			expect(events[i].payload).not.toHaveProperty("deathReason");
			expect(events[i].payload).not.toHaveProperty("cause");
		}

		const addSeat = events.find((event) => event.type === "seat.add");
		expect(addSeat).toBeDefined();
		expect(addSeat?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(JSON.stringify(addSeat?.audience)).toContain("storyteller");

		const assign = events.find((event) => event.type === "character.assign");
		expect(assign).toBeDefined();
		expect(assign?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			seatNumber: 1,
			officialToken: { id: "clairvoyant" },
		});
		expect(Object.hasOwn(assign?.payload ?? {}, "shownToken")).toBe(false);
		expect(JSON.stringify(assign?.audience)).toContain("storyteller");
	});

	it("rebuilds the board from the log so a reopened data directory matches live state", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		const ines = table.join({ name: "Ines", role: "player" });
		const teo = table.join({ name: "Teo", role: "player" });
		if (!ines.ok || !teo.ok) throw new Error("player join failed");

		expect(table.claimSeat(ines.token, 5).ok).toBe(true);
		expect(table.claimSeat(teo.token, 6).ok).toBe(true);
		expect(table.assignCharacter(stToken, 5, TOKEN_A).ok).toBe(true);
		expect(table.assignCharacter(stToken, 6, TOKEN_C).ok).toBe(true);
		expect(table.addSeat(stToken).ok).toBe(true);
		expect(table.assignCharacter(stToken, 7, TOKEN_A).ok).toBe(true);
		expect(table.assignCharacter(stToken, 6, TOKEN_A).ok).toBe(true);
		const undone = latestAction(table, stToken);
		expect(undone.type).toBe("character.assign");
		expect(table.undo(stToken, undone.seq).ok).toBe(true);

		const before = {
			tableId: table.tableId,
			gameId: table.gameId,
			hostToken: table.hostToken,
			publicState: table.publicState(),
			stView: table.viewFor(stToken),
			inesView: table.viewFor(ines.token),
			teoView: table.viewFor(teo.token),
			pending: table.pendingUndo(stToken),
		};
		table.close();

		const lastSeq = storedEvents(dataDir).at(-1)?.seq ?? -1;
		const reopened = createTable({ dataDir });
		let addedSeat = false;
		try {
			expect(reopened.tableId).toBe(before.tableId);
			expect(reopened.gameId).toBe(before.gameId);
			expect(reopened.hostToken).toBe(before.hostToken);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(before.publicState);
			expect(withoutDisconnectMarks(reopened.viewFor(stToken))).toEqual(before.stView);
			expect(withoutDisconnectMarks(reopened.viewFor(ines.token))).toEqual(before.inesView);
			expect(withoutDisconnectMarks(reopened.viewFor(teo.token))).toEqual(before.teoView);
			expect(reopened.pendingUndo(stToken)).toEqual(before.pending);
			expect(before.pending).toMatchObject({
				ok: true,
				action: {
					type: "character.assign",
					actorName: "Rae",
					actorSeatId: stSeatId,
				},
			});

			addedSeat = reopened.addSeat(stToken).ok;
		} finally {
			reopened.close();
		}
		expect(addedSeat).toBe(true);
		const eventsAfter = storedEvents(dataDir);
		expect(eventsAfter.at(-1)?.seq).toBe(lastSeq + 1);
		expect(eventsAfter.at(-1)?.type).toBe("seat.add");
	});

	it("treats the event log as the source of board state on reopen", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const gameId = table.gameId;
		expect(table.assignCharacter(stToken, 1, TOKEN_A).ok).toBe(true);
		expect(table.addSeat(stToken).ok).toBe(true);
		table.close();

		const eventsBefore = storedEvents(dataDir);
		const seatAdd = eventsBefore.find((event) => event.type === "seat.add");
		expect(seatAdd).toBeDefined();
		if (!seatAdd) return;

		const db = new DatabaseSync(sqliteFile(dataDir));
		try {
			db.prepare("DELETE FROM events WHERE game_id = ? AND seq = ?").run(
				gameId,
				seatAdd.seq,
			);
		} finally {
			db.close();
		}

		const reopened = createTable({ dataDir });
		try {
			expect(reopened.publicState().seatCount).toBe(6);
			expect(
				reopened
					.viewFor(stToken)
					?.seats.find((seat) => seat.seatNumber === 1)?.character?.id,
			).toBe("clairvoyant");
			const pending = reopened.pendingUndo(stToken);
			expect(pending).toMatchObject({
				ok: true,
				action: { type: "character.assign", actorName: "Rae" },
			});
		} finally {
			reopened.close();
		}
	});

	it("undo of add seat restores the previous state and appends a revert event", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		const gameId = table.gameId;
		const beforeView = table.viewFor(stToken);
		const beforePublic = table.publicState();

		expect(table.addSeat(stToken).ok).toBe(true);
		expect(table.publicState().seatCount).toBe(7);
		const pending = table.pendingUndo(stToken);
		expect(pending).toEqual({
			ok: true,
			action: expect.objectContaining({
				type: "seat.add",
				actorName: "Rae",
				actorSeatId: stSeatId,
			}),
		});
		const action = latestAction(table, stToken);
		expect(action.description).toContain("Rae");
		const eventsBeforeUndo = storedEvents(dataDir).length;

		expect(table.undo(stToken, action.seq)).toEqual({ ok: true });
		expect(table.viewFor(stToken)).toEqual(beforeView);
		expect(table.publicState()).toEqual(beforePublic);
		expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });
		table.close();

		const events = storedEvents(dataDir);
		expect(events).toHaveLength(eventsBeforeUndo + 1);
		const original = events.find((event) => event.type === "seat.add");
		expect(original).toBeDefined();
		expect(original?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		const revert = events.find((event) => event.type === "undo");
		expect(revert).toBeDefined();
		expect(revert?.gameId).toBe(gameId);
		expect(revert?.seq).toBeGreaterThan(original?.seq ?? -1);
		expect(revert?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			revertsSeq: action.seq,
		});
	});

	it("undo of remove seat restores the seat count, tokens and seated players", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const ines = table.join({ name: "Ines", role: "player" });
		const bram = table.join({ name: "Bram", role: "player" });
		if (!ines.ok || !bram.ok) throw new Error("player join failed");

		expect(table.claimSeat(ines.token, 6).ok).toBe(true);
		expect(table.claimSeat(bram.token, 5).ok).toBe(true);
		expect(table.assignCharacter(stToken, 6, TOKEN_A).ok).toBe(true);
		expect(table.assignCharacter(stToken, 5, TOKEN_B).ok).toBe(true);
		const beforeSt = table.viewFor(stToken);
		const beforeInes = table.viewFor(ines.token);
		const beforeBram = table.viewFor(bram.token);
		const beforePublic = table.publicState();

		expect(table.removeSeat(stToken, 6).ok).toBe(true);
		expect(table.publicState().seatCount).toBe(5);
		expect(table.verifySession(ines.token)?.seatNumber).toBeNull();
		expect(table.verifySession(bram.token)?.seatNumber).toBe(5);

		const pending = table.pendingUndo(stToken);
		expect(pending).toMatchObject({
			ok: true,
			action: { type: "seat.remove", actorName: "Rae" },
		});
		const action = latestAction(table, stToken);
		expect(action.description).toContain("Rae");
		expect(table.undo(stToken, action.seq).ok).toBe(true);

		expect(table.viewFor(stToken)).toEqual(beforeSt);
		expect(table.viewFor(ines.token)).toEqual(beforeInes);
		expect(table.viewFor(bram.token)).toEqual(beforeBram);
		expect(table.publicState()).toEqual(beforePublic);
		expect(table.verifySession(ines.token)?.seatNumber).toBe(6);
		expect(table.verifySession(bram.token)?.seatNumber).toBe(5);

		const next = latestAction(table, stToken);
		expect(next.type).toBe("character.assign");
		expect(next.seq).toBeLessThan(action.seq);
		table.close();
	});

	it("undo of character assignment restores previous tokens for place, change and clear", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const ines = table.join({ name: "Ines", role: "player" });
		if (!ines.ok) throw new Error("player join failed");
		expect(table.claimSeat(ines.token, 2).ok).toBe(true);
		const emptySt = table.viewFor(stToken);
		const emptyPlayer = table.viewFor(ines.token);

		expect(table.assignCharacter(stToken, 2, TOKEN_A).ok).toBe(true);
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 2),
		).toMatchObject({
			character: { id: "clairvoyant" },
		});
		expect(
			Object.hasOwn(
				table.viewFor(stToken)?.seats.find((seat) => seat.seatNumber === 2) ??
					{},
				"shownCharacter",
			),
		).toBe(false);
		const placed = latestAction(table, stToken);
		expect(placed.type).toBe("character.assign");
		expect(placed.actorName).toBe("Rae");
		expect(placed.description).toContain("Rae");
		expect(table.undo(stToken, placed.seq).ok).toBe(true);
		expect(table.viewFor(stToken)).toEqual(emptySt);
		expect(table.viewFor(ines.token)).toEqual(emptyPlayer);

		expect(table.assignCharacter(stToken, 2, TOKEN_A).ok).toBe(true);
		const afterPlaceSt = table.viewFor(stToken);
		const afterPlacePlayer = table.viewFor(ines.token);
		expect(table.assignCharacter(stToken, 2, TOKEN_B).ok).toBe(true);
		const changed = latestAction(table, stToken);
		expect(table.undo(stToken, changed.seq).ok).toBe(true);
		expect(table.viewFor(stToken)).toEqual(afterPlaceSt);
		expect(table.viewFor(ines.token)).toEqual(afterPlacePlayer);

		expect(table.assignCharacter(stToken, 2, null).ok).toBe(true);
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 2)?.character,
		).toBeUndefined();
		const cleared = latestAction(table, stToken);
		expect(table.undo(stToken, cleared.seq).ok).toBe(true);
		expect(table.viewFor(stToken)).toEqual(afterPlaceSt);
		expect(table.viewFor(ines.token)).toEqual(afterPlacePlayer);
		table.close();
	});

	it("undo reverts the latest action by any storyteller and names who acted", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		const wren = table.join({
			name: "Wren",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!wren.ok) throw new Error("second storyteller join failed");

		expect(table.assignCharacter(stToken, 1, TOKEN_A).ok).toBe(true);
		expect(table.addSeat(wren.token).ok).toBe(true);

		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("seat.add");
		expect(pending.actorName).toBe("Wren");
		expect(pending.description).toContain("Wren");
		expect(table.undo(stToken, pending.seq).ok).toBe(true);
		expect(table.publicState().seatCount).toBe(6);
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 1)?.character?.id,
		).toBe("clairvoyant");

		const second = latestAction(table, wren.token);
		expect(second.type).toBe("character.assign");
		expect(second.actorName).toBe("Rae");
		expect(second.description).toContain("Rae");
		expect(second.seq).toBeLessThan(pending.seq);
		expect(table.undo(wren.token, second.seq).ok).toBe(true);
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 1)?.character,
		).toBeUndefined();
		expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });
		table.close();

		const events = storedEvents(dataDir);
		const undos = events.filter((event) => event.type === "undo");
		expect(undos).toHaveLength(2);
		expect(undos[0].payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			revertsSeq: pending.seq,
		});
		expect(undos[1].payload).toMatchObject({
			actorName: "Wren",
			actorSeatId: wren.participant.seatId,
			revertsSeq: second.seq,
		});
	});

	it("requires a storyteller, a matching confirmation sequence and an action to undo", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const player = table.join({ name: "Ines", role: "player" });
		const spectator = table.join({ name: "Sora", role: "player" });
		if (!player.ok || !spectator.ok) throw new Error("join failed");

		expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });
		expect(table.undo(stToken, 0)).toMatchObject({
			ok: false,
			code: "NOTHING_TO_UNDO",
		});
		for (const token of [player.token, spectator.token]) {
			expect(table.pendingUndo(token)).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
			expect(table.undo(token, 0)).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
		}
		expect(table.pendingUndo("bad-token")).toMatchObject({
			ok: false,
			code: "UNAUTHORIZED",
		});
		expect(table.undo("bad-token", 0)).toMatchObject({
			ok: false,
			code: "UNAUTHORIZED",
		});

		const wren = table.join({
			name: "Wren",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!wren.ok) throw new Error("second storyteller join failed");
		expect(table.addSeat(stToken).ok).toBe(true);
		const first = latestAction(table, stToken);

		expect(table.undo(stToken, first.seq + 1)).toMatchObject({
			ok: false,
			code: "UNDO_CONFLICT",
		});
		expect(table.publicState().seatCount).toBe(7);

		expect(table.addSeat(wren.token).ok).toBe(true);
		const second = latestAction(table, stToken);
		expect(second.seq).toBeGreaterThan(first.seq);
		expect(table.undo(stToken, first.seq)).toMatchObject({
			ok: false,
			code: "UNDO_CONFLICT",
		});
		expect(table.publicState().seatCount).toBe(8);

		expect(table.undo(stToken, second.seq).ok).toBe(true);
		expect(table.publicState().seatCount).toBe(7);
		expect(table.undo(stToken, first.seq).ok).toBe(true);
		expect(table.publicState().seatCount).toBe(6);
		expect(table.undo(stToken, first.seq)).toMatchObject({
			ok: false,
			code: "NOTHING_TO_UNDO",
		});
		table.close();

		const events = storedEvents(dataDir);
		const undos = events.filter((event) => event.type === "undo");
		expect(undos).toHaveLength(2);
		expect(undos.map((event) => event.payload.revertsSeq)).toEqual([
			second.seq,
			first.seq,
		]);
	});

	it("leaves nothing to undo after only player and spectator actions", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const ines = table.join({ name: "Ines", role: "player" });
		const sora = table.join({ name: "Sora", role: "player" });
		if (!ines.ok || !sora.ok) throw new Error("join failed");
		let counter = 0;
		const send = (
			token: string,
			type: string,
			payload: Record<string, unknown> = {},
		) =>
			table.command(token, {
				type,
				payload,
				clientMessageId: `actor-${++counter}`,
			});
		expect(send(ines.token, "seat.claim", { seatNumber: 1 })).toMatchObject({
			ok: true,
		});
		expect(
			send(ines.token, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, {
				channel: "public",
				text: "hello from the seat",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(sora.token, {
				channel: "spectators",
				text: "hello from the gallery",
			}),
		).toMatchObject({ ok: true });

		expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });
		expect(table.undo(stToken, 0)).toMatchObject({
			ok: false,
			code: "NOTHING_TO_UNDO",
		});
		const view = table.viewFor(stToken);
		expect(
			view?.participants.find((person) => person.name === "Ines")?.seatNumber,
		).toBe(1);
		expect(view?.raisedHands).toEqual([1]);
		const text = JSON.stringify(table.textFor(stToken));
		expect(text).toContain("hello from the seat");
		expect(text).toContain("hello from the gallery");
		table.close();
	});

	it("undoes the most recent storyteller action after player actions and leaves those player actions in place", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		const ines = table.join({ name: "Ines", role: "player" });
		if (!ines.ok) throw new Error("join failed");
		let counter = 0;
		const send = (
			token: string,
			type: string,
			payload: Record<string, unknown> = {},
		) =>
			table.command(token, {
				type,
				payload,
				clientMessageId: `actor-${++counter}`,
			});
		expect(send(ines.token, "seat.claim", { seatNumber: 1 })).toMatchObject({
			ok: true,
		});
		expect(
			send(ines.token, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, {
				channel: "public",
				text: "before the storyteller acted",
			}),
		).toMatchObject({ ok: true });

		expect(
			send(stToken, "pointing.open", { eligibleSeats: [1] }),
		).toMatchObject({ ok: true });
		expect(table.viewFor(stToken)?.pointing).toBeDefined();
		expect(
			table.sendText(ines.token, {
				channel: "public",
				text: "after pointing opened",
			}),
		).toMatchObject({ ok: true });

		const pointing = latestAction(table, stToken);
		expect(pointing).toMatchObject({
			type: "pointing.open",
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(table.undo(stToken, pointing.seq)).toEqual({ ok: true });
		expect(table.viewFor(stToken)?.pointing).toBeUndefined();
		expect(table.viewFor(stToken)?.raisedHands).toEqual([1]);
		expect(
			table
				.viewFor(stToken)
				?.participants.find((person) => person.name === "Ines")?.seatNumber,
		).toBe(1);
		const textAfterPointing = JSON.stringify(table.textFor(stToken));
		expect(textAfterPointing).toContain("before the storyteller acted");
		expect(textAfterPointing).toContain("after pointing opened");

		expect(
			send(stToken, "timer.start", { durationSeconds: 60 }),
		).toMatchObject({ ok: true });
		expect(table.viewFor(stToken)?.timer).toBeDefined();
		expect(
			send(ines.token, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		const timer = latestAction(table, stToken);
		expect(timer).toMatchObject({
			type: "timer.start",
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(table.undo(stToken, timer.seq)).toEqual({ ok: true });
		expect(table.viewFor(stToken)?.timer).toBeUndefined();
		expect(table.viewFor(stToken)?.raisedHands).toBeUndefined();
		expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });
		table.close();
	});

	it("undo reverts reveal and victory actions and keeps the reveal timer in sync", () => {
		vi.useFakeTimers();
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });
		let counter = 0;
		const send = (
			type: string,
			payload: Record<string, unknown> = {},
		) =>
			table.command(stToken, {
				type,
				payload,
				clientMessageId: `reveal-undo-${++counter}`,
			});
		expect(table.assignCharacter(stToken, 1, TOKEN_A).ok).toBe(true);
		expect(table.assignCharacter(stToken, 2, TOKEN_B).ok).toBe(true);
		expect(send("phase.set", { phase: "night" })).toMatchObject({ ok: true });
		expect(send("reveal.start", { countdownSeconds: 5 })).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(5000);
		expect(table.viewFor(stToken)?.reveal).toMatchObject({
			phase: "revealing",
			revealedSeats: [1],
		});
		expect(send("reveal.halt")).toMatchObject({ ok: true });
		expect(table.viewFor(stToken)?.reveal?.phase).toBe("halted");
		const halt = latestAction(table, stToken);
		expect(halt).toMatchObject({
			type: "reveal.halt",
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(table.undo(stToken, halt.seq)).toEqual({ ok: true });
		expect(table.viewFor(stToken)?.reveal).toMatchObject({
			phase: "revealing",
			revealedSeats: [1],
		});
		vi.advanceTimersByTime(1000);
		expect(table.viewFor(stToken)?.reveal).toMatchObject({
			phase: "complete",
			revealedSeats: [1, 2],
		});
		expect(send("victory.show", { winner: "good" })).toMatchObject({
			ok: true,
		});
		expect(table.viewFor(stToken)?.victory).toMatchObject({ winner: "good" });
		const victory = latestAction(table, stToken);
		expect(victory).toMatchObject({
			type: "victory.show",
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(table.undo(stToken, victory.seq)).toEqual({ ok: true });
		expect(table.viewFor(stToken)?.victory).toBeUndefined();
		table.close();
	});
});
