import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";

type VoteSeatView = {
	raised: boolean;
	counted: boolean;
	count?: number;
};

type NominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	noNominator: boolean;
	secret?: boolean;
	exile?: boolean;
	majority: number;
	locked: boolean;
	sweepSeat?: number;
	turnSeat?: number | null;
	paused?: boolean;
	complete?: boolean;
	marked?: boolean;
	yesCount?: number;
	ineligibleSeats?: number[];
	votes?: Record<number, VoteSeatView>;
};

type SeatView = {
	seatNumber: number;
	shrouded?: boolean;
	ghostVoteUsed?: boolean;
	reminders?: Array<{
		id: string;
		text: string;
		effects?: Record<string, unknown>;
	}>;
	[key: string]: unknown;
};

type DayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes: number;
	marked: boolean;
};

type DayHighestView = {
	count: number;
	nomineeSeat: number | null;
};

type AnyView = {
	nomination?: NominationView;
	votingSpeed?: number;
	dayNominations?: DayNominationView[];
	dayHighest?: DayHighestView;
	seats?: SeatView[];
	[key: string]: unknown;
};

const VOTE_COMMANDS = [
	["nomination.hand", "player"],
	["nomination.turn-hand", "storyteller"],
	["nomination.speed", "storyteller"],
	["nomination.pause", "storyteller"],
	["nomination.restart", "storyteller"],
	["nomination.mark", "storyteller"],
	["nomination.threshold", "storyteller"],
	["nomination.eligibility", "storyteller"],
	["nomination.correct", "storyteller"],
	["ghost-votes", "storyteller"],
] as const;

const tempDirs: string[] = [];
const tables: Table[] = [];
let commandCounter = 0;

function track(table: Table): Table {
	tables.push(table);
	return table;
}

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-vote-"));
	tempDirs.push(dir);
	return dir;
}

beforeEach(() => {
	vi.useFakeTimers();
});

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
	vi.useRealTimers();
});

function setup(options: { dataDir: string; seatCount?: number }) {
	const table = track(
		createTable({
			name: "Thornfield",
			seatCount: options.seatCount ?? 5,
			dataDir: options.dataDir,
		}),
	);
	const join = (
		name: string,
		role: "storyteller" | "player" | "spectator",
		hostToken?: string,
	) => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error(`join failed for ${name}`);
		return result;
	};
	const rae = join("Rae", "storyteller", table.hostToken);
	const quinn = join("Quinn", "storyteller", table.hostToken);
	const ines = join("Ines", "player");
	const priya = join("Priya", "player");
	const teo = join("Teo", "player");
	const bram = join("Bram", "player");
	const juno = join("Juno", "player");
	const sora = join("Sora", "spectator");
	for (const [joined, seatNumber] of [
		[ines, 1],
		[priya, 2],
		[teo, 3],
		[bram, 4],
		[juno, 5],
	] as const) {
		const result = table.command(joined.token, {
			type: "seat.claim",
			payload: { seatNumber },
			clientMessageId: `vote-claim-${seatNumber}`,
		});
		if (!result.ok) throw new Error("claim failed");
	}
	return {
		table,
		stToken: rae.token,
		st2Token: quinn.token,
		inesToken: ines.token,
		inesSeatId: ines.participant.seatId,
		priyaToken: priya.token,
		teoToken: teo.token,
		bramToken: bram.token,
		junoToken: juno.token,
		soraToken: sora.token,
	};
}

function cmd(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `vote-${commandCounter}-${type}`,
	});
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("view missing");
	return view as unknown as AnyView;
}

function nominationOf(table: Table, token: string): NominationView {
	const nomination = viewOf(table, token).nomination;
	if (!nomination) throw new Error("nomination missing");
	return nomination;
}

