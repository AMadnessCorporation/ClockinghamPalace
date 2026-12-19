import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = resolve(import.meta.dirname, "..", "scripts", "hash-name.mjs");

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

describe("hash-name script", () => {
	it("prints SHA-256 hashes in the normalized form name-hashes.json uses", () => {
		for (const [args, normalized] of [
			[["Zorblax"], "zorblax"],
			[["Glim", "Blox-"], "glim blox"],
		] as const) {
			const res = spawnSync(process.execPath, [scriptPath, ...args], {
				encoding: "utf8",
			});
			expect(res.status).toBe(0);
			expect(res.stdout.trim()).toBe(sha256(normalized));
		}
	});
});
