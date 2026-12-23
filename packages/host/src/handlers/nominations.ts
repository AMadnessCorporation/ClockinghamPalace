import type { CommandHandlers, HandlerContext } from "./context.js";

export function createNominationsHandlers(ctx: HandlerContext): Pick<CommandHandlers, "ghost-votes" | "nomination.close" | "nomination.correct" | "nomination.eligibility" | "nomination.exile" | "nomination.hand" | "nomination.majority" | "nomination.mark" | "nomination.no-nominator" | "nomination.nominator" | "nomination.nominee" | "nomination.open" | "nomination.pause" | "nomination.reject" | "nomination.request" | "nomination.restart" | "nomination.secret" | "nomination.speed" | "nomination.start" | "nomination.threshold" | "nomination.turn-hand"> {
	const { state, recordEvent, withClientMessageId, validSeat } = ctx;
	return {
			"nomination.open": (participant, payload, clientMessageId) => {
				if (state.reveal && state.reveal.phase !== "countdown") {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "The grimoire is being revealed.",
					};
				}
				if (state.nomination?.locked && state.nomination.complete !== true) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
					};
				}
				const nominatorSeat = payload.nominatorSeat;
				const nomineeSeat = payload.nomineeSeat;
				if (!validSeat(nominatorSeat) || !validSeat(nomineeSeat)) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "Choose two seats.",
					};
				}
				recordEvent(
					"nomination.open",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							nominatorSeat,
							nomineeSeat,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.nominator": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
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
				recordEvent(
					"nomination.nominator",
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
			"nomination.nominee": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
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
				recordEvent(
					"nomination.nominee",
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
			"nomination.no-nominator": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
					};
				}
				if (typeof payload.enabled !== "boolean") {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Choose whether there is a nominator.",
					};
				}
				recordEvent(
					"nomination.no-nominator",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							enabled: payload.enabled,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.majority": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
					};
				}
				const majority = payload.majority;
				if (
					typeof majority !== "number" ||
					!Number.isInteger(majority) ||
					majority < 1
				) {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Majority must be a whole number.",
					};
				}
				recordEvent(
					"nomination.majority",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							majority,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.secret": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
					};
				}
				if (typeof payload.enabled !== "boolean") {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Choose whether the vote is secret.",
					};
				}
				recordEvent(
					"nomination.secret",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							enabled: payload.enabled,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.exile": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (state.nomination.locked) {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Countdown has started.",
					};
				}
				if (typeof payload.enabled !== "boolean") {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Choose whether this is an exile.",
					};
				}
				recordEvent(
					"nomination.exile",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							enabled: payload.enabled,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.start": (participant, _payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				const now = Date.now();
				const durationMs = 3000;
				recordEvent(
					"nomination.start",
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
			"nomination.close": (participant, _payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				recordEvent(
					"nomination.close",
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
			"nomination.reject": (participant, payload, clientMessageId) => {
				const requestId = payload.requestId;
				const request = state.nominationRequests.find(
					(candidate) =>
						candidate.id === requestId && !candidate.declined,
				);
				if (typeof requestId !== "string" || !request) {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "That request is no longer waiting.",
					};
				}
				recordEvent(
					"nomination.reject",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							requestId,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"nomination.request": (participant, payload, clientMessageId) => {
				const nominatorSeat = participant.seatNumber;
				if (state.phase === "night") {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "Nominations only happen during the day.",
					};
				}
				if (nominatorSeat === null) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot do that.",
					};
				}
				if (state.reveal && state.reveal.phase !== "countdown") {
					return {
						ok: false,
						code: "NOMINATION_LOCKED",
						message: "The grimoire is being revealed.",
					};
				}
				const nomineeSeat = payload.nomineeSeat;
				if (!validSeat(nominatorSeat) || !validSeat(nomineeSeat)) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "Choose a seat to nominate.",
					};
				}
				recordEvent(
					"nomination.request",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							nominatorSeat,
							nomineeSeat,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"nomination.hand": (participant, payload, clientMessageId) => {
				const seatNumber = participant.seatNumber;
				if (seatNumber === null || !validSeat(seatNumber)) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot do that.",
					};
				}
				if (typeof payload.raised !== "boolean") {
					return {
						ok: false,
						code: "INVALID_VOTE",
						message: "Choose whether your hand is raised.",
					};
				}
				if (!state.nomination) {
					recordEvent(
						"nomination.hand",
						withClientMessageId(
							{
								actorSeatId: participant.seatId,
								actorName: participant.name,
								seatNumber,
								raised: payload.raised,
							},
							clientMessageId,
						),
						["all"],
					);
					return { ok: true };
				}
				const locked =
					state.nomination.locked && Boolean(state.nomination.votes);
				if (!locked && state.nomination.complete) {
					return {
						ok: false,
						code: "VOTE_LOCKED",
						message: "Your hand is locked.",
					};
				}
				if (state.nomination.ineligibleSeats?.includes(seatNumber)) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot vote in this nomination.",
					};
				}
				if (
					payload.raised === true &&
					state.nomination.exile !== true &&
					state.ghostVoteUsed.has(seatNumber)
				) {
					return {
						ok: false,
						code: "GHOST_VOTE_USED",
						message: "Your ghost vote has been used.",
					};
				}
				if (locked) {
					const vote = state.nomination.votes?.[seatNumber];
					if (!vote) {
						return {
							ok: false,
							code: "VOTE_NOT_STARTED",
							message: "The vote has not started.",
						};
					}
					if (vote.counted) {
						return {
							ok: false,
							code: "VOTE_LOCKED",
							message: "Your hand is locked.",
						};
					}
				}
				recordEvent(
					"nomination.hand",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							raised: payload.raised,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.turn-hand": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (!state.nomination.locked || !state.nomination.votes) {
					return {
						ok: false,
						code: "VOTE_NOT_STARTED",
						message: "The vote has not started.",
					};
				}
				if (typeof payload.raised !== "boolean") {
					return {
						ok: false,
						code: "INVALID_VOTE",
						message: "Choose whether the hand is raised.",
					};
				}
				if (state.nomination.complete || state.nomination.turnSeat === null || state.nomination.turnSeat === undefined) {
					return {
						ok: false,
						code: "VOTE_LOCKED",
						message: "The vote is over.",
					};
				}
				recordEvent(
					"nomination.turn-hand",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber: state.nomination.turnSeat,
							raised: payload.raised,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.speed": (participant, payload, clientMessageId) => {
				const seconds = payload.seconds;
				if (
					typeof seconds !== "number" ||
					!Number.isFinite(seconds) ||
					seconds <= 0 ||
					seconds > 60 ||
					Math.abs(seconds * 4 - Math.round(seconds * 4)) > 1e-9
				) {
					return {
						ok: false,
						code: "INVALID_SPEED",
						message: "Voting speed must be 0.25 s steps up to 60 s.",
					};
				}
				recordEvent(
					"nomination.speed",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seconds,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"nomination.pause": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (!state.nomination.locked || !state.nomination.votes) {
					return {
						ok: false,
						code: "VOTE_NOT_STARTED",
						message: "The vote has not started.",
					};
				}
				if (typeof payload.paused !== "boolean") {
					return {
						ok: false,
						code: "INVALID_VOTE",
						message: "Choose whether to pause the vote.",
					};
				}
				recordEvent(
					"nomination.pause",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							paused: payload.paused,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.restart": (participant, _payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (!state.nomination.locked || !state.nomination.votes) {
					return {
						ok: false,
						code: "VOTE_NOT_STARTED",
						message: "The vote has not started.",
					};
				}
				if (state.nomination.marked === true) {
					return {
						ok: false,
						code: "VOTE_LOCKED",
						message: "The vote is over.",
					};
				}
				recordEvent(
					"nomination.restart",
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
			"nomination.mark": (participant, _payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (!state.nomination.locked || !state.nomination.votes) {
					return {
						ok: false,
						code: "VOTE_NOT_STARTED",
						message: "The vote has not started.",
					};
				}
				if (!state.nomination.complete) {
					return {
						ok: false,
						code: "VOTE_NOT_COMPLETE",
						message: "The sweep has not reached the nominee.",
					};
				}
				if (state.nomination.marked === true) {
					return {
						ok: false,
						code: "VOTE_LOCKED",
						message: "The vote is over.",
					};
				}
				recordEvent(
					"nomination.mark",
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
			"nomination.threshold": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				const threshold = payload.threshold;
				if (
					typeof threshold !== "number" ||
					!Number.isInteger(threshold) ||
					threshold < 1
				) {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Threshold must be a whole number.",
					};
				}
				recordEvent(
					"nomination.threshold",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							threshold,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.eligibility": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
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
				if (typeof payload.eligible !== "boolean") {
					return {
						ok: false,
						code: "INVALID_NOMINATION",
						message: "Choose whether that seat may vote.",
					};
				}
				recordEvent(
					"nomination.eligibility",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							eligible: payload.eligible,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"nomination.correct": (participant, payload, clientMessageId) => {
				if (!state.nomination) {
					return {
						ok: false,
						code: "NO_NOMINATION",
						message: "There is no open nomination.",
					};
				}
				if (!state.nomination.locked || !state.nomination.votes) {
					return {
						ok: false,
						code: "VOTE_NOT_STARTED",
						message: "The vote has not started.",
					};
				}
				const count = payload.count;
				if (
					typeof count !== "number" ||
					!Number.isInteger(count) ||
					count < 0
				) {
					return {
						ok: false,
						code: "INVALID_VOTE",
						message: "Count must be zero or more.",
					};
				}
				recordEvent(
					"nomination.correct",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							count,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
			"ghost-votes": (participant, payload, clientMessageId) => {
				const action = payload.action;
				if (
					action !== "return" &&
					action !== "return-all" &&
					action !== "move"
				) {
					return {
						ok: false,
						code: "INVALID_VOTE",
						message: "Choose a ghost vote action.",
					};
				}
				if (action === "return-all") {
					recordEvent(
						"ghost-votes",
						withClientMessageId(
							{
								actorSeatId: participant.seatId,
								actorName: participant.name,
								action,
							},
							clientMessageId,
						),
						["all"],
					);
					return { ok: true };
				}
				const seatNumber = payload.seatNumber;
				if (!validSeat(seatNumber)) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "That seat does not exist.",
					};
				}
				if (action === "move") {
					const targetSeat = payload.targetSeat;
					if (!validSeat(targetSeat)) {
						return {
							ok: false,
							code: "INVALID_SEAT",
							message: "That seat does not exist.",
						};
					}
					recordEvent(
						"ghost-votes",
						withClientMessageId(
							{
								actorSeatId: participant.seatId,
								actorName: participant.name,
								action,
								seatNumber,
								targetSeat,
							},
							clientMessageId,
						),
						["all"],
					);
					return { ok: true };
				}
				recordEvent(
					"ghost-votes",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							action,
							seatNumber,
						},
						clientMessageId,
					),
					["all"],
				);
				return { ok: true };
			},
	};
}
