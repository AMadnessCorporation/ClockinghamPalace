import type { CharacterType } from "./script.js";

export * from "./library.js";
export * from "./permissions.js";
export * from "./script.js";

export const packageName = "@clockingham/palace-engine";

export type ViewerRole = "storyteller" | "player" | "spectator" | "public";

export type CharacterToken = {
	id: string;
	name: string;
	type: CharacterType;
};

export type SeatAssignment = {
	officialToken: CharacterToken;
};

export type SeatReminder = {
	id: string;
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};


export type Phase = "day" | "night";
export type Alignment = "good" | "evil";

export type SeatShroudState = {
	shrouded: boolean;
	published: boolean;
};

export type Viewer = {
	role: ViewerRole;
	seatId?: string;
	seatNumber?: number | null;
	grimoireAccess?: boolean;
};

export type TableParticipantState = {
	seatId: string;
	name: string;
	pronouns?: string;
	role: Exclude<ViewerRole, "public">;
	seatNumber: number | null;
	disconnected?: boolean;
	muted?: boolean;
};

export type SeatNotice =
	| { kind: "character"; character: CharacterToken }
	| { kind: "alignment"; alignment: Alignment | null };

export type SetupState = {
	bag: CharacterToken[];
	bluffs: Array<CharacterToken | null>;
};

export type VictoryView = {
	winner: "good" | "evil";
	title: string;
	announcedBy: string;
};

export type NightCardAnswerState = {
	id: string;
	playerId: string;
	message: unknown[];
};

export type NightCardState = {
	id: string;
	nightNumber: number;
	recipientPlayerIds: string[];
	message: unknown[];
	answerShape?: { pickCount?: number; notYourself?: boolean };
	openedBy?: string[];
	answers?: NightCardAnswerState[];
};

export function characterCardForPlayer(
	nightCards: NightCardState[] | undefined,
	playerId: string,
): CharacterToken | null {
	for (const card of [...(nightCards ?? [])].reverse()) {
		if (!card.recipientPlayerIds.includes(playerId)) continue;
		for (const rawChip of [...card.message].reverse()) {
			if (typeof rawChip !== "object" || rawChip === null) continue;
			const chip = rawChip as Record<string, unknown>;
			if (chip.kind !== "card" || chip.heading !== "You are") continue;
			if (!Array.isArray(chip.values)) continue;
			for (const rawValue of [...chip.values].reverse()) {
				if (typeof rawValue !== "object" || rawValue === null) continue;
				const value = rawValue as Record<string, unknown>;
				if (
					value.kind !== "character" ||
					typeof value.id !== "string" ||
					typeof value.name !== "string" ||
					typeof value.type !== "string"
				) {
					continue;
				}
				return {
					id: value.id,
					name: value.name,
					type: value.type as CharacterToken["type"],
				};
			}
		}
	}
	return null;
}

export type ProjectedNightCard = {
	id: string;
	nightNumber: number;
	message: unknown[];
	status?: "sent" | "opened" | "answered";
	answerShape?: { pickCount?: number; notYourself?: boolean };
	answers?: Array<{ id: string; name: string; message: unknown[] }>;
	recipients?: Array<{ name: string; seatNumber: number | null }>;
};

export type VoteSeatState = {
	raised: boolean;
	counted: boolean;
	count?: number;
};

export type NominationCountdown = {
	durationMs: number;
	startedAt: number;
	endsAt: number;
};

export type NominationState = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	noNominator: boolean;
	majority: number;
	locked: boolean;
	sweepSeat?: number;
	turnSeat?: number | null;
	paused?: boolean;
	complete?: boolean;
	marked?: boolean;
	markApplied?: boolean;
	yesCount?: number;
	secret?: boolean;
	exile?: boolean;
	ineligibleSeats?: number[];
	votes?: Record<number, VoteSeatState>;
	countdown?: NominationCountdown;
};

export type DayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes: number;
	marked: boolean;
	secret?: boolean;
};

export type DayHighestView = {
	count: number;
	nomineeSeat: number | null;
};

export type ProjectedDayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes?: number;
	marked: boolean;
	secret?: boolean;
};

export type ProjectedDayHighestView = {
	count?: number;
	nomineeSeat: number | null;
};

export type NominationRequestState = {
	id: string;
	nominatorSeat: number;
	nomineeSeat: number;
	declined?: true;
};

