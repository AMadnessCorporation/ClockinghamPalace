import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	can,
	type PermissionAction,
	type PermissionTarget,
} from "../packages/engine/src/permissions.js";
import { createConversations } from "../packages/host/src/conversations.js";
import { createTable } from "../packages/host/src/index.js";
import type { Participant } from "../packages/host/src/types.js";

// R2: one table of who may do which table action, in each table state.
// The first half asks the host itself and records what it does today;
// the second half asks the engine's can() with the same rows and the actor's own view.

/** "ok", or a refusal code and message. */
type Answer = "ok" | readonly [code: string, message: string];
/** Who acts: the storyteller, a seated player, another seated player, a player without a seat. */
type Person = "storyteller" | "player" | "other" | "unseated";
const PEOPLE: Person[] = ["storyteller", "player", "other", "unseated"];

const NOT_YOURS: Answer = ["NOT_YOUR_SEAT", "You can only leave your own seat."];
const SEAT_TAKEN: Answer = ["SEAT_TAKEN", "Someone already took that seat."];
const SEATING_LOCKED: Answer = ["SEATING_LOCKED", "Seating is locked."];
const GAME_STARTED: Answer = [
	"INVALID_PHASE",
	"You cannot leave your seat once the game has started.",
];
const NO: Answer = ["FORBIDDEN", "You cannot do that."];
const NOT_NIGHT: Answer = [
	"NOMINATION_LOCKED",
	"Nominations only happen during the day.",
];
const REVEALING: Answer = [
	"NOMINATION_LOCKED",
	"The grimoire is being revealed.",
];
const COUNTDOWN: Answer = ["NOMINATION_LOCKED", "Countdown has started."];
const NO_POINTING: Answer = ["NO_POINTING", "Pointing is not open."];
const CANNOT_POINT: Answer = ["FORBIDDEN", "You cannot point right now."];
const FROZEN: Answer = ["POINTING_LOCKED", "Choices are frozen."];
const HAND_LOCKED: Answer = ["VOTE_LOCKED", "Your hand is locked."];
const VOTE_NOT_STARTED: Answer = [
	"VOTE_NOT_STARTED",
	"The vote has not started.",
];
const CANNOT_VOTE: Answer = [
	"FORBIDDEN",
	"You cannot vote in this nomination.",
];
const GHOST_VOTE: Answer = ["GHOST_VOTE_USED", "Your ghost vote has been used."];
const SCRIPT_SET: Answer = [
	"INVALID_PHASE",
	"The script cannot be changed after you Distribute characters.",
];
const NIGHT_REQUEST: Answer = [
	"FORBIDDEN",
	"Players cannot request private conversations at night.",
];
const NIGHT_ACCEPT: Answer = [
	"FORBIDDEN",
	"Players cannot accept private conversations at night.",
];
const NIGHT_ROOM: Answer = ["FORBIDDEN", "Players cannot enter rooms at night."];
/** Storyteller-only commands sent by anyone else. */
const STORYTELLER_ONLY: readonly [Answer, Answer, Answer, Answer] = [
	"ok",
	NO,
	NO,
	NO,
];
const ALL_OK: readonly [Answer, Answer, Answer, Answer] = [
	"ok",
	"ok",
	"ok",
	"ok",
];

type Row = {
	/** Table steps, in order, before the action (see STEPS). */
	steps?: string[];
	action: string;
	/** A seat number, a person's name, a card or a room. */
	target?: string;
	/** The host has no command for this action: only can() answers. */
	canOnly?: boolean;
	/** The answer for the storyteller, the player, the other player and the unseated player. */
	by: readonly [Answer, Answer, Answer, Answer];
	/** What can() answers when the host adds a check that is not a permission (such as who a request was sent to). */
	can?: readonly [Answer, Answer, Answer, Answer];
};

/** A text chip is all a night card needs. */
const CARD = [{ kind: "text", text: "Come and see me." }];

