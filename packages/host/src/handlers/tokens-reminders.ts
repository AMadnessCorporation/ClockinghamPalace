import type { CharacterToken, SeatReminder } from "@clockingham/palace-engine";
import { isCharacterToken, normalizeCharacterToken, reminderKinds } from "../helpers.js";

import type { CommandHandlers, HandlerContext } from "./context.js";

export function createTokensRemindersHandlers(ctx: HandlerContext): Pick<CommandHandlers, "alignment.set" | "character.acknowledge" | "character.assign" | "reminder.add" | "reminder.move" | "reminder.remove" | "shroud.set"> {
	const { state, recordEvent, withClientMessageId, findReminder } = ctx;
	return {
			"character.assign": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				const officialToken = normalizeCharacterToken(
					payload.character as CharacterToken,
				) as CharacterToken | null | undefined;
				const shownToken = normalizeCharacterToken(
					payload.shownCharacter as CharacterToken,
				) as CharacterToken | null | undefined;
				const notify = payload.notify === true;
				if (officialToken === null) {
					recordEvent(
						"character.assign",
						withClientMessageId(
							{
								actorSeatId: participant.seatId,
								actorName: participant.name,
								seatNumber,
								officialToken: null,
								shownToken: null,
								notify,
							},
							clientMessageId,
						),
						["storyteller"],
					);
					return { ok: true };
				}
				if (!isCharacterToken(officialToken)) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character token is not valid.",
					};
				}
				if (
					shownToken !== undefined &&
					shownToken !== null &&
					!isCharacterToken(shownToken)
				) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character token is not valid.",
					};
				}
				const official: CharacterToken = {
					id: officialToken.id,
					name: officialToken.name,
					type: officialToken.type,
				};
				const shown: CharacterToken | undefined = shownToken
					? { id: shownToken.id, name: shownToken.name, type: shownToken.type }
					: undefined;
				recordEvent(
					"character.assign",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							officialToken: official,
							shownToken: shown ?? null,
							notify,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"character.acknowledge": (participant, _payload, clientMessageId) => {
				const seatNumber = participant.seatNumber;
				if (
					!state.distributed ||
					seatNumber === null ||
					!state.seatTokens.has(seatNumber)
				) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "There is nothing to acknowledge.",
					};
				}
				recordEvent(
					"character.acknowledge",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
						},
						clientMessageId,
					),
					["storyteller", participant.seatId],
				);
				return { ok: true };
			},
			"shroud.set": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				if (typeof payload.shrouded !== "boolean") {
					return {
						ok: false,
						code: "INVALID_SHROUD",
						message: "Shroud state is not valid.",
					};
				}
				const publish = payload.publish === true;
				recordEvent(
					"shroud.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							shrouded: payload.shrouded,
							...(publish ? { publish: true } : {}),
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"alignment.set": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				const alignment = payload.alignment;
				if (
					alignment !== null &&
					alignment !== "good" &&
					alignment !== "evil"
				) {
					return {
						ok: false,
						code: "INVALID_ALIGNMENT",
						message: "Alignment must be good, evil or cleared.",
					};
				}
				const notify = payload.notify === true;
				recordEvent(
					"alignment.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							alignment,
							notify,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"reminder.add": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				const raw = payload.reminder;
				if (
					typeof raw !== "object" ||
					raw === null ||
					Array.isArray(raw)
				) {
					return {
						ok: false,
						code: "INVALID_REMINDER",
						message: "That reminder is not valid.",
					};
				}
				const input = raw as Record<string, unknown>;
				const kind = input.kind;
				const text = input.text;
				if (
					typeof kind !== "string" ||
					!reminderKinds.includes(kind as SeatReminder["kind"]) ||
					typeof text !== "string"
				) {
					return {
						ok: false,
						code: "INVALID_REMINDER",
						message: "That reminder is not valid.",
					};
				}
				const trimmed = text.trim();
				if (
					kind === "custom"
						? trimmed.length < 1 || trimmed.length > 16
						: trimmed.length < 1
				) {
					return {
						ok: false,
						code: "INVALID_REMINDER",
						message: "That reminder is not valid.",
					};
				}
				const effects = input.effects;
				state.reminderCounter += 1;
				const reminder: SeatReminder = {
					id: `rem-${state.reminderCounter}`,
					kind: kind as SeatReminder["kind"],
					text: trimmed,
					...(typeof input.sourceCharacterId === "string" &&
					input.sourceCharacterId.length > 0
						? { sourceCharacterId: input.sourceCharacterId }
						: {}),
					...(typeof effects === "object" &&
					effects !== null &&
					!Array.isArray(effects)
						? { effects: effects as Record<string, unknown> }
						: {}),
				};
				recordEvent(
					"reminder.add",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							reminder,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"reminder.move": (participant, payload, clientMessageId) => {
				const reminderId =
					typeof payload.reminderId === "string" ? payload.reminderId : "";
				const found = findReminder(reminderId);
				if (!found) {
					return {
						ok: false,
						code: "INVALID_REMINDER",
						message: "That reminder does not exist.",
					};
				}
				const seatNumber = payload.seatNumber as number;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				recordEvent(
					"reminder.move",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							reminderId,
							seatNumber,
							fromSeat: found.seatNumber,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"reminder.remove": (participant, payload, clientMessageId) => {
				const reminderId =
					typeof payload.reminderId === "string" ? payload.reminderId : "";
				const found = findReminder(reminderId);
				if (!found) {
					return {
						ok: false,
						code: "INVALID_REMINDER",
						message: "That reminder does not exist.",
					};
				}
				recordEvent(
					"reminder.remove",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							reminderId,
							seatNumber: found.seatNumber,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
	};
}
