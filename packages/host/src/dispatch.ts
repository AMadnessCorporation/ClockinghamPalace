import { commandDescriptors } from "./commands.js";
import type { CommandHandlers, HandlerContext } from "./handlers/context.js";
import type { AuthorizeResult } from "./session.js";
import type { AppliedCommand } from "./state.js";
import type { CommandRequest, CommandResult, TokenRole } from "./types.js";

export type DispatchContext = {
	state: HandlerContext["state"];
	authorize: (token: string, role?: TokenRole) => AuthorizeResult;
	commandHandlers: CommandHandlers;
};

export function createDispatch(ctx: DispatchContext) {
	const { state, authorize, commandHandlers } = ctx;
	const snapshotAppliedCommand = (result: AppliedCommand): AppliedCommand =>
		result.participant
			? { ...result, participant: { ...result.participant } }
			: { ...result };

	return (token: string, request: CommandRequest): CommandResult => {
			const auth = authorize(token);
			if (!auth.ok) return auth;
			const descriptor = commandDescriptors.find(
				(candidate) => candidate.type === request.type,
			);
			if (!descriptor) {
				return {
					ok: false,
					code: "UNKNOWN_COMMAND",
					message: "Unknown command.",
				};
			}
			if (auth.participant.role !== descriptor.role) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot do that.",
				};
			}
			const clientMessageId =
				typeof request.clientMessageId === "string" &&
				request.clientMessageId.length > 0
					? request.clientMessageId
					: undefined;
			const idempotencyKey = clientMessageId
				? `${auth.participant.seatId}:${clientMessageId}`
				: null;
			if (idempotencyKey) {
				const previous = state.appliedCommands.get(idempotencyKey);
				if (previous) {
					return {
						...snapshotAppliedCommand(previous),
						replayed: true,
					};
				}
			}
			const payload = request.payload ?? {};
			let result: CommandResult;
			switch (descriptor.type) {
				case "seat.add":
					result = commandHandlers["seat.add"](
						auth.participant,
						clientMessageId,
					);
					break;
				case "seat.remove":
					result = commandHandlers["seat.remove"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "character.assign":
					result = commandHandlers["character.assign"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "bag.add":
					result = commandHandlers["bag.add"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "bag.remove":
					result = commandHandlers["bag.remove"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "bag.draw":
					result = commandHandlers["bag.draw"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.reorder":
					result = commandHandlers["seat.reorder"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.shuffle":
					result = commandHandlers["seat.shuffle"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "bluff.set":
					result = commandHandlers["bluff.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reminder.add":
					result = commandHandlers["reminder.add"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reminder.move":
					result = commandHandlers["reminder.move"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reminder.remove":
					result = commandHandlers["reminder.remove"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "phase.set":
					result = commandHandlers["phase.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.wake":
					result = commandHandlers["seat.wake"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "recall.gong":
					result = commandHandlers["recall.gong"]();
					break;
				case "night-card.send":
					result = commandHandlers["night-card.send"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "night-card.open":
					result = commandHandlers["night-card.open"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "night-card.reply":
					result = commandHandlers["night-card.reply"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "shroud.set":
					result = commandHandlers["shroud.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "alignment.set":
					result = commandHandlers["alignment.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.unseat":
					result = commandHandlers["seat.unseat"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.leave":
					result = commandHandlers["seat.leave"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.kick":
					result = commandHandlers["seat.kick"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.empty":
					result = commandHandlers["seat.empty"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "distribute":
					result = commandHandlers.distribute(
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "script.set":
					result = commandHandlers["script.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seating.set":
					result = commandHandlers["seating.set"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "timer.start":
					result = commandHandlers["timer.start"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "timer.cancel":
					result = commandHandlers["timer.cancel"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.start":
					result = commandHandlers["reveal.start"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.cancel":
					result = commandHandlers["reveal.cancel"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.halt":
					result = commandHandlers["reveal.halt"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.resume":
					result = commandHandlers["reveal.resume"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.seat":
					result = commandHandlers["reveal.seat"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "reveal.all":
					result = commandHandlers["reveal.all"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "character.acknowledge":
					result = commandHandlers["character.acknowledge"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.open":
					result = commandHandlers["nomination.open"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.nominator":
					result = commandHandlers["nomination.nominator"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.nominee":
					result = commandHandlers["nomination.nominee"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.no-nominator":
					result = commandHandlers["nomination.no-nominator"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.majority":
					result = commandHandlers["nomination.majority"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.secret":
					result = commandHandlers["nomination.secret"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.exile":
					result = commandHandlers["nomination.exile"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.start":
					result = commandHandlers["nomination.start"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.close":
					result = commandHandlers["nomination.close"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.reject":
					result = commandHandlers["nomination.reject"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.request":
					result = commandHandlers["nomination.request"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.open":
					result = commandHandlers["pointing.open"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.eligible":
					result = commandHandlers["pointing.eligible"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.point":
					result = commandHandlers["pointing.point"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.withdraw":
					result = commandHandlers["pointing.withdraw"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.countdown":
					result = commandHandlers["pointing.countdown"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "pointing.close":
					result = commandHandlers["pointing.close"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.hand":
					result = commandHandlers["nomination.hand"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.turn-hand":
					result = commandHandlers["nomination.turn-hand"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.speed":
					result = commandHandlers["nomination.speed"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.pause":
					result = commandHandlers["nomination.pause"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.restart":
					result = commandHandlers["nomination.restart"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.mark":
					result = commandHandlers["nomination.mark"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "victory.show":
					result = commandHandlers["victory.show"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "victory.hide":
					result = commandHandlers["victory.hide"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "game.new":
					result = commandHandlers["game.new"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.threshold":
					result = commandHandlers["nomination.threshold"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.eligibility":
					result = commandHandlers["nomination.eligibility"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "nomination.correct":
					result = commandHandlers["nomination.correct"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "ghost-votes":
					result = commandHandlers["ghost-votes"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "undo":
					result = commandHandlers.undo(
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
				case "seat.claim":
					result = commandHandlers["seat.claim"](
						auth.participant,
						payload,
						clientMessageId,
					);
					break;
			}
			if (result.ok && idempotencyKey) {
				state.appliedCommands.set(idempotencyKey, snapshotAppliedCommand(result));
			}
			return result;
	};
}
