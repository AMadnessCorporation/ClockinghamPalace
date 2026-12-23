import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type NominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	noNominator: boolean;
	majority: number;
	locked: boolean;
};

type RequestView = {
	id?: string;
	nominatorSeat: number;
	nomineeSeat: number;
};

type AnyView = {
	nomination?: NominationView;
	nominationRequests?: RequestView[];
	[key: string]: unknown;
};

const NOMINATION_COMMANDS = [
	["nomination.open", "storyteller"],
	["nomination.nominator", "storyteller"],
	["nomination.nominee", "storyteller"],
	["nomination.no-nominator", "storyteller"],
	["nomination.majority", "storyteller"],
	["nomination.start", "storyteller"],
	["nomination.close", "storyteller"],
	["nomination.request", "player"],
] as const;

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-nomination-"));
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

function setup(options: { dataDir: string; seatCount?: number }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: options.seatCount ?? 5,
		dataDir: options.dataDir,
	});
	const join = (
		name: string,
		role: "storyteller" | "player",
		hostToken?: string,
	) => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error("join failed");
		return result;
	};
	const storyteller = join("Rae", "storyteller", table.hostToken);
	const ines = join("Ines", "player");
	const priya = join("Priya", "player");
	const teo = join("Teo", "player");
	const bram = join("Bram", "player");
	const juno = join("Juno", "player");
	const sora = join("Sora", "player");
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
			clientMessageId: `claim-${seatNumber}`,
		});
		if (!result.ok) throw new Error("claim failed");
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		inesToken: ines.token,
		inesSeatId: ines.participant.seatId,
		priyaToken: priya.token,
		teoToken: teo.token,
		soraToken: sora.token,
	};
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("view missing");
	return view as unknown as AnyView;
}

function openNomination(
	table: Table,
	token: string,
	nominatorSeat: number,
	nomineeSeat: number,
	clientMessageId = "nom-open",
) {
	return table.command(token, {
		type: "nomination.open",
		payload: { nominatorSeat, nomineeSeat },
		clientMessageId,
	});
}

