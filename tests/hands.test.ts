import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createTable,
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
	majority: number;
	locked: boolean;
	complete?: boolean;
	yesCount?: number;
	votes?: Record<number, VoteSeatView>;
};

type DayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes: number;
	marked: boolean;
};

type AnyView = {
	raisedHands?: number[];
	nomination?: NominationView;
	dayNominations?: DayNominationView[];
	[key: string]: unknown;
};

const tempDirs: string[] = [];
const tables: Table[] = [];
let commandCounter = 0;

function track(table: Table): Table {
	tables.push(table);
	return table;
}

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-hands-"));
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
			clientMessageId: `hands-claim-${seatNumber}`,
		});
		if (!result.ok) throw new Error("claim failed");
	}
	return {
		table,
		stToken: rae.token,
		inesToken: ines.token,
		priyaToken: priya.token,
		teoToken: teo.token,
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
		clientMessageId: `hands-${commandCounter}-${type}`,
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

describe("hands outside a nomination", () => {
	it("lets a player raise and lower a hand with no nomination open and shows it to every other viewer", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken, teoToken, soraToken } =
			setup({ dataDir });
		const others = [stToken, priyaToken, teoToken, soraToken];

		expect(viewOf(table, priyaToken).nomination).toBeUndefined();
		expect(viewOf(table, priyaToken).raisedHands ?? []).toEqual([]);

		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken).nomination).toBeUndefined();
		for (const token of others) {
			expect(viewOf(table, token).raisedHands).toEqual([1]);
		}

		expect(
			cmd(table, inesToken, "nomination.hand", { raised: false }),
		).toMatchObject({ ok: true });
		for (const token of others) {
			expect(viewOf(table, token).raisedHands ?? []).toEqual([]);
		}

		// The hand is a table action recorded in the log, not only in memory.
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		table.close();
		const reopened = track(createTable({ dataDir }));
		expect(viewOf(reopened, stToken).raisedHands).toEqual([1]);
		expect(viewOf(reopened, priyaToken).raisedHands).toEqual([1]);
		expect(viewOf(reopened, soraToken).raisedHands).toEqual([1]);
	});

	it("does not count a hand raised outside a nomination in a vote tally or keep it as vote history", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken } = setup({ dataDir });

		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, priyaToken).raisedHands).toEqual([1]);

		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 2,
				nomineeSeat: 3,
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, priyaToken).raisedHands ?? []).toEqual([]);
		expect(nominationOf(table, priyaToken).votes?.[1]?.raised ?? false).toBe(
			false,
		);

		expect(
			cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(cmd(table, stToken, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		vi.advanceTimersByTime(5 * 250);

		const finished = nominationOf(table, priyaToken);
		expect(finished).toMatchObject({
			complete: true,
			yesCount: 0,
		});
		expect(finished.votes?.[1]).toEqual({
			raised: false,
			counted: true,
		});
		expect(finished.votes?.[1]?.count).toBeUndefined();

		expect(cmd(table, stToken, "nomination.mark")).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, priyaToken).dayNominations).toEqual([
			expect.objectContaining({
				nominatorSeat: 2,
				nomineeSeat: 3,
				votes: 0,
				marked: true,
			}),
		]);

		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, priyaToken).dayNominations).toEqual([
			expect.objectContaining({ votes: 0 }),
		]);
		expect(viewOf(table, priyaToken).raisedHands ?? []).toEqual([]);
	});

	it("clears hands raised outside a nomination when a nomination is activated on every view", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken, teoToken, soraToken } =
			setup({ dataDir });
		const viewers = [stToken, inesToken, priyaToken, teoToken, soraToken];

		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, teoToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).raisedHands).toEqual([1, 3]);

		expect(
			cmd(table, stToken, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });

		for (const token of viewers) {
			expect(viewOf(table, token).raisedHands ?? []).toEqual([]);
			expect(viewOf(table, token).nomination?.votes?.[1]?.raised ?? false).toBe(
				false,
			);
			expect(viewOf(table, token).nomination?.votes?.[3]?.raised ?? false).toBe(
				false,
			);
		}

		expect(cmd(table, stToken, "nomination.close")).toMatchObject({
			ok: true,
		});
		for (const token of viewers) {
			expect(viewOf(table, token).raisedHands ?? []).toEqual([]);
		}

		// Once the nomination is closed, a hand can be raised again outside one.
		expect(
			cmd(table, inesToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, priyaToken).raisedHands).toEqual([1]);
	});
});
