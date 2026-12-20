import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	CharacterToken,
	FullTableState,
} from "../packages/engine/src/index.js";
import { projectTableView } from "../packages/engine/src/index.js";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";

const T0 = Date.parse("2026-01-01T12:00:00.000Z");

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};
const DEVIL: CharacterToken = { id: "devil", name: "Devil", type: "demon" };
const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "outsider",
};
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
};
const ARISTOCRAT: CharacterToken = {
	id: "aristocrat",
	name: "Aristocrat",
	type: "minion",
};
const COOK: CharacterToken = { id: "cook", name: "Cook", type: "townsfolk" };
const FRIAR: CharacterToken = { id: "friar", name: "Friar", type: "townsfolk" };
const HERO: CharacterToken = { id: "hero", name: "Hero", type: "townsfolk" };

const REVEAL_COMMANDS = [
	"reveal.start",
	"reveal.cancel",
	"reveal.halt",
	"reveal.resume",
	"reveal.seat",
	"reveal.all",
] as const;

type RevealView = {
	phase: "countdown" | "revealing" | "halted" | "complete";
	countdownMs: number;
	startedAt: number;
	endsAt: number;
	revealedSeats: number[];
};

type AnySeat = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	revealedCharacter?: CharacterToken;
	[key: string]: unknown;
};

type AnyView = {
	reveal?: RevealView;
	seats?: AnySeat[];
	timer?: unknown;
	[key: string]: unknown;
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type Joined = { token: string; seatId: string; name: string };

const tempDirs: string[] = [];
let commandCounter = 0;

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-reveal-"));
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

function useClock(start = T0): void {
	vi.useFakeTimers();
	vi.setSystemTime(start);
}

function advance(ms: number): void {
	vi.advanceTimersByTime(ms);
}

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `${type}-${commandCounter}`,
	});
}

function setup(dataDir: string) {
	const table = createTable({
		name: "Thornfield",
		seatCount: 5,
		dataDir,
	});
	const join = (
		name: string,
		role: "storyteller" | "player" | "spectator",
		hostToken?: string,
	): Joined => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error(result.message);
		return {
			token: result.token,
			seatId: result.participant.seatId,
			name,
		};
	};
	const st = join("Rae", "storyteller", table.hostToken);
	const players = [
		["Ines", 1],
		["Teo", 2],
		["Juno", 3],
		["Bram", 4],
		["Odile", 5],
	] as const;
	const seated = players.map(([name, seatNumber]) => {
		const player = join(name, "player");
		expect(table.claimSeat(player.token, seatNumber)).toMatchObject({
			ok: true,
		});
		return { ...player, seatNumber };
	});
	const sora = join("Sora", "spectator");

	expect(table.assignCharacter(st.token, 1, CLAIRVOYANT)).toMatchObject({
		ok: true,
	});
	expect(table.assignCharacter(st.token, 2, DEVIL)).toMatchObject({
		ok: true,
	});
	expect(
		table.assignCharacter(st.token, 3, ALCOHOLIC),
	).toMatchObject({ ok: true });
	expect(
		table.assignCharacter(st.token, 4, ARISTOCRAT),
	).toMatchObject({ ok: true });
	expect(table.assignCharacter(st.token, 5, FRIAR)).toMatchObject({
		ok: true,
	});
	expect(
		send(table, st.token, "reminder.add", {
			seatNumber: 3,
			reminder: {
				kind: "global",
				text: "Is The Alcoholic",
				sourceCharacterId: "alcoholic",
			},
		}),
	).toMatchObject({ ok: true });
	expect(
		send(table, st.token, "reminder.add", {
			seatNumber: 4,
			reminder: {
				kind: "character",
				text: "Marked",
				sourceCharacterId: "aristocrat",
				effects: { isCharacter: "aristocrat" },
			},
		}),
	).toMatchObject({ ok: true });
	expect(send(table, st.token, "phase.set", { phase: "night" })).toMatchObject({
		ok: true,
	});

	return { table, st, players: seated, spectator: sora };
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as AnyView;
}

const EXPECTED_REVEAL: Record<number, CharacterToken> = {
	1: CLAIRVOYANT,
	2: DEVIL,
	3: ALCOHOLIC,
	4: ARISTOCRAT,
	5: FRIAR,
};