describe("M1d.1 opening a nomination", () => {
	it("lists the nomination commands and opens a nomination with both seats, the default majority and a logged event that rebuilds", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, inesToken, priyaToken } = setup({
			dataDir,
		});

		const commands = listCommands();
		for (const [type, role] of NOMINATION_COMMANDS) {
			expect(commands).toContainEqual(
				expect.objectContaining({ type, role }),
			);
		}

		expect(openNomination(table, stToken, 1, 3)).toMatchObject({ ok: true });
		const expected = {
			nominatorSeat: 1,
			nomineeSeat: 3,
			noNominator: false,
			majority: 3,
			locked: false,
		};
		expect(viewOf(table, stToken).nomination).toMatchObject(expected);
		expect(viewOf(table, inesToken).nomination).toMatchObject(expected);
		expect(viewOf(table, priyaToken).nomination).toMatchObject(expected);
		expect(viewOf(table, stToken).nominationRequests ?? []).toEqual([]);
		table.close();

		const events = storedEvents(dataDir);
		const opened = events.find((event) => event.type === "nomination.open");
		expect(opened?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			nominatorSeat: 1,
			nomineeSeat: 3,
		});

		const reopened = createTable({ dataDir });
		expect(
			viewOf(reopened, stToken).nomination,
		).toMatchObject(expected);
		expect(
			viewOf(reopened, inesToken).nomination,
		).toMatchObject(expected);
		reopened.close();
	});

	it("changes nominator, nominee, No nominator and Majority before Countdown for every viewer", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken } = setup({ dataDir });

		expect(openNomination(table, stToken, 1, 3)).toMatchObject({ ok: true });

		expect(
			table.command(stToken, {
				type: "nomination.nominator",
				payload: { seatNumber: 5 },
				clientMessageId: "nom-nominator",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken).nomination).toMatchObject({
			nominatorSeat: 5,
			nomineeSeat: 3,
		});

		expect(
			table.command(stToken, {
				type: "nomination.nominee",
				payload: { seatNumber: 2 },
				clientMessageId: "nom-nominee",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken).nomination).toMatchObject({
			nominatorSeat: 5,
			nomineeSeat: 2,
		});

		expect(
			table.command(stToken, {
				type: "nomination.no-nominator",
				payload: { enabled: true },
				clientMessageId: "nom-no-nominator-on",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken).nomination).toMatchObject({
			nominatorSeat: 5,
			noNominator: true,
		});

		expect(
			table.command(stToken, {
				type: "nomination.no-nominator",
				payload: { enabled: false },
				clientMessageId: "nom-no-nominator-off",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken).nomination).toMatchObject({
			nominatorSeat: 5,
			noNominator: false,
		});

		expect(
			table.command(stToken, {
				type: "nomination.majority",
				payload: { majority: 4 },
				clientMessageId: "nom-majority",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toMatchObject({
			nominatorSeat: 5,
			nomineeSeat: 2,
			noNominator: false,
			majority: 4,
			locked: false,
		});
		expect(viewOf(table, inesToken).nomination).toMatchObject({
			majority: 4,
		});
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"nomination.open",
			"nomination.nominator",
			"nomination.nominee",
			"nomination.no-nominator",
			"nomination.no-nominator",
			"nomination.majority",
		]);
		expect(events[6]?.payload).toMatchObject({ seatNumber: 5 });
		expect(events[7]?.payload).toMatchObject({ seatNumber: 2 });
		expect(events[10]?.payload).toMatchObject({ majority: 4 });
	});

	it("Countdown locks the hands so later changes are rejected, and Close cancels the nomination", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken } = setup({ dataDir });

		expect(openNomination(table, stToken, 1, 2)).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "nomination.start",
				payload: {},
				clientMessageId: "nom-start",
			}),
		).toMatchObject({ ok: true });
		const locked = {
			nominatorSeat: 1,
			nomineeSeat: 2,
			noNominator: false,
			majority: 3,
			locked: true,
		};
		expect(viewOf(table, stToken).nomination).toMatchObject(locked);
		expect(viewOf(table, inesToken).nomination).toMatchObject(locked);

		for (const [type, payload, clientMessageId] of [
			["nomination.nominator", { seatNumber: 4 }, "locked-nominator"],
			["nomination.nominee", { seatNumber: 5 }, "locked-nominee"],
			["nomination.no-nominator", { enabled: true }, "locked-no-nominator"],
			["nomination.majority", { majority: 4 }, "locked-majority"],
		] as const) {
			expect(
				table.command(stToken, {
					type,
					payload,
					clientMessageId,
				}),
			).toMatchObject({ ok: false });
		}
		expect(viewOf(table, stToken).nomination).toMatchObject(locked);

		expect(openNomination(table, stToken, 4, 5, "locked-open")).toMatchObject({
			ok: false,
		});
		expect(viewOf(table, stToken).nomination).toMatchObject(locked);

		expect(
			table.command(stToken, {
				type: "nomination.close",
				payload: {},
				clientMessageId: "nom-close",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toBeUndefined();
		expect(viewOf(table, inesToken).nomination).toBeUndefined();
		table.close();

		const events = storedEvents(dataDir);
		expect(events.map((event) => event.type)).toEqual([
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"seat.claim",
			"nomination.open",
			"nomination.start",
			"nomination.close",
		]);
	});

	it("I nominate only sends a request for storyteller confirmation and is never delivered to players", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, inesSeatId, priyaToken, soraToken } =
			setup({ dataDir });

		expect(
			table.command(inesToken, {
				type: "nomination.request",
				payload: { nomineeSeat: 3 },
				clientMessageId: "nom-request",
			}),
		).toMatchObject({ ok: true });

		const stView = viewOf(table, stToken);
		expect(stView.nomination).toBeUndefined();
		expect(stView.nominationRequests).toEqual([
			expect.objectContaining({ nominatorSeat: 1, nomineeSeat: 3 }),
		]);
		for (const token of [inesToken, priyaToken, soraToken]) {
			const view = viewOf(table, token);
			expect(view.nomination).toBeUndefined();
			expect(view.nominationRequests).toBeUndefined();
			expect(JSON.stringify(view)).not.toContain("nominationRequests");
		}

		expect(
			table.command(inesToken, {
				type: "nomination.open",
				payload: { nominatorSeat: 1, nomineeSeat: 3 },
				clientMessageId: "player-open",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.command(soraToken, {
				type: "nomination.request",
				payload: { nomineeSeat: 3 },
				clientMessageId: "spectator-request",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		expect(
			openNomination(table, stToken, 1, 3, "storyteller-confirm"),
		).toMatchObject({ ok: true });
		const confirmed = viewOf(table, stToken);
		expect(confirmed.nomination).toMatchObject({
			nominatorSeat: 1,
			nomineeSeat: 3,
		});
		expect(confirmed.nominationRequests ?? []).toEqual([]);
		expect(viewOf(table, priyaToken).nomination).toMatchObject({
			nominatorSeat: 1,
			nomineeSeat: 3,
		});
		table.close();

		const events = storedEvents(dataDir);
		const request = events.find(
			(event) => event.type === "nomination.request",
		);
		expect(request?.payload).toMatchObject({
			actorSeatId: inesSeatId,
			actorName: "Ines",
			nomineeSeat: 3,
		});
	});

	it("undoes the latest nomination action like any storyteller action", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken } = setup({ dataDir });

		expect(openNomination(table, stToken, 1, 3)).toMatchObject({ ok: true });
		const pendingOpen = table.pendingUndo(stToken);
		if (!pendingOpen.ok || !pendingOpen.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pendingOpen.action.type).toBe("nomination.open");
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: pendingOpen.action.seq },
				clientMessageId: "undo-open",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toBeUndefined();
		expect(viewOf(table, inesToken).nomination).toBeUndefined();

		expect(
			openNomination(table, stToken, 2, 4, "reopen-after-undo"),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "nomination.majority",
				payload: { majority: 5 },
				clientMessageId: "set-majority-to-undo",
			}),
		).toMatchObject({ ok: true });
		const pendingMajority = table.pendingUndo(stToken);
		if (!pendingMajority.ok || !pendingMajority.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pendingMajority.action.type).toBe("nomination.majority");
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: pendingMajority.action.seq },
				clientMessageId: "undo-majority",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toMatchObject({
			nominatorSeat: 2,
			nomineeSeat: 4,
			majority: 3,
		});
		table.close();
	});

	it("keeps the nomination and pending requests on the right seats when seats move or are removed", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken } = setup({
			dataDir,
			seatCount: 7,
		});

		expect(
			table.command(inesToken, {
				type: "nomination.request",
				payload: { nomineeSeat: 4 },
				clientMessageId: "remap-request",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "seat.reorder",
				payload: { seatNumber: 4, direction: "down" },
				clientMessageId: "remap-reorder-request",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nominationRequests).toEqual([
			expect.objectContaining({ nominatorSeat: 1, nomineeSeat: 5 }),
		]);

		expect(openNomination(table, stToken, 1, 3)).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "seat.reorder",
				payload: { seatNumber: 1, direction: "down" },
				clientMessageId: "remap-reorder-nominator",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toMatchObject({
			nominatorSeat: 2,
			nomineeSeat: 3,
		});

		expect(
			table.command(stToken, {
				type: "seat.remove",
				payload: { seatNumber: 1 },
				clientMessageId: "remap-remove-before",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toMatchObject({
			nominatorSeat: 1,
			nomineeSeat: 2,
		});

		expect(
			table.command(stToken, {
				type: "seat.remove",
				payload: { seatNumber: 1 },
				clientMessageId: "remap-remove-nominator",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toBeUndefined();
		table.close();
	});

	it("clears the nomination, its hands, its count and pending requests when the day ends at dusk", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken, soraToken } = setup({
			dataDir,
		});

		expect(openNomination(table, stToken, 1, 2)).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "nomination.majority",
				payload: { majority: 4 },
				clientMessageId: "dusk-majority",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(inesToken, {
				type: "nomination.request",
				payload: { nomineeSeat: 4 },
				clientMessageId: "dusk-request",
			}),
		).toMatchObject({ ok: true });

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "dusk",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken, soraToken]) {
			const view = viewOf(table, token);
			expect(view.nomination).toBeUndefined();
			expect(JSON.stringify(view)).not.toContain("nominatorSeat");
			expect(JSON.stringify(view)).not.toContain("nomineeSeat");
		}
		expect(viewOf(table, stToken).nominationRequests ?? []).toEqual([]);

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "dawn",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, priyaToken]) {
			expect(viewOf(table, token).nomination).toBeUndefined();
		}

		expect(
			openNomination(table, stToken, 2, 4, "next-day-open"),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nomination).toMatchObject({
			nominatorSeat: 2,
			nomineeSeat: 4,
			majority: 3,
			locked: false,
		});
		table.close();
	});
});

