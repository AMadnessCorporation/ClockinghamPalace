import type { CommandHandlers, HandlerContext } from "./context.js";

export function createTimerHandlers(ctx: HandlerContext): Pick<CommandHandlers, "timer.cancel" | "timer.start"> {
	const { state, recordEvent, withClientMessageId } = ctx;
	return {
			"timer.start": (participant, payload, clientMessageId) => {
				const durationSeconds = payload.durationSeconds;
				if (
					typeof durationSeconds !== "number" ||
					!Number.isInteger(durationSeconds) ||
					durationSeconds < 1 ||
					durationSeconds > 3600
				) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "Enter a timer length from 1 second to 60 minutes.",
					};
				}
				if (
					payload.title !== undefined &&
					typeof payload.title !== "string"
				) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "Enter a timer length from 1 second to 60 minutes.",
					};
				}
				const sound = payload.sound === undefined ? true : payload.sound;
				const pauseDuringNominations =
					payload.pauseDuringNominations === undefined
						? true
						: payload.pauseDuringNominations;
				if (
					typeof sound !== "boolean" ||
					typeof pauseDuringNominations !== "boolean"
				) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "Enter a timer length from 1 second to 60 minutes.",
					};
				}
				const title =
					typeof payload.title === "string" ? payload.title.trim() : "";
				const now = Date.now();
				const durationMs = durationSeconds * 1000;
				const startedAt = now;
				const plannedEnd = now + durationMs;
				const paused = state.timerHeld && pauseDuringNominations;
				const endsAt = paused ? null : plannedEnd;
				recordEvent(
					"timer.start",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							...(title ? { title } : {}),
							durationMs,
							startedAt,
							endsAt,
							sound,
							pauseDuringNominations,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"timer.cancel": (participant, _payload, clientMessageId) => {
				recordEvent(
					"timer.cancel",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							cancelledBy: "manual",
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
	};
}