describe("M1d.2 vote sweep", () => {
	it("lists the vote commands with their roles", () => {
		const commands = listCommands();
		for (const [type, role] of VOTE_COMMANDS) {
			expect(commands).toContainEqual(
				expect.objectContaining({ type, role }),
			);
		}
	});

	it("lets players raise and lower hands before the count and counts an early hand when the sweep reaches the seat", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });

		// Ines raises and lowers before Countdown, then raises early.
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[1]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(nominationOf(table, priyaToken).votes?.[1]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[1]).toMatchObject({
			raised: false,
			counted: false,
		});
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(4000);
		const counted = nominationOf(table, stToken).votes?.[1];
		expect(counted).toMatchObject({
			raised: true,
			counted: true,
			count: 1,
		});
	});

	it("shows a 3-second countdown before the sweep starts and lets hands move during the countdown", () => {
		const dataDir = tempDataDir();
		const { table, stToken, teoToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});

		// One second into the 3-second countdown the sweep has not started,
		// but a hand can still move.
		vi.advanceTimersByTime(1000);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 2,
			turnSeat: 3,
			yesCount: 0,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		// Countdown is 3 seconds, then the first seat locks one voting speed later.
		vi.advanceTimersByTime(2249);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 2,
			turnSeat: 3,
			yesCount: 0,
		});
		expect(nominationOf(table, stToken).votes?.[3]?.counted).toBe(false);
		vi.advanceTimersByTime(1);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
	});

	it("sweeps clockwise from the seat to the nominee's left to the nominee, locks hands when reached and counts raised hands", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			st2Token,
			inesToken,
			priyaToken,
			teoToken,
			bramToken,
			junoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[3]).toMatchObject({
			raised: false,
			counted: false,
		});

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(nominationOf(table, stToken)).toMatchObject({
			locked: true,
			sweepSeat: 2,
			turnSeat: 3,
			paused: false,
			complete: false,
			yesCount: 0,
		});
		for (const seat of [1, 2, 3, 4, 5]) {
			expect(nominationOf(table, priyaToken).votes?.[seat]).toEqual({
				raised: false,
				counted: false,
			});
		}

		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, junoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, priyaToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, st2Token).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(nominationOf(table, inesToken).yesCount).toBe(0);

		vi.advanceTimersByTime(249);
		expect(nominationOf(table, stToken).votes?.[3]?.counted).toBe(false);
		expect(nominationOf(table, stToken).sweepSeat).toBe(2);

		vi.advanceTimersByTime(1);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: false, code: "VOTE_LOCKED" });

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			turnSeat: 5,
			yesCount: 2,
		});
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: true,
			counted: true,
			count: 2,
		});

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 5,
			turnSeat: 1,
			yesCount: 3,
		});
		expect(nominationOf(table, stToken).votes?.[5]).toEqual({
			raised: true,
			counted: true,
			count: 3,
		});

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 1,
			turnSeat: 2,
			yesCount: 3,
		});
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: false,
			counted: true,
		});
		expect(nominationOf(table, stToken).votes?.[1]?.count).toBeUndefined();

		vi.advanceTimersByTime(250);
		const finished = nominationOf(table, stToken);
		expect(finished).toMatchObject({
			sweepSeat: 2,
			turnSeat: null,
			complete: true,
			yesCount: 4,
		});
		expect(finished.votes?.[2]).toEqual({
			raised: true,
			counted: true,
			count: 4,
		});
		expect(nominationOf(table, st2Token)).toEqual(finished);
		expect(nominationOf(table, priyaToken)).toEqual(finished);
		expect(nominationOf(table, soraToken)).toEqual(finished);

		vi.advanceTimersByTime(1000);
		expect(nominationOf(table, stToken)).toEqual(finished);

		table.close();
		const reopened = track(createTable({ dataDir }));
		expect(nominationOf(reopened, stToken)).toEqual(finished);
		expect(nominationOf(reopened, teoToken)).toEqual(finished);
	});

	it("adjusts voting speed in 0.25 s steps, syncs it between storytellers and applies it from the next vote", () => {
		const dataDir = tempDataDir();
		const { table, stToken, st2Token, inesToken } = setup({ dataDir });

		expect(viewOf(table, stToken).votingSpeed).toBe(1);
		expect(viewOf(table, st2Token).votingSpeed).toBe(1);
		expect(viewOf(table, inesToken).votingSpeed).toBeUndefined();
		expect(JSON.stringify(viewOf(table, inesToken))).not.toContain(
			"votingSpeed",
		);

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.5 }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).votingSpeed).toBe(0.5);
		expect(viewOf(table, st2Token).votingSpeed).toBe(0.5);
		expect(viewOf(table, inesToken).votingSpeed).toBeUndefined();

		for (const seconds of [0, 0.3, 1.1, -0.25, 100, "0.5"]) {
			expect(
				cmd(table, stToken, "nomination.speed", { seconds }),
			).toMatchObject({ ok: false, code: "INVALID_SPEED" });
		}
		expect(
			cmd(table, inesToken, "nomination.speed", { seconds: 1 }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(viewOf(table, stToken).votingSpeed).toBe(0.5);

		expect(
			cmd(table, st2Token, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).votingSpeed).toBe(0.25);

		table.close();
		const reopened = track(createTable({ dataDir }));
		expect(viewOf(reopened, stToken).votingSpeed).toBe(0.25);
		expect(viewOf(reopened, st2Token).votingSpeed).toBe(0.25);
		expect(viewOf(reopened, inesToken).votingSpeed).toBeUndefined();
		expect(JSON.stringify(viewOf(reopened, inesToken))).not.toContain(
			"votingSpeed",
		);

		expect(
			cmd(reopened, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		vi.advanceTimersByTime(249);
		expect(nominationOf(reopened, stToken).votes?.[3]?.counted).toBe(false);
		vi.advanceTimersByTime(1);
		expect(nominationOf(reopened, stToken).votes?.[3]?.counted).toBe(true);

		expect(
			cmd(reopened, stToken, "nomination.speed", { seconds: 1 }),
		).toMatchObject({ ok: true });
		expect(viewOf(reopened, st2Token).votingSpeed).toBe(1);
		vi.advanceTimersByTime(250);
		expect(nominationOf(reopened, stToken).votes?.[4]?.counted).toBe(true);

		expect(cmd(reopened, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(
			cmd(reopened, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		vi.advanceTimersByTime(250);
		expect(nominationOf(reopened, stToken).votes?.[3]?.counted).toBe(false);
		vi.advanceTimersByTime(750);
		expect(nominationOf(reopened, stToken).votes?.[3]?.counted).toBe(true);
	});

	it("pauses, resumes, restarts clearing hands, marks only after the sweep reaches the nominee, and closes", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, soraToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.pause", { paused: true }),
		).toMatchObject({ ok: false, code: "NO_NOMINATION" });
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.pause", { paused: true }),
		).toMatchObject({ ok: false, code: "VOTE_NOT_STARTED" });
		expect(cmd(table, stToken, "nomination.restart")).toMatchObject({
			ok: false,
			code: "VOTE_NOT_STARTED",
		});
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: false,
			code: "VOTE_NOT_STARTED",
		});

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			complete: false,
		});

		expect(
			cmd(table, stToken, "nomination.pause", { paused: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).paused).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 0,
		});
		expect(nominationOf(table, inesToken).votes?.[4]?.counted).toBe(false);

		for (const token of [inesToken, soraToken]) {
			expect(
				cmd(table, token, "nomination.pause", { paused: false }),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(cmd(table, token, "nomination.restart")).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
			expect(cmd(table, token, "nomination.mark")).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
			expect(cmd(table, token, "nomination.close")).toMatchObject({
				ok: false,
				code: "FORBIDDEN",
			});
		}

		expect(
			cmd(table, stToken, "nomination.pause", { paused: false }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			turnSeat: 5,
		});
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: false,
			code: "VOTE_NOT_COMPLETE",
		});

		expect(cmd(table, stToken, "nomination.restart")).toMatchObject({
			ok: true,
		});
		const restarted = nominationOf(table, stToken);
		expect(restarted).toMatchObject({
			locked: true,
			sweepSeat: 2,
			turnSeat: 3,
			paused: false,
			complete: false,
			yesCount: 0,
		});
		for (const seat of [1, 2, 3, 4, 5]) {
			expect(restarted.votes?.[seat]).toEqual({
				raised: false,
				counted: false,
			});
		}
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: false,
			counted: true,
		});
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: false,
			code: "VOTE_NOT_COMPLETE",
		});

		vi.advanceTimersByTime(250 * 4);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			turnSeat: null,
			sweepSeat: 2,
		});
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(true);
		expect(nominationOf(table, inesToken).marked).toBe(true);

		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(table, token).nomination).toBeUndefined();
		}
		vi.advanceTimersByTime(1000);
		expect(viewOf(table, stToken).nomination).toBeUndefined();
	});

	it("raises and lowers hands through the command list and lets the storyteller mark or unmark the player whose turn it is", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken, teoToken, bramToken } =
			setup({ dataDir });
		const ash = table.join({ name: "Ash", role: "player" });
		if (!ash.ok) throw new Error("ash join failed");

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: false, code: "VOTE_NOT_STARTED" });

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, priyaToken).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[3]).toMatchObject({
			raised: false,
			counted: false,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: "yes" }),
		).toMatchObject({ ok: false, code: "INVALID_VOTE" });
		expect(
			cmd(table, ash.token, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		// Storyteller Space marks or unmarks the player whose turn it is (seat 3).
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, bramToken).votes?.[3]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, teoToken).votes?.[3]).toMatchObject({
			raised: false,
			counted: false,
		});
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: "yes" }),
		).toMatchObject({ ok: false, code: "INVALID_VOTE" });
		expect(
			cmd(table, inesToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
		});
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "VOTE_LOCKED" });
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: false,
			counted: true,
		});

		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[4]).toMatchObject({
			raised: true,
			counted: false,
		});

		vi.advanceTimersByTime(250 * 4);
		expect(nominationOf(table, stToken).complete).toBe(true);
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: false, code: "VOTE_LOCKED" });
	});

	it("lets a dead player with no white vote token raise a hand and have it counted", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "shroud.set", {
				seatNumber: 1,
				shrouded: true,
			}),
		).toMatchObject({ ok: true });
		expect(
			viewOf(table, inesToken).seats?.find(
				(seat) => seat.seatNumber === 1,
			),
		).toMatchObject({ shrouded: true });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		vi.advanceTimersByTime(750);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 5,
			turnSeat: 1,
		});
		expect(nominationOf(table, stToken).votes?.[1]).toMatchObject({
			raised: true,
			counted: false,
		});

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		expect(nominationOf(table, priyaToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
	});

	it("keeps the sweep cadence when hands change during the count", () => {
		const dataDir = tempDataDir();
		const { table, stToken, teoToken, priyaToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);

		for (let index = 0; index < 4; index += 1) {
			vi.advanceTimersByTime(50);
			expect(
				cmd(table, teoToken, "nomination.hand", {
					raised: index % 2 === 0,
				}),
			).toMatchObject({ ok: true });
		}
		vi.advanceTimersByTime(50);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
		});
		expect(nominationOf(table, stToken).votes?.[3]?.counted).toBe(true);

		for (const raised of [true, false, true]) {
			vi.advanceTimersByTime(50);
			expect(
				cmd(table, priyaToken, "nomination.hand", { raised }),
			).toMatchObject({ ok: true });
		}
		vi.advanceTimersByTime(99);
		expect(nominationOf(table, stToken).votes?.[4]?.counted).toBe(false);
		vi.advanceTimersByTime(1);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			turnSeat: 5,
		});
		expect(nominationOf(table, stToken).votes?.[4]?.counted).toBe(true);
	});

	it("keeps a counted vote locked when a storyteller undoes a hand mark made before the sweep reached that seat", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, teoToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});

		const pendingLocked = table.pendingUndo(stToken);
		if (!pendingLocked.ok || !pendingLocked.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pendingLocked.action.type).toBe("nomination.turn-hand");
		expect(
			cmd(table, stToken, "undo", { seq: pendingLocked.action.seq }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		expect(nominationOf(table, teoToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});

		// A waiting seat's hand mark can still be undone before the sweep reaches it.
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[4]).toMatchObject({
			raised: true,
			counted: false,
		});
		const pendingWaiting = table.pendingUndo(stToken);
		if (!pendingWaiting.ok || !pendingWaiting.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pendingWaiting.action.type).toBe("nomination.turn-hand");
		expect(
			cmd(table, stToken, "undo", { seq: pendingWaiting.action.seq }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: false,
			counted: false,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			turnSeat: 5,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: false,
			counted: true,
		});
		expect(nominationOf(table, inesToken).yesCount).toBe(1);
	});

	it("clears hands, marks and the running count at dusk and keeps no vote history into the next day", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250 * 5);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 2,
		});
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(true);

		expect(
			cmd(table, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		const clearedPattern =
			/"(sweepSeat|turnSeat|yesCount|nomineeSeat|votes|counted)"/;
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			const view = viewOf(table, token);
			expect(view.nomination).toBeUndefined();
			expect(JSON.stringify(view)).not.toMatch(clearedPattern);
		}
		vi.advanceTimersByTime(1000);
		expect(viewOf(table, stToken).nomination).toBeUndefined();

		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			const view = viewOf(reopened, token);
			expect(view.nomination).toBeUndefined();
			expect(JSON.stringify(view)).not.toMatch(clearedPattern);
		}

		expect(
			cmd(reopened, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(viewOf(reopened, stToken).nomination).toBeUndefined();
		expect(
			cmd(reopened, stToken, "nomination.open", {
				nominatorSeat: 2,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(reopened, stToken).nomination).toMatchObject({
			nominatorSeat: 2,
			nomineeSeat: 4,
			locked: false,
		});
		const beforeHands = viewOf(reopened, stToken).nomination?.votes;
		expect(
			beforeHands === undefined ||
				Object.values(beforeHands).every(
					(vote) => !vote.raised && !vote.counted,
				),
		).toBe(true);
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(viewOf(reopened, stToken).nomination?.yesCount).toBe(0);
		expect(viewOf(reopened, stToken).nomination?.votes?.[4]).toEqual({
			raised: false,
			counted: false,
		});
	});
});