describe("PT4 nomination requests", () => {
	function request(
		table: Table,
		token: string,
		nomineeSeat: number,
		clientMessageId: string,
	) {
		return table.command(token, {
			type: "nomination.request",
			payload: { nomineeSeat },
			clientMessageId,
		});
	}

	function reject(table: Table, token: string, requestId: string) {
		return table.command(token, {
			type: "nomination.reject",
			payload: { requestId },
			clientMessageId: `reject-${requestId}`,
		});
	}

	it("refuses a nomination request at night and records nothing", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken } = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "pt4-night",
			}),
		).toMatchObject({ ok: true });
		expect(request(table, inesToken, 3, "pt4-night-request")).toMatchObject({
			ok: false,
			code: "NOMINATION_LOCKED",
		});
		expect(viewOf(table, stToken).nominationRequests ?? []).toEqual([]);

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "pt4-dawn",
			}),
		).toMatchObject({ ok: true });
		expect(request(table, inesToken, 3, "pt4-day-request")).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, stToken).nominationRequests).toEqual([
			expect.objectContaining({ nominatorSeat: 1, nomineeSeat: 3 }),
		]);
		table.close();

		const events = storedEvents(dataDir);
		expect(events.filter((event) => event.type === "nomination.request")).toHaveLength(
			1,
		);
	});

	it("Reject removes the request from every storyteller, tells only the nominator, and Undo brings it back", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken, teoToken } = setup({
			dataDir,
		});
		const second = table.join({
			name: "Wren",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!second.ok) throw new Error("second storyteller failed to join");
		const others = [priyaToken, teoToken];

		expect(request(table, inesToken, 3, "pt4-ines")).toMatchObject({ ok: true });
		expect(request(table, priyaToken, 4, "pt4-priya")).toMatchObject({ ok: true });
		const before = viewOf(table, stToken).nominationRequests ?? [];
		expect(before.map((item) => item.nominatorSeat)).toEqual([1, 2]);
		const inesRequest = before[0]?.id;
		if (!inesRequest) throw new Error("request id missing");

		// Only a storyteller rejects, and only a waiting request.
		expect(reject(table, teoToken, inesRequest)).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		expect(reject(table, stToken, "nomination-request-none")).toMatchObject({
			ok: false,
			code: "INVALID_NOMINATION",
		});

		expect(reject(table, stToken, inesRequest)).toMatchObject({ ok: true });
		const waiting = [
			expect.objectContaining({ nominatorSeat: 2, nomineeSeat: 4 }),
		];
		for (const storyteller of [stToken, second.token]) {
			const view = viewOf(table, storyteller);
			expect(view.nominationRequests).toEqual(waiting);
			expect(JSON.stringify(view)).not.toContain("declinedNominations");
		}
		expect(
			table.command(stToken, {
				type: "nomination.reject",
				payload: { requestId: inesRequest },
				clientMessageId: "pt4-reject-again",
			}),
		).toMatchObject({
			ok: false,
			code: "INVALID_NOMINATION",
		});

		// The nominator learns of it; nobody else does.
		expect(viewOf(table, inesToken).declinedNominations).toEqual([
			{ nomineeSeat: 3 },
		]);
		expect(JSON.stringify(viewOf(table, inesToken))).not.toContain(
			"nominationRequests",
		);
		for (const token of others) {
			const view = viewOf(table, token);
			expect(JSON.stringify(view)).not.toContain("declinedNominations");
			expect(JSON.stringify(view)).not.toContain("nominationRequests");
		}

		// Rejecting is a logged storyteller action that Undo reverts for everyone.
		const pending = table.pendingUndo(stToken);
		if (!pending.ok || !pending.action) {
			throw new Error("expected a pending undo action");
		}
		expect(pending.action).toMatchObject({
			type: "nomination.reject",
			actorName: "Rae",
			description: "Rae rejected a nomination request",
		});
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: pending.action.seq },
				clientMessageId: "pt4-undo-reject",
			}),
		).toMatchObject({ ok: true });
		const restored = [
			expect.objectContaining({ nominatorSeat: 1, nomineeSeat: 3 }),
			expect.objectContaining({ nominatorSeat: 2, nomineeSeat: 4 }),
		];
		for (const storyteller of [stToken, second.token]) {
			expect(viewOf(table, storyteller).nominationRequests).toEqual(restored);
		}
		expect(viewOf(table, inesToken).declinedNominations).toBeUndefined();
		table.close();

		const rejectEvents = storedEvents(dataDir).filter(
			(event) => event.type === "nomination.reject",
		);
		expect(rejectEvents).toHaveLength(1);
		expect(rejectEvents[0]?.payload).toMatchObject({
			actorName: "Rae",
			requestId: inesRequest,
		});
	});

	it("a decline is rebuilt from the log, outlives confirming another request, and clears when the player asks again", () => {
		const dataDir = tempDataDir();
		const { table, stToken, inesToken, priyaToken } = setup({ dataDir });

		expect(request(table, inesToken, 3, "pt4-again-1")).toMatchObject({ ok: true });
		const requestId =
			(viewOf(table, stToken).nominationRequests ?? [])[0]?.id ?? "";
		expect(reject(table, stToken, requestId)).toMatchObject({ ok: true });
		table.close();

		// The decline is in the log, so a restarted host rebuilds it.
		const restarted = createTable({ dataDir });
		const restartedToken = stToken;
		expect(viewOf(restarted, restartedToken).nominationRequests ?? []).toEqual(
			[],
		);
		expect(viewOf(restarted, inesToken).declinedNominations).toEqual([
			{ nomineeSeat: 3 },
		]);

		// Confirming another request opens the nomination and leaves the notice.
		expect(request(restarted, priyaToken, 4, "pt4-other")).toMatchObject({
			ok: true,
		});
		expect(
			openNomination(restarted, restartedToken, 2, 4, "pt4-confirm-other"),
		).toMatchObject({ ok: true });
		expect(viewOf(restarted, restartedToken).nominationRequests ?? []).toEqual(
			[],
		);
		expect(viewOf(restarted, inesToken).declinedNominations).toEqual([
			{ nomineeSeat: 3 },
		]);
		expect(
			restarted.command(restartedToken, {
				type: "nomination.close",
				payload: {},
				clientMessageId: "pt4-close",
			}),
		).toMatchObject({ ok: true });
		expect(request(restarted, inesToken, 5, "pt4-again-2")).toMatchObject({
			ok: true,
		});
		expect(viewOf(restarted, inesToken).declinedNominations).toBeUndefined();
		expect(viewOf(restarted, restartedToken).nominationRequests).toEqual([
			expect.objectContaining({ nominatorSeat: 1, nomineeSeat: 5 }),
		]);

		// Dusk clears waiting requests and the notice of a declined one.
		expect(request(restarted, priyaToken, 4, "pt4-dusk-priya")).toMatchObject({
			ok: true,
		});
		const duskId = (viewOf(restarted, restartedToken).nominationRequests ?? [])
			.find((item) => item.nominatorSeat === 1)
			?.id;
		if (!duskId) throw new Error("request id missing");
		expect(reject(restarted, restartedToken, duskId)).toMatchObject({ ok: true });
		expect(
			restarted.command(restartedToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "pt4-dusk",
			}),
		).toMatchObject({ ok: true });
		expect(
			viewOf(restarted, restartedToken).nominationRequests ?? [],
		).toEqual([]);
		expect(viewOf(restarted, inesToken).declinedNominations).toBeUndefined();
		restarted.close();
	});
});
