import type {
	CharacterToken,
	SeatAssignment,
	SeatReminder,
} from "@clockingham/palace-engine";
import { characterCardForPlayer } from "@clockingham/palace-engine";
import type { StoredEvent } from "./event-store.js";
import {
	isCharacterToken,
	normalizeCharacterToken,
	parseAnswerShape,
	reminderFromPayload,
} from "./helpers.js";
import type { ReplayDraft } from "./replay.js";
import type { TableState } from "./state.js";

export function applySeatEvent(
	draft: ReplayDraft,
	state: TableState,
	event: StoredEvent,
): boolean {
	if (event.type === "seat.add") {
		draft.seatCount += 1;
	} else if (event.type === "seat.remove") {
		const target = Number(event.payload.seatNumber);
		for (const participant of state.participants) {
			if (participant.seatNumber === target) {
				participant.seatNumber = null;
			} else if (
				participant.seatNumber !== null &&
				participant.seatNumber > target
			) {
				participant.seatNumber -= 1;
			}
		}
		const shifted = new Map<number, SeatAssignment>();
		for (const [number, assignment] of draft.seatTokens) {
			if (number === target) continue;
			shifted.set(number > target ? number - 1 : number, assignment);
		}
		draft.seatTokens = shifted;
		const shiftedReminders = new Map<number, SeatReminder[]>();
		for (const [number, reminders] of draft.seatReminders) {
			if (number === target) continue;
			shiftedReminders.set(
				number > target ? number - 1 : number,
				reminders,
			);
		}
		draft.seatReminders = shiftedReminders;
		const shiftMap = <T>(source: Map<number, T>) => {
			const shifted = new Map<number, T>();
			for (const [number, value] of source) {
				if (number === target) continue;
				shifted.set(number > target ? number - 1 : number, value);
			}
			return shifted;
		};
		draft.actualShrouds = shiftMap(draft.actualShrouds);
		draft.publishedShrouds = shiftMap(draft.publishedShrouds);
		draft.ghostVoteUsed = shiftMap(draft.ghostVoteUsed);
		draft.pendingGhostVotes = shiftMap(draft.pendingGhostVotes);
		draft.raisedHands = shiftMap(draft.raisedHands);
		draft.alignments = shiftMap(draft.alignments);
		draft.acknowledgements = shiftMap(draft.acknowledgements);
		draft.notices = shiftMap(draft.notices);
		draft.awakeSeats = shiftMap(draft.awakeSeats);
		if (draft.lastWokenSeat === target) draft.lastWokenSeat = null;
		else if (
			draft.lastWokenSeat !== null &&
			draft.lastWokenSeat > target
		) {
			draft.lastWokenSeat -= 1;
		}
		draft.clearNominationAtSeat(target);
		draft.remapNominationSeats((seat) =>
			seat > target ? seat - 1 : seat,
		);
		draft.seatCount -= 1;
	} else if (event.type === "seat.claim") {
		const participant = state.participants.find(
			(p) => p.seatId === event.payload.actorSeatId,
		);
		if (
			participant &&
			typeof event.payload.seatNumber === "number"
		) {
			const previousSeat = participant.seatNumber;
			const nextSeat = event.payload.seatNumber;
			participant.role = "player";
			draft.moveSeatNightCards(`seat:${nextSeat}`, participant.seatId);
			if (previousSeat !== nextSeat) {
				if (previousSeat !== null) {
					draft.acknowledgements.delete(previousSeat);
					draft.notices.delete(previousSeat);
					draft.raisedHands.delete(previousSeat);
				}
				draft.acknowledgements.delete(nextSeat);
				draft.notices.delete(nextSeat);
				draft.raisedHands.delete(nextSeat);
				participant.seatNumber = nextSeat;
			}
		}
	} else if (event.type === "character.assign") {
		const seatNumber = Number(event.payload.seatNumber);
		const officialRaw = event.payload
			.officialToken as CharacterToken | null;
		const official = officialRaw
			? normalizeCharacterToken(officialRaw)
			: null;
		if (!official) {
			draft.seatTokens.delete(seatNumber);
			draft.notices.delete(seatNumber);
		} else {
			const officialToken: CharacterToken = {
				id: official.id,
				name: official.name,
				type: official.type,
			};
			draft.seatTokens.set(seatNumber, { officialToken });
			if (event.payload.notify === true) {
				const recipient = state.participants.find(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber === seatNumber,
				);
				const perceived = recipient
					? characterCardForPlayer(draft.nightCards, recipient.seatId)
					: null;
				draft.notices.set(seatNumber, {
					kind: "character",
					character: perceived ?? officialToken,
				});
			} else {
				draft.notices.delete(seatNumber);
			}
		}
	} else if (event.type === "bag.add") {
		const character = normalizeCharacterToken(
			event.payload.character as CharacterToken,
		);
		if (isCharacterToken(character)) {
			draft.bag.push({
				id: character.id,
				name: character.name,
				type: character.type,
			});
		}
	} else if (event.type === "bag.remove") {
		const character = normalizeCharacterToken(
			event.payload.character as CharacterToken,
		);
		if (isCharacterToken(character)) {
			const index = draft.bag.findIndex((token) => token.id === character.id);
			if (index >= 0) draft.bag.splice(index, 1);
		}
	} else if (event.type === "bag.draw") {
		const assignments = event.payload.assignments;
		if (Array.isArray(assignments)) {
			for (const raw of assignments) {
				if (typeof raw !== "object" || raw === null) continue;
				const item = raw as Record<string, unknown>;
				const seatNumber = Number(item.seatNumber);
				if (
					!Number.isInteger(seatNumber) ||
					seatNumber < 1 ||
					seatNumber > draft.seatCount
				) {
					continue;
				}
				const character = normalizeCharacterToken(
					item.character as CharacterToken,
				);
				if (isCharacterToken(character)) {
					draft.seatTokens.set(seatNumber, {
						officialToken: {
							id: character.id,
							name: character.name,
							type: character.type,
						},
					});
				}
			}
		}
	} else if (event.type === "seat.reorder") {
		const seatNumber = Number(event.payload.seatNumber);
		const direction = event.payload.direction;
		if (
			Number.isInteger(seatNumber) &&
			seatNumber >= 1 &&
			seatNumber <= draft.seatCount
		) {
			if (direction === "up" && seatNumber > 1) {
				draft.swapSeatContents(seatNumber, seatNumber - 1);
			} else if (direction === "down" && seatNumber < draft.seatCount) {
				draft.swapSeatContents(seatNumber, seatNumber + 1);
			}
		}
	} else if (event.type === "seat.shuffle") {
		draft.permuteSeats(event.payload.order);
	} else if (event.type === "bluff.set") {
		const slot = Number(event.payload.slot);
		if (Number.isInteger(slot) && slot >= 0 && slot <= 2) {
			const raw = event.payload.character;
			const character =
				raw === null
					? null
					: normalizeCharacterToken(raw as CharacterToken);
			draft.bluffs[slot] =
				character === null
					? null
					: isCharacterToken(character) &&
						  (character.type === "townsfolk" ||
								character.type === "outsider")
						? {
								id: character.id,
								name: character.name,
								type: character.type,
							}
						: null;
		}
	} else if (event.type === "reminder.add") {
		const reminder = reminderFromPayload(event.payload.reminder);
		const seatNumber = Number(event.payload.seatNumber);
		if (reminder) draft.appendReminder(seatNumber, reminder);
	} else if (event.type === "reminder.move") {
		const reminderId =
			typeof event.payload.reminderId === "string"
				? event.payload.reminderId
				: "";
		const moved = draft.takeReminder(reminderId);
		if (moved) {
			draft.appendReminder(Number(event.payload.seatNumber), moved.reminder);
		}
	} else if (event.type === "reminder.remove") {
		const reminderId =
			typeof event.payload.reminderId === "string"
				? event.payload.reminderId
				: "";
		draft.takeReminder(reminderId);
	} else if (event.type === "phase.set") {
		if (event.payload.phase === "night") {
			if (draft.phase !== "night") {
				draft.nightNumber += 1;
				draft.awakeSeats = new Map();
				draft.lastWokenSeat = null;
			}
			draft.nomination = null;
			draft.nominationRequests = [];
			draft.dayNominations = [];
			draft.dayHighest = null;
			draft.pendingGhostVotes = new Map();
			draft.phase = "night";
			draft.gameStarted = true;
		} else if (event.payload.phase === "day") {
			if (draft.nomination?.countdown) {
				const next = { ...draft.nomination };
				delete next.countdown;
				draft.nomination = next;
			}
			if (draft.phase !== "day") {
				draft.awakeSeats = new Map();
				draft.lastWokenSeat = null;
			}
			draft.nomination = null;
			draft.nominationRequests = [];
			draft.phase = "day";
			draft.publishedShrouds = new Map(draft.actualShrouds);
		}
	} else if (event.type === "seat.wake") {
		const actorName =
			typeof event.payload.actorName === "string"
				? event.payload.actorName
				: "";
		const seatNumbers = Array.isArray(event.payload.seatNumbers)
			? event.payload.seatNumbers
			: [];
		for (const raw of seatNumbers) {
			const seatNumber = Number(raw);
			if (Number.isInteger(seatNumber)) {
				draft.awakeSeats.set(seatNumber, actorName);
				draft.lastWokenSeat = seatNumber;
			}
		}
	} else if (event.type === "night-card.send") {
		const recipientPlayerIds = Array.isArray(
			event.payload.recipientPlayerIds,
		)
			? event.payload.recipientPlayerIds.filter(
					(value): value is string => typeof value === "string",
				)
			: [];
		const message = Array.isArray(event.payload.message)
			? event.payload.message
			: [];
		const answerShape = parseAnswerShape(event.payload.answerShape);
		if (recipientPlayerIds.length > 0 && message.length > 0) {
			draft.nightCards.push({
				id: `card-${event.seq}`,
				nightNumber:
					typeof event.payload.nightNumber === "number"
						? event.payload.nightNumber
						: draft.nightNumber,
				recipientPlayerIds,
				message,
				...(answerShape.ok && answerShape.shape
					? { answerShape: answerShape.shape }
					: {}),
			});
		}
	} else if (event.type === "night-card.open") {
		const actorSeatId =
			typeof event.payload.actorSeatId === "string"
				? event.payload.actorSeatId
				: "";
		const cardIds = Array.isArray(event.payload.cardIds)
			? event.payload.cardIds.filter(
					(value): value is string => typeof value === "string",
				)
			: [];
		for (const cardId of cardIds) {
			const card = draft.nightCards.find(
				(candidate) => candidate.id === cardId,
			);
			if (!card) continue;
			const openedBy = card.openedBy ?? [];
			if (actorSeatId && !openedBy.includes(actorSeatId)) {
				card.openedBy = [...openedBy, actorSeatId];
			}
		}
	} else if (event.type === "night-card.reply") {
		const actorSeatId =
			typeof event.payload.actorSeatId === "string"
				? event.payload.actorSeatId
				: "";
		const cardId =
			typeof event.payload.cardId === "string"
				? event.payload.cardId
				: "";
		const message = Array.isArray(event.payload.message)
			? event.payload.message
			: [];
		const card = draft.nightCards.find(
			(candidate) => candidate.id === cardId,
		);
		if (card && actorSeatId && message.length > 0) {
			card.answers = [
				...(card.answers ?? []),
				{
					id: `answer-${event.seq}`,
					playerId: actorSeatId,
					message,
				},
			];
		}
	} else if (event.type === "shroud.set") {
		const seatNumber = Number(event.payload.seatNumber);
		const shrouded = event.payload.shrouded === true;
		if (shrouded) {
			draft.actualShrouds.set(seatNumber, true);
			if (draft.dayHighest?.nomineeSeat === seatNumber) {
				draft.dayHighest = null;
				draft.dayNominations = draft.dayNominations.map((entry) => ({
					...entry,
					marked: false,
				}));
			}
		} else {
			draft.actualShrouds.delete(seatNumber);
			draft.ghostVoteUsed.delete(seatNumber);
			draft.pendingGhostVotes.delete(seatNumber);
		}
		if (draft.phase === "day" || event.payload.publish === true) {
			if (shrouded) {
				draft.publishedShrouds.set(seatNumber, true);
			} else {
				draft.publishedShrouds.delete(seatNumber);
			}
		}
	} else if (event.type === "alignment.set") {
		const seatNumber = Number(event.payload.seatNumber);
		const alignment = event.payload.alignment;
		const nextAlignment =
			alignment === "good" || alignment === "evil" ? alignment : null;
		if (nextAlignment) {
			draft.alignments.set(seatNumber, nextAlignment);
		} else {
			draft.alignments.delete(seatNumber);
		}
		if (event.payload.notify === true) {
			draft.notices.set(seatNumber, {
				kind: "alignment",
				alignment: nextAlignment,
			});
		} else {
			draft.notices.delete(seatNumber);
		}
	} else if (event.type === "distribute") {
		draft.distributed = true;
		draft.seatingLocked = true;
		draft.acknowledgements = new Map();
		draft.notices = new Map();
	} else if (event.type === "seating.set") {
		draft.seatingLocked = event.payload.locked === true;
	} else if (event.type === "character.acknowledge") {
		const seatNumber = Number(event.payload.seatNumber);
		if (Number.isInteger(seatNumber)) {
			draft.acknowledgements.set(seatNumber, true);
			draft.notices.delete(seatNumber);
		}
	} else {
		return false;
	}
	return true;
}
