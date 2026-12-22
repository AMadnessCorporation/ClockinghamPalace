import type {
	Alignment,
	CharacterToken,
	DayHighestView,
	DayNominationView,
	NightCardState,
	NominationRequestState,
	NominationState,
	Phase,
	PointingState,
	RevealState,
	SeatAssignment,
	SeatNotice,
	SeatReminder,
	TimerState,
	VictoryView,
	VoteSeatState,
} from "@clockingham/palace-engine";
import { revertedSeqs } from "./actions.js";
import type { StoredEvent } from "./event-store.js";
import { applyGameEvent } from "./replay-game.js";
import { applySeatEvent } from "./replay-seats.js";
import type { TableState } from "./state.js";
import type { FrozenScript } from "./types.js";

export type ReplayDraft = {
	seatCount: number;
	script: FrozenScript;
	seatTokens: Map<number, SeatAssignment>;
	seatReminders: Map<number, SeatReminder[]>;
	phase: Phase;
	gameStarted: boolean;
	actualShrouds: Map<number, boolean>;
	publishedShrouds: Map<number, boolean>;
	ghostVoteUsed: Map<number, true>;
	pendingGhostVotes: Map<number, true>;
	raisedHands: Map<number, true>;
	alignments: Map<number, Alignment>;
	distributed: boolean;
	seatingLocked: boolean;
	acknowledgements: Map<number, boolean>;
	notices: Map<number, SeatNotice>;
	awakeSeats: Map<number, string>;
	lastWokenSeat: number | null;
	nightNumber: number;
	nightCards: NightCardState[];
	nomination: NominationState | null;
	nominationRequests: NominationRequestState[];
	dayNominations: DayNominationView[];
	dayHighest: DayHighestView | null;
	votingSpeed: number;
	voteInterval: number;
	voteEpoch: number;
	bag: CharacterToken[];
	bluffs: Array<CharacterToken | null>;
	timer: TimerState | null;
	timerHeld: boolean;
	pointing: PointingState | null;
	victory: VictoryView | null;
	resultShown: boolean;
	reveal: RevealState | null;
	kicked: Map<string, number>;
	staleNomination: boolean;
	clockwise: (seatNumber: number) => number;
	takeReminder: (
		reminderId: string,
	) => { seatNumber: number; reminder: SeatReminder } | null;
	appendReminder: (seatNumber: number, reminder: SeatReminder) => void;
	remapNominationSeats: (mapSeat: (seat: number) => number) => void;
	moveSeatNightCards: (fromId: string, toId: string) => void;
	clearNominationAtSeat: (seatNumber: number) => void;
	swapSeatContents: (a: number, b: number) => void;
	permuteSeats: (rawOrder: unknown) => void;
};

