import { describe, expect, it } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import { createTable } from "../packages/host/src/index.js";

const FIVE_CHARACTERS: readonly CharacterToken[] = [
	{ id: "laundry-attendant", name: "Laundry Attendant", type: "townsfolk" },
	{ id: "bookkeeper", name: "Bookkeeper", type: "townsfolk" },
	{ id: "detective", name: "Detective", type: "townsfolk" },
	{ id: "toxin-mixer", name: "Toxin Mixer", type: "minion" },
	{ id: "devil", name: "Devil", type: "demon" },
];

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

const COOK_TOKEN: CharacterToken = {
	id: "cook",
	name: "Cook",
	type: "townsfolk",
};

describe("M1a.3 per-seat views: engine projection", () => {
	const baseState: FullTableState = {
		tableId: "tbl-1",
		gameId: "game-1",
		name: "Thornfield",
		scriptName: "Issues Arising",
		seatCount: 5,
		participants: [
			{ seatId: "st-secret-id", name: "Rae", role: "storyteller", seatNumber: null },
			{ seatId: "p1-secret-id", name: "Ines", role: "player", seatNumber: 1 },
			{ seatId: "p2-secret-id", name: "Teo", role: "player", seatNumber: 2 },
			{ seatId: "p3-secret-id", name: "Juno", role: "player", seatNumber: 3 },
			{ seatId: "p4-secret-id", name: "Bram", role: "player", seatNumber: 4 },
			{ seatId: "p5-secret-id", name: "Odile", role: "player", seatNumber: 5 },
			{ seatId: "p6-secret-id", name: "Ash", role: "player", seatNumber: null },
			{ seatId: "sp-secret-id", name: "Sora", role: "spectator", seatNumber: null },
		],
		seatTokens: new Map(
			FIVE_CHARACTERS.map((token, index) => [
				index + 1,
				{ officialToken: token },
			]),
		),
	};

	it("sends each of 5 seated players no token data yet and never leaks seatIds", () => {
		for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
			const view = projectTableView(baseState, {
				role: "player",
				seatId: `p${seatNumber}-secret-id`,
				seatNumber,
			});

			expect(view.seats).toHaveLength(5);
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			}

			const serialized = JSON.stringify(view);
			for (const token of FIVE_CHARACTERS) {
				expect(serialized).not.toContain(token.id);
				expect(serialized).not.toContain(token.name);
			}
			for (const participant of baseState.participants) {
				expect(serialized).not.toContain(participant.seatId);
			}
		}
	});

	it("sends the storyteller all 5 seats' tokens", () => {
		const view = projectTableView(baseState, {
			role: "storyteller",
			seatId: "st-secret-id",
		});

		expect(view.seats).toHaveLength(5);
		for (let i = 0; i < 5; i += 1) {
			expect(view.seats[i]).toEqual({
				seatNumber: i + 1,
				character: FIVE_CHARACTERS[i],
			});
		}

		const serialized = JSON.stringify(view);
		for (const participant of baseState.participants) {
			expect(serialized).not.toContain(participant.seatId);
		}
	});

	it("sends no tokens to players before distribution while the storyteller sees one token per seat", () => {
		const hiddenState: FullTableState = {
			...baseState,
			seatTokens: new Map([
				[1, { officialToken: ALCOHOLIC }],
				[2, { officialToken: FIVE_CHARACTERS[1] }],
			]),
		};

		const seat1View = projectTableView(hiddenState, {
			role: "player",
			seatId: "p1-secret-id",
			seatNumber: 1,
		});
		expect(seat1View.seats[0].character).toBeUndefined();
		expect(seat1View.seats[0].shownCharacter).toBeUndefined();
		const serialized = JSON.stringify(seat1View);
		expect(serialized).not.toContain(PEEPING_TOM.name);
		expect(serialized).not.toContain(PEEPING_TOM.id);
		expect(serialized).not.toContain(ALCOHOLIC.id);
		expect(serialized).not.toContain(ALCOHOLIC.name);
		expect(serialized).not.toContain(FIVE_CHARACTERS[1].name);

		const stView = projectTableView(hiddenState, {
			role: "storyteller",
			seatId: "st-secret-id",
		});
		expect(stView.seats[0]).toEqual({
			seatNumber: 1,
			character: ALCOHOLIC,
		});
	});

	it("after distribution sends each player only their own character, acknowledgement, alignment and notice", () => {
		const distributedState: FullTableState = {
			...baseState,
			distributed: true,
			seatingLocked: true,
			seatTokens: new Map([
				[1, { officialToken: ALCOHOLIC }],
				[2, { officialToken: COOK_TOKEN }],
			]),
			nightCards: [
				{
					id: "card-1",
					nightNumber: 0,
					recipientPlayerIds: ["p1-secret-id"],
					message: [
						{
							kind: "card",
							heading: "You are",
							values: [
								{
									kind: "character",
									id: PEEPING_TOM.id,
									name: PEEPING_TOM.name,
									type: PEEPING_TOM.type,
								},
							],
						},
					],
				},
			],
			seatAlignments: new Map([
				[1, "evil"],
				[2, "good"],
			]),
			seatAcknowledgements: new Map([[1, true]]),
			seatNotices: new Map([
				[1, { kind: "character" as const, character: PEEPING_TOM }],
				[2, { kind: "alignment" as const, alignment: "good" as const }],
			]),
		};

		const seat1View = projectTableView(distributedState, {
			role: "player",
			seatId: "p1-secret-id",
			seatNumber: 1,
		});
		expect(seat1View.distributed).toBe(true);
		expect(seat1View.seatingLocked).toBe(true);
		expect(seat1View.notice).toEqual({
			kind: "character",
			character: PEEPING_TOM,
		});
		expect(seat1View.seats[0]).toEqual({
			seatNumber: 1,
			shownCharacter: PEEPING_TOM,
			acknowledged: true,
			alignment: "evil",
		});
		expect(seat1View.seats[1]).toEqual({ seatNumber: 2 });
		const seat1Serialized = JSON.stringify(seat1View);
		expect(seat1Serialized).not.toContain(ALCOHOLIC.id);
		expect(seat1Serialized).not.toContain(ALCOHOLIC.name);
		expect(seat1Serialized).not.toContain(COOK_TOKEN.id);
		expect(seat1Serialized).not.toContain(COOK_TOKEN.name);
		expect(seat1Serialized).not.toContain("good");
		expect(Object.hasOwn(seat1View.seats[0], "character")).toBe(false);

		const seat2View = projectTableView(distributedState, {
			role: "player",
			seatId: "p2-secret-id",
			seatNumber: 2,
		});
		expect(seat2View.notice).toEqual({ kind: "alignment", alignment: "good" });
		expect(seat2View.seats[0]).toEqual({ seatNumber: 1 });
		expect(seat2View.seats[1]).toEqual({
			seatNumber: 2,
			shownCharacter: COOK_TOKEN,
			alignment: "good",
		});
		const seat2Serialized = JSON.stringify(seat2View);
		expect(seat2Serialized).not.toContain(PEEPING_TOM.id);
		expect(seat2Serialized).not.toContain(PEEPING_TOM.name);
		expect(seat2Serialized).not.toContain(ALCOHOLIC.id);
		expect(seat2Serialized).not.toContain("evil");
		expect(seat2Serialized).not.toContain("acknowledged");

		for (const viewer of [
			{ role: "spectator" as const, seatId: "sp-secret-id" },
			{ role: "player" as const, seatId: "p6-secret-id", seatNumber: null },
			{ role: "public" as const },
		]) {
			const view = projectTableView(distributedState, viewer);
			expect(view.distributed).toBe(true);
			expect(view.seatingLocked).toBe(true);
			expect(view.notice).toBeUndefined();
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
				expect(Object.hasOwn(seat, "character")).toBe(false);
				expect(Object.hasOwn(seat, "alignment")).toBe(false);
				expect(Object.hasOwn(seat, "acknowledged")).toBe(false);
			}
			const serialized = JSON.stringify(view);
			for (const token of [ALCOHOLIC, PEEPING_TOM, COOK_TOKEN]) {
				expect(serialized).not.toContain(token.id);
				expect(serialized).not.toContain(token.name);
			}
		}

		const storytellerView = projectTableView(distributedState, {
			role: "storyteller",
			seatId: "st-secret-id",
		});
		expect(storytellerView.seats[0]).toEqual({
			seatNumber: 1,
			character: ALCOHOLIC,
			acknowledged: true,
			alignment: "evil",
			cardWaiting: true,
		});
		expect(storytellerView.seats[1]).toEqual({
			seatNumber: 2,
			character: COOK_TOKEN,
			alignment: "good",
		});
		expect(storytellerView.notice).toBeUndefined();

		const beforeDistribution = projectTableView(
			{ ...distributedState, distributed: false, seatingLocked: false },
			{ role: "player", seatId: "p1-secret-id", seatNumber: 1 },
		);
		expect(beforeDistribution.distributed).toBe(false);
		expect(beforeDistribution.seatingLocked).toBe(false);
		expect(beforeDistribution.seats[0]).toEqual({ seatNumber: 1 });
		expect(beforeDistribution.notice).toBeUndefined();
		expect(JSON.stringify(beforeDistribution)).not.toContain(ALCOHOLIC.name);
		expect(JSON.stringify(beforeDistribution)).not.toContain(COOK_TOKEN.name);
	});

	it("sends spectators, unseated players, and public viewers zero character tokens", () => {
		const viewers = [
			{ role: "spectator" as const, seatId: "sp-secret-id" },
			{ role: "player" as const, seatId: "p6-secret-id", seatNumber: null },
			{ role: "public" as const },
		];

		for (const viewer of viewers) {
			const view = projectTableView(baseState, viewer);
			expect(view.seats).toHaveLength(5);
			for (const seat of view.seats) {
				expect(seat.character).toBeUndefined();
				expect(seat.shownCharacter).toBeUndefined();
			}
			const serialized = JSON.stringify(view);
			for (const token of FIVE_CHARACTERS) {
				expect(serialized).not.toContain(token.id);
				expect(serialized).not.toContain(token.name);
			}
		}
	});

	it("shows vote hands and running counts to everyone while keeping voting speed storyteller-only", () => {
		const voteState: FullTableState = {
			...baseState,
			votingSpeed: 0.5,
			nomination: {
				nominatorSeat: 1,
				nomineeSeat: 2,
				noNominator: false,
				majority: 3,
				locked: true,
				sweepSeat: 3,
				turnSeat: 4,
				paused: false,
				complete: false,
				yesCount: 1,
				votes: {
					1: { raised: true, counted: false },
					2: { raised: false, counted: false },
					3: { raised: true, counted: true, count: 1 },
					4: { raised: false, counted: true },
					5: { raised: true, counted: false },
				},
			},
		};

		const storytellerView = projectTableView(voteState, {
			role: "storyteller",
			seatId: "st-secret-id",
		});
		expect(storytellerView.votingSpeed).toBe(0.5);
		expect(storytellerView.nomination).toMatchObject({
			nominatorSeat: 1,
			nomineeSeat: 2,
			locked: true,
			sweepSeat: 3,
			turnSeat: 4,
			yesCount: 1,
		});
		expect(storytellerView.nomination?.votes?.[3]).toEqual({
			raised: true,
			counted: true,
			count: 1,
		});

		for (const viewer of [
			{ role: "player" as const, seatId: "p1-secret-id", seatNumber: 1 },
			{ role: "spectator" as const, seatId: "sp-secret-id" },
		]) {
			const view = projectTableView(voteState, viewer);
			expect(view.nomination).toMatchObject({
				nominatorSeat: 1,
				nomineeSeat: 2,
				locked: true,
				yesCount: 1,
			});
			expect(view.nomination?.votes?.[3]).toEqual({
				raised: true,
				counted: true,
				count: 1,
			});
			expect(view.nomination?.votes?.[4]).toEqual({
				raised: false,
				counted: true,
			});
			expect(Object.hasOwn(view, "votingSpeed")).toBe(false);
			expect(JSON.stringify(view)).not.toContain("votingSpeed");
		}
	});
});