const ROWS: Row[] = [
	// Setup, before characters are distributed: day, no game yet, seating open.
	{ action: "seat.claim", target: "4", by: [NO, "ok", "ok", "ok"] },
	{ action: "seat.claim", target: "2", by: [NO, SEAT_TAKEN, "ok", SEAT_TAKEN] },
	{ action: "seat.leave", target: "1", by: [NO, "ok", NOT_YOURS, NOT_YOURS] },
	{ action: "seat.unseat", target: "1", by: STORYTELLER_ONLY },
	{ action: "seat.kick", target: "1", by: STORYTELLER_ONLY },
	{ action: "seat.empty", target: "4", by: STORYTELLER_ONLY },
	{ action: "chat.request", target: "Bram", by: ["ok", "ok", "ok", NO] },
	{ action: "chat.request", target: "Ada", by: ["ok", "ok", "ok", NO] },
	{ action: "chat.request", target: "Sora", by: [NO, NO, NO, NO] },
	// Only the person asked may accept: the host checks that itself, so can() allows everyone by day.
	{ steps: ["request"], action: "chat.accept", target: "Ines", by: [NO, NO, "ok", NO], can: ALL_OK },
	// Only a storyteller joins a conversation that is not theirs.
	{ steps: ["converse"], action: "chat.join", by: STORYTELLER_ONLY },
	// Leaving a conversation and changing rooms are open to everyone; the socket handles them, so can() alone answers.
	{ steps: ["converse"], action: "chat.leave", by: ALL_OK, canOnly: true },
	{ action: "room.enter", target: "kitchen", by: ALL_OK, canOnly: true },
	{ action: "room.enter", target: "square", by: ALL_OK, canOnly: true },
	{ action: "room.leave", by: ALL_OK, canOnly: true },
	{ action: "night-card.send", by: STORYTELLER_ONLY },
	{ action: "night-card.open", by: [NO, NO, NO, NO] },
	{ action: "night-card.reply", by: [NO, NO, NO, NO] },
	{ action: "nomination.request", target: "2", by: [NO, "ok", "ok", NO] },
	{ action: "nomination.open", target: "3", by: STORYTELLER_ONLY },
	{ action: "nomination.hand", by: [NO, "ok", "ok", NO] },
	{ action: "pointing.open", by: STORYTELLER_ONLY },
	{ action: "pointing.point", target: "3", by: [NO, NO_POINTING, NO_POINTING, CANNOT_POINT] },
	{ action: "pointing.withdraw", by: [NO, NO_POINTING, NO_POINTING, CANNOT_POINT] },
	{ action: "distribute", by: STORYTELLER_ONLY },
	{ action: "script.set", by: STORYTELLER_ONLY },

	// Seating locked by the storyteller.
	{ steps: ["lock"], action: "seat.claim", target: "4", by: [NO, SEATING_LOCKED, SEATING_LOCKED, SEATING_LOCKED] },
	{ steps: ["lock"], action: "seat.claim", target: "2", by: [NO, SEATING_LOCKED, SEATING_LOCKED, SEATING_LOCKED] },
	{ steps: ["lock"], action: "seat.leave", target: "1", by: [NO, "ok", NOT_YOURS, NOT_YOURS] },

	// A seat whose player left after receiving a card keeps its game state: only a player without a seat may take it back.
	{ steps: ["card", "unseat-ines", "lock"], action: "seat.claim", target: "1", by: [NO, "ok", SEATING_LOCKED, "ok"] },
	{ steps: ["card", "unseat-ines", "lock"], action: "seat.claim", target: "4", by: [NO, SEATING_LOCKED, SEATING_LOCKED, SEATING_LOCKED] },

	// Characters distributed: the game has its characters, seating is locked.
	{ steps: ["distribute"], action: "seat.claim", target: "4", by: [NO, SEATING_LOCKED, SEATING_LOCKED, SEATING_LOCKED] },
	{ steps: ["distribute"], action: "seat.leave", target: "1", by: [NO, GAME_STARTED, NOT_YOURS, NOT_YOURS] },
	{ steps: ["distribute"], action: "script.set", by: [SCRIPT_SET, NO, NO, NO] },

	// Night.
	{ steps: ["night"], action: "seat.claim", target: "4", by: [NO, "ok", "ok", "ok"] },
	{ steps: ["night"], action: "seat.leave", target: "1", by: [NO, GAME_STARTED, NOT_YOURS, NOT_YOURS] },
	{ steps: ["night"], action: "seat.unseat", target: "1", by: STORYTELLER_ONLY },
	{ steps: ["night"], action: "seat.kick", target: "1", by: STORYTELLER_ONLY },
	{ steps: ["night"], action: "chat.request", target: "Bram", by: ["ok", NIGHT_REQUEST, NIGHT_REQUEST, NO] },
	{ steps: ["night"], action: "chat.request", target: "Ada", by: ["ok", "ok", "ok", NO] },
	{
		steps: ["request", "night"],
		action: "chat.accept",
		target: "Ines",
		by: [NO, NO, NIGHT_ACCEPT, NO],
		can: ["ok", NIGHT_ACCEPT, NIGHT_ACCEPT, "ok"],
	},
	{ steps: ["converse", "night"], action: "chat.join", by: STORYTELLER_ONLY },
	{ steps: ["converse", "night"], action: "chat.leave", by: ALL_OK, canOnly: true },
	{ steps: ["night"], action: "room.enter", target: "kitchen", by: ["ok", NIGHT_ROOM, NIGHT_ROOM, NIGHT_ROOM], canOnly: true },
	{ steps: ["night"], action: "room.enter", target: "square", by: ALL_OK, canOnly: true },
	{ steps: ["night"], action: "room.leave", by: ALL_OK, canOnly: true },
	{ steps: ["night"], action: "night-card.send", by: STORYTELLER_ONLY },
	{ steps: ["night", "card"], action: "night-card.open", by: [NO, "ok", NO, NO] },
	{ steps: ["night", "card"], action: "night-card.reply", by: [NO, "ok", NO, NO] },
	{ steps: ["night"], action: "nomination.request", target: "2", by: [NO, NOT_NIGHT, NOT_NIGHT, NOT_NIGHT] },
	{ steps: ["night"], action: "nomination.open", target: "3", by: STORYTELLER_ONLY },
	{ steps: ["night"], action: "nomination.hand", by: [NO, "ok", "ok", NO] },
	{ steps: ["night"], action: "pointing.open", by: STORYTELLER_ONLY },
	{ steps: ["night", "pointing"], action: "pointing.point", target: "3", by: [NO, "ok", "ok", CANNOT_POINT] },
	{ steps: ["night"], action: "distribute", by: STORYTELLER_ONLY },

	// Day again, after the first night: the game has started.
	{ steps: ["night", "day"], action: "seat.leave", target: "1", by: [NO, GAME_STARTED, NOT_YOURS, NOT_YOURS] },
	{ steps: ["night", "day"], action: "chat.request", target: "Bram", by: ["ok", "ok", "ok", NO] },
	{ steps: ["request", "night", "day"], action: "chat.accept", target: "Ines", by: [NO, NO, "ok", NO], can: ALL_OK },
	{ steps: ["night", "day"], action: "nomination.request", target: "2", by: [NO, "ok", "ok", NO] },

	// The grimoire is being revealed.
	{ steps: ["night", "day", "reveal"], action: "nomination.request", target: "2", by: [NO, REVEALING, REVEALING, NO] },
	{ steps: ["night", "day", "reveal"], action: "nomination.open", target: "3", by: [REVEALING, NO, NO, NO] },
	{ steps: ["night", "day", "reveal"], action: "seat.claim", target: "4", by: [NO, "ok", "ok", "ok"] },
	{ steps: ["night", "day", "reveal"], action: "seat.unseat", target: "1", by: STORYTELLER_ONLY },
	{ steps: ["night", "day", "reveal"], action: "chat.request", target: "Bram", by: ["ok", "ok", "ok", NO] },
	{ steps: ["night", "day", "reveal"], action: "pointing.point", target: "3", by: [NO, NO_POINTING, NO_POINTING, CANNOT_POINT] },

	// Pointing is open to seats 1 and 2.
	{ steps: ["pointing"], action: "pointing.open", by: STORYTELLER_ONLY },
	{ steps: ["pointing"], action: "pointing.point", target: "3", by: [NO, "ok", "ok", CANNOT_POINT] },
	{ steps: ["pointing"], action: "pointing.withdraw", by: [NO, "ok", "ok", CANNOT_POINT] },
	{ steps: ["pointing"], action: "nomination.request", target: "2", by: [NO, "ok", "ok", NO] },
	// Pointing is open to seat 1 only.
	{ steps: ["pointing-one"], action: "pointing.point", target: "3", by: [NO, "ok", CANNOT_POINT, CANNOT_POINT] },
	{ steps: ["pointing-one"], action: "pointing.withdraw", by: [NO, "ok", CANNOT_POINT, CANNOT_POINT] },
	// The pointing countdown has run out: choices are frozen.
	{ steps: ["pointing", "countdown", "tick"], action: "pointing.point", target: "3", by: [NO, FROZEN, FROZEN, CANNOT_POINT] },
	{ steps: ["pointing", "countdown", "tick"], action: "pointing.withdraw", by: [NO, FROZEN, FROZEN, CANNOT_POINT] },
	{ steps: ["pointing", "countdown", "tick"], action: "pointing.close", by: STORYTELLER_ONLY },

	// A nomination is open (seat 1 nominates seat 2) and its vote has not started.
	{ steps: ["nomination"], action: "nomination.hand", by: [NO, "ok", "ok", NO] },
	{ steps: ["nomination"], action: "nomination.request", target: "3", by: [NO, "ok", "ok", NO] },
	// Seat 1 may not vote in this nomination.
	{ steps: ["nomination", "ineligible"], action: "nomination.hand", by: [NO, CANNOT_VOTE, "ok", NO] },
	// The vote is sweeping.
	{ steps: ["nomination", "voting"], action: "nomination.hand", by: [NO, "ok", "ok", NO] },
	{ steps: ["nomination", "voting"], action: "nomination.open", target: "3", by: [COUNTDOWN, NO, NO, NO] },
	{ steps: ["nomination", "voting"], action: "nomination.request", target: "3", by: [NO, "ok", "ok", NO] },
	{ steps: ["nomination", "ineligible", "voting"], action: "nomination.hand", by: [NO, CANNOT_VOTE, "ok", NO] },
];

