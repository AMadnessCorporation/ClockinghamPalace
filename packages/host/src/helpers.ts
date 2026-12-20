import { timingSafeEqual } from "node:crypto";
import type { CharacterToken, CharacterType, SeatReminder } from "@clockingham/palace-engine";
import type { TableState } from "./state.js";

export function sameSecret(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export const withClientMessageId = (
	payload: Record<string, unknown>,
	clientMessageId?: string,
): Record<string, unknown> =>
	clientMessageId ? { ...payload, clientMessageId } : payload;

export function validSeat(state: TableState, value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= state.seatCount
	);
}

export function occupiedPlayerSeats(state: TableState): number[] {
	return state.participants
		.filter(
			(participant) =>
				participant.role === "player" &&
				participant.seatNumber !== null,
		)
		.map((participant) => participant.seatNumber as number)
		.sort((a, b) => a - b);
}

export function parsePointingEligibleSeats(
	state: TableState,
	raw: unknown,
): number[] | null {
	if (!Array.isArray(raw) || raw.length === 0) return null;
	const seated = new Set(occupiedPlayerSeats(state));
	if (
		!raw.every(
			(value) =>
				typeof value === "number" &&
				Number.isInteger(value) &&
				seated.has(value),
		)
	) {
		return null;
	}
	const unique = new Set(raw as number[]);
	if (unique.size !== raw.length) return null;
	return [...unique].sort((a, b) => a - b);
}

export function pointingFrozen(state: TableState): boolean {
	return Boolean(
		state.pointing?.countdown &&
			Date.now() >= state.pointing.countdown.endsAt,
	);
}

export function findReminder(
	state: TableState,
	reminderId: string,
): { seatNumber: number; reminder: SeatReminder } | null {
	for (const [seatNumber, reminders] of state.seatReminders) {
		const reminder = reminders.find(
			(candidate) => candidate.id === reminderId,
		);
		if (reminder) return { seatNumber, reminder };
	}
	return null;
}


const legacyCharacterTypes: Record<string, CharacterType> = {
	innocent: "townsfolk",
	stranger: "outsider",
	henchman: "minion",
	"boss-monster": "demon",
};

export function normalizeCharacterToken(
	character: CharacterToken,
): CharacterToken {
	if (typeof character !== "object" || character === null) return character;
	let next = character;
	if (next.id === "altruist" || next.name === "Altruist") {
		next = { ...next, id: "peeping-tom", name: "Peeping Tom" };
	}
	if (next.id === "pure-maiden" || next.name === "Pure Maiden") {
		next = { ...next, id: "unwed-youth", name: "Unwed Youth" };
	}
	const type = legacyCharacterTypes[String(next.type)];
	if (type) next = { ...next, type };
	return next;
}

export function normalizeSourceCharacterId(value: string): string {
	if (value === "altruist") return "peeping-tom";
	if (value === "pure-maiden") return "unwed-youth";
	return value;
}

export const reminderKinds: readonly SeatReminder["kind"][] = [
	"character",
	"global",
	"custom",
];

export function reminderFromPayload(value: unknown): SeatReminder | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const record = value as Record<string, unknown>;
	if (
		typeof record.id !== "string" ||
		!record.id ||
		typeof record.kind !== "string" ||
		!reminderKinds.includes(record.kind as SeatReminder["kind"]) ||
		typeof record.text !== "string"
	) {
		return null;
	}
	return {
		id: record.id,
		kind: record.kind as SeatReminder["kind"],
		text: record.text,
		...(typeof record.sourceCharacterId === "string"
			? {
					sourceCharacterId: normalizeSourceCharacterId(
						record.sourceCharacterId,
					),
				}
			: {}),
		...(typeof record.effects === "object" &&
		record.effects !== null &&
		!Array.isArray(record.effects)
			? { effects: record.effects as Record<string, unknown> }
			: {}),
	};
}

const characterTypes: readonly CharacterType[] = [
	"townsfolk",
	"outsider",
	"minion",
	"demon",
	"drifter",
];

export function isCharacterToken(value: unknown): value is CharacterToken {
	if (typeof value !== "object" || value === null) return false;
	const token = value as Record<string, unknown>;
	return (
		typeof token.id === "string" &&
		token.id.trim().length > 0 &&
		typeof token.name === "string" &&
		token.name.trim().length > 0 &&
		typeof token.type === "string" &&
		characterTypes.includes(token.type as CharacterType)
	);
}

type AnswerShape = { pickCount?: number; notYourself?: boolean };

export function parseAnswerShape(
	value: unknown,
): { ok: true; shape?: AnswerShape } | { ok: false } {
	if (value === undefined) return { ok: true };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { ok: false };
	}
	const record = value as Record<string, unknown>;
	const shape: AnswerShape = {};
	if (record.pickCount !== undefined) {
		if (
			typeof record.pickCount !== "number" ||
			!Number.isInteger(record.pickCount) ||
			record.pickCount <= 0
		) {
			return { ok: false };
		}
		shape.pickCount = record.pickCount;
	}
	if (record.notYourself !== undefined) {
		if (typeof record.notYourself !== "boolean") return { ok: false };
		shape.notYourself = record.notYourself;
	}
	return {
		ok: true,
		...(Object.keys(shape).length > 0 ? { shape } : {}),
	};
}