const FORBIDDEN_ALTERNATES: Record<number, CharacterToken[]> = {
	1: [],
	2: [],
	3: [PEEPING_TOM],
	4: [COOK],
	5: [],
};

const ALL_TOKENS = [
	CLAIRVOYANT,
	DEVIL,
	ALCOHOLIC,
	PEEPING_TOM,
	ARISTOCRAT,
	COOK,
	FRIAR,
	HERO,
];

function expectNoLeak(
	table: Table,
	revealedSeats: number[],
	viewerTokens: string[],
): void {
	for (const token of viewerTokens) {
		const view = viewOf(table, token);
		const serialized = JSON.stringify(view);
		for (const seatNumber of [1, 2, 3, 4, 5]) {
			const seat = view.seats?.find(
				(candidate) => candidate.seatNumber === seatNumber,
			);
			expect(seat, `seat ${seatNumber}`).toBeDefined();
			if ((revealedSeats as readonly number[]).includes(seatNumber)) {
				expect(
					seat?.revealedCharacter,
					`revealed seat ${seatNumber}`,
				).toEqual(EXPECTED_REVEAL[seatNumber]);
				for (const alternate of FORBIDDEN_ALTERNATES[seatNumber]) {
					expect(serialized).not.toContain(alternate.name);
					expect(serialized).not.toContain(alternate.id);
				}
				continue;
			}
			expect(seat?.revealedCharacter).toBeUndefined();
			for (const candidate of [
				EXPECTED_REVEAL[seatNumber],
				...FORBIDDEN_ALTERNATES[seatNumber],
			]) {
				expect(serialized, `hidden seat ${seatNumber}`).not.toContain(
					candidate.name,
				);
				expect(serialized, `hidden seat ${seatNumber}`).not.toContain(
					candidate.id,
				);
			}
			expect(Object.hasOwn(seat ?? {}, "character")).toBe(false);
			expect(Object.hasOwn(seat ?? {}, "shownCharacter")).toBe(false);
			expect(Object.hasOwn(seat ?? {}, "reminders")).toBe(false);
		}
		expect(serialized).not.toMatch(
			/"setup"\s*:|"bluffs"\s*:|"bag"\s*:/,
		);
	}
	const publicText = JSON.stringify(table.publicState());
	for (const token of ALL_TOKENS) {
		expect(publicText).not.toContain(token.name);
		expect(publicText).not.toContain(token.id);
	}
}

