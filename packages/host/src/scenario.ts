import { resolve, sep } from "node:path";
import type { CharacterToken, CharacterType } from "@clockingham/palace-engine";
import {
	normalizeCharacterToken,
	normalizeSourceCharacterId,
} from "./helpers.js";
import { createTable, MAX_SEATS, MIN_SEATS, type Table } from "./index.js";

export type ScenarioCharacter = CharacterToken;

export type ScenarioReminder = {
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

// shortcut: scenario setup data (bag, bluffs, counts, distributed) is reference-only until M1b.1-M1b.3 build it.
export type ScenarioSetup = {
	bag: ScenarioCharacter[];
	bluffs: ScenarioCharacter[];
	counts: Partial<Record<CharacterType, number>>;
	distributed: boolean;
};

export type ScenarioPerson = {
	name: string;
	pronouns?: string;
};

export type ScenarioSeat = {
	seatNumber: number;
	player?: ScenarioPerson;
	character?: ScenarioCharacter;
	shownCharacter?: ScenarioCharacter | null;
	reminders?: ScenarioReminder[];
};

export type ScenarioStep = {
	label: string;
	seatCount?: number;
	seats?: ScenarioSeat[];
};

export type ScenarioDefinition = {
	name: string;
	scriptName?: string;
	seed?: string | number;
	seatCount: number;
	storyteller: ScenarioPerson;
	coStorytellers?: ScenarioPerson[];
	seats: ScenarioSeat[];
	spectators?: ScenarioPerson[];
	steps?: ScenarioStep[];
	setup?: ScenarioSetup;
};

export type ScenarioViewer = {
	token: string;
	role: "storyteller" | "player" | "spectator";
	name: string;
	seatNumber: number | null;
};

export type SeededScenario = {
	table: Table;
	viewers: ScenarioViewer[];
	stepIndex: number;
	stepCount: number;
	stepLabel: string;
};

const characterTypes: readonly CharacterType[] = [
	"townsfolk",
	"outsider",
	"minion",
	"demon",
	"drifter",
];

const reminderKinds: readonly ScenarioReminder["kind"][] = [
	"character",
	"global",
	"custom",
];

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function parseSeatCount(value: unknown, label: string): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < MIN_SEATS ||
		value > MAX_SEATS
	) {
		throw new Error(
			`${label} must be an integer from ${MIN_SEATS} to ${MAX_SEATS}`,
		);
	}
	return value;
}

function parsePerson(raw: unknown, label: string): ScenarioPerson {
	if (!isObject(raw)) throw new Error(`${label} must be an object`);
	if (!isNonEmptyString(raw.name)) {
		throw new Error(`${label}.name must be a non-empty string`);
	}
	if (raw.pronouns !== undefined && typeof raw.pronouns !== "string") {
		throw new Error(`${label}.pronouns must be a string`);
	}
	const pronouns =
		typeof raw.pronouns === "string" ? raw.pronouns.trim() : "";
	return {
		name: raw.name.trim(),
		...(pronouns ? { pronouns } : {}),
	};
}

function parseCharacter(raw: unknown, label: string): ScenarioCharacter {
	if (!isObject(raw)) throw new Error(`${label} must be an object`);
	if (!isNonEmptyString(raw.id)) {
		throw new Error(`${label}.id must be a non-empty string`);
	}
	if (!isNonEmptyString(raw.name)) {
		throw new Error(`${label}.name must be a non-empty string`);
	}
	if (typeof raw.type !== "string") {
		throw new Error(`${label}.type is not valid`);
	}
	const normalized = normalizeCharacterToken({
		id: raw.id.trim(),
		name: raw.name.trim(),
		type: raw.type as CharacterType,
	});
	if (!characterTypes.includes(normalized.type)) {
		throw new Error(`${label}.type is not valid`);
	}
	return normalized;
}

function parseReminder(raw: unknown, label: string): ScenarioReminder {
	if (!isObject(raw)) throw new Error(`${label} must be an object`);
	if (
		typeof raw.kind !== "string" ||
		!reminderKinds.includes(raw.kind as ScenarioReminder["kind"])
	) {
		throw new Error(`${label}.kind is not valid`);
	}
	if (!isNonEmptyString(raw.text)) {
		throw new Error(`${label}.text must be a non-empty string`);
	}
	const text = raw.text.trim();
	if (raw.kind === "custom" && text.length > 16) {
		throw new Error(`${label}.text must be 1 to 16 characters`);
	}
	let sourceCharacterId: string | undefined;
	if (raw.sourceCharacterId !== undefined) {
		if (!isNonEmptyString(raw.sourceCharacterId)) {
			throw new Error(`${label}.sourceCharacterId must be a non-empty string`);
		}
		sourceCharacterId = normalizeSourceCharacterId(
			raw.sourceCharacterId.trim(),
		);
	}
	let effects: Record<string, unknown> | undefined;
	if (raw.effects !== undefined) {
		if (!isObject(raw.effects)) {
			throw new Error(`${label}.effects must be an object`);
		}
		effects = { ...raw.effects };
	}
	return {
		kind: raw.kind as ScenarioReminder["kind"],
		text,
		...(sourceCharacterId !== undefined ? { sourceCharacterId } : {}),
		...(effects !== undefined ? { effects } : {}),
	};
}

