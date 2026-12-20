import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
	type Alignment,
	type CharacterToken,
	type CharacterType,
	type DayHighestView,
	type DayNominationView,
	type FullTableState,
	type NightCardState,
	type NominationRequestState,
	type NominationState,
	type Phase,
	type PointingState,
	type ProjectedTableView,
	projectPointing,
	projectTableView,
	projectTimer,
	type RevealState,
	type SeatAssignment,
	type SeatNotice,
	type SeatReminder,
	type TimerState,
	type VictoryView,
	type VoteSeatState,
} from "@clockingham/palace-engine";
import { openEventStore } from "./event-store.js";
import {
	type AppliedCommand,
	nextBytes,
	type PackInfo,
	type TableState,
	type TimerHandle,
} from "./state.js";

export const packageName = "@clockingham/palace-host";

const defaultPackDir = fileURLToPath(
	new URL("../../../packs/issues-arising", import.meta.url),
);

function readPackInfo(packDir: string): PackInfo {
	const hash = createHash("sha256");
	const walk = (dir: string): string[] => {
		const files: string[] = [];
		const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) files.push(...walk(full));
			else if (entry.isFile()) files.push(full);
		}
		return files;
	};
	const files = walk(packDir).sort((a, b) =>
		relative(packDir, a).localeCompare(relative(packDir, b)),
	);
	for (const file of files) {
		hash.update(relative(packDir, file));
		hash.update("\0");
		hash.update(readFileSync(file));
		hash.update("\0");
	}
	const raw = JSON.parse(
		readFileSync(join(packDir, "pack.json"), "utf8"),
	) as {
		id?: unknown;
		victory?: { good?: unknown; evil?: unknown };
	};
	const victory = raw.victory ?? {};
	return {
		packId: typeof raw.id === "string" ? raw.id : defaultPackDir,
		manifestHash: hash.digest("hex"),
		victory: {
			good:
				typeof victory.good === "string" && victory.good.trim()
					? victory.good
					: "Good Wins",
			evil:
				typeof victory.evil === "string" && victory.evil.trim()
					? victory.evil
					: "Evil Wins",
		},
	};
}

export type TokenRole = "storyteller" | "player" | "spectator";

export type TokenPayload = {
	tableId: string;
	seatId: string;
	role: TokenRole;
};

const roles: readonly TokenRole[] = ["storyteller", "player", "spectator"];

function isRole(value: unknown): value is TokenRole {
	return typeof value === "string" && roles.includes(value as TokenRole);
}

export function createSigningKey(): Buffer {
	return randomBytes(32);
}

function sign(encodedPayload: string, signingKey: Buffer): string {
	return createHmac("sha256", signingKey)
		.update(encodedPayload)
		.digest("base64url");
}

export function issueToken(
	payload: TokenPayload,
	signingKey: Buffer,
): string {
	const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
		"base64url",
	);
	return `${encodedPayload}.${sign(encodedPayload, signingKey)}`;
}

export function verifyToken(
	token: string,
	signingKey: Buffer,
	expectedTableId?: string,
): TokenPayload | null {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const [encodedPayload, signature] = parts;
	if (
		!/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
		!/^[A-Za-z0-9_-]+$/.test(signature)
	) {
		return null;
	}
	try {
		const expected = sign(encodedPayload, signingKey);
		const provided = Buffer.from(signature, "base64url");
		const expectedBytes = Buffer.from(expected, "base64url");
		if (
			provided.length !== expectedBytes.length ||
			!timingSafeEqual(provided, expectedBytes)
		) {
			return null;
		}
		const parsed: unknown = JSON.parse(
			Buffer.from(encodedPayload, "base64url").toString("utf8"),
		);
		if (typeof parsed !== "object" || parsed === null) return null;
		const { tableId, seatId, role } = parsed as Record<string, unknown>;
		if (
			typeof tableId !== "string" ||
			typeof seatId !== "string" ||
			!isRole(role)
		) {
			return null;
		}
		if (expectedTableId !== undefined && tableId !== expectedTableId) {
			return null;
		}
		return { tableId, seatId, role };
	} catch {
		return null;
	}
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
	role: TokenRole;
	seatNumber: number | null;
	disconnected?: boolean;
};

export type PublicTableState = {
	tableId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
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
	| "seat.kick"
	| "seat.empty"
	| "distribute"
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

const commandDescriptors: readonly CommandDescriptor[] = [
	{ type: "seat.add", role: "storyteller" },
	{ type: "seat.remove", role: "storyteller" },
	{ type: "character.assign", role: "storyteller" },
	{ type: "bag.add", role: "storyteller" },
	{ type: "bag.draw", role: "storyteller" },
	{ type: "bluff.set", role: "storyteller" },
	{ type: "seat.reorder", role: "storyteller" },
	{ type: "seat.shuffle", role: "storyteller" },
	{ type: "reminder.add", role: "storyteller" },
	{ type: "reminder.move", role: "storyteller" },
	{ type: "reminder.remove", role: "storyteller" },
	{ type: "phase.set", role: "storyteller" },
	{ type: "seat.wake", role: "storyteller" },
	{ type: "recall.gong", role: "storyteller" },
	{ type: "night-card.send", role: "storyteller" },
	{ type: "night-card.open", role: "player" },
	{ type: "night-card.reply", role: "player" },
	{ type: "shroud.set", role: "storyteller" },
	{ type: "alignment.set", role: "storyteller" },
	{ type: "seat.unseat", role: "storyteller" },
	{ type: "seat.kick", role: "storyteller" },
	{ type: "seat.empty", role: "storyteller" },
	{ type: "distribute", role: "storyteller" },
	{ type: "seating.set", role: "storyteller" },
	{ type: "timer.start", role: "storyteller" },
	{ type: "timer.cancel", role: "storyteller" },
	{ type: "undo", role: "storyteller" },
	{ type: "seat.claim", role: "player" },
	{ type: "character.acknowledge", role: "player" },
	{ type: "nomination.open", role: "storyteller" },
	{ type: "nomination.nominator", role: "storyteller" },
	{ type: "nomination.nominee", role: "storyteller" },
	{ type: "nomination.no-nominator", role: "storyteller" },
	{ type: "nomination.majority", role: "storyteller" },
	{ type: "nomination.secret", role: "storyteller" },
	{ type: "nomination.exile", role: "storyteller" },
	{ type: "nomination.start", role: "storyteller" },
	{ type: "nomination.close", role: "storyteller" },
	{ type: "nomination.request", role: "player" },
	{ type: "pointing.open", role: "storyteller" },
	{ type: "pointing.eligible", role: "storyteller" },
	{ type: "pointing.countdown", role: "storyteller" },
	{ type: "pointing.close", role: "storyteller" },
	{ type: "pointing.point", role: "player" },
	{ type: "pointing.withdraw", role: "player" },
	{ type: "nomination.hand", role: "player" },
	{ type: "nomination.turn-hand", role: "storyteller" },
	{ type: "nomination.speed", role: "storyteller" },
	{ type: "nomination.pause", role: "storyteller" },
	{ type: "nomination.restart", role: "storyteller" },
	{ type: "nomination.mark", role: "storyteller" },
	{ type: "victory.show", role: "storyteller" },
	{ type: "victory.hide", role: "storyteller" },
	{ type: "game.new", role: "storyteller" },
	{ type: "nomination.threshold", role: "storyteller" },
	{ type: "nomination.eligibility", role: "storyteller" },
	{ type: "nomination.correct", role: "storyteller" },
	{ type: "ghost-votes", role: "storyteller" },
	{ type: "reveal.start", role: "storyteller" },
	{ type: "reveal.cancel", role: "storyteller" },
	{ type: "reveal.halt", role: "storyteller" },
	{ type: "reveal.resume", role: "storyteller" },
	{ type: "reveal.seat", role: "storyteller" },
	{ type: "reveal.all", role: "storyteller" },
];

export function listCommands(): CommandDescriptor[] {
	return commandDescriptors.map((command) => ({ ...command }));
}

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
	name: string;
	scriptName: string;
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
		shownToken?: CharacterToken | null,
	) => AssignCharacterResult;
	pendingUndo: (token: string) => PendingUndoResult;
	undo: (token: string, expectedSeq: number) => UndoResult;
	verifySession: (token: string) => Session | null;
	viewFor: (token: string) => ProjectedTableView | null;
	textFor: (token: string) => TextView | null;
	sendText: (token: string, request: SendTextRequest) => SendTextResult;
	publicState: () => PublicTableState;
	setTimerHold: (held: boolean) => void;
	stopTimers: (cancelledBy?: string) => void;
	setParticipantConnected: (seatId: string, connected: boolean) => void;
	setTunnelsUp: (up: boolean) => void;
	setChangeListener: (listener: (() => void) | null) => void;
	onChange: (listener: () => void) => () => void;
	close: () => void;
};

type StoredTableRecord = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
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

const storytellerActionTypes = new Set([
	"seat.add",
	"seat.remove",
	"character.assign",
	"bag.add",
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
		return `${actorName} chose a Boss Monster bluff`;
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

const reminderKinds: readonly SeatReminder["kind"][] = [
	"character",
	"global",
	"custom",
];

function reminderFromPayload(value: unknown): SeatReminder | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const record = value as Record<string, unknown>;
	if (
		typeof record.id !== "string" ||
		!record.id ||
		typeof record.kind !== "string" ||
		!reminderKinds.includes(record.kind as SeatReminder["kind"]) ||
		typeof record.text !== "string"
	) {
		return null;
	}
	return {
		id: record.id,
		kind: record.kind as SeatReminder["kind"],
		text: record.text,
		...(typeof record.sourceCharacterId === "string"
			? { sourceCharacterId: record.sourceCharacterId }
			: {}),
		...(typeof record.effects === "object" &&
		record.effects !== null &&
		!Array.isArray(record.effects)
			? { effects: record.effects as Record<string, unknown> }
			: {}),
	};
}

const characterTypes: readonly CharacterType[] = [
	"innocent",
	"stranger",
	"henchman",
	"boss-monster",
	"drifter",
];

function isCharacterToken(value: unknown): value is CharacterToken {
	if (typeof value !== "object" || value === null) return false;
	const token = value as Record<string, unknown>;
	return (
		typeof token.id === "string" &&
		token.id.trim().length > 0 &&
		typeof token.name === "string" &&
		token.name.trim().length > 0 &&
		typeof token.type === "string" &&
		characterTypes.includes(token.type as CharacterType)
	);
}

type AnswerShape = { pickCount?: number; notYourself?: boolean };

function parseAnswerShape(
	value: unknown,
): { ok: true; shape?: AnswerShape } | { ok: false } {
	if (value === undefined) return { ok: true };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { ok: false };
	}
	const record = value as Record<string, unknown>;
	const shape: AnswerShape = {};
	if (record.pickCount !== undefined) {
		if (
			typeof record.pickCount !== "number" ||
			!Number.isInteger(record.pickCount) ||
			record.pickCount <= 0
		) {
			return { ok: false };
		}
		shape.pickCount = record.pickCount;
	}
	if (record.notYourself !== undefined) {
		if (typeof record.notYourself !== "boolean") return { ok: false };
		shape.notYourself = record.notYourself;
	}
	return {
		ok: true,
		...(Object.keys(shape).length > 0 ? { shape } : {}),
	};
}

