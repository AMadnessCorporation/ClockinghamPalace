import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type GameCharacter,
	isGameCharacter,
	readScript,
	type ScriptMeta,
} from "@clockingham/palace-engine";
import {
	isSeaRuntime,
	readSeaAsset,
	readSeaAssetText,
	seaAssetIndex,
} from "./assets.js";
import type { PackInfo } from "./state.js";

export const packageName = "@clockingham/palace-host";

export const defaultPackDir = fileURLToPath(
	new URL("../../../packs/issues-arising", import.meta.url),
);

export type PackScript = {
	id: string;
	meta: ScriptMeta | null;
	characters: GameCharacter[];
};

// shortcut: seed pack is cached for the process lifetime, reload when packs become editable/imported
let cachedPackCharacters: GameCharacter[] | null = null;
let cachedPackScripts: PackScript[] | null = null;

function rawScripts(): Array<{ id: string; value: unknown }> {
	if (isSeaRuntime()) {
		return seaAssetIndex()
			.pack.filter(
				(file) => file.startsWith("scripts/") && file.endsWith(".json"),
			)
			.sort()
			.map((file) => ({
				id: file.slice("scripts/".length, -".json".length),
				value: JSON.parse(readSeaAssetText(`pack/${file}`)) as unknown,
			}));
	}
	const dir = fileURLToPath(
		new URL("../../../packs/issues-arising/scripts/", import.meta.url),
	);
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => ({
			id: file.slice(0, -".json".length),
			value: JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown,
		}));
}

export function packScripts(): PackScript[] {
	if (cachedPackScripts) return cachedPackScripts;
	cachedPackScripts = rawScripts().map(({ id, value }) => {
		const script = readScript(value);
		return {
			id,
			meta: script.meta,
			characters: script.characters.filter(isGameCharacter),
		};
	});
	return cachedPackScripts;
}

export function packCharacters(): GameCharacter[] {
	if (cachedPackCharacters) return cachedPackCharacters;
	cachedPackCharacters = packScripts().flatMap(
		(script) => script.characters,
	);
	return cachedPackCharacters;
}

export function packRooms(): string[] {
	const raw = isSeaRuntime()
		? readSeaAssetText("pack/theme/rooms.json")
		: readFileSync(
				fileURLToPath(
					new URL(
						"../../../packs/issues-arising/theme/rooms.json",
						import.meta.url,
					),
				),
				"utf8",
			);
	const parsed = JSON.parse(raw) as { rooms?: unknown };
	return Array.isArray(parsed.rooms)
		? parsed.rooms.filter((room): room is string => typeof room === "string")
		: [];
}

export function readPackInfo(packDir: string): PackInfo {
	const hash = createHash("sha256");
	if (isSeaRuntime()) {
		const files = [...seaAssetIndex().pack].sort((a, b) =>
			a.localeCompare(b),
		);
		for (const file of files) {
			hash.update(file);
			hash.update("\0");
			hash.update(readSeaAsset(`pack/${file}`));
			hash.update("\0");
		}
		const raw = JSON.parse(readSeaAssetText("pack/pack.json")) as {
			id?: unknown;
			victory?: { good?: unknown; evil?: unknown };
		};
		return packInfoFromRaw(raw, hash.digest("hex"));
	}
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
	return packInfoFromRaw(raw, hash.digest("hex"));
}

function packInfoFromRaw(
	raw: { id?: unknown; victory?: { good?: unknown; evil?: unknown } },
	manifestHash: string,
): PackInfo {
	const victory = raw.victory ?? {};
	return {
		packId: typeof raw.id === "string" ? raw.id : defaultPackDir,
		manifestHash,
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