type Fixture = {
	table: ReturnType<typeof createTable>;
	tokens: Record<Person, string>;
	chat: (person: Person, record: Record<string, unknown>) => boolean;
	requestId: () => string;
	conversationId: () => string;
	cardId: () => string;
};
type Step = (f: Fixture) => void;
const tell = (f: Fixture, type: string, payload: Record<string, unknown> = {}) => {
	const result = f.table.command(f.tokens.storyteller, { type, payload });
	if (!result.ok) throw new Error(`${type} failed: ${result.message}`);
};
const STEPS: Record<string, Step> = {
	night: (f) => tell(f, "phase.set", { phase: "night" }),
	day: (f) => tell(f, "phase.set", { phase: "day" }),
	lock: (f) => tell(f, "seating.set", { locked: true }),
	distribute: (f) => tell(f, "distribute"),
	// The countdown runs out and the grimoire starts to reveal.
	reveal: (f) => {
		tell(f, "reveal.start");
		vi.advanceTimersByTime(10_000);
	},
	card: (f) =>
		tell(f, "night-card.send", { recipientNames: ["Ines"], message: CARD }),
	"unseat-ines": (f) => tell(f, "seat.unseat", { seatNumber: 1 }),
	pointing: (f) => tell(f, "pointing.open", { eligibleSeats: [1, 2] }),
	"pointing-one": (f) => tell(f, "pointing.open", { eligibleSeats: [1] }),
	countdown: (f) => tell(f, "pointing.countdown", { durationSeconds: 1 }),
	tick: () => {
		vi.setSystemTime(Date.now() + 5000);
	},
	request: (f) => {
		f.chat("player", { action: "request", toName: "Teo" });
	},
	converse: (f) => {
		f.chat("player", { action: "request", toName: "Teo" });
		f.chat("other", { action: "accept", requestId: f.requestId() });
	},
	nomination: (f) =>
		tell(f, "nomination.open", { nominatorSeat: 1, nomineeSeat: 2 }),
	voting: (f) => tell(f, "nomination.start"),
	ineligible: (f) =>
		tell(f, "nomination.eligibility", { seatNumber: 1, eligible: false }),
};