function sameSecret(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export function createTable(options: TableOptions = {}): Table {
	const seed = options.seed === undefined ? null : String(options.seed);
	const state: TableState = {
		dataDir: options.dataDir,
		packInfo: readPackInfo(options.packDir ?? defaultPackDir),
		store: openEventStore(options.dataDir),
		seed,
		seedCounter: 0,
		bytes: (size) => nextBytes(state, size),
		tableId: "",
		gameId: "",
		signingKey: Buffer.alloc(0),
		hostToken: "",
		name: "",
		scriptName: "",
		initialSeatCount: 0,
		baseSeatCount: 0,
		baseParticipantSeats: null,
		participants: [],
		seatCount: 0,
		seatTokens: new Map<number, SeatAssignment>(),
		seatReminders: new Map<number, SeatReminder[]>(),
		phase: "day",
		gameStarted: false,
		locked: false,
		grimoireAccess: "ask",
		actualShrouds: new Map<number, boolean>(),
		publishedShrouds: new Map<number, boolean>(),
		ghostVoteUsed: new Map<number, true>(),
		pendingGhostVotes: new Map<number, true>(),
		seatAlignments: new Map<number, Alignment>(),
		distributed: false,
		seatingLocked: false,
		seatAcknowledgements: new Map<number, boolean>(),
		seatNotices: new Map<number, SeatNotice>(),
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
		voteTimer: null,
		voteDueAt: null,
		lastVoteTimerKey: null,
		voteEpoch: 0,
		changeListener: null,
		syncVoteTimer: () => {},
		bag: [],
		bluffs: [null, null, null],
		timer: null,
		timerHeld: false,
		pointing: null,
		victory: null,
		reveal: null,
		revealTimer: null,
		changeListeners: new Set<() => void>(),
		kickedUntil: new Map<string, number>(),
		disconnectGraceMs: options.disconnectGraceMs ?? 15_000,
		disconnectRemoveMs: options.disconnectRemoveMs ?? 120_000,
		connectedSeatIds: new Set<string>(),
		disconnectedSeatIds: new Set<string>(),
		graceTimers: new Map<string, TimerHandle>(),
		removalTimers: new Map<string, TimerHandle>(),
		dropWindow: [],
		dropWindowBase: 0,
		removalPaused: false,
		tunnelsUp: true,
		reminderCounter: 0,
		eventLog: [],
		appliedCommands: new Map<string, AppliedCommand>(),
	};
	const stored = state.store.loadRecord() as StoredTableRecord | null;
	if (stored) {
		state.tableId = stored.tableId;
		state.gameId = stored.gameId;
		state.signingKey = Buffer.from(stored.signingKey, "base64url");
		state.hostToken = stored.hostToken;
		state.name = stored.name;
		state.scriptName = stored.scriptName;
		state.initialSeatCount = stored.initialSeatCount;
		state.baseSeatCount =
			typeof stored.baseSeatCount === "number"
				? stored.baseSeatCount
				: state.initialSeatCount;
		state.baseParticipantSeats = stored.baseParticipantSeats
			? new Map(
					Object.entries(stored.baseParticipantSeats).map(([seatId, seatNumber]) => [
						seatId,
						Number(seatNumber),
					]),
				)
			: null;
		state.participants = stored.participants.map((p) => ({
			seatId: p.seatId,
			name: p.name,
			...(p.pronouns ? { pronouns: p.pronouns } : {}),
			role: p.role,
			seatNumber: null,
		}));
	} else {
		state.tableId = state.bytes(9).toString("base64url");
		state.gameId = state.bytes(9).toString("base64url");
		state.signingKey = state.bytes(32);
		state.hostToken = state.bytes(24).toString("base64url");
		state.name = options.name ?? "Clockingham Palace";
		state.scriptName = options.scriptName ?? "Issues Arising";
		state.initialSeatCount = options.seatCount ?? DEFAULT_SEAT_COUNT;
		if (
			!Number.isInteger(state.initialSeatCount) ||
			state.initialSeatCount < MIN_SEATS ||
			state.initialSeatCount > MAX_SEATS
		) {
			throw new RangeError(
				`seatCount must be an integer from ${MIN_SEATS} to ${MAX_SEATS}`,
			);
		}
		state.baseSeatCount = state.initialSeatCount;
		state.baseParticipantSeats = null;
		state.participants = [];
	}
	state.seatCount = state.initialSeatCount;
	state.eventLog = state.store.loadEvents(state.gameId);

	const saveRecord = () => {
		state.store.saveRecord({
			tableId: state.tableId,
			gameId: state.gameId,
			name: state.name,
			scriptName: state.scriptName,
			initialSeatCount: state.initialSeatCount,
			...(state.baseParticipantSeats !== null
				? {
						baseSeatCount: state.baseSeatCount,
						baseParticipantSeats: Object.fromEntries(state.baseParticipantSeats),
					}
				: {}),
			signingKey: state.signingKey.toString("base64url"),
			hostToken: state.hostToken,
			participants: state.participants.map((p) => ({
				seatId: p.seatId,
				name: p.name,
				...(p.pronouns ? { pronouns: p.pronouns } : {}),
				role: p.role,
			})),
		});
	};
	if (!stored) saveRecord();

	const revertedSeqs = (): Set<number> => {
		const reverted = new Set<number>();
		for (const event of state.eventLog) {
			if (event.type !== "undo") continue;
			const seq = event.payload.revertsSeq;
			if (typeof seq === "number") reverted.add(seq);
		}
		return reverted;
	};

	const rebuildFromLog = () => {
		let nextSeatCount = state.baseSeatCount;
		let nextSeatTokens = new Map<number, SeatAssignment>();
		let nextSeatReminders = new Map<number, SeatReminder[]>();
		let nextPhase: Phase = "day";
		let nextGameStarted = false;
		let nextActualShrouds = new Map<number, boolean>();
		let nextPublishedShrouds = new Map<number, boolean>();
		let nextGhostVoteUsed = new Map<number, true>();
		let nextPendingGhostVotes = new Map<number, true>();
		let nextAlignments = new Map<number, Alignment>();
		let nextDistributed = false;
		let nextSeatingLocked = false;
		let nextAcknowledgements = new Map<number, boolean>();
		let nextNotices = new Map<number, SeatNotice>();
		let nextAwakeSeats = new Map<number, string>();
		let nextLastWokenSeat: number | null = null;
		let nextNightNumber = 0;
		let nextNomination: NominationState | null = null;
		let nextNominationRequests: NominationRequestState[] = [];
		let nextDayNominations: DayNominationView[] = [];
		let nextDayHighest: DayHighestView | null = null;
		let nextVotingSpeed = 1;
		let nextVoteInterval = 1;
		let nextVoteEpoch = 0;
		const nextClockwise = (seatNumber: number) =>
			seatNumber >= nextSeatCount ? 1 : seatNumber + 1;
		const nextNightCards: NightCardState[] = [];
		const nextBag: CharacterToken[] = [];
		const nextBluffs: Array<CharacterToken | null> = [null, null, null];
		let nextTimer: TimerState | null = null;
		let nextTimerHeld = false;
		let nextPointing: PointingState | null = null;
		let nextVictory: VictoryView | null = null;
		let nextReveal: RevealState | null = null;
		const nextKicked = new Map<string, number>();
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
		const takeReminder = (reminderId: string) => {
			for (const [number, list] of nextSeatReminders) {
				const index = list.findIndex(
					(reminder) => reminder.id === reminderId,
				);
				if (index === -1) continue;
				const reminder = list[index];
				const remaining = list.filter((_, i) => i !== index);
				if (remaining.length > 0) {
					nextSeatReminders.set(number, remaining);
				} else {
					nextSeatReminders.delete(number);
				}
				return { seatNumber: number, reminder };
			}
			return null;
		};
		const appendReminder = (seatNumber: number, reminder: SeatReminder) => {
			const list = nextSeatReminders.get(seatNumber) ?? [];
			nextSeatReminders.set(seatNumber, [...list, reminder]);
		};
		const remapNominationSeats = (mapSeat: (seat: number) => number) => {
			const current = nextNomination as NominationState | null;
			if (current) {
				let votes: Record<number, VoteSeatState> | undefined;
				if (current.votes) {
					votes = {};
					for (const [key, vote] of Object.entries(current.votes)) {
						votes[mapSeat(Number(key))] = { ...vote };
					}
				}
				nextNomination = {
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
			nextNominationRequests = nextNominationRequests.map((request) => ({
				...request,
				nominatorSeat: mapSeat(request.nominatorSeat),
				nomineeSeat: mapSeat(request.nomineeSeat),
			}));
		};
		const moveSeatNightCards = (fromId: string, toId: string) => {
			if (!fromId || fromId === toId) return;
			for (const card of nextNightCards) {
				if (!card.recipientPlayerIds.includes(fromId)) continue;
				card.recipientPlayerIds = card.recipientPlayerIds.map((id) =>
					id === fromId ? toId : id,
				);
			}
		};
		const clearNominationAtSeat = (seatNumber: number) => {
			const current = nextNomination as NominationState | null;
			if (
				current &&
				(current.nominatorSeat === seatNumber ||
					current.nomineeSeat === seatNumber)
			) {
				nextNomination = null;
			}
			nextNominationRequests = nextNominationRequests.filter(
				(request) =>
					request.nominatorSeat !== seatNumber &&
					request.nomineeSeat !== seatNumber,
			);
		};
		const swapSeatContents = (a: number, b: number) => {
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
			swapMap(nextSeatTokens);
			swapMap(nextSeatReminders);
			swapMap(nextActualShrouds);
			swapMap(nextPublishedShrouds);
			swapMap(nextGhostVoteUsed);
			swapMap(nextPendingGhostVotes);
			swapMap(nextAlignments);
			swapMap(nextAcknowledgements);
			swapMap(nextNotices);
			swapMap(nextAwakeSeats);
			if (nextLastWokenSeat === a) nextLastWokenSeat = b;
			else if (nextLastWokenSeat === b) nextLastWokenSeat = a;
			remapNominationSeats((seat) =>
				seat === a ? b : seat === b ? a : seat,
			);
		};
		const permuteSeats = (rawOrder: unknown) => {
			if (!Array.isArray(rawOrder) || rawOrder.length !== nextSeatCount) return;
			const order = rawOrder.map((value) => Number(value));
			if (
				!order.every(
					(value) =>
						Number.isInteger(value) && value >= 1 && value <= nextSeatCount,
				) ||
				new Set(order).size !== nextSeatCount
			) {
				return;
			}
			const destinationOf = new Map<number, number>();
			for (let destination = 1; destination <= nextSeatCount; destination += 1) {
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
			nextSeatTokens = permuteMap(nextSeatTokens);
			nextSeatReminders = permuteMap(nextSeatReminders);
			nextActualShrouds = permuteMap(nextActualShrouds);
			nextPublishedShrouds = permuteMap(nextPublishedShrouds);
			nextGhostVoteUsed = permuteMap(nextGhostVoteUsed);
			nextPendingGhostVotes = permuteMap(nextPendingGhostVotes);
			nextAlignments = permuteMap(nextAlignments);
			nextAcknowledgements = permuteMap(nextAcknowledgements);
			nextNotices = permuteMap(nextNotices);
			nextAwakeSeats = permuteMap(nextAwakeSeats);
			if (nextLastWokenSeat !== null) {
				nextLastWokenSeat =
					destinationOf.get(nextLastWokenSeat) ?? null;
			}
			remapNominationSeats(
				(seat) => destinationOf.get(seat) ?? seat,
			);
		};
		for (const participant of state.participants) {
			participant.seatNumber =
				state.baseParticipantSeats?.get(participant.seatId) ?? null;
		}
		const reverted = revertedSeqs();
		let staleNomination = false;
		for (const event of state.eventLog) {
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
						role:
							role === "storyteller" || role === "spectator"
								? role
								: "player",
						seatNumber:
							typeof event.payload.targetSeatNumber === "number"
								? event.payload.targetSeatNumber
								: null,
					});
				}
				continue;
			}
			if (event.type === "nomination.open" && reverted.has(event.seq)) {
				staleNomination = true;
				continue;
			}
			if (reverted.has(event.seq) || event.type === "undo") continue;
			if (event.type === "seat.add") {
				nextSeatCount += 1;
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
				for (const [number, assignment] of nextSeatTokens) {
					if (number === target) continue;
					shifted.set(number > target ? number - 1 : number, assignment);
				}
				nextSeatTokens = shifted;
				const shiftedReminders = new Map<number, SeatReminder[]>();
				for (const [number, reminders] of nextSeatReminders) {
					if (number === target) continue;
					shiftedReminders.set(
						number > target ? number - 1 : number,
						reminders,
					);
				}
				nextSeatReminders = shiftedReminders;
				const shiftMap = <T>(source: Map<number, T>) => {
					const shifted = new Map<number, T>();
					for (const [number, value] of source) {
						if (number === target) continue;
						shifted.set(number > target ? number - 1 : number, value);
					}
					return shifted;
				};
				nextActualShrouds = shiftMap(nextActualShrouds);
				nextPublishedShrouds = shiftMap(nextPublishedShrouds);
				nextGhostVoteUsed = shiftMap(nextGhostVoteUsed);
				nextPendingGhostVotes = shiftMap(nextPendingGhostVotes);
				nextAlignments = shiftMap(nextAlignments);
				nextAcknowledgements = shiftMap(nextAcknowledgements);
				nextNotices = shiftMap(nextNotices);
				nextAwakeSeats = shiftMap(nextAwakeSeats);
				if (nextLastWokenSeat === target) nextLastWokenSeat = null;
				else if (
					nextLastWokenSeat !== null &&
					nextLastWokenSeat > target
				) {
					nextLastWokenSeat -= 1;
				}
				clearNominationAtSeat(target);
				remapNominationSeats((seat) =>
					seat > target ? seat - 1 : seat,
				);
				nextSeatCount -= 1;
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
					moveSeatNightCards(`seat:${nextSeat}`, participant.seatId);
					if (previousSeat !== nextSeat) {
						if (previousSeat !== null) {
							nextAcknowledgements.delete(previousSeat);
							nextNotices.delete(previousSeat);
						}
						nextAcknowledgements.delete(nextSeat);
						nextNotices.delete(nextSeat);
						participant.seatNumber = nextSeat;
					}
				}
			} else if (event.type === "character.assign") {
				const seatNumber = Number(event.payload.seatNumber);
				const official = event.payload.officialToken as CharacterToken | null;
				const shown = event.payload.shownToken as CharacterToken | null;
				if (!official) {
					nextSeatTokens.delete(seatNumber);
					nextNotices.delete(seatNumber);
				} else {
					const officialToken: CharacterToken = {
						id: official.id,
						name: official.name,
						type: official.type,
					};
					const shownToken: CharacterToken | undefined = shown
						? { id: shown.id, name: shown.name, type: shown.type }
						: undefined;
					nextSeatTokens.set(
						seatNumber,
						shownToken
							? { officialToken, shownToken }
							: { officialToken },
					);
					if (event.payload.notify === true) {
						nextNotices.set(seatNumber, {
							kind: "character",
							character: shownToken ?? officialToken,
						});
					} else {
						nextNotices.delete(seatNumber);
					}
				}
			} else if (event.type === "bag.add") {
				const character = event.payload.character;
				if (isCharacterToken(character)) {
					nextBag.push({
						id: character.id,
						name: character.name,
						type: character.type,
					});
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
							seatNumber > nextSeatCount
						) {
							continue;
						}
						const character = item.character;
						if (isCharacterToken(character)) {
							nextSeatTokens.set(seatNumber, {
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
					seatNumber <= nextSeatCount
				) {
					if (direction === "up" && seatNumber > 1) {
						swapSeatContents(seatNumber, seatNumber - 1);
					} else if (direction === "down" && seatNumber < nextSeatCount) {
						swapSeatContents(seatNumber, seatNumber + 1);
					}
				}
			} else if (event.type === "seat.shuffle") {
				permuteSeats(event.payload.order);
			} else if (event.type === "bluff.set") {
				const slot = Number(event.payload.slot);
				if (Number.isInteger(slot) && slot >= 0 && slot <= 2) {
					const character = event.payload.character;
					nextBluffs[slot] =
						character === null
							? null
							: isCharacterToken(character)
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
				if (reminder) appendReminder(seatNumber, reminder);
			} else if (event.type === "reminder.move") {
				const reminderId =
					typeof event.payload.reminderId === "string"
						? event.payload.reminderId
						: "";
				const moved = takeReminder(reminderId);
				if (moved) {
					appendReminder(Number(event.payload.seatNumber), moved.reminder);
				}
			} else if (event.type === "reminder.remove") {
				const reminderId =
					typeof event.payload.reminderId === "string"
						? event.payload.reminderId
						: "";
				takeReminder(reminderId);
			} else if (event.type === "phase.set") {
				if (event.payload.phase === "night") {
					if (nextPhase !== "night") {
						nextNightNumber += 1;
						nextAwakeSeats = new Map();
						nextLastWokenSeat = null;
					}
					nextNomination = null;
					nextNominationRequests = [];
					nextDayNominations = [];
					nextDayHighest = null;
					nextPendingGhostVotes = new Map();
					nextPhase = "night";
					nextGameStarted = true;
				} else if (event.payload.phase === "day") {
					if (nextPhase !== "day") {
						nextAwakeSeats = new Map();
						nextLastWokenSeat = null;
					}
					nextPhase = "day";
					nextPublishedShrouds = new Map(nextActualShrouds);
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
						nextAwakeSeats.set(seatNumber, actorName);
						nextLastWokenSeat = seatNumber;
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
					nextNightCards.push({
						id: `card-${event.seq}`,
						nightNumber:
							typeof event.payload.nightNumber === "number"
								? event.payload.nightNumber
								: nextNightNumber,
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
					const card = nextNightCards.find(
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
				const card = nextNightCards.find(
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
					nextActualShrouds.set(seatNumber, true);
				} else {
					nextActualShrouds.delete(seatNumber);
				}
				if (nextPhase === "day" || event.payload.publish === true) {
					if (shrouded) {
						nextPublishedShrouds.set(seatNumber, true);
					} else {
						nextPublishedShrouds.delete(seatNumber);
					}
				}
			} else if (event.type === "alignment.set") {
				const seatNumber = Number(event.payload.seatNumber);
				const alignment = event.payload.alignment;
				const nextAlignment =
					alignment === "good" || alignment === "evil" ? alignment : null;
				if (nextAlignment) {
					nextAlignments.set(seatNumber, nextAlignment);
				} else {
					nextAlignments.delete(seatNumber);
				}
				if (event.payload.notify === true) {
					nextNotices.set(seatNumber, {
						kind: "alignment",
						alignment: nextAlignment,
					});
				} else {
					nextNotices.delete(seatNumber);
				}
			} else if (event.type === "distribute") {
				nextDistributed = true;
				nextSeatingLocked = true;
				nextAcknowledgements = new Map();
				nextNotices = new Map();
			} else if (event.type === "seating.set") {
				nextSeatingLocked = event.payload.locked === true;
			} else if (event.type === "character.acknowledge") {
				const seatNumber = Number(event.payload.seatNumber);
				if (Number.isInteger(seatNumber)) {
					nextAcknowledgements.set(seatNumber, true);
					nextNotices.delete(seatNumber);
				}
			} else if (event.type === "nomination.speed") {
				const seconds = event.payload.seconds;
				if (
					typeof seconds === "number" &&
					Number.isFinite(seconds) &&
					seconds > 0 &&
					seconds <= 60 &&
					Math.abs(seconds * 4 - Math.round(seconds * 4)) <= 1e-9
				) {
					nextVotingSpeed = seconds;
				}
			} else if (event.type === "nomination.open") {
				staleNomination = false;
				const existing = nextNomination as NominationState | null;
				if (!existing?.locked || existing.complete === true) {
					const nominatorSeat = Number(event.payload.nominatorSeat);
					const nomineeSeat = Number(event.payload.nomineeSeat);
					const livingSeated = state.participants.filter(
						(participant) =>
							participant.role === "player" &&
							participant.seatNumber !== null &&
							!nextActualShrouds.has(participant.seatNumber),
					).length;
					nextNomination = {
						nominatorSeat: Number.isInteger(nominatorSeat)
							? nominatorSeat
							: null,
						nomineeSeat: Number.isInteger(nomineeSeat) ? nomineeSeat : 1,
						noNominator: false,
						majority: Math.ceil(livingSeated / 2),
						locked: false,
					};
					nextNominationRequests = [];
				}
			} else if (!staleNomination && event.type === "nomination.secret") {
				const current = nextNomination as NominationState | null;
				if (
					current &&
					!current.locked &&
					typeof event.payload.enabled === "boolean"
				) {
					const next = { ...current };
					if (event.payload.enabled) next.secret = true;
					else delete next.secret;
					nextNomination = next;
				}
			} else if (!staleNomination && event.type === "nomination.exile") {
				const current = nextNomination as NominationState | null;
				if (
					current &&
					!current.locked &&
					typeof event.payload.enabled === "boolean"
				) {
					const next = { ...current };
					if (event.payload.enabled) {
						next.exile = true;
						const allSeated = state.participants.filter(
							(participant) =>
								participant.role === "player" &&
								participant.seatNumber !== null,
						).length;
						next.majority = Math.ceil(allSeated / 2);
					} else {
						delete next.exile;
						const livingSeated = state.participants.filter(
							(participant) =>
								participant.role === "player" &&
								participant.seatNumber !== null &&
								!nextActualShrouds.has(participant.seatNumber as number),
						).length;
						next.majority = Math.ceil(livingSeated / 2);
					}
					nextNomination = next;
				}
			} else if (!staleNomination && event.type === "nomination.nominator") {
				const current = nextNomination as NominationState | null;
				if (current && !current.locked) {
					const seatNumber = Number(event.payload.seatNumber);
					if (Number.isInteger(seatNumber)) {
						nextNomination = { ...current, nominatorSeat: seatNumber };
					}
				}
			} else if (!staleNomination && event.type === "nomination.nominee") {
				const current = nextNomination as NominationState | null;
				if (current && !current.locked) {
					const seatNumber = Number(event.payload.seatNumber);
					if (Number.isInteger(seatNumber)) {
						nextNomination = { ...current, nomineeSeat: seatNumber };
					}
				}
			} else if (!staleNomination && event.type === "nomination.no-nominator") {
				const current = nextNomination as NominationState | null;
				if (current && !current.locked) {
					nextNomination = {
						...current,
						noNominator: event.payload.enabled === true,
					};
				}
			} else if (!staleNomination && event.type === "nomination.majority") {
				const current = nextNomination as NominationState | null;
				if (current && !current.locked) {
					const majority = Number(event.payload.majority);
					if (Number.isInteger(majority) && majority > 0) {
						nextNomination = { ...current, majority };
					}
				}
			} else if (!staleNomination && event.type === "nomination.threshold") {
				const current = nextNomination as NominationState | null;
				const threshold = Number(event.payload.threshold);
				if (
					current &&
					Number.isInteger(threshold) &&
					threshold > 0
				) {
					nextNomination = { ...current, majority: threshold };
				}
			} else if (!staleNomination && event.type === "nomination.eligibility") {
				const current = nextNomination as NominationState | null;
				if (current) {
					const seatNumber = Number(event.payload.seatNumber);
					const eligible = event.payload.eligible === true;
					const ineligible = new Set(current.ineligibleSeats ?? []);
					if (eligible) ineligible.delete(seatNumber);
					else ineligible.add(seatNumber);
					const ineligibleSeats = [...ineligible].sort(
						(a, b) => a - b,
					);
					const next: NominationState = { ...current };
					if (ineligibleSeats.length > 0) {
						next.ineligibleSeats = ineligibleSeats;
					} else {
						delete next.ineligibleSeats;
					}
					if (
						!eligible &&
						next.votes?.[seatNumber] &&
						!next.votes[seatNumber].counted
					) {
						next.votes = {
							...next.votes,
							[seatNumber]: { raised: false, counted: false },
						};
					}
					nextNomination = next;
				}
			} else if (!staleNomination && event.type === "nomination.correct") {
				const current = nextNomination as NominationState | null;
				const count = Number(event.payload.count);
				if (
					current?.locked &&
					Number.isInteger(count) &&
					count >= 0
				) {
					nextNomination = { ...current, yesCount: count };
				}
			} else if (!staleNomination && event.type === "nomination.start") {
				const current = nextNomination as NominationState | null;
				if (current) {
					const votes: Record<number, VoteSeatState> = {};
					for (let seat = 1; seat <= nextSeatCount; seat += 1) {
						votes[seat] = { raised: false, counted: false };
					}
					nextNomination = {
						...current,
						...(current.ineligibleSeats
							? { ineligibleSeats: [...current.ineligibleSeats] }
							: {}),
						locked: true,
						votes,
						sweepSeat: current.nomineeSeat,
						turnSeat: nextClockwise(current.nomineeSeat),
						paused: false,
						complete: false,
						yesCount: 0,
					};
					nextVoteInterval = nextVotingSpeed;
					nextVoteEpoch += 1;
				}
			} else if (
				!staleNomination &&
				(event.type === "nomination.hand" ||
					event.type === "nomination.turn-hand")
			) {
				const current = nextNomination as NominationState | null;
				if (current?.locked && current.votes) {
					const seatNumber = Number(event.payload.seatNumber);
					const vote = current.votes[seatNumber];
					if (vote && !vote.counted) {
						nextNomination = {
							...current,
							votes: {
								...current.votes,
								[seatNumber]: {
									raised: event.payload.raised === true,
									counted: false,
								},
							},
						};
					}
				}
			} else if (!staleNomination && event.type === "nomination.sweep") {
				const current = nextNomination as NominationState | null;
				if (current?.locked && current.votes) {
					const seatNumber = Number(event.payload.seatNumber);
					const vote = current.votes[seatNumber];
					if (vote && !vote.counted) {
						const raised = current.ineligibleSeats?.includes(seatNumber)
							? false
							: typeof event.payload.raised === "boolean"
								? event.payload.raised
								: vote.raised;
						const fallbackYesCount =
							(current.yesCount ?? 0) + (raised ? 1 : 0);
						const yesCount =
							typeof event.payload.yesCount === "number" &&
							Number.isFinite(event.payload.yesCount)
								? event.payload.yesCount
								: fallbackYesCount;
						const count =
							typeof event.payload.count === "number" &&
							Number.isFinite(event.payload.count)
								? event.payload.count
								: yesCount;
						const countedVote: VoteSeatState = raised
							? { raised: true, counted: true, count }
							: { raised: false, counted: true };
						if (
							raised &&
							nextActualShrouds.has(seatNumber) &&
							current.exile !== true
						) {
							nextGhostVoteUsed.set(seatNumber, true);
							if (current.secret === true) {
								nextPendingGhostVotes.set(seatNumber, true);
							}
						}
						const complete = seatNumber === current.nomineeSeat;
						nextNomination = {
							...current,
							votes: {
								...current.votes,
								[seatNumber]: countedVote,
							},
							yesCount,
							sweepSeat: seatNumber,
							turnSeat: complete ? null : nextClockwise(seatNumber),
							complete,
						};
					}
				}
			} else if (!staleNomination && event.type === "nomination.pause") {
				const current = nextNomination as NominationState | null;
				if (current?.locked && current.votes) {
					nextNomination = {
						...current,
						paused: event.payload.paused === true,
					};
				}
			} else if (!staleNomination && event.type === "nomination.restart") {
				const current = nextNomination as NominationState | null;
				if (current?.locked && current.votes) {
					const votes: Record<number, VoteSeatState> = {};
					for (let seat = 1; seat <= nextSeatCount; seat += 1) {
						votes[seat] = { raised: false, counted: false };
					}
					const rest = { ...current };
					delete rest.marked;
					nextNomination = {
						...rest,
						votes,
						sweepSeat: current.nomineeSeat,
						turnSeat: nextClockwise(current.nomineeSeat),
						paused: false,
						complete: false,
						yesCount: 0,
					};
					nextVoteEpoch += 1;
				}
			} else if (!staleNomination && event.type === "nomination.mark") {
				const current = nextNomination as NominationState | null;
				if (current?.complete) {
					const entries: DayNominationView[] = [
						...nextDayNominations.map((entry) => ({ ...entry })),
						{
							nominatorSeat: current.nominatorSeat,
							nomineeSeat: current.nomineeSeat,
							votes: current.yesCount ?? 0,
							marked: false,
							...(current.secret === true ? { secret: true } : {}),
						},
					];
					const max = Math.max(...entries.map((entry) => entry.votes));
					const top = entries
						.map((entry, index) => (entry.votes === max ? index : -1))
						.filter((index) => index >= 0);
					const uniqueIndex = top.length === 1 ? top[0] : -1;
					nextDayNominations = entries.map((entry, index) => ({
						...entry,
						marked: index === uniqueIndex,
					}));
					nextDayHighest = {
						count: max,
						nomineeSeat:
							uniqueIndex === -1
								? null
								: entries[uniqueIndex].nomineeSeat,
					};
					nextNomination = {
						...current,
						marked: uniqueIndex === entries.length - 1,
					};
				}
			} else if (!staleNomination && event.type === "nomination.close") {
				nextNomination = null;
			} else if (!staleNomination && event.type === "nomination.request") {
				const nomineeSeat = Number(event.payload.nomineeSeat);
				let nominatorSeat =
					typeof event.payload.nominatorSeat === "number"
						? event.payload.nominatorSeat
						: NaN;
				if (!Number.isInteger(nominatorSeat)) {
					const actor = state.participants.find(
						(participant) =>
							participant.seatId === event.payload.actorSeatId,
					);
					nominatorSeat = actor?.seatNumber ?? NaN;
				}
				if (
					Number.isInteger(nominatorSeat) &&
					Number.isInteger(nomineeSeat)
				) {
					nextNominationRequests = [
						...nextNominationRequests,
						{
							id: `nomination-request-${event.seq}`,
							nominatorSeat,
							nomineeSeat,
						},
					];
				}
			} else if (event.type === "ghost-votes") {
				const action = event.payload.action;
				if (action === "return") {
					const seatNumber = Number(event.payload.seatNumber);
					nextGhostVoteUsed.delete(seatNumber);
					nextPendingGhostVotes.delete(seatNumber);
				} else if (action === "return-all") {
					nextGhostVoteUsed.clear();
					nextPendingGhostVotes.clear();
				} else if (action === "move") {
					const seatNumber = Number(event.payload.seatNumber);
					const targetSeat = Number(event.payload.targetSeat);
					if (nextGhostVoteUsed.has(seatNumber)) {
						nextGhostVoteUsed.delete(seatNumber);
						nextGhostVoteUsed.set(targetSeat, true);
					}
					if (nextPendingGhostVotes.has(seatNumber)) {
						nextPendingGhostVotes.delete(seatNumber);
						nextPendingGhostVotes.set(targetSeat, true);
					}
				}
			} else if (event.type === "seat.unseat") {
				const seatNumber = Number(event.payload.seatNumber);
				for (const participant of state.participants) {
					if (participant.seatNumber === seatNumber) {
						moveSeatNightCards(participant.seatId, `seat:${seatNumber}`);
						participant.seatNumber = null;
					}
				}
				nextAcknowledgements.delete(seatNumber);
				nextNotices.delete(seatNumber);
				nextAwakeSeats.delete(seatNumber);
				if (nextLastWokenSeat === seatNumber) nextLastWokenSeat = null;
				clearNominationAtSeat(seatNumber);
			} else if (event.type === "participant.remove") {
				const removedSeatId =
					typeof event.payload.seatId === "string"
						? event.payload.seatId
						: "";
				const seatNumber =
					typeof event.payload.seatNumber === "number"
						? event.payload.seatNumber
						: null;
				if (seatNumber !== null) {
					moveSeatNightCards(removedSeatId, `seat:${seatNumber}`);
				}
				const index = state.participants.findIndex((p) => p.seatId === removedSeatId);
				if (index >= 0) state.participants.splice(index, 1);
				if (seatNumber !== null) {
					nextAcknowledgements.delete(seatNumber);
					nextNotices.delete(seatNumber);
					nextAwakeSeats.delete(seatNumber);
					if (nextLastWokenSeat === seatNumber) nextLastWokenSeat = null;
					clearNominationAtSeat(seatNumber);
				}
			} else if (event.type === "seat.empty") {
				const seatNumber = Number(event.payload.seatNumber);
				for (const participant of state.participants) {
					if (participant.seatNumber === seatNumber) {
						participant.seatNumber = null;
					}
				}
				nextSeatTokens.delete(seatNumber);
				nextSeatReminders.delete(seatNumber);
				nextActualShrouds.delete(seatNumber);
				nextPublishedShrouds.delete(seatNumber);
				nextGhostVoteUsed.delete(seatNumber);
				nextPendingGhostVotes.delete(seatNumber);
				nextAlignments.delete(seatNumber);
				nextAcknowledgements.delete(seatNumber);
				nextNotices.delete(seatNumber);
				nextAwakeSeats.delete(seatNumber);
				if (nextLastWokenSeat === seatNumber) nextLastWokenSeat = null;
				clearNominationAtSeat(seatNumber);
			} else if (event.type === "timer.start") {
				const durationMs =
					typeof event.payload.durationMs === "number"
						? event.payload.durationMs
						: 0;
				const startedAt =
					typeof event.payload.startedAt === "number"
						? event.payload.startedAt
						: event.timestamp;
				const sound = event.payload.sound !== false;
				const pauseDuringNominations =
					event.payload.pauseDuringNominations !== false;
				const title =
					typeof event.payload.title === "string" &&
					event.payload.title !== ""
						? event.payload.title
						: undefined;
				const endsAtRaw = event.payload.endsAt;
				const plannedEnd =
					typeof endsAtRaw === "number"
						? endsAtRaw
						: startedAt + durationMs;
				const pausedNow = nextTimerHeld && pauseDuringNominations;
				nextTimer = {
					...(title ? { title } : {}),
					durationMs,
					startedAt,
					endsAt: pausedNow ? null : plannedEnd,
					remainingMs: pausedNow
						? durationMs
						: Math.max(0, plannedEnd - startedAt),
					sound,
					pauseDuringNominations,
				};
			} else if (event.type === "timer.cancel") {
				nextTimer = null;
			} else if (event.type === "timer.hold") {
				nextTimerHeld = event.payload.held === true;
				const activeTimer = nextTimer as TimerState | null;
				if (
					activeTimer &&
					nextTimerHeld &&
					activeTimer.endsAt !== null &&
					activeTimer.pauseDuringNominations
				) {
					nextTimer = {
						...activeTimer,
						remainingMs: Math.max(
							0,
							activeTimer.endsAt - event.timestamp,
						),
						endsAt: null,
					};
				} else if (
					activeTimer &&
					!nextTimerHeld &&
					activeTimer.endsAt === null
				) {
					nextTimer = {
						...activeTimer,
						endsAt:
							event.timestamp + activeTimer.remainingMs,
					};
				}
			} else if (event.type === "pointing.open") {
				const eligibleSeats = Array.isArray(event.payload.eligibleSeats)
					? event.payload.eligibleSeats
							.filter(
								(value): value is number =>
									typeof value === "number" &&
									Number.isInteger(value),
							)
							.sort((a, b) => a - b)
					: [];
				nextPointing = {
					eligibleSeats,
					points: [],
					startedBy:
						typeof event.payload.actorName === "string"
							? event.payload.actorName
							: "",
				};
			} else if (event.type === "pointing.eligible") {
				const currentPointing = nextPointing as PointingState | null;
				if (currentPointing && !currentPointing.countdown) {
					const eligibleSeats = Array.isArray(event.payload.eligibleSeats)
						? event.payload.eligibleSeats
								.filter(
									(value): value is number =>
										typeof value === "number" &&
										Number.isInteger(value),
								)
								.sort((a, b) => a - b)
						: [];
					nextPointing = {
						eligibleSeats,
						points: currentPointing.points.filter((point) =>
							eligibleSeats.includes(point.seatNumber),
						),
						startedBy: currentPointing.startedBy,
					};
				}
			} else if (event.type === "pointing.point") {
				const seatNumber = Number(event.payload.seatNumber);
				const targetSeat = Number(event.payload.targetSeat);
				const currentPointing = nextPointing as PointingState | null;
				if (
					currentPointing &&
					Number.isInteger(seatNumber) &&
					Number.isInteger(targetSeat) &&
					!(currentPointing.countdown &&
						event.timestamp >= currentPointing.countdown.endsAt)
				) {
					const points = currentPointing.points
						.filter((point) => point.seatNumber !== seatNumber)
						.concat([{ seatNumber, targetSeat }]);
					points.sort((a, b) => a.seatNumber - b.seatNumber);
					nextPointing = {
						eligibleSeats: currentPointing.eligibleSeats,
						points,
						startedBy: currentPointing.startedBy,
						...(currentPointing.countdown
							? { countdown: currentPointing.countdown }
							: {}),
					};
				}
			} else if (event.type === "pointing.withdraw") {
				const seatNumber = Number(event.payload.seatNumber);
				const currentPointing = nextPointing as PointingState | null;
				if (
					currentPointing &&
					Number.isInteger(seatNumber) &&
					!(currentPointing.countdown &&
						event.timestamp >= currentPointing.countdown.endsAt)
				) {
					nextPointing = {
						eligibleSeats: currentPointing.eligibleSeats,
						points: currentPointing.points.filter(
							(point) => point.seatNumber !== seatNumber,
						),
						startedBy: currentPointing.startedBy,
						...(currentPointing.countdown
							? { countdown: currentPointing.countdown }
							: {}),
					};
				}
			} else if (event.type === "pointing.countdown") {
				const durationMs = Number(event.payload.durationMs);
				const startedAt = Number(event.payload.startedAt);
				const endsAt = Number(event.payload.endsAt);
				const currentPointing = nextPointing as PointingState | null;
				if (
					currentPointing &&
					!currentPointing.countdown &&
					Number.isFinite(durationMs) &&
					Number.isFinite(startedAt) &&
					Number.isFinite(endsAt)
				) {
					nextPointing = {
						eligibleSeats: currentPointing.eligibleSeats,
						points: currentPointing.points,
						startedBy: currentPointing.startedBy,
						countdown: { durationMs, startedAt, endsAt },
					};
				}
			} else if (event.type === "pointing.close") {
				nextPointing = null;
			} else if (event.type === "victory.show") {
				const winner = event.payload.winner;
				const actorName =
					typeof event.payload.actorName === "string"
						? event.payload.actorName
						: "";
				if (winner === "good" || winner === "evil") {
					nextVictory = {
						winner,
						title: state.packInfo.victory[winner],
						announcedBy: actorName,
					};
				}
			} else if (event.type === "victory.hide") {
				nextVictory = null;
			} else if (event.type === "reveal.start") {
				const countdownMs =
					typeof event.payload.countdownMs === "number"
						? event.payload.countdownMs
						: 3000;
				const startedAt =
					typeof event.payload.startedAt === "number"
						? event.payload.startedAt
						: event.timestamp;
				const endsAt =
					typeof event.payload.endsAt === "number"
						? event.payload.endsAt
						: startedAt + countdownMs;
				nextReveal = {
					phase: "countdown",
					countdownMs,
					startedAt,
					endsAt,
					revealedSeats: [],
				};
			} else if (event.type === "reveal.cancel") {
				nextReveal = null;
			} else if (event.type === "reveal.halt") {
				const current = nextReveal as RevealState | null;
				if (current) nextReveal = { ...current, phase: "halted" };
			} else if (event.type === "reveal.resume") {
				const current = nextReveal as RevealState | null;
				if (current) nextReveal = { ...current, phase: "revealing" };
			} else if (event.type === "reveal.seat") {
				const current = nextReveal as RevealState | null;
				if (current) {
					const seatNumber = Number(event.payload.seatNumber);
					const revealedSeats =
						Number.isInteger(seatNumber) &&
						seatNumber >= 1 &&
						seatNumber <= nextSeatCount &&
						!current.revealedSeats.includes(seatNumber)
							? [...current.revealedSeats, seatNumber].sort(
									(a, b) => a - b,
								)
							: current.revealedSeats;
					const revealPhase =
						event.payload.phase === "complete" ||
						event.payload.phase === "revealing" ||
						event.payload.phase === "halted"
							? event.payload.phase
							: current.phase;
					nextReveal = { ...current, phase: revealPhase, revealedSeats };
				}
			} else if (event.type === "reveal.all") {
				const current = nextReveal as RevealState | null;
				if (current) {
					const allSeats: number[] = [];
					for (let seatNumber = 1; seatNumber <= nextSeatCount; seatNumber += 1) {
						if (nextSeatTokens.has(seatNumber)) allSeats.push(seatNumber);
					}
					nextReveal = { ...current, phase: "complete", revealedSeats: allSeats };
				}
			} else if (event.type === "reveal.tick") {
				const current = nextReveal as RevealState | null;
				if (current) {
					const seatNumber = Number(event.payload.seatNumber);
					const revealedSeats =
						event.payload.seatNumber !== undefined &&
						Number.isInteger(seatNumber) &&
						seatNumber >= 1 &&
						seatNumber <= nextSeatCount &&
						!current.revealedSeats.includes(seatNumber)
							? [...current.revealedSeats, seatNumber].sort(
									(a, b) => a - b,
								)
							: current.revealedSeats;
					const revealPhase =
						event.payload.phase === "complete" ||
						event.payload.phase === "revealing" ||
						event.payload.phase === "halted"
							? event.payload.phase
							: current.phase;
					nextReveal = { ...current, phase: revealPhase, revealedSeats };
				}
			} else if (event.type === "seat.kick") {
				const seatNumber = Number(event.payload.seatNumber);
				const targetSeatId =
					typeof event.payload.targetSeatId === "string"
						? event.payload.targetSeatId
						: "";
				const index = state.participants.findIndex((p) =>
					targetSeatId
						? p.seatId === targetSeatId
						: p.seatNumber === seatNumber,
				);
				const removed = index >= 0 ? state.participants[index] : null;
				if (index >= 0) state.participants.splice(index, 1);
				const targetName =
					typeof event.payload.targetName === "string"
						? event.payload.targetName
						: (removed?.name ?? "");
				if (targetName) {
					const key = targetName.toLowerCase();
					const previous = nextKicked.get(key);
					if (previous === undefined || event.timestamp > previous) {
						nextKicked.set(key, event.timestamp);
					}
				}
				nextAcknowledgements.delete(seatNumber);
				nextNotices.delete(seatNumber);
				nextAwakeSeats.delete(seatNumber);
				if (nextLastWokenSeat === seatNumber) nextLastWokenSeat = null;
				clearNominationAtSeat(seatNumber);
			}
		}
		state.seatCount = nextSeatCount;
		state.seatTokens = nextSeatTokens;
		state.seatReminders = nextSeatReminders;
		state.phase = nextPhase;
		state.gameStarted = nextGameStarted;
		state.actualShrouds = nextActualShrouds;
		state.publishedShrouds = nextPublishedShrouds;
		state.ghostVoteUsed = nextGhostVoteUsed;
		state.pendingGhostVotes = nextPendingGhostVotes;
		state.seatAlignments = nextAlignments;
		state.distributed = nextDistributed;
		state.seatingLocked = nextSeatingLocked;
		state.seatAcknowledgements = nextAcknowledgements;
		state.seatNotices = nextNotices;
		state.awakeSeats = nextAwakeSeats;
		state.lastWokenSeat = nextLastWokenSeat;
		state.nightNumber = nextNightNumber;
		state.nightCards = nextNightCards;
		state.nomination = nextNomination;
		state.nominationRequests = nextNominationRequests;
		state.dayNominations = nextDayNominations;
		state.dayHighest = nextDayHighest;
		state.votingSpeed = nextVotingSpeed;
		state.voteInterval = nextVoteInterval;
		state.voteEpoch = nextVoteEpoch;
		state.bag = nextBag;
		state.bluffs = nextBluffs;
		state.timer = nextTimer;
		state.timerHeld = nextTimerHeld;
		state.pointing = nextPointing;
		state.victory = nextVictory;
		state.reveal = nextReveal;
		state.kickedUntil = nextKicked;
		state.syncVoteTimer();
	};
	rebuildFromLog();

	const recordEvent = (
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => {
		state.eventLog.push(state.store.appendEvent(state.gameId, type, payload, audience));
		// shortcut: replaying the whole log per append is O(n^2); add 200-event snapshots per docs/architecture.md when logs grow.
		rebuildFromLog();
	};

	const notifyChange = () => {
		state.changeListener?.();
		for (const listener of [...state.changeListeners]) listener();
	};

	const clearVoteTimer = () => {
		if (state.voteTimer !== null) {
			clearTimeout(state.voteTimer);
			state.voteTimer = null;
		}
	};
	state.syncVoteTimer = () => {
		const running =
			state.nomination?.locked === true &&
			state.nomination.votes !== undefined &&
			state.nomination.paused !== true &&
			state.nomination.complete !== true &&
			typeof state.nomination.turnSeat === "number";
		if (!running || !state.nomination?.votes) {
			clearVoteTimer();
			state.voteDueAt = null;
			state.lastVoteTimerKey = null;
			return;
		}
		const countedSeats = Object.entries(state.nomination.votes)
			.filter(([, vote]) => vote.counted)
			.map(([seat]) => Number(seat))
			.sort((a, b) => a - b);
		const timingKey = JSON.stringify([
			state.voteEpoch,
			state.nomination.locked,
			state.nomination.paused === true,
			state.nomination.complete === true,
			state.nomination.sweepSeat ?? null,
			state.nomination.turnSeat ?? null,
			state.nomination.yesCount ?? 0,
			countedSeats,
		]);
		if (state.lastVoteTimerKey !== timingKey || state.voteDueAt === null) {
			state.voteDueAt = Date.now() + state.voteInterval * 1000;
			state.lastVoteTimerKey = timingKey;
		}
		clearVoteTimer();
		const delay = Math.max(0, state.voteDueAt - Date.now());
		state.voteTimer = setTimeout(() => {
			state.voteTimer = null;
			if (
				state.nomination?.locked !== true ||
				state.nomination.votes === undefined ||
				state.nomination.paused === true ||
				state.nomination.complete === true ||
				typeof state.nomination.turnSeat !== "number"
			) {
				return;
			}
			const seatNumber = state.nomination.turnSeat;
			const vote = state.nomination.votes[seatNumber];
			if (!vote) return;
			const raised = vote.raised;
			let multiplier: number | null = null;
			for (const reminder of state.seatReminders.get(seatNumber) ?? []) {
				const value = reminder.effects?.voteMultiplier;
				if (typeof value === "number" && Number.isFinite(value)) {
					multiplier = (multiplier ?? 0) + value;
				}
			}
			const contribution = raised ? (multiplier ?? 1) : 0;
			const nextYesCount = (state.nomination.yesCount ?? 0) + contribution;
			recordEvent(
				"nomination.sweep",
				{
					seatNumber,
					raised,
					yesCount: nextYesCount,
					...(raised ? { count: nextYesCount } : {}),
				},
				["all"],
			);
			notifyChange();
		}, delay);
	};
	state.syncVoteTimer();

	const clearPresenceTimer = (
		map: Map<string, ReturnType<typeof setTimeout>>,
		seatId: string,
	) => {
		const presenceTimer = map.get(seatId);
		if (presenceTimer === undefined) return;
		clearTimeout(presenceTimer);
		map.delete(seatId);
	};
	const clearGraceTimer = (seatId: string) =>
		clearPresenceTimer(state.graceTimers, seatId);
	const clearRemovalTimer = (seatId: string) =>
		clearPresenceTimer(state.removalTimers, seatId);
	const pauseRemovalTimers = () => {
		state.removalPaused = true;
		for (const seatId of [...state.removalTimers.keys()]) clearRemovalTimer(seatId);
	};
	const scheduleRemovalTimer = (seatId: string) => {
		if (state.removalPaused) return;
		const participant = state.participants.find((p) => p.seatId === seatId);
		if (!participant || participant.role === "storyteller") return;
		clearRemovalTimer(seatId);
		const removalTimer = setTimeout(() => {
			state.removalTimers.delete(seatId);
			if (
				state.removalPaused ||
				state.connectedSeatIds.has(seatId) ||
				!state.disconnectedSeatIds.has(seatId)
			) {
				return;
			}
			const target = state.participants.find((p) => p.seatId === seatId);
			if (!target || target.role === "storyteller") return;
			const payload = {
				seatId: target.seatId,
				name: target.name,
				role: target.role,
				seatNumber: target.seatNumber,
			};
			state.connectedSeatIds.delete(seatId);
			state.disconnectedSeatIds.delete(seatId);
			clearGraceTimer(seatId);
			recordEvent("participant.remove", payload, ["all"]);
			saveRecord();
			notifyChange();
		}, state.disconnectRemoveMs);
		state.removalTimers.set(seatId, removalTimer);
	};
	const maybeResumeRemovalTimers = () => {
		if (!state.removalPaused || !state.tunnelsUp) return;
		if (state.connectedSeatIds.size * 2 < state.participants.length) return;
		state.removalPaused = false;
		for (const seatId of [...state.disconnectedSeatIds]) scheduleRemovalTimer(seatId);
	};
	const setParticipantConnected = (seatId: string, connected: boolean) => {
		if (!state.participants.some((p) => p.seatId === seatId)) return;
		if (connected) {
			if (state.connectedSeatIds.has(seatId)) return;
			state.connectedSeatIds.add(seatId);
			clearGraceTimer(seatId);
			clearRemovalTimer(seatId);
			state.dropWindow = state.dropWindow.filter((drop) => drop.seatId !== seatId);
			const wasDisconnected = state.disconnectedSeatIds.delete(seatId);
			if (wasDisconnected) notifyChange();
			maybeResumeRemovalTimers();
			return;
		}
		if (!state.connectedSeatIds.has(seatId)) return;
		const now = Date.now();
		state.dropWindow = state.dropWindow.filter(
			(drop) => now - drop.at <= state.disconnectGraceMs,
		);
		if (state.dropWindow.length === 0) state.dropWindowBase = state.connectedSeatIds.size;
		state.connectedSeatIds.delete(seatId);
		state.dropWindow.push({ seatId, at: now });
		if (state.dropWindow.length > state.dropWindowBase / 2) pauseRemovalTimers();
		clearRemovalTimer(seatId);
		clearGraceTimer(seatId);
		const graceTimer = setTimeout(() => {
			state.graceTimers.delete(seatId);
			if (state.connectedSeatIds.has(seatId)) return;
			const participant = state.participants.find((p) => p.seatId === seatId);
			if (!participant || state.disconnectedSeatIds.has(seatId)) return;
			state.disconnectedSeatIds.add(seatId);
			notifyChange();
			scheduleRemovalTimer(seatId);
		}, state.disconnectGraceMs);
		state.graceTimers.set(seatId, graceTimer);
	};

	const clearRevealTimer = () => {
		if (state.revealTimer === null) return;
		clearTimeout(state.revealTimer);
		state.revealTimer = null;
	};

	const scheduleRevealTimer = (ms: number, callback: () => void) => {
		clearRevealTimer();
		state.revealTimer = setTimeout(() => {
			state.revealTimer = null;
			callback();
		}, ms);
	};

	const eligibleRevealSeats = (): number[] => {
		const seats: number[] = [];
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			if (state.seatTokens.has(seatNumber)) seats.push(seatNumber);
		}
		return seats;
	};

	const stepReveal = () => {
		clearRevealTimer();
		if (state.reveal?.phase !== "revealing") return;
		const eligible = eligibleRevealSeats();
		const next = eligible.find(
			(seatNumber) => !state.reveal?.revealedSeats.includes(seatNumber),
		);
		if (next === undefined) {
			recordEvent("reveal.tick", { phase: "complete" }, ["all"]);
			notifyChange();
			return;
		}
		const revealedSeats = [...state.reveal.revealedSeats, next];
		const revealPhase =
			revealedSeats.length >= eligible.length ? "complete" : "revealing";
		recordEvent("reveal.tick", { seatNumber: next, phase: revealPhase }, ["all"]);
		notifyChange();
		if (state.reveal && state.reveal.phase === "revealing") {
			scheduleRevealTimer(1000, stepReveal);
		}
	};

	const finishRevealCountdown = () => {
		clearRevealTimer();
		if (state.reveal?.phase !== "countdown") return;
		if (state.timer) {
			recordEvent(
				"timer.cancel",
				{ cancelledBy: "grimoire-reveal" },
				["all"],
			);
		}
		if (state.reveal?.phase !== "countdown") return;
		recordEvent("reveal.tick", { phase: "revealing" }, ["all"]);
		stepReveal();
	};

	const initialReveal = state.reveal as RevealState | null;
	if (initialReveal?.phase === "countdown") {
		scheduleRevealTimer(
			Math.max(0, initialReveal.endsAt - Date.now()),
			finishRevealCountdown,
		);
	} else if (initialReveal?.phase === "revealing") {
		scheduleRevealTimer(1000, stepReveal);
	}

	const findLatestAction = (): PendingUndoAction | null => {
		const reverted = revertedSeqs();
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
	};

	const findParticipant = (seatId: string, role: TokenRole) =>
		state.participants.find((p) => p.seatId === seatId && p.role === role);

	const verifySession = (token: string): Session | null => {
		if (typeof token !== "string" || !token) return null;
		const payload = verifyToken(token, state.signingKey, state.tableId);
		if (!payload) return null;
		const participant = findParticipant(payload.seatId, payload.role);
		if (!participant) return null;
		return { ...participant, tableId: state.tableId };
	};

	const authorize = (token: string, role?: TokenRole) => {
		const session = verifySession(token);
		if (!session) {
			return {
				ok: false as const,
				code: "UNAUTHORIZED" as const,
				message: "Join the table first.",
			};
		}
		if (role && session.role !== role) {
			return {
				ok: false as const,
				code: "FORBIDDEN" as const,
				message: "You cannot do that.",
			};
		}
		const participant = state.participants.find(
			(p) => p.seatId === session.seatId && p.role === session.role,
		);
		if (!participant) {
			return {
				ok: false as const,
				code: "UNAUTHORIZED" as const,
				message: "Join the table first.",
			};
		}
		return { ok: true as const, participant };
	};

	const withClientMessageId = (
		payload: Record<string, unknown>,
		clientMessageId?: string,
	): Record<string, unknown> =>
		clientMessageId ? { ...payload, clientMessageId } : payload;

	const validSeat = (value: unknown): value is number =>
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= state.seatCount;

	const seatHasGameState = (seatNumber: number): boolean =>
		state.seatTokens.has(seatNumber) ||
		(state.seatReminders.get(seatNumber)?.length ?? 0) > 0 ||
		state.actualShrouds.has(seatNumber) ||
		state.publishedShrouds.has(seatNumber) ||
		state.ghostVoteUsed.has(seatNumber) ||
		state.pendingGhostVotes.has(seatNumber) ||
		state.seatAlignments.has(seatNumber) ||
		state.nightCards.some((card) =>
			card.recipientPlayerIds.includes(`seat:${seatNumber}`),
		);

	const occupiedPlayerSeats = (): number[] =>
		state.participants
			.filter(
				(participant) =>
					participant.role === "player" &&
					participant.seatNumber !== null,
			)
			.map((participant) => participant.seatNumber as number)
			.sort((a, b) => a - b);

	const parsePointingEligibleSeats = (raw: unknown): number[] | null => {
		if (!Array.isArray(raw) || raw.length === 0) return null;
		const seated = new Set(occupiedPlayerSeats());
		if (
			!raw.every(
				(value) =>
					typeof value === "number" &&
					Number.isInteger(value) &&
					seated.has(value),
			)
		) {
			return null;
		}
		const unique = new Set(raw as number[]);
		if (unique.size !== raw.length) return null;
		return [...unique].sort((a, b) => a - b);
	};

	const pointingFrozen = (): boolean =>
		Boolean(
			state.pointing?.countdown &&
				Date.now() >= state.pointing.countdown.endsAt,
		);

	const findReminder = (
		reminderId: string,
	): { seatNumber: number; reminder: SeatReminder } | null => {
		for (const [seatNumber, reminders] of state.seatReminders) {
			const reminder = reminders.find(
				(candidate) => candidate.id === reminderId,
			);
			if (reminder) return { seatNumber, reminder };
		}
		return null;
	};

	const commandHandlers: {
		"seat.claim": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ClaimSeatResult;
		"seat.add": (
			participant: Participant,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.remove": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"character.assign": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => AssignCharacterResult;
		"bag.add": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"bag.draw": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.reorder": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.shuffle": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"bluff.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reminder.add": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"reminder.move": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"reminder.remove": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"phase.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.wake": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"recall.gong": () => SeatActionResult;
		"timer.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"timer.cancel": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.cancel": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.halt": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.resume": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.seat": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.all": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"night-card.send": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"night-card.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"night-card.reply": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"shroud.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"alignment.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.unseat": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.kick": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.empty": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		distribute: (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seating.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"character.acknowledge": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.nominator": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.nominee": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.no-nominator": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.majority": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.secret": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.exile": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.close": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.request": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.eligible": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.point": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.withdraw": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.countdown": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.close": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.hand": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.turn-hand": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.speed": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.pause": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.restart": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.mark": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"victory.show": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"victory.hide": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"game.new": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.threshold": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.eligibility": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.correct": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"ghost-votes": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		undo: (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => UndoResult;
	} = {
		"seat.claim": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const seatEmpty = !state.participants.some(
				(p) => p.seatNumber === seatNumber,
			);
			const hasGameState = seatHasGameState(seatNumber);
			const wasSpectator = participant.role === "spectator";
			if (wasSpectator && (!seatEmpty || !hasGameState)) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot do that.",
				};
			}
			const seatlessPlayer =
				participant.role === "player" && participant.seatNumber === null;
			if (
				state.seatingLocked &&
				!((seatlessPlayer || wasSpectator) && seatEmpty && hasGameState)
			) {
				return {
					ok: false,
					code: "SEATING_LOCKED",
					message: "Seating is locked.",
				};
			}
			const taken = state.participants.some(
				(p) =>
					p.role === "player" &&
					p.seatNumber === seatNumber &&
					p.seatId !== participant.seatId,
			);
			if (taken) {
				return {
					ok: false,
					code: "SEAT_TAKEN",
					message: "Someone already took that seat.",
				};
			}
			recordEvent(
				"seat.claim",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						...(wasSpectator ? { roleChanged: true } : {}),
					},
					clientMessageId,
				),
				["all"],
			);
			if (wasSpectator) {
				saveRecord();
				const token = issueToken(
					{ tableId: state.tableId, seatId: participant.seatId, role: participant.role },
					state.signingKey,
				);
				return { ok: true, participant, token };
			}
			return { ok: true, participant };
		},
		"seat.add": (participant, clientMessageId) => {
			if (state.seatCount >= MAX_SEATS) {
				return {
					ok: false,
					code: "MAX_SEATS",
					message: `A table can have at most ${MAX_SEATS} seats.`,
				};
			}
			recordEvent(
				"seat.add",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true, seatCount: state.seatCount };
		},
		"seat.remove": (participant, payload, clientMessageId) => {
			if (state.seatCount <= MIN_SEATS) {
				return {
					ok: false,
					code: "MIN_SEATS",
					message: `A table needs at least ${MIN_SEATS} seats.`,
				};
			}
			const target = (payload.seatNumber as number | undefined) ?? state.seatCount;
			if (
				!Number.isInteger(target) ||
				target < 1 ||
				target > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			recordEvent(
				"seat.remove",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber: target,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true, seatCount: state.seatCount };
		},
		"character.assign": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const officialToken = payload.character as
				| CharacterToken
				| null
				| undefined;
			const shownToken = payload.shownCharacter as
				| CharacterToken
				| null
				| undefined;
			const notify = payload.notify === true;
			if (officialToken === null) {
				recordEvent(
					"character.assign",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumber,
							officialToken: null,
							shownToken: null,
							notify,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			}
			if (!isCharacterToken(officialToken)) {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			if (
				shownToken !== undefined &&
				shownToken !== null &&
				!isCharacterToken(shownToken)
			) {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			const official: CharacterToken = {
				id: officialToken.id,
				name: officialToken.name,
				type: officialToken.type,
			};
			const shown: CharacterToken | undefined = shownToken
				? { id: shownToken.id, name: shownToken.name, type: shownToken.type }
				: undefined;
			recordEvent(
				"character.assign",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						officialToken: official,
						shownToken: shown ?? null,
						notify,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"bag.add": (participant, payload, clientMessageId) => {
			const character = payload.character;
			if (!isCharacterToken(character)) {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			const token: CharacterToken = {
				id: character.id,
				name: character.name,
				type: character.type,
			};
			recordEvent(
				"bag.add",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						character: token,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"bag.draw": (participant, _payload, clientMessageId) => {
			const occupiedSeats = state.participants
				.filter((p) => p.role === "player" && p.seatNumber !== null)
				.map((p) => p.seatNumber as number)
				.sort((a, b) => a - b);
			const shuffled = state.bag.map((token) => ({
				id: token.id,
				name: token.name,
				type: token.type,
			}));
			for (let i = shuffled.length - 1; i > 0; i -= 1) {
				const j = state.bytes(4).readUInt32BE(0) % (i + 1);
				const current = shuffled[i];
				shuffled[i] = shuffled[j];
				shuffled[j] = current;
			}
			if (shuffled.length === 0) return { ok: true };
			const assignments = shuffled
				.slice(0, occupiedSeats.length)
				.map((character, index) => ({
					seatNumber: occupiedSeats[index],
					character,
				}));
			recordEvent(
				"bag.draw",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						assignments,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"seat.reorder": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			const direction = payload.direction;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount ||
				(direction !== "up" && direction !== "down") ||
				(direction === "up" && seatNumber === 1) ||
				(direction === "down" && seatNumber === state.seatCount)
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat cannot move that way.",
				};
			}
			recordEvent(
				"seat.reorder",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						direction,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"seat.shuffle": (participant, _payload, clientMessageId) => {
			const order = Array.from({ length: state.seatCount }, (_, index) => index + 1);
			for (let i = order.length - 1; i > 0; i -= 1) {
				const j = state.bytes(4).readUInt32BE(0) % (i + 1);
				const current = order[i];
				order[i] = order[j];
				order[j] = current;
			}
			recordEvent(
				"seat.shuffle",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						order,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"bluff.set": (participant, payload, clientMessageId) => {
			const slot = payload.slot;
			if (
				typeof slot !== "number" ||
				!Number.isInteger(slot) ||
				slot < 0 ||
				slot > 2
			) {
				return {
					ok: false,
					code: "INVALID_SLOT",
					message: "Choose bluff slot 0, 1 or 2.",
				};
			}
			const raw = payload.character;
			let character: CharacterToken | null;
			if (raw === null) {
				character = null;
			} else if (isCharacterToken(raw)) {
				character = { id: raw.id, name: raw.name, type: raw.type };
			} else {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			recordEvent(
				"bluff.set",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						slot,
						character,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"reminder.add": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const raw = payload.reminder;
			if (
				typeof raw !== "object" ||
				raw === null ||
				Array.isArray(raw)
			) {
				return {
					ok: false,
					code: "INVALID_REMINDER",
					message: "That reminder is not valid.",
				};
			}
			const input = raw as Record<string, unknown>;
			const kind = input.kind;
			const text = input.text;
			if (
				typeof kind !== "string" ||
				!reminderKinds.includes(kind as SeatReminder["kind"]) ||
				typeof text !== "string"
			) {
				return {
					ok: false,
					code: "INVALID_REMINDER",
					message: "That reminder is not valid.",
				};
			}
			const trimmed = text.trim();
			if (
				kind === "custom"
					? trimmed.length < 1 || trimmed.length > 16
					: trimmed.length < 1
			) {
				return {
					ok: false,
					code: "INVALID_REMINDER",
					message: "That reminder is not valid.",
				};
			}
			const effects = input.effects;
			state.reminderCounter += 1;
			const reminder: SeatReminder = {
				id: `rem-${state.reminderCounter}`,
				kind: kind as SeatReminder["kind"],
				text: trimmed,
				...(typeof input.sourceCharacterId === "string" &&
				input.sourceCharacterId.length > 0
					? { sourceCharacterId: input.sourceCharacterId }
					: {}),
				...(typeof effects === "object" &&
				effects !== null &&
				!Array.isArray(effects)
					? { effects: effects as Record<string, unknown> }
					: {}),
			};
			recordEvent(
				"reminder.add",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						reminder,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"reminder.move": (participant, payload, clientMessageId) => {
			const reminderId =
				typeof payload.reminderId === "string" ? payload.reminderId : "";
			const found = findReminder(reminderId);
			if (!found) {
				return {
					ok: false,
					code: "INVALID_REMINDER",
					message: "That reminder does not exist.",
				};
			}
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			recordEvent(
				"reminder.move",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						reminderId,
						seatNumber,
						fromSeat: found.seatNumber,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"reminder.remove": (participant, payload, clientMessageId) => {
			const reminderId =
				typeof payload.reminderId === "string" ? payload.reminderId : "";
			const found = findReminder(reminderId);
			if (!found) {
				return {
					ok: false,
					code: "INVALID_REMINDER",
					message: "That reminder does not exist.",
				};
			}
			recordEvent(
				"reminder.remove",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						reminderId,
						seatNumber: found.seatNumber,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"phase.set": (participant, payload, clientMessageId) => {
			const nextPhase = payload.phase;
			if (nextPhase !== "day" && nextPhase !== "night") {
				return {
					ok: false,
					code: "INVALID_PHASE",
					message: "Choose day or night.",
				};
			}
			recordEvent(
				"phase.set",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						phase: nextPhase,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"seat.wake": (participant, payload, clientMessageId) => {
			const raw = payload.seatNumbers;
			const seated = new Set(
				state.participants
					.filter((p) => p.role === "player" && p.seatNumber !== null)
					.map((p) => p.seatNumber as number),
			);
			if (
				!Array.isArray(raw) ||
				raw.length === 0 ||
				!raw.every(
					(value) =>
						typeof value === "number" &&
						Number.isInteger(value) &&
						value >= 1 &&
						value <= state.seatCount &&
						seated.has(value),
				)
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "Choose one or more seated players to wake.",
				};
			}
			recordEvent(
				"seat.wake",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumbers: raw,
					},
					clientMessageId,
				),
				["storyteller", "grimoire-access-spectators"],
			);
			return { ok: true };
		},
		"recall.gong": () => ({ ok: true }),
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
		"reveal.start": (participant, payload, clientMessageId) => {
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
			if (state.reveal?.phase !== "countdown") {
				return {
					ok: false,
					code: "INVALID_TIMER",
					message: "There is no countdown to cancel.",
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
			if (state.reveal?.phase !== "revealing" && state.reveal?.phase !== "halted") {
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
		"night-card.send": (participant, payload, clientMessageId) => {
			const rawNames = payload.recipientNames;
			if (
				!Array.isArray(rawNames) ||
				rawNames.length === 0 ||
				!rawNames.every((entry) => typeof entry === "string")
			) {
				return {
					ok: false,
					code: "INVALID_RECIPIENT",
					message: "Choose one or more seated players.",
				};
			}
			const recipients: Participant[] = [];
			for (const recipientName of rawNames as string[]) {
				const recipient = state.participants.find(
					(p) =>
						p.role === "player" &&
						p.seatNumber !== null &&
						p.name === recipientName,
				);
				if (!recipient) {
					return {
						ok: false,
						code: "INVALID_RECIPIENT",
						message: "Choose one or more seated players.",
					};
				}
				if (!recipients.some((p) => p.seatId === recipient.seatId)) {
					recipients.push(recipient);
				}
			}
			const rawMessage = payload.message;
			if (
				!Array.isArray(rawMessage) ||
				rawMessage.length === 0 ||
				!rawMessage.every(
					(item) =>
						typeof item === "object" &&
						item !== null &&
						!Array.isArray(item),
				)
			) {
				return {
					ok: false,
					code: "INVALID_MESSAGE",
					message: "Write a message to send.",
				};
			}
			const answerShape = parseAnswerShape(payload.answerShape);
			if (!answerShape.ok) {
				return {
					ok: false,
					code: "INVALID_MESSAGE",
					message: "Write a message to send.",
				};
			}
			const recipientPlayerIds = recipients.map((p) => p.seatId);
			recordEvent(
				"night-card.send",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						recipientPlayerIds,
						message: rawMessage,
						nightNumber: state.nightNumber,
						...(answerShape.shape
							? { answerShape: answerShape.shape }
							: {}),
					},
					clientMessageId,
				),
				["storyteller", "grimoire-access-spectators", ...recipientPlayerIds],
			);
			return { ok: true };
		},
		"night-card.open": (participant, payload, clientMessageId) => {
			const rawIds = payload.cardIds;
			if (!Array.isArray(rawIds) || rawIds.length === 0) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot do that.",
				};
			}
			const newlyOpened: string[] = [];
			for (const rawId of rawIds) {
				const cardId = typeof rawId === "string" ? rawId : "";
				const card = state.nightCards.find((candidate) => candidate.id === cardId);
				if (!card?.recipientPlayerIds.includes(participant.seatId)) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot do that.",
					};
				}
				if (
					!(card.openedBy ?? []).includes(participant.seatId) &&
					!newlyOpened.includes(card.id)
				) {
					newlyOpened.push(card.id);
				}
			}
			if (newlyOpened.length === 0) return { ok: true };
			recordEvent(
				"night-card.open",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						cardIds: newlyOpened,
					},
					clientMessageId,
				),
				["storyteller", "grimoire-access-spectators", participant.seatId],
			);
			return { ok: true };
		},
		"night-card.reply": (participant, payload, clientMessageId) => {
			const cardId =
				typeof payload.cardId === "string" ? payload.cardId : "";
			const card = state.nightCards.find((candidate) => candidate.id === cardId);
			if (!card?.recipientPlayerIds.includes(participant.seatId)) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot do that.",
				};
			}
			const rawMessage = payload.message;
			const replyIcons = new Set(["got-it", "yes", "no"]);
			const seatedPlayerNames = new Set(
				state.participants
					.filter((p) => p.role === "player" && p.seatNumber !== null)
					.map((p) => p.name),
			);
			const invalidAnswer = () =>
				({
					ok: false,
					code: "INVALID_ANSWER",
					message: "That reply is not valid.",
				}) as const;
			if (!Array.isArray(rawMessage) || rawMessage.length === 0) {
				return invalidAnswer();
			}
			let playerPicks = 0;
			for (const item of rawMessage) {
				if (
					typeof item !== "object" ||
					item === null ||
					Array.isArray(item)
				) {
					return invalidAnswer();
				}
				const chip = item as Record<string, unknown>;
				if (chip.kind === "icon") {
					if (
						typeof chip.icon !== "string" ||
						!replyIcons.has(chip.icon)
					) {
						return invalidAnswer();
					}
				} else if (chip.kind === "player") {
					if (
						typeof chip.name !== "string" ||
						!seatedPlayerNames.has(chip.name)
					) {
						return invalidAnswer();
					}
					if (
						card.answerShape?.notYourself === true &&
						chip.name === participant.name
					) {
						return invalidAnswer();
					}
					playerPicks += 1;
				} else if (chip.kind === "character") {
					if (
						typeof chip.name !== "string" ||
						chip.name.trim().length === 0
					) {
						return invalidAnswer();
					}
				} else if (chip.kind === "text") {
					if (
						typeof chip.text !== "string" ||
						chip.text.trim().length === 0
					) {
						return invalidAnswer();
					}
				} else {
					return invalidAnswer();
				}
			}
			if (
				card.answerShape?.pickCount !== undefined &&
				playerPicks !== card.answerShape.pickCount
			) {
				return invalidAnswer();
			}
			recordEvent(
				"night-card.reply",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						cardId: card.id,
						message: rawMessage,
					},
					clientMessageId,
				),
				["storyteller", "grimoire-access-spectators", participant.seatId],
			);
			return { ok: true };
		},
		"shroud.set": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			if (typeof payload.shrouded !== "boolean") {
				return {
					ok: false,
					code: "INVALID_SHROUD",
					message: "Shroud state is not valid.",
				};
			}
			const publish = payload.publish === true;
			recordEvent(
				"shroud.set",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						shrouded: payload.shrouded,
						...(publish ? { publish: true } : {}),
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"alignment.set": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const alignment = payload.alignment;
			if (
				alignment !== null &&
				alignment !== "good" &&
				alignment !== "evil"
			) {
				return {
					ok: false,
					code: "INVALID_ALIGNMENT",
					message: "Alignment must be good, evil or cleared.",
				};
			}
			const notify = payload.notify === true;
			recordEvent(
				"alignment.set",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						alignment,
						notify,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"seat.unseat": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			recordEvent(
				"seat.unseat",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		"seat.kick": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const targetIndex = state.participants.findIndex(
				(p) => p.seatNumber === seatNumber,
			);
			const target = targetIndex >= 0 ? state.participants[targetIndex] : null;
			if (!target) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat is empty.",
				};
			}
			recordEvent(
				"seat.kick",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
						targetSeatId: target.seatId,
						targetName: target.name,
						...(target.pronouns ? { targetPronouns: target.pronouns } : {}),
						targetRole: target.role,
						targetSeatNumber: target.seatNumber,
						targetIndex,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			saveRecord();
			return { ok: true };
		},
		"seat.empty": (participant, payload, clientMessageId) => {
			const seatNumber = payload.seatNumber as number;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > state.seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			recordEvent(
				"seat.empty",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			return { ok: true };
		},
		distribute: (participant, _payload, clientMessageId) => {
			recordEvent(
				"distribute",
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
		"seating.set": (participant, payload, clientMessageId) => {
			if (typeof payload.locked !== "boolean") {
				return {
					ok: false,
					code: "INVALID_SEATING",
					message: "Seating lock must be true or false.",
				};
			}
			recordEvent(
				"seating.set",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						locked: payload.locked,
					},
					clientMessageId,
				),
				["all"],
			);
			return { ok: true };
		},
		"character.acknowledge": (participant, _payload, clientMessageId) => {
			const seatNumber = participant.seatNumber;
			if (
				!state.distributed ||
				seatNumber === null ||
				!state.seatTokens.has(seatNumber)
			) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "There is nothing to acknowledge.",
				};
			}
			recordEvent(
				"character.acknowledge",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						seatNumber,
					},
					clientMessageId,
				),
				["storyteller", participant.seatId],
			);
			return { ok: true };
		},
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
			recordEvent(
				"nomination.start",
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
		"nomination.request": (participant, payload, clientMessageId) => {
			if (state.reveal && state.reveal.phase !== "countdown") {
				return {
					ok: false,
					code: "NOMINATION_LOCKED",
					message: "The grimoire is being revealed.",
				};
			}
			const nomineeSeat = payload.nomineeSeat;
			const nominatorSeat = participant.seatNumber;
			if (
				nominatorSeat === null ||
				!validSeat(nominatorSeat) ||
				!validSeat(nomineeSeat)
			) {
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
			let durationSeconds = 3;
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
		"nomination.hand": (participant, payload, clientMessageId) => {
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
			const vote = state.nomination.votes[seatNumber];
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
		"victory.show": (participant, payload, clientMessageId) => {
			const winner = payload.winner;
			if (winner !== "good" && winner !== "evil") {
				return {
					ok: false,
					code: "INVALID_VICTORY",
					message: "Choose good or evil.",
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
		"game.new": (_participant, payload, _clientMessageId) => {
			if (
				payload.packId !== undefined &&
				payload.packId !== state.packInfo.packId
			) {
				return {
					ok: false,
					code: "UNKNOWN_PACK",
					message: "That pack is not installed.",
				};
			}
			const oldGameId = state.gameId;
			if (state.dataDir !== undefined) {
				const replayDir = join(state.dataDir, "replays");
				mkdirSync(replayDir, { recursive: true });
				writeFileSync(
					join(replayDir, `${oldGameId}.json.gz`),
					gzipSync(JSON.stringify({ gameId: oldGameId, events: state.eventLog })),
				);
			}
			state.gameId = state.bytes(9).toString("base64url");
			if (typeof payload.scriptName === "string") {
				const trimmed = payload.scriptName.trim();
				if (trimmed.length > 0) state.scriptName = trimmed;
			}
			state.eventLog = [];
			state.baseSeatCount = state.seatCount;
			state.baseParticipantSeats = new Map(
				state.participants
					.filter((item) => item.seatNumber !== null)
					.map((item) => [item.seatId, item.seatNumber as number]),
			);
			rebuildFromLog();
			saveRecord();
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
		undo: (participant, payload, clientMessageId) => {
			const expectedSeq = payload.seq as number;
			const latest = findLatestAction();
			if (!latest) {
				return {
					ok: false,
					code: "NOTHING_TO_UNDO",
					message: "There is nothing to undo.",
				};
			}
			if (latest.seq !== expectedSeq) {
				return {
					ok: false,
					code: "UNDO_CONFLICT",
					message: "That action is no longer the latest.",
				};
			}
			if (latest.type === "seat.kick") {
				const kickEvent = state.eventLog.find(
					(event) => event.seq === expectedSeq,
				);
				const targetName =
					kickEvent && typeof kickEvent.payload.targetName === "string"
						? kickEvent.payload.targetName
						: "";
				if (
					targetName &&
					state.participants.some(
						(p) => p.name.toLowerCase() === targetName.toLowerCase(),
					)
				) {
					return {
						ok: false,
						code: "UNDO_CONFLICT",
						message: "That name is already at this table.",
					};
				}
			}
			recordEvent(
				"undo",
				withClientMessageId(
					{
						actorSeatId: participant.seatId,
						actorName: participant.name,
						revertsSeq: expectedSeq,
					},
					clientMessageId,
				),
				["storyteller"],
			);
			saveRecord();
			return { ok: true };
		},
	};

	for (const event of state.eventLog) {
		const clientMessageId = event.payload.clientMessageId;
		const actorSeatId = event.payload.actorSeatId;
		if (
			typeof clientMessageId !== "string" ||
			typeof actorSeatId !== "string"
		) {
			continue;
		}
		let result: AppliedCommand = { ok: true };
		if (event.type === "seat.claim") {
			result = {
				ok: true,
				participant: {
					seatId: actorSeatId,
					name:
						typeof event.payload.actorName === "string"
							? event.payload.actorName
							: "",
					role: "player",
					seatNumber:
						typeof event.payload.seatNumber === "number"
							? event.payload.seatNumber
							: null,
				},
			};
		}
		state.appliedCommands.set(`${actorSeatId}:${clientMessageId}`, result);
	}

	const snapshotAppliedCommand = (result: AppliedCommand): AppliedCommand =>
		result.participant
			? { ...result, participant: { ...result.participant } }
			: { ...result };

	const areAdjacent = (left: number, right: number): boolean =>
		Math.abs(left - right) === 1 ||
		(left === 1 && right === state.seatCount) ||
		(right === 1 && left === state.seatCount);

	const recordTextMessage = (
		kind: TextMessageKind,
		from: Participant,
		text: string,
		to?: Participant,
	): void => {
		const payload: Record<string, unknown> = {
			kind,
			fromSeatId: from.seatId,
			fromName: from.name,
			fromRole: from.role,
			text,
		};
		if (to) {
			payload.toSeatId = to.seatId;
			payload.toName = to.name;
			payload.toRole = to.role;
		}
		if (kind === "thread" && to) {
			const player = from.role === "player" ? from : to;
			const storyteller = from.role === "storyteller" ? from : to;
			payload.playerSeatId = player.seatId;
			payload.playerName = player.name;
			payload.storytellerSeatId = storyteller.seatId;
			payload.storytellerName = storyteller.name;
		}
		const audience =
			kind === "public"
				? ["all"]
				: kind === "spectators"
					? ["storyteller", "spectator"]
					: kind === "whisper"
						? ["storyteller", from.seatId, ...(to ? [to.seatId] : [])]
						: ["storyteller", from.seatId, ...(to ? [to.seatId] : [])];
		recordEvent("text.message", payload, audience);
	};

	const sendText = (
		token: string,
		request: SendTextRequest,
	): SendTextResult => {
		const auth = authorize(token);
		if (!auth.ok) return auth;
		const participant = auth.participant;
		const text = typeof request.text === "string" ? request.text : "";
		if (text.trim().length === 0) {
			return {
				ok: false,
				code: "INVALID_MESSAGE",
				message: "Write a message to send.",
			};
		}
		if (text.length > 2000) {
			return {
				ok: false,
				code: "INVALID_MESSAGE",
				message: "That message is too long.",
			};
		}
		if (request.channel === "public") {
			if (participant.role === "spectator") {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "Spectators cannot write in Public.",
				};
			}
			recordTextMessage("public", participant, text);
			return { ok: true };
		}
		if (request.channel === "spectators") {
			if (participant.role === "player") {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot see Spectators chat.",
				};
			}
			recordTextMessage("spectators", participant, text);
			return { ok: true };
		}
		const toName = typeof request.to === "string" ? request.to.trim() : "";
		if (!toName) {
			return {
				ok: false,
				code: "INVALID_RECIPIENT",
				message: "Choose someone to message.",
			};
		}
		const lowered = toName.toLowerCase();
		const target = state.participants.find(
			(candidate) => candidate.name.toLowerCase() === lowered,
		);
		if (!target || target.seatId === participant.seatId) {
			return {
				ok: false,
				code: "INVALID_RECIPIENT",
				message: "That person is not at the table.",
			};
		}
		if (participant.role === "player" && target.role === "player") {
			if (
				participant.seatNumber === null ||
				target.seatNumber === null ||
				!areAdjacent(participant.seatNumber, target.seatNumber)
			) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "Whispers go only between neighbouring seats.",
				};
			}
			recordTextMessage("whisper", participant, text, target);
			return {
				ok: true,
				envelope: {
					from: participant.name,
					to: target.name,
					senderSeatId: participant.seatId,
					recipientSeatId: target.seatId,
					size: text.length,
				},
			};
		}
		if (
			(participant.role === "player" && target.role === "storyteller") ||
			(participant.role === "storyteller" && target.role === "player")
		) {
			recordTextMessage("thread", participant, text, target);
			return { ok: true };
		}
		return {
			ok: false,
			code: "FORBIDDEN",
			message: "You cannot message that person.",
		};
	};

	const textFor = (token: string): TextView | null => {
		const session = verifySession(token);
		if (!session) return null;
		const participant = state.participants.find(
			(p) => p.seatId === session.seatId && p.role === session.role,
		);
		if (!participant) return null;
		const tabs: string[] = ["Public"];
		if (participant.role === "player") {
			if (participant.seatNumber !== null) {
				const left =
					participant.seatNumber === 1
						? state.seatCount
						: participant.seatNumber - 1;
				const right =
					participant.seatNumber === state.seatCount
						? 1
						: participant.seatNumber + 1;
				const adjacent = state.participants
					.filter(
						(p) =>
							p.role === "player" &&
							p.seatId !== participant.seatId &&
							p.seatNumber !== null &&
							(p.seatNumber === left || p.seatNumber === right),
					)
					.sort((a, b) => (a.seatNumber ?? 0) - (b.seatNumber ?? 0));
				for (const neighbour of adjacent) tabs.push(neighbour.name);
			}
			const seen = new Set<string>();
			for (const event of state.eventLog) {
				if (
					event.type !== "text.message" ||
					event.payload.kind !== "thread" ||
					event.payload.playerSeatId !== participant.seatId
				) {
					continue;
				}
				const storytellerName = String(event.payload.storytellerName ?? "");
				if (storytellerName && !seen.has(storytellerName)) {
					seen.add(storytellerName);
					tabs.push(storytellerName);
				}
			}
		} else if (participant.role === "storyteller") {
			tabs.push("Whispers", "Spectators");
			const seen = new Set<string>();
			for (const event of state.eventLog) {
				if (
					event.type !== "text.message" ||
					event.payload.kind !== "thread" ||
					event.payload.storytellerSeatId !== participant.seatId
				) {
					continue;
				}
				const playerName = String(event.payload.playerName ?? "");
				if (playerName && !seen.has(playerName)) {
					seen.add(playerName);
					tabs.push(playerName);
				}
			}
		} else {
			tabs.push("Spectators");
		}
		const messages: TextMessageView[] = [];
		for (const event of state.eventLog) {
			if (event.type !== "text.message") continue;
			const payload = event.payload;
			const rawKind = payload.kind;
			if (
				rawKind !== "public" &&
				rawKind !== "spectators" &&
				rawKind !== "whisper" &&
				rawKind !== "thread"
			) {
				continue;
			}
			const kind: TextMessageKind = rawKind;
			const from = String(payload.fromName ?? "");
			const to = String(payload.toName ?? "");
			const text = String(payload.text ?? "");
			const base = {
				id: `text-${event.seq}`,
				kind,
				from,
				text,
				timestamp: event.timestamp,
			};
			if (kind === "public") {
				messages.push({ ...base, tab: "Public" });
				continue;
			}
			if (kind === "spectators") {
				if (
					participant.role === "spectator" ||
					participant.role === "storyteller"
				) {
					messages.push({ ...base, tab: "Spectators" });
				}
				continue;
			}
			if (kind === "whisper") {
				if (participant.role === "storyteller") {
					messages.push({ ...base, tab: "Whispers", to });
				} else if (
					participant.role === "player" &&
					(participant.seatId === payload.fromSeatId ||
						participant.seatId === payload.toSeatId)
				) {
					const otherName =
						participant.seatId === payload.fromSeatId ? to : from;
					messages.push({ ...base, tab: otherName, to });
				}
				continue;
			}
			if (
				participant.seatId === payload.playerSeatId
			) {
				messages.push({
					...base,
					tab: String(payload.storytellerName ?? ""),
					to,
				});
			} else if (
				participant.seatId === payload.storytellerSeatId
			) {
				messages.push({
					...base,
					tab: String(payload.playerName ?? ""),
					to,
				});
			}
		}
		return { tabs, messages };
	};

	return {
		tableId: state.tableId,
		get gameId() {
			return state.gameId;
		},
		name: state.name,
		get scriptName() {
			return state.scriptName;
		},
		hostToken: state.hostToken,
		packId: state.packInfo.packId,
		manifestHash: state.packInfo.manifestHash,
		join(joinOptions) {
			const trimmedName = joinOptions.name.trim();
			if (!trimmedName) {
				return {
					ok: false,
					code: "INVALID_NAME",
					message: "Enter a display name.",
				};
			}
			if (!isRole(joinOptions.role)) {
				return {
					ok: false,
					code: "INVALID_ROLE",
					message: "Unknown role.",
				};
			}
			if (joinOptions.role === "storyteller") {
				if (
					typeof joinOptions.hostToken !== "string" ||
					!sameSecret(joinOptions.hostToken, state.hostToken)
				) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "Only the host can join as storyteller.",
					};
				}
			}
			const lowered = trimmedName.toLowerCase();
			const kickedAt = state.kickedUntil.get(lowered);
			if (kickedAt !== undefined && Date.now() < kickedAt + 600000) {
				return {
					ok: false,
					code: "KICKED",
					message: `${trimmedName} was removed from this table. Try again later.`,
				};
			}
			if (state.participants.some((p) => p.name.toLowerCase() === lowered)) {
				return {
					ok: false,
					code: "NAME_TAKEN",
					message: `${trimmedName} is already at this table. Pick another name.`,
				};
			}
			const pronouns = joinOptions.pronouns?.trim() || undefined;
			const participant: Participant = {
				seatId: state.bytes(12).toString("base64url"),
				name: trimmedName,
				...(pronouns ? { pronouns } : {}),
				role: joinOptions.role,
				seatNumber: null,
			};
			state.participants.push(participant);
			saveRecord();
			const token = issueToken(
				{ tableId: state.tableId, seatId: participant.seatId, role: participant.role },
				state.signingKey,
			);
			return { ok: true, token, participant };
		},
		command(token, request) {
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
			if (
				auth.participant.role !== descriptor.role &&
				!(
					descriptor.type === "seat.claim" &&
					auth.participant.role === "spectator"
				)
			) {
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
		},
		claimSeat(token, seatNumber) {
			const auth = authorize(token, "player");
			if (!auth.ok) return auth;
			return commandHandlers["seat.claim"](auth.participant, { seatNumber });
		},
		addSeat(token) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers["seat.add"](auth.participant);
		},
		removeSeat(token, seatNumber) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers["seat.remove"](auth.participant, { seatNumber });
		},
		assignCharacter(token, seatNumber, officialToken, shownToken) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers["character.assign"](auth.participant, {
				seatNumber,
				character: officialToken,
				shownCharacter: shownToken,
			});
		},
		pendingUndo(token) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return { ok: true, action: findLatestAction() };
		},
		undo(token, expectedSeq) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers.undo(auth.participant, { seq: expectedSeq });
		},
		verifySession,
		viewFor(token) {
			const session = verifySession(token);
			if (!session) return null;
			const seatShrouds = new Map<
				number,
				{ shrouded: boolean; published: boolean }
			>();
			for (const seatNumber of state.actualShrouds.keys()) {
				seatShrouds.set(seatNumber, {
					shrouded: true,
					published: state.publishedShrouds.has(seatNumber),
				});
			}
			for (const seatNumber of state.publishedShrouds.keys()) {
				if (!seatShrouds.has(seatNumber)) {
					seatShrouds.set(seatNumber, {
						shrouded: false,
						published: true,
					});
				}
			}
			const visibleGhostVotes = new Map(state.ghostVoteUsed);
			for (const seatNumber of state.pendingGhostVotes.keys()) {
				visibleGhostVotes.delete(seatNumber);
			}
			const fullState: FullTableState = {
				tableId: state.tableId,
				gameId: state.gameId,
				name: state.name,
				scriptName: state.scriptName,
				seatCount: state.seatCount,
				participants: state.participants.map((p) => ({
					...p,
					...(state.disconnectedSeatIds.has(p.seatId)
						? { disconnected: true }
						: {}),
				})),
				seatTokens: state.seatTokens,
				seatReminders: state.seatReminders,
				phase: state.phase,
				gameStarted: state.gameStarted,
				locked: state.locked,
				grimoireAccess: state.grimoireAccess,
				seatShrouds,
				ghostVoteUsed: visibleGhostVotes,
				seatAlignments: state.seatAlignments,
				setup: { bag: state.bag, bluffs: state.bluffs },
				distributed: state.distributed,
				seatingLocked: state.seatingLocked,
				seatAcknowledgements: state.seatAcknowledgements,
				seatNotices: state.seatNotices,
				awakeSeats: state.awakeSeats,
				lastWokenSeat: state.lastWokenSeat,
				nightNumber: state.nightNumber,
				nightCards: state.nightCards,
				votingSpeed: state.votingSpeed,
				...(state.nomination ? { nomination: state.nomination } : {}),
				...(state.nominationRequests.length > 0 ? { nominationRequests: state.nominationRequests } : {}),
				...(state.dayNominations.length > 0 ? { dayNominations: state.dayNominations } : {}),
				...(state.dayHighest ? { dayHighest: state.dayHighest } : {}),
				...(state.timer ? { timer: projectTimer(state.timer, Date.now()) } : {}),
				...(state.pointing
					? { pointing: projectPointing(state.pointing, Date.now()) }
					: {}),
				...(state.victory ? { victory: state.victory } : {}),
				...(state.reveal ? { reveal: { ...state.reveal, revealedSeats: [...state.reveal.revealedSeats] } } : {}),
			};
			const view = projectTableView(fullState, {
				role: session.role,
				seatId: session.seatId,
				seatNumber: session.seatNumber,
			});
			for (const seat of view.seats) {
				const occupied = view.participants.some(
					(p) => p.role === "player" && p.seatNumber === seat.seatNumber,
				);
				if (
					session.role !== "storyteller" &&
					!occupied &&
					seatHasGameState(seat.seatNumber)
				) {
					seat.claimable = true;
				}
			}
			return view;
		},
		textFor,
		sendText,
		setTimerHold(held) {
			if (held === state.timerHeld) return;
			recordEvent("timer.hold", { held }, ["all"]);
		},
		stopTimers(cancelledBy = "grimoire-reveal") {
			if (!state.timer) return;
			recordEvent("timer.cancel", { cancelledBy }, ["all"]);
		},
		setParticipantConnected(seatId, connected) {
			setParticipantConnected(seatId, connected);
		},
		setTunnelsUp(up) {
			state.tunnelsUp = up;
			if (up) maybeResumeRemovalTimers();
			else pauseRemovalTimers();
		},
		onChange(listener) {
			state.changeListeners.add(listener);
			return () => state.changeListeners.delete(listener);
		},
		publicState() {
			return {
				tableId: state.tableId,
				name: state.name,
				scriptName: state.scriptName,
				storytellerName:
					state.participants.find((p) => p.role === "storyteller")?.name ?? null,
				seatCount: state.seatCount,
				locked: state.locked,
				seatingLocked: state.seatingLocked,
				participants: state.participants
					.filter((p) => p.role !== "spectator")
					.map((p) => ({
						name: p.name,
						...(p.pronouns ? { pronouns: p.pronouns } : {}),
						role: p.role,
						seatNumber: p.seatNumber,
						...(state.disconnectedSeatIds.has(p.seatId)
							? { disconnected: true }
							: {}),
					})),
			};
		},
		setChangeListener(listener) {
			state.changeListener = listener;
		},
		close() {
			clearVoteTimer();
			state.changeListener = null;
			clearRevealTimer();
			for (const seatId of [...state.graceTimers.keys()]) clearGraceTimer(seatId);
			for (const seatId of [...state.removalTimers.keys()]) clearRemovalTimer(seatId);
			state.changeListeners.clear();
			state.store.close();
		},
	};
}
