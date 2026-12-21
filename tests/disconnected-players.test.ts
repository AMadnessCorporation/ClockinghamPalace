import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTable, type Table } from "../packages/host/src/index.js";

type PresenceTable = Table & {
	setParticipantConnected: (seatId: string, connected: boolean) => void;
	setTunnelsUp: (up: boolean) => void;
};

type Token = { id: string; name: string; type: string };

type SeatView = {
	seatNumber: number;
	character?: Token;
	shownCharacter?: Token;
	reminders?: Array<{ id: string; kind: string; text: string }>;
	shrouded?: boolean;
	ghostVoteUsed?: boolean;
	alignment?: "good" | "evil";
};

type ParticipantView = {
	name: string;
	role: string;
	seatNumber: number | null;
	disconnected?: boolean;
};

type NightCardView = {
	id: string;
	message: Array<Record<string, unknown>>;
};

type AnyView = {
	participants: ParticipantView[];
	seats: SeatView[];
	nightCards?: NightCardView[];
	[key: string]: unknown;
};

type Joined = {
	token: string;
	seatId: string;
	name: string;
};

type StoredEvent = {
	type: string;
	payload: Record<string, unknown>;
};

const CLAIRVOYANT: Token = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};
const NIGHT_MESSAGE = [{ kind: "text", text: "Night secret for seat one" }];

const tempDirs: string[] = [];
const tables: Table[] = [];
let commandCounter = 0;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.parse("2026-01-01T12:00:00.000Z"));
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

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-disconnected-"));
	tempDirs.push(dir);
	return dir;
}

function track(table: Table): Table {
	tables.push(table);
	return table;
}

function storedEvents(dataDir: string): StoredEvent[] {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
	try {
		const rows = db
			.prepare("SELECT type, payload_json FROM events ORDER BY seq")
			.all() as unknown as Array<{
			type: string;
			payload_json: string;
		}>;
		return rows.map((row) => ({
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
	const table = track(
		createTable({
			name: "Thornfield",
			seatCount: options.seatCount ?? 5,
			dataDir: options.dataDir,
		}),
	);
	const join = (
		name: string,
		role: "storyteller" | "player",
		hostToken?: string,
	): Joined => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error(`join failed for ${name}`);
		return {
			token: result.token,
			seatId: result.participant.seatId,
			name,
		};
	};
	const claim = (person: Joined, seatNumber: number) => {
		const result = cmd(table, person.token, "seat.claim", { seatNumber });
		expect(result, `${person.name} claims seat ${seatNumber}`).toMatchObject({
			ok: true,
		});
	};
	return { table, join, claim };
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
		clientMessageId: `m1j1-${commandCounter}-${type}`,
	});
}

function presence(table: Table): PresenceTable {
	return table as PresenceTable;
}

function connect(table: Table, ...people: Joined[]): void {
	for (const person of people) {
		presence(table).setParticipantConnected(person.seatId, true);
	}
}

function disconnect(table: Table, ...people: Joined[]): void {
	for (const person of people) {
		presence(table).setParticipantConnected(person.seatId, false);
	}
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("view missing");
	return view as unknown as AnyView;
}

function seatOf(
	table: Table,
	token: string,
	seatNumber: number,
): SeatView | undefined {
	return viewOf(table, token).seats.find(
		(seat) => seat.seatNumber === seatNumber,
	);
}

function participantOf(view: AnyView, name: string): ParticipantView | undefined {
	return view.participants.find((participant) => participant.name === name);
}

function giveSeatOneGameState(table: Table, stToken: string, inesToken: string) {
	expect(
		cmd(table, stToken, "character.assign", {
			seatNumber: 1,
			character: CLAIRVOYANT,
		}),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "reminder.add", {
			seatNumber: 1,
			reminder: { kind: "custom", text: "Checked" },
		}),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "shroud.set", {
			seatNumber: 1,
			shrouded: true,
			publish: true,
		}),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "alignment.set", {
			seatNumber: 1,
			alignment: "good",
		}),
	).toMatchObject({ ok: true });
	// Spend seat 1's ghost vote with a real nomination sweep at 0.25 s steps.
	expect(
		cmd(table, stToken, "nomination.speed", { seconds: 0.25 }),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "nomination.open", {
			nominatorSeat: 1,
			nomineeSeat: 2,
		}),
	).toMatchObject({ ok: true });
	expect(cmd(table, stToken, "nomination.start")).toMatchObject({ ok: true });
	vi.advanceTimersByTime(3000);
	expect(
		cmd(table, inesToken, "nomination.hand", { raised: true }),
	).toMatchObject({ ok: true });
	vi.advanceTimersByTime(750);
	vi.advanceTimersByTime(250);
	expect(seatOf(table, stToken, 1)?.ghostVoteUsed).toBe(true);
	expect(cmd(table, stToken, "nomination.close")).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "phase.set", { phase: "night" }),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "seat.wake", { seatNumbers: [1] }),
	).toMatchObject({ ok: true });
	expect(
		cmd(table, stToken, "night-card.send", {
			recipientNames: ["Ines"],
			message: NIGHT_MESSAGE,
		}),
	).toMatchObject({ ok: true });
	expect(cmd(table, stToken, "distribute")).toMatchObject({ ok: true });
}

