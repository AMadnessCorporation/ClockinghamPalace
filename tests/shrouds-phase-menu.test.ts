import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

const CLAIRVOYANT = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
} as const;

type TestReminder = {
	id: string;
	kind: string;
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

type TestSeat = {
	seatNumber: number;
	character?: { id: string; name: string; type: string };
	reminders?: TestReminder[];
	shrouded?: boolean;
	alignment?: string | null;
};

type TestView = {
	tableId: string;
	gameId: string;
	phase?: string;
	seats: TestSeat[];
	participants: Array<{
		name: string;
		role: string;
		seatNumber: number | null;
	}>;
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

const NEW_COMMANDS = [
	"phase.set",
	"shroud.set",
	"alignment.set",
	"seat.unseat",
	"seat.kick",
	"seat.empty",
] as const;

const tempDirs: string[] = [];

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-shrouds-"));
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

function setup(options: { seatCount?: number; dataDir: string }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: options.seatCount ?? 5,
		dataDir: options.dataDir,
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	const player = table.join({ name: "Ines", role: "player" });
	const secondPlayer = table.join({ name: "Teo", role: "player" });
	const spectator = table.join({ name: "Sora", role: "player" });
	if (
		!storyteller.ok ||
		!player.ok ||
		!secondPlayer.ok ||
		!spectator.ok
	) {
		throw new Error("join failed");
	}
	expect(
		table.command(player.token, {
			type: "seat.claim",
			payload: { seatNumber: 1 },
			clientMessageId: "claim-seat-1",
		}),
	).toMatchObject({ ok: true });
	expect(
		table.command(secondPlayer.token, {
			type: "seat.claim",
			payload: { seatNumber: 3 },
			clientMessageId: "claim-seat-3",
		}),
	).toMatchObject({ ok: true });
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		playerToken: player.token,
		secondPlayerToken: secondPlayer.token,
		spectatorToken: spectator.token,
	};
}

function viewOf(table: Table, token: string): TestView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as TestView;
}

function seatOf(
	table: Table,
	token: string,
	seatNumber: number,
): TestSeat | undefined {
	return viewOf(table, token).seats.find(
		(seat) => seat.seatNumber === seatNumber,
	);
}

function latestAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

