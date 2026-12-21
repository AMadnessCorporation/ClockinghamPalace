import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable, type Table } from "../packages/host/src/index.js";
import { root, runCommand, startHostProcess } from "./helpers/desktop-host.js";

type PresenceTable = Table & {
	setParticipantConnected: (seatId: string, connected: boolean) => void;
};

type Token = { id: string; name: string; type: string };

type SeatView = {
	seatNumber: number;
	character?: Token;
	shrouded?: boolean;
	reminders?: Array<{ id: string; kind: string; text: string }>;
};

type ParticipantView = {
	name: string;
	role: string;
	disconnected?: boolean;
};

type AnyView = {
	participants: ParticipantView[];
	seats: SeatView[];
	phase: string;
	[key: string]: unknown;
};

const CLAIRVOYANT: Token = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};

const tempDirs: string[] = [];
const tables: Table[] = [];
let commandCounter = 0;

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

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-restart-"));
	tempDirs.push(dir);
	return dir;
}

function track(table: Table): Table {
	tables.push(table);
	return table;
}

function cmd(table: Table, token: string, type: string, payload: Record<string, unknown> = {}) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `restart-${commandCounter}-${type}`,
	});
}

function joinAs(table: Table, name: string, role: "storyteller" | "player") {
	const result = table.join({
		name,
		role,
		...(role === "storyteller" ? { hostToken: table.hostToken } : {}),
	});
	if (!result.ok) throw new Error(`join failed for ${name}`);
	return { token: result.token, seatId: result.participant.seatId };
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("view missing");
	return view as unknown as AnyView;
}

function seatOf(view: AnyView, seatNumber: number): SeatView | undefined {
	return view.seats.find((seat) => seat.seatNumber === seatNumber);
}

/** A storyteller's view of the table, through a fresh storyteller session. */
function storytellerView(table: Table): AnyView {
	return viewOf(table, joinAs(table, "Nova", "storyteller").token);
}

/** What a screen shows, without the identifiers that differ between tables. */
function shown(view: AnyView): Record<string, unknown> {
	const { tableId, gameId, hostToken, ...rest } = view;
	return { ...rest, participants: [], seats: rest.seats };
}

/**
 * A table mid-game: a storyteller, two seated players, and a token, a reminder
 * and a shroud on seat 1, closed the way a host leaves its data folder.
 */
function fillTable(dataDir: string) {
	const table = track(
		createTable({ name: "Thornfield", seatCount: 5, dataDir }),
	);
	const st = joinAs(table, "Rae", "storyteller");
	const ines = joinAs(table, "Ines", "player");
	const teo = joinAs(table, "Teo", "player");
	expect(cmd(table, ines.token, "seat.claim", { seatNumber: 1 })).toMatchObject({
		ok: true,
	});
	expect(cmd(table, teo.token, "seat.claim", { seatNumber: 2 })).toMatchObject({
		ok: true,
	});
	const connected = table as PresenceTable;
	for (const person of [st, ines, teo]) {
		connected.setParticipantConnected(person.seatId, true);
	}
	expect(
		cmd(table, st.token, "character.assign", {
			seatNumber: 1,
			character: CLAIRVOYANT,
		}),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, st.token, "reminder.add", {
			seatNumber: 1,
			reminder: { kind: "custom", text: "Checked" },
		}),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, st.token, "shroud.set", {
			seatNumber: 1,
			shrouded: true,
			publish: true,
		}),
	).toMatchObject({ ok: true });
	expect(cmd(table, st.token, "phase.set", { phase: "night" })).toMatchObject({
		ok: true,
	});
	const filled = {
		tableId: table.tableId,
		gameId: table.gameId,
		tokens: { st: st.token, ines: ines.token, teo: teo.token },
	};
	table.close();
	return filled;
}

