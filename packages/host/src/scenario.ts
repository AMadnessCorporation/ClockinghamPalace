import { resolve, sep } from "node:path";
import type { CharacterToken, CharacterType } from "@clockingham/palace-engine";
import { createTable, MAX_SEATS, MIN_SEATS, type Table } from "./index.js";

export type ScenarioCharacter = CharacterToken;

export type ScenarioPerson = {
	name: string;
	pronouns?: string;
};

export type ScenarioSeat = {
	seatNumber: number;
	player?: ScenarioPerson;
	character?: ScenarioCharacter;
	shownCharacter?: ScenarioCharacter | null;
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
	seats: ScenarioSeat[];
	spectators?: ScenarioPerson[];
	steps?: ScenarioStep[];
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
	"innocent",
	"stranger",
	"henchman",
	"boss-monster",
	"drifter",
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
	if (
		typeof raw.type !== "string" ||
		!characterTypes.includes(raw.type as CharacterType)
	) {
		throw new Error(`${label}.type is not valid`);
	}
	return {
		id: raw.id.trim(),
		name: raw.name.trim(),
		type: raw.type as CharacterType,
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

	let spectators: ScenarioPerson[] | undefined;
	if (raw.spectators !== undefined) {
		if (!Array.isArray(raw.spectators)) {
			throw new Error("spectators must be an array");
		}
		spectators = raw.spectators.map((entry, index) =>
			parsePerson(entry, `spectators[${index}]`),
		);
		const names = new Set(seats.filter((s) => s.player).map((s) => s.player?.name.toLowerCase()));
		names.add(storyteller.name.toLowerCase());
		for (const spectator of spectators) {
			const key = spectator.name.toLowerCase();
			if (names.has(key)) {
				throw new Error(`Duplicate participant name: ${spectator.name}`);
			}
			names.add(key);
		}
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
		...(spectators ? { spectators } : {}),
		...(steps ? { steps } : {}),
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
