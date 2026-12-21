import type { TableState } from "./state.js";
import type { PendingUndoAction } from "./types.js";

const storytellerActionTypes = new Set([
	"seat.add",
	"seat.remove",
	"character.assign",
	"bag.add",
	"bag.remove",
	"bag.draw",
	"bluff.set",
	"seat.reorder",
	"seat.shuffle",
	"reminder.add",
	"reminder.move",
	"reminder.remove",
	"phase.set",
	"seat.wake",
	"night-card.send",
	"shroud.set",
	"alignment.set",
	"seat.unseat",
	"seat.kick",
	"seat.empty",
	"distribute",
	"seating.set",
	"nomination.open",
	"nomination.nominator",
	"nomination.nominee",
	"nomination.no-nominator",
	"nomination.majority",
	"nomination.secret",
	"nomination.exile",
	"nomination.start",
	"nomination.close",
	"nomination.turn-hand",
	"nomination.speed",
	"nomination.pause",
	"nomination.restart",
	"nomination.mark",
	"nomination.threshold",
	"nomination.eligibility",
	"nomination.correct",
	"ghost-votes",
]);

function describeStorytellerAction(
	type: string,
	payload: Record<string, unknown>,
	actorName: string,
): string {
	if (type === "seat.add") return `${actorName} added a seat`;
	if (type === "seat.remove") {
		return `${actorName} removed seat ${String(payload.seatNumber)}`;
	}
	if (type === "character.assign") {
		return payload.officialToken
			? `${actorName} assigned a character to seat ${String(payload.seatNumber)}`
			: `${actorName} cleared seat ${String(payload.seatNumber)}`;
	}
	if (type === "bag.add") {
		return `${actorName} added a character to the bag`;
	}
	if (type === "bag.remove") {
		return `${actorName} removed a character from the bag`;
	}
	if (type === "bag.draw") {
		return `${actorName} drew characters from the bag`;
	}
	if (type === "seat.reorder") {
		return `${actorName} moved seat ${String(payload.seatNumber)} ${String(payload.direction)}`;
	}
	if (type === "seat.shuffle") {
		return `${actorName} shuffled the seats`;
	}
	if (type === "bluff.set") {
		return `${actorName} chose a Demon bluff`;
	}
	if (type === "reminder.add") {
		return `${actorName} added a reminder to seat ${String(payload.seatNumber)}`;
	}
	if (type === "reminder.move") {
		return `${actorName} moved a reminder to seat ${String(payload.seatNumber)}`;
	}
	if (type === "reminder.remove") {
		return `${actorName} removed a reminder`;
	}
	if (type === "phase.set") {
		return `${actorName} changed the phase to ${String(payload.phase)}`;
	}
	if (type === "seat.wake") {
		const seats = Array.isArray(payload.seatNumbers)
			? payload.seatNumbers.join(", ")
			: "";
		return `${actorName} woke seat(s) ${seats}`;
	}
	if (type === "night-card.send") {
		return `${actorName} sent a night card`;
	}
	if (type === "shroud.set") {
		return `${actorName} changed the shroud on seat ${String(payload.seatNumber)}`;
	}
	if (type === "alignment.set") {
		return `${actorName} changed the alignment on seat ${String(payload.seatNumber)}`;
	}
	if (type === "seat.unseat") {
		return `${actorName} unseated seat ${String(payload.seatNumber)}`;
	}
	if (type === "seat.kick") {
		return `${actorName} removed the player from seat ${String(payload.seatNumber)}`;
	}
	if (type === "seat.empty") {
		return `${actorName} emptied seat ${String(payload.seatNumber)}`;
	}
	if (type === "distribute") {
		return `${actorName} distributed characters`;
	}
	if (type === "seating.set") {
		return payload.locked === true
			? `${actorName} locked seating`
			: `${actorName} unlocked seating`;
	}
	if (type === "nomination.open") {
		return `${actorName} opened a nomination`;
	}
	if (type === "nomination.nominator") {
		return `${actorName} changed the nominator to seat ${String(payload.seatNumber)}`;
	}
	if (type === "nomination.nominee") {
		return `${actorName} changed the nominee to seat ${String(payload.seatNumber)}`;
	}
	if (type === "nomination.no-nominator") {
		return payload.enabled === true
			? `${actorName} set no nominator`
			: `${actorName} restored the nominator`;
	}
	if (type === "nomination.majority") {
		return `${actorName} changed the majority to ${String(payload.majority)}`;
	}
	if (type === "nomination.secret") {
		return payload.enabled === true
			? `${actorName} set the vote to secret`
			: `${actorName} set the vote to open`;
	}
	if (type === "nomination.exile") {
		return payload.enabled === true
			? `${actorName} turned exile mode on`
			: `${actorName} turned exile mode off`;
	}
	if (type === "nomination.start") {
		return `${actorName} started the countdown`;
	}
	if (type === "nomination.close") {
		return `${actorName} closed the nomination`;
	}
	if (type === "nomination.turn-hand") {
		return payload.raised === true
			? `${actorName} raised the hand for the current seat`
			: `${actorName} lowered the hand for the current seat`;
	}
	if (type === "nomination.speed") {
		return `${actorName} set the voting speed to ${String(payload.seconds)} s`;
	}
	if (type === "nomination.pause") {
		return payload.paused === true
			? `${actorName} paused the vote`
			: `${actorName} resumed the vote`;
	}
	if (type === "nomination.restart") {
		return `${actorName} restarted the vote`;
	}
	if (type === "nomination.mark") {
		return `${actorName} marked the nominee`;
	}
	if (type === "nomination.threshold") {
		return `${actorName} changed the threshold to ${String(payload.threshold)}`;
	}
	if (type === "nomination.eligibility") {
		return payload.eligible === true
			? `${actorName} let seat ${String(payload.seatNumber)} vote`
			: `${actorName} stopped seat ${String(payload.seatNumber)} voting`;
	}
	if (type === "nomination.correct") {
		return `${actorName} corrected the count to ${String(payload.count)}`;
	}
	if (type === "ghost-votes") {
		return `${actorName} changed ghost votes`;
	}
	return `${actorName} acted`;
}

export function revertedSeqs(state: TableState): Set<number> {
	const reverted = new Set<number>();
	for (const event of state.eventLog) {
		if (event.type !== "undo") continue;
		const seq = event.payload.revertsSeq;
		if (typeof seq === "number") reverted.add(seq);
	}
	return reverted;
}

export function findLatestAction(state: TableState): PendingUndoAction | null {
	const reverted = revertedSeqs(state);
	for (let index = state.eventLog.length - 1; index >= 0; index -= 1) {
		const event = state.eventLog[index];
		if (
			!storytellerActionTypes.has(event.type) ||
			reverted.has(event.seq)
		) {
			continue;
		}
		const actorName =
			typeof event.payload.actorName === "string"
				? event.payload.actorName
				: "";
		const actorSeatId =
			typeof event.payload.actorSeatId === "string"
				? event.payload.actorSeatId
				: "";
		return {
			seq: event.seq,
			type: event.type,
			actorName,
			actorSeatId,
			description: describeStorytellerAction(
				event.type,
				event.payload,
				actorName,
			),
		};
	}
	return null;
}
