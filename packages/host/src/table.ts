import type {
	Alignment,
	RevealState,
	SeatAssignment,
	SeatNotice,
	SeatReminder,
} from "@clockingham/palace-engine";
import { findLatestAction } from "./actions.js";
import { isRole, issueToken } from "./auth.js";
import { createDispatch } from "./dispatch.js";
import { openEventStore } from "./event-store.js";
import { createBagDistributionHandlers } from "./handlers/bag-distribution.js";
import type { CommandHandlers, HandlerContext } from "./handlers/context.js";
import { createNightHandlers } from "./handlers/night.js";
import { createNominationsHandlers } from "./handlers/nominations.js";
import { createPhaseHandlers, resetGame } from "./handlers/phase.js";
import { createPointingHandlers } from "./handlers/pointing.js";
import { createRevealVictoryHandlers } from "./handlers/reveal-victory.js";
import { createSeatsHandlers } from "./handlers/seats.js";
import { createTimerHandlers } from "./handlers/timer.js";
import { createTokensRemindersHandlers } from "./handlers/tokens-reminders.js";
import {
	findReminder,
	occupiedPlayerSeats,
	parsePointingEligibleSeats,
	sameSecret,
	validSeat,
	withClientMessageId,
} from "./helpers.js";
import { defaultScript } from "./library.js";
import { defaultPackDir, readPackInfo } from "./pack.js";
import { createPresence } from "./presence.js";
import { rebuildFromLog as rebuildStateFromLog } from "./replay.js";
import { createSessionAuth } from "./session.js";
import {
	type AppliedCommand,
	nextBytes,
	type TableState,
	type TimerHandle,
} from "./state.js";
import { createText } from "./text.js";
import { createTimers } from "./timers.js";
import {
	DEFAULT_SEAT_COUNT,
	MAX_SEATS,
	MIN_SEATS,
	type Participant,
	type StoredTableRecord,
	type Table,
	type TableOptions,
} from "./types.js";
import { createViews, seatHasGameState } from "./views.js";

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
		script: defaultScript(),
		startingScript: defaultScript(),
		library: options.library ?? null,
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
		raisedHands: new Map<number, true>(),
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
	let initialScript = defaultScript();
	const rememberedScript = options.library?.lastScript() ?? null;
	const overrideName = options.scriptName?.trim();
	if (stored) {
		state.tableId = stored.tableId;
		state.gameId = stored.gameId;
		state.signingKey = Buffer.from(stored.signingKey, "base64url");
		state.hostToken = stored.hostToken;
		state.name = stored.name;
		if (
			stored.script &&
			typeof stored.script.id === "string" &&
			typeof stored.script.name === "string" &&
			Array.isArray(stored.script.characters)
		) {
			initialScript = { ...stored.script, meta: stored.script.meta ?? null };
		} else if (stored.scriptName) {
			initialScript = { ...initialScript, name: stored.scriptName };
		}
		state.scriptName = initialScript.name;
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
		if (rememberedScript) initialScript = rememberedScript;
		if (overrideName) initialScript = { ...initialScript, name: overrideName };
		state.scriptName = initialScript.name;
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
	state.startingScript = initialScript;
	state.script = initialScript;
	state.seatCount = state.initialSeatCount;
	state.eventLog = state.store.loadEvents(state.gameId);

	const saveRecord = () => {
		state.store.saveRecord({
			tableId: state.tableId,
			gameId: state.gameId,
			name: state.name,
			scriptName: state.scriptName,
			script: state.startingScript,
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

	const rebuildFromLog = () => rebuildStateFromLog(state);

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

	rebuildFromLog();
	const timers = createTimers({ state, recordEvent, notifyChange });
	state.syncVoteTimer();

	const presence = createPresence({ state, recordEvent, saveRecord, notifyChange });
	presence.restoreDisconnected();

	const initialReveal = state.reveal as RevealState | null;
	if (initialReveal?.phase === "countdown") {
		timers.scheduleRevealTimer(
			Math.max(0, initialReveal.endsAt - Date.now()),
			timers.finishRevealCountdown,
		);
	} else if (initialReveal?.phase === "revealing") {
		timers.scheduleRevealTimer(1000, timers.stepReveal);
	}

	const { verifySession, authorize } = createSessionAuth(state);
	const views = createViews({ state, verifySession });
	const handlerCtx: HandlerContext = {
		state,
		recordEvent,
		withClientMessageId,
		validSeat: (value): value is number => validSeat(state, value),
		seatHasGameState: (seatNumber) => seatHasGameState(state, seatNumber),
		occupiedPlayerSeats: () => occupiedPlayerSeats(state),
		parsePointingEligibleSeats: (raw) => parsePointingEligibleSeats(state, raw),
		permissionState: (participant) => views.viewForParticipant(participant),
		findReminder: (reminderId) => findReminder(state, reminderId),
		findLatestAction: () => findLatestAction(state),
		saveRecord,
		rebuildFromLog,
		scheduleRevealTimer: timers.scheduleRevealTimer,
		clearRevealTimer: timers.clearRevealTimer,
		stepReveal: timers.stepReveal,
		finishRevealCountdown: timers.finishRevealCountdown,
	};
	const commandHandlers: CommandHandlers = {
		...createSeatsHandlers(handlerCtx),
		...createTokensRemindersHandlers(handlerCtx),
		...createBagDistributionHandlers(handlerCtx),
		...createNightHandlers(handlerCtx),
		...createNominationsHandlers(handlerCtx),
		...createPointingHandlers(handlerCtx),
		...createRevealVictoryHandlers(handlerCtx),
		...createTimerHandlers(handlerCtx),
		...createPhaseHandlers(handlerCtx),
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

	const dispatch = createDispatch({ state, authorize, commandHandlers });
	const text = createText({ state, authorize, verifySession, recordEvent });

	return {
		tableId: state.tableId,
		get gameId() {
			return state.gameId;
		},
		get revealPhase() {
			return state.reveal?.phase ?? null;
		},
		name: state.name,
		get scriptName() {
			return state.scriptName;
		},
		get scriptId() {
			return state.script.id;
		},
		get scriptCharacters() {
			return state.script.characters;
		},
		get scriptMeta() {
			return state.script.meta;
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
		command: dispatch,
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
		assignCharacter(token, seatNumber, officialToken) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers["character.assign"](auth.participant, {
				seatNumber,
				character: officialToken,
			});
		},
		pendingUndo(token) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return { ok: true, action: findLatestAction(state) };
		},
		undo(token, expectedSeq) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			return commandHandlers.undo(auth.participant, { seq: expectedSeq });
		},
		verifySession,
		viewFor: views.viewFor,
		textFor: text.textFor,
		sendText: text.sendText,
		setTimerHold(held) {
			if (held === state.timerHeld) return;
			recordEvent("timer.hold", { held }, ["all"]);
		},
		stopTimers(cancelledBy = "grimoire-reveal") {
			if (!state.timer) return;
			recordEvent("timer.cancel", { cancelledBy }, ["all"]);
		},
		setParticipantConnected(seatId, connected) {
			presence.setParticipantConnected(seatId, connected);
		},
		setTunnelsUp(up) {
			state.tunnelsUp = up;
			if (up) presence.maybeResumeRemovalTimers();
			else presence.pauseRemovalTimers();
		},
		stop() {
			for (const seatId of [...state.graceTimers.keys()]) presence.clearGraceTimer(seatId);
			for (const seatId of [...state.removalTimers.keys()]) presence.clearRemovalTimer(seatId);
			state.participants = [];
			state.connectedSeatIds.clear();
			state.disconnectedSeatIds.clear();
			state.dropWindow = [];
			state.removalPaused = false;
			resetGame(handlerCtx);
		},
		publicState: views.publicState,
		onChange(listener) {
			state.changeListeners.add(listener);
			return () => state.changeListeners.delete(listener);
		},
		setChangeListener(listener) {
			state.changeListener = listener;
		},
		close() {
			timers.clearVoteTimer();
			state.changeListener = null;
			timers.clearRevealTimer();
			for (const seatId of [...state.graceTimers.keys()]) presence.clearGraceTimer(seatId);
			for (const seatId of [...state.removalTimers.keys()]) presence.clearRemovalTimer(seatId);
			state.changeListeners.clear();
			state.store.close();
		},
	};
}