/** Rae and Ada tell the story; Ines, Teo and Bram sit 1 to 3; Sora has no seat. */
function setup() {
	const table = createTable({ name: "Thornfield", seatCount: 5 });
	const people: Participant[] = [];
	const join = (name: string, role: "storyteller" | "player") => {
		const joined = table.join({
			name,
			role,
			...(role === "storyteller" ? { hostToken: table.hostToken } : {}),
		});
		if (!joined.ok) throw new Error("join failed");
		people.push(joined.participant);
		return joined.token;
	};
	const tokens: Record<Person, string> = {
		storyteller: join("Rae", "storyteller"),
		player: join("Ines", "player"),
		other: join("Teo", "player"),
		unseated: join("Sora", "player"),
	};
	const bram = join("Bram", "player");
	join("Ada", "storyteller");
	if (!tokens.storyteller || !tokens.player) throw new Error("join failed");
	expect(table.claimSeat(tokens.player, 1)).toMatchObject({ ok: true });
	expect(table.claimSeat(tokens.other, 2)).toMatchObject({ ok: true });
	expect(table.claimSeat(bram, 3)).toMatchObject({ ok: true });
	const conversations = createConversations({
		getTable: () => table,
		peerInfo: new Map(),
		signalingHub: { setPolicy: () => {} } as never,
		broadcast: () => {},
	});
	for (const person of people) conversations.rememberParticipant(person);
	const seatId = (person: Person) => {
		const session = table.verifySession(tokens[person]);
		if (!session) throw new Error("session missing");
		return session.seatId;
	};
	const f: Fixture = {
		table,
		tokens,
		chat: (person: Person, record: Record<string, unknown>) =>
			conversations.handleChatMessage(seatId(person), record),
		requestId: () => {
			const session = table.verifySession(tokens.other);
			const request = conversations
				.chatViewFor(session)
				.requests.find((item) => item.direction === "incoming");
			if (!request) throw new Error("request missing");
			return request.id;
		},
		conversationId: () => {
			const session = table.verifySession(tokens.other);
			if (!session) throw new Error("session missing");
			const conversation = conversations.chatViewFor(session).conversations[0];
			if (!conversation) throw new Error("conversation missing");
			return conversation.id;
		},
		cardId: () => {
			const view = table.viewFor(tokens.storyteller);
			return view?.nightCards?.[0]?.id ?? "no-such-card";
		},
	};
	return f;
}