export type TimerState = {
	title?: string;
	durationMs: number;
	startedAt: number;
	endsAt: number | null;
	remainingMs: number;
	sound: boolean;
	pauseDuringNominations: boolean;
};

export type ProjectedTimer = {
	title?: string;
	durationMs: number;
	startedAt: number;
	endsAt: number | null;
	remainingMs: number;
	status: "running" | "paused" | "finished";
	sound: boolean;
	pauseDuringNominations: boolean;
};

export function projectTimer(timer: TimerState, now: number): ProjectedTimer {
	const remainingMs =
		timer.endsAt === null
			? Math.max(0, timer.remainingMs)
			: Math.max(0, timer.endsAt - now);
	const status =
		remainingMs <= 0
			? "finished"
			: timer.endsAt === null
				? "paused"
				: "running";
	return {
		...(timer.title ? { title: timer.title } : {}),
		durationMs: timer.durationMs,
		startedAt: timer.startedAt,
		endsAt: timer.endsAt,
		remainingMs,
		status,
		sound: timer.sound,
		pauseDuringNominations: timer.pauseDuringNominations,
	};
}
export type PointingPoint = {
	seatNumber: number;
	targetSeat: number;
};

export type PointingState = {
	eligibleSeats: number[];
	points: PointingPoint[];
	startedBy: string;
	countdown?: {
		durationMs: number;
		startedAt: number;
		endsAt: number;
	};
};

export type PointingCountdownView = {
	durationMs: number;
	startedAt: number;
	endsAt: number;
	remainingMs: number;
	seconds: number;
	status: "running" | "frozen";
};

export type PointingView = {
	eligibleSeats: number[];
	points: PointingPoint[];
	currentSelection: number[];
	startedBy: string;
	countdown?: PointingCountdownView;
	chosenSeats?: number[];
};

export function projectPointing(
	pointing: PointingState,
	now: number,
): PointingView {
	const counts = new Map<number, number>();
	for (const point of pointing.points) {
		counts.set(point.targetSeat, (counts.get(point.targetSeat) ?? 0) + 1);
	}
	let max = 0;
	for (const count of counts.values()) max = Math.max(max, count);
	const currentSelection =
		max === 0
			? []
			: [...counts.entries()]
					.filter(([, count]) => count === max)
					.map(([seatNumber]) => seatNumber)
					.sort((a, b) => a - b);
	const view: PointingView = {
		eligibleSeats: [...pointing.eligibleSeats],
		points: pointing.points
			.map((point) => ({ ...point }))
			.sort((a, b) => a.seatNumber - b.seatNumber),
		currentSelection,
		startedBy: pointing.startedBy,
	};
	if (pointing.countdown) {
		const remainingMs = Math.max(
			0,
			pointing.countdown.endsAt - now,
		);
		const frozen = remainingMs <= 0;
		view.countdown = {
			...pointing.countdown,
			remainingMs,
			seconds: frozen ? 0 : Math.ceil(remainingMs / 1000),
			status: frozen ? "frozen" : "running",
		};
		if (frozen) view.chosenSeats = [...currentSelection];
	}
	return view;
}

export type RevealState = {
	phase: "countdown" | "revealing" | "halted" | "complete";
	countdownMs: number;
	startedAt: number;
	endsAt: number;
	revealedSeats: number[];
};

export type FullTableState = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	seatCount: number;
	participants: TableParticipantState[];
	seatTokens: Map<number, SeatAssignment>;
	seatReminders?: Map<number, SeatReminder[]>;
	characters?: CharacterToken[];
	phase?: Phase;
	gameStarted?: boolean;
	locked?: boolean;
	grimoireAccess?: "ask" | "yes" | "no";
	seatShrouds?: Map<number, SeatShroudState>;
	ghostVoteUsed?: Map<number, true>;
	seatAlignments?: Map<number, Alignment>;
	setup?: SetupState;
	distributed?: boolean;
	seatingLocked?: boolean;
	seatAcknowledgements?: Map<number, boolean>;
	seatNotices?: Map<number, SeatNotice>;
	awakeSeats?: Map<number, string>;
	lastWokenSeat?: number | null;
	nightNumber?: number;
	nightCards?: NightCardState[];
	nomination?: NominationState;
	nominationRequests?: NominationRequestState[];
	timer?: ProjectedTimer;
	pointing?: PointingView;
	votingSpeed?: number;
	victory?: VictoryView;
	resultShown?: boolean;
	dayNominations?: DayNominationView[];
	dayHighest?: DayHighestView;
	reveal?: RevealState;
	raisedHands?: number[];
};

