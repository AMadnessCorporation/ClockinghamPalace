import {
	cpSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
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

type PointingPoint = {
	seatNumber: number;
	targetSeat: number;
};

type PointingCountdown = {
	durationMs: number;
	startedAt: number;
	endsAt: number;
	remainingMs: number;
	seconds: number;
	status: "running" | "frozen";
};

type PointingView = {
	eligibleSeats: number[];
	points: PointingPoint[];
	currentSelection: number[];
	startedBy: string;
	countdown?: PointingCountdown;
	chosenSeats?: number[];
};

type AnyView = {
	pointing?: PointingView;
	[key: string]: unknown;
};

type TimerTableView = {
	timer?: {
		status: string;
		remainingMs: number;
		endsAt: number | null;
	};
};

type HoldingTable = Table & {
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
	const dir = mkdtempSync(join(tmpdir(), "clockingham-pointing-"));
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

function setup(options: {
	dataDir: string;
	seatCount?: number;
	players?: Array<[string, number | null]>;
}) {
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
	const spectator = table.join({ name: "Sora", role: "spectator" });
	if (!storyteller.ok || !spectator.ok) throw new Error("join failed");
	const playerRows = options.players ?? [
		["Ines", 1],
		["Priya", 2],
		["Teo", 3],
		["Bram", 4],
		["Juno", 5],
	];
	const tokens: Record<string, string> = {};
	for (const [name, seatNumber] of playerRows) {
		const joined = table.join({ name, role: "player" });
		if (!joined.ok) throw new Error("join failed");
		tokens[name] = joined.token;
		if (seatNumber !== null) {
			const claimed = table.command(joined.token, {
				type: "seat.claim",
				payload: { seatNumber },
				clientMessageId: `claim-${name}`,
			});
			if (!claimed.ok) throw new Error("claim failed");
		}
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		spectatorToken: spectator.token,
		token: (name: string) => {
			const token = tokens[name];
			if (!token) throw new Error(`unknown player ${name}`);
			return token;
		},
	};
}

function pointingOf(table: Table, token: string): PointingView | undefined {
	const view = table.viewFor(token) as unknown as AnyView | null;
	return view?.pointing;
}

function timerOf(table: Table, token: string) {
	const view = table.viewFor(token) as unknown as TimerTableView | null;
	return view?.timer;
}

function useClock(start = T0): void {
	vi.useFakeTimers();
	vi.setSystemTime(start);
}

function openPointing(
	table: Table,
	token: string,
	payload: Record<string, unknown> = {},
	clientMessageId = "pointing-open",
) {
	return table.command(token, {
		type: "pointing.open",
		payload,
		clientMessageId,
	});
}

function pointAt(
	table: Table,
	token: string,
	targetSeat: number,
	clientMessageId = `point-${targetSeat}`,
) {
	return table.command(token, {
		type: "pointing.point",
		payload: { targetSeat },
		clientMessageId,
	});
}

function withdraw(
	table: Table,
	token: string,
	clientMessageId = "withdraw",
) {
	return table.command(token, {
		type: "pointing.withdraw",
		payload: {},
		clientMessageId,
	});
}

function startPointingCountdown(
	table: Table,
	token: string,
	payload: Record<string, unknown> = {},
	clientMessageId = "pointing-countdown",
) {
	return table.command(token, {
		type: "pointing.countdown",
		payload,
		clientMessageId,
	});
}

function closePointing(
	table: Table,
	token: string,
	clientMessageId = "pointing-close",
) {
	return table.command(token, {
		type: "pointing.close",
		payload: {},
		clientMessageId,
	});
}

describe("M1e.1 pointing countdown", () => {
	it("marks the seed pack Hero with the pointing flag", () => {
		const dir = join(
			import.meta.dirname,
			"..",
			"packs",
			"issues-arising",
			"characters",
		);
		const characters = readdirSync(dir)
			.filter((file) => file.endsWith(".json"))
			.map(
				(file) =>
					JSON.parse(readFileSync(join(dir, file), "utf8")) as {
						id: string;
						flags?: unknown;
					},
			);
		const pointing = characters.filter(
			(character) =>
				Array.isArray(character.flags) &&
				character.flags.includes("pointing"),
		);
		expect(pointing.map((character) => character.id)).toEqual(["hero"]);
	});

	it("registers pointing commands with their roles and rejects forbidden callers", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, token } = setup({ dataDir });

		const commands = listCommands();
		for (const type of [
			"pointing.open",
			"pointing.eligible",
			"pointing.countdown",
			"pointing.close",
		]) {
			expect(commands).toContainEqual({ type, role: "storyteller" });
		}
		for (const type of ["pointing.point", "pointing.withdraw"]) {
			expect(commands).toContainEqual({ type, role: "player" });
		}

		for (const caller of [token("Ines"), spectatorToken]) {
			for (const [type, payload] of [
				["pointing.open", {}],
				["pointing.eligible", { eligibleSeats: [1] }],
				["pointing.countdown", {}],
				["pointing.close", {}],
			] as const) {
				expect(
					table.command(caller, {
						type,
						payload,
						clientMessageId: `forbidden-${type}`,
					}),
					`${type} must be storyteller-only`,
				).toMatchObject({ ok: false, code: "FORBIDDEN" });
			}
		}
		for (const caller of [stToken, spectatorToken]) {
			expect(
				table.command(caller, {
					type: "pointing.point",
					payload: { targetSeat: 2 },
					clientMessageId: "forbidden-point",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				table.command(caller, {
					type: "pointing.withdraw",
					payload: {},
					clientMessageId: "forbidden-withdraw",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}
		expect(pointingOf(table, stToken)).toBeUndefined();
		expect(
			pointAt(table, token("Ines"), 2, "point-before-open"),
		).toMatchObject({ ok: false, code: "NO_POINTING" });
		table.close();
		expect(
			storedEvents(dataDir).filter((event) =>
				event.type.startsWith("pointing."),
			),
		).toEqual([]);
	});

	it("opens for everyone with every seated seat eligible by default or narrowed seats, and rejects invalid eligibility", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, spectatorToken, token } = setup({
			dataDir,
			seatCount: 6,
			players: [
				["Ines", 1],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
			],
		});

		expect(openPointing(table, stToken, {}, "open-default")).toMatchObject({
			ok: true,
		});
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			const pointing = pointingOf(table, viewer);
			expect(pointing).toMatchObject({
				eligibleSeats: [1, 3, 4, 5],
				points: [],
				currentSelection: [],
				startedBy: "Rae",
			});
			expect(pointing?.countdown).toBeUndefined();
			expect(pointing?.chosenSeats).toBeUndefined();
		}

		expect(closePointing(table, stToken, "close-1")).toMatchObject({
			ok: true,
		});
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toBeUndefined();
		}

		expect(
			openPointing(table, stToken, { eligibleSeats: [5, 1] }, "open-subset"),
		).toMatchObject({ ok: true });
		expect(pointingOf(table, stToken)?.eligibleSeats).toEqual([1, 5]);

		const invalidEligibility: Array<[string, Record<string, unknown>]> = [
			["empty seat", { eligibleSeats: [2] }],
			["out of range", { eligibleSeats: [9] }],
			["duplicate", { eligibleSeats: [1, 1] }],
			["strings", { eligibleSeats: ["1"] }],
			["empty list", { eligibleSeats: [] }],
			["not a list", { eligibleSeats: "all" }],
		];
		for (const [label, payload] of invalidEligibility) {
			expect(
				openPointing(table, stToken, payload, `bad-open-${label}`),
				label,
			).toMatchObject({ ok: false, code: "INVALID_POINTING" });
			expect(
				table.command(stToken, {
					type: "pointing.eligible",
					payload,
					clientMessageId: `bad-eligible-${label}`,
				}),
				label,
			).toMatchObject({ ok: false, code: "INVALID_POINTING" });
		}
		expect(pointingOf(table, stToken)?.eligibleSeats).toEqual([1, 5]);

		expect(
			table.command(stToken, {
				type: "pointing.eligible",
				payload: { eligibleSeats: [4, 3] },
				clientMessageId: "eligible-1",
			}),
		).toMatchObject({ ok: true });
		expect(pointingOf(table, stToken)?.eligibleSeats).toEqual([3, 4]);

		expect(closePointing(table, stToken, "close-2")).toMatchObject({
			ok: true,
		});
		expect(
			table.command(stToken, {
				type: "pointing.eligible",
				payload: { eligibleSeats: [1] },
				clientMessageId: "eligible-closed",
			}),
		).toMatchObject({ ok: false, code: "NO_POINTING" });
		expect(closePointing(table, stToken, "close-closed")).toMatchObject({
			ok: false,
			code: "NO_POINTING",
		});
		table.close();

		const events = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("pointing."),
		);
		expect(events.map((event) => event.type)).toEqual([
			"pointing.open",
			"pointing.close",
			"pointing.open",
			"pointing.eligible",
			"pointing.close",
		]);
		for (const event of events) {
			expect(event.audience).toEqual(["all"]);
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
		}
		expect(events[0].payload).toMatchObject({
			eligibleSeats: [1, 3, 4, 5],
		});
		expect(events[2].payload).toMatchObject({ eligibleSeats: [1, 5] });
		expect(events[3].payload).toMatchObject({ eligibleSeats: [3, 4] });
	});

	it("lets eligible seats point, change and withdraw, keeps Current selection as leader or tied leaders, and rejects ineligible seats and invalid targets", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, token } = setup({
			dataDir,
			seatCount: 6,
			players: [
				["Ines", 1],
				["Priya", 2],
				["Teo", 3],
				["Bram", 4],
				["Juno", 5],
				["Nico", null],
			],
		});

		expect(openPointing(table, stToken, {}, "open")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Ines"), 3, "ines-3")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [{ seatNumber: 1, targetSeat: 3 }],
			currentSelection: [3],
		});

		expect(pointAt(table, token("Priya"), 3, "priya-3")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 1, targetSeat: 3 },
				{ seatNumber: 2, targetSeat: 3 },
			],
			currentSelection: [3],
		});
		const publicView = pointingOf(table, stToken);
		for (const viewer of [token("Ines"), token("Bram"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toEqual(publicView);
		}

		// Changing a target updates the same pointing seat.
		expect(pointAt(table, token("Ines"), 4, "ines-4")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 1, targetSeat: 4 },
				{ seatNumber: 2, targetSeat: 3 },
			],
			currentSelection: [3, 4],
		});

		expect(pointAt(table, token("Teo"), 4, "teo-4")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 1, targetSeat: 4 },
				{ seatNumber: 2, targetSeat: 3 },
				{ seatNumber: 3, targetSeat: 4 },
			],
			currentSelection: [4],
		});
		expect(withdraw(table, token("Teo"), "teo-withdraw")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 1, targetSeat: 4 },
				{ seatNumber: 2, targetSeat: 3 },
			],
			currentSelection: [3, 4],
		});

		const invalidTargets: unknown[] = [6, 0, 7, "3", 2.5];
		for (const target of invalidTargets) {
			expect(
				table.command(token("Ines"), {
					type: "pointing.point",
					payload: { targetSeat: target },
					clientMessageId: `bad-target-${String(target)}`,
				}),
				`target ${String(target)}`,
			).toMatchObject({ ok: false, code: "INVALID_POINTING" });
		}
		expect(pointingOf(table, stToken)?.points).toEqual([
			{ seatNumber: 1, targetSeat: 4 },
			{ seatNumber: 2, targetSeat: 3 },
		]);
		expect(pointAt(table, token("Nico"), 3, "unseated")).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});

		// Narrowing eligibility drops points from seats that are no longer eligible.
		expect(pointAt(table, token("Teo"), 4, "teo-4-again")).toMatchObject({
			ok: true,
		});
		expect(
			table.command(stToken, {
				type: "pointing.eligible",
				payload: { eligibleSeats: [1, 2] },
				clientMessageId: "narrow",
			}),
		).toMatchObject({ ok: true });
		expect(pointingOf(table, stToken)).toMatchObject({
			eligibleSeats: [1, 2],
			points: [
				{ seatNumber: 1, targetSeat: 4 },
				{ seatNumber: 2, targetSeat: 3 },
			],
			currentSelection: [3, 4],
		});
		expect(pointAt(table, token("Teo"), 4, "teo-ineligible")).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		expect(pointAt(table, token("Juno"), 3, "juno-ineligible")).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});

		expect(withdraw(table, token("Ines"), "ines-withdraw")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [{ seatNumber: 2, targetSeat: 3 }],
			currentSelection: [3],
		});
		expect(pointAt(table, token("Ines"), 3, "ines-3-again")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 1, targetSeat: 3 },
				{ seatNumber: 2, targetSeat: 3 },
			],
			currentSelection: [3],
		});

		expect(closePointing(table, stToken, "close")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Ines"), 3, "after-close")).toMatchObject({
			ok: false,
			code: "NO_POINTING",
		});
		table.close();

		const events = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("pointing."),
		);
		expect(events.map((event) => event.type)).toEqual([
			"pointing.open",
			"pointing.point",
			"pointing.point",
			"pointing.point",
			"pointing.point",
			"pointing.withdraw",
			"pointing.point",
			"pointing.eligible",
			"pointing.withdraw",
			"pointing.point",
			"pointing.close",
		]);
		for (const event of events) {
			expect(event.audience).toEqual(["all"]);
		}
		expect(events[1].payload).toMatchObject({
			actorName: "Ines",
			seatNumber: 1,
			targetSeat: 3,
		});
		expect(events[4].payload).toMatchObject({
			actorName: "Teo",
			seatNumber: 3,
			targetSeat: 4,
		});
		expect(events[5].payload).toMatchObject({
			actorName: "Teo",
			seatNumber: 3,
		});
		expect(events[7].payload).toMatchObject({ eligibleSeats: [1, 2] });
		expect(events[8].payload).toMatchObject({
			actorName: "Ines",
			seatNumber: 1,
		});
	});

	it("counts down 3, 2, 1 from server timestamps, freezes at zero locking choices with Chosen player(s), and Close leaves the result to the storyteller", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, token } = setup({ dataDir });
		const baselineView = table.viewFor(stToken);

		expect(openPointing(table, stToken, {}, "open")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Ines"), 3, "ines-3")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Priya"), 3, "priya-3")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Teo"), 4, "teo-4")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)?.currentSelection).toEqual([3]);

		expect(
			startPointingCountdown(table, stToken, {}, "countdown"),
		).toMatchObject({ ok: true });
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toMatchObject({
				currentSelection: [3],
				countdown: {
					durationMs: 3000,
					startedAt: T0,
					endsAt: T0 + 3000,
					remainingMs: 3000,
					seconds: 3,
					status: "running",
				},
			});
			expect(pointingOf(table, viewer)?.chosenSeats).toBeUndefined();
		}
		expect(
			startPointingCountdown(table, stToken, {}, "countdown-again"),
		).toMatchObject({ ok: false, code: "POINTING_LOCKED" });
		expect(
			table.command(stToken, {
				type: "pointing.eligible",
				payload: { eligibleSeats: [1] },
				clientMessageId: "eligible-locked",
			}),
		).toMatchObject({ ok: false, code: "POINTING_LOCKED" });

		vi.setSystemTime(T0 + 1000);
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 2000,
			seconds: 2,
			status: "running",
		});
		vi.setSystemTime(T0 + 2000);
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 1000,
			seconds: 1,
			status: "running",
		});

		// Choices can still change and be withdrawn until freeze.
		expect(pointAt(table, token("Ines"), 4, "ines-4")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)?.currentSelection).toEqual([4]);
		expect(withdraw(table, token("Ines"), "ines-withdraw")).toMatchObject({
			ok: true,
		});
		expect(pointingOf(table, stToken)).toMatchObject({
			points: [
				{ seatNumber: 2, targetSeat: 3 },
				{ seatNumber: 3, targetSeat: 4 },
			],
			currentSelection: [3, 4],
		});

		vi.setSystemTime(T0 + 2999);
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 1,
			seconds: 1,
			status: "running",
		});

		vi.setSystemTime(T0 + 3000);
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toMatchObject({
				currentSelection: [3, 4],
				chosenSeats: [3, 4],
				countdown: {
					durationMs: 3000,
					startedAt: T0,
					endsAt: T0 + 3000,
					remainingMs: 0,
					seconds: 0,
					status: "frozen",
				},
			});
		}
		expect(pointAt(table, token("Ines"), 3, "point-frozen")).toMatchObject({
			ok: false,
			code: "POINTING_LOCKED",
		});
		expect(withdraw(table, token("Priya"), "withdraw-frozen")).toMatchObject({
			ok: false,
			code: "POINTING_LOCKED",
		});
		expect(
			startPointingCountdown(table, stToken, {}, "countdown-frozen"),
		).toMatchObject({ ok: false, code: "POINTING_LOCKED" });

		expect(closePointing(table, stToken, "close")).toMatchObject({
			ok: true,
		});
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toBeUndefined();
		}
		// The storyteller resolves the outcome by hand: nothing else changes.
		expect(table.viewFor(stToken)).toEqual(baselineView);
		table.close();

		const events = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("pointing."),
		);
		expect(events.map((event) => event.type)).toEqual([
			"pointing.open",
			"pointing.point",
			"pointing.point",
			"pointing.point",
			"pointing.countdown",
			"pointing.point",
			"pointing.withdraw",
			"pointing.close",
		]);
		for (const event of events) {
			expect(event.audience).toEqual(["all"]);
		}
		expect(events[4].payload).toMatchObject({
			actorName: "Rae",
			durationMs: 3000,
			startedAt: T0,
			endsAt: T0 + 3000,
		});
		expect(events[events.length - 1].payload).not.toHaveProperty(
			"chosenSeats",
		);
		expect(events[events.length - 1].payload).not.toHaveProperty(
			"chosenPlayers",
		);
	});

	it("accepts a configurable countdown length and cancels with no result when Close is pressed before freeze", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, spectatorToken, token } = setup({ dataDir });

		expect(
			startPointingCountdown(table, stToken, {}, "no-pointing"),
		).toMatchObject({ ok: false, code: "NO_POINTING" });
		expect(openPointing(table, stToken, {}, "open")).toMatchObject({
			ok: true,
		});
		for (const durationSeconds of [0, -1, 1.5, "3", 61]) {
			expect(
				startPointingCountdown(
					table,
					stToken,
					{ durationSeconds },
					`bad-duration-${String(durationSeconds)}`,
				),
				`duration ${String(durationSeconds)}`,
			).toMatchObject({ ok: false, code: "INVALID_POINTING" });
		}
		expect(pointAt(table, token("Ines"), 3, "ines-3")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Priya"), 3, "priya-3")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Teo"), 4, "teo-4")).toMatchObject({
			ok: true,
		});

		expect(
			startPointingCountdown(
				table,
				stToken,
				{ durationSeconds: 5 },
				"countdown-5",
			),
		).toMatchObject({ ok: true });
		expect(pointingOf(table, stToken)?.countdown).toMatchObject({
			durationMs: 5000,
			startedAt: T0,
			endsAt: T0 + 5000,
			remainingMs: 5000,
			seconds: 5,
			status: "running",
		});
		vi.setSystemTime(T0 + 1500);
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 3500,
			seconds: 4,
			status: "running",
		});
		vi.setSystemTime(T0 + 2000);
		expect(pointingOf(table, stToken)?.countdown).toMatchObject({
			remainingMs: 3000,
			seconds: 3,
			status: "running",
		});

		// Close before freeze cancels with no result.
		expect(closePointing(table, stToken, "close-early")).toMatchObject({
			ok: true,
		});
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toBeUndefined();
		}
		vi.setSystemTime(T0 + 6000);
		for (const viewer of [stToken, token("Ines"), spectatorToken]) {
			expect(pointingOf(table, viewer)).toBeUndefined();
		}
		table.close();

		const events = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("pointing."),
		);
		expect(events.map((event) => event.type)).toEqual([
			"pointing.open",
			"pointing.point",
			"pointing.point",
			"pointing.point",
			"pointing.countdown",
			"pointing.close",
		]);
		expect(events[4].payload).toMatchObject({
			durationMs: 5000,
			startedAt: T0,
			endsAt: T0 + 5000,
		});
		const closeEvent = events[events.length - 1];
		expect(closeEvent.payload).toMatchObject({ actorName: "Rae" });
		expect(closeEvent.payload).not.toHaveProperty("chosenSeats");
		expect(closeEvent.payload).not.toHaveProperty("chosenPlayers");

		// Reopening starts clean with no carried-over points or result.
		const reopened = createTable({ dataDir });
		try {
			const reopenedStoryteller = reopened.join({
				name: "Wren",
				role: "storyteller",
				hostToken: reopened.hostToken,
			});
			if (!reopenedStoryteller.ok) throw new Error("join failed");
			expect(
				openPointing(reopened, reopenedStoryteller.token, {}, "reopen"),
			).toMatchObject({ ok: true });
			expect(pointingOf(reopened, reopenedStoryteller.token)).toMatchObject(
				{
					points: [],
					currentSelection: [],
				},
			);
		} finally {
			reopened.close();
		}
	});

	it("survives reload and host transfer, and the storyteller timer and pointing countdown do not interfere", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, stToken, token, spectatorToken } = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 300 },
				clientMessageId: "timer-1",
			}),
		).toMatchObject({ ok: true });
		expect(openPointing(table, stToken, {}, "open")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Ines"), 3, "ines-3")).toMatchObject({
			ok: true,
		});
		expect(pointAt(table, token("Priya"), 3, "priya-3")).toMatchObject({
			ok: true,
		});
		expect(
			startPointingCountdown(
				table,
				stToken,
				{ durationSeconds: 5 },
				"pointing-countdown",
			),
		).toMatchObject({ ok: true });

		vi.setSystemTime(T0 + 2000);
		expect(timerOf(table, token("Ines"))).toMatchObject({
			status: "running",
			remainingMs: 298_000,
			endsAt: T0 + 300_000,
		});
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 3000,
			seconds: 3,
			status: "running",
		});

		// Pausing the storyteller timer leaves the pointing countdown running.
		(table as HoldingTable).setTimerHold?.(true);
		vi.setSystemTime(T0 + 3000);
		expect(timerOf(table, token("Ines"))).toMatchObject({
			status: "paused",
			remainingMs: 298_000,
			endsAt: null,
		});
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 2000,
			seconds: 2,
			status: "running",
		});
		(table as HoldingTable).setTimerHold?.(false);

		// Replacing the storyteller timer leaves the pointing countdown running.
		expect(
			table.command(stToken, {
				type: "timer.start",
				payload: { durationSeconds: 60 },
				clientMessageId: "timer-2",
			}),
		).toMatchObject({ ok: true });
		expect(timerOf(table, token("Ines"))).toMatchObject({
			status: "running",
			remainingMs: 60_000,
			endsAt: T0 + 63_000,
		});
		expect(pointingOf(table, token("Ines"))?.countdown).toMatchObject({
			remainingMs: 2000,
			startedAt: T0,
			endsAt: T0 + 5000,
			seconds: 2,
			status: "running",
		});
		table.close();

		// A host transfer carries the open pointing mode, its points and its countdown.
		const transferredDir = tempDataDir();
		cpSync(dataDir, transferredDir, { recursive: true });
		vi.setSystemTime(T0 + 4000);
		const transferred = createTable({ dataDir: transferredDir });
		try {
			expect(pointingOf(transferred, token("Ines"))).toMatchObject({
				eligibleSeats: [1, 2, 3, 4, 5],
				points: [
					{ seatNumber: 1, targetSeat: 3 },
					{ seatNumber: 2, targetSeat: 3 },
				],
				currentSelection: [3],
				countdown: {
					durationMs: 5000,
					startedAt: T0,
					endsAt: T0 + 5000,
					remainingMs: 1000,
					seconds: 1,
					status: "running",
				},
			});
			expect(pointingOf(transferred, spectatorToken)).toEqual(
				pointingOf(transferred, stToken),
			);
			expect(timerOf(transferred, token("Ines"))).toMatchObject({
				status: "running",
				remainingMs: 59_000,
				endsAt: T0 + 63_000,
			});

			vi.setSystemTime(T0 + 5000);
			expect(pointingOf(transferred, stToken)).toMatchObject({
				chosenSeats: [3],
				countdown: {
					remainingMs: 0,
					seconds: 0,
					status: "frozen",
				},
			});
			expect(timerOf(transferred, token("Ines"))).toMatchObject({
				status: "running",
				remainingMs: 58_000,
			});

			// Stopping the storyteller timer (grimoire reveal) leaves pointing alone.
			(transferred as HoldingTable).stopTimers?.("grimoire-reveal");
			expect(timerOf(transferred, token("Ines"))).toBeUndefined();
			expect(pointingOf(transferred, stToken)).toMatchObject({
				chosenSeats: [3],
			});

			expect(
				closePointing(transferred, stToken, "close-transferred"),
			).toMatchObject({ ok: true });
			expect(pointingOf(transferred, token("Ines"))).toBeUndefined();
			expect(timerOf(transferred, token("Ines"))).toBeUndefined();
		} finally {
			transferred.close();
		}

		const events = storedEvents(transferredDir);
		expect(
			events
				.filter((event) => event.type.startsWith("pointing."))
				.map((event) => event.type),
		).toEqual([
			"pointing.open",
			"pointing.point",
			"pointing.point",
			"pointing.countdown",
			"pointing.close",
		]);
		expect(
			events
				.filter((event) => event.type.startsWith("timer."))
				.map((event) => event.type),
		).toEqual([
			"timer.start",
			"timer.hold",
			"timer.hold",
			"timer.start",
			"timer.cancel",
		]);
	});
});