describe("a table that was stopped and started again", () => {
	beforeAll(async () => {
		await runCommand("npm run build", [], { cwd: root, shell: true });
	}, 200_000);

	async function startStoppedTable(dataDir: string) {
		const host = await startHostProcess(["--port", "0", "--data-dir", dataDir], {
			env: { CLOCKINGHAM_EXIT_ON_STDIN_CLOSE: "1" },
			stdin: "pipe",
		});
		await host.waitFor(/Host link: /);
		return host;
	}

	it("starts with an empty game, keeping only the table's identity", async () => {
		const dataDir = tempDataDir();
		const filled = fillTable(dataDir);
		const host = await startStoppedTable(dataDir);
		// Stop table in the desktop app closes the host's standard input.
		host.child.stdin?.end();
		expect(await host.exited).toBe(0);

		const restarted = track(createTable({ dataDir }));
		// Browsers remember names by the table id, so it must survive.
		expect(restarted.tableId).toBe(filled.tableId);
		expect(restarted.gameId).not.toBe(filled.gameId);
		expect(restarted.publicState().name).toBe("Thornfield");
		expect(restarted.publicState().participants).toEqual([]);

		const fresh = track(createTable({ name: "Thornfield", seatCount: 5 }));
		const restartedView = storytellerView(restarted);
		expect(shown(restartedView)).toEqual(shown(storytellerView(fresh)));
		expect(restartedView.seats).toHaveLength(5);
	}, 60_000);

	it("resumes the saved game when the host dies without being stopped", async () => {
		const dataDir = tempDataDir();
		const filled = fillTable(dataDir);
		const host = await startStoppedTable(dataDir);
		host.child.kill("SIGKILL");
		await host.exited;

		const resumed = track(createTable({ dataDir }));
		expect(resumed.tableId).toBe(filled.tableId);
		expect(resumed.gameId).toBe(filled.gameId);
		const view = storytellerView(resumed);
		expect(view.phase).toBe("night");
		expect(seatOf(view, 1)?.character).toEqual(CLAIRVOYANT);
		expect(seatOf(view, 1)?.reminders).toHaveLength(1);
		expect(seatOf(view, 1)?.shrouded).toBe(true);
	}, 60_000);
});

describe("people saved by a host that was not stopped", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-01-01T12:00:00.000Z"));
	});

	it("are shown disconnected straight away and removed after 2 minutes", () => {
		const dataDir = tempDataDir();
		const filled = fillTable(dataDir);
		const resumed = track(createTable({ dataDir }));

		const before = resumed.publicState().participants;
		expect(before.map((person) => person.name).sort()).toEqual([
			"Ines",
			"Rae",
			"Teo",
		]);
		expect(before.every((person) => person.disconnected)).toBe(true);

		vi.advanceTimersByTime(120_000);
		expect(resumed.publicState().participants).toEqual([]);
		for (const token of Object.values(filled.tokens)) {
			expect(resumed.verifySession(token)).toBeNull();
		}
		// The seat's game state stays, and the table stays up.
		const view = storytellerView(resumed);
		expect(seatOf(view, 1)?.character).toEqual(CLAIRVOYANT);
		expect(view.phase).toBe("night");
		expect(
			resumed.join({ name: "Rae", role: "storyteller", hostToken: resumed.hostToken }),
		).toMatchObject({ ok: true });
	});

	it("stay when they reconnect before the 2 minutes are up", () => {
		const dataDir = tempDataDir();
		const filled = fillTable(dataDir);
		const resumed = track(createTable({ dataDir }));
		const saved = resumed.verifySession(filled.tokens.ines);
		if (!saved) throw new Error("Ines was not saved");
		(resumed as PresenceTable).setParticipantConnected(saved.seatId, true);

		vi.advanceTimersByTime(120_000);
		const after = resumed.publicState().participants;
		expect(after.map((person) => person.name)).toEqual(["Ines"]);
		expect(after[0]?.disconnected).not.toBe(true);
	});
});