export type ProjectedParticipant = {
	name: string;
	pronouns?: string;
	role: Exclude<ViewerRole, "public">;
	seatNumber: number | null;
	disconnected?: boolean;
	muted?: boolean;
};

export type ProjectedSeat = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	revealedCharacter?: CharacterToken;
	acknowledged?: true;
	reminders?: SeatReminder[];
	shrouded?: boolean;
	ghostVoteUsed?: true;
	alignment?: Alignment;
	awake?: true;
	wokenBy?: string;
	cardWaiting?: true;
	cardReplied?: true;
	claimable?: true;
};

export type ProjectedTableView = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	phase: Phase;
	gameStarted: boolean;
	distributed: boolean;
	seatingLocked: boolean;
	participants: ProjectedParticipant[];
	seats: ProjectedSeat[];
	setup?: SetupState;
	locked?: boolean;
	grimoireAccess?: "ask" | "yes" | "no";
	grimoireReadOnly?: true;
	notice?: SeatNotice;
	nightType: "first" | "other";
	youAreAwake?: true;
	lastWokenSeat?: number;
	nightNumber: number;
	nightCards?: ProjectedNightCard[];
	nomination?: NominationState;
	nominationRequests?: NominationRequestState[];
	declinedNominations?: Array<{ nomineeSeat: number }>;
	timer?: ProjectedTimer;
	pointing?: PointingView;
	votingSpeed?: number;
	victory?: VictoryView;
	resultShown?: true;
	dayNominations?: ProjectedDayNominationView[];
	dayHighest?: ProjectedDayHighestView;
	reveal?: RevealState;
	raisedHands?: number[];
};

function revealTokenForSeat(
	state: FullTableState,
	seatNumber: number,
): CharacterToken | undefined {
	const reminders = state.seatReminders?.get(seatNumber) ?? [];
	for (const reminder of reminders) {
		if (
			reminder.kind !== "custom" &&
			reminder.effects?.revealRule === "replace-character" &&
			reminder.sourceCharacterId
		) {
			const source = state.characters?.find(
				(character) => character.id === reminder.sourceCharacterId,
			);
			if (source) return source;
		}
	}
	return state.seatTokens.get(seatNumber)?.officialToken;
}

function cloneToken(token: CharacterToken): CharacterToken {
	return { id: token.id, name: token.name, type: token.type };
}

function cloneReminder(reminder: SeatReminder): SeatReminder {
	return {
		id: reminder.id,
		kind: reminder.kind,
		text: reminder.text,
		...(reminder.sourceCharacterId !== undefined
			? { sourceCharacterId: reminder.sourceCharacterId }
			: {}),
		...(reminder.effects !== undefined
			? { effects: { ...reminder.effects } }
			: {}),
	};
}

function cloneNotice(notice: SeatNotice): SeatNotice {
	return notice.kind === "character"
		? { kind: "character", character: cloneToken(notice.character) }
		: { kind: "alignment", alignment: notice.alignment };
}