describe("M1e.2 grimoire reveal: commands and countdown", () => {
	it("registers the reveal commands as storyteller-only and rejects players and spectators", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const commands = listCommands();
		for (const type of REVEAL_COMMANDS) {
			expect(commands).toContainEqual({ type, role: "storyteller" });
		}

		const payloads: Record<string, Record<string, unknown>> = {
			"reveal.start": {},
			"reveal.cancel": {},
			"reveal.halt": {},
			"reveal.resume": {},
			"reveal.seat": { seatNumber: 1 },
			"reveal.all": {},
		};
		for (const token of [players[0].token, spectator.token]) {
			for (const type of REVEAL_COMMANDS) {
				expect(
					send(table, token, type, payloads[type]),
					`${type}`,
				).toMatchObject({ ok: false, code: "FORBIDDEN" });
			}
		}
		expect(viewOf(table, st.token).reveal).toBeUndefined();
		table.close();
		expect(
			storedEvents(dataDir).filter((event) =>
				event.type.startsWith("reveal."),
			),
		).toEqual([]);
	});

	it("starts a default 3 s cancellable countdown that leaks nothing and leaves the timer and nominations alone", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(
			send(table, st.token, "timer.start", { durationSeconds: 300 }),
		).toMatchObject({ ok: true });

		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal).toMatchObject({
			phase: "countdown",
			countdownMs: 3000,
			startedAt: T0,
			endsAt: T0 + 3000,
			revealedSeats: [],
		});
		for (const token of viewerTokens) {
			expect(viewOf(table, token).reveal).toBeUndefined();
		}
		expectNoLeak(table, [], viewerTokens);

		advance(2999);
		expect(viewOf(table, st.token).reveal?.phase).toBe("countdown");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([]);
		for (const token of viewerTokens) {
			expect(viewOf(table, token).reveal).toBeUndefined();
		}
		expectNoLeak(table, [], viewerTokens);
		expect(viewOf(table, st.token).timer).toBeDefined();

		expect(send(table, st.token, "reveal.cancel")).toMatchObject({
			ok: true,
		});
		for (const token of [st.token, ...viewerTokens]) {
			expect(viewOf(table, token).reveal).toBeUndefined();
		}
		expectNoLeak(table, [], viewerTokens);
		expect(viewOf(table, st.token).timer).toBeDefined();
		expect(viewOf(table, players[0].token).timer).toBeDefined();

		advance(5000);
		for (const token of [st.token, ...viewerTokens]) {
			expect(viewOf(table, token).reveal).toBeUndefined();
		}
		expect(viewOf(table, st.token).timer).toBeDefined();
		expectNoLeak(table, [], viewerTokens);

		// A cancelled countdown leaves new nominations working.
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "reveal.cancel")).toMatchObject({
			ok: false,
		});
		table.close();

		const events = storedEvents(dataDir);
		const revealEvents = events.filter((event) =>
			event.type.startsWith("reveal."),
		);
		expect(JSON.stringify(revealEvents)).not.toMatch(
			/clairvoyant|devil|alcoholic|peeping-tom|aristocrat|cook|friar/i,
		);
	});

	it("accepts a configured countdown length and rejects invalid lengths and a second start", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		for (const payload of [
			{ countdownSeconds: 0 },
			{ countdownSeconds: -1 },
			{ countdownSeconds: 1.5 },
			{ countdownSeconds: "3" },
		]) {
			expect(
				send(table, st.token, "reveal.start", payload),
				JSON.stringify(payload),
			).toMatchObject({ ok: false });
		}
		expect(viewOf(table, st.token).reveal).toBeUndefined();
		expectNoLeak(table, [], viewerTokens);

		expect(
			send(table, st.token, "reveal.start", { countdownSeconds: 5 }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal).toMatchObject({
			phase: "countdown",
			countdownMs: 5000,
			startedAt: T0,
			endsAt: T0 + 5000,
			revealedSeats: [],
		});
		expect(send(table, st.token, "reveal.start")).toMatchObject({
			ok: false,
		});
		advance(4999);
		expect(viewOf(table, st.token).reveal?.phase).toBe("countdown");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([]);
		expectNoLeak(table, [], viewerTokens);
		advance(1);
		expect(viewOf(table, st.token).reveal?.phase).toBe("revealing");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([1]);
		expectNoLeak(table, [1], viewerTokens);
		table.close();
	});

	it("when the countdown finishes, stops timers, blocks new nominations, and flips unrevealed tokens clockwise from the top seat at about 1 per second", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(
			send(table, st.token, "timer.start", { durationSeconds: 300 }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		advance(3000);

		expect(viewOf(table, st.token).reveal).toMatchObject({
			phase: "revealing",
			revealedSeats: [1],
		});
		for (const token of [st.token, ...viewerTokens]) {
			expect(viewOf(table, token).timer).toBeUndefined();
		}
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: false });
		expect(
			send(table, players[0].token, "nomination.request", {
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: false });
		expectNoLeak(table, [1], viewerTokens);

		const steps: Array<[number, number[]]> = [
			[999, [1]],
			[1, [1, 2]],
			[1000, [1, 2, 3]],
			[1000, [1, 2, 3, 4]],
			[1000, [1, 2, 3, 4, 5]],
		];
		for (const [ms, expected] of steps) {
			advance(ms);
			expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual(
				expected,
			);
			expect(viewOf(table, st.token).reveal?.phase).toBe(
				expected.length === 5 ? "complete" : "revealing",
			);
			expectNoLeak(table, expected, viewerTokens);
		}

		// Is-the-X reminder seats reveal the true token, not the shown token.
		for (const token of viewerTokens) {
			const serialized = JSON.stringify(viewOf(table, token));
			expect(serialized).toContain("Alcoholic");
			expect(serialized).toContain("Aristocrat");
			expect(serialized).not.toContain("Peeping Tom");
			expect(serialized).not.toContain("Cook");
		}
		const stSeat3 = viewOf(table, st.token).seats?.find(
			(seat) => seat.seatNumber === 3,
		);
		expect(stSeat3?.revealedCharacter).toEqual(ALCOHOLIC);
		expect(Object.hasOwn(stSeat3 ?? {}, "character")).toBe(false);
		expect(Object.hasOwn(stSeat3 ?? {}, "shownCharacter")).toBe(false);

		advance(5000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 4, 5,
		]);
		expect(viewOf(table, st.token).reveal?.phase).toBe("complete");
		expectNoLeak(table, [1, 2, 3, 4, 5], viewerTokens);
		table.close();

		const cancelEvent = storedEvents(dataDir)
			.filter((event) => event.type === "timer.cancel")
			.at(-1);
		expect(cancelEvent?.payload).toMatchObject({
			cancelledBy: "grimoire-reveal",
		});
	});

	it("halts, reveals a seat by hand in any order, and resumes clockwise skipping seats already revealed", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		advance(4000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([1, 2]);

		expect(send(table, st.token, "reveal.halt")).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal?.phase).toBe("halted");
		advance(5000);
		expect(viewOf(table, st.token).reveal?.phase).toBe("halted");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([1, 2]);
		expectNoLeak(table, [1, 2], viewerTokens);

		expect(
			send(table, st.token, "reveal.seat", { seatNumber: 5 }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal?.phase).toBe("halted");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 5,
		]);
		expectNoLeak(table, [1, 2, 5], viewerTokens);

		for (const seatNumber of [0, 6, "1"]) {
			expect(
				send(table, st.token, "reveal.seat", { seatNumber }),
			).toMatchObject({ ok: false });
		}
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 5,
		]);

		expect(send(table, st.token, "reveal.resume")).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, st.token).reveal?.phase).toBe("revealing");
		advance(999);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 5,
		]);
		expectNoLeak(table, [1, 2, 5], viewerTokens);
		advance(1);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 5,
		]);
		expectNoLeak(table, [1, 2, 3, 5], viewerTokens);
		advance(1000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 4, 5,
		]);
		expect(viewOf(table, st.token).reveal?.phase).toBe("complete");
		expectNoLeak(table, [1, 2, 3, 4, 5], viewerTokens);

		advance(3000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 4, 5,
		]);
		table.close();
	});

	it("turns a token over by hand while the automatic reveal is running", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		advance(3000);
		expect(viewOf(table, st.token).reveal).toMatchObject({
			phase: "revealing",
			revealedSeats: [1],
		});

		expect(
			send(table, st.token, "reveal.seat", { seatNumber: 5 }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal).toMatchObject({
			phase: "revealing",
			revealedSeats: [1, 5],
		});
		expectNoLeak(table, [1, 5], viewerTokens);

		advance(1000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 5,
		]);
		expectNoLeak(table, [1, 2, 5], viewerTokens);
		table.close();
	});

	it("reveals all remaining seats at once and keeps nominations blocked", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(
			send(table, st.token, "timer.start", { durationSeconds: 300 }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		// Revealing all is not allowed while the countdown can still be cancelled.
		expect(send(table, st.token, "reveal.all")).toMatchObject({ ok: false });
		expect(viewOf(table, st.token).reveal?.phase).toBe("countdown");
		expect(viewOf(table, st.token).timer).toBeDefined();
		advance(3000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([1]);
		expect(viewOf(table, st.token).timer).toBeUndefined();
		expectNoLeak(table, [1], viewerTokens);

		expect(send(table, st.token, "reveal.all")).toMatchObject({ ok: true });
		expect(viewOf(table, st.token).reveal?.phase).toBe("complete");
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 4, 5,
		]);
		expectNoLeak(table, [1, 2, 3, 4, 5], viewerTokens);
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: false });

		advance(5000);
		expect(viewOf(table, st.token).reveal?.revealedSeats).toEqual([
			1, 2, 3, 4, 5,
		]);
		expect(viewOf(table, st.token).reveal?.phase).toBe("complete");
		table.close();
	});

	it("resumes the countdown and the clockwise reveal from the log after a host restart", () => {
		useClock();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const viewerTokens = [...players.map((p) => p.token), spectator.token];

		expect(send(table, st.token, "reveal.start")).toMatchObject({ ok: true });
		advance(1000);
		table.close();

		vi.setSystemTime(T0 + 1500);
		const reopened = createTable({ dataDir });
		try {
			expect(viewOf(reopened, st.token).reveal).toMatchObject({
				phase: "countdown",
				revealedSeats: [],
			});
			advance(1499);
			expect(viewOf(reopened, st.token).reveal?.phase).toBe("countdown");
			advance(1);
			expect(viewOf(reopened, st.token).reveal?.phase).toBe("revealing");
			expect(viewOf(reopened, st.token).reveal?.revealedSeats).toEqual([1]);
			advance(1000);
			expect(viewOf(reopened, st.token).reveal?.revealedSeats).toEqual([
				1, 2,
			]);
			expectNoLeak(reopened, [1, 2], viewerTokens);
		} finally {
			reopened.close();
		}

		vi.setSystemTime(T0 + 4500);
		const restarted = createTable({ dataDir });
		try {
			expect(viewOf(restarted, st.token).reveal?.phase).toBe("revealing");
			expect(viewOf(restarted, st.token).reveal?.revealedSeats).toEqual([
				1, 2,
			]);
			advance(999);
			expect(viewOf(restarted, st.token).reveal?.revealedSeats).toEqual([
				1, 2,
			]);
			advance(1);
			expect(viewOf(restarted, st.token).reveal?.revealedSeats).toEqual([
				1, 2, 3,
			]);
			expectNoLeak(restarted, [1, 2, 3], viewerTokens);
			advance(1000);
			expect(viewOf(restarted, st.token).reveal?.revealedSeats).toEqual([
				1, 2, 3, 4,
			]);
			advance(1000);
			expect(viewOf(restarted, st.token).reveal?.revealedSeats).toEqual([
				1, 2, 3, 4, 5,
			]);
			expect(viewOf(restarted, st.token).reveal?.phase).toBe("complete");
		} finally {
			restarted.close();
		}
	});
});