describe("M1d.3 ghost votes, multipliers and marking", () => {
	function seatOf(
		table: Table,
		token: string,
		seatNumber: number,
	): SeatView | undefined {
		return viewOf(table, token).seats?.find(
			(seat) => seat.seatNumber === seatNumber,
		);
	}

	it("starts a dead player with no ghost vote token, spends it once when a raised hand is counted and refuses a second raise until returned", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "shroud.set", { seatNumber: 1, shrouded: true }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		vi.advanceTimersByTime(750);
		expect(nominationOf(table, stToken).votes?.[1]).toMatchObject({
			raised: true,
			counted: false,
		});
		expect(seatOf(table, stToken, 1)?.ghostVoteUsed).toBeUndefined();

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 1,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(table, token, 1)).toMatchObject({
				shrouded: true,
				ghostVoteUsed: true,
			});
		}
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 1,
		});

		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(reopened, token, 1)).toMatchObject({
				shrouded: true,
				ghostVoteUsed: true,
			});
		}

		expect(
			cmd(reopened, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(reopened, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "GHOST_VOTE_USED" });

		expect(
			cmd(reopened, stToken, "ghost-votes", {
				action: "return",
				seatNumber: 1,
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(reopened, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(reopened, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
	});

	it("returns one or all ghost votes, moves a token between seats and rebuilds the used state from the log", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			soraToken,
		} = setup({ dataDir });

		for (const seatNumber of [1, 2, 3]) {
			expect(
				cmd(table, stToken, "shroud.set", {
					seatNumber,
					shrouded: true,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 4,
				nomineeSeat: 5,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, priyaToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken).votes?.[2]).toEqual({
			raised: true,
			counted: true,
			count: 2,
		});
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBe(true);
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBe(true);
			expect(seatOf(table, token, 3)?.ghostVoteUsed).toBeUndefined();
		}
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});

		expect(
			cmd(table, stToken, "ghost-votes", {
				action: "return",
				seatNumber: 1,
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBe(true);
		}
		expect(
			cmd(table, stToken, "ghost-votes", {
				action: "return",
				seatNumber: 99,
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		for (const token of [inesToken, soraToken]) {
			expect(
				cmd(table, token, "ghost-votes", { action: "return-all" }),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}
		expect(
			cmd(table, stToken, "ghost-votes", { action: "return-all" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBeUndefined();
		}

		// Spend seat 1's ghost vote again, then move that used token to seat 2.
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 4,
				nomineeSeat: 5,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250);
		expect(seatOf(table, stToken, 1)?.ghostVoteUsed).toBe(true);
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(
			cmd(table, stToken, "ghost-votes", {
				action: "move",
				seatNumber: 1,
				targetSeat: 2,
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBe(true);
		}

		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(reopened, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(reopened, token, 2)?.ghostVoteUsed).toBe(true);
		}
	});

	it("applies vote multipliers of 3 and -1 from placed reminders and stops applying them when removed", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			teoToken,
			bramToken,
			junoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "reminder.add", {
				seatNumber: 3,
				reminder: {
					kind: "character",
					text: "3 Votes",
					sourceCharacterId: "poboy",
					effects: { voteMultiplier: 3 },
				},
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "reminder.add", {
				seatNumber: 4,
				reminder: {
					kind: "character",
					text: "Negative Vote",
					sourceCharacterId: "bandit",
					effects: { voteMultiplier: -1 },
				},
			}),
		).toMatchObject({ ok: true });
		const triple = seatOf(table, stToken, 3)?.reminders?.find(
			(reminder) => reminder.text === "3 Votes",
		);
		const negative = seatOf(table, stToken, 4)?.reminders?.find(
			(reminder) => reminder.text === "Negative Vote",
		);
		expect(triple?.effects).toEqual({ voteMultiplier: 3 });
		expect(negative?.effects).toEqual({ voteMultiplier: -1 });
		if (!triple || !negative) throw new Error("reminder missing");
		for (const token of [inesToken, soraToken]) {
			const serialized = JSON.stringify(viewOf(table, token));
			expect(serialized).not.toContain("voteMultiplier");
			expect(serialized).not.toContain("3 Votes");
			expect(serialized).not.toContain("Negative Vote");
		}

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, junoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			yesCount: 3,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 3,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			yesCount: 2,
		});
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: true,
			counted: true,
			count: 2,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 5,
			yesCount: 3,
		});
		expect(nominationOf(table, stToken).votes?.[5]).toEqual({
			raised: true,
			counted: true,
			count: 3,
		});
		vi.advanceTimersByTime(500);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 3,
		});

		expect(
			cmd(table, stToken, "reminder.remove", { reminderId: triple.id }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "reminder.remove", { reminderId: negative.id }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(1000);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
	});

	it("lets storytellers change the threshold, change who may vote and correct the running count by hand", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			teoToken,
			bramToken,
			junoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.threshold", { threshold: 4 }),
		).toMatchObject({ ok: false, code: "NO_NOMINATION" });
		expect(
			cmd(table, stToken, "nomination.eligibility", {
				seatNumber: 1,
				eligible: false,
			}),
		).toMatchObject({ ok: false, code: "NO_NOMINATION" });
		expect(
			cmd(table, stToken, "nomination.correct", { count: 2 }),
		).toMatchObject({ ok: false, code: "NO_NOMINATION" });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(nominationOf(table, stToken).majority).toBe(3);
		expect(nominationOf(table, inesToken).majority).toBe(3);

		expect(
			cmd(table, stToken, "nomination.threshold", { threshold: 7 }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(nominationOf(table, token).majority).toBe(7);
		}
		expect(
			cmd(table, stToken, "nomination.threshold", { threshold: 0 }),
		).toMatchObject({ ok: false, code: "INVALID_NOMINATION" });
		expect(
			cmd(table, inesToken, "nomination.threshold", { threshold: 5 }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.eligibility", {
				seatNumber: 4,
				eligible: false,
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, bramToken, soraToken]) {
			expect(nominationOf(table, token).ineligibleSeats).toEqual([4]);
		}
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: false,
			counted: false,
		});
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			cmd(table, stToken, "nomination.eligibility", {
				seatNumber: 99,
				eligible: false,
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			cmd(table, stToken, "nomination.eligibility", {
				seatNumber: 4,
				eligible: true,
			}),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).ineligibleSeats ?? []).toEqual([]);
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 3,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 4,
			yesCount: 2,
		});
		expect(nominationOf(table, stToken).votes?.[4]).toEqual({
			raised: true,
			counted: true,
			count: 2,
		});

		expect(
			cmd(table, stToken, "nomination.eligibility", {
				seatNumber: 5,
				eligible: false,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, junoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 5,
			yesCount: 2,
		});
		expect(nominationOf(table, stToken).votes?.[5]).toEqual({
			raised: false,
			counted: true,
		});

		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.correct", { count: 4 }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).yesCount).toBe(4);
		expect(
			cmd(table, stToken, "nomination.correct", { count: -1 }),
		).toMatchObject({ ok: false, code: "INVALID_VOTE" });
		expect(
			cmd(table, inesToken, "nomination.correct", { count: 6 }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			sweepSeat: 1,
			yesCount: 5,
		});
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 5,
		});
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 5,
		});
		expect(
			cmd(table, stToken, "nomination.correct", { count: 7 }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 7,
		});
	});

	it("marks the nominee after the sweep, records today's nominations with the highest count and ties marking nobody, and clears them at dusk", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			bramToken,
			junoToken,
			soraToken,
		} = setup({ dataDir });
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });

		const runVote = (
			nominator: number,
			nominee: number,
			raisers: string[],
		) => {
			expect(
				cmd(table, stToken, "nomination.open", {
					nominatorSeat: nominator,
					nomineeSeat: nominee,
				}),
			).toMatchObject({ ok: true });
			expect(cmd(table, stToken, "nomination.start")).toMatchObject({
				ok: true,
			});
			vi.advanceTimersByTime(3000);
			for (const token of raisers) {
				expect(
					cmd(table, token, "nomination.hand", { raised: true }),
				).toMatchObject({ ok: true });
			}
			vi.advanceTimersByTime(250 * 5);
			expect(nominationOf(table, stToken)).toMatchObject({
				complete: true,
			});
		};

		// First nomination: 3 votes, unique highest.
		runVote(1, 2, [teoToken, bramToken, junoToken]);
		expect(nominationOf(table, stToken).yesCount).toBe(3);
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(true);
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(table, token).dayNominations).toEqual([
				{
					nominatorSeat: 1,
					nomineeSeat: 2,
					votes: 3,
					marked: true,
				},
			]);
			expect(viewOf(table, token).dayHighest).toEqual({
				count: 3,
				nomineeSeat: 2,
			});
		}
		// Marking the same ended nomination again does not add a second entry.
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: false,
			code: "VOTE_LOCKED",
		});
		expect(viewOf(table, stToken).dayNominations).toHaveLength(1);
		expect(cmd(table, stToken, "nomination.restart")).toMatchObject({
			ok: false,
			code: "VOTE_LOCKED",
		});
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, stToken).dayNominations).toHaveLength(1);

		// Second nomination ties the highest: nobody is marked.
		runVote(2, 4, [inesToken, teoToken, junoToken]);
		expect(nominationOf(table, stToken).yesCount).toBe(3);
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(false);
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(table, token).dayNominations).toEqual([
				{
					nominatorSeat: 1,
					nomineeSeat: 2,
					votes: 3,
					marked: false,
				},
				{
					nominatorSeat: 2,
					nomineeSeat: 4,
					votes: 3,
					marked: false,
				},
			]);
			expect(viewOf(table, token).dayHighest).toEqual({
				count: 3,
				nomineeSeat: null,
			});
		}
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});

		// Third nomination beats the tie: its nominee is the highest and marked.
		runVote(3, 5, [inesToken, priyaToken, teoToken, bramToken]);
		expect(nominationOf(table, stToken).yesCount).toBe(4);
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(true);
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(table, token).dayNominations).toEqual([
				{
					nominatorSeat: 1,
					nomineeSeat: 2,
					votes: 3,
					marked: false,
				},
				{
					nominatorSeat: 2,
					nomineeSeat: 4,
					votes: 3,
					marked: false,
				},
				{
					nominatorSeat: 3,
					nomineeSeat: 5,
					votes: 4,
					marked: true,
				},
			]);
			expect(viewOf(table, token).dayHighest).toEqual({
				count: 4,
				nomineeSeat: 5,
			});
		}
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});

		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(reopened, token).dayNominations).toHaveLength(3);
			expect(viewOf(reopened, token).dayHighest).toEqual({
				count: 4,
				nomineeSeat: 5,
			});
		}
		expect(
			cmd(reopened, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			const view = viewOf(reopened, token);
			expect(view.dayNominations).toBeUndefined();
			expect(view.dayHighest).toBeUndefined();
			expect(JSON.stringify(view)).not.toMatch(
				/"(dayNominations|dayHighest|nomineeSeat|votes|marked)"/,
			);
		}
		reopened.close();
		const afterDusk = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			expect(viewOf(afterDusk, token).dayNominations).toBeUndefined();
			expect(viewOf(afterDusk, token).dayHighest).toBeUndefined();
		}
		expect(
			cmd(afterDusk, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(viewOf(afterDusk, stToken).dayNominations).toBeUndefined();
		runVoteAfterDusk();
		function runVoteAfterDusk() {
			expect(
				cmd(afterDusk, stToken, "nomination.open", {
					nominatorSeat: 1,
					nomineeSeat: 2,
				}),
			).toMatchObject({ ok: true });
			expect(
				cmd(afterDusk, stToken, "nomination.start"),
			).toMatchObject({ ok: true });
			vi.advanceTimersByTime(3000);
			expect(
				cmd(afterDusk, teoToken, "nomination.hand", { raised: true }),
			).toMatchObject({ ok: true });
			vi.advanceTimersByTime(250 * 5);
			expect(
				cmd(afterDusk, stToken, "nomination.mark"),
			).toMatchObject({ ok: true });
			expect(viewOf(afterDusk, stToken).dayNominations).toEqual([
				{
					nominatorSeat: 1,
					nomineeSeat: 2,
					votes: 1,
					marked: true,
				},
			]);
			expect(viewOf(afterDusk, stToken).dayHighest).toEqual({
				count: 1,
				nomineeSeat: 2,
			});
		}
	});
});


