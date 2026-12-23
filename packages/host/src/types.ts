import type {
	CharacterToken,
	GameCharacter,
	PermissionActor,
	ProjectedTableView,
	RevealState,
	ScriptMeta,
} from "@clockingham/palace-engine";
import type { DisplayRole, TokenRole } from "./auth.js";
import type { Library } from "./library.js";

export type FrozenScript = {
	id: string;
	name: string;
	meta: ScriptMeta | null;
	characters: GameCharacter[];
};

export type { DisplayRole, TokenRole } from "./auth.js";

export function displayRole(participant: {
	role: TokenRole | DisplayRole;
	seatNumber: number | null;
}): DisplayRole {
	if (participant.role === "storyteller") return "storyteller";
	return participant.seatNumber === null ? "spectator" : "player";
}

export function isSpectator(participant: {
	role: TokenRole | DisplayRole;
	seatNumber: number | null;
}): boolean {
	return participant.role !== "storyteller" && participant.seatNumber === null;
}

export function permissionActor(participant: {
	role: TokenRole | DisplayRole;
	seatNumber: number | null;
}): PermissionActor {
	return { role: displayRole(participant), seatNumber: participant.seatNumber };
}

export type Participant = {
	seatId: string;
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
};

export type PublicParticipant = {
	name: string;
	pronouns?: string;
	role: DisplayRole;
	seatNumber: number | null;
	disconnected?: boolean;
};

export type PublicTableState = {
	tableId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	phase: "day" | "night";
	locked?: boolean;
	seatingLocked: boolean;
	participants: PublicParticipant[];
};

export type JoinOptions = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	hostToken?: string;
};

export type JoinResult =
	| { ok: true; token: string; participant: Participant }
	| {
			ok: false;
			code:
				| "INVALID_NAME"
				| "NAME_TAKEN"
				| "FORBIDDEN"
				| "INVALID_ROLE"
				| "KICKED";
			message: string;
	  };

export type Session = Participant & { tableId: string };

export type TextMessageKind = "public" | "spectators" | "whisper" | "thread";

export type TextMessageView = {
	id: string;
	tab: string;
	kind: TextMessageKind;
	from: string;
	to?: string;
	text: string;
	timestamp: number;
};

export type TextView = {
	tabs: string[];
	messages: TextMessageView[];
};

export type SendTextRequest = {
	channel?: string;
	to?: string;
	text?: string;
};

export type SendTextResult =
	| {
			ok: true;
			envelope?: {
				from: string;
				to: string;
				senderSeatId: string;
				recipientSeatId: string;
				size: number;
			};
	  }
	| {
			ok: false;
			code:
				| "UNAUTHORIZED"
				| "FORBIDDEN"
				| "INVALID_RECIPIENT"
				| "INVALID_MESSAGE";
			message: string;
	  };

export type TableOptions = {
	name?: string;
	scriptName?: string;
	seatCount?: number;
	seed?: string | number;
	dataDir?: string;
	packDir?: string;
	disconnectGraceMs?: number;
	disconnectRemoveMs?: number;
	library?: Library;
};

export const DEFAULT_SEAT_COUNT = 12;
export const MIN_SEATS = 5;
export const MAX_SEATS = 20;

type SeatError = {
	ok: false;
	code:
		| "UNAUTHORIZED"
		| "FORBIDDEN"
		| "INVALID_SEAT"
		| "SEAT_TAKEN"
		| "NOT_YOUR_SEAT"
		| "MIN_SEATS"
		| "MAX_SEATS"
		| "INVALID_CHARACTER"
		| "INVALID_REMINDER"
		| "INVALID_PHASE"
		| "INVALID_SHROUD"
		| "INVALID_ALIGNMENT"
		| "INVALID_SLOT"
		| "INVALID_SEATING"
		| "SEATING_LOCKED"
		| "INVALID_RECIPIENT"
		| "INVALID_MESSAGE"
		| "NOMINATION_LOCKED"
		| "NO_NOMINATION"
		| "INVALID_NOMINATION"
		| "INVALID_TIMER"
		| "POINTING_LOCKED"
		| "NO_POINTING"
		| "INVALID_POINTING"
		| "VOTE_NOT_STARTED"
		| "VOTE_LOCKED"
		| "VOTE_NOT_COMPLETE"
		| "INVALID_VOTE"
		| "INVALID_SPEED"
		| "INVALID_VICTORY"
		| "UNKNOWN_PACK"
		| "GHOST_VOTE_USED";
	message: string;
};

export type ClaimSeatResult =
	| { ok: true; participant: Participant; token?: string }
	| SeatError;

export type SeatActionResult =
	| { ok: true; participant?: Participant; seatCount?: number }
	| SeatError;

export type AssignCharacterResult = { ok: true } | SeatError;
export type ReminderResult = { ok: true } | SeatError;

export type PendingUndoAction = {
	seq: number;
	type: string;
	actorName: string;
	actorSeatId: string;
	description: string;
};

export type PendingUndoResult =
	| { ok: true; action: PendingUndoAction | null }
	| { ok: false; code: "UNAUTHORIZED" | "FORBIDDEN"; message: string };

export type UndoResult =
	| { ok: true }
	| {
			ok: false;
			code:
				| "UNAUTHORIZED"
				| "FORBIDDEN"
				| "NOTHING_TO_UNDO"
				| "UNDO_CONFLICT";
			message: string;
	  };

