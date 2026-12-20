import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	normalizeCharacterToken,
	normalizeSourceCharacterId,
} from "../packages/host/src/helpers.js";
import { parseScenario } from "../packages/host/src/scenario.js";

const root = resolve(import.meta.dirname, "..");
const characterPath = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
	"unwed-youth.json",
);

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

	it("keeps the seed pack idHash unchanged for Unwed Youth", () => {
		const character = JSON.parse(readFileSync(characterPath, "utf8")) as {
			id: string;
			name: string;
			idHash?: string;
		};
		expect(character.id).toBe("unwed-youth");
		expect(character.name).toBe("Unwed Youth");
		expect(character.idHash).toBe(
			"4098e1a88ff7d1811c0b9043066c8a5df457cfac8b810cbf1d7c5105d9ed0a0b",
		);
	});
});
