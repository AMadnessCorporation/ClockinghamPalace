import { describe, expect, it } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";

const BANDIT: CharacterToken = {
	id: "bandit",
	name: "Bandit",
	type: "traveller",
};

const COOK: CharacterToken = {
	id: "cook",
	name: "Cook",
	type: "townsfolk",
};

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};

function baseState(): FullTableState {
	return {
		tableId: "tbl-drifter",
		gameId: "game-drifter",
		name: "Thornfield",
		scriptName: "Issues Arising",
		seatCount: 4,
		participants: [
			{
				seatId: "st-rae",
				name: "Rae",
				role: "storyteller",
				seatNumber: null,
			},
			{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
			{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 2 },
			{ seatId: "p-juno", name: "Juno", role: "player", seatNumber: 3 },
			{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
		],
		seatTokens: new Map([
			[1, { officialToken: BANDIT }],
			[2, { officialToken: COOK }],
			[3, { officialToken: CLAIRVOYANT }],
		]),
		distributed: true,
	};
}

describe("drifter tokens", () => {
	it("projects a seated Drifter's character to players and spectators after distribution while hiding other seats", () => {
		const state = baseState();

		const playerView = projectTableView(state, {
			role: "player",
			seatId: "p-teo",
			seatNumber: 2,
		});
		expect(playerView.seats[0].character).toEqual(BANDIT);
		expect(playerView.seats[2].character).toBeUndefined();
		expect(playerView.seats[2].shownCharacter).toBeUndefined();
		expect(JSON.stringify(playerView)).not.toContain(CLAIRVOYANT.name);

		const spectatorView = projectTableView(state, {
			role: "spectator",
			seatId: "sp-sora",
		});
		expect(spectatorView.seats[0].character).toEqual(BANDIT);
		for (const seat of spectatorView.seats) {
			if (seat.seatNumber === 1) continue;
			expect(Object.hasOwn(seat, "character")).toBe(false);
			expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
		}
		const spectatorText = JSON.stringify(spectatorView);
		expect(spectatorText).not.toContain(COOK.name);
		expect(spectatorText).not.toContain(CLAIRVOYANT.name);

		const publicView = projectTableView(state, { role: "public" });
		expect(JSON.stringify(publicView)).not.toContain(BANDIT.name);
	});

	it("leaves the storyteller's view unchanged for Drifter and non-Drifter seats", () => {
		const view = projectTableView(baseState(), {
			role: "storyteller",
			seatId: "st-rae",
		});
		expect(view.seats).toEqual([
			{ seatNumber: 1, character: BANDIT },
			{ seatNumber: 2, character: COOK },
			{ seatNumber: 3, character: CLAIRVOYANT },
			{ seatNumber: 4 },
		]);
	});

	it("hides a seated Drifter from players and spectators before distribution and during the grimoire reveal", () => {
		const beforeDistribution: FullTableState = {
			...baseState(),
			distributed: false,
		};
		const revealing: FullTableState = {
			...baseState(),
			reveal: {
				phase: "revealing",
				countdownMs: 3000,
				startedAt: 0,
				endsAt: 3000,
				revealedSeats: [],
			},
		};

		for (const state of [beforeDistribution, revealing]) {
			for (const viewer of [
				{ role: "player" as const, seatId: "p-ines", seatNumber: 1 },
				{ role: "player" as const, seatId: "p-teo", seatNumber: 2 },
				{ role: "spectator" as const, seatId: "sp-sora" },
				{ role: "public" as const },
			]) {
				const view = projectTableView(state, viewer);
				const seat1 = view.seats.find((seat) => seat.seatNumber === 1);
				expect(seat1?.character).toBeUndefined();
				expect(seat1?.shownCharacter).toBeUndefined();
				expect(seat1?.revealedCharacter).toBeUndefined();
				expect(JSON.stringify(view)).not.toContain(BANDIT.name);
			}
		}

		const revealedOne: FullTableState = {
			...baseState(),
			reveal: {
				phase: "revealing",
				countdownMs: 3000,
				startedAt: 0,
				endsAt: 3000,
				revealedSeats: [1],
			},
		};
		const revealedView = projectTableView(revealedOne, {
			role: "player",
			seatId: "p-teo",
			seatNumber: 2,
		});
		expect(revealedView.seats[0].character).toBeUndefined();
		expect(revealedView.seats[0].revealedCharacter).toEqual(BANDIT);
	});
});