function parseSeat(
	raw: unknown,
	maxSeats: number,
	label: string,
): ScenarioSeat {
	if (!isObject(raw)) throw new Error(`${label} must be an object`);
	const seatNumber = raw.seatNumber;
	if (
		typeof seatNumber !== "number" ||
		!Number.isInteger(seatNumber) ||
		seatNumber < 1 ||
		seatNumber > maxSeats
	) {
		throw new Error(`${label}.seatNumber must be from 1 to ${maxSeats}`);
	}
	const seat: ScenarioSeat = { seatNumber };
	if (raw.player !== undefined) {
		seat.player = parsePerson(raw.player, `${label}.player`);
	}
	if (raw.character !== undefined) {
		seat.character = parseCharacter(raw.character, `${label}.character`);
	}
	if (raw.shownCharacter === null) {
		seat.shownCharacter = null;
	} else if (raw.shownCharacter !== undefined) {
		seat.shownCharacter = parseCharacter(
			raw.shownCharacter,
			`${label}.shownCharacter`,
		);
	}
	if (raw.reminders !== undefined) {
		if (!Array.isArray(raw.reminders)) {
			throw new Error(`${label}.reminders must be an array`);
		}
		seat.reminders = raw.reminders.map((entry, index) =>
			parseReminder(entry, `${label}.reminders[${index}]`),
		);
	}
	return seat;
}

function parseSeats(
	raw: unknown,
	maxSeats: number,
	label: string,
): ScenarioSeat[] {
	if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
	const seats = raw.map((seat, index) =>
		parseSeat(seat, maxSeats, `${label}[${index}]`),
	);
	const numbers = new Set<number>();
	const names = new Set<string>();
	for (const seat of seats) {
		if (numbers.has(seat.seatNumber)) {
			throw new Error(`${label} has duplicate seat ${seat.seatNumber}`);
		}
		numbers.add(seat.seatNumber);
		if (seat.player) {
			const key = seat.player.name.toLowerCase();
			if (names.has(key)) {
				throw new Error(`${label} has duplicate player ${seat.player.name}`);
			}
			names.add(key);
		}
	}
	return seats;
}

function parseCharacterList(raw: unknown, label: string): ScenarioCharacter[] {
	if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
	return raw.map((entry, index) =>
		parseCharacter(entry, `${label}[${index}]`),
	);
}

function parseSetup(raw: unknown, label: string): ScenarioSetup {
	if (!isObject(raw)) throw new Error(`${label} must be an object`);
	const bag = parseCharacterList(raw.bag, `${label}.bag`);
	const bluffs = parseCharacterList(raw.bluffs, `${label}.bluffs`);
	if (!isObject(raw.counts)) {
		throw new Error(`${label}.counts must be an object`);
	}
	const counts: Partial<Record<CharacterType, number>> = {};
	for (const [key, value] of Object.entries(raw.counts)) {
		if (!characterTypes.includes(key as CharacterType)) {
			throw new Error(`${label}.counts has unknown type: ${key}`);
		}
		if (
			typeof value !== "number" ||
			!Number.isInteger(value) ||
			value < 0
		) {
			throw new Error(
				`${label}.counts.${key} must be a non-negative integer`,
			);
		}
		counts[key as CharacterType] = value;
	}
	if (typeof raw.distributed !== "boolean") {
		throw new Error(`${label}.distributed must be a boolean`);
	}
	return { bag, bluffs, counts, distributed: raw.distributed };
}

export function resolveScenarioPath(name: string, rootDir: string): string {
	if (!isNonEmptyString(name)) {
		throw new Error("Scenario name must be a non-empty string");
	}
	const trimmed = name.trim();
	if (
		trimmed.includes("/") ||
		trimmed.includes("\\") ||
		trimmed.includes("..") ||
		trimmed.includes("\0") ||
		!/^[A-Za-z0-9._-]+$/.test(trimmed)
	) {
		throw new Error(`Invalid scenario name: ${name}`);
	}
	const scenarioDir = resolve(rootDir, "scenarios");
	const file = resolve(
		scenarioDir,
		trimmed.endsWith(".json") ? trimmed : `${trimmed}.json`,
	);
	if (!file.startsWith(`${scenarioDir}${sep}`)) {
		throw new Error(`Invalid scenario name: ${name}`);
	}
	return file;
}

