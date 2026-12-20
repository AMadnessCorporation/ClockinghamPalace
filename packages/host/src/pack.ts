import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { PackInfo } from "./state.js";

export const packageName = "@clockingham/palace-host";

export const defaultPackDir = fileURLToPath(
	new URL("../../../packs/issues-arising", import.meta.url),
);

export function readPackInfo(packDir: string): PackInfo {
	const hash = createHash("sha256");
	const walk = (dir: string): string[] => {
		const files: string[] = [];
		const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) files.push(...walk(full));
			else if (entry.isFile()) files.push(full);
		}
		return files;
	};
	const files = walk(packDir).sort((a, b) =>
		relative(packDir, a).localeCompare(relative(packDir, b)),
	);
	for (const file of files) {
		hash.update(relative(packDir, file));
		hash.update("\0");
		hash.update(readFileSync(file));
		hash.update("\0");
	}
	const raw = JSON.parse(
		readFileSync(join(packDir, "pack.json"), "utf8"),
	) as {
		id?: unknown;
		victory?: { good?: unknown; evil?: unknown };
	};
	const victory = raw.victory ?? {};
	return {
		packId: typeof raw.id === "string" ? raw.id : defaultPackDir,
		manifestHash: hash.digest("hex"),
		victory: {
			good:
				typeof victory.good === "string" && victory.good.trim()
					? victory.good
					: "Good Wins",
			evil:
				typeof victory.evil === "string" && victory.evil.trim()
					? victory.evil
					: "Evil Wins",
		},
	};
}
