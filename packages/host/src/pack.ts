import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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

// shortcut: seed pack is cached for the process lifetime, reload when packs become editable/imported
export type PackCharacter = {
	id: string;
	name: string;
	type: string;
	ability: string;
	reminders: string[];
	globalReminders: string[];
	reminderEffects?: Record<string, Record<string, unknown>>;
	flags?: string[];
	setupModifier?: boolean;
	bagDisabled?: boolean;
	night?: { first?: number; other?: number };
	instructions?: { first?: string; other?: string };
};
let cachedPackCharacters: PackCharacter[] | null = null;

type RawPackCharacter = {
	id: string;
	name: string;
	team: string;
	ability?: unknown;
	reminders?: unknown;
	globalReminders?: unknown;
	reminderEffects?: unknown;
	flags?: unknown;
	setupModifier?: unknown;
	bagDisabled?: unknown;
	night?: unknown;
	instructions?: unknown;
};

function rawPackCharacters(): RawPackCharacter[] {
	if (isSeaRuntime()) {
		return seaAssetIndex()
			.pack.filter(
				(file) =>
					file.startsWith("characters/") && file.endsWith(".json"),
			)
			.sort()
			.map(
				(file) =>
					JSON.parse(
						readSeaAssetText(`pack/${file}`),
					) as RawPackCharacter,
			);
	}
	const dir = fileURLToPath(
		new URL("../../../packs/issues-arising/characters/", import.meta.url),
	);
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map(
			(file) =>
				JSON.parse(readFileSync(join(dir, file), "utf8")) as RawPackCharacter,
		);
}

export function packCharacters(): PackCharacter[] {
	if (cachedPackCharacters) return cachedPackCharacters;
	cachedPackCharacters = rawPackCharacters().map((raw) => {
			const night =
				typeof raw.night === "object" &&
				raw.night !== null &&
				!Array.isArray(raw.night)
					? (raw.night as { first?: number; other?: number })
					: undefined;
			const rawInstructions =
				typeof raw.instructions === "object" &&
				raw.instructions !== null &&
				!Array.isArray(raw.instructions)
					? (raw.instructions as { first?: unknown; other?: unknown })
					: undefined;
			const instructions =
				rawInstructions &&
				(typeof rawInstructions.first === "string" ||
					typeof rawInstructions.other === "string")
					? {
							...(typeof rawInstructions.first === "string"
								? { first: rawInstructions.first }
								: {}),
							...(typeof rawInstructions.other === "string"
								? { other: rawInstructions.other }
								: {}),
						}
					: undefined;
			return {
				id: raw.id,
				name: raw.name,
				type: raw.team,
				ability: typeof raw.ability === "string" ? raw.ability : "",
				reminders: Array.isArray(raw.reminders)
					? raw.reminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				globalReminders: Array.isArray(raw.globalReminders)
					? raw.globalReminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				...(typeof raw.reminderEffects === "object" &&
				raw.reminderEffects !== null &&
				!Array.isArray(raw.reminderEffects)
					? {
							reminderEffects: raw.reminderEffects as Record<
								string,
								Record<string, unknown>
							>,
						}
					: {}),
				...(Array.isArray(raw.flags)
					? {
							flags: raw.flags.filter(
								(item): item is string => typeof item === "string",
							),
						}
					: {}),
				...(raw.setupModifier === true ? { setupModifier: true } : {}),
				...(raw.bagDisabled === true ? { bagDisabled: true } : {}),
				...(night ? { night } : {}),
				...(instructions ? { instructions } : {}),
			};
		});
	return cachedPackCharacters;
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
