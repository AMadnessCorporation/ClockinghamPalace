import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function read(relPath: string): string {
	return readFileSync(resolve(root, relPath), "utf8");
}

describe("character type names", () => {
	it("removes exactly the four new type name hashes from scripts/name-hashes.json", () => {
		const hashes = JSON.parse(read("scripts/name-hashes.json")) as {
			always: string[];
			packOnly: string[];
		};
		expect(hashes.always).toHaveLength(103);
		expect(hashes.packOnly).toHaveLength(120);
		expect(hashes.always).not.toContain(sha256("townsfolk"));
		expect(hashes.always).not.toContain(sha256("traveller"));
		for (const word of ["outsider", "minion", "demon"]) {
			expect(hashes.packOnly, word).not.toContain(sha256(word));
			expect(hashes.always, word).not.toContain(sha256(word));
		}
		expect(hashes.always).toContain(
			"01f8b002c467352f6578f169fa947f1399f2bc44ec22c7626f51ef313dfb9fbf",
		);
		expect(hashes.packOnly).toContain(
			"003394ba687ec6774b2350aef5f276db92fd5c8cb6d7e27c72705ff6de186db9",
		);
	});

	it("uses the new type names in AGENTS.md and notes in docs/ci.md that they are allowed", () => {
		const agents = read("AGENTS.md");
		for (const name of ["Townsfolk", "Outsiders", "Minions", "Demon"]) {
			expect(agents, name).toContain(name);
		}
		const ci = read("docs/ci.md");
		for (const name of ["Townsfolk", "Outsiders", "Minions", "Demon"]) {
			expect(ci, name).toContain(name);
		}
		expect(ci).toMatch(/allowed|not forbidden|permitted/i);
	});

	it("changes every seed pack character to the new type ids and counts", () => {
		const dir = resolve(root, "packs", "issues-arising", "characters");
		const characters = readdirSync(dir)
			.filter((file) => file.endsWith(".json"))
			.map(
				(file) =>
					JSON.parse(readFileSync(join(dir, file), "utf8")) as {
						id: string;
						team: string;
					},
			);
		const counts: Record<string, number> = {};
		for (const character of characters) {
			expect(
				["townsfolk", "outsider", "minion", "demon", "drifter"],
				character.id,
			).toContain(character.team);
			counts[character.team] = (counts[character.team] ?? 0) + 1;
		}
		expect(counts).toEqual({
			townsfolk: 13,
			outsider: 4,
			minion: 4,
			demon: 1,
			drifter: 5,
		});
	});

	it("uses only the new type names in docs and AGENTS.md", () => {
		const docs = readdirSync(resolve(root, "docs"))
			.filter((file) => file.endsWith(".md") && file !== "chunks.md")
			.map((file) => `docs/${file}`);
		for (const file of [...docs, "AGENTS.md"]) {
			const text = read(file);
			expect(
				text,
				`${file} still uses an old type name`,
			).not.toMatch(
				/\b(?:innocents?|strangers?|henchm[ae]n|boss monsters?)\b/i,
			);
		}
		const operations = read("docs/storyteller-operations.md");
		for (const name of ["Townsfolk", "Outsiders", "Minions", "Demon"]) {
			expect(operations, name).toContain(name);
		}
		const packDoc = read("docs/packs-and-import.md");
		expect(packDoc).toContain("Townsfolk (13)");
		expect(packDoc).toContain("Outsiders (4)");
		expect(packDoc).toContain("Minions (4)");
		expect(packDoc).toContain("Demon (1)");
	});
});
