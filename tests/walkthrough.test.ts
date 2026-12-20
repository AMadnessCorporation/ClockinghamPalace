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

const EXPECTED_TOKENS: Record<
	number,
	{
		name: string;
		official: { id: string; name: string };
		shown: { id: string; name: string };
	}
> = {
	1: {
		name: "Ana",
		official: { id: "clairvoyant", name: "Clairvoyant" },
		shown: { id: "clairvoyant", name: "Clairvoyant" },
	},
	2: {
		name: "Ben",
		official: { id: "devil", name: "Devil" },
		shown: { id: "devil", name: "Devil" },
	},
	3: {
		name: "Cara",
		official: { id: "alcoholic", name: "Alcoholic" },
		shown: { id: "peeping-tom", name: "Peeping Tom" },
	},
	4: {
		name: "Dev",
		official: { id: "aristocrat", name: "Aristocrat" },
		shown: { id: "aristocrat", name: "Aristocrat" },
	},
	5: {
		name: "Eli",
		official: { id: "introvert", name: "Introvert" },
		shown: { id: "introvert", name: "Introvert" },
	},
	6: {
		name: "Fay",
		official: { id: "cook", name: "Cook" },
		shown: { id: "cook", name: "Cook" },
	},
	7: {
		name: "Gus",
		official: { id: "friar", name: "Friar" },
		shown: { id: "friar", name: "Friar" },
	},
};

function readWalkthroughScenario(): Record<string, unknown> {
	const path = resolveScenarioPath("walkthrough-setup", root);
	expect(path).toBe(resolve(root, "scenarios/walkthrough-setup.json"));
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("M1e.4 full walkthrough scenario: two storytellers", () => {
	it("seeds the walkthrough setup with storytellers Rae and Quinn and seats 1 to 7", () => {
		const raw = readWalkthroughScenario();
		expect(raw.coStorytellers).toEqual([{ name: "Quinn" }]);
		const parsed = parseScenario(raw);
		const seeded = seedTableFromScenario(parsed);
		try {
			const storytellers = seeded.viewers.filter(
				(viewer) => viewer.role === "storyteller",
			);
			expect(storytellers.map((viewer) => viewer.name)).toEqual([
				"Rae",
				"Quinn",
			]);
			const players = seeded.viewers.filter(
				(viewer) => viewer.role === "player",
			);
			expect(players).toHaveLength(7);

			for (const storyteller of storytellers) {
				const view = seeded.table.viewFor(storyteller.token);
				expect(view).not.toBeNull();
				if (!view) continue;
				expect(view.seatCount).toBe(7);
				for (let seatNumber = 1; seatNumber <= 7; seatNumber += 1) {
					const expected = EXPECTED_TOKENS[seatNumber];
					const seat = view.seats.find(
						(candidate) => candidate.seatNumber === seatNumber,
					);
					expect(seat, `seat ${seatNumber}`).toBeDefined();
					if (!seat) continue;
					expect(seat.character).toMatchObject(expected.official);
					expect(seat.shownCharacter).toMatchObject(expected.shown);
				}
				const seat3 = view.seats.find((seat) => seat.seatNumber === 3);
				expect(seat3?.reminders).toMatchObject([
					{ kind: "global", text: "Is The Alcoholic" },
				]);
				const seat7 = view.seats.find((seat) => seat.seatNumber === 7);
				expect(seat7?.reminders).toMatchObject([
					{ kind: "character", text: "Red Herring" },
				]);
			}

			for (const player of players) {
				const expected = EXPECTED_TOKENS[player.seatNumber ?? 0];
				expect(expected?.name).toBe(player.name);
				const view = seeded.table.viewFor(player.token);
				expect(view).not.toBeNull();
				if (!view) continue;
				const serialized = JSON.stringify(view);
				for (const token of Object.values(EXPECTED_TOKENS)) {
					for (const term of [
						token.official.id,
						token.official.name,
						token.shown.id,
						token.shown.name,
					]) {
						expect(serialized, `${player.name} leaked ${term}`).not.toContain(
							term,
						);
					}
				}
				for (const reminder of [
					"Red Herring",
					"Is The Alcoholic",
					'"reminders"',
					'"character"',
					'"shownCharacter"',
				]) {
					expect(serialized, `${player.name} leaked ${reminder}`).not.toContain(
						reminder,
					);
				}
			}
		} finally {
			seeded.table.close();
		}
	});

	it("rejects co-storyteller names that clash with another participant", () => {
		const raw = readWalkthroughScenario() as ScenarioDefinition &
			Record<string, unknown>;
		expect(() =>
			parseScenario({
				...raw,
				coStorytellers: [{ name: "Ana" }],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				coStorytellers: [{ name: "Rae" }],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				coStorytellers: [{ name: "Quinn" }, { name: "quinn" }],
			}),
		).toThrow();
	});
});