describe("M1d.4 secret vote and exile mode", () => {
	function seatOf(
		table: Table,
		token: string,
		seatNumber: number,
	): SeatView | undefined {
		return viewOf(table, token).seats?.find(
			(seat) => seat.seatNumber === seatNumber,
		);
	}

	it("registers the secret-vote and exile commands with their roles", () => {
		const commands = listCommands();
		for (const type of ["nomination.secret", "nomination.exile"]) {
			expect(commands).toContainEqual(
				expect.objectContaining({ type, role: "storyteller" }),
			);
		}
	});

	it("toggles secret vote and exile mode before the count and rejects non-storytellers, bad payloads and locked votes", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, soraToken } = setup({ dataDir });

		for (const type of ["nomination.secret", "nomination.exile"]) {
			for (const token of [inesToken, soraToken]) {
				expect(
					cmd(table, token, type, { enabled: true }),
				).toMatchObject({ ok: false, code: "FORBIDDEN" });
			}
			expect(cmd(table, stToken, type, { enabled: true })).toMatchObject({
				ok: false,
				code: "NO_NOMINATION",
			});
		}

		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		for (const type of ["nomination.secret", "nomination.exile"]) {
			expect(cmd(table, stToken, type, { enabled: "yes" })).toMatchObject({
				ok: false,
				code: "INVALID_NOMINATION",
			});
		}
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: true }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(nominationOf(table, token)).toMatchObject({
				secret: true,
				exile: true,
				majority: 3,
			});
		}
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).secret).toBeUndefined();
		expect(nominationOf(table, stToken).exile).toBe(true);
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).exile).toBeUndefined();

		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		for (const type of ["nomination.secret", "nomination.exile"]) {
			expect(cmd(table, stToken, type, { enabled: false })).toMatchObject({
				ok: false,
				code: "NOMINATION_LOCKED",
			});
		}
	});

	it("projects secret-vote hands and tally only to storytellers and grimoire-access spectators", () => {
		const nomination = {
			nominatorSeat: 1,
			nomineeSeat: 2,
			noNominator: false,
			majority: 3,
			locked: true,
			secret: true,
			sweepSeat: 3,
			turnSeat: 4,
			paused: false,
			complete: false,
			yesCount: 2,
			votes: {
				1: { raised: true, counted: true, count: 1 },
				2: { raised: false, counted: false },
				3: { raised: true, counted: true, count: 2 },
			},
		};
		const base: FullTableState = {
			tableId: "tbl-secret",
			gameId: "game-secret",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: [
				{
					seatId: "st-rae",
					name: "Rae",
					role: "storyteller",
					seatNumber: null,
				},
				{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
				{ seatId: "p-priya", name: "Priya", role: "player", seatNumber: 2 },
				{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 3 },
				{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
			],
			seatTokens: new Map(),
			nomination,
		};

		const storyteller = projectTableView(base, {
			role: "storyteller",
			seatId: "st-rae",
		});
		expect(storyteller.nomination).toEqual(nomination);
		const grimoireSpectator = projectTableView(
			{ ...base, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		);
		expect(grimoireSpectator.nomination).toEqual(nomination);

		const ines = projectTableView(base, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		});
		expect(ines.nomination).toMatchObject({
			secret: true,
			locked: true,
			sweepSeat: 3,
			nomineeSeat: 2,
			majority: 3,
		});
		expect(ines.nomination?.yesCount).toBeUndefined();
		expect(ines.nomination?.votes).toEqual({
			1: { raised: true, counted: true },
		});
		const inesJson = JSON.stringify(ines.nomination);
		expect(inesJson).not.toContain("yesCount");
		expect(inesJson).not.toContain('"count"');
		expect(inesJson).not.toContain('"2":');

		const priya = projectTableView(base, {
			role: "player",
			seatId: "p-priya",
			seatNumber: 2,
		});
		expect(priya.nomination?.votes).toEqual({
			2: { raised: false, counted: false },
		});
		expect(priya.nomination?.yesCount).toBeUndefined();

		for (const grimoireAccess of ["ask", "no"] as const) {
			const spectator = projectTableView(
				{ ...base, grimoireAccess },
				{ role: "spectator", seatId: "sp-sora" },
			);
			expect(spectator.nomination).toBeDefined();
			expect(spectator.nomination?.votes).toBeUndefined();
			expect(spectator.nomination?.yesCount).toBeUndefined();
			expect(JSON.stringify(spectator.nomination)).not.toMatch(
				/votes|yesCount|counted|raised|"count"/,
			);
		}
		const publicView = projectTableView(base, { role: "public" });
		expect(publicView.nomination?.votes).toBeUndefined();
		expect(publicView.nomination?.yesCount).toBeUndefined();

		const openPlayer = projectTableView(
			{ ...base, nomination: { ...nomination, secret: false } },
			{ role: "player", seatId: "p-ines", seatNumber: 1 },
		);
		expect(openPlayer.nomination?.yesCount).toBe(2);
		expect(openPlayer.nomination?.votes).toEqual(nomination.votes);

		const markedBase: FullTableState = {
			...base,
			dayNominations: [
				{
					nominatorSeat: 1,
					nomineeSeat: 2,
					votes: 2,
					marked: true,
					secret: true,
				},
			],
			dayHighest: { count: 2, nomineeSeat: 2 },
		};
		const markedStoryteller = projectTableView(markedBase, {
			role: "storyteller",
			seatId: "st-rae",
		});
		expect(markedStoryteller.dayNominations).toEqual([
			{
				nominatorSeat: 1,
				nomineeSeat: 2,
				votes: 2,
				marked: true,
				secret: true,
			},
		]);
		expect(markedStoryteller.dayHighest).toEqual({
			count: 2,
			nomineeSeat: 2,
		});
		const markedGrimoireSpectator = projectTableView(
			{ ...markedBase, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		);
		expect(markedGrimoireSpectator.dayNominations).toEqual([
			{
				nominatorSeat: 1,
				nomineeSeat: 2,
				votes: 2,
				marked: true,
				secret: true,
			},
		]);
		expect(markedGrimoireSpectator.dayHighest).toEqual({
			count: 2,
			nomineeSeat: 2,
		});
		const markedPlayer = projectTableView(markedBase, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		});
		expect(markedPlayer.dayNominations?.[0]).toMatchObject({
			nominatorSeat: 1,
			nomineeSeat: 2,
			marked: true,
			secret: true,
		});
		expect(markedPlayer.dayNominations?.[0]).not.toHaveProperty("votes");
		expect(markedPlayer.dayHighest).toEqual({ nomineeSeat: 2 });
		const markedSpectator = projectTableView(markedBase, {
			role: "spectator",
			seatId: "sp-sora",
		});
		expect(markedSpectator.dayNominations?.[0]).not.toHaveProperty(
			"votes",
		);
		expect(markedSpectator.dayHighest).toEqual({ nomineeSeat: 2 });
		const markedPublic = projectTableView(markedBase, { role: "public" });
		expect(markedPublic.dayNominations?.[0]).not.toHaveProperty(
			"votes",
		);
		expect(markedPublic.dayHighest).toEqual({ nomineeSeat: 2 });
	});

	it("hides hands, badges and tally from players and spectators during a secret vote while storytellers see them", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, priyaToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250);
		expect(nominationOf(table, stToken)).toMatchObject({
			secret: true,
			locked: true,
			sweepSeat: 3,
			yesCount: 1,
		});
		expect(nominationOf(table, stToken).votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});

		for (const token of [inesToken, soraToken]) {
			const nomination = nominationOf(table, token);
			expect(nomination).toMatchObject({
				secret: true,
				locked: true,
				sweepSeat: 3,
				nomineeSeat: 2,
			});
			expect(nomination.yesCount).toBeUndefined();
			const json = JSON.stringify(nomination);
			expect(json).not.toContain("yesCount");
			expect(json).not.toContain('"count"');
			expect(json).not.toContain('"counted":true');
		}
		expect(
			nominationOf(table, inesToken).votes,
		).toEqual({ 1: { raised: false, counted: false } });
		expect(nominationOf(table, soraToken).votes).toBeUndefined();
	});

	it("defers white ghost-vote tokens until dusk in a secret vote and still blocks a second raise", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "shroud.set", { seatNumber: 1, shrouded: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}

		// The hidden ghost vote is already spent.
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 2,
				nomineeSeat: 3,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: false, code: "GHOST_VOTE_USED" });

		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(reopened, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(reopened, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(reopened, token, 1)).toMatchObject({
				shrouded: true,
				ghostVoteUsed: true,
			});
		}
		reopened.close();

		const afterDusk = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(afterDusk, token, 1)?.ghostVoteUsed).toBe(true);
		}
		expect(
			cmd(afterDusk, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(seatOf(afterDusk, inesToken, 1)?.ghostVoteUsed).toBe(true);
	});

	it("returning a ghost vote before dusk cancels the pending secret-vote token", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, soraToken } = setup({ dataDir });

		expect(
			cmd(table, stToken, "shroud.set", { seatNumber: 1, shrouded: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(table, stToken, "ghost-votes", {
				action: "return",
				seatNumber: 1,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(
			cmd(table, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(table, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
	});

	it("moves a pending secret ghost vote between seats and return-all cancels pending tokens", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			soraToken,
		} = setup({ dataDir });

		for (const seatNumber of [1, 2]) {
			expect(
				cmd(table, stToken, "shroud.set", {
					seatNumber,
					shrouded: true,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		expect(
			cmd(table, stToken, "ghost-votes", {
				action: "move",
				seatNumber: 1,
				targetSeat: 2,
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(table, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBe(true);
		}

		expect(
			cmd(table, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(table, stToken, "ghost-votes", { action: "return-all" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBeUndefined();
		}
		expect(
			cmd(table, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
	});

	it("clears a secret vote's hands, marks and counts at dusk and keeps no vote history into the next day", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			soraToken,
		} = setup({ dataDir });

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.secret", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250 * 5);
		expect(nominationOf(table, stToken)).toMatchObject({
			complete: true,
			yesCount: 1,
		});
		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(nominationOf(table, stToken).marked).toBe(true);
		const markedStoryteller = viewOf(table, stToken);
		expect(markedStoryteller.dayNominations).toEqual([
			{
				nominatorSeat: 1,
				nomineeSeat: 2,
				votes: 1,
				marked: true,
				secret: true,
			},
		]);
		expect(markedStoryteller.dayHighest).toEqual({
			count: 1,
			nomineeSeat: 2,
		});
		for (const token of [inesToken, priyaToken, soraToken]) {
			const view = viewOf(table, token);
			expect(view.dayNominations).toHaveLength(1);
			expect(view.dayNominations?.[0]).toMatchObject({
				nominatorSeat: 1,
				nomineeSeat: 2,
				marked: true,
				secret: true,
			});
			expect(view.dayNominations?.[0]).not.toHaveProperty("votes");
			expect(view.dayHighest).toEqual({ nomineeSeat: 2 });
			expect(view.dayHighest).not.toHaveProperty("count");
			const json = JSON.stringify(view);
			expect(json).not.toContain('"votes":');
			expect(json).not.toContain('"count":');
		}

		expect(
			cmd(table, stToken, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		const clearedPattern =
			/"(sweepSeat|turnSeat|yesCount|nomineeSeat|votes|counted|secret|exile|marked)"/;
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			const view = viewOf(table, token);
			expect(view.nomination).toBeUndefined();
			expect(view.dayNominations).toBeUndefined();
			expect(view.dayHighest).toBeUndefined();
			expect(JSON.stringify(view)).not.toMatch(clearedPattern);
		}
		table.close();
		const reopened = track(createTable({ dataDir }));
		for (const token of [stToken, inesToken, soraToken]) {
			const view = viewOf(reopened, token);
			expect(view.nomination).toBeUndefined();
			expect(JSON.stringify(view)).not.toMatch(clearedPattern);
		}
		expect(
			cmd(reopened, stToken, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(reopened, stToken, "nomination.open", {
				nominatorSeat: 2,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(reopened, stToken).nomination).toMatchObject({
			nominatorSeat: 2,
			nomineeSeat: 4,
			locked: false,
		});
		expect(viewOf(reopened, stToken).nomination?.secret).toBeUndefined();
		expect(viewOf(reopened, stToken).nomination?.exile).toBeUndefined();
		expect(viewOf(reopened, stToken).nomination?.votes).toBeUndefined();
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(viewOf(reopened, stToken).nomination?.yesCount).toBe(0);
	});

	it("lets any player alive or dead support in exile mode without spending a ghost vote and sets the threshold to half of all players", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			bramToken,
			junoToken,
			soraToken,
		} = setup({ dataDir });

		for (const seatNumber of [1, 2]) {
			expect(
				cmd(table, stToken, "shroud.set", {
					seatNumber,
					shrouded: true,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).majority).toBe(2);
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: true }),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, soraToken]) {
			expect(nominationOf(table, token)).toMatchObject({
				exile: true,
				majority: 3,
			});
		}
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: false }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken)).toMatchObject({ majority: 2 });
		expect(nominationOf(table, stToken).exile).toBeUndefined();
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).majority).toBe(3);

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, priyaToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, bramToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, junoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(250 * 5);
		const finished = nominationOf(table, stToken);
		expect(finished).toMatchObject({
			complete: true,
			yesCount: 5,
			exile: true,
		});
		expect(finished.votes?.[5]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		expect(finished.votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 2,
		});
		expect(finished.votes?.[2]).toEqual({
			raised: true,
			counted: true,
			count: 3,
		});
		for (const token of [
			stToken,
			inesToken,
			priyaToken,
			teoToken,
			soraToken,
		]) {
			expect(seatOf(table, token, 1)?.ghostVoteUsed).toBeUndefined();
			expect(seatOf(table, token, 2)?.ghostVoteUsed).toBeUndefined();
		}
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});

		// Spend seat 1's ghost vote in a normal vote.
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(nominationOf(table, stToken).majority).toBe(2);
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		expect(seatOf(table, stToken, 1)?.ghostVoteUsed).toBe(true);
		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});

		// A dead player whose ghost vote is already used can still support in an exile.
		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 4,
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, stToken, "nomination.exile", { enabled: true }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(500);
		expect(nominationOf(table, stToken).votes?.[1]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});
		expect(seatOf(table, stToken, 1)?.ghostVoteUsed).toBe(true);
		expect(seatOf(table, inesToken, 1)?.ghostVoteUsed).toBe(true);
	});
});