describe("M1e.2 grimoire reveal: engine projection", () => {
	const participants: FullTableState["participants"] = [
		{ seatId: "st-rae", name: "Rae", role: "storyteller", seatNumber: null },
		{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
		{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 2 },
		{ seatId: "p-juno", name: "Juno", role: "player", seatNumber: 3 },
		{ seatId: "p-bram", name: "Bram", role: "player", seatNumber: 4 },
		{ seatId: "p-odile", name: "Odile", role: "player", seatNumber: 5 },
		{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
	];

	function baseState(): FullTableState {
		return {
			tableId: "tbl-reveal",
			gameId: "game-reveal",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants,
			seatTokens: new Map([
				[1, { officialToken: CLAIRVOYANT }],
				[2, { officialToken: DEVIL }],
				[3, { officialToken: ALCOHOLIC }],
				[4, { officialToken: ARISTOCRAT }],
				[5, { officialToken: FRIAR }],
			]),
			seatReminders: new Map([
				[
					3,
					[
						{
							id: "rem-1",
							kind: "global" as const,
							text: "Is The Alcoholic",
							sourceCharacterId: "alcoholic",
						},
					],
				],
				[
					4,
					[
						{
							id: "rem-2",
							kind: "character" as const,
							text: "Marked",
							sourceCharacterId: "aristocrat",
							effects: { isCharacter: "aristocrat" },
						},
					],
				],
			]),
		};
	}

	function withReveal(
		state: FullTableState,
		reveal: RevealView,
	): FullTableState {
		return { ...state, reveal } as unknown as FullTableState;
	}

	function revealState(
		phase: RevealView["phase"],
		revealedSeats: number[],
	): RevealView {
		return {
			phase,
			countdownMs: 3000,
			startedAt: 0,
			endsAt: 3000,
			revealedSeats,
		};
	}

	const playerViewers = [
		{ role: "player" as const, seatId: "p-ines", seatNumber: 1 },
		{ role: "player" as const, seatId: "p-teo", seatNumber: 2 },
		{ role: "player" as const, seatId: "p-juno", seatNumber: 3 },
		{ role: "player" as const, seatId: "p-bram", seatNumber: 4 },
		{ role: "player" as const, seatId: "p-odile", seatNumber: 5 },
		{ role: "spectator" as const, seatId: "sp-sora" },
	];

	it("hides the countdown and unshown seats from non-storytellers, and reveals Is-the-X true tokens only when the seat is flipped", () => {
		const countdown = withReveal(baseState(), revealState("countdown", []));
		const stCountdown = projectTableView(countdown, {
			role: "storyteller",
			seatId: "st-rae",
		}) as unknown as AnyView;
		expect(stCountdown.reveal).toMatchObject({
			phase: "countdown",
			revealedSeats: [],
		});
		for (const viewer of [
			...playerViewers,
			{ role: "public" as const },
		]) {
			const view = projectTableView(countdown, viewer) as unknown as AnyView;
			expect(view.reveal).toBeUndefined();
			for (const seat of view.seats ?? []) {
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
				expect(seat.revealedCharacter).toBeUndefined();
			}
			const text = JSON.stringify(view);
			for (const token of ALL_TOKENS) {
				expect(text).not.toContain(token.name);
				expect(text).not.toContain(token.id);
			}
		}

		const revealingOne = withReveal(
			baseState(),
			revealState("revealing", [1]),
		);
		for (const viewer of playerViewers) {
			const view = projectTableView(
				revealingOne,
				viewer,
			) as unknown as AnyView;
			expect(view.reveal).toMatchObject({
				phase: "revealing",
				revealedSeats: [1],
			});
			const text = JSON.stringify(view);
			const seat1 = view.seats?.find((seat) => seat.seatNumber === 1);
			expect(seat1?.revealedCharacter).toEqual(CLAIRVOYANT);
			expect(text).toContain("Clairvoyant");
			for (const token of [
				DEVIL,
				ALCOHOLIC,
				PEEPING_TOM,
				ARISTOCRAT,
				COOK,
				FRIAR,
				HERO,
			]) {
				expect(text).not.toContain(token.name);
				expect(text).not.toContain(token.id);
			}
			for (const seat of view.seats ?? []) {
				if (seat.seatNumber === 1) continue;
				expect(seat.revealedCharacter).toBeUndefined();
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
				expect(Object.hasOwn(seat, "reminders")).toBe(false);
			}
		}

		const revealingAll = withReveal(
			baseState(),
			revealState("complete", [1, 2, 3, 4, 5]),
		);
		for (const viewer of playerViewers) {
			const view = projectTableView(
				revealingAll,
				viewer,
			) as unknown as AnyView;
			const revealed = new Map(
				(view.seats ?? []).map((seat) => [
					seat.seatNumber,
					seat.revealedCharacter,
				]),
			);
			expect(revealed.get(1)).toEqual(CLAIRVOYANT);
			expect(revealed.get(2)).toEqual(DEVIL);
			// The Is-the-X reminder flips each seat to the true token.
			expect(revealed.get(3)).toEqual(ALCOHOLIC);
			expect(revealed.get(4)).toEqual(ARISTOCRAT);
			// A seat with no Is-the-X reminder shows its real token.
			expect(revealed.get(5)).toEqual(FRIAR);
			const text = JSON.stringify(view);
			expect(text).not.toContain("Peeping Tom");
			expect(text).not.toContain("Cook");
		}
	});

	it("ignores custom notes when deciding Is-the-X true-token flips", () => {
		const state = {
			...baseState(),
			seatReminders: new Map([
				[
					5,
					[
						{
							id: "rem-custom",
							kind: "custom" as const,
							text: "Is The Hero",
						},
					],
				],
			]),
		};
		const view = projectTableView(
			withReveal(state, revealState("complete", [1, 2, 3, 4, 5])),
			{ role: "player", seatId: "p-ines", seatNumber: 1 },
		) as unknown as AnyView;
		const seat5 = view.seats?.find((seat) => seat.seatNumber === 5);
		expect(seat5?.revealedCharacter).toEqual(FRIAR);
	});

	it("ends grimoire-access spectators' access once the reveal begins but keeps it through the countdown and when cancelled", () => {
		const state: FullTableState = {
			...baseState(),
			grimoireAccess: "yes",
			awakeSeats: new Map([[1, "Rae"]]),
			nightCards: [
				{
					id: "card-1",
					nightNumber: 1,
					recipientPlayerIds: ["p-ines"],
					message: [{ kind: "text", text: "Private info" }],
				},
			],
		};
		const spectator = { role: "spectator" as const, seatId: "sp-sora" };

		const visible = projectTableView(state, spectator) as unknown as AnyView;
		expect(
			visible.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBe(true);
		expect(JSON.stringify(visible)).toContain("Private info");

		const countdown = projectTableView(
			withReveal(state, revealState("countdown", [])),
			spectator,
		) as unknown as AnyView;
		expect(
			countdown.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBe(true);
		expect(JSON.stringify(countdown)).toContain("Private info");
		expect(countdown.reveal).toBeUndefined();

		for (const phase of ["revealing", "halted", "complete"] as const) {
			const view = projectTableView(
				withReveal(state, revealState(phase, [1])),
				spectator,
			) as unknown as AnyView;
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			expect(view.lastWokenSeat).toBeUndefined();
			const seat1 = view.seats?.find((seat) => seat.seatNumber === 1);
			expect(seat1?.awake).toBeUndefined();
			expect(seat1?.wokenBy).toBeUndefined();
			expect(seat1?.revealedCharacter).toEqual(CLAIRVOYANT);
			expect(view.reveal?.phase).toBe(phase);
			const text = JSON.stringify(view);
			expect(text).not.toContain("Private info");
			expect(text).not.toMatch(/wokenBy|awakeSeats/);
		}

		// Access without a reveal stays on, and storytellers keep their full view.
		const stillOn = projectTableView(
			{ ...state, grimoireAccess: "yes" },
			spectator,
		) as unknown as AnyView;
		expect(
			stillOn.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBe(true);
		expect(JSON.stringify(stillOn)).toContain("Private info");
		const stView = projectTableView(
			withReveal(state, revealState("revealing", [1])),
			{ role: "storyteller", seatId: "st-rae" },
		) as unknown as AnyView;
		expect(JSON.stringify(stView)).toContain("Private info");
		expect(
			stView.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBe(true);
	});

	it("shows the storyteller the same face-down tokens and hides all reminders and notes during the reveal", () => {
		const base = baseState();
		const state: FullTableState = {
			...base,
			seatReminders: new Map([
				...(base.seatReminders ?? []),
				[
					5,
					[
						{
							id: "rem-note",
							kind: "custom" as const,
							text: "Check here",
						},
					],
				],
			]),
		};
		for (const [phase, revealedSeats] of [
			["revealing", [1]],
			["halted", [1, 2]],
			["complete", [1, 2, 3, 4, 5]],
		] as const) {
			const view = projectTableView(
				withReveal(state, revealState(phase, [...revealedSeats])),
				{ role: "storyteller", seatId: "st-rae" },
			) as unknown as AnyView;
			const text = JSON.stringify(view);
			for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
				const seat = view.seats?.find(
					(candidate) => candidate.seatNumber === seatNumber,
				);
				expect(seat, `${phase} seat ${seatNumber}`).toBeDefined();
				expect(Object.hasOwn(seat ?? {}, "character")).toBe(false);
				expect(Object.hasOwn(seat ?? {}, "shownCharacter")).toBe(false);
				expect(Object.hasOwn(seat ?? {}, "reminders")).toBe(false);
				if ((revealedSeats as readonly number[]).includes(seatNumber)) {
					expect(seat?.revealedCharacter).toEqual(
						EXPECTED_REVEAL[seatNumber],
					);
				} else {
					expect(seat?.revealedCharacter).toBeUndefined();
					const token = EXPECTED_REVEAL[seatNumber] as CharacterToken;
					expect(text, `${phase} leaked seat ${seatNumber}`).not.toContain(
						token.name,
					);
					expect(text, `${phase} leaked seat ${seatNumber}`).not.toContain(
						token.id,
					);
				}
			}
			for (const reminderText of [
				"Is The Alcoholic",
				"Marked",
				"Check here",
			]) {
				expect(text, `${phase} leaked reminder`).not.toContain(reminderText);
			}
		}
	});
});