/** What the actor is asking about: the same for the host and for can(). */
function targetOf(f: Fixture, row: Row): string | undefined {
	if (row.action === "chat.accept") return f.requestId();
	if (row.action === "chat.join") return f.conversationId();
	if (row.action === "night-card.open" || row.action === "night-card.reply") {
		return f.cardId();
	}
	return row.target;
}

/** The action as the host receives it: a command, or a chat message. */
function askHost(
	f: Fixture,
	person: Person,
	row: Row,
): "ok" | "refused" | Answer | undefined {
	const token = f.tokens[person];
	const target = targetOf(f, row);
	switch (row.action) {
		case "seat.claim":
		case "seat.leave":
		case "seat.unseat":
		case "seat.kick":
		case "seat.empty":
			return command(f, token, row.action, { seatNumber: Number(target) });
		case "pointing.point":
			return command(f, token, row.action, { targetSeat: Number(target) });
		case "pointing.open":
			return command(f, token, row.action, { eligibleSeats: [1, 2] });
		case "pointing.withdraw":
		case "pointing.close":
		case "distribute":
			return command(f, token, row.action, {});
		case "night-card.send":
			return command(f, token, row.action, {
				recipientNames: ["Ines"],
				message: CARD,
			});
		case "night-card.open":
			return command(f, token, row.action, { cardIds: [target] });
		case "night-card.reply":
			return command(f, token, row.action, {
				cardId: target,
				message: [{ kind: "icon", icon: "got-it" }],
			});
		case "nomination.request":
			return command(f, token, row.action, { nomineeSeat: Number(target) });
		case "nomination.open":
			return command(f, token, row.action, { nominatorSeat: 1, nomineeSeat: 3 });
		case "nomination.hand":
			return command(f, token, row.action, { raised: true });
		case "script.set":
			return command(f, token, row.action, { scriptId: f.table.scriptId });
		case "chat.request":
			return f.chat(person, { action: "request", toName: target })
				? "ok"
				: "refused";
		case "chat.accept":
			return f.chat(person, { action: "accept", requestId: target })
				? "ok"
				: "refused";
		case "chat.join":
			return f.chat(person, { action: "join", conversationId: target })
				? "ok"
				: "refused";
		case "chat.leave":
			return f.chat(person, { action: "leave" }) ? "ok" : "refused";
		default:
			throw new Error(`no host action for ${row.action}`);
	}
}

