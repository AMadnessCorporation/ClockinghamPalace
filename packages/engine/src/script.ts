export const SCRIPT_TEAMS = [
	"townsfolk",
	"outsider",
	"minion",
	"demon",
	"traveller",
] as const;

export const STORYTELLER_ONLY_TEAMS = ["fabled", "loric"] as const;

export type Team =
	| (typeof SCRIPT_TEAMS)[number]
	| (typeof STORYTELLER_ONLY_TEAMS)[number];

export type CharacterType = (typeof SCRIPT_TEAMS)[number];

export const TEAM_NAMES: Record<CharacterType, string> = {
	townsfolk: "Townsfolk",
	outsider: "Outsiders",
	minion: "Minions",
	demon: "Demon",
	traveller: "Drifter",
};

const ALL_TEAMS: readonly string[] = [...SCRIPT_TEAMS, ...STORYTELLER_ONLY_TEAMS];
const GAME_TEAMS: readonly string[] = SCRIPT_TEAMS;

function isTeam(value: string): value is Team {
	return ALL_TEAMS.includes(value);
}

export function toTeam(value: unknown): Team | null {
	if (typeof value !== "string") return null;
	if (value === "drifter") return "traveller";
	return isTeam(value) ? value : null;
}

export type SpecialEntry = {
	type: string;
	[field: string]: unknown;
};

export type ScriptCharacter = {
	id: string;
	name: string;
	team: Team;
	ability: string;
	firstNight?: number;
	otherNight?: number;
	firstNightReminder?: string;
	otherNightReminder?: string;
	reminders: string[];
	remindersGlobal: string[];
	setup: boolean;
	special: SpecialEntry[];
	jinxes: unknown[];
	[field: string]: unknown;
};

export type GameCharacter = ScriptCharacter & { team: CharacterType };

export function isGameCharacter(
	character: ScriptCharacter,
): character is GameCharacter {
	return GAME_TEAMS.includes(character.team);
}

export type ScriptMeta = {
	id: "_meta";
	name: string;
	[field: string]: unknown;
};

export type Script = {
	meta: ScriptMeta | null;
	characters: ScriptCharacter[];
};

const CHARACTER_FIELDS = [
	"id",
	"name",
	"team",
	"ability",
	"firstNight",
	"otherNight",
	"firstNightReminder",
	"otherNightReminder",
	"reminders",
	"remindersGlobal",
	"setup",
	"special",
	"jinxes",
] as const;
const STANDARD_FIELDS = new Set<string>(CHARACTER_FIELDS);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function labels(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item === "string") out.push(item);
		else if (isRecord(item) && typeof item.label === "string") {
			out.push(item.label);
		}
	}
	return out;
}

function specialEntries(value: unknown): SpecialEntry[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter(
			(item): item is Record<string, unknown> =>
				isRecord(item) && typeof item.type === "string",
		)
		.map((item) => ({ ...item }) as SpecialEntry);
}

