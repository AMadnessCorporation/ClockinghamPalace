export type PermissionActor = {
	role: "storyteller" | "player" | "spectator";
	seatNumber: number | null;
};

export type PermissionAction =
	| "seat.claim"
	| "seat.leave"
	| "seat.unseat"
	| "seat.kick"
	| "seat.empty"
	| "distribute"
	| "script.set"
	| "night-card.send"
	| "night-card.open"
	| "night-card.reply"
	| "nomination.request"
	| "nomination.open"
	| "nomination.hand"
	| "pointing.open"
	| "pointing.point"
	| "pointing.withdraw"
	| "pointing.close"
	| "chat.request"
	| "chat.accept"
	| "chat.join"
	| "chat.leave"
	| "room.enter"
	| "room.leave";

export type PermissionTarget = {
	seatNumber?: number;
	person?: string;
	cardId?: string;
	room?: string;
	/** For a hand: false when the hand is coming down (a spent ghost vote stops only a hand going up). */
	raising?: boolean;
};

export type PermissionState = {
	phase?: string;
	seatCount?: number;
	seatingLocked?: boolean;
	gameStarted?: boolean;
	distributed?: boolean;
	participants: Array<{
		name?: string;
		role: string;
		seatNumber: number | null;
	}>;
	seats?: Array<{
		seatNumber: number;
		claimable?: boolean;
		ghostVoteUsed?: boolean;
	}>;
	pointing?: {
		eligibleSeats: number[];
		countdown?: { status: "running" | "frozen" };
	};
	nomination?: {
		locked: boolean;
		complete?: boolean;
		exile?: boolean;
		ineligibleSeats?: number[];
		votes?: Record<number, { raised: boolean; counted: boolean }>;
	};
	nightCards?: Array<{ id: string }>;
	reveal?: { phase: string };
};

export type PermissionCode =
	| "FORBIDDEN"
	| "SEATING_LOCKED"
	| "SEAT_TAKEN"
	| "NOT_YOUR_SEAT"
	| "INVALID_PHASE"
	| "NOMINATION_LOCKED"
	| "VOTE_LOCKED"
	| "VOTE_NOT_STARTED"
	| "GHOST_VOTE_USED"
	| "NO_POINTING"
	| "POINTING_LOCKED";

export type Permission = { ok: true } | { ok: false; code: PermissionCode; message: string };

const OK: Permission = { ok: true };
const NO: Permission = {
	ok: false,
	code: "FORBIDDEN",
	message: "You cannot do that.",
};

function refuse(code: PermissionCode, message: string): Permission {
	return { ok: false, code, message };
}

function playerSide(actor: PermissionActor): boolean {
	return actor.role !== "storyteller";
}

function findPerson(state: PermissionState, name: string | undefined) {
	return state.participants.find(
		(participant) => participant.name !== undefined && participant.name === name,
	);
}

