import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

const root = resolve(import.meta.dirname, "..");
const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

const CLAIRVOYANT = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
} as const;

const TOXIN_MIXER = {
	id: "toxin-mixer",
	name: "Toxin Mixer",
	type: "minion",
} as const;

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type TestSeat = {
	seatNumber: number;
	character?: { id: string; name: string; type: string };
	shownCharacter?: { id: string; name: string; type: string };
	awake?: boolean;
	wokenBy?: string;
};

type TestView = {
	nightType?: string;
	youAreAwake?: boolean;
	lastWokenSeat?: number;
	seats: TestSeat[];
};

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-night-"));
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
	expect(
		table.command(storyteller.token, {
			type: "character.assign",
			payload: { seatNumber: 1, character: CLAIRVOYANT },
			clientMessageId: "assign-seat-1",
		}),
	).toMatchObject({ ok: true });
	expect(
		table.command(storyteller.token, {
			type: "character.assign",
			payload: { seatNumber: 3, character: TOXIN_MIXER },
			clientMessageId: "assign-seat-3",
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
	return viewOf(table, token).seats?.find(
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

describe("M1c.1 seed pack night order data", () => {
	it("gives waking characters first and other night order numbers", () => {
		const characters = readdirSync(packCharactersDir)
			.filter((file) => file.endsWith(".json"))
			.sort()
			.map(
				(file) =>
					JSON.parse(
						readFileSync(join(packCharactersDir, file), "utf8"),
					) as {
						id: string;
						night?: { first?: number; other?: number };
					},
			);
		const nightById = new Map(
			characters.map((character) => [character.id, character.night]),
		);
		const expected: Record<
			string,
			{ first?: number; other?: number }
		> = {
			poboy: { first: 11, other: 7 },
			bandit: { first: 12, other: 8 },
			"toxin-mixer": { first: 17, other: 7 },
			"laundry-attendant": { first: 26 },
			bookkeeper: { first: 27 },
			detective: { first: 28 },
			cook: { first: 29 },
			"peeping-tom": { first: 30, other: 52 },
			clairvoyant: { first: 31, other: 53 },
			majordomo: { first: 32, other: 56 },
			spook: { first: 48, other: 68 },
			friar: { other: 11 },
			adulterer: { other: 19 },
			devil: { other: 22 },
			gravedigger: { other: 54 },
			"troubled-soul": { other: 55 },
		};
		for (const [id, night] of Object.entries(expected)) {
			expect(nightById.get(id), id).toEqual(night);
		}
		for (const [id, night] of nightById) {
			if (night) {
				expect(Object.keys(expected), id).toContain(id);
				for (const value of Object.values(night)) {
					expect(Number.isInteger(value)).toBe(true);
					expect(value).toBeGreaterThan(0);
				}
			}
		}
	});

	it("ships an instruction only for the nights each character has an action", () => {
		const characters = readdirSync(packCharactersDir)
			.filter((file) => file.endsWith(".json"))
			.sort()
			.map(
				(file) =>
					JSON.parse(
						readFileSync(join(packCharactersDir, file), "utf8"),
					) as {
						id: string;
						ability?: string;
						night?: { first?: number; other?: number };
						instructions?: { first?: unknown; other?: unknown };
					},
			);
		expect(characters).toHaveLength(27);
		for (const character of characters) {
			for (const night of ["first", "other"] as const) {
				const instruction = character.instructions?.[night];
				const number = character.night?.[night];
				const hasAction = typeof number === "number" && number > 0;
				if (!hasAction) {
					expect(
						instruction,
						`${character.id} ${night} instruction with no action`,
					).toBeUndefined();
					continue;
				}
				expect(
					typeof instruction,
					`${character.id} ${night} instruction`,
				).toBe("string");
				expect(
					(instruction as string).trim().length,
					`${character.id} ${night} instruction length`,
				).toBeGreaterThan(3);
				expect(
					instruction,
					`${character.id} ${night} instruction repeats ability`,
				).not.toBe(character.ability);
				expect(
					instruction,
					`${character.id} ${night} instruction says no action`,
				).not.toMatch(/^No (?:wake|night action)\b/i);
			}
		}
		const cook = characters.find((character) => character.id === "cook");
		expect(String(cook?.instructions?.first)).toMatch(
			/number of evil pairs/i,
		);
	});
});

describe("M1c.1 night order and waking: command list and private awake state", () => {
	it("registers seat.wake as a storyteller command", () => {
		expect(listCommands()).toContainEqual({
			type: "seat.wake",
			role: "storyteller",
		});
	});

	it("wakes one or more seats and shows who is awake only to storytellers, plus the woken player's own banner flag", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			stSeatId,
			playerToken,
			secondPlayerToken,
			spectatorToken,
		} = setup({ dataDir });

		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(viewOf(table, token).nightType).toBe("first");
		}

		expect(
			table.command(stToken, {
				type: "seat.wake",
				payload: { seatNumbers: [1, 3] },
				clientMessageId: "wake-both",
			}),
		).toMatchObject({ ok: true });

		const stView = viewOf(table, stToken);
		expect(stView.lastWokenSeat).toBe(3);
		expect(seatOf(table, stToken, 1)).toMatchObject({
			awake: true,
			wokenBy: "Rae",
		});
		expect(seatOf(table, stToken, 3)).toMatchObject({
			awake: true,
			wokenBy: "Rae",
		});
		expect(seatOf(table, stToken, 2)?.awake).toBeUndefined();

		const wokenView = viewOf(table, playerToken);
		expect(wokenView.youAreAwake).toBe(true);
		for (const seat of wokenView.seats) {
			expect(Object.hasOwn(seat, "awake")).toBe(false);
			expect(Object.hasOwn(seat, "wokenBy")).toBe(false);
		}
		expect(wokenView.lastWokenSeat).toBeUndefined();
		const wokenSerialized = JSON.stringify(wokenView);
		expect(wokenSerialized).not.toContain("wokenBy");
		expect(wokenSerialized).not.toContain("lastWoken");

		const otherView = viewOf(table, secondPlayerToken);
		expect(otherView.youAreAwake).toBe(true);
		expect(otherView.lastWokenSeat).toBeUndefined();

		expect(viewOf(table, spectatorToken).youAreAwake).toBeUndefined();
		const spectatorView = viewOf(table, spectatorToken);
		const spectatorSerialized = JSON.stringify(spectatorView);
		expect(spectatorSerialized).not.toMatch(/awake|woken/i);
		for (const seat of spectatorView.seats) {
			expect(Object.hasOwn(seat, "awake")).toBe(false);
			expect(Object.hasOwn(seat, "wokenBy")).toBe(false);
		}
		expect(JSON.stringify(table.publicState())).not.toMatch(
			/awake|woken/i,
		);

		// A player who is not awake learns nothing about who is awake.
		expect(
			table.command(secondPlayerToken, {
				type: "seat.wake",
				payload: { seatNumbers: [1] },
				clientMessageId: "player-wake",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		for (const bad of [
			{ seatNumbers: [99] },
			{ seatNumbers: [] },
			{ seatNumbers: [2] },
			{ seatNumbers: "1" },
		]) {
			expect(
				table.command(stToken, {
					type: "seat.wake",
					payload: bad,
					clientMessageId: `bad-${JSON.stringify(bad)}`,
				}),
			).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		}

		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("seat.wake");
		expect(pending.description).toMatch(/woke/i);
		expect(pending.description).not.toMatch(/cause|kill|execute/i);
		expect(
			table.command(stToken, {
				type: "undo",
				payload: { seq: pending.seq },
				clientMessageId: "undo-wake",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.awake).toBeUndefined();
		expect(seatOf(table, stToken, 3)?.awake).toBeUndefined();
		expect(viewOf(table, playerToken).youAreAwake).toBeUndefined();
		expect(viewOf(table, secondPlayerToken).youAreAwake).toBeUndefined();
		expect(viewOf(table, stToken).lastWokenSeat).toBeUndefined();
		table.close();

		const events = storedEvents(dataDir).filter(
			(event) => event.type === "seat.wake",
		);
		expect(events).toHaveLength(1);
		expect(events[0]?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: stSeatId,
			seatNumbers: [1, 3],
		});
		expect(JSON.stringify(events[0]?.payload)).not.toMatch(
			/cause|kill|execute/i,
		);
		expect(JSON.stringify(events[0]?.audience)).toContain("storyteller");
	});

	it("allows waking a dead player at any time, and clears awake state when the phase changes", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			playerToken,
			secondPlayerToken,
			spectatorToken,
		} = setup({ dataDir });

		// Dead (shrouded) players can be woken, during the day or at night.
		expect(
			table.command(stToken, {
				type: "shroud.set",
				payload: { seatNumber: 1, shrouded: true, publish: true },
				clientMessageId: "kill-seat-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "seat.wake",
				payload: { seatNumbers: [1] },
				clientMessageId: "wake-dead-day",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nightType).toBe("first");
		expect(seatOf(table, stToken, 1)).toMatchObject({ awake: true });
		expect(viewOf(table, playerToken).youAreAwake).toBe(true);

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night-1",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).nightType).toBe("first");
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(viewOf(table, token).nightType).toBe("first");
		}
		expect(seatOf(table, stToken, 1)?.awake).toBeUndefined();
		expect(viewOf(table, playerToken).youAreAwake).toBeUndefined();
		expect(viewOf(table, stToken).lastWokenSeat).toBeUndefined();

		expect(
			table.command(stToken, {
				type: "seat.wake",
				payload: { seatNumbers: [1, 3] },
				clientMessageId: "wake-night",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken).lastWokenSeat).toBe(3);
		expect(viewOf(table, stToken).seats[0].wokenBy).toBe("Rae");
		expect(viewOf(table, secondPlayerToken).youAreAwake).toBe(true);

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "dawn-1",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.awake).toBeUndefined();
		expect(seatOf(table, stToken, 3)?.awake).toBeUndefined();
		expect(viewOf(table, secondPlayerToken).youAreAwake).toBeUndefined();

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night-2",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, playerToken, spectatorToken]) {
			expect(viewOf(table, token).nightType).toBe("other");
		}

		// A second storyteller is named on the wake they performed.
		const coStoryteller = table.join({
			name: "Quinn",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		expect(coStoryteller.ok).toBe(true);
		if (!coStoryteller.ok) return;
		expect(
			table.command(coStoryteller.token, {
				type: "seat.wake",
				payload: { seatNumbers: [1] },
				clientMessageId: "quinn-wakes",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, stToken, 1)?.wokenBy).toBe("Quinn");
		expect(viewOf(table, stToken).lastWokenSeat).toBe(1);
		table.close();
	});

	it("shows awake state to grimoire-access spectators but not to other spectators, players or public viewers", () => {
		const base: FullTableState = {
			tableId: "tbl-night",
			gameId: "game-night",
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
				{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 3 },
				{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
			],
			seatTokens: new Map([
				[1, { officialToken: CLAIRVOYANT }],
				[3, { officialToken: TOXIN_MIXER }],
			]),
			awakeSeats: new Map([[1, "Rae"]]),
			lastWokenSeat: 1,
			nightNumber: 2,
		};

		const storyteller = projectTableView(base, {
			role: "storyteller",
			seatId: "st-rae",
		}) as unknown as TestView;
		expect(storyteller.nightType).toBe("other");
		expect(storyteller.lastWokenSeat).toBe(1);
		expect(storyteller.seats[0]).toMatchObject({
			awake: true,
			wokenBy: "Rae",
		});
		expect(storyteller.seats[2]?.awake).toBeUndefined();

		const grimoireSpectator = projectTableView(
			{ ...base, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		) as unknown as TestView;
		expect(grimoireSpectator.seats[0]?.awake).toBe(true);
		expect(grimoireSpectator.seats[0]?.character).toBeUndefined();
		expect(grimoireSpectator.seats[0]?.shownCharacter).toBeUndefined();
		expect(grimoireSpectator.seats[0]?.wokenBy).toBeUndefined();
		expect(grimoireSpectator.seats[2]?.awake).toBeUndefined();
		expect(grimoireSpectator.lastWokenSeat).toBeUndefined();
		expect(JSON.stringify(grimoireSpectator)).not.toContain("Clairvoyant");

		for (const grimoireAccess of ["ask", "no"] as const) {
			const spectator = projectTableView(
				{ ...base, grimoireAccess },
				{ role: "spectator", seatId: "sp-sora" },
			);
			expect(JSON.stringify(spectator)).not.toMatch(/awake|woken/i);
		}

		const wokenPlayer = projectTableView(base, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		}) as unknown as TestView;
		expect(wokenPlayer.youAreAwake).toBe(true);
		expect(wokenPlayer.lastWokenSeat).toBeUndefined();
		for (const seat of wokenPlayer.seats) {
			expect(Object.hasOwn(seat, "awake")).toBe(false);
			expect(Object.hasOwn(seat, "wokenBy")).toBe(false);
		}

		const otherPlayer = projectTableView(base, {
			role: "player",
			seatId: "p-teo",
			seatNumber: 3,
		}) as unknown as TestView;
		expect(otherPlayer.youAreAwake).toBeUndefined();
		expect(JSON.stringify(otherPlayer)).not.toMatch(/awake|woken/i);

		const publicViewer = projectTableView(base, { role: "public" });
		expect(JSON.stringify(publicViewer)).not.toMatch(/awake|woken/i);
	});

	it("rebuilds awake state from the log across a host restart and keeps undo working", () => {
		const dataDir = tempDataDir();
		const {
			table,
			stToken,
			playerToken,
			secondPlayerToken,
			spectatorToken,
		} = setup({ dataDir });

		expect(
			table.command(stToken, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "seat.wake",
				payload: { seatNumbers: [1, 3] },
				clientMessageId: "wake",
			}),
		).toMatchObject({ ok: true });

		const beforeSt = viewOf(table, stToken);
		const beforePlayer = viewOf(table, playerToken);
		const beforeSecond = viewOf(table, secondPlayerToken);
		const beforeSpectator = viewOf(table, spectatorToken);
		const beforePublic = table.publicState();
		table.close();

		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(viewOf(reopened, stToken))).toEqual(beforeSt);
			expect(withoutDisconnectMarks(viewOf(reopened, playerToken))).toEqual(beforePlayer);
			expect(withoutDisconnectMarks(viewOf(reopened, secondPlayerToken))).toEqual(beforeSecond);
			expect(withoutDisconnectMarks(viewOf(reopened, spectatorToken))).toEqual(beforeSpectator);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(beforePublic);

			const latest = latestAction(reopened, stToken);
			expect(latest.type).toBe("seat.wake");
			expect(
				reopened.command(stToken, {
					type: "undo",
					payload: { seq: latest.seq },
					clientMessageId: "undo-wake",
				}),
			).toMatchObject({ ok: true });
			expect(seatOf(reopened, stToken, 1)?.awake).toBeUndefined();
			expect(seatOf(reopened, stToken, 3)?.awake).toBeUndefined();
			expect(withoutDisconnectMarks(viewOf(reopened, playerToken)).youAreAwake).toBeUndefined();
			expect(withoutDisconnectMarks(viewOf(reopened, secondPlayerToken)).youAreAwake).toBeUndefined();

			const phase = latestAction(reopened, stToken);
			expect(phase.type).toBe("phase.set");
			expect(
				reopened.command(stToken, {
					type: "undo",
					payload: { seq: phase.seq },
					clientMessageId: "undo-phase",
				}),
			).toMatchObject({ ok: true });
			expect(withoutDisconnectMarks(viewOf(reopened, stToken)).nightType).toBe("first");
		} finally {
			reopened.close();
		}
	});
});