export function createReplayDraft(state: TableState): ReplayDraft {
	const draft: ReplayDraft = {
		seatCount: state.baseSeatCount,
		script: state.startingScript,
		seatTokens: new Map<number, SeatAssignment>(),
		seatReminders: new Map<number, SeatReminder[]>(),
		phase: "day",
		gameStarted: false,
		actualShrouds: new Map<number, boolean>(),
		publishedShrouds: new Map<number, boolean>(),
		ghostVoteUsed: new Map<number, true>(),
		pendingGhostVotes: new Map<number, true>(),
		raisedHands: new Map<number, true>(),
		alignments: new Map<number, Alignment>(),
		distributed: false,
		seatingLocked: false,
		acknowledgements: new Map<number, boolean>(),
		notices: new Map<number, SeatNotice>(),
		awakeSeats: new Map<number, string>(),
		lastWokenSeat: null,
		nightNumber: 0,
		nightCards: [],
		nomination: null,
		nominationRequests: [],
		dayNominations: [],
		dayHighest: null,
		votingSpeed: 1,
		voteInterval: 1,
		voteEpoch: 0,
		bag: [],
		bluffs: [null, null, null],
		timer: null,
		timerHeld: false,
		pointing: null,
		victory: null,
		resultShown: false,
		reveal: null,
		kicked: new Map<string, number>(),
		staleNomination: false,
		clockwise: (seatNumber: number) =>
			seatNumber >= draft.seatCount ? 1 : seatNumber + 1,
		takeReminder: (reminderId: string) => {
			for (const [number, list] of draft.seatReminders) {
				const index = list.findIndex(
					(reminder) => reminder.id === reminderId,
				);
				if (index === -1) continue;
				const reminder = list[index];
				const remaining = list.filter((_, i) => i !== index);
				if (remaining.length > 0) {
					draft.seatReminders.set(number, remaining);
				} else {
					draft.seatReminders.delete(number);
				}
				return { seatNumber: number, reminder };
			}
			return null;
		},
		appendReminder: (seatNumber: number, reminder: SeatReminder) => {
			const list = draft.seatReminders.get(seatNumber) ?? [];
			draft.seatReminders.set(seatNumber, [...list, reminder]);
		},
		remapNominationSeats: (mapSeat: (seat: number) => number) => {
			const current = draft.nomination as NominationState | null;
			if (current) {
				let votes: Record<number, VoteSeatState> | undefined;
				if (current.votes) {
					votes = {};
					for (const [key, vote] of Object.entries(current.votes)) {
						votes[mapSeat(Number(key))] = { ...vote };
					}
				}
				draft.nomination = {
					...current,
					nominatorSeat:
						current.nominatorSeat === null
							? null
							: mapSeat(current.nominatorSeat),
					nomineeSeat: mapSeat(current.nomineeSeat),
					...(typeof current.sweepSeat === "number"
						? { sweepSeat: mapSeat(current.sweepSeat) }
						: {}),
					...(typeof current.turnSeat === "number"
						? { turnSeat: mapSeat(current.turnSeat) }
						: {}),
					...(votes ? { votes } : {}),
				};
			}
			draft.nominationRequests = draft.nominationRequests.map((request) => ({
				...request,
				nominatorSeat: mapSeat(request.nominatorSeat),
				nomineeSeat: mapSeat(request.nomineeSeat),
			}));
			if (draft.dayHighest) {
				draft.dayHighest = {
					...draft.dayHighest,
					nomineeSeat:
						draft.dayHighest.nomineeSeat === null
							? null
							: mapSeat(draft.dayHighest.nomineeSeat),
				};
			}
			draft.dayNominations = draft.dayNominations.map((entry) => ({
				...entry,
				nominatorSeat:
					entry.nominatorSeat === null ? null : mapSeat(entry.nominatorSeat),
				nomineeSeat: mapSeat(entry.nomineeSeat),
			}));
		},
		moveSeatNightCards: (fromId: string, toId: string) => {
			if (!fromId || fromId === toId) return;
			for (const card of draft.nightCards) {
				if (!card.recipientPlayerIds.includes(fromId)) continue;
				card.recipientPlayerIds = card.recipientPlayerIds.map((id) =>
					id === fromId ? toId : id,
				);
			}
		},
		clearNominationAtSeat: (seatNumber: number) => {
			const current = draft.nomination as NominationState | null;
			if (
				current &&
				(current.nominatorSeat === seatNumber ||
					current.nomineeSeat === seatNumber)
			) {
				draft.nomination = null;
			}
			draft.nominationRequests = draft.nominationRequests.filter(
				(request) =>
					request.nominatorSeat !== seatNumber &&
					request.nomineeSeat !== seatNumber,
			);
		},
		swapSeatContents: (a: number, b: number) => {
			if (a === b) return;
			for (const participant of state.participants) {
				if (participant.seatNumber === a) participant.seatNumber = b;
				else if (participant.seatNumber === b) participant.seatNumber = a;
			}
			const swapMap = <T>(map: Map<number, T>) => {
				const left = map.get(a);
				const right = map.get(b);
				if (right === undefined) map.delete(a);
				else map.set(a, right);
				if (left === undefined) map.delete(b);
				else map.set(b, left);
			};
			swapMap(draft.seatTokens);
			swapMap(draft.seatReminders);
			swapMap(draft.actualShrouds);
			swapMap(draft.publishedShrouds);
			swapMap(draft.ghostVoteUsed);
			swapMap(draft.pendingGhostVotes);
			swapMap(draft.raisedHands);
			swapMap(draft.alignments);
			swapMap(draft.acknowledgements);
			swapMap(draft.notices);
			swapMap(draft.awakeSeats);
			if (draft.lastWokenSeat === a) draft.lastWokenSeat = b;
			else if (draft.lastWokenSeat === b) draft.lastWokenSeat = a;
			draft.remapNominationSeats((seat) =>
				seat === a ? b : seat === b ? a : seat,
			);
		},
		permuteSeats: (rawOrder: unknown) => {
			if (!Array.isArray(rawOrder) || rawOrder.length !== draft.seatCount) return;
			const order = rawOrder.map((value) => Number(value));
			if (
				!order.every(
					(value) =>
						Number.isInteger(value) && value >= 1 && value <= draft.seatCount,
				) ||
				new Set(order).size !== draft.seatCount
			) {
				return;
			}
			const destinationOf = new Map<number, number>();
			for (let destination = 1; destination <= draft.seatCount; destination += 1) {
				destinationOf.set(order[destination - 1], destination);
			}
			for (const participant of state.participants) {
				if (participant.seatNumber === null) continue;
				const destination = destinationOf.get(participant.seatNumber);
				if (destination !== undefined) participant.seatNumber = destination;
			}
			const permuteMap = <T>(source: Map<number, T>) => {
				const result = new Map<number, T>();
				for (const [oldSeat, value] of source) {
					const destination = destinationOf.get(oldSeat);
					if (destination !== undefined) result.set(destination, value);
				}
				return result;
			};
			draft.seatTokens = permuteMap(draft.seatTokens);
			draft.seatReminders = permuteMap(draft.seatReminders);
			draft.actualShrouds = permuteMap(draft.actualShrouds);
			draft.publishedShrouds = permuteMap(draft.publishedShrouds);
			draft.ghostVoteUsed = permuteMap(draft.ghostVoteUsed);
			draft.pendingGhostVotes = permuteMap(draft.pendingGhostVotes);
			draft.raisedHands = permuteMap(draft.raisedHands);
			draft.alignments = permuteMap(draft.alignments);
			draft.acknowledgements = permuteMap(draft.acknowledgements);
			draft.notices = permuteMap(draft.notices);
			draft.awakeSeats = permuteMap(draft.awakeSeats);
			if (draft.lastWokenSeat !== null) {
				draft.lastWokenSeat =
					destinationOf.get(draft.lastWokenSeat) ?? null;
			}
			draft.remapNominationSeats(
				(seat) => destinationOf.get(seat) ?? seat,
			);
		},
	};
	return draft;
}

