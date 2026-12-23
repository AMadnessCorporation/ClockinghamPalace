import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listCommands } from "../packages/host/src/commands.js";
import { createTable } from "../packages/host/src/index.js";
import type { Table } from "../packages/host/src/types.js";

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
type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
};

const STORYTELLER_COMMANDS = [
	"seat.add",
	"seat.remove",
	"character.assign",
	"bag.add",
	"bag.remove",
	"bag.draw",
	"bluff.set",
	"seat.reorder",
	"seat.shuffle",
	"reminder.add",
	"reminder.move",
	"reminder.remove",
	"phase.set",
	"recall.gong",
	"shroud.set",
	"alignment.set",
	"seat.unseat",
	"seat.kick",
	"seat.empty",
	"seat.wake",
	"night-card.send",
	"distribute",
	"seating.set",
	"nomination.open",
	"nomination.nominator",
	"nomination.nominee",
	"nomination.no-nominator",
	"nomination.majority",
	"nomination.secret",
	"nomination.exile",
	"nomination.start",
	"nomination.close",
	"nomination.reject",
	"pointing.open",
	"pointing.eligible",
	"pointing.countdown",
	"pointing.close",
	"timer.start",
	"timer.cancel",
	"nomination.turn-hand",
	"nomination.speed",
	"nomination.pause",
	"nomination.restart",
	"nomination.mark",
	"nomination.threshold",
	"nomination.eligibility",
	"nomination.correct",
	"ghost-votes",
	"victory.show",
	"victory.hide",
	"game.new",
	"reveal.start",
	"reveal.cancel",
	"reveal.halt",
	"reveal.resume",
	"reveal.seat",
	"reveal.all",
	"undo",
] as const;

const SAMPLE_STORYTELLER_PAYLOADS: Record<string, Record<string, unknown>> = {
	"seat.add": {},
	"seat.remove": { seatNumber: 1 },
	"character.assign": {
		seatNumber: 1,
		character: TOKEN_A,
	},
	"bag.add": { character: TOKEN_A },
	"bag.remove": { character: TOKEN_A },
	"bag.draw": {},
	"bluff.set": { slot: 0, character: TOKEN_B },
	"seat.reorder": { seatNumber: 1, direction: "up" },
	"seat.shuffle": {},
	"reminder.add": {
		seatNumber: 1,
		reminder: { kind: "custom", text: "note" },
	},
	"reminder.move": { reminderId: "r1", seatNumber: 1 },
	"reminder.remove": { reminderId: "r1" },
	"phase.set": { phase: "night" },
	"recall.gong": {},
	"shroud.set": { seatNumber: 1, shrouded: true },
	"alignment.set": { seatNumber: 1, alignment: "evil" },
	"seat.unseat": { seatNumber: 1 },
	"seat.kick": { seatNumber: 1 },
	"seat.empty": { seatNumber: 1 },
	"seat.wake": { seatNumbers: [1] },
	"night-card.send": {
		recipientNames: ["Ines"],
		message: [{ kind: "icon", icon: "yes" }],
	},
	distribute: {},
	"script.set": { scriptId: "issues-arising" },
	"seating.set": { locked: false },
	"nomination.open": { nominatorSeat: 1, nomineeSeat: 2 },
	"nomination.nominator": { seatNumber: 1 },
	"nomination.nominee": { seatNumber: 2 },
	"nomination.no-nominator": { enabled: true },
	"nomination.majority": { majority: 4 },
	"nomination.secret": { enabled: true },
	"nomination.exile": { enabled: true },
	"nomination.start": {},
	"nomination.close": {},
	"nomination.reject": { requestId: "nomination-request-1" },
	"pointing.open": {},
	"pointing.eligible": { eligibleSeats: [1] },
	"pointing.countdown": {},
	"pointing.close": {},
	"timer.start": { durationSeconds: 300 },
	"timer.cancel": {},
	"nomination.turn-hand": { raised: true },
	"nomination.speed": { seconds: 0.5 },
	"nomination.pause": { paused: true },
	"nomination.restart": {},
	"nomination.mark": {},
	"nomination.threshold": { threshold: 4 },
	"nomination.eligibility": { seatNumber: 1, eligible: false },
	"nomination.correct": { count: 2 },
	"ghost-votes": { action: "return", seatNumber: 1 },
	"victory.show": { winner: "good" },
	"victory.hide": {},
	"game.new": {},
	"reveal.start": {},
	"reveal.cancel": {},
	"reveal.halt": {},
	"reveal.resume": {},
	"reveal.seat": { seatNumber: 1 },
	"reveal.all": {},
	undo: { seq: 0 },
};

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-commands-"));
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
				"SELECT game_id, seq, type, payload_json FROM events ORDER BY seq",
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

