import { describe, expect, it } from "vitest";
import {
	normalizeCharacterToken,
	normalizeSourceCharacterId,
} from "../packages/host/src/helpers.js";
import { parseScenario } from "../packages/host/src/scenario.js";

describe("Unwed Youth rename", () => {
	it("reads the legacy pure-maiden id and maps it to unwed-youth", () => {
		const legacy = {
			id: "pure-maiden",
			name: "Pure Maiden",
			type: "townsfolk" as const,
		};
		expect(normalizeCharacterToken(legacy)).toEqual({
			id: "unwed-youth",
			name: "Unwed Youth",
			type: "townsfolk",
		});
		expect(
			normalizeCharacterToken({
				...legacy,
				id: "legacy-token",
			}),
		).toEqual({
			id: "unwed-youth",
			name: "Unwed Youth",
			type: "townsfolk",
		});
		expect(normalizeSourceCharacterId("pure-maiden")).toBe("unwed-youth");
		const scenario = parseScenario({
			name: "Legacy",
			seatCount: 5,
			storyteller: { name: "Rae" },
			seats: [{ seatNumber: 1, character: legacy }],
		});
		expect(scenario.seats[0]?.character).toMatchObject({
			id: "unwed-youth",
			name: "Unwed Youth",
			type: "townsfolk",
		});
	});

});
