import type { CommandHandlers, HandlerContext } from "./context.js";

export function createRevealVictoryHandlers(ctx: HandlerContext): Pick<CommandHandlers, "reveal.all" | "reveal.cancel" | "reveal.halt" | "reveal.resume" | "reveal.seat" | "reveal.start" | "victory.hide" | "victory.show"> {
	const { state, recordEvent, withClientMessageId, validSeat, scheduleRevealTimer, clearRevealTimer, stepReveal, finishRevealCountdown } = ctx;
	return {
			"reveal.start": (participant, payload, clientMessageId) => {
				if (state.gameStarted !== true) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "Start a game before revealing the grimoire.",
					};
				}
				if (state.reveal) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "A grimoire reveal is already active.",
					};
				}
				const raw = payload.countdownSeconds;
				let countdownSeconds = 3;
				if (raw !== undefined) {
					if (
						typeof raw !== "number" ||
						!Number.isInteger(raw) ||
						raw < 1
					) {
						return {
							ok: false,
							code: "INVALID_TIMER",
							message: "Enter a countdown of at least 1 second.",
						};
					}
					countdownSeconds = raw;
				}
				const countdownMs = countdownSeconds * 1000;
				const startedAt = Date.now();
				recordEvent(
					"reveal.start",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							countdownMs,
							startedAt,
							endsAt: startedAt + countdownMs,
						},
						clientMessageId,
					),
					["all"],
				);
				scheduleRevealTimer(countdownMs, finishRevealCountdown);
				return { ok: true };
			},
			"reveal.cancel": (participant, _payload, clientMessageId) => {
				if (!state.reveal) {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "There is no reveal to cancel.",
					};
				}
				clearRevealTimer();
				recordEvent(
					"reveal.cancel",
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
			"reveal.halt": (participant, _payload, clientMessageId) => {
				if (state.reveal?.phase !== "revealing") {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "The grimoire is not revealing.",
					};
				}
				clearRevealTimer();
				recordEvent(
					"reveal.halt",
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
			"reveal.resume": (participant, _payload, clientMessageId) => {
				if (state.reveal?.phase !== "halted") {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "The grimoire reveal is not halted.",
					};
				}
				recordEvent(
					"reveal.resume",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
						},
						clientMessageId,
					),
					["all"],
				);
				scheduleRevealTimer(1000, stepReveal);
				return { ok: true };
			},
			"reveal.seat": (participant, payload, clientMessageId) => {
				if (state.reveal?.phase !== "revealing" && state.reveal?.phase !== "halted") {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "The grimoire is not revealing.",
					};
				}
				const seatNumber = payload.seatNumber;
				if (!validSeat(seatNumber)) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				if (!state.reveal.revealedSeats.includes(seatNumber)) {
					recordEvent(
						"reveal.seat",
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
				}
				return { ok: true };
			},
			"reveal.all": (participant, _payload, clientMessageId) => {
				if (state.reveal?.phase !== "revealing" && state.reveal?.phase !== "halted" && state.reveal?.phase !== "complete") {
					return {
						ok: false,
						code: "INVALID_TIMER",
						message: "The grimoire is not revealing.",
					};
				}
				clearRevealTimer();
				recordEvent(
					"reveal.all",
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
			"victory.show": (participant, payload, clientMessageId) => {
				const winner = payload.winner;
				if (winner !== "good" && winner !== "evil") {
					return {
						ok: false,
						code: "INVALID_VICTORY",
						message: "Choose good or evil.",
					};
				}
				if (state.gameStarted !== true || !state.reveal) {
					return {
						ok: false,
						code: "INVALID_VICTORY",
						message: "Reveal the grimoire before showing the game result.",
					};
				}
				recordEvent(
					"victory.show",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							winner,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"victory.hide": (participant, _payload, clientMessageId) => {
				recordEvent(
					"victory.hide",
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