export function can(
	actor: PermissionActor,
	action: PermissionAction,
	state: PermissionState,
	target?: PermissionTarget,
): Permission {
	switch (action) {
		case "seat.unseat":
		case "seat.kick":
		case "seat.empty":
		case "distribute":
		case "night-card.send":
		case "pointing.open":
		case "pointing.close":
		case "chat.join":
			return actor.role === "storyteller" ? OK : NO;
		case "script.set":
			if (actor.role !== "storyteller") return NO;
			if (state.distributed === true) {
				return refuse(
					"INVALID_PHASE",
					"The script cannot be changed after you Distribute characters.",
				);
			}
			return OK;
		case "nomination.open":
			if (actor.role !== "storyteller") return NO;
			if (state.reveal && state.reveal.phase !== "countdown") {
				return refuse("NOMINATION_LOCKED", "The grimoire is being revealed.");
			}
			if (state.nomination?.locked && state.nomination.complete !== true) {
				return refuse("NOMINATION_LOCKED", "Countdown has started.");
			}
			return OK;
		case "seat.claim": {
			if (!playerSide(actor)) return NO;
			const seatNumber = target?.seatNumber;
			const occupied = state.participants.some(
				(participant) =>
					participant.role === "player" &&
					participant.seatNumber === seatNumber &&
					!(actor.role === "player" && actor.seatNumber === seatNumber),
			);
			const seat = state.seats?.find((entry) => entry.seatNumber === seatNumber);
			const claimable = seat?.claimable === true;
			if (
				state.seatingLocked === true &&
				!(actor.seatNumber === null && !occupied && claimable)
			) {
				return refuse("SEATING_LOCKED", "Seating is locked.");
			}
			if (occupied) return refuse("SEAT_TAKEN", "Someone already took that seat.");
			return OK;
		}
		case "seat.leave":
			if (!playerSide(actor)) return NO;
			if (actor.seatNumber !== target?.seatNumber) {
				return refuse("NOT_YOUR_SEAT", "You can only leave your own seat.");
			}
			if (state.gameStarted === true || state.distributed === true) {
				return refuse(
					"INVALID_PHASE",
					"You cannot leave your seat once the game has started.",
				);
			}
			return OK;
		case "nomination.request":
			if (!playerSide(actor)) return NO;
			if (state.phase === "night") {
				return refuse(
					"NOMINATION_LOCKED",
					"Nominations only happen during the day.",
				);
			}
			if (actor.seatNumber === null) return NO;
			if (state.reveal && state.reveal.phase !== "countdown") {
				return refuse("NOMINATION_LOCKED", "The grimoire is being revealed.");
			}
			return OK;
		case "nomination.hand": {
			if (!playerSide(actor)) return NO;
			const seatNumber = actor.seatNumber;
			if (seatNumber === null) return NO;
			const nomination = state.nomination;
			if (!nomination) return OK;
			const locked = nomination.locked && Boolean(nomination.votes);
			if (!locked && nomination.complete === true) {
				return refuse("VOTE_LOCKED", "Your hand is locked.");
			}
			if (nomination.ineligibleSeats?.includes(seatNumber)) {
				return refuse("FORBIDDEN", "You cannot vote in this nomination.");
			}
			const seat = state.seats?.find((entry) => entry.seatNumber === seatNumber);
			if (
				target?.raising !== false &&
				nomination.exile !== true &&
				seat?.ghostVoteUsed === true
			) {
				return refuse("GHOST_VOTE_USED", "Your ghost vote has been used.");
			}
			if (locked) {
				const vote = nomination.votes?.[seatNumber];
				if (!vote) {
					return refuse("VOTE_NOT_STARTED", "The vote has not started.");
				}
				if (vote.counted === true) {
					return refuse("VOTE_LOCKED", "Your hand is locked.");
				}
			}
			return OK;
		}
		case "pointing.point":
		case "pointing.withdraw":
			if (!playerSide(actor)) return NO;
			if (actor.seatNumber === null) {
				return refuse("FORBIDDEN", "You cannot point right now.");
			}
			if (!state.pointing) return refuse("NO_POINTING", "Pointing is not open.");
			if (state.pointing.countdown?.status === "frozen") {
				return refuse("POINTING_LOCKED", "Choices are frozen.");
			}
			if (!state.pointing.eligibleSeats.includes(actor.seatNumber)) {
				return refuse("FORBIDDEN", "You cannot point right now.");
			}
			return OK;
		case "night-card.open":
		case "night-card.reply":
			if (!playerSide(actor)) return NO;
			if (!(state.nightCards ?? []).some((card) => card.id === target?.cardId)) {
				return NO;
			}
			return OK;
		case "chat.request": {
			if (actor.role === "spectator") return NO;
			const targetPerson = findPerson(state, target?.person);
			if (!targetPerson || targetPerson.role === "spectator") return NO;
			if (
				state.phase === "night" &&
				actor.role === "player" &&
				targetPerson.role === "player"
			) {
				return refuse(
					"FORBIDDEN",
					"Players cannot request private conversations at night.",
				);
			}
			return OK;
		}
		case "chat.accept":
			if (
				state.phase === "night" &&
				actor.role === "player" &&
				actor.seatNumber !== null &&
				findPerson(state, target?.person)?.role === "player"
			) {
				return refuse(
					"FORBIDDEN",
					"Players cannot accept private conversations at night.",
				);
			}
			return OK;
		case "room.enter":
			if (
				state.phase === "night" &&
				actor.role !== "storyteller" &&
				target?.room !== "square"
			) {
				return refuse("FORBIDDEN", "Players cannot enter rooms at night.");
			}
			return OK;
		case "chat.leave":
		case "room.leave":
			return OK;
	}
}