export type CommandType =
	| "seat.add"
	| "seat.remove"
	| "character.assign"
	| "bag.add"
	| "bag.remove"
	| "bag.draw"
	| "bluff.set"
	| "seat.reorder"
	| "seat.shuffle"
	| "reminder.add"
	| "reminder.move"
	| "reminder.remove"
	| "phase.set"
	| "seat.wake"
	| "recall.gong"
	| "night-card.send"
	| "night-card.open"
	| "night-card.reply"
	| "shroud.set"
	| "alignment.set"
	| "seat.unseat"
	| "seat.leave"
	| "seat.kick"
	| "seat.empty"
	| "distribute"
	| "script.set"
	| "seating.set"
	| "timer.start"
	| "timer.cancel"
	| "undo"
	| "seat.claim"
	| "character.acknowledge"
	| "nomination.open"
	| "nomination.nominator"
	| "nomination.nominee"
	| "nomination.no-nominator"
	| "nomination.majority"
	| "nomination.secret"
	| "nomination.exile"
	| "nomination.start"
	| "nomination.close"
	| "nomination.reject"
	| "nomination.request"
	| "pointing.open"
	| "pointing.eligible"
	| "pointing.point"
	| "pointing.withdraw"
	| "pointing.countdown"
	| "pointing.close"
	| "nomination.hand"
	| "nomination.turn-hand"
	| "nomination.speed"
	| "nomination.pause"
	| "nomination.restart"
	| "nomination.mark"
	| "victory.show"
	| "victory.hide"
	| "game.new"
	| "nomination.threshold"
	| "nomination.eligibility"
	| "nomination.correct"
	| "ghost-votes"
	| "reveal.start"
	| "reveal.cancel"
	| "reveal.halt"
	| "reveal.resume"
	| "reveal.seat"
	| "reveal.all";

export type CommandDescriptor = {
	type: CommandType;
	role: TokenRole;
};

export type CommandRequest = {
	type: string;
	payload?: Record<string, unknown>;
	clientMessageId?: string;
};

export type CommandResult =
	| {
			ok: true;
			participant?: Participant;
			seatCount?: number;
			token?: string;
			replayed?: true;
	  }
	| {
			ok: false;
			code:
				| "UNAUTHORIZED"
				| "FORBIDDEN"
				| "UNKNOWN_COMMAND"
				| "INVALID_SEAT"
				| "SEAT_TAKEN"
				| "NOT_YOUR_SEAT"
				| "MIN_SEATS"
				| "MAX_SEATS"
				| "INVALID_CHARACTER"
				| "INVALID_REMINDER"
				| "INVALID_PHASE"
				| "INVALID_SHROUD"
				| "INVALID_ALIGNMENT"
				| "INVALID_SLOT"
				| "INVALID_SEATING"
				| "SEATING_LOCKED"
				| "INVALID_RECIPIENT"
				| "INVALID_MESSAGE"
				| "INVALID_TIMER"
				| "INVALID_ANSWER"
				| "NOTHING_TO_UNDO"
				| "UNDO_CONFLICT"
				| "NOMINATION_LOCKED"
				| "NO_NOMINATION"
				| "INVALID_NOMINATION"
				| "POINTING_LOCKED"
				| "NO_POINTING"
				| "INVALID_POINTING"
				| "VOTE_NOT_STARTED"
				| "VOTE_LOCKED"
				| "VOTE_NOT_COMPLETE"
				| "INVALID_VOTE"
				| "INVALID_SPEED"
				| "INVALID_VICTORY"
				| "UNKNOWN_PACK"
				| "GHOST_VOTE_USED";
			message: string;
	  };

export type Table = {
	tableId: string;
	gameId: string;
	revealPhase?: RevealState["phase"] | null;
	name: string;
	scriptName: string;
	scriptId: string;
	scriptCharacters: GameCharacter[];
	scriptMeta: ScriptMeta | null;
	hostToken: string;
	packId: string;
	manifestHash: string;
	join: (options: JoinOptions) => JoinResult;
	command: (token: string, request: CommandRequest) => CommandResult;
	claimSeat: (token: string, seatNumber: number) => ClaimSeatResult;
	addSeat: (token: string) => SeatActionResult;
	removeSeat: (token: string, seatNumber?: number) => SeatActionResult;
	assignCharacter: (
		token: string,
		seatNumber: number,
		officialToken: CharacterToken | null,
	) => AssignCharacterResult;
	pendingUndo: (token: string) => PendingUndoResult;
	undo: (token: string, expectedSeq: number) => UndoResult;
	verifySession: (token: string) => Session | null;
	viewFor: (
		token: string,
		options?: { grimoireAccess?: boolean },
	) => ProjectedTableView | null;
	textFor: (token: string) => TextView | null;
	sendText: (token: string, request: SendTextRequest) => SendTextResult;
	publicState: () => PublicTableState;
	setTimerHold: (held: boolean) => void;
	stopTimers: (cancelledBy?: string) => void;
	setParticipantConnected: (seatId: string, connected: boolean) => void;
	setTunnelsUp: (up: boolean) => void;
	stop: () => void;
	setChangeListener: (listener: (() => void) | null) => void;
	onChange: (listener: () => void) => () => void;
	close: () => void;
};

export type StoredTableRecord = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	script?: FrozenScript;
	initialSeatCount: number;
	signingKey: string;
	hostToken: string;
	participants: Array<{
		seatId: string;
		name: string;
		pronouns?: string;
		role: TokenRole;
	}>;
	baseSeatCount?: number;
	baseParticipantSeats?: Record<string, number>;
};
