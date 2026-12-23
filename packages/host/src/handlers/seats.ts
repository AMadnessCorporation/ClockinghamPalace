import { MAX_SEATS, MIN_SEATS } from "../types.js";
import type { CommandHandlers, HandlerContext } from "./context.js";

export function createSeatsHandlers(ctx: HandlerContext): Pick<CommandHandlers, "seat.add" | "seat.claim" | "seat.empty" | "seat.kick" | "seat.leave" | "seat.remove" | "seat.reorder" | "seat.shuffle" | "seat.unseat" | "seating.set"> {
	const { state, recordEvent, withClientMessageId, seatHasGameState, saveRecord } = ctx;
	return {
			"seat.claim": (participant, payload, clientMessageId) => {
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
				const seatEmpty = !state.participants.some(
					(p) => p.seatNumber === seatNumber,
				);
				const hasGameState = seatHasGameState(seatNumber);
				const seatlessPlayer =
					participant.role === "player" && participant.seatNumber === null;
				if (
					state.seatingLocked &&
					!(seatlessPlayer && seatEmpty && hasGameState)
				) {
					return {
						ok: false,
						code: "SEATING_LOCKED",
						message: "Seating is locked.",
					};
				}
				const taken = state.participants.some(
					(p) =>
						p.role === "player" &&
						p.seatNumber === seatNumber &&
						p.seatId !== participant.seatId,
				);
				if (taken) {
					return {
						ok: false,
						code: "SEAT_TAKEN",
						message: "Someone already took that seat.",
					};
				}
				recordEvent(
					"seat.claim",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true, participant };
			},
			"seat.add": (participant, clientMessageId) => {
				if (state.seatCount >= MAX_SEATS) {
					return {
						ok: false,
						code: "MAX_SEATS",
						message: `A table can have at most ${MAX_SEATS} seats.`,
					};
				}
				recordEvent(
					"seat.add",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true, seatCount: state.seatCount };
			},
			"seat.remove": (participant, payload, clientMessageId) => {
				if (state.seatCount <= MIN_SEATS) {
					return {
						ok: false,
						code: "MIN_SEATS",
						message: `A table needs at least ${MIN_SEATS} seats.`,
					};
				}
				const requested = payload.seatNumber as number | undefined;
				let target = requested;
				if (target === undefined) {
					for (let n = state.seatCount; n >= 1; n -= 1) {
						if (!state.participants.some((p) => p.seatNumber === n)) {
							target = n;
							break;
						}
					}
					if (target === undefined) {
						return {
							ok: false,
							code: "INVALID_SEAT",
							message: "Every seat is occupied. Empty a seat before removing one.",
						};
					}
				}
				if (
					!Number.isInteger(target) ||
					target < 1 ||
					target > state.seatCount
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				recordEvent(
					"seat.remove",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber: target,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true, seatCount: state.seatCount };
			},
			"seat.reorder": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				const direction = payload.direction;
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > state.seatCount ||
					(direction !== "up" && direction !== "down") ||
					(direction === "up" && seatNumber === 1) ||
					(direction === "down" && seatNumber === state.seatCount)
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat cannot move that way.",
					};
				}
				recordEvent(
					"seat.reorder",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							direction,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"seat.shuffle": (participant, _payload, clientMessageId) => {
				const order = Array.from({ length: state.seatCount }, (_, index) => index + 1);
				for (let i = order.length - 1; i > 0; i -= 1) {
					const j = state.bytes(4).readUInt32BE(0) % (i + 1);
					const current = order[i];
					order[i] = order[j];
					order[j] = current;
				}
				recordEvent(
					"seat.shuffle",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							order,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"seat.unseat": (participant, payload, clientMessageId) => {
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
					"seat.unseat",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"seat.leave": (participant, payload, clientMessageId) => {
				const seatNumber = payload.seatNumber as number;
				if (
					participant.role !== "player" ||
					participant.seatNumber === null ||
					participant.seatNumber !== seatNumber
				) {
					return {
						ok: false,
						code: "NOT_YOUR_SEAT",
						message: "You can only leave your own seat.",
					};
				}
				if (state.gameStarted === true || state.distributed === true) {
					return {
						ok: false,
						code: "INVALID_PHASE",
						message: "You cannot leave your seat once the game has started.",
					};
				}
				recordEvent(
					"seat.unseat",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"seat.kick": (participant, payload, clientMessageId) => {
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
				const targetIndex = state.participants.findIndex(
					(p) => p.seatNumber === seatNumber,
				);
				const target = targetIndex >= 0 ? state.participants[targetIndex] : null;
				if (!target) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat is empty.",
					};
				}
				recordEvent(
					"seat.kick",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							targetSeatId: target.seatId,
							targetName: target.name,
							...(target.pronouns ? { targetPronouns: target.pronouns } : {}),
							targetRole: target.role,
							targetSeatNumber: target.seatNumber,
							targetIndex,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				saveRecord();
				return { ok: true };
			},
			"seat.empty": (participant, payload, clientMessageId) => {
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
					"seat.empty",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"seating.set": (participant, payload, clientMessageId) => {
				if (typeof payload.locked !== "boolean") {
					return {
						ok: false,
						code: "INVALID_SEATING",
						message: "Seating lock must be true or false.",
					};
				}
				recordEvent(
					"seating.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							locked: payload.locked,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
	};
}