export function parseScenario(raw: unknown): ScenarioDefinition {
	if (!isObject(raw)) throw new Error("Scenario must be an object");
	if (!isNonEmptyString(raw.name)) {
		throw new Error("Scenario name must be a non-empty string");
	}
	let scriptName = "Issues Arising";
	if (raw.scriptName !== undefined) {
		if (!isNonEmptyString(raw.scriptName)) {
			throw new Error("Scenario scriptName must be a non-empty string");
		}
		scriptName = raw.scriptName.trim();
	}
	if (raw.seed !== undefined) {
		if (
			typeof raw.seed !== "string" &&
			typeof raw.seed !== "number"
		) {
			throw new Error("Scenario seed must be a string or number");
		}
		if (typeof raw.seed === "string" && !raw.seed.trim()) {
			throw new Error("Scenario seed must not be empty");
		}
		if (typeof raw.seed === "number" && !Number.isFinite(raw.seed)) {
			throw new Error("Scenario seed must be finite");
		}
	}
	const seatCount = parseSeatCount(raw.seatCount, "seatCount");
	const storyteller = parsePerson(raw.storyteller, "storyteller");
	const seats = parseSeats(raw.seats, seatCount, "seats");

	let coStorytellers: ScenarioPerson[] | undefined;
	if (raw.coStorytellers !== undefined) {
		if (!Array.isArray(raw.coStorytellers)) {
			throw new Error("coStorytellers must be an array");
		}
		coStorytellers = raw.coStorytellers.map((entry, index) =>
			parsePerson(entry, `coStorytellers[${index}]`),
		);
	}

	let spectators: ScenarioPerson[] | undefined;
	if (raw.spectators !== undefined) {
		if (!Array.isArray(raw.spectators)) {
			throw new Error("spectators must be an array");
		}
		spectators = raw.spectators.map((entry, index) =>
			parsePerson(entry, `spectators[${index}]`),
		);
	}

	if (coStorytellers || spectators) {
		const names = new Set(seats.filter((s) => s.player).map((s) => s.player?.name.toLowerCase()));
		names.add(storyteller.name.toLowerCase());
		for (const person of [...(coStorytellers ?? []), ...(spectators ?? [])]) {
			const key = person.name.toLowerCase();
			if (names.has(key)) {
				throw new Error(`Duplicate participant name: ${person.name}`);
			}
			names.add(key);
		}
	}

	let setup: ScenarioSetup | undefined;
	if (raw.setup !== undefined) {
		setup = parseSetup(raw.setup, "setup");
	}

	let steps: ScenarioStep[] | undefined;
	if (raw.steps !== undefined) {
		if (!Array.isArray(raw.steps)) {
			throw new Error("steps must be an array");
		}
		let runningSeatCount = seatCount;
		steps = raw.steps.map((entry, index) => {
			if (!isObject(entry)) {
				throw new Error(`steps[${index}] must be an object`);
			}
			if (!isNonEmptyString(entry.label)) {
				throw new Error(`steps[${index}].label must be a non-empty string`);
			}
			const step: ScenarioStep = { label: entry.label.trim() };
			if (entry.seatCount !== undefined) {
				step.seatCount = parseSeatCount(
					entry.seatCount,
					`steps[${index}].seatCount`,
				);
			}
			const stepSeatCount = step.seatCount ?? runningSeatCount;
			if (entry.seats !== undefined) {
				step.seats = parseSeats(
					entry.seats,
					stepSeatCount,
					`steps[${index}].seats`,
				);
			}
			runningSeatCount = stepSeatCount;
			return step;
		});
	}

	return {
		name: raw.name.trim(),
		scriptName,
		...(raw.seed !== undefined ? { seed: raw.seed } : {}),
		seatCount,
		storyteller,
		seats,
		...(coStorytellers ? { coStorytellers } : {}),
		...(spectators ? { spectators } : {}),
		...(steps ? { steps } : {}),
		...(setup ? { setup } : {}),
	};
}