function command(
	f: Fixture,
	token: string,
	type: string,
	payload: Record<string, unknown>,
): "ok" | Answer {
	const result = f.table.command(token, { type, payload });
	if (result.ok) return "ok";
	return [result.code, result.message];
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-05-04T19:00:00Z"));
});

afterEach(() => {
	vi.useRealTimers();
});

const NAMED = ROWS.map((row) => ({
	...row,
	label: `${row.steps?.join(", ") ?? "setup"}: ${row.action}${row.target ? ` ${row.target}` : ""}`,
}));

describe.each(NAMED)("the host today: $label", (row) => {
	it.each(PEOPLE)("%s", (person) => {
		const f = setup();
		try {
			for (const step of row.steps ?? []) STEPS[step]?.(f);
			const expected = row.by[PEOPLE.indexOf(person)];
			if (row.canOnly) return;
			const actual = askHost(f, person, row);
			if (actual === undefined) return;
			// A chat message is only taken or ignored: the host names no refusal.
			if (row.action.startsWith("chat.")) {
				expect(actual === "ok").toBe(expected === "ok");
				return;
			}
			expect(actual).toEqual(expected);
		} finally {
			f.table.close();
		}
	});
});

/** What the actor is asking can() about: the same target, as the host payload names it. */
function permissionTarget(
	row: Row,
	target: string | undefined,
): PermissionTarget | undefined {
	switch (row.action) {
		case "seat.claim":
		case "seat.leave":
		case "pointing.point":
			return row.target === undefined
				? undefined
				: { seatNumber: Number(row.target) };
		case "chat.request":
		case "chat.accept":
			return row.target === undefined ? undefined : { person: row.target };
		case "room.enter":
			return row.target === undefined ? undefined : { room: row.target };
		case "night-card.open":
		case "night-card.reply":
			return target === undefined ? undefined : { cardId: target };
		default:
			return undefined;
	}
}

describe.each(NAMED)("can(): $label", (row) => {
	it.each(PEOPLE)("%s", (person) => {
		const f = setup();
		try {
			for (const step of row.steps ?? []) STEPS[step]?.(f);
			const session = f.table.verifySession(f.tokens[person]);
			if (!session) throw new Error("session missing");
			const actor = {
				role:
					session.role === "storyteller"
						? ("storyteller" as const)
						: session.seatNumber === null
							? ("spectator" as const)
							: ("player" as const),
				seatNumber: session.seatNumber,
			};
			// Only what this viewer already receives.
			const view = f.table.viewFor(f.tokens[person]);
			if (!view) throw new Error("view missing");
			const target = permissionTarget(row, targetOf(f, row));
			const answer = can(actor, row.action as PermissionAction, view, target);
			const expected = (row.can ?? row.by)[PEOPLE.indexOf(person)];
			expect(answer.ok ? "ok" : [answer.code, answer.message]).toEqual(expected);
		} finally {
			f.table.close();
		}
	});
});

