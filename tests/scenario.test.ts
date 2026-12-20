import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	parseScenario,
	resolveScenarioPath,
	type ScenarioDefinition,
	seedTableFromScenario,
} from "../packages/host/src/scenario.js";

const root = resolve(import.meta.dirname, "..");

const BASE_SCENARIO: ScenarioDefinition = {
	name: "Thornfield",
	scriptName: "Issues Arising",
	seed: "thornfield-five-seat-v1",
	seatCount: 5,
	storyteller: { name: "Rae" },
	seats: [
		{
			seatNumber: 1,
			player: { name: "Ines", pronouns: "she/her" },
			character: {
				id: "laundry-attendant",
				name: "Laundry Attendant",
				type: "innocent",
			},
		},
		{
			seatNumber: 2,
			player: { name: "Teo" },
			character: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
		},
		{
			seatNumber: 3,
			player: { name: "Juno" },
			character: { id: "detective", name: "Detective", type: "innocent" },
		},
		{
			seatNumber: 4,
			player: { name: "Bram" },
			character: { id: "toxin-mixer", name: "Toxin Mixer", type: "henchman" },
		},
		{
			seatNumber: 5,
			player: { name: "Odile" },
			character: { id: "devil", name: "Devil", type: "boss-monster" },
		},
	],
};

describe("M0.6 scenario runner: parsing and path resolution", () => {
	it("ships a valid 5-seat scenario file at scenarios/five-seat-game.json", () => {
		const path = resolveScenarioPath("five-seat-game", root);
		expect(path).toBe(resolve(root, "scenarios/five-seat-game.json"));

		const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
		const parsed = parseScenario(raw);

		expect(parsed.seatCount).toBe(5);
		expect(parsed.storyteller.name.trim().length).toBeGreaterThan(0);
		expect(parsed.seats).toHaveLength(5);

		const playerNames = new Set(parsed.seats.map((s) => s.player?.name));
		const charIds = new Set(parsed.seats.map((s) => s.character?.id));
		expect(playerNames.size).toBe(5);
		expect(charIds.size).toBe(5);
		expect(parsed.seats.every((s) => s.player && s.character)).toBe(true);
	});

	it("rejects path traversal when resolving scenario names", () => {
		expect(() => resolveScenarioPath("../package", root)).toThrow();
		expect(() => resolveScenarioPath("../../etc/passwd", root)).toThrow();
		expect(() => resolveScenarioPath("", root)).toThrow();
	});

	it("rejects invalid scenario definitions", () => {
		expect(() => parseScenario(null)).toThrow();
		expect(() => parseScenario({ ...BASE_SCENARIO, seatCount: 4 })).toThrow();
		expect(() => parseScenario({ ...BASE_SCENARIO, seatCount: 21 })).toThrow();
		expect(() =>
			parseScenario({ ...BASE_SCENARIO, storyteller: { name: "" } }),
		).toThrow();
		expect(() =>
			parseScenario({
				...BASE_SCENARIO,
				seats: [
					...BASE_SCENARIO.seats,
					{ seatNumber: 6, player: { name: "Extra" } },
				],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...BASE_SCENARIO,
				seats: [
					BASE_SCENARIO.seats[0],
					{ seatNumber: 1, player: { name: "DuplicateSeat" } },
				],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...BASE_SCENARIO,
				seats: [
					BASE_SCENARIO.seats[0],
					{ seatNumber: 2, player: { name: "Ines" } },
				],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...BASE_SCENARIO,
				seats: [
					{
						seatNumber: 1,
						player: { name: "Ines" },
						character: { id: "bad", name: "Bad", type: "invalid" as never },
					},
				],
			}),
		).toThrow();
	});
});