function applyStep(
	seatCount: number,
	seats: Map<number, ScenarioSeat>,
	step: ScenarioStep,
): number {
	const nextCount = step.seatCount ?? seatCount;
	for (const stepSeat of step.seats ?? []) {
		if (stepSeat.seatNumber > nextCount) {
			throw new Error(
				`Seat ${stepSeat.seatNumber} is beyond seatCount ${nextCount}`,
			);
		}
		const previous = seats.get(stepSeat.seatNumber);
		const nextSeat: ScenarioSeat = { seatNumber: stepSeat.seatNumber };
		const player = stepSeat.player ?? previous?.player;
		if (player) nextSeat.player = player;
		let shown: ScenarioCharacter | null | undefined;
		if (stepSeat.character !== undefined) {
			nextSeat.character = stepSeat.character;
			shown = stepSeat.shownCharacter;
		} else {
			if (previous?.character) nextSeat.character = previous.character;
			shown =
				stepSeat.shownCharacter !== undefined
					? stepSeat.shownCharacter
					: previous?.shownCharacter;
		}
		if (shown) nextSeat.shownCharacter = shown;
		if (stepSeat.reminders !== undefined) {
			nextSeat.reminders = stepSeat.reminders;
		} else if (previous?.reminders !== undefined) {
			nextSeat.reminders = previous.reminders;
		}
		seats.set(stepSeat.seatNumber, nextSeat);
	}
	return nextCount;
}

export function seedTableFromScenario(
	scenario: ScenarioDefinition,
	stepIndex = 0,
): SeededScenario {
	const definition = parseScenario(scenario);
	const steps = definition.steps ?? [];
	const stepCount = steps.length + 1;
	if (
		!Number.isInteger(stepIndex) ||
		stepIndex < 0 ||
		stepIndex >= stepCount
	) {
		throw new RangeError(`Step index must be from 0 to ${stepCount - 1}`);
	}
	const stepLabel =
		stepIndex === 0 ? "Initial state" : steps[stepIndex - 1].label;

	let seatCount = definition.seatCount;
	const seats = new Map<number, ScenarioSeat>();
	for (const seat of definition.seats) {
		seats.set(seat.seatNumber, { ...seat });
	}
	for (let index = 0; index < stepIndex; index += 1) {
		seatCount = applyStep(seatCount, seats, steps[index]);
	}

	const orderedSeats = [...seats.values()]
		.filter((seat) => seat.seatNumber <= seatCount)
		.sort((a, b) => a.seatNumber - b.seatNumber);

	const table = createTable({
		name: definition.name,
		scriptName: definition.scriptName ?? "Issues Arising",
		seatCount,
		seed: definition.seed ?? definition.name,
	});
	const viewers: ScenarioViewer[] = [];
	let reminderClientCounter = 0;

	const storyteller = table.join({
		name: definition.storyteller.name,
		pronouns: definition.storyteller.pronouns,
		role: "storyteller",
		hostToken: table.hostToken,
	});
	if (!storyteller.ok) throw new Error(storyteller.message);
	viewers.push({
		token: storyteller.token,
		role: "storyteller",
		name: storyteller.participant.name,
		seatNumber: null,
	});

	for (const coStoryteller of definition.coStorytellers ?? []) {
		const joined = table.join({
			name: coStoryteller.name,
			pronouns: coStoryteller.pronouns,
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!joined.ok) throw new Error(joined.message);
		viewers.push({
			token: joined.token,
			role: "storyteller",
			name: joined.participant.name,
			seatNumber: null,
		});
	}

	for (const seat of orderedSeats) {
		if (!seat.player) continue;
		const joined = table.join({
			name: seat.player.name,
			pronouns: seat.player.pronouns,
			role: "player",
		});
		if (!joined.ok) throw new Error(joined.message);
		const claimed = table.claimSeat(joined.token, seat.seatNumber);
		if (!claimed.ok) throw new Error(claimed.message);
		if (seat.character) {
			const assigned = table.assignCharacter(
				storyteller.token,
				seat.seatNumber,
				seat.character,
				seat.shownCharacter ?? null,
			);
			if (!assigned.ok) throw new Error(assigned.message);
		}
		for (const reminder of seat.reminders ?? []) {
			reminderClientCounter += 1;
			const added = table.command(storyteller.token, {
				type: "reminder.add",
				payload: {
					seatNumber: seat.seatNumber,
					reminder: {
						kind: reminder.kind,
						text: reminder.text,
						...(reminder.sourceCharacterId !== undefined
							? { sourceCharacterId: reminder.sourceCharacterId }
							: {}),
						...(reminder.effects !== undefined
							? { effects: reminder.effects }
							: {}),
					},
				},
				clientMessageId: `rem-${reminderClientCounter}`,
			});
			if (!added.ok) throw new Error(added.message);
		}
		viewers.push({
			token: joined.token,
			role: "player",
			name: joined.participant.name,
			seatNumber: seat.seatNumber,
		});
	}

	for (const spectator of definition.spectators ?? []) {
		const joined = table.join({
			name: spectator.name,
			pronouns: spectator.pronouns,
			role: "spectator",
		});
		if (!joined.ok) throw new Error(joined.message);
		viewers.push({
			token: joined.token,
			role: "spectator",
			name: joined.participant.name,
			seatNumber: null,
		});
	}

	return { table, viewers, stepIndex, stepCount, stepLabel };
}