function applyReplayEvent(
	draft: ReplayDraft,
	state: TableState,
	event: StoredEvent,
	reverted: Set<number>,
): void {
	if (event.type === "seat.kick" && reverted.has(event.seq)) {
		const targetSeatId =
			typeof event.payload.targetSeatId === "string"
				? event.payload.targetSeatId
				: "";
		const targetName =
			typeof event.payload.targetName === "string"
				? event.payload.targetName
				: "";
		const nameTaken =
			targetName !== "" &&
			state.participants.some(
				(p) => p.name.toLowerCase() === targetName.toLowerCase(),
			);
		if (
			targetSeatId &&
			!nameTaken &&
			!state.participants.some((p) => p.seatId === targetSeatId)
		) {
			const role = event.payload.targetRole;
			const rawIndex = event.payload.targetIndex;
			const index =
				typeof rawIndex === "number" && Number.isFinite(rawIndex)
					? Math.min(
							Math.max(Math.trunc(rawIndex), 0),
							state.participants.length,
						)
					: state.participants.length;
			state.participants.splice(index, 0, {
				seatId: targetSeatId,
				name: targetName,
				...(typeof event.payload.targetPronouns === "string"
					? { pronouns: event.payload.targetPronouns }
					: {}),
				role: role === "storyteller" ? role : "player",
				seatNumber:
					typeof event.payload.targetSeatNumber === "number"
						? event.payload.targetSeatNumber
						: null,
			});
		}
		return;
	}
	if (event.type === "nomination.open" && reverted.has(event.seq)) {
		draft.staleNomination = true;
		return;
	}
	if (reverted.has(event.seq) || event.type === "undo") return;
	if (!applySeatEvent(draft, state, event)) applyGameEvent(draft, state, event);
}

export function rebuildFromLog(state: TableState): void {
	state.reminderCounter = 0;
	for (const event of state.eventLog) {
		if (event.type !== "reminder.add") continue;
		const raw = event.payload.reminder;
		if (
			typeof raw === "object" &&
			raw !== null &&
			typeof (raw as Record<string, unknown>).id === "string"
		) {
			const match = /^rem-(\d+)$/.exec(
				(raw as Record<string, unknown>).id as string,
			);
			if (match) {
				state.reminderCounter = Math.max(state.reminderCounter, Number(match[1]));
			}
		}
	}
	const draft = createReplayDraft(state);
	for (const participant of state.participants) {
		participant.seatNumber =
			state.baseParticipantSeats?.get(participant.seatId) ?? null;
	}
	const reverted = revertedSeqs(state);
	for (const event of state.eventLog) {
		applyReplayEvent(draft, state, event, reverted);
	}
	state.seatCount = draft.seatCount;
	state.script = draft.script;
	state.scriptName = draft.script.name;
	state.seatTokens = draft.seatTokens;
	state.seatReminders = draft.seatReminders;
	state.phase = draft.phase;
	state.gameStarted = draft.gameStarted;
	state.actualShrouds = draft.actualShrouds;
	state.publishedShrouds = draft.publishedShrouds;
	state.ghostVoteUsed = draft.ghostVoteUsed;
	state.pendingGhostVotes = draft.pendingGhostVotes;
	state.raisedHands = draft.raisedHands;
	state.seatAlignments = draft.alignments;
	state.distributed = draft.distributed;
	state.seatingLocked = draft.seatingLocked;
	state.seatAcknowledgements = draft.acknowledgements;
	state.seatNotices = draft.notices;
	state.awakeSeats = draft.awakeSeats;
	state.lastWokenSeat = draft.lastWokenSeat;
	state.nightNumber = draft.nightNumber;
	state.nightCards = draft.nightCards;
	state.nomination = draft.nomination;
	state.nominationRequests = draft.nominationRequests;
	state.dayNominations = draft.dayNominations;
	state.dayHighest = draft.dayHighest;
	state.votingSpeed = draft.votingSpeed;
	state.voteInterval = draft.voteInterval;
	state.voteEpoch = draft.voteEpoch;
	state.bag = draft.bag;
	state.bluffs = draft.bluffs;
	state.timer = draft.timer;
	state.timerHeld = draft.timerHeld;
	state.pointing = draft.pointing;
	state.victory = draft.victory;
	state.resultShown = draft.resultShown;
	state.reveal = draft.reveal;
	state.kickedUntil = draft.kicked;
	state.syncVoteTimer();
}