export function readScript(json: unknown): Script {
	if (!Array.isArray(json)) {
		throw new Error("A script must be an array.");
	}
	let start = 0;
	let meta: ScriptMeta | null = null;
	if (json.length > 0 && isRecord(json[0]) && json[0].id === "_meta") {
		const raw = json[0];
		if (typeof raw.name !== "string") {
			throw new Error("Script _meta needs a string name.");
		}
		meta = { ...raw, id: "_meta", name: raw.name } as ScriptMeta;
		start = 1;
	}
	const characters: ScriptCharacter[] = [];
	for (let index = start; index < json.length; index += 1) {
		const entry = json[index];
		if (typeof entry === "string") {
			throw new Error(
				`Character "${entry}" needs the character library, which is not built yet.`,
			);
		}
		if (!isRecord(entry)) {
			throw new Error(`Script entry ${index} must be a character object.`);
		}
		const { id, name } = entry;
		if (typeof id !== "string" || id.length === 0) {
			throw new Error(`Script entry ${index} needs a string id.`);
		}
		if (typeof name !== "string" || name.length === 0) {
			throw new Error(`Character "${id}" needs a string name.`);
		}
		const team = toTeam(entry.team);
		if (!team) {
			throw new Error(`Character "${id}" needs a valid team.`);
		}
		const firstNight =
			typeof entry.firstNight === "number" && entry.firstNight !== 0
				? entry.firstNight
				: undefined;
		const otherNight =
			typeof entry.otherNight === "number" && entry.otherNight !== 0
				? entry.otherNight
				: undefined;
		const firstNightReminder =
			typeof entry.firstNightReminder === "string" &&
			entry.firstNightReminder.length > 0
				? entry.firstNightReminder
				: undefined;
		const otherNightReminder =
			typeof entry.otherNightReminder === "string" &&
			entry.otherNightReminder.length > 0
				? entry.otherNightReminder
				: undefined;
		const character = {
			id,
			name,
			team,
			ability: typeof entry.ability === "string" ? entry.ability : "",
			...(firstNight !== undefined ? { firstNight } : {}),
			...(otherNight !== undefined ? { otherNight } : {}),
			...(firstNightReminder !== undefined ? { firstNightReminder } : {}),
			...(otherNightReminder !== undefined ? { otherNightReminder } : {}),
			reminders: labels(entry.reminders),
			remindersGlobal: labels(entry.remindersGlobal),
			setup: entry.setup === true,
			special: specialEntries(entry.special),
			jinxes: Array.isArray(entry.jinxes) ? [...entry.jinxes] : [],
		} as ScriptCharacter;
		for (const [key, value] of Object.entries(entry)) {
			if (!STANDARD_FIELDS.has(key)) {
				(character as Record<string, unknown>)[key] = value;
			}
		}
		characters.push(character);
	}
	return { meta, characters };
}

export function writeScript(
	script: Script,
): Array<Record<string, unknown>> {
	const out: Array<Record<string, unknown>> = [];
	if (script.meta) out.push({ ...script.meta });
	for (const character of script.characters) {
		// Every character is written as a full object, so defaults are filled in.
		const entry: Record<string, unknown> = {
			id: character.id,
			name: character.name,
			team: character.team,
			ability: character.ability,
		};
		if (character.firstNight !== undefined) {
			entry.firstNight = character.firstNight;
		}
		if (character.otherNight !== undefined) {
			entry.otherNight = character.otherNight;
		}
		if (character.firstNightReminder !== undefined) {
			entry.firstNightReminder = character.firstNightReminder;
		}
		if (character.otherNightReminder !== undefined) {
			entry.otherNightReminder = character.otherNightReminder;
		}
		entry.reminders = [...character.reminders];
		entry.remindersGlobal = [...character.remindersGlobal];
		entry.setup = character.setup;
		entry.special = character.special.map((item) => ({ ...item }));
		entry.jinxes = [...character.jinxes];
		for (const [key, value] of Object.entries(character)) {
			if (!STANDARD_FIELDS.has(key)) entry[key] = value;
		}
		out.push(entry);
	}
	return out;
}

export function hasSpecial(
	character: ScriptCharacter | null | undefined,
	type: string,
	name: string,
): boolean {
	return Boolean(
		character &&
			Array.isArray(character.special) &&
			character.special.some(
				(entry) =>
					entry && entry.type === type && entry.name === name,
			),
	);
}

// shortcut: special entries bind by position (first reminder / first global reminder), bind by id once reminders carry ids.
export function reminderEffect(
	character: ScriptCharacter | null | undefined,
	label: string,
): Record<string, unknown> | undefined {
	if (!character) return undefined;
	if (character.reminders?.[0] === label) {
		const vote = character.special?.find(
			(entry) => entry.type === "vote" && entry.name === "multiplier",
		);
		if (vote && typeof vote.value === "number") {
			return { voteMultiplier: vote.value };
		}
	}
	if (
		character.remindersGlobal?.[0] === label &&
		hasSpecial(character, "reveal", "replace-character")
	) {
		return { revealRule: "replace-character" };
	}
	return undefined;
}

export function tokenFor(
	character:
		| Pick<GameCharacter, "id" | "name" | "team">
		| null
		| undefined,
): { id: string; name: string; type: CharacterType } {
	if (!character) throw new Error("No character to make a token from.");
	return {
		id: character.id,
		name: character.name,
		type: character.team,
	};
}
