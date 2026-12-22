import { createHash, randomBytes } from "node:crypto";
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
} from "@clockingham/palace-engine";
import type { EventStore, StoredEvent } from "./event-store.js";
import type { Library } from "./library.js";
import type { CommandResult, FrozenScript, Participant } from "./types.js";

export type TimerHandle = ReturnType<typeof setTimeout>;

export type AppliedCommand = Extract<CommandResult, { ok: true }>;

export type PackInfo = {
	packId: string;
	manifestHash: string;
	victory: { good: string; evil: string };
};

export type PresenceDrop = { seatId: string; at: number };

export type TableState = {
	dataDir: string | undefined;
	packInfo: PackInfo;
	store: EventStore;
	seed: string | null;
	seedCounter: number;
	bytes: (size: number) => Buffer;
	tableId: string;
	gameId: string;
	signingKey: Buffer;
	hostToken: string;
	name: string;
	scriptName: string;
	script: FrozenScript;
	startingScript: FrozenScript;
	library: Library | null;
	initialSeatCount: number;
	baseSeatCount: number;
	baseParticipantSeats: Map<string, number> | null;
	participants: Participant[];
	seatCount: number;
	seatTokens: Map<number, SeatAssignment>;
	seatReminders: Map<number, SeatReminder[]>;
	phase: Phase;
	gameStarted: boolean;
	locked: boolean;
	grimoireAccess: "ask" | "yes" | "no";
	actualShrouds: Map<number, boolean>;
	publishedShrouds: Map<number, boolean>;
	ghostVoteUsed: Map<number, true>;
	pendingGhostVotes: Map<number, true>;
	raisedHands: Map<number, true>;
	seatAlignments: Map<number, Alignment>;
	distributed: boolean;
	seatingLocked: boolean;
	seatAcknowledgements: Map<number, boolean>;
	seatNotices: Map<number, SeatNotice>;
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
	voteTimer: TimerHandle | null;
	voteDueAt: number | null;
	lastVoteTimerKey: string | null;
	voteEpoch: number;
	changeListener: (() => void) | null;
	syncVoteTimer: () => void;
	bag: CharacterToken[];
	bluffs: Array<CharacterToken | null>;
	timer: TimerState | null;
	timerHeld: boolean;
	pointing: PointingState | null;
	victory: VictoryView | null;
	resultShown?: boolean;
	reveal: RevealState | null;
	revealTimer: TimerHandle | null;
	changeListeners: Set<() => void>;
	kickedUntil: Map<string, number>;
	disconnectGraceMs: number;
	disconnectRemoveMs: number;
	connectedSeatIds: Set<string>;
	disconnectedSeatIds: Set<string>;
	graceTimers: Map<string, TimerHandle>;
	removalTimers: Map<string, TimerHandle>;
	dropWindow: PresenceDrop[];
	dropWindowBase: number;
	removalPaused: boolean;
	tunnelsUp: boolean;
	reminderCounter: number;
	eventLog: StoredEvent[];
	appliedCommands: Map<string, AppliedCommand>;
};

export function nextBytes(state: TableState, size: number): Buffer {
	if (state.seed === null) return randomBytes(size);
	const digest = createHash("sha256")
		.update(`${state.seed}:${state.seedCounter}`)
		.digest();
	state.seedCounter += 1;
	return digest.subarray(0, size);
}