describe("M1a.3 per-seat views: host table projection and permissions", () => {
	it("restricts character assignment to storytellers and sends players no token data in viewFor", () => {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const spec = table.join({ name: "Sora", role: "spectator" });
		const names = ["Ines", "Teo", "Juno", "Bram", "Odile"];
		const players = names.map((name) => table.join({ name, role: "player" }));

		expect(st.ok && spec.ok && players.every((p) => p.ok)).toBe(true);
		if (!st.ok || !spec.ok) return;
		const playerSessions = players.map((p) => {
			if (!p.ok) throw new Error("expected player join");
			return p;
		});

		for (let i = 0; i < 5; i += 1) {
			expect(table.claimSeat(playerSessions[i].token, i + 1).ok).toBe(true);
		}

		// Non-storytellers and invalid tokens cannot assign characters
		expect(
			table.assignCharacter(playerSessions[0].token, 1, FIVE_CHARACTERS[0]),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.assignCharacter(spec.token, 1, FIVE_CHARACTERS[0]),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.assignCharacter("invalid-token", 1, FIVE_CHARACTERS[0]),
		).toMatchObject({ ok: false, code: "UNAUTHORIZED" });

		// Invalid seat numbers fail cleanly
		expect(
			table.assignCharacter(st.token, 0, FIVE_CHARACTERS[0]),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			table.assignCharacter(st.token, 6, FIVE_CHARACTERS[0]),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });

		// Storyteller assigns all 5 seats
		for (let i = 0; i < 5; i += 1) {
			expect(
				table.assignCharacter(st.token, i + 1, FIVE_CHARACTERS[i]),
			).toMatchObject({ ok: true });
		}

		// Each player's viewFor returns no token data before distribution
		for (let i = 0; i < 5; i += 1) {
			const view = table.viewFor(playerSessions[i].token);
			expect(view).not.toBeNull();
			const serialized = JSON.stringify(view);
			for (const seat of view?.seats ?? []) {
				expect(seat.character).toBeUndefined();
				expect(seat.shownCharacter).toBeUndefined();
			}
			for (let j = 0; j < 5; j += 1) {
				expect(serialized).not.toContain(FIVE_CHARACTERS[j].id);
				expect(serialized).not.toContain(FIVE_CHARACTERS[j].name);
			}
		}

		// Storyteller's viewFor sees all 5
		const stView = table.viewFor(st.token);
		expect(stView?.seats.map((s) => s.character)).toEqual(FIVE_CHARACTERS);

		// Spectator's viewFor sees none
		const specView = table.viewFor(spec.token);
		expect(specView?.seats.every((s) => s.character === undefined)).toBe(true);

		// Invalid token returns null
		expect(table.viewFor("not-a-valid-token")).toBeNull();

		// Public state never leaks characters
		const publicSerialized = JSON.stringify(table.publicState());
		for (const token of FIVE_CHARACTERS) {
			expect(publicSerialized).not.toContain(token.id);
			expect(publicSerialized).not.toContain(token.name);
		}

		// Storyteller can clear a seat's token
		expect(table.assignCharacter(st.token, 2, null)).toMatchObject({ ok: true });
		expect(table.viewFor(playerSessions[1].token)?.seats[1].character).toBeUndefined();
		expect(table.viewFor(st.token)?.seats[1].character).toBeUndefined();
	});

	it("keeps character assignments aligned when the storyteller removes a seat", () => {
		const table = createTable({ name: "Thornfield", seatCount: 6 });
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const p3 = table.join({ name: "Juno", role: "player" });
		const p4 = table.join({ name: "Bram", role: "player" });
		expect(st.ok && p3.ok && p4.ok).toBe(true);
		if (!st.ok || !p3.ok || !p4.ok) return;

		expect(table.claimSeat(p3.token, 3).ok).toBe(true);
		expect(table.claimSeat(p4.token, 4).ok).toBe(true);
		expect(table.assignCharacter(st.token, 3, FIVE_CHARACTERS[2]).ok).toBe(true);
		expect(table.assignCharacter(st.token, 4, FIVE_CHARACTERS[3]).ok).toBe(true);

		// Removing seat 3 unseats Juno (clearing seat 3's token) and shifts Bram + Toxin Mixer to seat 3
		expect(table.removeSeat(st.token, 3).ok).toBe(true);

		const junoView = table.viewFor(p3.token);
		expect(junoView?.seats.every((s) => s.character === undefined)).toBe(true);

		const bramView = table.viewFor(p4.token);
		expect(bramView?.seats[2].character).toBeUndefined();
		expect(JSON.stringify(bramView)).not.toContain(FIVE_CHARACTERS[3].name);
		expect(JSON.stringify(bramView)).not.toContain(FIVE_CHARACTERS[2].name);

		// The storyteller still sees the surviving token shifted to seat 3.
		const stView = table.viewFor(st.token);
		expect(stView?.seats[2].character).toEqual(FIVE_CHARACTERS[3]);
		expect(JSON.stringify(stView)).not.toContain(FIVE_CHARACTERS[2].name);
	});
});
