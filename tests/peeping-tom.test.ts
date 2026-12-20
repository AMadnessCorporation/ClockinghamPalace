import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTable } from "../packages/host/src/index.js";
import { parseScenario } from "../packages/host/src/scenario.js";

const root = resolve(import.meta.dirname, "..");
const packCharactersDir = resolve(
	root,
	"packs",
	"issues-arising",
	"characters",
);

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-peeping-tom-"));
	tempDirs.push(dir);
	return dir;
}

function readPack(): Array<{ id: string; name: string; type: string }> {
	return readdirSync(packCharactersDir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map(
			(file) =>
				JSON.parse(
					readFileSync(join(packCharactersDir, file), "utf8"),
				) as { id: string; name: string; type: string },
		);
}

describe("Peeping Tom rename", () => {
	it("ships Peeping Tom in the seed pack under the new id and no old character name or id", () => {
		const files = readdirSync(packCharactersDir);
		expect(files).toContain("peeping-tom.json");
		expect(files.map((file) => file.toLowerCase())).not.toContain(
			"altruist.json",
		);
		const characters = readPack();
		expect(
			characters.find((character) => character.id === "peeping-tom"),
		).toMatchObject({ id: "peeping-tom", name: "Peeping Tom" });
		for (const character of characters) {
			expect(character.id.toLowerCase()).not.toBe("altruist");
			expect(character.name.toLowerCase()).not.toBe("altruist");
		}
	});

	it("names Peeping Tom in the walkthrough and character reference docs", () => {
		for (const file of [
			"docs/walkthrough.md",
			"docs/packs-and-import.md",
			"docs/storyteller-operations.md",
		]) {
			const text = readFileSync(resolve(root, file), "utf8");
			expect(text, file).toContain("Peeping Tom");
			expect(text.toLowerCase(), file).not.toContain("altruist");
		}
	});

	it("loads saved event logs and scenarios that carry the old character id as Peeping Tom", () => {
		const dataDir = tempDataDir();
		const legacy = {
			id: "altruist",
			name: "Altruist",
			type: "innocent",
		};
		const table = createTable({ name: "Thornfield", seatCount: 5, dataDir });
		const storyteller = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const player = table.join({ name: "Ines", role: "player" });
		expect(storyteller.ok && player.ok).toBe(true);
		if (!storyteller.ok || !player.ok) return;
		expect(table.claimSeat(player.token, 1)).toMatchObject({ ok: true });
		expect(
			table.command(storyteller.token, {
				type: "character.assign",
				payload: { seatNumber: 1, character: legacy },
				clientMessageId: "legacy-assign",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(storyteller.token, {
				type: "bag.add",
				payload: { character: legacy },
				clientMessageId: "legacy-bag",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(storyteller.token, {
				type: "bluff.set",
				payload: { slot: 0, character: legacy },
				clientMessageId: "legacy-bluff",
			}),
		).toMatchObject({ ok: true });
		table.close();

		const reopened = createTable({ name: "Thornfield", seatCount: 5, dataDir });
		try {
			const view = reopened.viewFor(storyteller.token) as unknown as {
				seats: Array<{
					seatNumber: number;
					character?: { id: string; name: string; type: string };
				}>;
				setup?: {
					bag: Array<{ id: string; name: string }>;
					bluffs: Array<{ id: string; name: string } | null>;
				};
			};
			expect(view.seats[0]?.character).toMatchObject({
				id: "peeping-tom",
				name: "Peeping Tom",
				type: "townsfolk",
			});
			expect(view.setup?.bag).toEqual([
				expect.objectContaining({
					id: "peeping-tom",
					name: "Peeping Tom",
					type: "townsfolk",
				}),
			]);
			expect(view.setup?.bluffs[0]).toMatchObject({
				id: "peeping-tom",
				name: "Peeping Tom",
				type: "townsfolk",
			});
		} finally {
			reopened.close();
		}

		const scenario = parseScenario({
			name: "Legacy",
			seatCount: 5,
			storyteller: { name: "Rae" },
			seats: [
				{
					seatNumber: 1,
					character: legacy,
				},
			],
		});
		expect(scenario.seats[0]?.character).toMatchObject({
			id: "peeping-tom",
			name: "Peeping Tom",
			type: "townsfolk",
		});
	});
});