function expectSeatOneState(
	table: Table,
	token: string,
	options: { playerSeesState: boolean; cardVisible: boolean },
) {
	const seat = seatOf(table, token, 1);
	if (options.playerSeesState) {
		expect(seat).toMatchObject({
			seatNumber: 1,
			shownCharacter: CLAIRVOYANT,
			shrouded: true,
			ghostVoteUsed: true,
			alignment: "good",
		});
	} else {
		expect(seat).toMatchObject({
			seatNumber: 1,
			character: CLAIRVOYANT,
			reminders: [expect.objectContaining({ text: "Checked" })],
			shrouded: true,
			ghostVoteUsed: true,
			alignment: "good",
		});
	}
	const view = viewOf(table, token);
	if (options.cardVisible) {
		expect(
			view.nightCards?.some((card) =>
				JSON.stringify(card.message).includes("Night secret for seat one"),
			),
		).toBe(true);
	}
}

describe("M1j.1 disconnected players", () => {
	it("marks a participant disconnected after 15 seconds without an open socket, in everyone's view, and connected again as soon as they reconnect", () => {
		const { table, join, claim } = setup({ dataDir: tempDataDir() });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const kit = join("Kit", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo, kit, sora);

		disconnect(table, ines);
		vi.advanceTimersByTime(14_999);
		for (const viewer of [st, ines, teo, kit, sora]) {
			expect(
				participantOf(viewOf(table, viewer.token), "Ines")?.disconnected,
				`${viewer.name} before 15 s`,
			).not.toBe(true);
		}

		vi.advanceTimersByTime(1);
		for (const viewer of [st, ines, teo, kit, sora]) {
			expect(
				participantOf(viewOf(table, viewer.token), "Ines")?.disconnected,
				`${viewer.name} at 15 s`,
			).toBe(true);
		}

		connect(table, ines);
		for (const viewer of [st, ines, teo, kit, sora]) {
			expect(
				participantOf(viewOf(table, viewer.token), "Ines")?.disconnected,
				`${viewer.name} after reconnect`,
			).not.toBe(true);
		}
	});

	it("does not remove disconnected players or spectators before 2 minutes and logs removals outside the storyteller actions", () => {
		const dataDir = tempDataDir();
		const { table, join, claim } = setup({ dataDir });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo, sora);

		// Exactly half of the four connected participants drop: no mass-drop pause.
		disconnect(table, ines, sora);
		vi.advanceTimersByTime(15_000);
		expect(participantOf(viewOf(table, st.token), "Ines")?.disconnected).toBe(
			true,
		);
		expect(participantOf(viewOf(table, st.token), "Sora")?.disconnected).toBe(
			true,
		);

		vi.advanceTimersByTime(119_999);
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(table.verifySession(sora.token)).not.toBeNull();
		expect(table.join({ name: "Ines", role: "player" })).toMatchObject({
			ok: false,
			code: "NAME_TAKEN",
		});
		expect(
			storedEvents(dataDir).some((event) => event.type === "participant.remove"),
		).toBe(false);
	});

	it("keeps a disconnected player, spectator or storyteller until the full 2 minutes pass, then rejects the old token and frees the name with no rejoin block", () => {
		const dataDir = tempDataDir();
		const { table, join, claim } = setup({ dataDir });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo, sora);

		disconnect(table, ines, sora);
		vi.advanceTimersByTime(15_000 + 119_999);
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(table.verifySession(sora.token)).not.toBeNull();

		vi.advanceTimersByTime(1);
		expect(table.verifySession(ines.token)).toBeNull();
		expect(table.viewFor(ines.token)).toBeNull();
		expect(table.verifySession(sora.token)).toBeNull();
		expect(table.viewFor(sora.token)).toBeNull();
		expect(
			table.publicState().participants.map((person) => person.name),
		).not.toContain("Ines");
		expect(
			table.publicState().participants.map((person) => person.name),
		).not.toContain("Sora");
		const removals = storedEvents(dataDir).filter(
			(event) => event.type === "participant.remove",
		);
		expect(removals).toHaveLength(2);
		expect(removals.map((event) => event.payload.name).sort()).toEqual([
			"Ines",
			"Sora",
		]);
		// Not a storyteller action: nothing new to undo after the removal.
		expect(table.pendingUndo(st.token)).toEqual({ ok: true, action: null });

		const reinvited = table.join({ name: "Ines", role: "player" });
		expect(reinvited).toMatchObject({ ok: true });
		const spectatorAgain = table.join({ name: "Sora", role: "player" });
		expect(spectatorAgain).toMatchObject({ ok: true });

		// Storytellers get the same treatment: disconnected after 15 seconds and
		// removed after 2 minutes, with the old token rejected and the name free.
		disconnect(table, st);
		vi.advanceTimersByTime(15_000);
		expect(participantOf(viewOf(table, teo.token), "Rae")?.disconnected).toBe(
			true,
		);
		vi.advanceTimersByTime(120_000);
		expect(table.verifySession(st.token)).toBeNull();
		expect(
			table.publicState().participants.some((person) => person.name === "Rae"),
		).toBe(false);
		const storytellerAgain = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		expect(storytellerAgain).toMatchObject({ ok: true });
	});

	it("keeps the table working with no storyteller connected and lets a storyteller rejoin through the storyteller link", () => {
		const dataDir = tempDataDir();
		const { table, join, claim } = setup({ dataDir });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo);
		expect(
			cmd(table, st.token, "character.assign", {
				seatNumber: 1,
				character: CLAIRVOYANT,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, st.token, "distribute")).toMatchObject({ ok: true });
		expect(
			cmd(table, st.token, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		const gameId = table.gameId;

		disconnect(table, st);
		vi.advanceTimersByTime(15_000);
		for (const viewer of [ines, teo]) {
			expect(
				participantOf(viewOf(table, viewer.token), "Rae")?.disconnected,
				`${viewer.name} sees the storyteller disconnected`,
			).toBe(true);
		}

		// Players keep taking actions while the storyteller is away.
		expect(
			cmd(table, ines.token, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, {
				channel: "public",
				text: "still at the table",
			}),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, ines.token, "phase.set", { phase: "day" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(seatOf(table, ines.token, 1)?.shownCharacter).toEqual(CLAIRVOYANT);

		vi.advanceTimersByTime(120_000);
		expect(table.verifySession(st.token)).toBeNull();
		expect(table.publicState().participants.map((person) => person.name)).toEqual(
			["Ines", "Teo"],
		);
		expect(table.publicState().storytellerName).toBeNull();
		expect(table.gameId).toBe(gameId);
		expect(table.publicState().seatCount).toBe(5);
		// The host and table keep running: players stay seated with their state.
		expect(participantOf(viewOf(table, ines.token), "Ines")).toMatchObject({
			role: "player",
			seatNumber: 1,
		});
		expect(seatOf(table, ines.token, 1)?.shownCharacter).toEqual(CLAIRVOYANT);
		expect(viewOf(table, ines.token).phase).toBe("night");
		expect(viewOf(table, ines.token).raisedHands).toEqual([1]);
		expect(JSON.stringify(table.textFor(ines.token))).toContain(
			"still at the table",
		);
		expect(
			cmd(table, teo.token, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		// A storyteller command from the old, stale token is refused.
		expect(cmd(table, st.token, "seat.add")).toMatchObject({
			ok: false,
			code: "UNAUTHORIZED",
		});
		expect(table.viewFor(st.token)).toBeNull();

		// The storyteller rejoins through the storyteller link and sees the same table.
		const back = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		expect(back).toMatchObject({ ok: true });
		if (!back.ok) return;
		expect(seatOf(table, back.token, 1)?.character).toEqual(CLAIRVOYANT);
		expect(viewOf(table, back.token).phase).toBe("night");
		expect(viewOf(table, back.token).distributed).toBe(true);
		expect(viewOf(table, back.token).raisedHands).toEqual([1, 2]);
		expect(table.publicState().storytellerName).toBe("Rae");
		table.close();
	});

	it("cancels the removal when a disconnected participant reconnects before the 2 minutes are up", () => {
		const dataDir = tempDataDir();
		const { table, join, claim } = setup({ dataDir });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const bram = join("Bram", "player");
		claim(ines, 1);
		claim(teo, 2);
		claim(bram, 3);
		connect(table, st, ines, teo, bram);

		disconnect(table, ines);
		vi.advanceTimersByTime(15_000 + 60_000);
		expect(participantOf(viewOf(table, st.token), "Ines")?.disconnected).toBe(
			true,
		);
		connect(table, ines);
		expect(
			participantOf(viewOf(table, st.token), "Ines")?.disconnected,
		).not.toBe(true);
		vi.advanceTimersByTime(120_000);
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(
			participantOf(viewOf(table, st.token), "Ines")?.disconnected,
		).not.toBe(true);
		expect(
			storedEvents(dataDir).some(
				(event) => event.type === "participant.remove",
			),
		).toBe(false);
	});

	it("pauses and restarts the 2-minute removal timers when more than half the connected participants drop within 15 seconds", () => {
		const { table, join, claim } = setup({ dataDir: tempDataDir() });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const bram = join("Bram", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		claim(bram, 3);
		connect(table, st, ines, teo, bram, sora);
		presence(table).setTunnelsUp(true);

		// Every client drops within the same 15 seconds: more than half of five.
		disconnect(table, st, ines, teo, bram, sora);
		vi.advanceTimersByTime(15_000);
		for (const viewer of [st, ines, teo, bram, sora]) {
			expect(
				participantOf(viewOf(table, viewer.token), viewer.name)?.disconnected,
			).toBe(true);
		}
		// Timers are paused: well past two minutes nobody is removed.
		vi.advanceTimersByTime(240_000);
		for (const person of [st, ines, teo, bram, sora]) {
			expect(table.verifySession(person.token), person.name).not.toBeNull();
		}

		// Fewer than half reconnected: timers stay paused.
		connect(table, st, teo);
		vi.advanceTimersByTime(240_000);
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(table.verifySession(bram.token)).not.toBeNull();
		expect(table.verifySession(sora.token)).not.toBeNull();

		// Half the table (3 of 5) is connected: remaining timers restart from full.
		connect(table, ines);
		vi.advanceTimersByTime(119_999);
		expect(table.verifySession(bram.token)).not.toBeNull();
		expect(table.verifySession(sora.token)).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(table.verifySession(bram.token)).toBeNull();
		expect(table.verifySession(sora.token)).toBeNull();
		expect(table.verifySession(st.token)).not.toBeNull();
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(table.verifySession(teo.token)).not.toBeNull();
	});

	it("pauses removal timers while the host is replacing a tunnel and restarts them only once tunnels are up and at least half the table has reconnected", () => {
		const { table, join, claim } = setup({ dataDir: tempDataDir() });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const bram = join("Bram", "player");
		claim(ines, 1);
		claim(teo, 2);
		claim(bram, 3);
		connect(table, st, ines, teo, bram);
		presence(table).setTunnelsUp(true);

		// A single player drops, then the host starts replacing a tunnel.
		disconnect(table, ines);
		vi.advanceTimersByTime(15_000);
		expect(participantOf(viewOf(table, st.token), "Ines")?.disconnected).toBe(
			true,
		);
		presence(table).setTunnelsUp(false);
		vi.advanceTimersByTime(240_000);
		expect(table.verifySession(ines.token)).not.toBeNull();

		// Tunnels are up and at least half the table is connected: the timer
		// restarts from a full 2 minutes.
		presence(table).setTunnelsUp(true);
		vi.advanceTimersByTime(119_999);
		expect(table.verifySession(ines.token)).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(table.verifySession(ines.token)).toBeNull();
	});

	it("restarts paused timers after a mass drop only when both tunnels are up and at least half the table has reconnected", () => {
		const { table, join, claim } = setup({ dataDir: tempDataDir() });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const bram = join("Bram", "player");
		claim(ines, 1);
		claim(teo, 2);
		claim(bram, 3);
		connect(table, st, ines, teo, bram);

		disconnect(table, st, ines, teo, bram);
		presence(table).setTunnelsUp(false);
		vi.advanceTimersByTime(15_000);
		// One of four reconnects (less than half) and the tunnels come up:
		// timers stay paused.
		connect(table, st);
		presence(table).setTunnelsUp(true);
		vi.advanceTimersByTime(240_000);
		expect(table.verifySession(ines.token)).not.toBeNull();
		expect(table.verifySession(teo.token)).not.toBeNull();
		expect(table.verifySession(bram.token)).not.toBeNull();

		// The second reconnection reaches half of the table: timers restart.
		connect(table, ines);
		vi.advanceTimersByTime(119_999);
		expect(table.verifySession(teo.token)).not.toBeNull();
		expect(table.verifySession(bram.token)).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(table.verifySession(teo.token)).toBeNull();
		expect(table.verifySession(bram.token)).toBeNull();
	});

	it("keeps the seat's game state when unseating and when removing automatically, and lets a seatless player claim it mid-game", () => {
		const { table, join, claim } = setup({ dataDir: tempDataDir() });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const kit = join("Kit", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo, kit, sora);
		giveSeatOneGameState(table, st.token, ines.token);

		// Unseating keeps the seat's character, reminders, shroud, ghost vote,
		// alignment and night card history.
		expect(
			cmd(table, st.token, "seat.unseat", { seatNumber: 1 }),
		).toMatchObject({ ok: true });
		expect(
			table
				.viewFor(st.token)
				?.participants.find((p) => p.name === "Ines"),
		).toMatchObject({ role: "spectator", seatNumber: null });
		expect(
			table.publicState().participants.some((p) => p.name === "Ines"),
		).toBe(false);
		expectSeatOneState(table, st.token, {
			playerSeesState: false,
			cardVisible: true,
		});

		// The seatless player can claim the open seat with game state while
		// seating is locked, and sees what that seat's player sees.
		const reclaim = cmd(table, ines.token, "seat.claim", { seatNumber: 1 });
		expect(reclaim).toMatchObject({ ok: true });
		expectSeatOneState(table, ines.token, {
			playerSeesState: true,
			cardVisible: true,
		});

		// Automatic removal keeps the same game state on the open seat.
		disconnect(table, ines);
		vi.advanceTimersByTime(15_000 + 120_000);
		expect(table.verifySession(ines.token)).toBeNull();
		expectSeatOneState(table, st.token, {
			playerSeesState: false,
			cardVisible: true,
		});

		// A seatless player claims the open seat with game state mid-game and
		// sees the seat's player view, including the night card history.
		const claimByKit = cmd(table, kit.token, "seat.claim", { seatNumber: 1 });
		expect(claimByKit).toMatchObject({ ok: true });
		expect(
			table.viewFor(kit.token)?.participants.find((p) => p.name === "Kit"),
		).toMatchObject({ role: "player", seatNumber: 1 });
		expectSeatOneState(table, kit.token, {
			playerSeesState: true,
			cardVisible: true,
		});
	});

	it("lets a spectator claim an open seat with game state mid-game, does not transfer the previous player's private texts, and survives a host restart with removals and claims logged", () => {
		const dataDir = tempDataDir();
		const { table, join, claim } = setup({ dataDir });
		const st = join("Rae", "storyteller", table.hostToken);
		const ines = join("Ines", "player");
		const teo = join("Teo", "player");
		const sora = join("Sora", "player");
		claim(ines, 1);
		claim(teo, 2);
		connect(table, st, ines, teo, sora);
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
		expect(
			cmd(table, st.token, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, st.token, "seat.wake", { seatNumbers: [1] }),
		).toMatchObject({ ok: true });
		expect(
			cmd(table, st.token, "night-card.send", {
				recipientNames: ["Ines"],
				message: NIGHT_MESSAGE,
			}),
		).toMatchObject({ ok: true });
		expect(cmd(table, st.token, "distribute")).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, {
				to: "Teo",
				text: "secret whisper from Ines",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, {
				to: "Rae",
				text: "secret storyteller thread from Ines",
			}),
		).toMatchObject({ ok: true });

		// Ines drops alone (one of four connected) and is removed after 2 minutes.
		disconnect(table, ines);
		vi.advanceTimersByTime(15_000 + 120_000);
		expect(table.verifySession(ines.token)).toBeNull();

		// The spectator claims the open seat with game state and becomes its player.
		const claimBySora = table.command(sora.token, {
			type: "seat.claim",
			payload: { seatNumber: 1 },
			clientMessageId: "sora-claims-seat-one",
		});
		expect(claimBySora).toMatchObject({
			ok: true,
			participant: {
				name: "Sora",
				role: "player",
				seatNumber: 1,
			},
		});
		expect(claimBySora.ok).toBe(true);
		if (!claimBySora.ok) return;
		const soraView = viewOf(table, sora.token);
		expect(participantOf(soraView, "Sora")).toMatchObject({
			role: "player",
			seatNumber: 1,
		});
		expect(soraView.seats.find((seat) => seat.seatNumber === 1)).toMatchObject({
			shownCharacter: CLAIRVOYANT,
			shrouded: true,
		});
		expect(soraView.nightCards?.some((card) => JSON.stringify(card.message).includes("Night secret for seat one"))).toBe(true);
		const soraText = JSON.stringify(table.textFor(sora.token));
		expect(soraText).not.toContain("secret whisper from Ines");
		expect(soraText).not.toContain("secret storyteller thread from Ines");

		const eventsBeforeRestart = storedEvents(dataDir);
		expect(
			eventsBeforeRestart.some((event) => event.type === "participant.remove"),
		).toBe(true);
		expect(
			eventsBeforeRestart.some(
				(event) =>
					event.type === "seat.claim" &&
					event.payload.actorName === "Sora" &&
					event.payload.seatNumber === 1,
			),
		).toBe(true);

		table.close();
		const reopened = track(createTable({ dataDir }));
		expect(reopened.verifySession(sora.token)).not.toBeNull();
		const reopenedView = viewOf(reopened, sora.token);
		expect(participantOf(reopenedView, "Sora")).toMatchObject({
			role: "player",
			seatNumber: 1,
		});
		expect(participantOf(reopenedView, "Ines")).toBeUndefined();
		expect(
			reopenedView.seats.find((seat) => seat.seatNumber === 1),
		).toMatchObject({
			shownCharacter: CLAIRVOYANT,
			shrouded: true,
		});
		expect(
			reopenedView.nightCards?.some((card) => JSON.stringify(card.message).includes("Night secret for seat one")),
		).toBe(true);
		expect(reopened.join({ name: "Ines", role: "player" })).toMatchObject({
			ok: true,
		});
	});
});
