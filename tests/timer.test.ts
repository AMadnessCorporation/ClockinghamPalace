import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";

const T0 = Date.parse("2026-01-01T12:00:00.000Z");

type StoredEvent = {
	gameId: string;
	seq: number;
	timestamp: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type TestTimer = {
	title?: string;
	durationMs: number;
	startedAt: number;
	endsAt: number | null;
	remainingMs: number;
	status: "running" | "paused" | "finished";
	sound: boolean;
	pauseDuringNominations: boolean;
};

type TimerTableView = { timer?: TestTimer };

type TimerTable = Table & {
	setTimerHold?: (held: boolean) => void;
	stopTimers?: (cancelledBy?: string) => void;
};

const tempDirs: string[] = [];

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-timer-"));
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

function setup(dataDir: string) {
	const table = createTable({
		name: "Thornfield",
		seatCount: 6,
		dataDir,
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

function timerOf(table: Table, token: string): TestTimer | undefined {
	const view = table.viewFor(token) as unknown as TimerTableView | null;
	return view?.timer ?? undefined;
}

function useClock(start = T0): void {
	vi.useFakeTimers();
	vi.setSystemTime(start);
}

describe("M1d.5 storyteller timer", () => {
	it("registers timer.start and timer.cancel as storyteller commands and rejects players and spectators", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup(dataDir);

		const commands = listCommands();
		expect(commands).toContainEqual({
			type: "timer.start",
			role: "storyteller",
		});
		expect(commands).toContainEqual({
			type: "timer.cancel",
			role: "storyteller",
		});

		for (const token of [playerToken, spectatorToken]) {
			expect(
				table.command(token, {
					type: "timer.start",
					payload: { durationSeconds: 300 },
					clientMessageId: "forbidden-start",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				table.command(token, {
					type: "timer.cancel",
					payload: {},
					clientMessageId: "forbidden-cancel",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}
		expect(timerOf(table, stToken)).toBeUndefined();
		table.close();
		expect(storedEvents(dataDir)).toEqual([]);
	});

	it("starts a host-run countdown with an optional title, sound and server timestamps, shown on every screen", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } =
			setup(dataDir);

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: {
					durationSeconds: 300,
					title: "  Discussion  ",
					sound: true,
				},
				clientMessageId: "start-1",
			}),
		).toMatchObject({ ok: true });

		const storytellerTimer = timerOf(table, stToken);
		expect(storytellerTimer).toMatchObject({
			title: "Discussion",
			durationMs: 300_000,
			startedAt: T0,
			endsAt: T0 + 300_000,
			remainingMs: 300_000,
			status: "running",
			sound: true,
			pauseDuringNominations: true,
		});
		expect(timerOf(table, playerToken)).toEqual(storytellerTimer);
		expect(timerOf(table, spectatorToken)).toEqual(storytellerTimer);

		vi.setSystemTime(T0 + 30_000);
		expect(timerOf(table, playerToken)).toMatchObject({
			remainingMs: 270_000,
			status: "running",
		});

		// A title is optional, sound and pause-on-votes default on, and a new timer replaces the old one.
		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 60 },
				clientMessageId: "start-2",
			}),
		).toMatchObject({ ok: true });
		const replaced = timerOf(table, stToken);
		expect(replaced).toMatchObject({
			durationMs: 60_000,
			startedAt: T0 + 30_000,
			endsAt: T0 + 90_000,
			remainingMs: 60_000,
			status: "running",
			sound: true,
			pauseDuringNominations: true,
		});
		expect(replaced?.title).toBeUndefined();
		table.close();

		const timerEvents = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("timer."),
		);
		expect(timerEvents.map((event) => event.type)).toEqual([
			"timer.start",
			"timer.start",
		]);
		expect(timerEvents[0]).toMatchObject({
			timestamp: T0,
			audience: ["all"],
		});
		expect(timerEvents[0].payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			title: "Discussion",
			durationMs: 300_000,
			startedAt: T0,
			endsAt: T0 + 300_000,
			sound: true,
			pauseDuringNominations: true,
		});
		expect(timerEvents[1].payload).toMatchObject({
			durationMs: 60_000,
			startedAt: T0 + 30_000,
			endsAt: T0 + 90_000,
		});
	});

	it("allows up to 60 minutes and rejects longer or invalid lengths", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken } = setup(dataDir);

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 3600 },
				clientMessageId: "max-length",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, stToken)).toMatchObject({
			durationMs: 3_600_000,
			endsAt: T0 + 3_600_000,
			remainingMs: 3_600_000,
		});

		const invalidPayloads: Array<[string, Record<string, unknown>]> = [
			["sixty-one minutes", { durationSeconds: 3601 }],
			["zero", { durationSeconds: 0 }],
			["negative", { durationSeconds: -30 }],
			["fractional seconds", { durationSeconds: 1.5 }],
			["string length", { durationSeconds: "300" }],
			["missing length", {}],
			["bad title", { durationSeconds: 60, title: 42 }],
		];
		for (const [label, payload] of invalidPayloads) {
			expect(
				table.command(stToken, {
					type: "timer.start",
					payload,
					clientMessageId: `bad-${label}`,
				}),
				label,
			).toMatchObject({ ok: false, code: "INVALID_TIMER" });
		}
		expect(timerOf(table, stToken)).toMatchObject({
			durationMs: 3_600_000,
			endsAt: T0 + 3_600_000,
		});
		table.close();
		expect(
			storedEvents(dataDir).filter((event) => event.type === "timer.start"),
		).toHaveLength(1);
	});

	it("reaches zero and reports finished from the server timestamp, carrying the sound flag", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup(dataDir);

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 60, sound: true },
				clientMessageId: "one-minute",
			}),
		).toMatchObject({ ok: true });

		vi.setSystemTime(T0 + 59_999);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "running",
			remainingMs: 1,
		});

		vi.setSystemTime(T0 + 60_000);
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(timerOf(table, token)).toMatchObject({
				status: "finished",
				remainingMs: 0,
				endsAt: T0 + 60_000,
				sound: true,
			});
		}

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 30, sound: false },
				clientMessageId: "silent",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, stToken)).toMatchObject({
			status: "running",
			sound: false,
			endsAt: T0 + 90_000,
		});
		vi.setSystemTime(T0 + 90_000);
		expect(timerOf(table, stToken)).toMatchObject({
			status: "finished",
			remainingMs: 0,
			sound: false,
		});
		table.close();
	});

	it("pauses during nominations and votes by default, resumes where it stopped, and keeps running when the option is off", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, playerToken } = setup(dataDir);
		const timerTable = table as TimerTable;

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 300 },
				clientMessageId: "start",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, stToken)?.pauseDuringNominations).toBe(true);

		vi.setSystemTime(T0 + 40_000);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "running",
			remainingMs: 260_000,
		});

		timerTable.setTimerHold?.(true);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "paused",
			remainingMs: 260_000,
		});
		vi.setSystemTime(T0 + 70_000);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "paused",
			remainingMs: 260_000,
		});

		timerTable.setTimerHold?.(false);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "running",
			remainingMs: 260_000,
			endsAt: T0 + 70_000 + 260_000,
		});
		vi.setSystemTime(T0 + 130_000);
		expect(timerOf(table, playerToken)).toMatchObject({
			status: "running",
			remainingMs: 200_000,
		});

		// A timer started while a nomination or vote is open starts paused.
		timerTable.setTimerHold?.(true);
		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 120 },
				clientMessageId: "start-while-held",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, stToken)).toMatchObject({
			status: "paused",
			remainingMs: 120_000,
		});
		vi.setSystemTime(T0 + 160_000);
		expect(timerOf(table, stToken)).toMatchObject({
			status: "paused",
			remainingMs: 120_000,
		});
		timerTable.setTimerHold?.(false);
		expect(timerOf(table, stToken)).toMatchObject({
			status: "running",
			endsAt: T0 + 160_000 + 120_000,
		});

		// With the option off the timer keeps counting while nominations or votes run.
		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 300, pauseDuringNominations: false },
				clientMessageId: "start-no-pause",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, stToken)).toMatchObject({
			pauseDuringNominations: false,
			status: "running",
		});
		timerTable.setTimerHold?.(true);
		expect(timerOf(table, stToken)).toMatchObject({ status: "running" });
		vi.setSystemTime(T0 + 190_000);
		expect(timerOf(table, stToken)).toMatchObject({
			status: "running",
			remainingMs: 270_000,
		});
		timerTable.setTimerHold?.(false);
		expect(timerOf(table, stToken)).toMatchObject({
			status: "running",
			remainingMs: 270_000,
		});
		table.close();

		const holds = storedEvents(dataDir).filter(
			(event) => event.type === "timer.hold",
		);
		expect(holds.map((event) => event.payload.held)).toEqual([
			true,
			false,
			true,
			false,
			true,
			false,
		]);
	});

	it("survives reload and host transfer, resuming from the server timestamps in the event log", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } =
			setup(dataDir);

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 300, title: "Discussion" },
				clientMessageId: "start",
			}),
		).toMatchObject({ ok: true });
		table.close();

		// A host transfer hands the new host the table record and event log.
		const transferredDir = tempDataDir();
		cpSync(dataDir, transferredDir, { recursive: true });
		vi.setSystemTime(T0 + 75_000);
		const transferred = createTable({ dataDir: transferredDir });
		try {
			expect(timerOf(transferred, playerToken)).toMatchObject({
				title: "Discussion",
				durationMs: 300_000,
				startedAt: T0,
				endsAt: T0 + 300_000,
				remainingMs: 225_000,
				status: "running",
			});
			expect(timerOf(transferred, spectatorToken)).toEqual(
				timerOf(transferred, stToken),
			);

			// A hold also survives a reload of that host.
			(transferred as TimerTable).setTimerHold?.(true);
			expect(timerOf(transferred, stToken)).toMatchObject({
				status: "paused",
				remainingMs: 225_000,
			});
			transferred.close();
			vi.setSystemTime(T0 + 95_000);
			const reloaded = createTable({ dataDir: transferredDir });
			try {
				expect(timerOf(reloaded, stToken)).toMatchObject({
					title: "Discussion",
					status: "paused",
					remainingMs: 225_000,
				});
				(reloaded as TimerTable).setTimerHold?.(false);
				expect(timerOf(reloaded, playerToken)).toMatchObject({
					status: "running",
					remainingMs: 225_000,
					endsAt: T0 + 95_000 + 225_000,
				});
				vi.setSystemTime(T0 + 115_000);
				expect(timerOf(reloaded, playerToken)).toMatchObject({
					status: "running",
					remainingMs: 205_000,
				});
			} finally {
				reloaded.close();
			}
		} finally {
			transferred.close();
		}

		const events = storedEvents(transferredDir);
		const startEvent = events.find((event) => event.type === "timer.start");
		expect(startEvent?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			startedAt: T0,
			endsAt: T0 + 300_000,
		});
	});

	it("cancels the timer through the command list and the grimoire reveal stop path", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } =
			setup(dataDir);

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 300, title: "Discussion" },
				clientMessageId: "start-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "timer.cancel",
				payload: {},
				clientMessageId: "cancel-1",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(timerOf(table, token)).toBeUndefined();
		}

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 600 },
				clientMessageId: "start-2",
			}),
		).toMatchObject({ ok: true });
		// M1e.2's grimoire reveal calls this when the reveal finishes and timers stop.
		(table as TimerTable).stopTimers?.("grimoire-reveal");
		expect(timerOf(table, stToken)).toBeUndefined();
		expect(timerOf(table, playerToken)).toBeUndefined();
		vi.setSystemTime(T0 + 30_000);
		expect(timerOf(table, stToken)).toBeUndefined();
		table.close();

		const timerEvents = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("timer."),
		);
		expect(timerEvents.map((event) => event.type)).toEqual([
			"timer.start",
			"timer.cancel",
			"timer.start",
			"timer.cancel",
		]);
		expect(timerEvents[1].payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
		});
		expect(timerEvents[3].payload).toMatchObject({
			cancelledBy: "grimoire-reveal",
		});

		const reopened = createTable({ dataDir });
		try {
			expect(timerOf(reopened, stToken)).toBeUndefined();
		} finally {
			reopened.close();
		}
	});
});
