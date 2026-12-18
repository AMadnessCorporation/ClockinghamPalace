import { describe, expect, it } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import { createTable } from "../packages/host/src/index.js";

const FIVE_CHARACTERS: readonly CharacterToken[] = [
	{ id: "laundry-attendant", name: "Laundry Attendant", type: "innocent" },
	{ id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
	{ id: "detective", name: "Detective", type: "innocent" },
	{ id: "toxin-mixer", name: "Toxin Mixer", type: "henchman" },
	{ id: "devil", name: "Devil", type: "boss-monster" },
];

const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "stranger",
};

const ALTRUIST: CharacterToken = {
	id: "altruist",
	name: "Altruist",
	type: "innocent",
};

describe("M0.5 per-seat views: engine projection", () => {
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

	it("sends each of 5 seated players only their own character and never leaks others or seatIds", () => {
		for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
			const own = FIVE_CHARACTERS[seatNumber - 1];
			const view = projectTableView(baseState, {
				role: "player",
				seatId: `p${seatNumber}-secret-id`,
				seatNumber,
			});

			expect(view.seats).toHaveLength(5);
			for (const seat of view.seats) {
				if (seat.seatNumber === seatNumber) {
					expect(seat.character).toEqual(own);
				} else {
					expect(seat.character).toBeUndefined();
				}
				expect(seat.shownCharacter).toBeUndefined();
			}

			const serialized = JSON.stringify(view);
			expect(serialized).toContain(own.id);
			expect(serialized).toContain(own.name);
			for (const other of FIVE_CHARACTERS) {
				if (other.id === own.id) continue;
				expect(serialized).not.toContain(other.id);
				expect(serialized).not.toContain(other.name);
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
				shownCharacter: FIVE_CHARACTERS[i],
			});
		}

		const serialized = JSON.stringify(view);
		for (const participant of baseState.participants) {
			expect(serialized).not.toContain(participant.seatId);
		}
	});

	it("shows a disguised player only their shownToken while storyteller sees both official and shown", () => {
		const disguisedState: FullTableState = {
			...baseState,
			seatTokens: new Map([
				[1, { officialToken: ALCOHOLIC, shownToken: ALTRUIST }],
				[2, { officialToken: FIVE_CHARACTERS[1] }],
			]),
		};

		const seat1View = projectTableView(disguisedState, {
			role: "player",
			seatId: "p1-secret-id",
			seatNumber: 1,
		});
		expect(seat1View.seats[0].character).toEqual(ALTRUIST);
		expect(seat1View.seats[0].shownCharacter).toBeUndefined();
		const serialized = JSON.stringify(seat1View);
		expect(serialized).toContain(ALTRUIST.name);
		expect(serialized).not.toContain(ALCOHOLIC.id);
		expect(serialized).not.toContain(ALCOHOLIC.name);
		expect(serialized).not.toContain(FIVE_CHARACTERS[1].name);

		const stView = projectTableView(disguisedState, {
			role: "storyteller",
			seatId: "st-secret-id",
		});
		expect(stView.seats[0]).toEqual({
			seatNumber: 1,
			character: ALCOHOLIC,
			shownCharacter: ALTRUIST,
		});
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
});

describe("M0.5 per-seat views: host table projection and permissions", () => {
	it("restricts character assignment to storytellers and projects per-viewer state via viewFor", () => {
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

		// Each player's viewFor returns ONLY their own character
		for (let i = 0; i < 5; i += 1) {
			const view = table.viewFor(playerSessions[i].token);
			expect(view).not.toBeNull();
			const serialized = JSON.stringify(view);
			expect(view?.seats[i].character).toEqual(FIVE_CHARACTERS[i]);
			for (let j = 0; j < 5; j += 1) {
				if (i === j) continue;
				expect(view?.seats[j].character).toBeUndefined();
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
		expect(bramView?.seats[2].character).toEqual(FIVE_CHARACTERS[3]);
		expect(JSON.stringify(bramView)).not.toContain(FIVE_CHARACTERS[2].name);
	});
});