describe("M0.6 scenario runner: deterministic seeding and per-seat views", () => {
	it("produces the exact same tableId, gameId, tokens, and per-viewer views every time", () => {
		const run1 = seedTableFromScenario(BASE_SCENARIO);
		const run2 = seedTableFromScenario(BASE_SCENARIO);

		expect(run1.table.tableId).toBe(run2.table.tableId);
		expect(run1.table.gameId).toBe(run2.table.gameId);
		expect(run1.table.hostToken).toBe(run2.table.hostToken);
		expect(run1.table.publicState()).toEqual(run2.table.publicState());
		expect(run1.viewers).toEqual(run2.viewers);

		for (let i = 0; i < run1.viewers.length; i += 1) {
			const v1 = run1.viewers[i];
			const v2 = run2.viewers[i];
			expect(run1.table.viewFor(v1.token)).toEqual(
				run2.table.viewFor(v2.token),
			);
		}
	});

	it("gives the storyteller all characters, each player no tokens yet, and spectators none", () => {
		const seeded = seedTableFromScenario({
			...BASE_SCENARIO,
			spectators: [{ name: "Sora" }],
		});

		const st = seeded.viewers.find((v) => v.role === "storyteller");
		expect(st).toBeDefined();
		if (!st) throw new Error("Missing storyteller viewer");
		const stView = seeded.table.viewFor(st.token);
		expect(stView?.seats.map((s) => s.character?.id)).toEqual([
			"laundry-attendant",
			"bookkeeper",
			"detective",
			"toxin-mixer",
			"devil",
		]);

		const players = seeded.viewers.filter((v) => v.role === "player");
		expect(players).toHaveLength(5);
		for (const player of players) {
			const view = seeded.table.viewFor(player.token);
			expect(view).not.toBeNull();
			if (!view) throw new Error("Missing player view");
			for (const seat of view.seats) {
				expect(seat.character).toBeUndefined();
				expect(seat.shownCharacter).toBeUndefined();
			}
			const serialized = JSON.stringify(view);
			for (const seat of BASE_SCENARIO.seats) {
				if (!seat.character) continue;
				expect(serialized).not.toContain(seat.character.id);
				expect(serialized).not.toContain(seat.character.name);
			}
		}

		const spectator = seeded.viewers.find((v) => v.role === "spectator");
		expect(spectator).toBeDefined();
		if (!spectator) throw new Error("Missing spectator viewer");
		const specView = seeded.table.viewFor(spectator.token);
		expect(specView?.seats.every((s) => s.character === undefined)).toBe(true);
	});

	it("supports stepping forward, disguising a seat, and resetting cleanly to step 0", () => {
		const withSteps: ScenarioDefinition = {
			...BASE_SCENARIO,
			steps: [
				{
					label: "Disguise seat 1",
					seats: [
						{
							seatNumber: 1,
							character: {
								id: "alcoholic",
								name: "Alcoholic",
								type: "stranger",
							},
							shownCharacter: {
								id: "peeping-tom",
								name: "Peeping Tom",
								type: "innocent",
							},
						},
					],
				},
			],
		};

		const step0 = seedTableFromScenario(withSteps, 0);
		expect(step0.stepIndex).toBe(0);
		expect(step0.stepCount).toBe(2);

		const step1 = seedTableFromScenario(withSteps, 1);
		expect(step1.stepIndex).toBe(1);
		expect(step1.stepLabel).toBe("Disguise seat 1");

		const st = step1.viewers.find((v) => v.role === "storyteller");
		const seat1 = step1.viewers.find((v) => v.seatNumber === 1);
		if (!st || !seat1) throw new Error("Missing expected viewers");

		const stSeat1 = step1.table.viewFor(st.token)?.seats[0];
		expect(stSeat1?.character?.id).toBe("alcoholic");
		expect(stSeat1?.shownCharacter?.id).toBe("peeping-tom");

		const p1Seat1 = step1.table.viewFor(seat1.token)?.seats[0];
		expect(p1Seat1?.character).toBeUndefined();
		expect(p1Seat1?.shownCharacter).toBeUndefined();
		const p1Serialized = JSON.stringify(step1.table.viewFor(seat1.token));
		expect(p1Serialized).not.toContain("alcoholic");
		expect(p1Serialized).not.toContain("Alcoholic");
		expect(p1Serialized).not.toContain("peeping-tom");
		expect(p1Serialized).not.toContain("Peeping Tom");

		const reset = seedTableFromScenario(withSteps, 0);
		expect(reset.table.viewFor(st.token)).toEqual(
			step0.table.viewFor(st.token),
		);

		expect(() => seedTableFromScenario(withSteps, -1)).toThrow();
		expect(() => seedTableFromScenario(withSteps, 2)).toThrow();
	});
});
