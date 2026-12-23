import type { CommandHandlers, HandlerContext } from "./context.js";

export function createPointingHandlers(ctx: HandlerContext): Pick<CommandHandlers, "pointing.close" | "pointing.countdown" | "pointing.eligible" | "pointing.open" | "pointing.point" | "pointing.withdraw"> {
	const { state, recordEvent, withClientMessageId, occupiedPlayerSeats, parsePointingEligibleSeats, pointingFrozen } = ctx;
	return {
			"pointing.open": (participant, payload, clientMessageId) => {
				let eligibleSeats: number[];
				if (payload.eligibleSeats === undefined) {
					eligibleSeats = occupiedPlayerSeats();
				} else {
					const parsed = parsePointingEligibleSeats(payload.eligibleSeats);
					if (!parsed) {
						return {
							ok: false,
							code: "INVALID_POINTING",
							message: "Choose one or more seated players.",
						};
					}
					eligibleSeats = parsed;
				}
				recordEvent(
					"pointing.open",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							eligibleSeats,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"pointing.eligible": (participant, payload, clientMessageId) => {
				if (!state.pointing) {
					return {
						ok: false,
						code: "NO_POINTING",
						message: "Pointing is not open.",
					};
				}
				if (state.pointing.countdown) {
					return {
						ok: false,
						code: "POINTING_LOCKED",
						message: "Countdown has started.",
					};
				}
				const eligibleSeats = parsePointingEligibleSeats(
					payload.eligibleSeats,
				);
				if (!eligibleSeats) {
					return {
						ok: false,
						code: "INVALID_POINTING",
						message: "Choose one or more seated players.",
					};
				}
				recordEvent(
					"pointing.eligible",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							eligibleSeats,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"pointing.point": (participant, payload, clientMessageId) => {
				if (participant.seatNumber === null) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot point right now.",
					};
				}
				if (!state.pointing) {
					return {
						ok: false,
						code: "NO_POINTING",
						message: "Pointing is not open.",
					};
				}
				if (pointingFrozen()) {
					return {
						ok: false,
						code: "POINTING_LOCKED",
						message: "Choices are frozen.",
					};
				}
				const seatNumber = participant.seatNumber;
				if (
					seatNumber === null ||
					!state.pointing.eligibleSeats.includes(seatNumber)
				) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot point right now.",
					};
				}
				const targetSeat = payload.targetSeat;
				if (
					typeof targetSeat !== "number" ||
					!Number.isInteger(targetSeat) ||
					!occupiedPlayerSeats().includes(targetSeat)
				) {
					return {
						ok: false,
						code: "INVALID_POINTING",
						message: "Choose a seated player to point at.",
					};
				}
				recordEvent(
					"pointing.point",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							targetSeat,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"pointing.withdraw": (participant, _payload, clientMessageId) => {
				if (participant.seatNumber === null) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot point right now.",
					};
				}
				if (!state.pointing) {
					return {
						ok: false,
						code: "NO_POINTING",
						message: "Pointing is not open.",
					};
				}
				if (pointingFrozen()) {
					return {
						ok: false,
						code: "POINTING_LOCKED",
						message: "Choices are frozen.",
					};
				}
				const seatNumber = participant.seatNumber;
				if (
					seatNumber === null ||
					!state.pointing.eligibleSeats.includes(seatNumber)
				) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot point right now.",
					};
				}
				recordEvent(
					"pointing.withdraw",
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
				return { ok: true };
			},
			"pointing.countdown": (participant, payload, clientMessageId) => {
				if (!state.pointing) {
					return {
						ok: false,
						code: "NO_POINTING",
						message: "Pointing is not open.",
					};
				}
				if (state.pointing.countdown) {
					return {
						ok: false,
						code: "POINTING_LOCKED",
						message: "Countdown has already started.",
					};
				}
				const rawDuration = payload.durationSeconds;
				let durationSeconds = 10;
				if (rawDuration !== undefined) {
					if (
						typeof rawDuration !== "number" ||
						!Number.isInteger(rawDuration) ||
						rawDuration < 1 ||
						rawDuration > 60
					) {
						return {
							ok: false,
							code: "INVALID_POINTING",
							message: "Countdown must be from 1 to 60 seconds.",
						};
					}
					durationSeconds = rawDuration;
				}
				const now = Date.now();
				const durationMs = durationSeconds * 1000;
				recordEvent(
					"pointing.countdown",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							durationMs,
							startedAt: now,
							endsAt: now + durationMs,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"pointing.close": (participant, _payload, clientMessageId) => {
				if (!state.pointing) {
					return {
						ok: false,
						code: "NO_POINTING",
						message: "Pointing is not open.",
					};
				}
				recordEvent(
					"pointing.close",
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