describe("M1a.5 shrouds, phase and seat menu: command list and state", () => {
	it("registers phase, shroud, alignment and seat-menu commands as storyteller commands", () => {
		const commands = listCommands();
		for (const type of NEW_COMMANDS) {
			expect(commands).toContainEqual({ type, role: "storyteller" });
		}
	});

	it("starts in day and switches phase through the command list, logging and undoing it", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } = setup({
			dataDir,
		});

		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(viewOf(table, token).phase).toBe("day");
		}

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night-1",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(viewOf(table, token).phase).toBe("night");
		}

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "dusk" },
				clientMessageId: "bad-phase",
			}),
		).toMatchObject({ ok: false, code: "INVALID_PHASE" });
		expect(
			table.command(playerToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "player-phase",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "day-1",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).phase).toBe("day");

		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("phase.set");
		expect(pending.description).not.toMatch(/kill|execute|cause/i);
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: pending.seq },
				clientMessageId: "undo-phase",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).phase).toBe("night");
		expect(viewOf(table, playerToken).phase).toBe("night");
		table.close();

		const events = storedEvents(dataDir).filter(
			(event) => event.type === "phase.set",
		);
		expect(events.map((event) => event.payload.phase)).toEqual([
			"night",
			"day",
		]);
		for (const event of events) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
	});

	it("shows a day shroud to every viewer at once and toggles it off", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			dataDir,
		});

		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: true },
				clientMessageId: "shroud-on",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(seatOf(table, token, 1)?.shrouded).toBe(true);
		}
		// Players still receive no token or reminder data.
		expect(seatOf(table, playerToken, 1)?.character).toBeUndefined();
		expect(seatOf(table, spectatorToken, 1)?.reminders).toBeUndefined();

		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: false },
				clientMessageId: "shroud-off",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(seatOf(table, token, 1)?.shrouded ?? false).toBe(false);
		}

		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 99, shrouded: true },
				clientMessageId: "bad-seat",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: "yes" },
				clientMessageId: "bad-shroud",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SHROUD" });

		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("shroud.set");
		expect(pending.description).not.toMatch(/kill|execute|cause/i);
		table.close();

		const events = storedEvents(dataDir).filter(
			(event) => event.type === "shroud.set",
		);
		expect(events.map((event) => event.payload)).toMatchObject([
			{ seatNumber: 1, shrouded: true },
			{ seatNumber: 1, shrouded: false },
		]);
		for (const event of events) {
			expect(JSON.stringify(event.payload)).not.toMatch(
				/cause|kill|execute/i,
			);
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
	});

	it("hides a night shroud from players until dawn, or until published from the menu", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			dataDir,
		});

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: true },
				clientMessageId: "night-shroud",
			}),
		).toMatchObject({ ok: true });

		expect(seatOf(table, stToken, 1)?.shrouded).toBe(true);
		expect(seatOf(table, playerToken, 1)?.shrouded ?? false).toBe(false);
		expect(seatOf(table, spectatorToken, 1)?.shrouded ?? false).toBe(false);
		expect(JSON.stringify(viewOf(table, playerToken))).not.toContain(
			"shrouded",
		);

		// Dawn publishes the night shroud to everyone.
		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "dawn",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(seatOf(table, token, 1)?.shrouded).toBe(true);
		}

		// A night revive stays hidden from players until the next dawn.
		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night-2",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: false },
				clientMessageId: "night-revive",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.shrouded ?? false).toBe(false);
		expect(seatOf(table, playerToken, 1)?.shrouded).toBe(true);

		// Publishing earlier from the seat menu reveals at night at once.
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 2, shrouded: true, publish: true },
				clientMessageId: "menu-shroud",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, playerToken).phase).toBe("night");
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(seatOf(table, token, 2)?.shrouded).toBe(true);
		}

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "dawn-2",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, playerToken, 1)?.shrouded ?? false).toBe(false);
		expect(seatOf(table, playerToken, 2)?.shrouded).toBe(true);
		table.close();
	});

	it("changes a seat's alignment privately for storytellers", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			dataDir,
		});

		expect(
			table.command(stToken, {
				type: "alignment.set",
				payload: { seatNumber: 1, alignment: "evil" },
				clientMessageId: "align-evil",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.alignment).toBe("evil");
		expect(seatOf(table, playerToken, 1)?.alignment).toBeUndefined();
		expect(seatOf(table, spectatorToken, 1)?.alignment).toBeUndefined();
		expect(JSON.stringify(viewOf(table, playerToken))).not.toContain(
			"alignment",
		);

		expect(
			table.command(stToken, {
				type: "alignment.set",
				payload: { seatNumber: 1, alignment: null },
				clientMessageId: "align-clear",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.alignment ?? null).toBeNull();

		expect(
			table.command(stToken, {
				type: "alignment.set",
				payload: { seatNumber: 1, alignment: "green" },
				clientMessageId: "align-bad",
			}),
		).toMatchObject({ ok: false, code: "INVALID_ALIGNMENT" });
		expect(
			table.command(stToken, {
				type: "alignment.set",
				payload: { seatNumber: 99, alignment: "good" },
				clientMessageId: "align-bad-seat",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		table.close();
	});

	it("unseats and empties seats through the command list", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			playerToken,
			secondPlayerToken,
		} = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "character.assign",
				payload: { seatNumber: 1, character: CLAIRVOYANT },
				clientMessageId: "assign-seat-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "reminder.add",
				payload: {
					seatNumber: 1,
					reminder: { kind: "custom", text: "Checked" },
				},
				clientMessageId: "remind-seat-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: true },
				clientMessageId: "shroud-seat-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "alignment.set",
				payload: { seatNumber: 1, alignment: "good" },
				clientMessageId: "align-seat-1",
			}),
		).toMatchObject({ ok: true });

		expect(
			table.command(stToken, {
				type: "seat.unseat",
				payload: { seatNumber: 3 },
				clientMessageId: "unseat-teo",
			}),
		).toMatchObject({ ok: true });
		expect(
			table
				.viewFor(stToken)
				?.participants.find((person) => person.name === "Teo"),
		).toMatchObject({ role: "spectator", seatNumber: null });
		expect(
			table.publicState().participants.some((person) => person.name === "Teo"),
		).toBe(false);

		expect(
			table.command(stToken, {
				type: "seat.empty",
				payload: { seatNumber: 1 },
				clientMessageId: "empty-seat-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table
				.viewFor(stToken)
				?.participants.find((person) => person.name === "Ines"),
		).toMatchObject({ role: "spectator", seatNumber: null });
		expect(
			table.publicState().participants.some((person) => person.name === "Ines"),
		).toBe(false);
		const emptied = seatOf(table, stToken, 1);
		expect(emptied?.character).toBeUndefined();
		expect(emptied?.reminders).toBeUndefined();
		expect(emptied?.shrouded ?? false).toBe(false);
		expect(emptied?.alignment ?? null).toBeNull();
		expect(viewOf(table, playerToken).seats).toHaveLength(5);
		expect(viewOf(table, secondPlayerToken).seats).toHaveLength(5);

		expect(
			table.command(stToken, {
				type: "seat.unseat",
				payload: { seatNumber: 99 },
				clientMessageId: "unseat-bad",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			table.command(stToken, {
				type: "seat.empty",
				payload: { seatNumber: 99 },
				clientMessageId: "empty-bad",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		table.close();
	});

	it("kicks a player and blocks their name from rejoining for 10 minutes", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
		const dataDir = tempDataDir();
		const { table, stToken, playerToken } = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "seat.kick",
				payload: { seatNumber: 1 },
				clientMessageId: "kick-ines",
			}),
		).toMatchObject({ ok: true });
		expect(table.viewFor(playerToken)).toBeNull();
		expect(table.verifySession(playerToken)).toBeNull();
		expect(
			table.publicState().participants.map((person) => person.name),
		).not.toContain("Ines");

		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("seat.kick");
		expect(pending.description).not.toMatch(/kill|execute|cause/i);

		expect(table.join({ name: "ines", role: "player" })).toMatchObject({
			ok: false,
			code: "KICKED",
		});
		expect(
			table.command(stToken, {
				type: "seat.kick",
				payload: { seatNumber: 99 },
				clientMessageId: "kick-bad",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		table.close();

		const reopened = createTable({ dataDir });
		try {
			expect(reopened.join({ name: "Ines", role: "player" })).toMatchObject(
				{ ok: false, code: "KICKED" },
			);
			vi.setSystemTime(new Date("2026-01-01T12:09:59Z"));
			expect(reopened.join({ name: "Ines", role: "player" })).toMatchObject(
				{ ok: false, code: "KICKED" },
			);
			vi.setSystemTime(new Date("2026-01-01T12:10:00Z"));
			const rejoined = reopened.join({ name: "Ines", role: "player" });
			expect(rejoined).toMatchObject({ ok: true });
			if (rejoined.ok) {
				expect(reopened.viewFor(rejoined.token)).not.toBeNull();
			}
			expect(reopened.viewFor(playerToken)).toBeNull();
		} finally {
			reopened.close();
		}
	});

	it("undos a kick by restoring the player and their seat", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken } = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "seat.kick",
				payload: { seatNumber: 1 },
				clientMessageId: "kick-ines",
			}),
		).toMatchObject({ ok: true });
		const kicked = latestAction(table, stToken);
		expect(kicked.type).toBe("seat.kick");
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: kicked.seq },
				clientMessageId: "undo-kick",
			}),
		).toMatchObject({ ok: true });

		expect(
			table.publicState().participants.find(
				(person) => person.name === "Ines",
			)?.seatNumber,
		).toBe(1);
		expect(viewOf(table, playerToken)).not.toBeNull();
		expect(table.join({ name: "Ines", role: "player" })).toMatchObject({
			ok: false,
			code: "NAME_TAKEN",
		});
		const beforeCloseStoryteller = viewOf(table, stToken);
		const beforeClosePlayer = viewOf(table, playerToken);
		table.close();

		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(viewOf(reopened, stToken))).toEqual(beforeCloseStoryteller);
			expect(withoutDisconnectMarks(viewOf(reopened, playerToken))).toEqual(beforeClosePlayer);
		} finally {
			reopened.close();
		}
	});

	it("logs every new action and rebuilds the same board from the log", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } = setup({
			dataDir,
		});

		const commands: Array<{
			type: string;
			payload: Record<string, unknown>;
			clientMessageId: string;
		}> = [
			{
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "log-phase",
			},
			{
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: true, publish: true },
				clientMessageId: "log-shroud",
			},
			{
				type: "alignment.set",
				payload: { seatNumber: 1, alignment: "evil" },
				clientMessageId: "log-alignment",
			},
			{
				type: "character.assign",
				payload: { seatNumber: 1, character: CLAIRVOYANT },
				clientMessageId: "log-character",
			},
			{
				type: "reminder.add",
				payload: {
					seatNumber: 1,
					reminder: { kind: "custom", text: "Checked" },
				},
				clientMessageId: "log-reminder",
			},
			{
				type: "seat.unseat",
				payload: { seatNumber: 3 },
				clientMessageId: "log-unseat",
			},
			{
				type: "seat.empty",
				payload: { seatNumber: 1 },
				clientMessageId: "log-empty",
			},
		];
		for (const entry of commands) {
			expect(table.command(stToken, entry), entry.type).toMatchObject({
				ok: true,
			});
		}

		const beforeSt = viewOf(table, stToken);
		const beforePlayer = viewOf(table, playerToken);
		const beforeSpectator = viewOf(table, spectatorToken);
		const beforePublic = table.publicState();
		table.close();

		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(viewOf(reopened, stToken))).toEqual(beforeSt);
			expect(withoutDisconnectMarks(viewOf(reopened, playerToken))).toEqual(beforePlayer);
			expect(withoutDisconnectMarks(viewOf(reopened, spectatorToken))).toEqual(beforeSpectator);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(beforePublic);

			const latest = latestAction(reopened, stToken);
			expect(latest.type).toBe("seat.empty");
			expect(
				reopened.command(stToken, {
					type: "undo",
					payload: { seq: latest.seq },
					clientMessageId: "undo-empty",
				}),
			).toMatchObject({ ok: true });
			const restored = seatOf(reopened, stToken, 1);
			expect(restored?.character).toMatchObject({ id: "clairvoyant" });
			expect(restored?.reminders).toMatchObject([{ text: "Checked" }]);
			expect(restored?.shrouded).toBe(true);
			expect(restored?.alignment).toBe("evil");
			expect(
				withoutDisconnectMarks(reopened.publicState()).participants.find(
					(person) => person.name === "Ines",
				)?.seatNumber,
			).toBe(1);
		} finally {
			reopened.close();
		}

		const events = storedEvents(dataDir).filter(
			(event) => event.type !== "seat.claim" && event.type !== "undo",
		);
		expect(events.map((event) => event.type)).toEqual(
			commands.map((entry) => entry.type),
		);
		for (const event of events) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
		const shroudEvent = events.find(
			(event) => event.type === "shroud.set",
		);
		expect(JSON.stringify(shroudEvent?.payload)).not.toMatch(
			/cause|kill|execute/i,
		);
	});
});
