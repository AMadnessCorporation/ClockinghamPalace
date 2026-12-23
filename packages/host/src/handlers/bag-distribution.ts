import { type CharacterToken, can } from "@clockingham/palace-engine";
import { isCharacterToken, normalizeCharacterToken } from "../helpers.js";

import { builtinScript } from "../library.js";
import { permissionActor } from "../types.js";
import type { CommandHandlers, HandlerContext } from "./context.js";

export function createBagDistributionHandlers(ctx: HandlerContext): Pick<CommandHandlers, "bag.add" | "bag.remove" | "bag.draw" | "bluff.set" | "distribute" | "script.set"> {
	const { state, recordEvent, withClientMessageId, saveRecord, permissionState } = ctx;
	return {
			"bag.add": (participant, payload, clientMessageId) => {
				const character = normalizeCharacterToken(
					payload.character as CharacterToken,
				);
				if (!isCharacterToken(character)) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character token is not valid.",
					};
				}
				const token: CharacterToken = {
					id: character.id,
					name: character.name,
					type: character.type,
				};
				recordEvent(
					"bag.add",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							character: token,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"bag.remove": (participant, payload, clientMessageId) => {
				const character = normalizeCharacterToken(
					payload.character as CharacterToken,
				);
				if (!isCharacterToken(character)) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character token is not valid.",
					};
				}
				if (!state.bag.some((token) => token.id === character.id)) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character is not in the bag.",
					};
				}
				const token: CharacterToken = {
					id: character.id,
					name: character.name,
					type: character.type,
				};
				recordEvent(
					"bag.remove",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							character: token,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"bag.draw": (participant, _payload, clientMessageId) => {
				const occupiedSeats = state.participants
					.filter((p) => p.role === "player" && p.seatNumber !== null)
					.map((p) => p.seatNumber as number)
					.sort((a, b) => a - b);
				const shuffled = state.bag.map((token) => ({
					id: token.id,
					name: token.name,
					type: token.type,
				}));
				for (let i = shuffled.length - 1; i > 0; i -= 1) {
					const j = state.bytes(4).readUInt32BE(0) % (i + 1);
					const current = shuffled[i];
					shuffled[i] = shuffled[j];
					shuffled[j] = current;
				}
				if (shuffled.length === 0) return { ok: true };
				const assignments = shuffled
					.slice(0, occupiedSeats.length)
					.map((character, index) => ({
						seatNumber: occupiedSeats[index],
						character,
					}));
				recordEvent(
					"bag.draw",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							assignments,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"bluff.set": (participant, payload, clientMessageId) => {
				const slot = payload.slot;
				if (
					typeof slot !== "number" ||
					!Number.isInteger(slot) ||
					slot < 0 ||
					slot > 2
				) {
					return {
						ok: false,
						code: "INVALID_SLOT",
						message: "Choose bluff slot 0, 1 or 2.",
					};
				}
				const raw = payload.character;
				const normalized =
					raw === null
						? null
						: normalizeCharacterToken(raw as CharacterToken);
				let character: CharacterToken | null;
				if (normalized === null) {
					character = null;
				} else if (
					isCharacterToken(normalized) &&
					(normalized.type === "townsfolk" || normalized.type === "outsider")
				) {
					character = {
						id: normalized.id,
						name: normalized.name,
						type: normalized.type,
					};
				} else {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That character token is not valid.",
					};
				}
				recordEvent(
					"bluff.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							slot,
							character,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"script.set": (participant, payload, clientMessageId) => {
				const denied = can(
					permissionActor(participant),
					"script.set",
					permissionState(participant),
				);
				if (!denied.ok) {
					return { ok: false, code: denied.code, message: denied.message };
				}
				const scriptId = payload.scriptId;
				if (typeof scriptId !== "string" || scriptId.length === 0) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "Choose a script.",
					};
				}
				const script = state.library
					? state.library.resolveScript(scriptId)
					: builtinScript(scriptId);
				if (!script) {
					return {
						ok: false,
						code: "INVALID_CHARACTER",
						message: "That script is not on this host.",
					};
				}
				recordEvent(
					"script.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							scriptId: script.id,
							scriptName: script.name,
							meta: script.meta,
							characters: script.characters,
						},
						clientMessageId,
					),
					["all"],
				);
				state.library?.rememberScript(script);
				saveRecord();
				return { ok: true };
			},
			distribute: (participant, _payload, clientMessageId) => {
				recordEvent(
					"distribute",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
	};
}
