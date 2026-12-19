import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
	majority: number;
	locked: boolean;
	sweepSeat?: number;
	turnSeat?: number | null;
	paused?: boolean;
	complete?: boolean;
	marked?: boolean;
	yesCount?: number;
	votes?: Record<string, VoteSeatView>;
};

type AnyView = {
	nomination?: NominationView;
	votingSpeed?: number;
	seats?: Array<Record<string, unknown>>;
	[key: string]: unknown;
};

const VOTE_COMMANDS = [
	["nomination.hand", "player"],
	["nomination.turn-hand", "storyteller"],
	["nomination.speed", "storyteller"],
	["nomination.pause", "storyteller"],
	["nomination.restart", "storyteller"],
	["nomination.mark", "storyteller"],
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
		).toMatchObject({ ok: false, code: "VOTE_NOT_STARTED" });

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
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
		).toMatchObject({ ok: false, code: "VOTE_NOT_STARTED" });
		expect(
			cmd(table, stToken, "nomination.turn-hand", { raised: true }),
		).toMatchObject({ ok: false, code: "VOTE_NOT_STARTED" });

		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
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
		expect(viewOf(reopened, stToken).nomination?.votes).toBeUndefined();
		expect(cmd(reopened, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		expect(viewOf(reopened, stToken).nomination?.yesCount).toBe(0);
		expect(viewOf(reopened, stToken).nomination?.votes?.[4]).toEqual({
			raised: false,
			counted: false,
		});
	});
});