export function projectTableView(
	state: FullTableState,
	viewer: Viewer,
): ProjectedTableView {
	const distributed = state.distributed === true;
	const reveal = state.reveal;
	const revealVisible =
		reveal !== undefined &&
		(viewer.role === "storyteller" || reveal.phase !== "countdown");
	const revealedSeats = new Set<number>(
		revealVisible ? (reveal?.revealedSeats ?? []) : [],
	);
	const revealHidesBoard =
		reveal !== undefined && reveal.phase !== "countdown";
	const hideOwnCharacter = revealHidesBoard;
	const grimoireOpen =
		(state.grimoireAccess === "yes" || viewer.grimoireAccess === true) &&
		!(reveal !== undefined && reveal.phase !== "countdown");
	const privilegedVotes =
		viewer.role === "storyteller" ||
		(viewer.role === "spectator" && grimoireOpen);
	const nightCards = state.nightCards ?? [];
	const participantsById = new Map(
		state.participants.map((participant) => [participant.seatId, participant]),
	);
	const waitingSeats = new Set<number>();
	const repliedSeats = new Set<number>();
	const latestCardBySeat = new Map<
		number,
		{ card: NightCardState; seatId: string }
	>();
	for (const card of nightCards) {
		// Legacy isolated projections omit phase/nightNumber; only filter when present.
		if (state.phase !== undefined && state.phase !== "night") continue;
		if (state.nightNumber !== undefined && card.nightNumber !== state.nightNumber) continue;
		for (const seatId of card.recipientPlayerIds) {
			const recipient = participantsById.get(seatId);
			if (recipient && recipient.role === "player" && recipient.seatNumber !== null) {
				latestCardBySeat.set(recipient.seatNumber, { card, seatId });
			}
		}
	}
	for (const [seatNumber, { card, seatId }] of latestCardBySeat) {
		if ((card.answers ?? []).some((answer) => answer.playerId === seatId)) {
			repliedSeats.add(seatNumber);
		} else {
			waitingSeats.add(seatNumber);
		}
	}
	const seats: ProjectedSeat[] = [];
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const assignment = state.seatTokens.get(seatNumber);
		const shroud = state.seatShrouds?.get(seatNumber);
		if (viewer.role !== "storyteller") {
			const seat: ProjectedSeat = { seatNumber };
			if (shroud?.published === true) seat.shrouded = true;
			if (state.ghostVoteUsed?.has(seatNumber) === true) {
				seat.ghostVoteUsed = true;
			}
			if (
				distributed &&
				!revealHidesBoard &&
				viewer.role !== "public" &&
				assignment?.officialToken.type === "traveller"
			) {
				seat.character = cloneToken(assignment.officialToken);
			}
			if (
				distributed &&
				viewer.role === "player" &&
				viewer.seatNumber === seatNumber
			) {
				if (assignment && !hideOwnCharacter) {
					const perceived =
						typeof viewer.seatId === "string"
							? characterCardForPlayer(nightCards, viewer.seatId)
							: null;
					seat.shownCharacter = cloneToken(
						perceived ?? assignment.officialToken,
					);
				}
				if (state.seatAcknowledgements?.get(seatNumber) === true) {
					seat.acknowledged = true;
				}
				const alignment = state.seatAlignments?.get(seatNumber);
				if (alignment) seat.alignment = alignment;
			}
			if (
				viewer.role === "spectator" &&
				grimoireOpen &&
				state.awakeSeats?.has(seatNumber) === true
			) {
				seat.awake = true;
			}
			if (revealVisible && revealedSeats.has(seatNumber)) {
				const token = revealTokenForSeat(state, seatNumber);
				if (token) seat.revealedCharacter = cloneToken(token);
			}
			seats.push(seat);
			continue;
		}
		const seat: ProjectedSeat = { seatNumber };
		if (!revealHidesBoard && assignment) {
			seat.character = cloneToken(assignment.officialToken);
		}
		if (state.seatAcknowledgements?.get(seatNumber) === true) {
			seat.acknowledged = true;
		}
		const reminders = state.seatReminders?.get(seatNumber);
		if (!revealHidesBoard && reminders && reminders.length > 0) {
			seat.reminders = reminders.map(cloneReminder);
		}
		if (shroud?.shrouded === true) seat.shrouded = true;
		if (state.ghostVoteUsed?.has(seatNumber) === true) {
			seat.ghostVoteUsed = true;
		}
		const alignment = state.seatAlignments?.get(seatNumber);
		if (alignment) seat.alignment = alignment;
		const waker = state.awakeSeats?.get(seatNumber);
		if (waker !== undefined) {
			seat.awake = true;
			seat.wokenBy = waker;
		}
		if (repliedSeats.has(seatNumber)) seat.cardReplied = true;
		else if (waitingSeats.has(seatNumber)) seat.cardWaiting = true;
		if (revealVisible && revealedSeats.has(seatNumber)) {
			const token = revealTokenForSeat(state, seatNumber);
			if (token) seat.revealedCharacter = cloneToken(token);
		}
		seats.push(seat);
	}

	const view: ProjectedTableView = {
		tableId: state.tableId,
		gameId: state.gameId,
		name: state.name,
		scriptName: state.scriptName,
		storytellerName:
			state.participants.find((p) => p.role === "storyteller")?.name ?? null,
		seatCount: state.seatCount,
		phase: state.phase ?? "day",
		gameStarted: state.gameStarted ?? false,
		distributed,
		seatingLocked: state.seatingLocked === true,
		locked: state.locked ?? false,
		participants: state.participants
			.filter((p) => viewer.role !== "public" || p.role !== "spectator")
			.map((p) => ({
				name: p.name,
				...(p.pronouns ? { pronouns: p.pronouns } : {}),
				role: p.role,
				seatNumber: p.seatNumber,
				...(p.disconnected ? { disconnected: true } : {}),
				...(p.muted ? { muted: true } : {}),
			})),
		seats,
		nightNumber: state.nightNumber ?? 0,
		nightType: (state.nightNumber ?? 0) >= 2 ? "other" : "first",
		...(viewer.role === "storyteller"
			? { grimoireAccess: state.grimoireAccess ?? "ask" }
			: {}),
		...(viewer.role === "spectator" && grimoireOpen
			? { grimoireReadOnly: true as const }
			: {}),
		...(state.timer ? { timer: { ...state.timer } } : {}),
		...(state.victory ? { victory: { ...state.victory } } : {}),
		...(viewer.role === "storyteller" && state.resultShown === true
			? { resultShown: true }
			: {}),
		...(state.pointing
			? {
					pointing: {
						...state.pointing,
						eligibleSeats: [...state.pointing.eligibleSeats],
						points: state.pointing.points.map((point) => ({
							...point,
						})),
						currentSelection: [...state.pointing.currentSelection],
						...(state.pointing.countdown
							? { countdown: { ...state.pointing.countdown } }
							: {}),
						...(state.pointing.chosenSeats
							? { chosenSeats: [...state.pointing.chosenSeats] }
							: {}),
					},
				}
			: {}),
		...(reveal && revealVisible
			? {
					reveal: {
						phase: reveal.phase,
						countdownMs: reveal.countdownMs,
						startedAt: reveal.startedAt,
						endsAt: reveal.endsAt,
						revealedSeats: [...reveal.revealedSeats],
					},
				}
			: {}),
	};
	const dayHasSecret = (state.dayNominations ?? []).some(
		(entry) => entry.secret === true,
	);
	const hideDayTally = dayHasSecret && !privilegedVotes;
	if (state.dayNominations && state.dayNominations.length > 0) {
		view.dayNominations = state.dayNominations.map((entry) => {
			const copy: ProjectedDayNominationView = { ...entry };
			if (hideDayTally) delete copy.votes;
			return copy;
		});
	}
	if (state.dayHighest) {
		view.dayHighest = hideDayTally
			? { nomineeSeat: state.dayHighest.nomineeSeat }
			: { ...state.dayHighest };
	}
	if (state.raisedHands && state.raisedHands.length > 0) {
		view.raisedHands = [...state.raisedHands];
	}
	if (viewer.role === "storyteller" && typeof state.lastWokenSeat === "number") {
		view.lastWokenSeat = state.lastWokenSeat;
	}
	if (state.nomination) {
		const nomination: NominationState = { ...state.nomination };
		const hideVotes =
			state.nomination.secret === true && !privilegedVotes;
		if (state.nomination.votes) {
			const votes: Record<number, VoteSeatState> = {};
			for (const [key, vote] of Object.entries(state.nomination.votes)) {
				const seatNumber = Number(key);
				if (
					hideVotes &&
					!(
						viewer.role === "player" &&
						typeof viewer.seatNumber === "number" &&
						viewer.seatNumber === seatNumber
					)
				) {
					continue;
				}
				if (hideVotes) {
					votes[seatNumber] = {
						raised: vote.raised,
						counted: vote.counted,
					};
				} else {
					votes[seatNumber] = { ...vote };
				}
			}
			if (Object.keys(votes).length > 0) nomination.votes = votes;
			else delete nomination.votes;
		}
		if (hideVotes && state.nomination.marked === true) {
			delete nomination.votes;
		}
		if (hideVotes) delete nomination.yesCount;
		if (state.nomination.ineligibleSeats) {
			nomination.ineligibleSeats = [...state.nomination.ineligibleSeats];
		}
		if (state.nomination.countdown) {
			nomination.countdown = { ...state.nomination.countdown };
		}
		view.nomination = nomination;
	}
	if (viewer.role === "storyteller" && typeof state.votingSpeed === "number") {
		view.votingSpeed = state.votingSpeed;
	}
	if (viewer.role === "storyteller" && state.nominationRequests) {
		const waiting = state.nominationRequests.filter(
			(request) => !request.declined,
		);
		if (waiting.length > 0) {
			view.nominationRequests = waiting.map((request) => ({ ...request }));
		}
	}
	if (
		viewer.role === "player" &&
		typeof viewer.seatNumber === "number" &&
		state.nominationRequests
	) {
		const declined = state.nominationRequests
			.filter(
				(request) =>
					request.declined && request.nominatorSeat === viewer.seatNumber,
			)
			.map((request) => ({ nomineeSeat: request.nomineeSeat }));
		if (declined.length > 0) view.declinedNominations = declined;
	}
	if (
		viewer.role === "player" &&
		typeof viewer.seatNumber === "number" &&
		state.awakeSeats?.has(viewer.seatNumber) === true
	) {
		view.youAreAwake = true;
	}
	if (
		distributed &&
		viewer.role === "player" &&
		typeof viewer.seatNumber === "number"
	) {
		const notice = state.seatNotices?.get(viewer.seatNumber);
		if (notice) view.notice = cloneNotice(notice);
	}
	if (viewer.role === "storyteller" && state.setup) {
		view.setup = {
			bag: state.setup.bag.map(cloneToken),
			bluffs: [0, 1, 2].map((index) => {
				const token = state.setup?.bluffs[index];
				return token ? cloneToken(token) : null;
			}),
		};
	}
	const projectAnswer = (answer: NightCardAnswerState) => ({
		id: answer.id,
		name: participantsById.get(answer.playerId)?.name ?? "",
		message: answer.message,
	});
	const aggregateStatus = (
		card: NightCardState,
	): "sent" | "opened" | "answered" => {
		if ((card.answers ?? []).length > 0) return "answered";
		if ((card.openedBy ?? []).length > 0) return "opened";
		return "sent";
	};
	if (viewer.role === "storyteller") {
		if (nightCards.length > 0) {
			view.nightCards = nightCards.map((card) => ({
				id: card.id,
				nightNumber: card.nightNumber,
				message: card.message,
				status: aggregateStatus(card),
				...(card.answerShape ? { answerShape: { ...card.answerShape } } : {}),
				...(card.answers && card.answers.length > 0
					? { answers: card.answers.map(projectAnswer) }
					: {}),
				recipients: card.recipientPlayerIds
					.map((seatId) => participantsById.get(seatId))
					.filter(
						(
							participant,
						): participant is TableParticipantState =>
							participant !== undefined &&
							participant.role === "player",
					)
					.map((participant) => ({
						name: participant.name,
						seatNumber: participant.seatNumber,
					})),
			}));
		}
	} else if (viewer.role === "player") {
		const mine = nightCards.filter(
			(card) =>
				typeof viewer.seatId === "string" &&
				card.recipientPlayerIds.includes(viewer.seatId),
		);
		if (mine.length > 0) {
			const playerId = viewer.seatId;
			view.nightCards = mine.map((card) => {
				const ownAnswers = (card.answers ?? []).filter(
					(answer) => answer.playerId === playerId,
				);
				const status =
					ownAnswers.length > 0
						? "answered"
						: (card.openedBy ?? []).some((id) => id === playerId)
							? "opened"
							: "sent";
				return {
					id: card.id,
					nightNumber: card.nightNumber,
					message: card.message,
					status,
					...(card.answerShape
						? { answerShape: { ...card.answerShape } }
						: {}),
					...(ownAnswers.length > 0
						? { answers: ownAnswers.map(projectAnswer) }
						: {}),
				};
			});
		}
	} else if (viewer.role === "spectator" && grimoireOpen) {
		if (nightCards.length > 0) {
			view.nightCards = nightCards.map((card) => ({
				id: card.id,
				nightNumber: card.nightNumber,
				message: card.message,
				status: aggregateStatus(card),
				...(card.answerShape ? { answerShape: { ...card.answerShape } } : {}),
				...(card.answers && card.answers.length > 0
					? { answers: card.answers.map(projectAnswer) }
					: {}),
			}));
		}
	}
	return view;
}
