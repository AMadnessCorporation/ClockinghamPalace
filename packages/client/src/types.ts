export type TokenRole = "storyteller" | "player" | "spectator";

export type PublicParticipant = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
	disconnected?: boolean;
	muted?: boolean;
	peerId?: string;
	room?: string;
};

export type CharacterToken = {
	id: string;
	name: string;
	type: string;
	reminders?: string[];
	globalReminders?: string[];
	reminderEffects?: Record<string, Record<string, unknown>>;
	flags?: string[];
	setupModifier?: boolean;
	bagDisabled?: boolean;
};

export type SetupState = {
	bag: CharacterToken[];
	bluffs: Array<CharacterToken | null>;
};

export type ReferenceCharacter = {
	id: string;
	name: string;
	type: string;
	ability: string;
	night?: { first?: number; other?: number };
	instructions?: { first?: string; other?: string };
};

export type Reminder = {
	id: string;
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

export type SeatNotice =
	| { kind: "character"; character: CharacterToken }
	| { kind: "alignment"; alignment: "good" | "evil" | null };

export type ProjectedSeat = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	revealedCharacter?: CharacterToken;
	acknowledged?: boolean;
	reminders?: Reminder[];
	shrouded?: boolean;
	ghostVoteUsed?: boolean;
	alignment?: "good" | "evil";
	awake?: true;
	wokenBy?: string;
	cardWaiting?: boolean;
	cardReplied?: boolean;
	claimable?: true;
};

export type GrimoireToken = { id: string; name: string; type: string };

export type GrimoireReminder = { text: string; kind: string };

export type GrimoireSeat = {
	seatNumber: number;
	character: GrimoireToken | null;
	reminders: GrimoireReminder[];
};

export type GrimoireSnapshot = {
	seats: GrimoireSeat[];
	bluffs: GrimoireToken[];
};

export type CardChip =
	| { kind: "icon"; icon: string }
	| { kind: "card"; heading: string; values: CardChip[] }
	| { kind: "player"; name: string }
	| { kind: "character"; name: string; id?: string; type?: string }
	| { kind: "text"; text: string }
	| { kind: "grimoire"; snapshot: GrimoireSnapshot };

export type NightCardView = {
	id: string;
	nightNumber: number;
	message: CardChip[];
	status?: "sent" | "opened" | "answered";
	answerShape?: { pickCount?: number; notYourself?: boolean };
	answers?: Array<{ id: string; name: string; message: CardChip[] }>;
	recipients?: Array<{ name: string; seatNumber: number | null }>;
};

export type ChatMemberView = {
	name: string;
	role: TokenRole;
	seatNumber: number | null;
};

export type ChatConversationView = {
	id: string;
	members: ChatMemberView[];
	current?: boolean;
	listening?: boolean;
};

export type ChatRequestView = {
	id: string;
	kind?: "chat" | "grimoire";
	direction: "incoming" | "outgoing";
	name: string;
	expiresAt?: number;
};

export type TextMessageView = {
	id: string;
	tab: string;
	kind: string;
	from: string;
	to?: string;
	text: string;
	timestamp: number;
};

export type TextView = {
	tabs: string[];
	messages: TextMessageView[];
};

export type VoteSeatView = {
	raised: boolean;
	counted: boolean;
	count?: number;
};

export type NominationView = {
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
	votes?: Record<number, VoteSeatView>;
	countdown?: { durationMs: number; startedAt: number; endsAt: number };
};

export type DayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes?: number;
	marked: boolean;
	secret?: boolean;
};

export type DayHighestView = {
	count?: number;
	nomineeSeat: number | null;
};

export type NominationRequestView = {
	id: string;
	nominatorSeat: number;
	nomineeSeat: number;
};

export type TimerView = {
	title?: string;
	durationMs: number;
	startedAt: number;
	endsAt: number | null;
	remainingMs: number;
	status: "running" | "paused" | "finished";
	sound: boolean;
	pauseDuringNominations: boolean;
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
	points: Array<{ seatNumber: number; targetSeat: number }>;
	currentSelection: number[];
	startedBy: string;
	countdown?: PointingCountdownView;
	chosenSeats?: number[];
};

export type VictoryView = {
	winner: "good" | "evil";
	title: string;
	announcedBy: string;
};

export type RevealView = {
	phase: "countdown" | "revealing" | "halted" | "complete";
	countdownMs: number;
	startedAt: number;
	endsAt: number;
	revealedSeats: number[];
};

export type PublicTableState = {
	tableId: string;
	gameId?: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	phase?: "day" | "night";
	gameStarted?: boolean;
	locked?: boolean;
	grimoireAccess?: "ask" | "yes" | "no";
	grimoireReadOnly?: boolean;
	distributed?: boolean;
	seatingLocked?: boolean;
	notice?: SeatNotice;
	nightType?: "first" | "other";
	youAreAwake?: boolean;
	lastWokenSeat?: number;
	nightNumber?: number;
	nightCards?: NightCardView[];
	nomination?: NominationView;
	nominationRequests?: NominationRequestView[];
	timer?: TimerView;
	pointing?: PointingView;
	votingSpeed?: number;
	victory?: VictoryView;
	resultShown?: boolean;
	dayNominations?: DayNominationView[];
	dayHighest?: DayHighestView;
	reveal?: RevealView;
	raisedHands?: number[];
	participants: PublicParticipant[];
	seats?: ProjectedSeat[];
	setup?: SetupState;
	joinUrl?: string;
	conversations?: ChatConversationView[];
	requests?: ChatRequestView[];
	rooms?: string[];
	text?: TextView;
};

export type Session = PublicParticipant & { tableId: string; seatId: string };

export type StoredSession = {
	tableId: string;
	token: string;
	name: string;
	pronouns: string;
	mic: boolean;
};