// States the host reaches only through a full vote sweep or a death and a vote,
// given to can() as a player's own view.
const SEAT = (seatNumber: number, extra: Record<string, unknown> = {}) => ({
	seatNumber,
	...extra,
});
function view(extra: Record<string, unknown>) {
	return {
		seatCount: 5,
		phase: "day",
		gameStarted: true,
		distributed: true,
		seatingLocked: true,
		participants: [
			{ name: "Rae", role: "storyteller", seatNumber: null },
			{ name: "Ines", role: "player", seatNumber: 1 },
			{ name: "Teo", role: "player", seatNumber: 2 },
			{ name: "Sora", role: "spectator", seatNumber: null },
		],
		seats: [1, 2, 3, 4, 5].map((seatNumber) => SEAT(seatNumber)),
		...extra,
	};
}
const SWEEPING = {
	nominatorSeat: 1,
	nomineeSeat: 2,
	noNominator: false,
	majority: 3,
	locked: true,
	votes: Object.fromEntries(
		[1, 2, 3, 4, 5].map((seatNumber) => [
			seatNumber,
			{ raised: false, counted: false },
		]),
	),
};
const VIEW_ROWS: Array<{
	name: string;
	action?: string;
	target?: PermissionTarget;
	state: ReturnType<typeof view>;
	by: readonly [Answer, Answer, Answer, Answer];
}> = [
	{
		name: "the nomination is over and no vote was held: a hand no longer moves",
		state: view({
			nomination: {
				nominatorSeat: 1,
				nomineeSeat: 2,
				noNominator: false,
				majority: 3,
				locked: false,
				complete: true,
			},
		}),
		by: [NO, HAND_LOCKED, HAND_LOCKED, NO],
	},
	{
		name: "the sweep has no vote for your seat",
		state: view({
			nomination: { ...SWEEPING, votes: { 2: { raised: false, counted: false } } },
		}),
		by: [NO, VOTE_NOT_STARTED, "ok", NO],
	},
	{
		name: "your vote has been counted",
		state: view({
			nomination: {
				...SWEEPING,
				votes: { ...SWEEPING.votes, 1: { raised: true, counted: true } },
			},
		}),
		by: [NO, HAND_LOCKED, "ok", NO],
	},
	{
		name: "your ghost vote is spent",
		state: view({
			nomination: SWEEPING,
			seats: [SEAT(1, { ghostVoteUsed: true }), SEAT(2), SEAT(3), SEAT(4), SEAT(5)],
		}),
		by: [NO, GHOST_VOTE, "ok", NO],
	},
	{
		name: "your ghost vote is spent and your vote was counted: lowering your hand is still locked",
		action: "nomination.hand",
		target: { raising: false },
		state: view({
			nomination: {
				...SWEEPING,
				votes: { ...SWEEPING.votes, 1: { raised: true, counted: true } },
			},
			seats: [SEAT(1, { ghostVoteUsed: true }), SEAT(2), SEAT(3), SEAT(4), SEAT(5)],
		}),
		by: [NO, HAND_LOCKED, "ok", NO],
	},
	{
		name: "your ghost vote is spent and the sweep is open: you may lower your hand",
		action: "nomination.hand",
		target: { raising: false },
		state: view({
			nomination: SWEEPING,
			seats: [SEAT(1, { ghostVoteUsed: true }), SEAT(2), SEAT(3), SEAT(4), SEAT(5)],
		}),
		by: [NO, "ok", "ok", NO],
	},
	{
		name: "your ghost vote is spent, but this is an exile",
		state: view({
			nomination: { ...SWEEPING, exile: true },
			seats: [SEAT(1, { ghostVoteUsed: true }), SEAT(2), SEAT(3), SEAT(4), SEAT(5)],
		}),
		by: [NO, "ok", "ok", NO],
	},
	{
		name: "your ghost vote is spent, outside a nomination",
		state: view({
			seats: [SEAT(1, { ghostVoteUsed: true }), SEAT(2), SEAT(3), SEAT(4), SEAT(5)],
		}),
		by: [NO, "ok", "ok", NO],
	},
	{
		name: "night: nobody with a seat enters a room",
		state: view({ phase: "night" }),
		by: ["ok", NIGHT_ROOM, NIGHT_ROOM, NIGHT_ROOM],
	},
];
const VIEW_ACTIONS: Record<string, string | undefined> = {
	"the nomination is over and no vote was held: a hand no longer moves": "nomination.hand",
	"the sweep has no vote for your seat": "nomination.hand",
	"your vote has been counted": "nomination.hand",
	"your ghost vote is spent": "nomination.hand",
	"your ghost vote is spent, but this is an exile": "nomination.hand",
	"your ghost vote is spent, outside a nomination": "nomination.hand",
	"night: nobody with a seat enters a room": "room.enter",
};

describe("can() in states a unit test cannot reach by commands", () => {
	it.each(VIEW_ROWS)("$name", (row) => {
		const action = row.action ?? VIEW_ACTIONS[row.name] ?? "";
		const target =
			row.target ??
			(action === "room.enter" ? ({ room: "kitchen" } as PermissionTarget) : undefined);
		PEOPLE.forEach((person, index) => {
			const seatNumber = person === "player" ? 1 : person === "other" ? 2 : null;
			const role =
				person === "storyteller"
					? ("storyteller" as const)
					: person === "unseated"
						? ("spectator" as const)
						: ("player" as const);
			const answer = can(
				{ role, seatNumber },
				action as PermissionAction,
				row.state,
				target,
			);
			expect(
				answer.ok ? "ok" : [answer.code, answer.message],
				`${person}: ${action}`,
			).toEqual(row.by[index]);
		});
	});
});