function joinSecondStoryteller(table: Table, name = "Wren") {
	const joined = table.join({
		name,
		role: "storyteller",
		hostToken: table.hostToken,
	});
	if (!joined.ok) throw new Error("second storyteller join failed");
	return joined;
}

describe("M1a.2 command list", () => {
	it("lists every command with the role it requires", () => {
		const commands = listCommands();
		expect(Array.isArray(commands)).toBe(true);

		const types = commands.map((command) => command.type);
		expect(new Set(types).size).toBe(types.length);
		for (const type of STORYTELLER_COMMANDS) {
			expect(commands).toContainEqual(
				expect.objectContaining({ type, role: "storyteller" }),
			);
		}
		expect(commands).toContainEqual(
			expect.objectContaining({ type: "seat.claim", role: "player" }),
		);
		for (const command of commands) {
			expect(["storyteller", "player", "spectator"]).toContain(
				command.role,
			);
		}
	});

	it("runs every storyteller command through the single entry point and logs its event", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId } = setup({ dataDir });

		const add = table.command(stToken, {
			type: "seat.add",
			payload: {},
			clientMessageId: "cmd-add-1",
		});
		expect(add.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(7);

		const assign = table.command(stToken, {
			type: "character.assign",
			payload: {
				seatNumber: 7,
				character: TOKEN_A,
			},
			clientMessageId: "cmd-assign-1",
		});
		expect(assign.ok).toBe(true);
		const assignedSeat = table
			.viewFor(stToken)
			?.seats.find((seat) => seat.seatNumber === 7);
		expect(assignedSeat).toMatchObject({
			character: { id: "clairvoyant" },
		});
		expect(Object.hasOwn(assignedSeat ?? {}, "shownCharacter")).toBe(false);

		const remove = table.command(stToken, {
			type: "seat.remove",
			payload: { seatNumber: 7 },
			clientMessageId: "cmd-remove-1",
		});
		expect(remove.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(6);

		const pending = table.pendingUndo(stToken);
		expect(pending.ok).toBe(true);
		if (!pending.ok || !pending.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pending.action.type).toBe("seat.remove");
		const undo = table.command(stToken, {
			type: "undo",
			payload: { seq: pending.action.seq },
			clientMessageId: "cmd-undo-1",
		});
		expect(undo.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(7);
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 7),
		).toMatchObject({ character: { id: "clairvoyant" } });
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"seat.add",
			"character.assign",
			"seat.remove",
			"undo",
		]);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
		for (const event of events) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
		}
		expect(events[1].payload).toMatchObject({
			seatNumber: 7,
			officialToken: { id: "clairvoyant" },
		});
		expect(Object.hasOwn(events[1].payload, "shownToken")).toBe(false);
		expect(events[3].payload).toMatchObject({ revertsSeq: 2 });
	});

	it("lets a player claim a seat through the command list but not run any storyteller command", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			dataDir,
		});

		const storytellerCommands = listCommands()
			.filter((command) => command.role === "storyteller")
			.map((command) => command.type);
		expect(storytellerCommands).toEqual(
			expect.arrayContaining([...STORYTELLER_COMMANDS]),
		);

		for (const role of ["player", "spectator"] as const) {
			for (const type of storytellerCommands) {
				const payload = SAMPLE_STORYTELLER_PAYLOADS[type];
				if (!payload) {
					throw new Error(
						`Add a sample payload for storyteller command ${type}`,
					);
				}
				const token =
					role === "player" ? playerToken : spectatorToken;
				const beforePublic = table.publicState();
				const beforeSt = table.viewFor(stToken);
				const beforeEvents = storedEvents(dataDir);
				const result = table.command(token, {
					type,
					payload,
					clientMessageId: `${role}-${type}`,
				});
				expect(result).toMatchObject({ ok: false, code: "FORBIDDEN" });
				expect(table.publicState()).toEqual(beforePublic);
				expect(table.viewFor(stToken)).toEqual(beforeSt);
				expect(storedEvents(dataDir)).toEqual(beforeEvents);
			}
		}

		expect(
			table.command("not-a-real-token", {
				type: "seat.add",
				payload: {},
				clientMessageId: "bad-token",
			}),
		).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
		expect(
			table.command(playerToken, {
				type: "not.a.command",
				payload: {},
				clientMessageId: "unknown",
			}),
		).toMatchObject({ ok: false, code: "UNKNOWN_COMMAND" });
		expect(
			table.command(stToken, {
				type: "seat.claim",
				payload: { seatNumber: 1 },
				clientMessageId: "st-claim",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		const spectatorClaim = table.command(spectatorToken, {
			type: "seat.claim",
			payload: { seatNumber: 1 },
			clientMessageId: "spec-claim",
		});
		expect(spectatorClaim.ok).toBe(true);
		expect(table.verifySession(spectatorToken)?.seatNumber).toBe(1);

		const claim = table.command(playerToken, {
			type: "seat.claim",
			payload: { seatNumber: 2 },
			clientMessageId: "claim-1",
		});
		expect(claim.ok).toBe(true);
		expect(table.verifySession(playerToken)?.seatNumber).toBe(2);
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"seat.claim",
			"seat.claim",
		]);
		expect(events[0].payload).toMatchObject({ seatNumber: 1 });
		expect(events[1].payload).toMatchObject({ seatNumber: 2 });
	});

	it("gives co-storytellers equal permissions and applies commands in host receipt order", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const wren = joinSecondStoryteller(table);

		const add = table.command(wren.token, {
			type: "seat.add",
			payload: {},
			clientMessageId: "w-add",
		});
		const assign = table.command(stToken, {
			type: "character.assign",
			payload: { seatNumber: 7, character: TOKEN_A },
			clientMessageId: "r-assign",
		});
		const remove = table.command(wren.token, {
			type: "seat.remove",
			payload: { seatNumber: 7 },
			clientMessageId: "w-remove",
		});
		const pendingRemove = table.pendingUndo(stToken);
		if (
			!pendingRemove.ok ||
			!pendingRemove.action ||
			pendingRemove.action.type !== "seat.remove"
		) {
			throw new Error("expected the remove to be the latest action");
		}
		const undoRemove = table.command(stToken, {
			type: "undo",
			payload: { seq: pendingRemove.action.seq },
			clientMessageId: "r-undo-remove",
		});
		const pendingAssign = table.pendingUndo(wren.token);
		if (
			!pendingAssign.ok ||
			!pendingAssign.action ||
			pendingAssign.action.type !== "character.assign"
		) {
			throw new Error("expected the assign to be the latest action");
		}
		const undoAssign = table.command(wren.token, {
			type: "undo",
			payload: { seq: pendingAssign.action.seq },
			clientMessageId: "w-undo-assign",
		});
		const pendingAdd = table.pendingUndo(stToken);
		if (
			!pendingAdd.ok ||
			!pendingAdd.action ||
			pendingAdd.action.type !== "seat.add"
		) {
			throw new Error("expected the add to be the latest action");
		}
		const undoAdd = table.command(wren.token, {
			type: "undo",
			payload: { seq: pendingAdd.action.seq },
			clientMessageId: "w-undo-add",
		});

		for (const result of [
			add,
			assign,
			remove,
			undoRemove,
			undoAssign,
			undoAdd,
		]) {
			expect(result.ok).toBe(true);
		}
		expect(table.publicState().seatCount).toBe(6);
		expect(table.viewFor(stToken)).toEqual(table.viewFor(wren.token));
		expect(
			table
				.viewFor(stToken)
				?.seats.find((seat) => seat.seatNumber === 7),
		).toBeUndefined();
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"seat.add",
			"character.assign",
			"seat.remove",
			"undo",
			"undo",
			"undo",
		]);
		expect(events.map((event) => event.payload.actorName)).toEqual([
			"Wren",
			"Rae",
			"Wren",
			"Rae",
			"Wren",
			"Wren",
		]);
		expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(events[3].payload).toMatchObject({ revertsSeq: 2 });
		expect(events[4].payload).toMatchObject({ revertsSeq: 1 });
		expect(events[5].payload).toMatchObject({ revertsSeq: 0 });
	});

	it("applies a repeated clientMessageId once", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ dataDir });
		const wren = joinSecondStoryteller(table);

		const first = table.command(stToken, {
			type: "seat.add",
			payload: {},
			clientMessageId: "retry-1",
		});
		const duplicate = table.command(stToken, {
			type: "seat.add",
			payload: {},
			clientMessageId: "retry-1",
		});
		expect(first.ok).toBe(true);
		expect(duplicate).toMatchObject({ ok: true });
		expect(table.publicState().seatCount).toBe(7);

		// The same id from another storyteller is a different client message.
		const otherStoryteller = table.command(wren.token, {
			type: "seat.add",
			payload: {},
			clientMessageId: "retry-1",
		});
		expect(otherStoryteller.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(8);

		const next = table.command(stToken, {
			type: "seat.add",
			payload: {},
			clientMessageId: "retry-2",
		});
		expect(next.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(9);
		table.close();

		const events = storedEvents(dataDir);
		expect(events.filter((event) => event.type === "seat.add")).toHaveLength(
			3,
		);
	});
});
