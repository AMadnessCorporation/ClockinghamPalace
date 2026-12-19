import {
	BOARD_THEME,
	type BoardPhase,
	boardPhaseForState,
} from "./board-theme.js";
import {
	type CommsAudioFrame,
	type CommsDiagnostics,
	type CommsIceServer,
	type CommsSignal,
	type CommsTransport,
	type CommsTunnelAddresses,
	createComms,
	parseTunnelAddresses,
} from "./comms/index.js";
import {
	bindingForEvent,
	isTypingTarget,
	KEY_BINDINGS,
	type KeymapAction,
} from "./keymap.js";

export const packageName = "@clockingham/palace-client";

type TokenRole = "storyteller" | "player" | "spectator";

type PublicParticipant = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
	disconnected?: boolean;
	peerId?: string;
	room?: string;
};

type CharacterToken = {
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

type SetupState = {
	bag: CharacterToken[];
	bluffs: Array<CharacterToken | null>;
};

type ReferenceCharacter = {
	id: string;
	name: string;
	type: string;
	ability: string;
	night?: { first?: number; other?: number };
};

type Reminder = {
	id: string;
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

type SeatNotice =
	| { kind: "character"; character: CharacterToken }
	| { kind: "alignment"; alignment: "good" | "evil" | null };

type ProjectedSeat = {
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

type GrimoireToken = { id: string; name: string; type: string };

type GrimoireReminder = { text: string; kind: string };

type GrimoireSeat = {
	seatNumber: number;
	character: GrimoireToken | null;
	reminders: GrimoireReminder[];
};

type GrimoireSnapshot = {
	seats: GrimoireSeat[];
	bluffs: GrimoireToken[];
};

type CardChip =
	| { kind: "icon"; icon: string }
	| { kind: "card"; heading: string; values: CardChip[] }
	| { kind: "player"; name: string }
	| { kind: "character"; name: string }
	| { kind: "text"; text: string }
	| { kind: "grimoire"; snapshot: GrimoireSnapshot };

type NightCardView = {
	id: string;
	nightNumber: number;
	message: CardChip[];
	status?: "sent" | "opened" | "answered";
	answerShape?: { pickCount?: number; notYourself?: boolean };
	answers?: Array<{ id: string; name: string; message: CardChip[] }>;
	recipients?: Array<{ name: string; seatNumber: number | null }>;
};

type ChatMemberView = {
	name: string;
	role: TokenRole;
	seatNumber: number | null;
};

type ChatConversationView = {
	id: string;
	members: ChatMemberView[];
	current?: boolean;
	listening?: boolean;
};

type ChatRequestView = {
	id: string;
	direction: "incoming" | "outgoing";
	name: string;
	expiresAt: number;
};

type TextMessageView = {
	id: string;
	tab: string;
	kind: string;
	from: string;
	to?: string;
	text: string;
	timestamp: number;
};

type TextView = {
	tabs: string[];
	messages: TextMessageView[];
};

type VoteSeatView = {
	raised: boolean;
	counted: boolean;
	count?: number;
};

type NominationView = {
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
	yesCount?: number;
	secret?: boolean;
	exile?: boolean;
	ineligibleSeats?: number[];
	votes?: Record<number, VoteSeatView>;
};

type DayNominationView = {
	nominatorSeat: number | null;
	nomineeSeat: number;
	votes?: number;
	marked: boolean;
	secret?: boolean;
};

type DayHighestView = {
	count?: number;
	nomineeSeat: number | null;
};

type NominationRequestView = {
	id: string;
	nominatorSeat: number;
	nomineeSeat: number;
};

type TimerView = {
	title?: string;
	durationMs: number;
	startedAt: number;
	endsAt: number | null;
	remainingMs: number;
	status: "running" | "paused" | "finished";
	sound: boolean;
	pauseDuringNominations: boolean;
};

type PointingCountdownView = {
	durationMs: number;
	startedAt: number;
	endsAt: number;
	remainingMs: number;
	seconds: number;
	status: "running" | "frozen";
};

type PointingView = {
	eligibleSeats: number[];
	points: Array<{ seatNumber: number; targetSeat: number }>;
	currentSelection: number[];
	startedBy: string;
	countdown?: PointingCountdownView;
	chosenSeats?: number[];
};

type VictoryView = {
	winner: "good" | "evil";
	title: string;
	announcedBy: string;
};

type RevealView = {
	phase: "countdown" | "revealing" | "halted" | "complete";
	countdownMs: number;
	startedAt: number;
	endsAt: number;
	revealedSeats: number[];
};

type PublicTableState = {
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
	dayNominations?: DayNominationView[];
	dayHighest?: DayHighestView;
	reveal?: RevealView;
	participants: PublicParticipant[];
	seats?: ProjectedSeat[];
	setup?: SetupState;
	joinUrl?: string;
	conversations?: ChatConversationView[];
	requests?: ChatRequestView[];
	rooms?: string[];
	text?: TextView;
};

type Session = PublicParticipant & { tableId: string; seatId: string };

type StoredSession = {
	tableId: string;
	token: string;
	name: string;
	pronouns: string;
	mic: boolean;
};

const scenarioMode =
	new URLSearchParams(window.location.search).get("scenario") === "1";
const debugMode = new URLSearchParams(window.location.search).has("debug");

if (scenarioMode) {
	document.documentElement.classList.add("scenario-mode");
}

function startDiagnosticsView(): void {
	if (!debugMode) return;
	const container = document.createElement("aside");
	container.dataset.testid = "diagnostics";
	container.className = "diagnostics";
	document.body.append(container);
	const formatNumber = (value: number | null): string =>
		value === null || !Number.isFinite(value)
			? "not reported"
			: String(Math.round(value * 10) / 10);
	const withMs = (formatted: string): string =>
		formatted === "not reported" ? formatted : `${formatted} ms`;
	const formatCount = (value: number | null): string =>
		value === null || !Number.isFinite(value)
			? "not reported"
			: String(Math.max(0, Math.round(value)));
	const content = document.createElement("div");
	const copyButton = document.createElement("button");
	copyButton.type = "button";
	copyButton.textContent = "Copy debug view";
	copyButton.style.pointerEvents = "auto";
	copyButton.addEventListener("click", () => {
		const text = [...content.children]
			.map((child) => (child.textContent ?? "").trim())
			.filter(Boolean)
			.join("\n");
		const fail = () => {
			copyButton.textContent = "Copy failed";
			window.setTimeout(() => {
				copyButton.textContent = "Copy debug view";
			}, 1500);
		};
		if (!navigator.clipboard?.writeText) {
			fail();
			return;
		}
		void navigator.clipboard.writeText(text).catch(fail);
	});
	container.append(copyButton, content);
	const refresh = async () => {
		const diagnostics = comms ? await comms.getDiagnostics() : null;
		const state = document.createElement("div");
		state.dataset.testid = "diagnostics-audio-context";
		state.dataset.state = diagnostics?.audioContextState ?? "none";
		const baseLatencyMs = formatNumber(diagnostics?.audioBaseLatencyMs ?? null);
		const outputLatencyMs = formatNumber(
			diagnostics?.audioOutputLatencyMs ?? null,
		);
		state.dataset.baseLatencyMs = baseLatencyMs;
		state.dataset.outputLatencyMs = outputLatencyMs;
		state.textContent = `Audio context: ${state.dataset.state} base latency ${withMs(baseLatencyMs)} output latency ${withMs(outputLatencyMs)}`;
		const rows = (diagnostics?.peers ?? []).map((peer) => {
			const mode = peer.relayed ? "relayed" : "direct";
			const row = document.createElement("div");
			row.dataset.testid = "diagnostics-peer";
			row.dataset.peerId = peer.peerId;
			row.dataset.mode = mode;
			row.dataset.codec = peer.codec;
			row.dataset.bytesSent = String(peer.bytesSentLast5s);
			row.dataset.bytesReceived = String(peer.bytesReceivedLast5s);
			const bufferMs = Math.round(peer.playbackBufferMs);
			row.dataset.playbackBufferMs = String(bufferMs);
			row.dataset.framesDropped = String(peer.framesDropped);
			const localCandidateType = peer.localCandidateType ?? "not reported";
			const remoteCandidateType = peer.remoteCandidateType ?? "not reported";
			const roundTripMs = formatNumber(peer.roundTripMs);
			const jitterBufferDelayMs = formatNumber(peer.jitterBufferDelayMs);
			const packetsLost = formatCount(peer.packetsLost);
			const packetsLostLastSecond = formatCount(peer.packetsLostLastSecond);
			row.dataset.localCandidateType = localCandidateType;
			row.dataset.remoteCandidateType = remoteCandidateType;
			row.dataset.roundTripMs = roundTripMs;
			row.dataset.jitterBufferDelayMs = jitterBufferDelayMs;
			row.dataset.packetsLost = packetsLost;
			row.dataset.packetsLostLastSecond = packetsLostLastSecond;
			row.textContent = `${peer.peerId} ${mode} ${peer.codec} local ${localCandidateType} remote ${remoteCandidateType} rtt ${withMs(roundTripMs)} jitter ${withMs(jitterBufferDelayMs)} lost ${packetsLost} last second ${packetsLostLastSecond} sent ${peer.bytesSentLast5s} received ${peer.bytesReceivedLast5s} buffer ${bufferMs} ms dropped ${peer.framesDropped}`;
			return row;
		});
		content.replaceChildren(state, ...rows);
	};
	void refresh();
	window.setInterval(() => void refresh(), 1000);
}

function readHashToken(): string | null {
	const raw = window.location.hash.replace(/^#/, "");
	if (!raw) return null;
	const token = new URLSearchParams(raw).get("token");
	return token ? token : null;
}

function storageKeyFor(tableId: string): string {
	return `clockingham:${tableId}`;
}

function readStored(tableId: string): StoredSession | null {
	if (scenarioMode) return null;
	try {
		const raw = window.localStorage.getItem(storageKeyFor(tableId));
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const value = parsed as Record<string, unknown>;
		if (
			typeof value.tableId !== "string" ||
			typeof value.token !== "string"
		) {
			return null;
		}
		return {
			tableId: value.tableId,
			token: value.token,
			name: typeof value.name === "string" ? value.name : "",
			pronouns: typeof value.pronouns === "string" ? value.pronouns : "",
			mic: typeof value.mic === "boolean" ? value.mic : false,
		};
	} catch {
		return null;
	}
}

function writeStored(tableId: string, value: StoredSession): void {
	if (scenarioMode) return;
	try {
		window.localStorage.setItem(storageKeyFor(tableId), JSON.stringify(value));
	} catch {
		// Storage may be unavailable; the session still works until refresh.
	}
}

function stripHostToken(): void {
	const url = new URL(window.location.href);
	if (!url.searchParams.has("hostToken")) return;
	url.searchParams.delete("hostToken");
	window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function stripHashToken(): void {
	const url = new URL(window.location.href);
	if (!url.hash) return;
	window.history.replaceState(null, "", url.pathname + url.search);
}

function initials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return "?";
	if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
	return (words[0][0] + words[1][0]).toUpperCase();
}

function seatedCount(state: PublicTableState): number {
	return state.participants.filter(
		(p) => p.role === "player" && p.seatNumber !== null,
	).length;
}

function seatPlayerName(
	state: PublicTableState,
	seatNumber: number | null,
): string {
	if (seatNumber === null) return "No nominator";
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	return occupant?.name ?? `Seat ${seatNumber}`;
}

function pointingFrozen(pointing: PointingView): boolean {
	const countdown = pointing.countdown;
	if (!countdown) return false;
	return countdown.status === "frozen" || Date.now() >= countdown.endsAt;
}

function pointingAngle(
	seatNumber: number,
	targetSeat: number,
	seatCount: number,
): number {
	const step = (Math.PI * 2) / Math.max(1, seatCount);
	const fromAngle = (seatNumber - 1) * step;
	const toAngle = (targetSeat - 1) * step;
	const dx = Math.sin(toAngle) - Math.sin(fromAngle);
	const dy = -Math.cos(toAngle) + Math.cos(fromAngle);
	if (dx === 0 && dy === 0) return 0;
	const angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
	return Math.round(angle * 100) / 100;
}

function handleNominationSeatPick(seatNumber: number): boolean {
	if (!nominationPick) return false;
	const pick = nominationPick;
	nominationPick = null;
	if (pick.kind === "nominate") {
		sendCommand("nomination.open", {
			nominatorSeat: pick.nominatorSeat,
			nomineeSeat: seatNumber,
		});
	} else if (pick.kind === "nominator") {
		sendCommand("nomination.nominator", { seatNumber });
	} else {
		sendCommand("nomination.nominee", { seatNumber });
	}
	renderJoinedView();
	return true;
}

function seatSummary(state: PublicTableState): string {
	const seated = seatedCount(state);
	if (seated === 0) return `Empty table — ${state.seatCount} seats open`;
	return `${seated} seated · ${state.seatCount - seated} seats open`;
}

const table = document.createElement("div");
table.dataset.testid = "table";
table.setAttribute("aria-label", "Table");

let current: {
	state: PublicTableState;
	token: string;
	name: string;
	role: TokenRole;
} | null = null;
let comms: CommsTransport | null = null;
let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempt = 0;
let tunnelCandidates: string[] = [];
let candidateCursor = 0;
let currentBase: string | null = null;
let reconnectImmediately: (() => void) | null = null;
let redirecting = false;
let boardObserver: ResizeObserver | null = null;
let sidebarHidden = false;
let sheetOpen = false;
let voiceTab: "voice" | "text" = "voice";
let rightPanelOpen = false;
let rightPanelTab: "characters" | "night-order" = "night-order";
let nightOrderTab: "first" | "other" | null = null;
let usersOpen = false;
let toolbarMoreOpen = false;
let referenceCharacters: ReferenceCharacter[] = [];
let referenceLoaded = false;
let referenceLoading = false;
let playerNightGuesses: Record<string, Record<string, string[]>> = {};
let guessPickerSeat: number | null = null;
let latencyMs: number | null = null;
let pingSentAt: number | null = null;
let copyFeedback = false;
let copyTimer: number | null = null;
let notice: string | null = null;
let noticeTimer: number | null = null;
let mutating = false;
let socketReady = false;
let pendingCommandId: string | null = null;
let commandQueue: string[] = [];
let commandCounter = 0;
let packCharacters: CharacterToken[] = [];
let setupStep: "characters" | "edition" | "rules" | "seats" | null = null;
let editorState: { seat: number; slot: "official" | "shown" } | null = null;
let reminderPickerSeat: number | null = null;
let expandedReminderSeat: number | null = null;
let reminderPopupSeat: number | null = null;
let selectedReminderId: string | null = null;
let seatMenuSeat: number | null = null;
let ghostVotesSeat: number | null = null;
let nominationsOpen = false;
let storytellerMenuName: string | null = null;
let nominationPick:
	| { kind: "nominate"; nominatorSeat: number }
	| { kind: "nominator" }
	| { kind: "nominee" }
	| null = null;
let majorityEditing = false;
let alignmentPickerSeat: number | null = null;
let unseatConfirmSeat: number | null = null;
let undoAction: {
	seq: number;
	actorName: string;
	description: string;
} | null = null;
let nightCardDialog: {
	seatNumber: number;
	recipients: Array<{ name: string; seatNumber: number }>;
	message: CardChip[];
	pickerOpen: boolean;
} | null = null;
let grimoireCopyEditor: {
	snapshot: GrimoireSnapshot;
	picker:
		| { kind: "seat"; seatIndex: number }
		| { kind: "bluff"; index: number }
		| null;
} | null = null;
let playerGrimoireCopy: {
	snapshot: GrimoireSnapshot;
	nightNumber: number;
} | null = null;
let pendingNightCardSendId: string | null = null;
let pendingPlayerNightReplyId: string | null = null;
let playerNightPanelOpen = false;
let playerNightResponse: CardChip[] = [];
let playerNightPickMode = false;
let playerNightCharacterPickerOpen = false;
let playerNightCustomOpen = false;
let playerNightKnownCardIds = new Set<string>();
let playerNightOpenRequested = new Set<string>();
let pendingPlayerNightOpen = new Map<string, string[]>();
let shortcutsOpen = false;
let leaveConfirm = false;
let pushToTalkTimer: number | null = null;
let pushToTalkHeld = false;
let chatIconsOpen = false;
let activeTextTab: string | null = null;
let textTabChosen = false;
let textDraft = "";
let focusTextInput = false;
let textUnread: Record<string, number> = {};
let seenTextMessageIds = new Set<string>();
let conversationAddMenuOpen = false;
let recallActive = false;
let recallTimer: number | null = null;
let timerDialog: {
	minutes: string;
	title: string;
	sound: boolean;
	pauseDuringNominations: boolean;
} | null = null;
let timerBeepedKey: string | null = null;
let renderingJoinedView = false;
let suppressWhisperRefocus = false;
let typingFocusOverride: boolean | null = null;
let lastTypingFocus = false;
let victoryPanelOpen = false;
let newGameDialogOpen = false;
let renderedBoardPhase: BoardPhase | null = null;
let boardFadeAllowed = false;

function resetForNewGame(): void {
	packCharacters = [];
	referenceCharacters = [];
	referenceLoaded = false;
	referenceLoading = false;
	playerNightGuesses = {};
	guessPickerSeat = null;
	setupStep = null;
	editorState = null;
	reminderPickerSeat = null;
	expandedReminderSeat = null;
	reminderPopupSeat = null;
	selectedReminderId = null;
	seatMenuSeat = null;
	storytellerMenuName = null;
	nominationPick = null;
	majorityEditing = false;
	alignmentPickerSeat = null;
	unseatConfirmSeat = null;
	undoAction = null;
	nightCardDialog = null;
	grimoireCopyEditor = null;
	playerGrimoireCopy = null;
	pendingNightCardSendId = null;
	pendingPlayerNightReplyId = null;
	playerNightPanelOpen = false;
	playerNightResponse = [];
	playerNightPickMode = false;
	playerNightCharacterPickerOpen = false;
	playerNightCustomOpen = false;
	playerNightKnownCardIds = new Set();
	playerNightOpenRequested = new Set();
	pendingPlayerNightOpen = new Map();
	shortcutsOpen = false;
	leaveConfirm = false;
	chatIconsOpen = false;
	conversationAddMenuOpen = false;
	timerDialog = null;
	victoryPanelOpen = false;
	newGameDialogOpen = false;
	usersOpen = false;
	toolbarMoreOpen = false;
	rightPanelOpen = false;
	sheetOpen = false;
	recallActive = false;
	if (recallTimer !== null) {
		window.clearTimeout(recallTimer);
		recallTimer = null;
	}
}

function pushToTalkEnabled(): boolean {
	try {
		return window.localStorage.getItem("clockingham:push-to-talk") === "true";
	} catch {
		return false;
	}
}

function hearSquareQuietlyEnabled(): boolean {
	try {
		return (
			window.localStorage.getItem("clockingham:hear-square-quietly") !==
			"false"
		);
	} catch {
		return true;
	}
}

function isPhoneViewport(): boolean {
	return window.innerWidth <= 768;
}

async function loadPack(tableId: string, token: string): Promise<void> {
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/characters`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!res.ok) return;
		const body = (await res.json()) as { characters?: CharacterToken[] };
		if (current?.role !== "storyteller") return;
		packCharacters = Array.isArray(body.characters) ? body.characters : [];
		// Pack flags decide whether the nomination panel shows the secret-vote toggle.
		if (
			editorState ||
			reminderPickerSeat !== null ||
			setupStep !== null ||
			nightCardDialog !== null ||
			seatMenuSeat !== null ||
			(current?.state.nomination !== undefined &&
				current.state.nomination.locked !== true)
		)
			renderJoinedView();
	} catch {
		// Pack is only needed for the storyteller picker.
	}
}

function ensureReferenceLoaded(): void {
	if (!current || referenceLoaded || referenceLoading) return;
	referenceLoading = true;
	const tableId = current.state.tableId;
	const token = current.token;
	void (async () => {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(tableId)}/reference`,
				{ headers: { Authorization: `Bearer ${token}` } },
			);
			if (!res.ok) return;
			const body = (await res.json()) as {
				characters?: ReferenceCharacter[];
			};
			if (current?.state.tableId !== tableId) return;
			referenceCharacters = Array.isArray(body.characters)
				? body.characters
				: [];
			referenceLoaded = true;
			if (
				current &&
				(nightCardDialog !== null ||
					playerNightCharacterPickerOpen ||
					guessPickerSeat !== null ||
					(rightPanelTab === "characters" || rightPanelTab === "night-order"))
			) {
				renderJoinedView();
			}
		} catch {
			// The reference loads again the next time Characters is opened.
		} finally {
			referenceLoading = false;
		}
	})();
}

function clearTable(): void {
	boardObserver?.disconnect();
	boardObserver = null;
	table.replaceChildren();
}

function stopComms(): void {
	const previous = comms;
	comms = null;
	if (!previous) return;
	previous.stop();
	const holder = window as unknown as {
		__clockinghamComms?: { getDiagnostics: () => Promise<CommsDiagnostics> };
	};
	delete holder.__clockinghamComms;
}

function closeSocket(): void {
	if (reconnectTimer !== null) {
		window.clearTimeout(reconnectTimer);
		reconnectTimer = null;
	}
	socketReady = false;
	const previous = socket;
	socket = null;
	if (previous) {
		previous.onopen = null;
		previous.onmessage = null;
		previous.onclose = null;
		previous.onerror = null;
		previous.close();
	}
}

function wsUrlForBase(base: string, tableId: string): string | null {
	let url: URL;
	try {
		url = new URL(base);
	} catch {
		return null;
	}
	let protocol: string;
	if (url.protocol === "https:") {
		protocol = "wss:";
	} else if (
		url.protocol === "http:" &&
		(url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
		url.port
	) {
		protocol = "ws:";
	} else {
		return null;
	}
	return `${protocol}//${url.host}/api/tables/${encodeURIComponent(tableId)}/ws`;
}

function localWsUrl(tableId: string): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	return `${protocol}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`;
}

function updateTunnelCandidates(tunnels: CommsTunnelAddresses): string[] {
	const previous = tunnelCandidates;
	const next = [tunnels.cloudflare, tunnels.localhostRun].filter(
		(candidate, index, list): candidate is string =>
			Boolean(candidate) && list.indexOf(candidate) === index,
	);
	const changed =
		next.length !== previous.length ||
		next.some((candidate, index) => candidate !== previous[index]);
	tunnelCandidates = next;
	if (changed) {
		const currentOrigin = currentBase ?? window.location.origin;
		const nextIndex = next.findIndex((candidate) => candidate !== currentOrigin);
		candidateCursor = Math.max(nextIndex, 0);
	}
	return previous;
}

function pickCandidate(): string | undefined {
	if (tunnelCandidates.length === 0) return undefined;
	for (let offset = 0; offset < tunnelCandidates.length; offset += 1) {
		const index = (candidateCursor + offset) % tunnelCandidates.length;
		const candidate = tunnelCandidates[index];
		if (candidate !== currentBase || tunnelCandidates.length === 1) {
			candidateCursor = (index + 1) % tunnelCandidates.length;
			return candidate;
		}
	}
	return tunnelCandidates[0];
}

function reconnectIfSocketNotOpen(): void {
	if (!current) return;
	if (socket && socket.readyState === WebSocket.OPEN) return;
	reconnectImmediately?.();
}

function requestLatencyPing(): void {
	if (!socket || socket.readyState !== WebSocket.OPEN) return;
	pingSentAt = Date.now();
	socket.send(JSON.stringify({ type: "ping" }));
}

function handleSocketTunnelUpdate(tunnels: CommsTunnelAddresses): void {
	updateTunnelCandidates(tunnels);
	comms?.broadcastTunnelUpdate(tunnels);
	reconnectIfSocketNotOpen();
}

function handlePeerTunnelUpdate(tunnels: CommsTunnelAddresses): void {
	const previous = updateTunnelCandidates(tunnels);
	if (!current) return;
	const socketOpen = socket?.readyState === WebSocket.OPEN;
	if (
		!socketOpen &&
		!redirecting &&
		previous.includes(window.location.origin)
	) {
		redirecting = true;
		const url = `${tunnels.cloudflare}/t/${encodeURIComponent(current.state.tableId)}#token=${encodeURIComponent(current.token)}`;
		window.location.replace(url);
		return;
	}
	reconnectIfSocketNotOpen();
}

function subscribe(tableId: string, token: string): void {
	closeSocket();
	tunnelCandidates = [];
	candidateCursor = 0;
	currentBase = null;
	const connect = (base?: string) => {
		const tunnelUrl = base ? wsUrlForBase(base, tableId) : null;
		currentBase = tunnelUrl ? (base ?? null) : null;
		const ws = new WebSocket(tunnelUrl ?? localWsUrl(tableId));
		socket = ws;
		ws.onopen = () => {
			if (socket !== ws) return;
			ws.send(JSON.stringify({ type: "auth", token }));
		};
		ws.onmessage = (event) => {
			if (socket !== ws || !current) return;
			try {
				const message = JSON.parse(String(event.data)) as {
					type?: string;
					view?: PublicTableState;
					tunnels?: unknown;
					peerId?: string;
					iceServers?: CommsIceServer[];
					peers?: string[];
					from?: string;
					to?: string;
					size?: unknown;
					signal?: unknown;
					allowedPeers?: string[];
					sendPeers?: string[];
					quietPeers?: string[];
					codec?: unknown;
					sampleRate?: unknown;
					data?: unknown;
					clientMessageId?: string;
					code?: string;
					message?: string;
					token?: string;
					participant?: { role?: TokenRole };
				};
				if (message.type === "ack" || message.type === "reject") {
					if (
						message.type === "ack" &&
						typeof message.token === "string" &&
						current
					) {
						current.token = message.token;
						if (message.participant?.role) {
							current.role = message.participant.role;
						}
						const stored = readStored(current.state.tableId);
						writeStored(current.state.tableId, {
							tableId: current.state.tableId,
							token: message.token,
							name: current.name,
							pronouns: stored?.pronouns ?? "",
							mic: stored?.mic ?? false,
						});
					}
					let nightCardAcked = false;
					let playerNightReplyAcked = false;
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === pendingCommandId
					) {
						pendingCommandId = null;
						mutating = false;
					}
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === pendingNightCardSendId
					) {
						pendingNightCardSendId = null;
						if (message.type === "ack") {
							nightCardDialog = null;
							nightCardAcked = true;
						}
					}
					if (typeof message.clientMessageId === "string") {
						const openCards = pendingPlayerNightOpen.get(
							message.clientMessageId,
						);
						if (openCards) {
							pendingPlayerNightOpen.delete(message.clientMessageId);
							if (message.type === "reject") {
								for (const cardId of openCards) {
									playerNightOpenRequested.delete(cardId);
								}
							}
						}
					}
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === pendingPlayerNightReplyId
					) {
						pendingPlayerNightReplyId = null;
						if (message.type === "ack") {
							playerNightPanelOpen = false;
							playerNightResponse = [];
							playerNightPickMode = false;
							playerNightCharacterPickerOpen = false;
							playerNightCustomOpen = false;
							playerNightReplyAcked = true;
						}
					}
					if (message.type === "reject") {
						showNotice(
							typeof message.message === "string" && message.message
								? message.message
								: "That action could not be completed.",
						);
					} else if (notice || nightCardAcked || playerNightReplyAcked) {
						if (notice) clearNotice();
						renderJoinedView();
					}
					return;
				}
				if (message.type === "new_game") {
					resetForNewGame();
					if (current?.role === "storyteller") {
						void loadPack(current.state.tableId, current.token);
					}
					return;
				}
				if (message.type === "welcome") {
					const tunnels = parseTunnelAddresses(message.tunnels);
					if (tunnels) updateTunnelCandidates(tunnels);
					socketReady = true;
					for (const frame of commandQueue.splice(0)) ws.send(frame);
					ws.send(
						JSON.stringify({
							type: "preferences",
							hearSquareQuietly: hearSquareQuietlyEnabled(),
						}),
					);
					pingSentAt = Date.now();
					ws.send(JSON.stringify({ type: "ping" }));
				}
				if (message.type === "recall") {
					recallActive = true;
					if (recallTimer !== null) window.clearTimeout(recallTimer);
					recallTimer = window.setTimeout(() => {
						recallTimer = null;
						recallActive = false;
						if (current) renderJoinedView();
					}, 4000);
					renderJoinedView();
					return;
				}
				if (message.type === "pong") {
					if (pingSentAt !== null) {
						latencyMs = Math.max(0, Math.round(Date.now() - pingSentAt));
						pingSentAt = null;
						if (current && usersOpen) {
							const connection = table.querySelector<HTMLElement>(
								".users-connection",
							);
							if (connection) {
								connection.replaceChildren(
									el("span", "connection-dot"),
									`Connected · ${latencyMs} ms`,
								);
							}
						}
					}
					return;
				}
				if (
					message.type === "envelope" &&
					typeof message.from === "string" &&
					typeof message.to === "string" &&
					typeof message.size === "number"
				) {
					spawnEnvelopeAnimation(message.from, message.to, message.size);
					return;
				}
				if (message.type === "tunnel_update") {
					const tunnels = parseTunnelAddresses(message.tunnels);
					if (tunnels) handleSocketTunnelUpdate(tunnels);
					return;
				}
				if (
					message.type === "comms_welcome" &&
					comms &&
					typeof message.peerId === "string"
				) {
					comms.handleWelcome({
						peerId: message.peerId,
						iceServers: message.iceServers ?? [],
						peers: message.peers ?? [],
					});
					return;
				}
				if (message.type === "comms_peers" && comms) {
					comms.handlePeers(message.peers ?? []);
					return;
				}
				if (message.type === "comms_policy" && comms) {
					comms.handlePolicy(
						Array.isArray(message.allowedPeers) ? message.allowedPeers : [],
						Array.isArray(message.sendPeers) ? message.sendPeers : undefined,
						Array.isArray(message.quietPeers) ? message.quietPeers : undefined,
					);
					return;
				}
				if (
					message.type === "comms_signal" &&
					comms &&
					typeof message.from === "string"
				) {
					comms.handleSignal(message.from, message.signal);
					return;
				}
				if (
					message.type === "comms_audio" &&
					comms &&
					typeof message.from === "string"
				) {
					comms.handleAudio(message.from, {
						codec: message.codec,
						sampleRate: message.sampleRate,
						data: message.data,
					});
					return;
				}
				if (
					(message.type === "welcome" || message.type === "event") &&
					message.view?.tableId === current.state.tableId
				) {
					reconnectAttempt = 0;
					if (JSON.stringify(current.state) !== JSON.stringify(message.view)) {
						boardFadeAllowed = message.type === "event";
						current.state = message.view;
						syncIncomingText(message.view.text);
						renderJoinedView();
					}
				}
			} catch {
				// Ignore a malformed frame; the next event resyncs.
			}
		};
		ws.onclose = (event) => {
			if (socket !== ws) return;
			socket = null;
			socketReady = false;
			if (pendingCommandId !== null) {
				pendingCommandId = null;
				mutating = false;
			}
			pendingNightCardSendId = null;
			pendingPlayerNightReplyId = null;
			for (const cardIds of pendingPlayerNightOpen.values()) {
				for (const cardId of cardIds) {
					playerNightOpenRequested.delete(cardId);
				}
			}
			pendingPlayerNightOpen = new Map();
			if (!current || current.state.tableId !== tableId) return;
			if (event.code === 4401) {
				const leaving = current;
				current = null;
				reconnectImmediately = null;
				stopComms();
				renderJoinScreen(leaving.state, readStored(tableId), null);
				return;
			}
			if (navigator.onLine === false) {
				window.addEventListener(
					"online",
					() => {
						if (
							current?.state.tableId === tableId &&
							(!socket || socket.readyState !== WebSocket.OPEN)
						) {
							reconnectAttempt = 0;
							connect(pickCandidate());
						}
					},
					{ once: true },
				);
				return;
			}
			const delay =
				Math.min(5000, 250 * 2 ** Math.min(reconnectAttempt, 5)) +
				Math.random() * 250;
			reconnectAttempt += 1;
			reconnectTimer = window.setTimeout(() => {
				reconnectTimer = null;
				if (current?.state.tableId === tableId) connect(pickCandidate());
			}, delay);
		};
	};
	reconnectImmediately = () => {
		closeSocket();
		if (!current || current.state.tableId !== tableId) return;
		connect(pickCandidate());
	};
	connect();
}

function startJoined(
	state: PublicTableState,
	token: string,
	name: string,
	role: TokenRole,
	mic: boolean,
): void {
	stopComms();
	current = { state, token, name, role };
	packCharacters = [];
	setupStep = null;
	editorState = null;
	reminderPickerSeat = null;
	expandedReminderSeat = null;
	reminderPopupSeat = null;
	selectedReminderId = null;
	seatMenuSeat = null;
	ghostVotesSeat = null;
	nominationsOpen = false;
	storytellerMenuName = null;
	alignmentPickerSeat = null;
	unseatConfirmSeat = null;
	undoAction = null;
	nightCardDialog = null;
	grimoireCopyEditor = null;
	playerGrimoireCopy = null;
	pendingNightCardSendId = null;
	pendingPlayerNightReplyId = null;
	playerNightResponse = [];
	playerNightPickMode = false;
	playerNightCharacterPickerOpen = false;
	playerNightCustomOpen = false;
	playerNightKnownCardIds = new Set(
		(state.nightCards ?? []).map((card) => card.id),
	);
	playerNightOpenRequested = new Set();
	pendingPlayerNightOpen = new Map();
	playerNightPanelOpen =
		role === "player" &&
		(state.nightCards ?? []).some(
			(card) => card.nightNumber === (state.nightNumber ?? 0),
		);
	shortcutsOpen = false;
	leaveConfirm = false;
	chatIconsOpen = false;
	victoryPanelOpen = false;
	newGameDialogOpen = false;
	activeTextTab = null;
	textTabChosen = false;
	textDraft = "";
	focusTextInput = false;
	textUnread = {};
	seenTextMessageIds = new Set(
		(state.text?.messages ?? []).map((message) => message.id),
	);
	conversationAddMenuOpen = false;
	recallActive = false;
	if (recallTimer !== null) {
		window.clearTimeout(recallTimer);
		recallTimer = null;
	}
	sidebarHidden = false;
	sheetOpen = false;
	voiceTab = "voice";
	rightPanelOpen = false;
	rightPanelTab = "night-order";
	nightOrderTab = null;
	usersOpen = false;
	toolbarMoreOpen = false;
	referenceCharacters = [];
	referenceLoaded = false;
	referenceLoading = false;
	playerNightGuesses = {};
	guessPickerSeat = null;
	latencyMs = null;
	pingSentAt = null;
	copyFeedback = false;
	if (copyTimer !== null) window.clearTimeout(copyTimer);
	copyTimer = null;
	notice = null;
	if (noticeTimer !== null) window.clearTimeout(noticeTimer);
	noticeTimer = null;
	mutating = false;
	socketReady = false;
	pendingCommandId = null;
	commandQueue = [];
	if (!scenarioMode) {
		const transport = createComms({
			mic,
			sendSignal: (to: string, signal: CommsSignal) => {
				if (socket?.readyState === WebSocket.OPEN) {
					socket.send(JSON.stringify({ type: "comms_signal", to, signal }));
				}
			},
			sendAudio: (to: string, frame: CommsAudioFrame) => {
				if (
					socket?.readyState === WebSocket.OPEN &&
					socket.bufferedAmount <= 65536
				) {
					socket.send(JSON.stringify({ type: "comms_audio", to, ...frame }));
				}
			},
			onUpdate: () => {
				if (current && comms) renderJoinedView();
			},
			onTunnelUpdate: (tunnels) => handlePeerTunnelUpdate(tunnels),
		});
		if (pushToTalkEnabled()) transport.setMuted(true);
		comms = transport;
		const holder = window as unknown as {
			__clockinghamComms?: {
				getDiagnostics: () => Promise<CommsDiagnostics>;
			};
		};
		holder.__clockinghamComms = {
			getDiagnostics: () => transport.getDiagnostics(),
		};
	}
	renderJoinedView();
	subscribe(state.tableId, token);
	if (role === "storyteller") void loadPack(state.tableId, token);
}

function renderJoinScreen(
	state: PublicTableState,
	remembered: StoredSession | null,
	hostToken: string | null,
): void {
	clearTable();
	const panel = document.createElement("div");
	panel.className = "panel join-screen";
	panel.dataset.testid = "join-screen";

	const heading = document.createElement("h1");
	heading.textContent = state.name;

	const subtitle = document.createElement("p");
	subtitle.className = "subtitle";
	const parts: string[] = [];
	if (state.storytellerName) parts.push(`Storyteller: ${state.storytellerName}`);
	parts.push(state.scriptName);
	parts.push(seatSummary(state));
	subtitle.textContent = parts.join(" · ");

	const form = document.createElement("form");
	form.className = "form";
	form.noValidate = true;

	const nameLabel = document.createElement("label");
	nameLabel.htmlFor = "display-name";
	nameLabel.textContent = "Display name";
	const nameInput = document.createElement("input");
	nameInput.id = "display-name";
	nameInput.name = "name";
	nameInput.required = true;
	nameInput.value = remembered?.name ?? "";

	const pronounsLabel = document.createElement("label");
	pronounsLabel.htmlFor = "pronouns";
	pronounsLabel.textContent = "Pronouns (optional)";
	const pronounsInput = document.createElement("input");
	pronounsInput.id = "pronouns";
	pronounsInput.name = "pronouns";
	pronounsInput.value = remembered?.pronouns ?? "";

	let errorElement: HTMLElement | null = null;
	function showError(message: string): void {
		if (!errorElement) {
			errorElement = document.createElement("p");
			errorElement.className = "error";
			errorElement.setAttribute("role", "alert");
			form.append(errorElement);
		}
		errorElement.textContent = message;
	}

	let joining = false;
	const joinButtons: HTMLButtonElement[] = [];
	function setBusy(busy: boolean): void {
		for (const button of joinButtons) button.disabled = busy;
	}

	async function join(role: TokenRole, mic: boolean): Promise<void> {
		if (joining) return;
		joining = true;
		setBusy(true);
		if (errorElement) {
			errorElement.remove();
			errorElement = null;
		}
		const name = nameInput.value;
		const pronouns = pronounsInput.value;
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/join`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name,
						pronouns,
						role,
						hostToken: role === "storyteller" ? hostToken : undefined,
					}),
				},
			);
			const body = (await res.json()) as {
				token?: string;
				participant?: PublicParticipant;
				table?: PublicTableState;
				message?: string;
			};
			if (!res.ok || !body.token || !body.participant || !body.table) {
				showError(body.message ?? "Could not join this table.");
				return;
			}
			writeStored(body.table.tableId, {
				tableId: body.table.tableId,
				token: body.token,
				name: body.participant.name,
				pronouns: body.participant.pronouns ?? "",
				mic,
			});
			stripHostToken();
			startJoined(
				body.table,
				body.token,
				body.participant.name,
				body.participant.role,
				mic,
			);
		} catch {
			showError("Could not reach the host. Check the link and try again.");
		} finally {
			joining = false;
			setBusy(false);
		}
	}

	const primary = document.createElement("button");
	primary.type = "submit";
	primary.className = "primary";
	primary.textContent = "Join";
	joinButtons.push(primary);
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		void join("player", true);
	});

	const micNote = document.createElement("p");
	micNote.className = "note";
	micNote.textContent = "Turns on your microphone and starts audio";

	const noMic = document.createElement("button");
	noMic.type = "button";
	noMic.className = "secondary";
	noMic.textContent = "Join without microphone";
	noMic.addEventListener("click", () => void join("player", false));
	joinButtons.push(noMic);

	const spectator = document.createElement("button");
	spectator.type = "button";
	spectator.className = "secondary outline";
	spectator.textContent = "Watch as spectator";
	spectator.addEventListener("click", () => void join("spectator", false));
	joinButtons.push(spectator);

	const secondaryRow = document.createElement("div");
	secondaryRow.className = "secondary-row";
	secondaryRow.append(noMic, spectator);

	form.append(
		nameLabel,
		nameInput,
		pronounsLabel,
		pronounsInput,
		primary,
		micNote,
		secondaryRow,
	);

	if (hostToken) {
		const storyteller = document.createElement("button");
		storyteller.type = "button";
		storyteller.className = "secondary";
		storyteller.textContent = "Join as Storyteller";
		storyteller.addEventListener("click", () => void join("storyteller", true));
		joinButtons.push(storyteller);
		form.append(storyteller);
	}

	const footer = document.createElement("p");
	footer.className = "note";
	footer.textContent =
		"After joining you pick a seat. This browser remembers your name and seat for this link.";

	panel.append(heading, subtitle, form, footer);
	table.append(panel);
}

function showNotice(message: string): void {
	notice = message;
	if (noticeTimer !== null) window.clearTimeout(noticeTimer);
	noticeTimer = window.setTimeout(() => {
		noticeTimer = null;
		notice = null;
		if (current) renderJoinedView();
	}, 4000);
	renderJoinedView();
}

function clearNotice(): void {
	notice = null;
	if (noticeTimer !== null) window.clearTimeout(noticeTimer);
	noticeTimer = null;
}

function nextClientMessageId(): string {
	commandCounter += 1;
	return `${Date.now().toString(36)}-${commandCounter}-${Math.random()
		.toString(36)
		.slice(2, 8)}`;
}

function seatAction(
	command: "seat.add" | "seat.remove" | "seat.claim",
	payload: Record<string, unknown> = {},
): void {
	if (!current || mutating) return;
	const clientMessageId = nextClientMessageId();
	const frame = JSON.stringify({
		type: "command",
		command,
		payload,
		clientMessageId,
	});
	mutating = true;
	pendingCommandId = clientMessageId;
	if (socket && socket.readyState === WebSocket.OPEN && socketReady) {
		socket.send(frame);
	} else {
		commandQueue.push(frame);
	}
}

function sendCommand(
	command: string,
	payload: Record<string, unknown>,
): string {
	const clientMessageId = nextClientMessageId();
	if (!current) return clientMessageId;
	const frame = JSON.stringify({
		type: "command",
		command,
		payload,
		clientMessageId,
	});
	if (socket && socket.readyState === WebSocket.OPEN && socketReady) {
		socket.send(frame);
	} else {
		commandQueue.push(frame);
	}
	return clientMessageId;
}

function assignTokenToSeat(
	seatNumber: number,
	slot: "official" | "shown",
	token: CharacterToken,
	notify: boolean | null = null,
): void {
	const seatData = current?.state.seats?.find(
		(seat) => seat.seatNumber === seatNumber,
	);
	const official = seatData?.character;
	const shown = seatData?.shownCharacter ?? official;
	const notifyPayload = notify === null ? {} : { notify };
	if (slot === "official") {
		if (official && shown && shown.id !== official.id) {
			sendCommand("character.assign", {
				seatNumber,
				character: token,
				shownCharacter: shown,
				...notifyPayload,
			});
		} else {
			sendCommand("character.assign", {
				seatNumber,
				character: token,
				...notifyPayload,
			});
		}
		return;
	}
	if (official) {
		sendCommand("character.assign", {
			seatNumber,
			character: official,
			shownCharacter: token,
			...notifyPayload,
		});
	} else {
		sendCommand("character.assign", {
			seatNumber,
			character: token,
			...notifyPayload,
		});
	}
}

function notifyToggle(): { label: HTMLLabelElement; input: HTMLInputElement } {
	const label = el("label", "notify-player-toggle");
	const input = document.createElement("input");
	input.type = "checkbox";
	input.dataset.testid = "notify-player";
	label.append(input, document.createTextNode(" Notify player"));
	return { label, input };
}

function slugify(name: string): string {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "off-pack"
	);
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function sendRoom(room: string): void {
	if (socket?.readyState === WebSocket.OPEN) {
		socket.send(JSON.stringify({ type: "set_room", room }));
	}
}

function sendChat(action: string, payload: Record<string, unknown> = {}): void {
	if (!current) return;
	const frame = JSON.stringify({ type: "chat", action, ...payload });
	if (socket && socket.readyState === WebSocket.OPEN && socketReady) {
		socket.send(frame);
	} else {
		commandQueue.push(frame);
	}
}

function sendTextFrame(payload: Record<string, unknown>): void {
	if (!current) return;
	const frame = JSON.stringify({ type: "text", action: "send", ...payload });
	if (socket && socket.readyState === WebSocket.OPEN && socketReady) {
		socket.send(frame);
	} else {
		commandQueue.push(frame);
	}
}

function syncIncomingText(nextText: TextView | undefined): void {
	if (!current || !nextText) return;
	for (const message of nextText.messages) {
		if (seenTextMessageIds.has(message.id)) continue;
		seenTextMessageIds.add(message.id);
		if (message.from === current.name) continue;
		if (message.tab !== activeTextTab) {
			textUnread[message.tab] = (textUnread[message.tab] ?? 0) + 1;
		}
	}
}

function lastReceivedWhisperTab(
	state: PublicTableState,
	meName: string,
): string | null {
	const tabs = new Set(state.text?.tabs ?? []);
	const messages = state.text?.messages ?? [];
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (
			message.kind === "whisper" &&
			message.from !== meName &&
			tabs.has(message.tab)
		) {
			return message.tab;
		}
	}
	return null;
}

function updateTextFades(): void {
	const now = Date.now();
	for (const row of document.querySelectorAll<HTMLElement>(
		'[data-testid="text-message"][data-fade-timestamp]',
	)) {
		const timestamp = Number(row.dataset.fadeTimestamp);
		if (!Number.isFinite(timestamp)) continue;
		const age = now - timestamp;
		if (age >= 120_000) {
			row.remove();
			continue;
		}
		row.dataset.faded = age >= 60_000 ? "true" : "false";
	}
}

function spawnEnvelopeAnimation(
	from: string,
	to: string,
	size: number,
): void {
	if (!current) return;
	const seatOf = (name: string): number | null =>
		current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.name === name &&
				participant.seatNumber !== null,
		)?.seatNumber ?? null;
	const fromSeat = seatOf(from);
	const toSeat = seatOf(to);
	if (fromSeat === null || toSeat === null) return;
	const fromTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${fromSeat}"] [data-testid="seat-tile"]`,
	);
	const toTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${toSeat}"] [data-testid="seat-tile"]`,
	);
	if (!fromTile || !toTile) return;
	const start = fromTile.getBoundingClientRect();
	const end = toTile.getBoundingClientRect();
	const startX = start.left + start.width / 2;
	const startY = start.top + start.height / 2;
	const dx = end.left + end.width / 2 - startX;
	const dy = end.top + end.height / 2 - startY;
	const reduced =
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	const clamped = Math.max(0, Math.min(size, 180));
	const count = reduced
		? 1
		: Math.max(1, Math.min(6, 1 + Math.floor(clamped / 30)));
	const fontSize = reduced
		? 10
		: Math.max(12, Math.min(34, 12 + clamped * 0.12));
	const duration = reduced
		? 250
		: Math.max(700, Math.min(1600, 700 + clamped * 6));
	for (let index = 0; index < count; index += 1) {
		const node = el("span", "flying-envelope", "✉");
		node.dataset.testid = "flying-envelope";
		node.setAttribute("aria-hidden", "true");
		node.style.left = `${startX}px`;
		node.style.top = `${startY}px`;
		node.style.fontSize = `${Math.max(8, fontSize - (index % 2) * 2)}px`;
		document.body.append(node);
		const delay = reduced ? 0 : index * 70;
		const offset = (index - (count - 1) / 2) * 8;
		if (typeof node.animate === "function") {
			const animation = node.animate(
				[
					{
						transform:
							"translate(-50%, -50%) translate(0, 0) scale(0.75)",
						opacity: 0.9,
					},
					{
						transform: `translate(-50%, -50%) translate(${dx}px, ${dy + offset}px) scale(1)`,
						opacity: 0,
					},
				],
				{ duration, delay, easing: "ease-in-out", fill: "both" },
			);
			animation.onfinish = () => node.remove();
			animation.oncancel = () => node.remove();
		}
		window.setTimeout(() => node.remove(), duration + delay + 80);
	}
}

function requestCountdownSeconds(expiresAt: number): number {
	return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

function updateRequestCountdowns(): void {
	for (const countdown of document.querySelectorAll<HTMLElement>(
		'[data-testid="request-countdown"]',
	)) {
		const expiresAt = Number(countdown.dataset.expiresAt);
		if (!Number.isFinite(expiresAt)) continue;
		const remainingMs = Math.max(0, expiresAt - Date.now());
		countdown.textContent = `${Math.ceil(remainingMs / 1000)}s`;
		const card = countdown.closest<HTMLElement>('[data-testid="request-card"]');
		const progress = card?.querySelector<HTMLElement>(
			'[data-testid="request-progress"]',
		);
		if (progress) {
			progress.style.width = `${Math.max(0, Math.min(100, (remainingMs / 10_000) * 100))}%`;
		}
	}
}

function renderRequestNodes(state: PublicTableState): HTMLElement[] {
	const nodes: HTMLElement[] = [];
	for (const request of state.requests ?? []) {
		const card = el("div", "request-card");
		card.dataset.testid = "request-card";
		card.dataset.direction = request.direction;
		card.dataset.name = request.name;
		card.append(
			el(
				"strong",
				undefined,
				request.direction === "incoming"
					? `${request.name} wants to talk`
					: `Asked ${request.name}`,
			),
		);
		const meta = el("div", "request-meta");
		const countdown = el(
			"span",
			"request-countdown",
			`${requestCountdownSeconds(request.expiresAt)}s`,
		);
		countdown.dataset.testid = "request-countdown";
		countdown.dataset.expiresAt = String(request.expiresAt);
		meta.append(countdown);
		card.append(meta);
		const progress = el("div", "request-progress");
		progress.dataset.testid = "request-progress";
		progress.style.width = `${Math.max(
			0,
			Math.min(
				100,
				((request.expiresAt - Date.now()) / 10_000) * 100,
			),
		)}%`;
		card.append(progress);
		const actions = el("div", "request-actions");
		if (request.direction === "incoming") {
			const accept = el("button", "primary", "Accept");
			accept.type = "button";
			accept.dataset.testid = "request-accept";
			accept.addEventListener("click", () => {
				sendChat("accept", { requestId: request.id });
			});
			const decline = el("button", "secondary", "Decline");
			decline.type = "button";
			decline.dataset.testid = "request-decline";
			decline.addEventListener("click", () => {
				sendChat("decline", { requestId: request.id });
			});
			actions.append(accept, decline);
		} else {
			const cancel = el("button", "secondary", "Cancel");
			cancel.type = "button";
			cancel.dataset.testid = "request-cancel";
			cancel.addEventListener("click", () => {
				sendChat("cancel", { requestId: request.id });
			});
			actions.append(cancel);
		}
		card.append(actions);
		nodes.push(card);
	}
	return nodes;
}

function renderConversationNodes(state: PublicTableState): HTMLElement[] {
	const nodes: HTMLElement[] = [];
	for (const conversation of state.conversations ?? []) {
		const row = el("button", "conversation-row");
		row.type = "button";
		row.dataset.testid = "conversation-row";
		if (conversation.current === true) row.dataset.current = "true";
		if (conversation.listening === true) row.dataset.listening = "true";
		row.append(
			el(
				"span",
				"conversation-names",
				conversation.members.map((member) => member.name).join(", "),
			),
		);
		row.addEventListener("click", () => {
			if (current?.role === "storyteller") {
				sendChat("join", { conversationId: conversation.id });
			} else if (current?.role === "spectator") {
				sendChat("listen", { conversationId: conversation.id });
			}
		});
		nodes.push(row);
	}
	return nodes;
}

function renderVoicePanel(state: PublicTableState, me: PublicParticipant): HTMLElement {
	const shell = el("aside", "voice-panel");
	const panel = el("div", "voice-content");
	panel.dataset.testid = "voice-panel";
	const audioSnapshot = comms?.getSnapshot() ?? {
		hasMic: false,
		muted: false,
		deafened: false,
		connectedPeers: 0,
		relayedPeers: 0,
		relayedPeerIds: [],
		selfSpeaking: false,
		speakingPeerIds: [],
	};
	panel.dataset.audioPeers = String(audioSnapshot.connectedPeers);
	panel.dataset.relayedPeers = String(audioSnapshot.relayedPeers);

	const header = el("div", "voice-header");
	header.append(el("h2", undefined, "Voice"));
	const hide = el("button", "icon-button", "‹");
	hide.type = "button";
	hide.dataset.action = "hide-panel";
	hide.setAttribute("aria-label", "Hide panel");
	hide.addEventListener("click", () => {
		sidebarHidden = true;
		sheetOpen = false;
		renderJoinedView();
	});
	header.append(hide);
	panel.append(header);

	const myRoom = me.room ?? "square";

	if (audioSnapshot.hasMic) {
		const mute = el(
			"button",
			"secondary voice-mute",
			audioSnapshot.muted ? "Unmute" : "Mute",
		);
		mute.type = "button";
		mute.dataset.action = "toggle-mute";
		mute.setAttribute("aria-pressed", String(audioSnapshot.muted));
		mute.addEventListener("click", () => {
			const snapshot = comms?.getSnapshot();
			if (snapshot) comms?.setMuted(!snapshot.muted);
		});
		panel.append(mute);
	}

	const requestNodes = renderRequestNodes(state);
	if (requestNodes.length > 0) {
		panel.append(el("h3", "section-title", "Requests"));
		panel.append(...requestNodes);
	}
	panel.append(el("h3", "section-title", "Private Conversations"));
	const conversationNodes = renderConversationNodes(state);
	if (conversationNodes.length === 0) {
		panel.append(el("p", "muted", "None yet"));
	} else {
		panel.append(...conversationNodes);
	}

	panel.append(el("h3", "section-title", "Rooms"));
	const rooms = el("div", "rooms");
	const roomRow = (room: string, label: string) => {
		const row = el("button", "room-row");
		row.type = "button";
		row.dataset.action = `room-${room}`;
		const members = state.participants
			.filter(
				(p) =>
					p.role !== "spectator" &&
					(p.room ?? "square") === room,
			)
			.map((p) => p.name);
		row.append(
			el("span", undefined, label),
			el(
				"span",
				"muted",
				members.length > 0 ? members.join(", ") : "empty",
			),
		);
		row.addEventListener("click", () => sendRoom(room));
		return row;
	};
	if (myRoom !== "square") rooms.append(roomRow("square", "Town square"));
	for (const room of state.rooms ?? []) {
		rooms.append(roomRow(room, room));
	}
	panel.append(rooms);
	panel.append(el("h3", "text-title", "Text"));

	shell.append(panel, renderTextPanel(state, me));

	return shell;
}

function renderTextPanel(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const panel = el("section", "text-section text-panel");
	panel.dataset.testid = "text-panel";
	const panelTitle = el("h3", "text-title text-panel-title", "Text");
	panel.append(panelTitle);
	const textState = state.text;
	const tabs = textState?.tabs ?? [];
	if (activeTextTab === null) {
		const preferred =
			me.role === "player"
				? lastReceivedWhisperTab(state, me.name)
				: null;
		activeTextTab =
			preferred ??
			(tabs.includes("Public") ? "Public" : (tabs[0] ?? null));
	}
	const active = activeTextTab;
	const tabRow = el("div", "text-tabs");
	for (const name of tabs) {
		const tab = el("button", "text-tab", name);
		tab.type = "button";
		tab.dataset.testid = "text-tab";
		tab.dataset.tab = name;
		if (name === active) tab.dataset.current = "true";
		const unread = textUnread[name] ?? 0;
		if (unread > 0) {
			tab.dataset.unread = String(unread);
			tab.append(el("span", "text-tab-unread", String(unread)));
		}
		tab.addEventListener("click", () => {
			activeTextTab = name;
			textTabChosen = true;
			textDraft = "";
			delete textUnread[name];
			focusTextInput = true;
			renderJoinedView();
		});
		tabRow.append(tab);
	}
	panel.append(tabRow);

	const list = el("div", "text-messages");
	const now = Date.now();
	for (const message of textState?.messages ?? []) {
		if (message.tab !== active) continue;
		const playerFades =
			me.role === "player" &&
			(message.kind === "whisper" || message.kind === "thread");
		let faded = false;
		if (playerFades) {
			const age = now - message.timestamp;
			if (age >= 120_000) continue;
			faded = age >= 60_000;
		}
		const row = el("div", "text-message");
		row.dataset.testid = "text-message";
		if (message.from === me.name) row.classList.add("own");
		if (playerFades) {
			row.dataset.faded = faded ? "true" : "false";
			row.dataset.fadeTimestamp = String(message.timestamp);
		}
		if (active === "Whispers" && message.kind === "whisper") {
			const from = el("span", "text-message-from");
			from.append(
				el("strong", undefined, message.from),
				document.createTextNode(" → "),
				el("strong", undefined, message.to ?? ""),
			);
			row.append(from);
		} else if (message.kind === "thread" || message.kind === "whisper") {
			const from = el("span", "text-message-from");
			from.append(
				el("strong", undefined, message.from),
				document.createTextNode(": "),
			);
			row.append(from);
		}
		row.append(el("span", "text-message-text", message.text));
		const time = el(
			"span",
			"text-message-time",
			new Date(message.timestamp).toLocaleTimeString([], {
				hour: "2-digit",
				minute: "2-digit",
			}),
		);
		time.dataset.testid = "text-message-time";
		row.append(time);
		list.append(row);
	}
	panel.append(list);

	const standardTab =
		active === null ||
		active === "Whispers" ||
		(me.role === "spectator" && active === "Public");
	const revealActive =
		state.reveal !== undefined && state.reveal.phase !== "countdown";
	if (!standardTab && active !== null && !revealActive) {
		const recipient =
			active === "Public" || active === "Spectators" ? null : active;
		const composer = el("div", "whisper-composer");
		composer.dataset.testid = "whisper-composer";
		if (recipient !== null) composer.dataset.recipient = recipient;
		const labelText =
			recipient === null
				? `Message ${active}`
				: me.role === "storyteller"
					? `Message ${recipient}`
					: `Whisper to ${recipient}`;
		const label = el("label", undefined, labelText);
		const input = el("input", "whisper-input");
		input.type = "text";
		input.dataset.testid = "text-input";
		input.placeholder = recipient ? `Message ${recipient}` : `Message ${active}`;
		input.setAttribute("aria-label", labelText);
		input.value = textDraft;
		input.addEventListener("input", () => {
			textDraft = input.value;
		});
		const send = el("button", "primary text-send", "Send");
		send.type = "button";
		send.dataset.testid = "text-send";
		const submit = () => {
			const value = input.value;
			if (!value.trim() || activeTextTab === null) return;
			if (activeTextTab === "Public") {
				sendTextFrame({ channel: "public", text: value });
			} else if (activeTextTab === "Spectators") {
				sendTextFrame({ channel: "spectators", text: value });
			} else {
				sendTextFrame({ to: activeTextTab, text: value });
			}
			textDraft = "";
			input.value = "";
		};
		send.addEventListener("click", submit);
		input.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			submit();
		});
		composer.append(label, input, send);
		panel.append(composer);
	}
	return panel;
}

function renderConversationOverlay(
	conversation: ChatConversationView,
	state: PublicTableState,
	me: PublicParticipant,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): HTMLElement {
	const overlay = el("div", "conversation-overlay");
	overlay.dataset.testid = "conversation-overlay";
	const memberCount = conversation.members.filter(
		(member) => member.role !== "spectator",
	).length;
	const members = el(
		"div",
		`conversation-members layout-${Math.min(memberCount, 4)}`,
	);
	for (const member of conversation.members) {
		if (member.role === "spectator") continue;
		const square = el("div", "conversation-member");
		square.dataset.testid = "conversation-member";
		square.dataset.name = member.name;
		const isMe = member.name === me.name && member.role === me.role;
		let speaking = false;
		if (isMe) {
			speaking = selfSpeaking;
		} else {
			const participant = state.participants.find(
				(candidate) =>
					candidate.name === member.name && candidate.role === member.role,
			);
			speaking = Boolean(
				participant?.peerId &&
					speakingPeerIds.includes(participant.peerId),
			);
		}
		if (speaking) square.classList.add("speaking");
		square.append(
			el("span", "conversation-member-initials", initials(member.name)),
			el("span", "conversation-member-name", member.name),
		);
		members.append(square);
	}
	overlay.append(members);
	const actions = el("div", "conversation-actions");
	const add = el("button", "primary conversation-add-player", "Add player");
	add.type = "button";
	add.dataset.testid = "conversation-add-player";
	add.addEventListener("click", () => {
		conversationAddMenuOpen = !conversationAddMenuOpen;
		renderJoinedView();
	});
	const leave = el(
		"button",
		"secondary conversation-leave",
		"Leave (Backspace)",
	);
	leave.type = "button";
	leave.dataset.testid = "conversation-leave";
	leave.addEventListener("click", () => {
		conversationAddMenuOpen = false;
		sendChat("leave", {});
	});
	actions.append(add, leave);
	overlay.append(actions);
	if (conversationAddMenuOpen) {
		const menu = el("div", "conversation-add-menu");
		menu.dataset.testid = "conversation-add-menu";
		const memberNames = new Set(
			conversation.members.map((member) => member.name.toLowerCase()),
		);
		for (const option of state.participants.filter(
			(participant) =>
				participant.role === "player" &&
				!memberNames.has(participant.name.toLowerCase()),
		)) {
			const button = el(
				"button",
				"conversation-add-option",
				option.name,
			);
			button.type = "button";
			button.dataset.testid = "conversation-add-option";
			button.dataset.name = option.name;
			button.addEventListener("click", () => {
				conversationAddMenuOpen = false;
				sendChat("request", { toName: option.name });
				renderJoinedView();
			});
			menu.append(button);
		}
		overlay.append(menu);
	}
	return overlay;
}

function renderCharacterReference(state: PublicTableState): HTMLElement {
	const reference = el("section", "character-reference");
	reference.dataset.testid = "character-reference";
	const header = el("div", "character-reference-header");
	header.append(
		el("h2", "character-reference-title", state.scriptName),
	);
	reference.append(header);
	const list = el("div", "character-reference-list");
	list.dataset.testid = "character-reference-list";
	for (const [type, headingText] of characterGroups) {
		const group = el("section", "reference-group");
		group.dataset.testid = "reference-group";
		group.dataset.type = type;
		group.append(el("h3", "reference-group-heading", headingText));
		for (const character of referenceCharacters.filter(
			(candidate) => candidate.type === type,
		)) {
			const entry = el("article", "reference-character");
			entry.dataset.testid = "reference-character";
			entry.dataset.characterId = character.id;
			const icon = el(
				"span",
				`reference-character-icon team-${character.type}`,
				initials(character.name),
			);
			icon.dataset.testid = "reference-character-icon";
			icon.setAttribute("aria-hidden", "true");
			const body = el("div", "reference-character-body");
			body.append(
				el("strong", "reference-character-name", character.name),
				el("p", "reference-character-ability", character.ability),
			);
			entry.append(icon, body);
			group.append(entry);
		}
		list.append(group);
	}
	reference.append(list);
	return reference;
}

function guessStoreKey(
	state: PublicTableState,
	me: PublicParticipant,
): string {
	return `${state.tableId}:${me.seatNumber ?? me.name}`;
}

function guessedCharacterForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
): string | null {
	const tableGuesses = playerNightGuesses[guessStoreKey(state, me)];
	if (!tableGuesses) return null;
	for (const [characterId, names] of Object.entries(tableGuesses)) {
		if (names.includes(occupantName)) return characterId;
	}
	return null;
}

function clearGuessForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
): void {
	const tableGuesses = playerNightGuesses[guessStoreKey(state, me)];
	if (!tableGuesses) return;
	for (const [id, names] of Object.entries(tableGuesses)) {
		const index = names.indexOf(occupantName);
		if (index >= 0) names.splice(index, 1);
		if (names.length === 0) delete tableGuesses[id];
	}
}

function setGuessForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
	characterId: string,
): void {
	clearGuessForSeat(state, me, occupantName);
	const key = guessStoreKey(state, me);
	let tableGuesses = playerNightGuesses[key];
	if (!tableGuesses) {
		tableGuesses = {};
		playerNightGuesses[key] = tableGuesses;
	}
	let names = tableGuesses[characterId];
	if (!names) {
		names = [];
		tableGuesses[characterId] = names;
	}
	names.push(occupantName);
}

function renderNightOrder(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const reference = el("section", "night-order");
	reference.dataset.testid = "night-order";
	const selected =
		nightOrderTab ?? (state.nightType === "other" ? "other" : "first");
	const header = el("div", "night-order-header");
	header.append(el("h2", "night-order-title", "Night order"));
	const tabs = el("div", "night-order-tabs");
	const tab = (label: string, value: "first" | "other", testid: string) => {
		const button = el(
			"button",
			selected === value ? "night-order-tab active" : "night-order-tab",
			label,
		);
		button.type = "button";
		button.dataset.testid = testid;
		button.setAttribute("aria-pressed", String(selected === value));
		button.addEventListener("click", () => {
			nightOrderTab = value;
			renderJoinedView();
		});
		return button;
	};
	tabs.append(
		tab("First night", "first", "night-order-tab-first"),
		tab("Other nights", "other", "night-order-tab-other"),
	);
	header.append(tabs);
	reference.append(header);
	const isPlayer = me.role === "player";
	const guessKey = guessStoreKey(state, me);
	// Spectators see the plain list, same as players without guesses or holders.

	const steps = el("div", "night-order-steps");
	const fixedStep = (stepId: string, label: string) => {
		const step = el("div", "night-order-step fixed", label);
		step.dataset.testid = "night-order-step";
		step.dataset.stepId = stepId;
		return step;
	};
	steps.append(fixedStep("dusk", "Dusk"));
	if (selected === "first") {
		steps.append(
			fixedStep("henchman-info", "Henchman info"),
			fixedStep("boss-monster-info", "Boss Monster info"),
		);
	}
	const roles = referenceCharacters
		.filter((character) => {
			const number = character.night?.[selected];
			return typeof number === "number" && number > 0;
		})
		.sort((a, b) => {
			const diff =
				(a.night?.[selected] ?? 0) - (b.night?.[selected] ?? 0);
			return diff !== 0 ? diff : a.id.localeCompare(b.id);
		});
	for (const character of roles) {
		const step = el("div", "night-order-step");
		step.dataset.testid = "night-order-step";
		step.dataset.characterId = character.id;
		step.append(el("span", "night-order-role", character.name));
		if (isPlayer) {
			// shortcut: guesses live in client memory keyed by table and seat; move to saved personal-board storage later.
			let tableGuesses = playerNightGuesses[guessKey];
			if (!tableGuesses) {
				tableGuesses = {};
				playerNightGuesses[guessKey] = tableGuesses;
			}
			for (const guess of tableGuesses[character.id] ?? []) {
				const item = el("span", "night-order-guess", guess);
				item.dataset.testid = "night-order-guess";
				step.append(item);
			}
		} else if (me.role === "storyteller") {
			const holderSeats = (state.seats ?? []).filter(
				(seat) => seat.character?.id === character.id,
			);
			const inPlay = holderSeats.length > 0;
			const complete =
				inPlay && holderSeats.every((seat) => seat.awake === true);
			const current =
				typeof state.lastWokenSeat === "number" &&
				holderSeats.some(
					(seat) => seat.seatNumber === state.lastWokenSeat,
				);
			step.dataset.inPlay = String(inPlay);
			step.dataset.complete = String(complete);
			step.dataset.current = String(current);
			if (!inPlay) step.classList.add("not-in-play");
			if (complete) step.classList.add("complete");
			if (current) step.classList.add("current");
			for (const seat of holderSeats) {
				const occupant = state.participants.find(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber === seat.seatNumber,
				);
				const holder = el(
					"button",
					seat.awake === true
						? "night-order-holder awake"
						: "night-order-holder",
					seat.awake === true && seat.wokenBy
						? `${occupant?.name ?? `Seat ${seat.seatNumber}`} · with ${seat.wokenBy}`
						: (occupant?.name ?? `Seat ${seat.seatNumber}`),
				);
				holder.type = "button";
				holder.dataset.testid = "night-order-holder";
				holder.dataset.seat = String(seat.seatNumber);
				holder.addEventListener("click", () =>
					sendCommand("seat.wake", {
						seatNumbers: [seat.seatNumber],
					}),
				);
				step.append(holder);
			}
			if (complete) {
				const mark = el("span", "night-order-complete", "✓");
				mark.dataset.testid = "night-order-complete";
				step.append(mark);
			}
		}
		steps.append(step);
	}
	steps.append(fixedStep("dawn", "Dawn"));
	reference.append(steps);
	return reference;
}

function renderRightPanel(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const panel = el("aside", "right-panel");
	panel.dataset.testid = "right-panel";
	if (me.role === "player" && me.seatNumber !== null) {
		const ownSeat = state.seats?.find(
			(seat) => seat.seatNumber === me.seatNumber,
		);
		if (ownSeat?.shownCharacter) {
			const card = el("section", "your-character");
			card.dataset.testid = "your-character";
			card.append(
				el("h2", undefined, "Your character"),
				el("strong", "your-character-name", ownSeat.shownCharacter.name),
			);
			if (ownSeat.alignment) {
				card.append(
					el(
						"span",
						`your-character-alignment team-${ownSeat.shownCharacter.type}`,
						ownSeat.alignment === "good" ? "Good" : "Evil",
					),
				);
			}
			panel.append(card);
		}
	}
	const header = el("div", "right-panel-header");
	const tabs = el("div", "right-panel-tabs");
	const tabButton = (label: string, tab: "characters" | "night-order") => {
		const button = el(
			"button",
			rightPanelTab === tab ? "right-tab active" : "right-tab",
		);
		button.type = "button";
		button.dataset.tab = tab;
		button.append(
			el("span", undefined, label),
			el("span", "key-hint", tab === "characters" ? "C" : "O"),
		);
		button.setAttribute("aria-pressed", String(rightPanelTab === tab));
		button.addEventListener("click", () => {
			rightPanelTab = tab;
			rightPanelOpen = true;
			if (tab === "characters") ensureReferenceLoaded();
			renderJoinedView();
		});
		return button;
	};
	tabs.append(
		tabButton("Characters", "characters"),
		tabButton("Night order", "night-order"),
	);
	header.append(tabs);
	panel.append(header);
	if (rightPanelTab === "characters") {
		panel.append(renderCharacterReference(state));
	} else {
		panel.append(renderNightOrder(state, me));
	}
	return panel;
}

function renderUsersOverlay(state: PublicTableState): HTMLElement {
	const overlay = el("section", "users-overlay");
	overlay.dataset.testid = "users-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "Users");
	const storyteller = current?.role === "storyteller";
	const joinLink = state.joinUrl ?? `${window.location.origin}/t/${state.tableId}`;

	const header = el("div", "users-overlay-header");
	header.append(el("h2", "users-overlay-title", "Users"));
	const close = el("button", "users-close");
	close.type = "button";
	close.append("Close ", el("span", "key-hint", "Esc"));
	close.addEventListener("click", () => {
		usersOpen = false;
		renderJoinedView();
	});
	header.append(close);
	overlay.append(header);

	const row = (
		testid: string | null,
		label: string,
		value: string | HTMLElement,
	): HTMLElement => {
		const line = el("div", "users-row");
		if (testid) line.dataset.testid = testid;
		line.append(el("span", "users-row-label", label));
		const valueEl = el("span", "users-row-value");
		if (typeof value === "string") valueEl.textContent = value;
		else valueEl.append(value);
		line.append(valueEl);
		return line;
	};
	const detailRow = (cells: HTMLElement[], single = false): HTMLElement => {
		const line = el(
			"div",
			single ? "users-detail-row single" : "users-detail-row",
		);
		line.append(...cells);
		return line;
	};

	const tableValue = el("span", "users-table-value");
	tableValue.append(el("span", undefined, state.name));
	const copy = el("button", "users-copy-link", "Copy link");
	copy.type = "button";
	copy.dataset.action = "overlay-copy-link";
	copy.addEventListener("click", () => {
		if (navigator.clipboard?.writeText) {
			void navigator.clipboard.writeText(joinLink).catch(() => {
				// Clipboard blocked; the link stays available in the address bar.
			});
		}
	});
	tableValue.append(copy);
	const tableRow = row("users-table", "Table", tableValue);

	const details = el("div", "users-details");
	if (storyteller) {
		const grimoireAccess = state.grimoireAccess ?? "ask";
		const grimoireLabel =
			grimoireAccess === "yes"
				? "Yes"
				: grimoireAccess === "no"
					? "No"
					: "Ask";
		details.append(
			detailRow([
				tableRow,
				row("users-grimoire-access", "Grimoire access", grimoireLabel),
			]),
		);
	} else {
		details.append(detailRow([tableRow], true));
	}
	const connectionValue = el("span", "users-connection");
	connectionValue.append(
		el("span", "connection-dot"),
		latencyMs === null ? "Connected · measuring" : `Connected · ${latencyMs} ms`,
	);
	details.append(
		detailRow([
			row("users-host-connection", "Host connection", connectionValue),
			row("users-script", "Script", state.scriptName),
		]),
	);
	const phase = state.phase ?? "day";
	details.append(
		detailRow([
			row(
				null,
				"Joining",
				state.locked ? "Locked" : "Open to new players",
			),
			row("users-phase", "Phase", phase === "night" ? "Night" : "Day"),
		]),
	);
	overlay.append(details);

	const groups: Array<[string, string, PublicParticipant["role"]]> = [
		["storytellers", "Storytellers", "storyteller"],
		["players", "Players", "player"],
		["spectators", "Spectators", "spectator"],
	];
	for (const [key, label, role] of groups) {
		const members = state.participants.filter(
			(participant) => participant.role === role,
		);
		const group = el("section", "users-group");
		group.dataset.testid = `users-group-${key}`;
		const heading = el("h3", "users-group-heading");
		heading.append(
			el("span", undefined, label),
			el("span", "users-group-count", `· ${members.length}\u00a0`),
		);
		group.append(heading);
		const chips = el("div", "users-chips");
		const relayed = comms?.getSnapshot()?.relayedPeerIds ?? [];
		for (const member of members) {
			const chip = el("span", "chip", member.name);
			chip.dataset.testid = "users-chip";
			const isSelf =
				current?.name === member.name && current?.role === member.role;
			if (member.disconnected === true) {
				chip.dataset.disconnected = "true";
				chip.title = "Disconnected";
				chip.setAttribute("aria-label", "Disconnected");
			}
			if (!isSelf && member.peerId && relayed.includes(member.peerId)) {
				chip.style.borderStyle = "dashed";
				const label =
					member.disconnected === true
						? "Disconnected, through the host"
						: "Through the host";
				chip.title = label;
				chip.setAttribute("aria-label", label);
			}
			chips.append(chip);
		}
		group.append(chips);
		overlay.append(group);
	}
	return overlay;
}

function layoutSeats(board: HTMLElement, seats: HTMLElement[]): void {
	const width = board.clientWidth;
	const height = board.clientHeight;
	const n = seats.length;
	const ellipse = board.querySelector<HTMLElement>(".ellipse");
	if (!width || !height || n === 0) return;

	const phone = window.innerWidth <= 768;
	const dense = n >= 14;
	const tile = phone
		? n <= 5
			? 60
			: n <= 7
				? 56
				: n <= 12
					? 52
					: 45
		: n <= 5
			? 84
			: n <= 7
				? 80
				: n <= 12
					? 68
					: n <= 16
						? 58
						: 54;
	const half = tile / 2;
	const gapX = phone ? 0.5 : 12;
	const verticalMargin = dense ? 38 : 52;
	const maxRx = Math.max(40, width / 2 - half - gapX);
	const maxRy = Math.max(40, height / 2 - half - verticalMargin);
	const cx = width / 2;
	const cy = height / 2;
	let rx: number;
	let ry: number;
	if (phone) {
		rx = maxRx;
		ry = rx;
		const seatBoxesOverlap = (candidateRy: number) => {
			const centers = seats.map((_, index) => {
				const angle = (index / n) * Math.PI * 2;
				return {
					x: rx * Math.sin(angle),
					y: -candidateRy * Math.cos(angle),
				};
			});
			for (let i = 0; i < centers.length; i += 1) {
				for (let j = i + 1; j < centers.length; j += 1) {
					const overlapX =
						tile - Math.abs(centers[i].x - centers[j].x);
					const overlapY =
						tile - Math.abs(centers[i].y - centers[j].y);
					if (overlapX > 0.4 && overlapY > 0.4) return true;
				}
			}
			return false;
		};
		if (seatBoxesOverlap(ry)) {
			let lo = rx;
			let hi = rx * 1.25;
			if (!seatBoxesOverlap(hi)) {
				for (let step = 0; step < 16; step += 1) {
					const mid = (lo + hi) / 2;
					if (seatBoxesOverlap(mid)) lo = mid;
					else hi = mid;
				}
			}
			ry = hi;
		}
	} else {
		rx = Math.min(maxRx, width * 0.36);
		ry = Math.min(maxRy, height * 0.42);
	}
	if (ellipse) {
		ellipse.style.width = `${rx * 2}px`;
		ellipse.style.height = `${ry * 2}px`;
		ellipse.style.left = `${cx}px`;
		ellipse.style.top = `${cy}px`;
	}

	seats.forEach((seat, index) => {
		const angle = (index / n) * Math.PI * 2;
		const x = cx + rx * Math.sin(angle);
		const y = cy - ry * Math.cos(angle);
		seat.style.width = `${tile}px`;
		seat.style.height = `${tile}px`;
		seat.style.transform = `translate(${x - half}px, ${y - half}px)`;
		seat.dataset.half = y < cy ? "top" : "bottom";
		const dx = cx - x;
		const dy = cy - y;
		const dist = Math.hypot(dx, dy) || 1;
		const tokens = seat.querySelectorAll<HTMLElement>(".seat-token");
		const tokenSize =
			tokens.length > 1
				? phone
					? 0.44
					: 0.54
				: phone
					? n <= 5
						? 0.82
						: n <= 12
							? 0.8
							: 0.9
					: 0.8;
		const tokenOffset =
			tokens.length > 1 ? (phone ? 0.5 : 0.38) : phone ? 0.9 : 0.6;
		const baseFont = phone ? (n <= 5 ? 9 : 8) : n <= 5 ? 10 : n <= 12 ? 9 : 8;
		tokens.forEach((token, tokenIndex) => {
			const tokenPixels = tile * tokenSize;
			token.style.width = `${tokenPixels}px`;
			token.style.height = `${tokenPixels}px`;
			const label = token.querySelector<HTMLElement>(".seat-character");
			if (label) {
				const longest = Math.max(
					1,
					...(label.textContent ?? "")
						.trim()
						.split(/\s+/)
						.map((word) => word.length),
				);
				// Shrinks long single words just enough to stay on one line inside the token.
				const fit = (tokenPixels - 4) / (longest * 0.5);
				label.style.fontSize = `${Math.min(baseFont, fit)}px`;
			}
			if (tokens.length > 1) {
				const side = tokenIndex === 0 ? -1 : 1;
				const perp = side * (phone ? 0.22 : 0.28);
				const tx =
					(dx / dist) * tile * tokenOffset -
					(dy / dist) * tile * perp;
				const ty =
					(dy / dist) * tile * tokenOffset +
					(dx / dist) * tile * perp;
				token.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			} else {
				token.style.transform = `translate(-50%, -50%) translate(${(dx / dist) * tile * tokenOffset}px, ${(dy / dist) * tile * tokenOffset}px)`;
			}
		});
		const remindersBox = seat.querySelector<HTMLElement>(".seat-reminders");
		if (remindersBox) {
			const ux = dx / dist;
			const uy = dy / dist;
			const hasToken = tokens.length > 0;
			const stackOffset = phone
				? tile * (hasToken ? 1.55 : 1.22)
				: tile * (hasToken ? 1.4 : 1.05);
			remindersBox.style.transform = `translate(-50%, -50%) translate(${ux * stackOffset}px, ${uy * stackOffset}px)`;
			const controls =
				remindersBox.querySelector<HTMLElement>(".reminder-controls");
			if (controls) {
				if (hasToken) {
					const controlOffset = phone
						? -(stackOffset + tile * 0.3)
						: tile * 0.3;
					if (phone) {
						controls.style.flexDirection =
							Math.abs(dx) > Math.abs(dy) ? "column" : "row";
					}
					controls.style.transform = `translate(${ux * controlOffset}px, ${uy * controlOffset}px)`;
				} else {
					controls.style.flexDirection = "";
					controls.style.transform = "";
				}
			}
			const chips = seat.querySelectorAll<HTMLElement>(
				".reminder-stack .reminder-chip",
			);
			const perpX = -uy;
			const perpY = ux;
			chips.forEach((chip, index) => {
				const extra = hasToken
					? (phone ? 26 : tile * 0.3 + 36) +
						index * (phone ? 16 : 27)
					: (phone ? 26 : 16) + index * (phone ? 16 : 27);
				const spread =
					(index - (chips.length - 1) / 2) * (phone ? 16 : 27);
				const tx = ux * extra + perpX * spread;
				const ty = uy * extra + perpY * spread;
				chip.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			});
		}
	});
}

function seatTokenElement(
	testid: string,
	character: CharacterToken,
	onClick?: (event: MouseEvent) => void,
): HTMLElement {
	const token = el(
		"div",
		`seat-token has-character team-${character.type}`,
	);
	token.dataset.testid = testid;
	token.dataset.characterId = character.id;
	token.append(el("span", "seat-character", character.name));
	if (onClick) {
		token.classList.add("clickable");
		token.addEventListener("click", onClick);
	}
	return token;
}

function revealTokenForSeatData(
	seatData: ProjectedSeat | undefined,
): CharacterToken | undefined {
	const character = seatData?.character;
	if (!character) return undefined;
	const overrides = (seatData?.reminders ?? []).some((reminder) => {
		if (reminder.kind === "custom") return false;
		const value = reminder.effects?.isCharacter;
		return (
			value === true ||
			(typeof value === "string" && value.length > 0) ||
			/^is the\s+\S/i.test(reminder.text)
		);
	});
	return overrides ? character : (seatData?.shownCharacter ?? character);
}

function appendStorytellerTokens(
	tile: HTMLElement,
	seatNumber: number,
	seatData: ProjectedSeat | undefined,
	reveal?: { active: boolean; revealed: boolean },
): void {
	if (!seatData?.character) return;
	if (reveal?.active) return;
	tile.append(
		seatTokenElement("token-official", seatData.character, (event) => {
			event.stopPropagation();
			sendCommand("shroud.set", {
				seatNumber,
				shrouded: !(seatData.shrouded ?? false),
			});
		}),
	);
	if (
		seatData.shownCharacter &&
		seatData.shownCharacter.id !== seatData.character.id
	) {
		tile.append(seatTokenElement("token-shown", seatData.shownCharacter));
	}
	const preview = el("div", "shroud-preview");
	preview.dataset.testid = "shroud-preview";
	tile.append(preview);
}

function seatMenuElement(seatNumber: number, gameStarted: boolean): HTMLElement {
	const menu = el("div", "seat-menu");
	menu.dataset.testid = "seat-menu";
	menu.dataset.seat = String(seatNumber);
	menu.setAttribute("role", "menu");
	const close = () => {
		seatMenuSeat = null;
	};
	const item = (
		label: string,
		testid: string,
		disabled: boolean,
		onClick: () => void,
	): HTMLButtonElement => {
		const button = el("button", "seat-menu-item", label);
		button.type = "button";
		button.dataset.testid = testid;
		button.setAttribute("role", "menuitem");
		button.disabled = disabled;
		if (!disabled) {
			button.addEventListener("click", (event) => {
				event.stopPropagation();
				onClick();
			});
		}
		return button;
	};
	const act = (command: string, payload: Record<string, unknown>) => {
		sendCommand(command, payload);
		close();
		renderJoinedView();
	};
	const pointingCharacter = packCharacters.find(
		(character) =>
			character.flags?.includes("pointing") === true &&
			character.id ===
				current?.state.seats?.find(
					(seat) => seat.seatNumber === seatNumber,
				)?.character?.id,
	);
	if (current?.role === "player") {
		const target = current.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.seatNumber === seatNumber,
		);
		if (target) {
			menu.append(
				item("Request private chat", "menu-request-chat", false, () => {
					sendChat("request", { toName: target.name });
					close();
					renderJoinedView();
				}),
			);
		}
		menu.append(
			item("I nominate", "menu-i-nominate", false, () => {
				sendCommand("nomination.request", { nomineeSeat: seatNumber });
				close();
				renderJoinedView();
			}),
		);
		return menu;
	}
	if (pointingCharacter && !current?.state.pointing) {
		menu.append(
			item(
				`${pointingCharacter.name}: Choose player`,
				"menu-pointing",
				false,
				() => {
					act("pointing.open", {});
				},
			),
		);
	}
	menu.append(
		item("Wake", "menu-wake", false, () => {
			act("seat.wake", { seatNumbers: [seatNumber] });
		}),
		item("Change character", "menu-change-character", false, () => {
			close();
			editorState = { seat: seatNumber, slot: "official" };
			renderJoinedView();
		}),
		item("Change alignment", "menu-change-alignment", false, () => {
			close();
			alignmentPickerSeat = seatNumber;
			renderJoinedView();
		}),
		item("Follow player", "menu-follow-player", false, () => {
			close();
			renderJoinedView();
		}),
		item("Add reminder", "menu-add-reminder", false, () => {
			close();
			reminderPickerSeat = seatNumber;
			selectedReminderId = null;
			renderJoinedView();
		}),
		item("Ghost votes", "menu-ghost-votes", false, () => {
			close();
			ghostVotesSeat = seatNumber;
			renderJoinedView();
		}),
		item("Message", "menu-message", false, () => {
			const target = current?.state.participants.find(
				(participant) =>
					participant.role === "player" &&
					participant.seatNumber === seatNumber,
			);
			if (!target) return;
			close();
			activeTextTab = target.name;
			textTabChosen = true;
			textDraft = "";
			focusTextInput = true;
			if (isPhoneViewport()) {
				sheetOpen = true;
				voiceTab = "text";
				sidebarHidden = false;
			}
			renderJoinedView();
		}),
		item("Kill", "menu-kill", false, () => {
			act("shroud.set", { seatNumber, shrouded: true, publish: true });
		}),
		item("Execute", "menu-execute", false, () => {
			act("shroud.set", { seatNumber, shrouded: true, publish: true });
		}),
		item("Unseat", "menu-unseat", false, () => {
			if (gameStarted) {
				close();
				unseatConfirmSeat = seatNumber;
				renderJoinedView();
			} else {
				act("seat.unseat", { seatNumber });
			}
		}),
		item("Kick", "menu-kick", false, () => {
			act("seat.kick", { seatNumber });
		}),
		item("Empty seat", "menu-empty-seat", false, () => {
			act("seat.empty", { seatNumber });
		}),
	);
	if ((current?.state.phase ?? "day") !== "night") {
		menu.append(
			item("Nominate", "menu-nominate", false, () => {
				close();
				nominationPick = { kind: "nominate", nominatorSeat: seatNumber };
				renderJoinedView();
			}),
		);
	}
	return menu;
}

function storytellerMenuElement(name: string): HTMLElement {
	const menu = el("div", "seat-menu");
	menu.dataset.testid = "storyteller-menu";
	menu.setAttribute("role", "menu");
	const request = el("button", "seat-menu-item", "Request private chat");
	request.type = "button";
	request.dataset.testid = "menu-request-chat";
	request.setAttribute("role", "menuitem");
	request.addEventListener("click", (event) => {
		event.stopPropagation();
		sendChat("request", { toName: name });
		storytellerMenuName = null;
		renderJoinedView();
	});
	menu.append(request);
	return menu;
}

function renderAlignmentPicker(seatNumber: number): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const picker = el("section", "token-editor alignment-picker");
	picker.dataset.testid = "alignment-picker";
	picker.dataset.seat = String(seatNumber);
	picker.setAttribute("role", "dialog");
	picker.setAttribute("aria-label", `Alignment for seat ${seatNumber}`);
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, `Seat ${seatNumber} alignment`));
	picker.append(header);
	const notify =
		current?.state.distributed === true ? notifyToggle() : null;
	if (notify) picker.append(notify.label);
	const option = (
		label: string,
		testid: string,
		alignment: "good" | "evil" | null,
	): HTMLButtonElement => {
		const button = el("button", "token-slot", label);
		button.type = "button";
		button.dataset.testid = testid;
		button.addEventListener("click", () => {
			sendCommand("alignment.set", {
				seatNumber,
				alignment,
				...(notify ? { notify: notify.input.checked } : {}),
			});
			alignmentPickerSeat = null;
			renderJoinedView();
		});
		return button;
	};
	picker.append(
		option("Good", "alignment-good", "good"),
		option("Evil", "alignment-evil", "evil"),
		option("Clear", "alignment-clear", null),
	);
	overlay.append(picker);
	return overlay;
}

function renderCharacterReveal(character: CharacterToken): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor character-reveal");
	dialog.dataset.testid = "character-reveal";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Your character");
	dialog.append(
		el("h2", undefined, "Your character"),
		el("strong", "character-reveal-name", character.name),
	);
	const acknowledge = el("button", "primary", "Acknowledge");
	acknowledge.type = "button";
	acknowledge.dataset.testid = "acknowledge-character";
	acknowledge.addEventListener("click", () =>
		sendCommand("character.acknowledge", {}),
	);
	dialog.append(acknowledge);
	overlay.append(dialog);
	return overlay;
}

function renderChangeNotice(notice: SeatNotice): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor change-notice");
	dialog.dataset.testid = "change-notice";
	dialog.setAttribute("role", "dialog");
	const text =
		notice.kind === "character"
			? `The storyteller changed your character to ${notice.character.name}.`
			: notice.alignment === null
				? "The storyteller cleared your alignment."
				: `The storyteller changed your alignment to ${notice.alignment === "good" ? "Good" : "Evil"}.`;
	dialog.append(el("p", undefined, text));
	const dismiss = el("button", "primary", "Got it");
	dismiss.type = "button";
	dismiss.dataset.testid = "dismiss-notice";
	dismiss.addEventListener("click", () =>
		sendCommand("character.acknowledge", {}),
	);
	dialog.append(dismiss);
	overlay.append(dialog);
	return overlay;
}

function renderUnseatConfirm(seatNumber: number): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor unseat-confirm");
	dialog.dataset.testid = "unseat-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", `Unseat seat ${seatNumber}`);
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, `Unseat seat ${seatNumber}?`));
	dialog.append(header);
	const actions = el("div", "unseat-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.dataset.testid = "cancel-unseat";
	cancel.addEventListener("click", () => {
		unseatConfirmSeat = null;
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Unseat");
	confirm.type = "button";
	confirm.dataset.testid = "confirm-unseat";
	confirm.addEventListener("click", () => {
		unseatConfirmSeat = null;
		sendCommand("seat.unseat", { seatNumber });
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

async function requestUndo(): Promise<void> {
	if (current?.role !== "storyteller") return;
	const tableId = current.state.tableId;
	const token = current.token;
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/undo`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!current || current.state.tableId !== tableId) return;
		if (!res.ok) {
			showNotice("Could not check the last action.");
			return;
		}
		const body = (await res.json()) as {
			action?: {
				seq: number;
				actorName: string;
				description: string;
			} | null;
		};
		if (!body.action) {
			showNotice("There is nothing to undo.");
			return;
		}
		undoAction = body.action;
		renderJoinedView();
	} catch {
		showNotice("Could not check the last action.");
	}
}

function confirmUndo(): void {
	if (!current || !undoAction) return;
	const { seq } = undoAction;
	const tableId = current.state.tableId;
	const token = current.token;
	undoAction = null;
	renderJoinedView();
	void (async () => {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(tableId)}/undo`,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ seq }),
				},
			);
			if (!res.ok) {
				let message = "Could not undo that action.";
				try {
					const error = (await res.json()) as { message?: unknown };
					if (typeof error.message === "string" && error.message) {
						message = error.message;
					}
				} catch {
					// Use the fallback message.
				}
				showNotice(message);
				return;
			}
			const body = (await res.json()) as { table?: PublicTableState };
			if (body.table && current?.state.tableId === tableId) {
				current.state = body.table;
				renderJoinedView();
			}
		} catch {
			// The next broadcast resyncs the table.
		}
	})();
}

function renderUndoConfirm(action: {
	seq: number;
	actorName: string;
	description: string;
}): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor undo-confirm");
	dialog.dataset.testid = "undo-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Undo last action");
	const header = el("div", "token-editor-header");
	header.append(
		el("h2", undefined, `Undo last action by ${action.actorName}?`),
	);
	dialog.append(header, el("p", "muted", action.description));
	const actions = el("div", "unseat-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.dataset.testid = "cancel-undo";
	cancel.addEventListener("click", () => {
		undoAction = null;
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Undo");
	confirm.type = "button";
	confirm.dataset.testid = "confirm-undo";
	confirm.addEventListener("click", () => confirmUndo());
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

const characterGroups: ReadonlyArray<[string, string]> = [
	["innocent", "Innocents"],
	["stranger", "Strangers"],
	["henchman", "Henchmen"],
	["boss-monster", "Boss Monsters"],
	["drifter", "Drifters"],
];

function characterPicker<T extends { id: string; name: string; type: string }>(
	characters: ReadonlyArray<T>,
	onPick: (character: T) => void,
): HTMLElement {
	const picker = el("div", "character-picker");
	for (const [type, headingText] of characterGroups) {
		const group = el("div", "character-group");
		group.append(el("h3", "character-group-heading", headingText));
		const options = el("div", "character-options");
		for (const character of characters.filter(
			(candidate) => candidate.type === type,
		)) {
			const option = el("button", "character-option", character.name);
			option.type = "button";
			option.dataset.testid = "character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => onPick(character));
			options.append(option);
		}
		group.append(options);
		picker.append(group);
	}
	return picker;
}

function renderGuessPicker(
	state: PublicTableState,
	me: PublicParticipant,
	seatNumber: number,
): HTMLElement {
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	const existing = occupant
		? guessedCharacterForSeat(state, me, occupant.name)
		: null;
	const overlay = el("div", "token-editor-overlay");
	const picker = el("section", "token-editor");
	picker.dataset.testid = "guess-picker";
	picker.setAttribute("role", "dialog");
	picker.setAttribute(
		"aria-label",
		`Guess for ${occupant?.name ?? `seat ${seatNumber}`}`,
	);
	const header = el("div", "token-editor-header");
	header.append(
		el("h2", undefined, `Guess for ${occupant?.name ?? `seat ${seatNumber}`}`),
	);
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.addEventListener("click", () => {
		guessPickerSeat = null;
		renderJoinedView();
	});
	header.append(close);
	picker.append(header);
	if (existing && occupant) {
		const remove = el("button", "secondary token-remove", "Remove guess");
		remove.type = "button";
		remove.dataset.testid = "remove-guess";
		remove.addEventListener("click", () => {
			clearGuessForSeat(state, me, occupant.name);
			guessPickerSeat = null;
			renderJoinedView();
		});
		picker.append(remove);
	}
	picker.append(
		characterPicker(referenceCharacters, (character) => {
			if (occupant) setGuessForSeat(state, me, occupant.name, character.id);
			guessPickerSeat = null;
			renderJoinedView();
		}),
	);
	overlay.append(picker);
	return overlay;
}

function renderTokenEditor(
	seatNumber: number,
	activeSlot: "official" | "shown",
): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const editor = el("section", "token-editor");
	editor.dataset.testid = "token-editor";
	editor.dataset.seat = String(seatNumber);
	editor.setAttribute("role", "dialog");
	editor.setAttribute("aria-label", `Token editor for seat ${seatNumber}`);

	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, `Seat ${seatNumber} tokens`));
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.dataset.testid = "close-token-editor";
	close.setAttribute("aria-label", "Close token editor");
	close.addEventListener("click", () => {
		editorState = null;
		renderJoinedView();
	});
	header.append(close);
	editor.append(header);

	const seatData = current?.state.seats?.find(
		(seat) => seat.seatNumber === seatNumber,
	);
	const official = seatData?.character;
	const shown = seatData?.shownCharacter ?? official;
	const slots = el("div", "token-slots");
	const slotButton = (
		slot: "official" | "shown",
		label: string,
		character: CharacterToken | undefined,
	) => {
		const button = el(
			"button",
			activeSlot === slot ? "token-slot active" : "token-slot",
			`${label}: ${character?.name ?? "Empty"}`,
		);
		button.type = "button";
		button.dataset.testid = `slot-${slot}`;
		button.setAttribute("aria-pressed", String(activeSlot === slot));
		if (slot === "shown" && !official) {
			button.disabled = true;
			button.title = "Place an Official token first";
			button.setAttribute(
				"aria-label",
				`${label}: ${character?.name ?? "Empty"}. Place an Official token first`,
			);
		}
		button.addEventListener("click", () => {
			editorState = { seat: seatNumber, slot };
			renderJoinedView();
		});
		return button;
	};
	slots.append(
		slotButton("official", "Official", official),
		slotButton("shown", "Shown", shown),
	);
	editor.append(slots);
	const notify =
		current?.state.distributed === true ? notifyToggle() : null;
	if (notify) editor.append(notify.label);

	const remove = el("button", "secondary token-remove", "Remove tokens");
	remove.type = "button";
	remove.dataset.testid = "remove-token";
	remove.addEventListener("click", () => {
		sendCommand("character.assign", { seatNumber, character: null });
	});
	editor.append(remove);

	editor.append(
		characterPicker(packCharacters, (character) => {
			assignTokenToSeat(
				seatNumber,
				activeSlot,
				character,
				notify ? notify.input.checked : null,
			);
		}),
	);

	const offPack = el("div", "off-pack");
	const nameInput = document.createElement("input");
	nameInput.dataset.testid = "off-pack-name";
	nameInput.setAttribute("aria-label", "Off-pack character name");
	nameInput.placeholder = "Character name";
	const typeSelect = document.createElement("select");
	typeSelect.dataset.testid = "off-pack-type";
	typeSelect.setAttribute("aria-label", "Off-pack character type");
	for (const [type, label] of [
		["innocent", "Innocent"],
		["stranger", "Stranger"],
		["henchman", "Henchman"],
		["boss-monster", "Boss Monster"],
		["drifter", "Drifter"],
	]) {
		const option = document.createElement("option");
		option.value = type;
		option.textContent = label;
		typeSelect.append(option);
	}
	const add = el("button", "secondary off-pack-add", "Add off-pack");
	add.type = "button";
	add.dataset.testid = "off-pack-add";
	add.addEventListener("click", () => {
		const name = nameInput.value.trim();
		if (!name) return;
		assignTokenToSeat(
			seatNumber,
			activeSlot,
			{
				id: slugify(name),
				name,
				type: typeSelect.value,
			},
			notify ? notify.input.checked : null,
		);
	});
	offPack.append(nameInput, typeSelect, add);
	editor.append(offPack);

	overlay.append(editor);
	return overlay;
}

const setupCharacterTypes = new Set(characterGroups.map(([type]) => type));

const setupReferenceCounts: Record<number, Record<string, number>> = {
	5: { innocent: 3, stranger: 0, henchman: 1, "boss-monster": 1 },
	6: { innocent: 3, stranger: 1, henchman: 1, "boss-monster": 1 },
	7: { innocent: 5, stranger: 0, henchman: 1, "boss-monster": 1 },
	8: { innocent: 5, stranger: 1, henchman: 1, "boss-monster": 1 },
	9: { innocent: 5, stranger: 2, henchman: 1, "boss-monster": 1 },
	10: { innocent: 7, stranger: 0, henchman: 2, "boss-monster": 1 },
	11: { innocent: 7, stranger: 1, henchman: 2, "boss-monster": 1 },
	12: { innocent: 7, stranger: 2, henchman: 2, "boss-monster": 1 },
	13: { innocent: 9, stranger: 0, henchman: 3, "boss-monster": 1 },
	14: { innocent: 9, stranger: 1, henchman: 3, "boss-monster": 1 },
	15: { innocent: 9, stranger: 2, henchman: 3, "boss-monster": 1 },
};

function referenceCountsFor(seatCount: number): Record<string, number> {
	const clamped = Math.min(15, Math.max(5, seatCount));
	return setupReferenceCounts[clamped] ?? setupReferenceCounts[12];
}

function allowedSetupCharacters(): CharacterToken[] {
	return packCharacters.filter((character) =>
		setupCharacterTypes.has(character.type),
	);
}

function toCharacterToken(character: CharacterToken): CharacterToken {
	return { id: character.id, name: character.name, type: character.type };
}

function renderSetupScreen(state: PublicTableState): HTMLElement {
	const screen = el("main", "setup-screen");
	screen.dataset.testid = "setup-screen";
	screen.dataset.step = setupStep ?? "characters";

	if (setupStep === "edition") {
		const panel = el("section", "setup-step-panel");
		panel.append(
			el("h2", undefined, "Select edition"),
			el(
				"p",
				"muted",
				`The script for this table is ${state.scriptName}.`,
			),
		);
		screen.append(panel);
		return screen;
	}

	if (setupStep === "rules") {
		const panel = el("section", "setup-step-panel");
		panel.append(
			el("h2", undefined, "Read the rules"),
			el(
				"p",
				"muted",
				"The storyteller runs the table and records what happens.",
			),
			el(
				"p",
				"muted",
				"Bag counts are a reference for this many players and are never enforced.",
			),
			el(
				"p",
				"muted",
				"Duplicates, off-script characters and extra tokens are always allowed.",
			),
		);
		screen.append(panel);
		return screen;
	}

	if (setupStep === "seats") {
		const editor = el("div", "seat-editor");
		editor.dataset.testid = "seat-editor";
		const header = el("div", "seat-editor-header");
		header.append(el("h2", undefined, "Seats"));
		const add = el("button", "secondary", "Add seat");
		add.type = "button";
		add.dataset.testid = "seat-editor-add";
		add.disabled = state.seatCount >= 20;
		add.addEventListener("click", () => sendCommand("seat.add", {}));
		const shuffle = el("button", "secondary", "Shuffle seats");
		shuffle.type = "button";
		shuffle.dataset.testid = "seat-editor-shuffle";
		shuffle.addEventListener("click", () => sendCommand("seat.shuffle", {}));
		const seatingLock = el(
			"button",
			"secondary",
			state.seatingLocked === true ? "Unlock seating" : "Lock seating",
		);
		seatingLock.type = "button";
		seatingLock.dataset.testid = "seat-editor-seating-lock";
		seatingLock.addEventListener("click", () =>
			sendCommand("seating.set", { locked: state.seatingLocked !== true }),
		);
		header.append(add, shuffle, seatingLock);
		editor.append(header);
		const list = el("div", "seat-editor-rows");
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			const occupant = state.participants.find(
				(p) => p.role === "player" && p.seatNumber === seatNumber,
			);
			const row = el("div", "seat-editor-row");
			row.dataset.testid = "seat-editor-row";
			row.dataset.seat = String(seatNumber);
			row.append(
				el("span", "seat-editor-number", String(seatNumber)),
				el("span", "seat-editor-name", occupant?.name ?? ""),
			);
			const up = el("button", "secondary seat-editor-button", "↑");
			up.type = "button";
			up.dataset.testid = "seat-editor-move-up";
			up.disabled = seatNumber === 1;
			up.setAttribute("aria-label", `Move seat ${seatNumber} up`);
			up.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "up" }),
			);
			const down = el("button", "secondary seat-editor-button", "↓");
			down.type = "button";
			down.dataset.testid = "seat-editor-move-down";
			down.disabled = seatNumber === state.seatCount;
			down.setAttribute("aria-label", `Move seat ${seatNumber} down`);
			down.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "down" }),
			);
			const remove = el("button", "secondary seat-editor-button", "Remove");
			remove.type = "button";
			remove.dataset.testid = "seat-editor-remove";
			remove.disabled = state.seatCount <= 5;
			remove.setAttribute("aria-label", `Remove seat ${seatNumber}`);
			remove.addEventListener("click", () =>
				sendCommand("seat.remove", { seatNumber }),
			);
			row.append(up, down, remove);
			list.append(row);
		}
		editor.append(list);
		screen.append(editor);
		return screen;
	}

	const allowed = allowedSetupCharacters();
	const setup = state.setup ?? { bag: [], bluffs: [null, null, null] };
	const layout = el("div", "setup-layout");

	const scriptPanel = el("aside", "setup-script");
	scriptPanel.append(el("h2", undefined, `Script: ${state.scriptName}`));
	for (const [type, headingText] of characterGroups) {
		const group = el("section", "setup-character-group");
		group.dataset.testid = "setup-character-group";
		group.dataset.type = type;
		group.append(el("h3", "setup-group-heading", headingText));
		for (const character of allowed.filter(
			(candidate) => candidate.type === type,
		)) {
			const selectedCount = setup.bag.filter(
				(token) => token.id === character.id,
			).length;
			const row = el(
				"div",
				`setup-character team-${character.type}${selectedCount > 0 ? " selected" : ""}`,
			);
			row.dataset.testid = "setup-character";
			row.dataset.characterId = character.id;
			row.dataset.type = character.type;
			row.append(
				el("span", "setup-team-dot"),
				el("span", "setup-character-name", character.name),
			);
			if (character.setupModifier === true) {
				const indicator = el("span", "setup-modifier-indicator", "!");
				indicator.dataset.testid = "setup-modifier-indicator";
				indicator.title = "Setup modifier";
				row.append(indicator);
			}
			if (character.bagDisabled === true) {
				row.append(el("span", "setup-never-bag", "never in the bag"));
			}
			if (selectedCount > 0) {
				row.append(
					el("span", "setup-selected-count", String(selectedCount)),
				);
			}
			const add = el("button", "setup-character-add", "+");
			add.type = "button";
			add.dataset.testid = "setup-character-add";
			add.dataset.characterId = character.id;
			add.setAttribute("aria-label", `Add ${character.name} to the bag`);
			add.addEventListener("click", () => {
				sendCommand("bag.add", {
					character: toCharacterToken(character),
				});
			});
			row.append(add);
			group.append(row);
		}
		scriptPanel.append(group);
	}
	layout.append(scriptPanel);

	const main = el("section", "setup-main");
	main.append(
		el(
			"h2",
			undefined,
			`Bag · ${setup.bag.length} ${setup.bag.length === 1 ? "token" : "tokens"} for ${state.seatCount} players`,
		),
	);
	const bag = el("div", "setup-bag");
	bag.dataset.testid = "setup-bag";
	if (setup.bag.length === 0) {
		bag.append(el("p", "muted", "No characters in the bag yet."));
	}
	for (const token of setup.bag) {
		const chip = el(
			"span",
			`setup-bag-chip team-${token.type}`,
		);
		chip.append(
			el("span", "setup-team-dot"),
			document.createTextNode(token.name),
		);
		chip.dataset.testid = "setup-bag-chip";
		chip.dataset.characterId = token.id;
		chip.draggable = true;
		chip.addEventListener("dragstart", (event) => {
			event.dataTransfer?.setData("text/plain", token.id);
			if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
		});
		bag.append(chip);
	}
	main.append(bag);

	const offScript = el("div", "setup-offscript");
	const nameInput = document.createElement("input");
	nameInput.dataset.testid = "bag-offscript-name";
	nameInput.setAttribute("aria-label", "Off-script character name");
	nameInput.placeholder = "Off-script character";
	const typeSelect = document.createElement("select");
	typeSelect.dataset.testid = "bag-offscript-type";
	typeSelect.setAttribute("aria-label", "Off-script character type");
	for (const [type, label] of [
		["innocent", "Innocent"],
		["stranger", "Stranger"],
		["henchman", "Henchman"],
		["boss-monster", "Boss Monster"],
		["drifter", "Drifter"],
	]) {
		const option = document.createElement("option");
		option.value = type;
		option.textContent = label;
		typeSelect.append(option);
	}
	const addOffScript = el("button", "secondary", "Add off-script");
	addOffScript.type = "button";
	addOffScript.dataset.testid = "bag-offscript-add";
	addOffScript.addEventListener("click", () => {
		const name = nameInput.value.trim();
		if (!name) return;
		sendCommand("bag.add", {
			character: {
				id: slugify(name),
				name,
				type: typeSelect.value,
			},
		});
	});
	offScript.append(nameInput, typeSelect, addOffScript);
	main.append(offScript);

	const counts = el("div", "setup-counts");
	counts.dataset.testid = "setup-counts";
	counts.append(el("h3", undefined, "In the bag"));
	const expectedCounts = referenceCountsFor(state.seatCount);
	const countRow = el("div", "setup-counts-row");
	for (const [type, label] of [
		["innocent", "Innocents"],
		["stranger", "Strangers"],
		["henchman", "Henchmen"],
		["boss-monster", "Boss Monsters"],
	] as const) {
		const selected = setup.bag.filter((token) => token.type === type).length;
		const expected = expectedCounts[type] ?? 0;
		const cell = el("div", `setup-count team-${type}`);
		cell.dataset.testid = "setup-count";
		cell.dataset.type = type;
		cell.dataset.selected = String(selected);
		cell.dataset.expected = String(expected);
		const countLabel = el("span", "setup-count-label");
		countLabel.append(
			el("span", "setup-team-dot"),
			document.createTextNode(label),
		);
		cell.append(
			countLabel,
			el(
				"span",
				selected > expected ? "setup-count-value over" : "setup-count-value",
				`${selected} / ${expected}`,
			),
		);
		countRow.append(cell);
	}
	counts.append(
		countRow,
		el("p", "muted", `Standard for ${state.seatCount} (reference only)`),
	);
	main.append(counts);

	const bluffSection = el("section", "setup-bluffs");
	bluffSection.append(el("h3", undefined, "Boss Monster bluffs"));
	const bluffRow = el("div", "setup-bluff-row");
	for (let slot = 0; slot < 3; slot += 1) {
		const select = document.createElement("select");
		select.dataset.testid = "bluff-select";
		select.dataset.slot = String(slot);
		select.setAttribute("aria-label", `Boss Monster bluff ${slot + 1}`);
		const empty = document.createElement("option");
		empty.value = "";
		empty.textContent = "None";
		select.append(empty);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			select.append(option);
		}
		const current = setup.bluffs[slot] ?? null;
		if (current && !allowed.some((c) => c.id === current.id)) {
			const option = document.createElement("option");
			option.value = current.id;
			option.textContent = current.name;
			select.append(option);
		}
		select.value = current?.id ?? "";
		select.addEventListener("change", () => {
			const id = select.value;
			const character = allowed.find((candidate) => candidate.id === id);
			sendCommand("bluff.set", {
				slot,
				character: character ? toCharacterToken(character) : null,
			});
		});
		bluffRow.append(select);
	}
	bluffSection.append(
		bluffRow,
		el(
			"p",
			"muted",
			"Picked by hand. Sent when you wake the Boss Monster.",
		),
	);
	main.append(bluffSection);

	const standin = (() => {
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			const seatData = state.seats?.find(
				(seat) => seat.seatNumber === seatNumber,
			);
			const official = seatData?.character;
			const shown = seatData?.shownCharacter ?? official;
			if (!official || !shown || shown.id === official.id) continue;
			const packCharacter = packCharacters.find(
				(candidate) => candidate.id === official.id,
			);
			if (packCharacter?.bagDisabled !== true) continue;
			const occupant = state.participants.find(
				(p) => p.role === "player" && p.seatNumber === seatNumber,
			);
			return {
				shown,
				official,
				playerName: occupant?.name ?? "",
			};
		}
		return null;
	})();
	if (standin) {
		const note = el(
			"p",
			"setup-standin-note",
			`The ${standin.shown.name} token stands in for the ${standin.official.name}: ${standin.playerName} will think they are the ${standin.shown.name}.`,
		);
		note.dataset.testid = "setup-standin-note";
		main.append(note);
	}

	const actions = el("div", "setup-actions");
	const draw = el("button", "primary", "Draw randomly");
	draw.type = "button";
	draw.dataset.testid = "draw-randomly";
	draw.addEventListener("click", () => sendCommand("bag.draw", {}));
	const distribute = el("button", "primary", "Distribute characters");
	distribute.type = "button";
	distribute.dataset.testid = "distribute-characters";
	distribute.disabled = state.distributed === true;
	distribute.addEventListener("click", () => sendCommand("distribute", {}));
	actions.append(draw, distribute);
	main.append(actions);

	const seats = el("section", "setup-seats");
	seats.append(el("h2", undefined, "Seats"));
	const seatsList = el("div", "setup-seat-list");
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find(
			(seat) => seat.seatNumber === seatNumber,
		);
		const official = seatData?.character;
		const shown = seatData?.shownCharacter ?? official;
		const shownMatchesOfficial =
			!official || !shown || shown.id === official.id;
		const row = el("div", "setup-seat-row");
		row.dataset.testid = "setup-seat-row";
		row.dataset.seat = String(seatNumber);
		row.addEventListener("dragover", (event) => {
			event.preventDefault();
		});
		row.addEventListener("drop", (event) => {
			event.preventDefault();
			const id = event.dataTransfer?.getData("text/plain") ?? "";
			const token = setup.bag.find((candidate) => candidate.id === id);
			if (!token) return;
			sendCommand("character.assign", {
				seatNumber,
				character: toCharacterToken(token),
			});
		});
		const officialText = el(
			"span",
			"setup-seat-official",
			official?.name ?? "",
		);
		officialText.dataset.testid = "setup-seat-official";
		if (official) officialText.dataset.characterId = official.id;
		const shownText = el(
			"span",
			"setup-seat-shown",
			!official
				? ""
				: shownMatchesOfficial
					? "same"
					: (shown?.name ?? ""),
		);
		shownText.dataset.testid = "setup-seat-shown";
		if (shown) shownText.dataset.characterId = shown.id;
		const officialSelect = document.createElement("select");
		officialSelect.dataset.testid = "setup-seat-official-select";
		officialSelect.className = "setup-seat-select";
		officialSelect.setAttribute(
			"aria-label",
			`Official token for seat ${seatNumber}`,
		);
		const noneOption = document.createElement("option");
		noneOption.value = "";
		noneOption.textContent = "None";
		officialSelect.append(noneOption);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			officialSelect.append(option);
		}
		if (official && !allowed.some((c) => c.id === official.id)) {
			const option = document.createElement("option");
			option.value = official.id;
			option.textContent = official.name;
			officialSelect.append(option);
		}
		officialSelect.value = official?.id ?? "";
		officialSelect.addEventListener("change", () => {
			const id = officialSelect.value;
			const chosen =
				id === ""
					? undefined
					: id === official?.id
						? official
						: allowed.find((character) => character.id === id);
			if (!chosen) {
				sendCommand("character.assign", { seatNumber, character: null });
				return;
			}
			const payload: Record<string, unknown> = {
				seatNumber,
				character: toCharacterToken(chosen),
			};
			if (!shownMatchesOfficial && shown) {
				payload.shownCharacter = toCharacterToken(shown);
			}
			sendCommand("character.assign", payload);
		});
		const shownSelect = document.createElement("select");
		shownSelect.dataset.testid = "setup-seat-shown-select";
		shownSelect.className = "setup-seat-select";
		shownSelect.setAttribute(
			"aria-label",
			`Shown token for seat ${seatNumber}`,
		);
		const sameOption = document.createElement("option");
		sameOption.value = "";
		sameOption.textContent = "same";
		shownSelect.append(sameOption);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			shownSelect.append(option);
		}
		if (shown && !allowed.some((c) => c.id === shown.id)) {
			const option = document.createElement("option");
			option.value = shown.id;
			option.textContent = shown.name;
			shownSelect.append(option);
		}
		shownSelect.value = shownMatchesOfficial ? "" : (shown?.id ?? "");
		shownSelect.addEventListener("change", () => {
			if (!official) return;
			const id = shownSelect.value;
			if (id === "") {
				sendCommand("character.assign", {
					seatNumber,
					character: toCharacterToken(official),
				});
				return;
			}
			const chosen =
				id === shown?.id
					? shown
					: allowed.find((character) => character.id === id);
			if (!chosen) return;
			sendCommand("character.assign", {
				seatNumber,
				character: toCharacterToken(official),
				shownCharacter: toCharacterToken(chosen),
			});
		});
		const rowChildren = [
			el("span", "setup-seat-number", String(seatNumber)),
			el("span", "setup-seat-player", occupant?.name ?? ""),
			officialText,
			shownText,
			officialSelect,
			shownSelect,
		];
		if (seatData?.acknowledged === true) {
			const ack = el("span", "setup-seat-ack", "Acknowledged");
			ack.dataset.testid = "setup-seat-ack";
			rowChildren.push(ack);
		}
		row.append(...rowChildren);
		seatsList.append(row);
	}
	seats.append(seatsList);
	layout.append(main, seats);
	screen.append(layout);
	return screen;
}

function reminderChipElement(
	reminder: Reminder,
	seatNumber: number,
): HTMLButtonElement {
	const chip = el(
		"button",
		`reminder-chip${reminder.kind === "custom" ? " custom" : ""}`,
	);
	chip.type = "button";
	chip.dataset.testid = "reminder-chip";
	chip.dataset.reminderId = reminder.id;
	chip.dataset.reminderKind = reminder.kind;
	chip.dataset.reminderText = reminder.text;
	const sourceCharacter =
		reminder.kind !== "custom" && reminder.sourceCharacterId
			? packCharacters.find(
					(character) => character.id === reminder.sourceCharacterId,
				)
			: undefined;
	if (sourceCharacter) {
		const badge = el(
			"span",
			"reminder-source-initials",
			initials(sourceCharacter.name),
		);
		badge.dataset.testid = "reminder-source-initials";
		chip.append(badge);
	}
	const text = el("span", "reminder-text", reminder.text);
	text.dataset.testid = "reminder-text";
	chip.append(text);
	if (sourceCharacter) {
		const name = el(
			"span",
			"reminder-source-name",
			sourceCharacter.name,
		);
		name.dataset.testid = "reminder-source-name";
		chip.append(name);
	}
	chip.addEventListener("click", (event) => {
		event.stopPropagation();
		selectedReminderId = reminder.id;
		if (!isPhoneViewport()) expandedReminderSeat = seatNumber;
		renderJoinedView();
	});
	return chip;
}

function seatRemindersElement(
	seatNumber: number,
	reminders: Reminder[],
): HTMLElement {
	const box = el("div", "seat-reminders");
	box.dataset.testid = "seat-reminders";
	box.dataset.seat = String(seatNumber);
	const stack = el("div", "reminder-stack");
	for (const reminder of reminders) {
		stack.append(reminderChipElement(reminder, seatNumber));
	}
	box.append(stack);
	const controls = el("div", "reminder-controls");
	const add = el("button", "reminder-add", "+");
	add.type = "button";
	add.dataset.testid = "add-reminder";
	add.setAttribute("aria-label", `Add reminder to seat ${seatNumber}`);
	add.addEventListener("click", (event) => {
		event.stopPropagation();
		reminderPickerSeat = seatNumber;
		selectedReminderId = null;
		renderJoinedView();
	});
	controls.append(add);
	if (reminders.length > 0) {
		const badge = el(
			"button",
			"reminder-count",
			String(reminders.length),
		);
		badge.type = "button";
		badge.dataset.testid = "reminder-count-badge";
		badge.setAttribute(
			"aria-label",
			`${reminders.length} reminders on seat ${seatNumber}`,
		);
		badge.addEventListener("click", (event) => {
			event.stopPropagation();
			selectedReminderId = null;
			if (isPhoneViewport()) {
				reminderPopupSeat =
					reminderPopupSeat === seatNumber ? null : seatNumber;
			} else {
				expandedReminderSeat =
					expandedReminderSeat === seatNumber ? null : seatNumber;
			}
			renderJoinedView();
		});
		controls.append(badge);
	}
	box.append(controls);
	return box;
}

function renderReminderPopup(
	state: PublicTableState,
	seatNumber: number,
	reminders: Reminder[],
): HTMLElement {
	const popup = el("div", "reminder-popup");
	popup.dataset.testid = "reminder-popup";
	popup.dataset.seat = String(seatNumber);
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	const label = occupant ? occupant.name : `Seat ${seatNumber}`;
	popup.append(
		el(
			"div",
			"reminder-popup-title",
			`${label} · ${reminders.length} ${reminders.length === 1 ? "reminder" : "reminders"}`,
		),
	);
	for (const reminder of reminders) {
		popup.append(reminderChipElement(reminder, seatNumber));
	}
	return popup;
}

function renderReminderActions(
	state: PublicTableState,
	reminder: Reminder,
	reminderSeat: number,
): HTMLElement {
	const panel = el("div", "reminder-actions");
	panel.dataset.testid = "reminder-actions";
	panel.dataset.reminderId = reminder.id;
	const select = document.createElement("select");
	select.dataset.testid = "reminder-move-seat";
	select.setAttribute("aria-label", "Move reminder to seat");
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const option = document.createElement("option");
		option.value = String(seatNumber);
		option.textContent = `Seat ${seatNumber}`;
		select.append(option);
	}
	select.value = String(reminderSeat);
	const move = el("button", "primary", "Move");
	move.type = "button";
	move.dataset.testid = "reminder-move";
	move.addEventListener("click", () => {
		sendCommand("reminder.move", {
			reminderId: reminder.id,
			seatNumber: Number(select.value),
		});
		selectedReminderId = null;
		renderJoinedView();
	});
	const remove = el("button", "secondary", "Remove");
	remove.type = "button";
	remove.dataset.testid = "reminder-remove";
	remove.addEventListener("click", () => {
		sendCommand("reminder.remove", { reminderId: reminder.id });
		selectedReminderId = null;
		renderJoinedView();
	});
	panel.append(select, move, remove);
	return panel;
}

function renderReminderPicker(
	state: PublicTableState,
	seatNumber: number,
): HTMLElement {
	const overlay = el("div", "reminder-picker-overlay");
	const picker = el("section", "reminder-picker");
	picker.dataset.testid = "reminder-picker";
	picker.dataset.seat = String(seatNumber);
	picker.setAttribute("role", "dialog");
	picker.setAttribute("aria-label", `Reminders for seat ${seatNumber}`);

	const header = el("div", "reminder-picker-header");
	header.append(el("h2", undefined, `Seat ${seatNumber} reminders`));
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.dataset.testid = "close-reminder-picker";
	close.setAttribute("aria-label", "Close reminder picker");
	close.addEventListener("click", () => {
		reminderPickerSeat = null;
		renderJoinedView();
	});
	header.append(close);
	picker.append(header);

	const inPlay = new Set<string>();
	for (const seat of state.seats ?? []) {
		if (seat.character) inPlay.add(seat.character.id);
	}
	const seen = new Set<string>();
	const options = el("div", "reminder-options");
	const addOption = (
		container: HTMLElement,
		kind: "character" | "global",
		text: string,
		sourceCharacterId: string,
		effects?: Record<string, unknown>,
	) => {
		const key = `${sourceCharacterId}:${kind}:${text}`;
		if (seen.has(key)) return;
		seen.add(key);
		const option = el("button", "reminder-option", text);
		option.type = "button";
		option.dataset.testid = "reminder-option";
		option.dataset.reminderKind = kind;
		option.dataset.reminderText = text;
		option.addEventListener("click", () => {
			sendCommand("reminder.add", {
				seatNumber,
				reminder: {
					kind,
					text,
					sourceCharacterId,
					...(effects ? { effects } : {}),
				},
			});
			reminderPickerSeat = null;
			renderJoinedView();
		});
		container.append(option);
	};
	for (const character of packCharacters) {
		const characterReminders = inPlay.has(character.id)
			? (character.reminders ?? [])
			: [];
		const globalReminders = character.globalReminders ?? [];
		if (characterReminders.length === 0 && globalReminders.length === 0) {
			continue;
		}
		const group = el("div", "reminder-picker-group");
		group.dataset.testid = "reminder-picker-group";
		group.dataset.sourceCharacterId = character.id;
		group.append(
			el("div", "reminder-picker-group-name", character.name),
		);
		const groupOptions = el("div", "reminder-picker-group-options");
		for (const reminder of characterReminders) {
			addOption(
				groupOptions,
				"character",
				reminder,
				character.id,
				character.reminderEffects?.[reminder],
			);
		}
		for (const reminder of globalReminders) {
			addOption(groupOptions, "global", reminder, character.id);
		}
		group.append(groupOptions);
		options.append(group);
	}
	picker.append(options);

	const custom = el("div", "reminder-custom");
	const input = document.createElement("input");
	input.dataset.testid = "custom-reminder-input";
	input.maxLength = 16;
	input.placeholder = "Custom note";
	input.setAttribute("aria-label", "Custom reminder");
	const addCustom = el("button", "primary", "Add note");
	addCustom.type = "button";
	addCustom.dataset.testid = "add-custom-reminder";
	addCustom.disabled = true;
	input.addEventListener("input", () => {
		addCustom.disabled = input.value.trim().length === 0;
	});
	addCustom.addEventListener("click", () => {
		const text = input.value.trim();
		if (!text) return;
		sendCommand("reminder.add", {
			seatNumber,
			reminder: { kind: "custom", text },
		});
		reminderPickerSeat = null;
		renderJoinedView();
	});
	custom.append(input, addCustom);
	picker.append(custom);

	overlay.append(picker);
	return overlay;
}

const nightIcons: ReadonlyArray<{ id: string; label: string }> = [
	{ id: "got-it", label: "Got it" },
	{ id: "yes", label: "Yes" },
	{ id: "no", label: "No" },
	{ id: "good", label: "Good" },
	{ id: "evil", label: "Evil" },
	{ id: "clockwise", label: "Clockwise" },
	{ id: "anticlockwise", label: "Anticlockwise" },
	{ id: "0", label: "0" },
	{ id: "1", label: "1" },
	{ id: "2", label: "2" },
	{ id: "3", label: "3" },
	{ id: "4", label: "4" },
	{ id: "5", label: "5" },
	{ id: "player", label: "Player" },
	{ id: "character", label: "Character" },
	{ id: "custom", label: "Custom" },
];

const nightHeadings: ReadonlyArray<{ slug: string; label: string }> = [
	{ slug: "use-your-ability", label: "Use your ability?" },
	{ slug: "make-a-choice", label: "Make a choice" },
	{
		slug: "these-characters-are-not-in-play",
		label: "These characters are not in play",
	},
	{ slug: "this-is-the-boss-monster", label: "This is the Boss Monster" },
	{ slug: "these-are-your-henchmen", label: "These are your Henchmen" },
	{ slug: "you-are", label: "You are" },
	{ slug: "this-player-is", label: "This player is" },
	{
		slug: "this-character-selected-you",
		label: "This character selected you",
	},
];

function nightChipLabel(chip: CardChip): string {
	if (chip.kind === "icon") {
		return nightIcons.find((icon) => icon.id === chip.icon)?.label ?? chip.icon;
	}
	if (chip.kind === "card") return chip.heading;
	if (chip.kind === "text") return chip.text;
	if (chip.kind === "grimoire") return "The Grimoire";
	return chip.name;
}

function nightChipDisplay(chip: CardChip): string {
	const label = nightChipLabel(chip);
	if (chip.kind !== "card" || chip.values.length === 0) return label;
	return [label, ...chip.values.map(nightChipLabel)].join(" ");
}

function nightHeadingValues(
	slug: string,
	state: PublicTableState,
	seatNumber: number,
): CardChip[] {
	const seated = state.participants
		.filter(
			(participant): participant is PublicParticipant & { seatNumber: number } =>
				participant.role === "player" && participant.seatNumber !== null,
		)
		.sort((a, b) => a.seatNumber - b.seatNumber);
	const seatOf = (number: number) =>
		state.seats?.find((seat) => seat.seatNumber === number);
	if (slug === "these-are-your-henchmen") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "henchman",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "this-is-the-boss-monster") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "boss-monster",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "these-characters-are-not-in-play") {
		return (state.setup?.bluffs ?? [])
			.filter((token): token is CharacterToken => token !== null)
			.map((token) => ({ kind: "character", name: token.name }));
	}
	if (slug === "you-are") {
		const character =
			seatOf(seatNumber)?.shownCharacter ?? seatOf(seatNumber)?.character;
		return character ? [{ kind: "character", name: character.name }] : [];
	}
	return [];
}

function nightReminderWarning(reminders: Reminder[]): string | null {
	for (const reminder of reminders) {
		if (/drunk|poison/i.test(reminder.text)) return reminder.text;
		const effects = JSON.stringify(reminder.effects ?? {});
		if (/drunk|poison/i.test(effects)) {
			return reminder.text || (/drunk/i.test(effects) ? "Drunk" : "Poisoned");
		}
	}
	return null;
}

function appendNightReminderText(container: HTMLElement, text: string): void {
	const keywordPattern =
		/\b(Boss Monsters?|Henchmen|Henchman|Innocents?|Strangers?|Drifters?)\b/g;
	let lastIndex = 0;
	for (const match of text.matchAll(keywordPattern)) {
		const index = match.index ?? 0;
		if (index > lastIndex) {
			container.append(document.createTextNode(text.slice(lastIndex, index)));
		}
		const keyword = el("span", "night-reminder-keyword", match[0]);
		keyword.dataset.testid = "night-reminder-keyword";
		container.append(keyword);
		lastIndex = index + match[0].length;
	}
	if (lastIndex < text.length) {
		container.append(document.createTextNode(text.slice(lastIndex)));
	}
}

function grimoireSnapshotFromTable(
	state: PublicTableState,
): GrimoireSnapshot {
	const seats: GrimoireSeat[] = [];
	for (
		let seatNumber = 1;
		seatNumber <= state.seatCount;
		seatNumber += 1
	) {
		const seat = state.seats?.find(
			(candidate) => candidate.seatNumber === seatNumber,
		);
		const character = seat?.character
			? {
					id: seat.character.id,
					name: seat.character.name,
					type: seat.character.type,
				}
			: null;
		const reminders = (seat?.reminders ?? []).map((reminder) => ({
			text: reminder.text,
			kind: reminder.kind,
		}));
		seats.push({ seatNumber, character, reminders });
	}
	const bluffs = (state.setup?.bluffs ?? [])
		.filter((token): token is CharacterToken => token !== null)
		.map((token) => ({ id: token.id, name: token.name, type: token.type }));
	return { seats, bluffs };
}

function renderGrimoireCopyOverlay(
	snapshot: GrimoireSnapshot,
	editor: {
		snapshot: GrimoireSnapshot;
		picker:
			| { kind: "seat"; seatIndex: number }
			| { kind: "bluff"; index: number }
			| null;
	} | null,
	playerInfo?: { nightNumber: number },
): HTMLElement {
	const overlay = el(
		"div",
		editor ? "grimoire-copy-overlay" : "grimoire-copy-overlay player",
	);
	overlay.dataset.testid = "grimoire-copy-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "The Grimoire");
	const panel = el("section", "grimoire-copy");
	const title = el("h2", "grimoire-copy-title", "The Grimoire");
	title.dataset.testid = "grimoire-copy-title";
	panel.append(title);
	let subtitle = "Changes here never touch the real grimoire.";
	if (editor) {
		const recipient = nightCardDialog?.recipients[0];
		const recipientSeat = recipient
			? current?.state.seats?.find(
					(seat) => seat.seatNumber === recipient.seatNumber,
				)
			: undefined;
		const characterName = recipientSeat?.character?.name;
		if (recipient && characterName) {
			subtitle = `Copy for ${recipient.name} (${characterName}). Changes here never touch the real grimoire.`;
		} else if (recipient) {
			subtitle = `Copy for ${recipient.name}. Changes here never touch the real grimoire.`;
		}
	} else {
		const storyteller = current?.state.storytellerName ?? "the storyteller";
		subtitle = `Sent by ${storyteller}, night ${playerInfo?.nightNumber ?? 1}. Read only.`;
	}
	panel.append(el("p", "grimoire-copy-subtitle", subtitle));

	const board = el("div", "grimoire-copy-board");
	board.dataset.testid = "grimoire-copy-board";
	const arena = el("div", "grimoire-copy-arena");
	const totalSeats = Math.max(1, snapshot.seats.length);
	for (const [seatIndex, seat] of snapshot.seats.entries()) {
		const seatEl = el("div", "grimoire-copy-seat");
		seatEl.dataset.testid = "grimoire-copy-seat";
		seatEl.dataset.seat = String(seat.seatNumber);
		const angle = -Math.PI / 2 + (2 * Math.PI * seatIndex) / totalSeats;
		seatEl.style.setProperty("--x", `${50 + 42 * Math.cos(angle)}%`);
		seatEl.style.setProperty("--y", `${50 + 37 * Math.sin(angle)}%`);
		const openPicker = () => {
			if (!editor) return;
			editor.picker = { kind: "seat", seatIndex };
			renderJoinedView();
		};
		const editing =
			editor?.picker?.kind === "seat" &&
			editor.picker.seatIndex === seatIndex;
		if (seat.character) {
			const token = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-token",
					`team-${seat.character.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				seat.character.name,
			);
			token.dataset.testid = "grimoire-copy-token";
			token.dataset.characterId = seat.character.id;
			if (token instanceof HTMLButtonElement) {
				token.type = "button";
				token.addEventListener("click", openPicker);
			}
			seatEl.append(token);
		} else if (editor) {
			const empty = el(
				"button",
				editing ? "grimoire-copy-empty editing" : "grimoire-copy-empty",
				"Empty",
			);
			empty.type = "button";
			empty.addEventListener("click", openPicker);
			seatEl.append(empty);
		}
		if (seat.reminders.length > 0) {
			const reminders = el("div", "grimoire-copy-reminders");
			for (const reminder of seat.reminders) {
				const chip = el(
					"span",
					reminder.kind === "custom"
						? "grimoire-copy-reminder custom"
						: "grimoire-copy-reminder",
					reminder.text,
				);
				chip.dataset.testid = "grimoire-copy-reminder";
				chip.dataset.reminderText = reminder.text;
				reminders.append(chip);
			}
			seatEl.append(reminders);
		}
		arena.append(seatEl);
	}

	if (snapshot.bluffs.length > 0) {
		const bluffs = el("div", "grimoire-bluffs");
		bluffs.dataset.testid = "grimoire-bluffs";
		bluffs.append(el("h3", "grimoire-bluffs-title", "Bluffs"));
		const list = el("div", "grimoire-bluff-list");
		for (const [index, bluff] of snapshot.bluffs.entries()) {
			const editing =
				editor?.picker?.kind === "bluff" && editor.picker.index === index;
			const node = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-bluff",
					`team-${bluff.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				bluff.name,
			);
			node.dataset.testid = "grimoire-copy-bluff";
			node.dataset.characterId = bluff.id;
			if (node instanceof HTMLButtonElement) {
				node.type = "button";
				node.addEventListener("click", () => {
					if (!editor) return;
					editor.picker = { kind: "bluff", index };
					renderJoinedView();
				});
			}
			list.append(node);
		}
		bluffs.append(list);
		arena.append(bluffs);
	}
	board.append(arena);
	panel.append(board);

	if (editor?.picker) {
		const target = editor.picker;
		const closePicker = () => {
			editor.picker = null;
			renderJoinedView();
		};
		const picker = el("div", "grimoire-copy-picker");
		picker.dataset.testid = "grimoire-copy-picker";
		picker.append(el("h3", undefined, "Choose character"));
		const options = el("div", "grimoire-copy-options");
		for (const character of packCharacters) {
			const option = el(
				"button",
				"grimoire-copy-character-option",
				character.name,
			);
			option.type = "button";
			option.dataset.testid = "grimoire-copy-character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => {
				const token = {
					id: character.id,
					name: character.name,
					type: character.type,
				};
				if (target.kind === "seat") {
					const seat = editor.snapshot.seats[target.seatIndex];
					if (seat) {
						const previous = seat.character;
						const staleReminders = new Set(
							previous
								? (packCharacters.find(
										(character) => character.id === previous.id,
									)?.reminders ?? [])
								: [],
						);
						seat.character = token;
						seat.reminders = seat.reminders.filter(
							(reminder) =>
								reminder.kind !== "character" ||
								!staleReminders.has(reminder.text),
						);
					}
				} else {
					editor.snapshot.bluffs[target.index] = token;
				}
				closePicker();
			});
			options.append(option);
		}
		picker.append(options);
		const cancel = el(
			"button",
			"secondary grimoire-copy-picker-cancel",
			"Cancel",
		);
		cancel.type = "button";
		cancel.dataset.testid = "grimoire-copy-picker-cancel";
		cancel.addEventListener("click", () => {
			if (target.kind === "seat") {
				const seat = editor.snapshot.seats[target.seatIndex];
				if (seat) {
					seat.character = null;
				}
			} else {
				editor.snapshot.bluffs.splice(target.index, 1);
			}
			closePicker();
		});
		picker.append(cancel);

		if (target.kind === "seat") {
			const seat = editor.snapshot.seats[target.seatIndex];
			if (seat) {
				if (seat.reminders.length > 0) {
					const existing = el(
						"div",
						"grimoire-copy-existing-reminders",
					);
					for (const [reminderIndex, reminder] of seat.reminders.entries()) {
						const remove = el(
							"button",
							"grimoire-copy-reminder-remove",
							`× ${reminder.text}`,
						);
						remove.type = "button";
						remove.dataset.testid = "grimoire-copy-reminder-remove";
						remove.dataset.reminderText = reminder.text;
						remove.addEventListener("click", () => {
							seat.reminders.splice(reminderIndex, 1);
							closePicker();
						});
						existing.append(remove);
					}
					picker.append(existing);
				}
				const reminderOptions = el(
					"div",
					"grimoire-copy-reminder-options",
				);
				const inPlay = new Set(
					editor.snapshot.seats
						.map((copySeat) => copySeat.character?.id)
						.filter(
							(id): id is string => typeof id === "string",
						),
				);
				const seen = new Set<string>();
				const addReminderOption = (
					kind: "character" | "global",
					text: string,
				) => {
					const key = `${kind}:${text}`;
					if (seen.has(key)) return;
					seen.add(key);
					const option = el(
						"button",
						"grimoire-copy-reminder-option",
						text,
					);
					option.type = "button";
					option.dataset.testid = "grimoire-copy-reminder-option";
					option.dataset.reminderText = text;
					option.addEventListener("click", () => {
						seat.reminders.push({ text, kind });
						closePicker();
					});
					reminderOptions.append(option);
				};
				for (const character of packCharacters) {
					if (!inPlay.has(character.id)) continue;
					for (const reminder of character.reminders ?? []) {
						addReminderOption("character", reminder);
					}
				}
				for (const character of packCharacters) {
					for (const reminder of character.globalReminders ?? []) {
						addReminderOption("global", reminder);
					}
				}
				if (reminderOptions.childElementCount > 0) {
					picker.append(reminderOptions);
				}
			}
		}
		panel.append(picker);
	}

	const footer = el("div", "grimoire-copy-footer");
	if (editor) {
		const save = el("button", "primary grimoire-copy-save", "Save");
		save.type = "button";
		save.dataset.testid = "grimoire-copy-save";
		save.addEventListener("click", () => {
			if (!nightCardDialog || !grimoireCopyEditor) return;
			nightCardDialog.message.push({
				kind: "grimoire",
				snapshot: grimoireCopyEditor.snapshot,
			});
			grimoireCopyEditor = null;
			renderJoinedView();
		});
		const cancel = el("button", "secondary grimoire-copy-cancel", "Cancel");
		cancel.type = "button";
		cancel.dataset.testid = "grimoire-copy-cancel";
		cancel.addEventListener("click", () => {
			grimoireCopyEditor = null;
			renderJoinedView();
		});
		footer.append(save, cancel);
	} else {
		const close = el("button", "secondary grimoire-copy-close", "Close");
		close.type = "button";
		close.dataset.testid = "grimoire-copy-close";
		close.addEventListener("click", () => {
			playerGrimoireCopy = null;
			renderJoinedView();
		});
		footer.append(close);
	}
	panel.append(footer);
	overlay.append(panel);
	return overlay;
}

function renderPlayerNightCard(state: PublicTableState): HTMLElement {
	const panel = el("section", "player-night-card");
	panel.dataset.testid = "player-night-card";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "The Storyteller woke you:");
	const header = el("div", "player-night-card-header");
	const title = el("h2", "player-night-card-title", "The Storyteller woke you:");
	title.dataset.testid = "player-night-card-title";
	const close = el("button", "player-night-card-close", "×");
	close.type = "button";
	close.dataset.testid = "player-night-card-close";
	close.setAttribute("aria-label", "Close");
	close.addEventListener("click", () => {
		playerNightPanelOpen = false;
		playerNightPickMode = false;
		renderJoinedView();
	});
	header.append(title, close);
	panel.append(header);

	const makeReceivedChip = (chip: CardChip, card: NightCardView): HTMLElement => {
		const label = nightChipDisplay(chip);
		const isGrimoire = chip.kind === "grimoire";
		const node = el(
			isGrimoire ? "button" : "span",
			isGrimoire ? "player-night-chip grimoire" : "player-night-chip",
			label,
		);
		node.dataset.testid = "player-night-chip";
		node.dataset.chipLabel = label;
		if (isGrimoire && node instanceof HTMLButtonElement) {
			node.type = "button";
			node.addEventListener("click", () => {
				playerGrimoireCopy = {
					snapshot: chip.snapshot,
					nightNumber: card.nightNumber,
				};
				renderJoinedView();
			});
		}
		return node;
	};

	const cards = state.nightCards ?? [];
	const history = el("div", "player-night-history");
	history.dataset.testid = "player-night-history";
	const nights = [...new Set(cards.map((card) => card.nightNumber))].sort(
		(a, b) => a - b,
	);
	for (const night of nights) {
		const group = el("div", "player-night-group");
		group.dataset.testid = "player-night-group";
		group.dataset.night = String(night);
		group.append(el("h3", "player-night-group-title", `Night ${night}`));

		const received = el("div", "player-night-received");
		received.dataset.testid = "player-night-received";
		const receivedLabel = el(
			"span",
			"player-night-received-label",
			"← Received",
		);
		receivedLabel.dataset.testid = "player-night-received-label";
		received.append(receivedLabel);
		const nightCards = cards.filter((card) => card.nightNumber === night);
		for (const card of nightCards) {
			const entry = el("div", "player-night-entry");
			entry.dataset.testid = "player-night-entry";
			entry.dataset.cardId = card.id;
			entry.dataset.status = card.status ?? "sent";
			const chips = el("div", "player-night-chips");
			for (const messageChip of card.message ?? []) {
				chips.append(makeReceivedChip(messageChip, card));
			}
			entry.append(chips);
			received.append(entry);
		}
		group.append(received);

		const answeredCards = nightCards.filter(
			(card) => (card.answers ?? []).length > 0,
		);
		if (answeredCards.length > 0) {
			const sent = el("div", "player-night-sent");
			sent.dataset.testid = "player-night-sent";
			const sentLabel = el("span", "player-night-sent-label", "← Sent");
			sentLabel.dataset.testid = "player-night-sent-label";
			sent.append(sentLabel);
			for (const card of answeredCards) {
				const entry = el("div", "player-night-sent-entry");
				entry.dataset.testid = "player-night-sent-entry";
				entry.dataset.cardId = card.id;
				const chips = el("div", "player-night-chips");
				for (const answer of card.answers ?? []) {
					for (const chip of answer.message ?? []) {
						chips.append(makeReceivedChip(chip, card));
					}
				}
				entry.append(chips);
				sent.append(entry);
			}
			group.append(sent);
		}
		history.append(group);
	}
	panel.append(history);

	const palette = el("div", "player-night-palette");
	const replyDefs: Array<{
		reply: string;
		label: string;
	}> = [
		{ reply: "got-it", label: "Got it" },
		{ reply: "yes", label: "Yes" },
		{ reply: "no", label: "No" },
		{ reply: "player", label: "Player" },
		{ reply: "character", label: "Character" },
		{ reply: "custom", label: "Custom" },
	];
	for (const def of replyDefs) {
		const button = el("button", "player-night-reply", def.label);
		button.type = "button";
		button.dataset.testid = "player-night-reply";
		button.dataset.reply = def.reply;
		if (def.reply === "player" && playerNightPickMode) {
			button.dataset.active = "true";
		}
		button.addEventListener("click", () => {
			if (def.reply === "got-it" || def.reply === "yes" || def.reply === "no") {
				playerNightResponse.push({ kind: "icon", icon: def.reply });
			} else if (def.reply === "player") {
				playerNightPickMode = !playerNightPickMode;
			} else if (def.reply === "character") {
				playerNightCharacterPickerOpen = !playerNightCharacterPickerOpen;
				if (playerNightCharacterPickerOpen) {
					playerNightCustomOpen = false;
					ensureReferenceLoaded();
				}
			} else if (def.reply === "custom") {
				playerNightCustomOpen = !playerNightCustomOpen;
				if (playerNightCustomOpen) playerNightCharacterPickerOpen = false;
			}
			renderJoinedView();
		});
		palette.append(button);
	}
	panel.append(palette);

	if (playerNightPickMode) {
		const pickRow = el("div", "player-night-pick-row");
		const hint = el(
			"span",
			"player-night-pick-hint",
			"Select a player by clicking on their token in the town square",
		);
		hint.dataset.testid = "player-night-pick-hint";
		const cancel = el("button", "player-night-pick-cancel", "Cancel");
		cancel.type = "button";
		cancel.dataset.testid = "player-night-pick-cancel";
		cancel.addEventListener("click", () => {
			playerNightPickMode = false;
			renderJoinedView();
		});
		pickRow.append(hint, cancel);
		panel.append(pickRow);
	}

	if (playerNightCharacterPickerOpen) {
		const options = el("div", "player-night-character-options");
		for (const character of referenceCharacters) {
			const option = el(
				"button",
				"player-night-character-option",
				character.name,
			);
			option.type = "button";
			option.dataset.testid = "player-night-character-option";
			option.dataset.name = character.name;
			option.addEventListener("click", () => {
				playerNightResponse.push({ kind: "character", name: character.name });
				playerNightCharacterPickerOpen = false;
				renderJoinedView();
			});
			options.append(option);
		}
		panel.append(options);
	}

	if (playerNightCustomOpen) {
		const custom = el("div", "player-night-custom");
		const input = el("input", "player-night-custom-input") as HTMLInputElement;
		input.type = "text";
		input.dataset.testid = "player-night-custom-input";
		input.setAttribute("aria-label", "Custom reply");
		const add = el("button", "player-night-custom-add", "Add");
		add.type = "button";
		add.dataset.testid = "player-night-custom-add";
		add.addEventListener("click", () => {
			const text = input.value.trim();
			if (!text) return;
			playerNightResponse.push({ kind: "text", text });
			playerNightCustomOpen = false;
			renderJoinedView();
		});
		custom.append(input, add);
		panel.append(custom);
	}

	const responseRow = el("div", "player-night-response");
	responseRow.dataset.testid = "player-night-response";
	const responseLabel = el("span", "player-night-response-label", "Response");
	responseRow.append(responseLabel);
	for (const chip of playerNightResponse) {
		const label = nightChipLabel(chip);
		const node = el("span", "player-night-response-chip", label);
		node.dataset.testid = "player-night-response-chip";
		node.dataset.kind = chip.kind;
		node.dataset.chipLabel = label;
		if (chip.kind === "player") node.dataset.name = chip.name;
		responseRow.append(node);
	}
	const clear = el("button", "player-night-response-clear", "🗑");
	clear.type = "button";
	clear.dataset.testid = "player-night-response-clear";
	clear.setAttribute("aria-label", "Clear response");
	clear.addEventListener("click", () => {
		playerNightResponse = [];
		renderJoinedView();
	});
	responseRow.append(clear);
	panel.append(responseRow);

	const footer = el("div", "player-night-footer");
	const send = el("button", "primary player-night-send", "Send");
	send.type = "button";
	send.dataset.testid = "player-night-send";
	send.disabled =
		playerNightResponse.length === 0 || pendingPlayerNightReplyId !== null;
	send.addEventListener("click", () => {
		const allCards = state.nightCards ?? [];
		const latest = allCards[allCards.length - 1];
		if (
			!latest ||
			playerNightResponse.length === 0 ||
			pendingPlayerNightReplyId !== null
		) {
			return;
		}
		pendingPlayerNightReplyId = sendCommand("night-card.reply", {
			cardId: latest.id,
			message: playerNightResponse,
		});
		send.disabled = true;
	});
	footer.append(send);
	panel.append(footer);
	return panel;
}

function renderNightCard(state: PublicTableState): HTMLElement {
	const dialog = nightCardDialog;
	const overlay = el("div", "night-card-overlay");
	if (!dialog) return overlay;
	const card = el("section", "night-card");
	card.dataset.testid = "night-card";
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-label", "Night card");

	const header = el("div", "night-card-header");
	const headingGroup = el("div", "night-card-heading-group");
	const title = el("h2", "night-card-title", "Wake");
	title.dataset.testid = "night-card-title";
	headingGroup.append(title);
	for (const recipient of dialog.recipients) {
		const chip = el(
			"span",
			"night-card-recipient",
			recipient.name,
		);
		chip.dataset.testid = "night-card-recipient";
		chip.dataset.seat = String(recipient.seatNumber);
		headingGroup.append(chip);
	}
	const addRecipient = el("button", "night-card-add-recipient", "+");
	addRecipient.type = "button";
	addRecipient.dataset.testid = "night-card-add-recipient";
	addRecipient.setAttribute("aria-label", "Add recipient");
	addRecipient.addEventListener("click", () => {
		if (!nightCardDialog) return;
		nightCardDialog.pickerOpen = !nightCardDialog.pickerOpen;
		renderJoinedView();
	});
	headingGroup.append(addRecipient);
	const close = el("button", "night-card-close", "×");
	close.type = "button";
	close.dataset.testid = "night-card-close";
	close.setAttribute("aria-label", "Close night card");
	close.addEventListener("click", () => {
		nightCardDialog = null;
		grimoireCopyEditor = null;
		renderJoinedView();
	});
	header.append(headingGroup, close);
	card.append(header);

	if (dialog.pickerOpen) {
		const picker = el("div", "night-card-recipient-picker");
		picker.dataset.testid = "night-card-recipient-picker";
		const recipients = dialog.recipients;
		const candidates = state.participants
			.filter(
				(participant): participant is PublicParticipant & { seatNumber: number } =>
					participant.role === "player" &&
					participant.seatNumber !== null &&
					!recipients.some(
						(recipient) =>
							recipient.seatNumber === participant.seatNumber ||
							recipient.name === participant.name,
					),
			)
			.sort((a, b) => a.seatNumber - b.seatNumber);
		for (const candidate of candidates) {
			const option = el(
				"button",
				"night-card-recipient-option",
				candidate.name,
			);
			option.type = "button";
			option.dataset.testid = "night-card-recipient-option";
			option.dataset.seat = String(candidate.seatNumber);
			option.addEventListener("click", () => {
				if (!nightCardDialog) return;
				nightCardDialog.recipients.push({
					name: candidate.name,
					seatNumber: candidate.seatNumber,
				});
				nightCardDialog.pickerOpen = false;
				renderJoinedView();
			});
			picker.append(option);
		}
		card.append(picker);
	}

	const seatData = state.seats?.find(
		(seat) => seat.seatNumber === dialog.seatNumber,
	);
	const official = seatData?.character;
	const packCharacter = official
		? packCharacters.find((character) => character.id === official.id)
		: undefined;
	const reminderLabels = [
		...(packCharacter?.reminders ?? []),
		...(packCharacter?.globalReminders ?? []),
	];
	if (reminderLabels.length > 0) {
		const reminder = el("p", "night-reminder");
		reminder.dataset.testid = "night-reminder";
		appendNightReminderText(reminder, reminderLabels.join(" · "));
		card.append(reminder);
	}
	const warning = nightReminderWarning(seatData?.reminders ?? []);
	if (warning !== null) {
		const line = el("p", "night-card-warning", `Warning: ${warning}`);
		line.dataset.testid = "night-card-warning";
		card.append(line);
	}

	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === dialog.seatNumber,
	);
	const sentCards = (state.nightCards ?? []).filter((sent) =>
		sent.recipients?.some(
			(recipient) =>
				recipient.name === occupant?.name ||
				recipient.seatNumber === dialog.seatNumber,
		),
	);
	if (sentCards.length > 0) {
		const history = el("div", "night-card-history");
		history.dataset.testid = "night-card-history";
		const nights = [...new Set(sentCards.map((sent) => sent.nightNumber))].sort(
			(a, b) => a - b,
		);
		for (const night of nights) {
			const group = el("div", "night-card-history-group");
			group.dataset.testid = "night-card-history-group";
			group.dataset.night = String(night);
			group.append(
				el("h3", "night-card-history-title", `Night ${night}`),
			);
			for (const sent of sentCards.filter(
				(candidate) => candidate.nightNumber === night,
			)) {
				const entry = el("div", "night-card-sent-entry");
				entry.dataset.testid = "night-card-sent-entry";
				entry.dataset.cardId = sent.id;
				const status = sent.status ?? "sent";
				entry.dataset.status = status;
				const statusLabel =
					status === "answered"
						? "Answered"
						: status === "opened"
							? "Opened"
							: "Sent";
				const statusEl = el(
					"span",
					"night-card-entry-status",
					statusLabel,
				);
				statusEl.dataset.testid = "night-card-entry-status";
				entry.append(
					statusEl,
					el(
						"span",
						"night-card-entry-message",
						sent.message.map(nightChipDisplay).join(" "),
					),
				);
				for (const answer of sent.answers ?? []) {
					const reply = el(
						"div",
						"night-card-reply-entry",
						answer.message.map(nightChipLabel).join(" "),
					);
					reply.dataset.testid = "night-card-reply-entry";
					reply.dataset.from = answer.name;
					entry.append(reply);
				}
				group.append(entry);
			}
			history.append(group);
		}
		card.append(history);
	}

	const messageRow = el("div", "night-message-row");
	messageRow.append(el("span", "night-message-label", "New message"));
	const chips = el("div", "night-message-chips");
	for (const [chipIndex, messageChip] of dialog.message.entries()) {
		const chip = el(
			"span",
			messageChip.kind === "grimoire"
				? "night-message-chip grimoire"
				: "night-message-chip",
		);
		chip.dataset.testid = "night-message-chip";
		const label = nightChipLabel(messageChip);
		chip.dataset.chipLabel = label;
		chip.append(el("span", "night-message-chip-label", label));
		if (messageChip.kind === "card") {
			for (const [valueIndex, value] of messageChip.values.entries()) {
				if (value.kind !== "player" && value.kind !== "character") continue;
				const suggestion = el("span", "night-card-suggestion");
				suggestion.dataset.testid = "night-card-suggestion";
				suggestion.dataset.name = value.name;
				suggestion.append(
					el("span", "night-card-suggestion-name", value.name),
				);
				const remove = el("button", "night-card-suggestion-remove", "×");
				remove.type = "button";
				remove.dataset.testid = "night-card-suggestion-remove";
				remove.setAttribute("aria-label", `Remove ${value.name}`);
				remove.addEventListener("click", () => {
					if (!nightCardDialog) return;
					const target = nightCardDialog.message[chipIndex];
					if (target?.kind !== "card") return;
					target.values.splice(valueIndex, 1);
					renderJoinedView();
				});
				suggestion.append(remove);
				chip.append(suggestion);
			}
		}
		chips.append(chip);
	}
	const clear = el("button", "night-message-clear", "Clear");
	clear.type = "button";
	clear.dataset.testid = "night-message-clear";
	clear.setAttribute("aria-label", "Clear message");
	clear.addEventListener("click", () => {
		if (!nightCardDialog) return;
		nightCardDialog.message = [];
		renderJoinedView();
	});
	messageRow.append(chips, clear);
	card.append(messageRow);

	const iconRow = el("div", "night-icon-row");
	for (const icon of nightIcons) {
		const button = el("button", "night-icon", icon.label);
		button.type = "button";
		button.dataset.testid = "night-icon";
		button.dataset.icon = icon.id;
		button.setAttribute("aria-label", icon.label);
		button.addEventListener("click", () => {
			if (!nightCardDialog) return;
			nightCardDialog.message.push({ kind: "icon", icon: icon.id });
			renderJoinedView();
		});
		iconRow.append(button);
	}
	card.append(iconRow);

	if (official && packCharacter?.flags?.includes("grimoire")) {
		const showGrimoire = el(
			"button",
			"night-show-grimoire",
			`${official.name}: Show Grimoire`,
		);
		showGrimoire.type = "button";
		showGrimoire.dataset.testid = "night-show-grimoire";
		showGrimoire.addEventListener("click", () => {
			grimoireCopyEditor = {
				snapshot: grimoireSnapshotFromTable(state),
				picker: null,
			};
			renderJoinedView();
		});
		card.append(showGrimoire);
	}

	const headingRow = el("div", "night-card-heading-row");
	for (const heading of nightHeadings) {
		const button = el("button", "night-card-heading", heading.label);
		button.type = "button";
		button.dataset.testid = "night-card-heading";
		button.dataset.heading = heading.slug;
		button.addEventListener("click", () => {
			if (!nightCardDialog) return;
			nightCardDialog.message.push({
				kind: "card",
				heading: heading.label,
				values: nightHeadingValues(
					heading.slug,
					state,
					dialog.seatNumber,
				),
			});
			renderJoinedView();
		});
		headingRow.append(button);
	}
	card.append(headingRow);

	const footer = el("div", "night-card-footer");
	const send = el("button", "primary night-card-send", "Send");
	send.type = "button";
	send.dataset.testid = "night-card-send";
	send.disabled =
		dialog.message.length === 0 || pendingNightCardSendId !== null;
	send.addEventListener("click", () => {
		if (
			!nightCardDialog ||
			nightCardDialog.message.length === 0 ||
			pendingNightCardSendId !== null
		) {
			return;
		}
		pendingNightCardSendId = sendCommand("night-card.send", {
			recipientNames: nightCardDialog.recipients.map(
				(recipient) => recipient.name,
			),
			message: nightCardDialog.message,
		});
		send.disabled = true;
	});
	footer.append(send);
	card.append(footer);

	overlay.append(card);
	return overlay;
}

function focusSelectorFor(node: Element | null): string | null {
	if (!(node instanceof HTMLElement) || !table.contains(node)) return null;
	const action = node.dataset.action;
	if (action) {
		const seat = node.dataset.seat;
		return seat
			? `[data-action="${action}"][data-seat="${seat}"]`
			: `[data-action="${action}"]`;
	}
	if (node.dataset.tab) return `[data-tab="${node.dataset.tab}"]`;
	return null;
}

function formatTimerRemaining(ms: number): string {
	const total = Math.ceil(Math.max(0, ms) / 1000);
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function playTimerBeep(): void {
	const beep = new Audio(
		"data:audio/wav;base64,UklGRtQEAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YbAEAACAgIKDgX55d3l/h42NhntwbHB9jJeYjXpoYGZ5kKGjlHphVVx0k6qvnXxcSlFulbO6p39XQEVnlbvGsYRTNjlek8HSvYpRLC1UkcfdyZJRJCBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r+AQB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv4BAHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1Af7/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUCAv+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139uubTYiOG6r0tOudUItPmyhxsmse045RGqYur+of1hFTGqRrrWjg2JQVWyLo6qehWtcXm+GmZ+XhXJnaHOCj5OPhHlycniAhoiGgX58fX8=",
	);
	void beep.play().catch(() => {
		// Audio may be unavailable; the visual countdown still finishes.
	});
}

function updateTimerDisplayElement(display: HTMLElement): void {
	const previousStatus = display.dataset.status;
	const endsRaw = display.dataset.endsAt;
	const endsAt = endsRaw === undefined ? null : Number(endsRaw);
	const hasEnds = endsAt !== null && Number.isFinite(endsAt);
	const remainingMs = hasEnds
		? Math.max(0, (endsAt as number) - Date.now())
		: Math.max(0, Number(display.dataset.remainingMs) || 0);
	const status =
		remainingMs <= 0
			? "finished"
			: hasEnds
				? "running"
				: "paused";
	display.dataset.status = status;
	const time = display.querySelector<HTMLElement>(".timer-time");
	if (time) time.textContent = formatTimerRemaining(remainingMs);
	if (
		previousStatus !== undefined &&
		previousStatus !== "finished" &&
		status === "finished" &&
		display.dataset.sound === "true"
	) {
		const key = display.dataset.timerKey ?? "";
		if (timerBeepedKey !== key) {
			timerBeepedKey = key;
			playTimerBeep();
		}
	}
}

function updateTimerDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="timer-display"]',
	)) {
		updateTimerDisplayElement(display);
	}
}

function updatePointingCountdownDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="pointing-countdown-display"]',
	)) {
		const endsAt = Number(display.dataset.endsAt);
		if (!Number.isFinite(endsAt)) continue;
		if (Date.now() >= endsAt) {
			if (display.dataset.frozen === "true") continue;
			display.dataset.frozen = "true";
			display.textContent = "FREEZE";
			renderJoinedView();
			return;
		}
		const seconds = Math.max(
			1,
			Math.ceil((endsAt - Date.now()) / 1000),
		);
		display.textContent = String(seconds);
	}
}

function renderTimerDisplay(timer: TimerView): HTMLElement {
	const display = el("div", "timer-display");
	display.dataset.testid = "timer-display";
	if (timer.title) {
		display.append(el("span", "timer-title", timer.title));
	}
	const time = el("span", "timer-time");
	display.append(time);
	display.dataset.remainingMs = String(timer.remainingMs);
	display.dataset.sound = timer.sound ? "true" : "false";
	display.dataset.timerKey = `${timer.startedAt}:${timer.durationMs}`;
	display.dataset.status = timer.status;
	if (timer.endsAt !== null) display.dataset.endsAt = String(timer.endsAt);
	updateTimerDisplayElement(display);
	return display;
}

function renderTimerDialog(state: PublicTableState): HTMLElement {
	const dialogState = timerDialog;
	const overlay = el("div", "token-editor-overlay");
	if (!dialogState) return overlay;
	const dialog = el("section", "token-editor timer-dialog");
	dialog.dataset.testid = "timer-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Timer");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Timer"));
	dialog.append(header);

	const minutesLabel = el("label", "timer-field");
	minutesLabel.append(el("span", undefined, "Minutes"));
	const minutesInput = document.createElement("input");
	minutesInput.type = "number";
	minutesInput.min = "0";
	minutesInput.max = "60";
	minutesInput.step = "any";
	minutesInput.dataset.testid = "timer-minutes";
	minutesInput.value = dialogState.minutes;
	minutesInput.addEventListener("input", () => {
		if (timerDialog) timerDialog.minutes = minutesInput.value;
	});
	minutesLabel.append(minutesInput);
	dialog.append(minutesLabel);

	const titleLabel = el("label", "timer-field");
	titleLabel.append(el("span", undefined, "Title"));
	const titleInput = document.createElement("input");
	titleInput.type = "text";
	titleInput.dataset.testid = "timer-title";
	titleInput.value = dialogState.title;
	titleInput.addEventListener("input", () => {
		if (timerDialog) timerDialog.title = titleInput.value;
	});
	titleLabel.append(titleInput);
	dialog.append(titleLabel);

	const soundLabel = el("label", "timer-check");
	const soundInput = document.createElement("input");
	soundInput.type = "checkbox";
	soundInput.dataset.testid = "timer-sound";
	soundInput.checked = dialogState.sound;
	soundInput.addEventListener("change", () => {
		if (timerDialog) timerDialog.sound = soundInput.checked;
	});
	soundLabel.append(soundInput, document.createTextNode(" Sound at zero"));
	dialog.append(soundLabel);

	const pauseLabel = el("label", "timer-check");
	const pauseInput = document.createElement("input");
	pauseInput.type = "checkbox";
	pauseInput.dataset.testid = "timer-pause-during-nominations";
	pauseInput.checked = dialogState.pauseDuringNominations;
	pauseInput.addEventListener("change", () => {
		if (timerDialog) {
			timerDialog.pauseDuringNominations = pauseInput.checked;
		}
	});
	pauseLabel.append(
		pauseInput,
		document.createTextNode(" Pause during nominations and votes"),
	);
	dialog.append(pauseLabel);

	const actions = el("div", "timer-actions");
	const start = el("button", "primary", "Start timer");
	start.type = "button";
	start.dataset.testid = "start-timer";
	start.addEventListener("click", () => {
		if (!timerDialog) return;
		const minutes = Number(timerDialog.minutes);
		if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60) return;
		const durationSeconds = Math.round(minutes * 60);
		if (durationSeconds < 1) return;
		const title = timerDialog.title.trim();
		sendCommand("timer.start", {
			durationSeconds,
			...(title ? { title } : {}),
			sound: timerDialog.sound,
			pauseDuringNominations: timerDialog.pauseDuringNominations,
		});
		timerDialog = null;
		renderJoinedView();
	});
	actions.append(start);
	if (state.timer) {
		const cancel = el("button", "secondary", "Cancel timer");
		cancel.type = "button";
		cancel.dataset.testid = "cancel-timer";
		cancel.addEventListener("click", () => {
			sendCommand("timer.cancel", {});
			timerDialog = null;
			renderJoinedView();
		});
		actions.append(cancel);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderRecallIndicator(): HTMLElement {
	const indicator = el(
		"div",
		"recall-indicator",
		"Gong — Return to the town square",
	);
	indicator.dataset.testid = "recall-indicator";
	indicator.setAttribute("role", "status");
	return indicator;
}

function positionPopupMenu(menu: HTMLElement, anchor: HTMLElement): void {
	const rect = anchor.getBoundingClientRect();
	const width = menu.offsetWidth;
	const height = menu.offsetHeight;
	const left = Math.max(
		8,
		Math.min(
			window.innerWidth - width - 8,
			rect.left + rect.width / 2 - width / 2,
		),
	);
	let top = rect.bottom + 6;
	if (top + height > window.innerHeight - 8) {
		top = Math.max(8, rect.top - height - 6);
	}
	menu.style.left = `${left}px`;
	menu.style.top = `${top}px`;
}

function attachHandDrag(
	hand: HTMLElement,
	kind: "nominator" | "nominee",
): void {
	hand.addEventListener("pointerdown", (event) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const onUp = (up: PointerEvent) => {
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			const seatElement = document
				.elementFromPoint(up.clientX, up.clientY)
				?.closest<HTMLElement>('[data-testid="seat"]');
			const seatNumber = Number(seatElement?.dataset.seat);
			if (Number.isInteger(seatNumber) && seatNumber >= 1) {
				sendCommand(
					kind === "nominator"
						? "nomination.nominator"
						: "nomination.nominee",
					{ seatNumber },
				);
			}
		};
		const onCancel = () => {
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
		};
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
	});
}

function renderPointingCenter(
	state: PublicTableState,
	pointing: PointingView,
): HTMLElement {
	const center = el("div", "pointing-center");
	const frozen = pointingFrozen(pointing);
	if (pointing.countdown) {
		const display = el("div", "pointing-countdown-display");
		display.dataset.testid = "pointing-countdown-display";
		display.dataset.endsAt = String(pointing.countdown.endsAt);
		if (frozen) {
			display.dataset.frozen = "true";
			display.textContent = "FREEZE";
		} else {
			const seconds = Math.max(
				1,
				Math.ceil((pointing.countdown.endsAt - Date.now()) / 1000),
			);
			display.textContent = String(seconds);
		}
		center.append(display);
	}
	const names = pointing.currentSelection.map((seatNumber) =>
		seatPlayerName(state, seatNumber),
	);
	const selection = el(
		"div",
		"pointing-current-selection",
		`Current selection: ${names.length > 0 ? names.join(", ") : "—"}`,
	);
	selection.dataset.testid = "pointing-current-selection";
	center.append(
		selection,
		el(
			"p",
			"pointing-hint",
			"Click a token to point; change or withdraw until FREEZE.",
		),
	);
	return center;
}

function renderPointingPanel(
	state: PublicTableState,
	pointing: PointingView,
): HTMLElement {
	const panel = el("section", "pointing-panel");
	panel.dataset.testid = "pointing-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Pointing");
	panel.append(el("h2", "pointing-title", "Pointing"));
	const button = (
		label: string,
		testid: string,
		onClick: () => void,
	): HTMLButtonElement => {
		const node = el("button", "pointing-button", label);
		node.type = "button";
		node.dataset.testid = testid;
		node.addEventListener("click", onClick);
		return node;
	};
	const started = Boolean(pointing.countdown);
	if (!started) {
		const eligibility = el("div", "pointing-eligible");
		eligibility.append(el("span", "pointing-label", "Eligible seats"));
		const row = el("div", "pointing-eligible-row");
		const seatedSeats = state.participants
			.filter(
				(participant) =>
					participant.role === "player" &&
					participant.seatNumber !== null,
			)
			.map((participant) => participant.seatNumber as number)
			.sort((a, b) => a - b);
		for (const seatNumber of seatedSeats) {
			const eligible = pointing.eligibleSeats.includes(seatNumber);
			const toggle = el(
				"button",
				eligible
					? "pointing-eligible-toggle active"
					: "pointing-eligible-toggle",
				String(seatNumber),
			);
			toggle.type = "button";
			toggle.dataset.testid = "pointing-eligible-toggle";
			toggle.dataset.seat = String(seatNumber);
			toggle.setAttribute("aria-pressed", eligible ? "true" : "false");
			toggle.setAttribute(
				"aria-label",
				`Seat ${seatNumber} ${eligible ? "eligible" : "not eligible"}`,
			);
			toggle.addEventListener("click", () => {
				const next = eligible
					? pointing.eligibleSeats.filter(
							(value) => value !== seatNumber,
						)
					: [...pointing.eligibleSeats, seatNumber].sort(
							(a, b) => a - b,
						);
				if (next.length === 0) return;
				sendCommand("pointing.eligible", { eligibleSeats: next });
				renderJoinedView();
			});
			row.append(toggle);
		}
		eligibility.append(row);
		panel.append(eligibility);
	}
	const actions = el("div", "pointing-actions");
	const countdown = button("Countdown", "pointing-countdown", () => {
		sendCommand("pointing.countdown", {});
		renderJoinedView();
	});
	countdown.classList.add("primary");
	countdown.disabled = started;
	const close = button("Close", "pointing-close", () => {
		sendCommand("pointing.close", {});
		renderJoinedView();
	});
	actions.append(countdown, close);
	panel.append(actions);
	const frozen = pointingFrozen(pointing);
	if (frozen) {
		const chosen = pointing.chosenSeats ?? pointing.currentSelection;
		const names = chosen.map((seatNumber) =>
			seatPlayerName(state, seatNumber),
		);
		const chosenLine = el(
			"div",
			"pointing-chosen",
			`Chosen player(s): ${names.length > 0 ? names.join(", ") : "—"}`,
		);
		chosenLine.dataset.testid = "pointing-chosen";
		panel.append(chosenLine);
	}
	return panel;
}

function renderGhostVotesPanel(seatNumber: number): HTMLElement {
	const state = current?.state;
	const panel = el("section", "users-overlay ghost-votes-panel");
	panel.dataset.testid = "ghost-votes-panel";
	panel.dataset.seat = String(seatNumber);
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Ghost votes");
	const header = el("div", "users-overlay-header");
	header.append(el("h2", undefined, `Seat ${seatNumber} ghost votes`));
	const closeButton = el("button", "users-close", "Close");
	closeButton.type = "button";
	closeButton.addEventListener("click", () => {
		ghostVotesSeat = null;
		renderJoinedView();
	});
	header.append(closeButton);
	panel.append(header);
	const closeAndSend = (payload: Record<string, unknown>) => {
		sendCommand("ghost-votes", payload);
		ghostVotesSeat = null;
		renderJoinedView();
	};
	const returnButton = el("button", "primary", "Return ghost vote");
	returnButton.type = "button";
	returnButton.dataset.testid = "ghost-votes-return";
	returnButton.addEventListener("click", () => {
		closeAndSend({ action: "return", seatNumber });
	});
	const returnAll = el(
		"button",
		"secondary",
		"Return all ghost votes",
	);
	returnAll.type = "button";
	returnAll.dataset.testid = "ghost-votes-return-all";
	returnAll.addEventListener("click", () => {
		closeAndSend({ action: "return-all" });
	});
	const moveRow = el("div", "ghost-votes-move");
	const select = document.createElement("select");
	select.dataset.testid = "ghost-votes-move-seat";
	select.setAttribute("aria-label", "Move ghost vote to seat");
	for (
		let number = 1;
		number <= (state?.seatCount ?? 0);
		number += 1
	) {
		const option = document.createElement("option");
		option.value = String(number);
		option.textContent = `Seat ${number}`;
		select.append(option);
	}
	select.value = String(seatNumber);
	const move = el("button", "secondary", "Move");
	move.type = "button";
	move.dataset.testid = "ghost-votes-move";
	move.addEventListener("click", () => {
		closeAndSend({
			action: "move",
			seatNumber,
			targetSeat: Number(select.value),
		});
	});
	moveRow.append(select, move);
	panel.append(returnButton, returnAll, moveRow);
	return panel;
}

function renderNominationsPanel(state: PublicTableState): HTMLElement {
	const panel = el("section", "users-overlay nominations-panel");
	panel.dataset.testid = "nominations-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Today's nominations");
	const header = el("div", "users-overlay-header");
	header.append(el("h2", undefined, "Today's nominations"));
	const closeButton = el("button", "users-close", "Close");
	closeButton.type = "button";
	closeButton.addEventListener("click", () => {
		nominationsOpen = false;
		renderJoinedView();
	});
	header.append(closeButton);
	panel.append(header);
	const entries = state.dayNominations ?? [];
	if (entries.length === 0) {
		const empty = el("div", "nominations-empty", "No nominations today.");
		empty.dataset.testid = "nominations-empty";
		panel.append(empty);
		return panel;
	}
	const list = el("div", "nominations-list");
	for (const entry of entries) {
		const row = el("div", "nominations-entry");
		row.dataset.testid = "nominations-entry";
		row.dataset.nomineeSeat = String(entry.nomineeSeat);
		if (entry.votes !== undefined) row.dataset.votes = String(entry.votes);
		row.dataset.marked = entry.marked ? "true" : "false";
		const entryText =
			entry.votes === undefined
				? `${seatPlayerName(state, entry.nominatorSeat)} nominated ${seatPlayerName(state, entry.nomineeSeat)}`
				: `${seatPlayerName(state, entry.nominatorSeat)} nominated ${seatPlayerName(state, entry.nomineeSeat)} — ${entry.votes} ${entry.votes === 1 ? "vote" : "votes"}`;
		row.append(el("span", "nominations-entry-text", entryText));
		if (entry.marked) {
			row.append(
				el("span", "nominations-marked", "About to die"),
			);
		}
		list.append(row);
	}
	panel.append(list);
	if (state.dayHighest) {
		const highest = el("div", "nominations-highest");
		highest.dataset.testid = "nominations-highest";
		highest.textContent =
			state.dayHighest.count === undefined
				? state.dayHighest.nomineeSeat === null
					? "Tie — nobody marked"
					: `${seatPlayerName(state, state.dayHighest.nomineeSeat)} — highest`
				: state.dayHighest.nomineeSeat === null
					? `Tie — nobody marked (${state.dayHighest.count} votes)`
					: `${seatPlayerName(state, state.dayHighest.nomineeSeat)} — ${state.dayHighest.count} votes`;
		panel.append(highest);
	}
	return panel;
}

function renderNominationClock(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const clock = el("div", "nomination-clock");
	clock.dataset.testid = "nomination-clock";
	if (!nomination) return clock;
	const addHand = (kind: "short" | "long", seatNumber: number) => {
		const hand = el("div", `clock-hand clock-hand-${kind}`);
		hand.dataset.testid = `clock-hand-${kind}`;
		hand.dataset.seat = String(seatNumber);
		const angle = ((seatNumber - 1) / state.seatCount) * 360;
		hand.style.transform = `rotate(${angle}deg)`;
		if (me.role === "storyteller" && !nomination.locked) {
			hand.classList.add("draggable");
			attachHandDrag(
				hand,
				kind === "short" ? "nominator" : "nominee",
			);
		}
		clock.append(hand);
	};
	if (!nomination.noNominator && nomination.nominatorSeat !== null) {
		addHand("short", nomination.nominatorSeat);
	}
	const longSeat = nomination.locked
		? (nomination.sweepSeat ?? nomination.nomineeSeat)
		: nomination.nomineeSeat;
	addHand("long", longSeat);
	return clock;
}

function renderNominationPanel(state: PublicTableState): HTMLElement {
	const nomination = state.nomination;
	const panel = el("section", "nomination-panel");
	panel.dataset.testid = "nomination-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Nomination");
	if (!nomination) return panel;
	panel.append(el("h2", "nomination-title", "Nomination"));
	const button = (
		label: string,
		testid: string,
		onClick: () => void,
	): HTMLButtonElement => {
		const node = el("button", "nomination-button", label);
		node.type = "button";
		node.dataset.testid = testid;
		node.addEventListener("click", onClick);
		return node;
	};
	const seatRow = (
		label: string,
		valueTestid: string,
		seatNumber: number | null,
		changeTestid: string,
		onChange: () => void,
	) => {
		const row = el("div", "nomination-row nomination-seat-row");
		row.append(el("span", "nomination-label", label));
		const name = el(
			"span",
			"nomination-value",
			seatPlayerName(state, seatNumber),
		);
		name.dataset.testid = valueTestid;
		const change = button("Change", changeTestid, onChange);
		change.disabled = nomination.locked;
		row.append(name, change);
		return row;
	};
	panel.append(
		seatRow(
			"Nominator",
			"nomination-nominator",
			nomination.nominatorSeat,
			"nomination-change-nominator",
			() => {
				nominationPick = { kind: "nominator" };
				renderJoinedView();
			},
		),
		seatRow(
			"Nominee",
			"nomination-nominee",
			nomination.nomineeSeat,
			"nomination-change-nominee",
			() => {
				nominationPick = { kind: "nominee" };
				renderJoinedView();
			},
		),
	);
	const checkLabel = el("label", "nomination-check");
	const checkbox = document.createElement("input");
	checkbox.type = "checkbox";
	checkbox.dataset.testid = "nomination-no-nominator";
	checkbox.checked = nomination.noNominator;
	checkbox.disabled = nomination.locked;
	checkbox.addEventListener("change", () => {
		sendCommand("nomination.no-nominator", { enabled: checkbox.checked });
	});
	checkLabel.append(checkbox, document.createTextNode("No nominator"));
	panel.append(checkLabel);
	const addToggle = (
		labelText: string,
		testid: string,
		checked: boolean,
		command: string,
	) => {
		const label = el("label", "nomination-check");
		const input = document.createElement("input");
		input.type = "checkbox";
		input.dataset.testid = testid;
		input.checked = checked;
		input.disabled = nomination.locked;
		input.addEventListener("change", () => {
			sendCommand(command, { enabled: input.checked });
		});
		label.append(input, document.createTextNode(labelText));
		panel.append(label);
	};
	if (packCharacters.some((character) => character.flags?.includes("secret-vote"))) {
		addToggle("Secret vote", "nomination-secret", nomination.secret === true, "nomination.secret");
	}
	addToggle("Exile mode", "nomination-exile", nomination.exile === true, "nomination.exile");
	const majorityRow = el("div", "nomination-row");
	majorityRow.append(el("span", "nomination-label", "Majority"));
	const majority = el(
		"span",
		"nomination-value",
		`${nomination.majority} votes`,
	);
	majority.dataset.testid = "nomination-majority";
	majorityRow.append(majority);
	if (nomination.locked || !majorityEditing) {
		const edit = button("Edit", "nomination-majority-edit", () => {
			majorityEditing = true;
			renderJoinedView();
		});
		edit.disabled = nomination.locked;
		majorityRow.append(edit);
	} else {
		const input = document.createElement("input");
		input.type = "number";
		input.min = "1";
		input.value = String(nomination.majority);
		input.className = "nomination-majority-input";
		input.dataset.testid = "nomination-majority-input";
		const save = button("Save", "nomination-majority-save", () => {
			const majorityValue = Number(input.value);
			majorityEditing = false;
			if (Number.isInteger(majorityValue) && majorityValue > 0) {
				sendCommand("nomination.majority", { majority: majorityValue });
			}
			renderJoinedView();
		});
		majorityRow.append(input, save);
	}
	panel.append(majorityRow);
	const actions = el("div", "nomination-actions");
	const countdown = button("Countdown", "nomination-countdown", () => {
		sendCommand("nomination.start", {});
		renderJoinedView();
	});
	countdown.classList.add("primary");
	countdown.disabled = nomination.locked;
	const close = button("Close", "nomination-close", () => {
		nominationPick = null;
		majorityEditing = false;
		sendCommand("nomination.close", {});
		renderJoinedView();
	});
	actions.append(countdown, close);
	panel.append(actions);
	return panel;
}

function renderVoteCard(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const card = el("section", "vote-card");
	card.dataset.testid = "vote-card";
	card.setAttribute("aria-label", "Vote");
	if (!nomination) return card;
	card.dataset.marked = nomination.marked === true ? "true" : "false";
	card.dataset.paused = nomination.paused === true ? "true" : "false";
	const row = (label: string, testid: string, value: string) => {
		const line = el("div", "vote-card-row");
		line.append(
			el("span", "vote-card-label", label),
			el("span", "vote-card-value", value),
		);
		const valueNode = line.lastElementChild;
		if (valueNode instanceof HTMLElement) valueNode.dataset.testid = testid;
		return line;
	};
	card.append(
		row(
			"Nominator",
			"vote-card-nominator",
			seatPlayerName(state, nomination.nominatorSeat),
		),
		row(
			"Nominee",
			"vote-card-nominee",
			seatPlayerName(state, nomination.nomineeSeat),
		),
		row("Votes needed", "vote-card-majority", String(nomination.majority)),
	);
	const voteButton = (
		label: string,
		testid: string,
		onClick: () => void,
	): HTMLButtonElement => {
		const node = el("button", "nomination-button vote-card-button", label);
		node.type = "button";
		node.dataset.testid = testid;
		node.addEventListener("click", onClick);
		return node;
	};
	if (me.role === "storyteller") {
		const actions = el("div", "vote-card-actions");
		const pause = voteButton(
			nomination.paused === true ? "Resume" : "Pause",
			"vote-pause",
			() => {
				sendCommand("nomination.pause", {
					paused: nomination.paused !== true,
				});
			},
		);
		const restart = voteButton("Restart", "vote-restart", () => {
			sendCommand("nomination.restart", {});
		});
		const mark = voteButton("Mark", "vote-mark", () => {
			sendCommand("nomination.mark", {});
		});
		mark.disabled = nomination.complete !== true;
		const close = voteButton("Close", "vote-close", () => {
			nominationPick = null;
			majorityEditing = false;
			sendCommand("nomination.close", {});
			renderJoinedView();
		});
		actions.append(pause, restart, mark, close);
		card.append(actions);
	} else if (me.role === "player" && me.seatNumber !== null) {
		const ownVote = nomination.votes?.[me.seatNumber];
		const ownCounted =
			ownVote === undefined ||
			ownVote.counted ||
			nomination.complete === true;
		const actions = el("div", "vote-card-actions vote-card-hands");
		const ownSeat = state.seats?.find(
			(seat) => seat.seatNumber === me.seatNumber,
		);
		const blocked =
			(ownSeat?.ghostVoteUsed === true && nomination.exile !== true) ||
			nomination.ineligibleSeats?.includes(me.seatNumber) === true;
		const up = voteButton("Hand up", "vote-hand-up", () => {
			sendCommand("nomination.hand", { raised: true });
		});
		const down = voteButton("Hand down", "vote-hand-down", () => {
			sendCommand("nomination.hand", { raised: false });
		});
		up.disabled = ownCounted || blocked;
		down.disabled = ownCounted || blocked;
		actions.append(up, down);
		card.append(actions);
	}
	return card;
}

function renderNominationRequest(
	state: PublicTableState,
	request: NominationRequestView,
): HTMLElement {
	const box = el("div", "nomination-request");
	box.dataset.testid = "nomination-request";
	const nominator = seatPlayerName(state, request.nominatorSeat);
	const nominee = seatPlayerName(state, request.nomineeSeat);
	box.append(
		el("span", "nomination-request-text", `${nominator} nominates ${nominee}`),
	);
	const confirm = el("button", "nomination-button", "Confirm");
	confirm.type = "button";
	confirm.dataset.testid = "nomination-request-confirm";
	confirm.addEventListener("click", () => {
		sendCommand("nomination.open", {
			nominatorSeat: request.nominatorSeat,
			nomineeSeat: request.nomineeSeat,
		});
		renderJoinedView();
	});
	box.append(confirm);
	return box;
}

function renderVictoryBanner(
	victory: VictoryView,
	role: TokenRole,
): HTMLElement {
	const banner = el("section", "victory-banner");
	banner.dataset.testid = "victory-banner";
	banner.dataset.winner = victory.winner;
	banner.setAttribute("role", "status");
	const title = el("h2", "victory-title", victory.title);
	title.dataset.testid = "victory-title";
	banner.append(title);
	if (role === "storyteller") {
		const dismiss = el("button", "victory-dismiss", "Dismiss");
		dismiss.type = "button";
		dismiss.dataset.testid = "victory-dismiss";
		dismiss.addEventListener("click", () => {
			sendCommand("victory.hide", {});
		});
		banner.append(dismiss);
	}
	return banner;
}

function renderGameResultPanel(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor game-result-panel");
	dialog.dataset.testid = "game-result-panel";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Game result");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Game result"));
	dialog.append(header);
	const actions = el("div", "game-result-actions");
	for (const [winner, label] of [
		["good", "Good Wins"],
		["evil", "Evil Wins"],
	] as const) {
		const button = el("button", "secondary", label);
		button.type = "button";
		button.dataset.testid =
			winner === "good" ? "victory-good" : "victory-evil";
		button.addEventListener("click", () => {
			sendCommand("victory.show", { winner });
			victoryPanelOpen = false;
			renderJoinedView();
		});
		actions.append(button);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderNewGameDialog(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor new-game-dialog");
	dialog.dataset.testid = "new-game-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "New game");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "New game"));
	dialog.append(header);
	const field = el("label", "timer-field");
	field.append(el("span", undefined, "Script and pack"));
	const select = document.createElement("select");
	select.dataset.testid = "new-game-pack";
	const option = document.createElement("option");
	option.value = "issues-arising";
	option.textContent = "Issues Arising";
	select.append(option);
	field.append(select);
	dialog.append(field);
	const actions = el("div", "timer-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.dataset.testid = "cancel-new-game";
	cancel.addEventListener("click", () => {
		newGameDialogOpen = false;
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Start new game");
	confirm.type = "button";
	confirm.dataset.testid = "confirm-new-game";
	confirm.addEventListener("click", () => {
		sendCommand("game.new", { packId: select.value });
		newGameDialogOpen = false;
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderRevealPanel(
	reveal: RevealView,
	seatCount: number,
): HTMLElement {
	const shown = reveal.revealedSeats.length;
	const shownLabel = `${shown} seat${shown === 1 ? "" : "s"} shown`;
	const supporting =
		reveal.phase === "countdown"
			? "Get ready — the grimoire will be revealed clockwise."
			: reveal.phase === "complete"
				? `${shownLabel}.`
				: `${shownLabel}. Click a hidden seat to reveal it.`;
	const panel = el("section", "reveal-panel");
	panel.dataset.testid = "reveal-panel";
	panel.dataset.phase = reveal.phase;
	panel.setAttribute("role", "status");
	panel.setAttribute("aria-live", "polite");
	panel.dataset.shownSeats = String(shown);
	panel.dataset.seatCount = String(seatCount);
	panel.append(
		el("h2", "reveal-title", `Grimoire reveal · ${reveal.phase}`),
		el("p", "reveal-subtitle", supporting),
	);
	const actions = el("div", "reveal-actions");
	const action = (
		label: string,
		testid: string,
		command: string,
	): HTMLButtonElement => {
		const button = el("button", "reveal-action", label);
		button.type = "button";
		button.dataset.testid = testid;
		button.addEventListener("click", () => sendCommand(command, {}));
		return button;
	};
	if (reveal.phase === "revealing") {
		actions.append(
			action("Halt", "reveal-halt", "reveal.halt"),
			action("Reveal all", "reveal-all", "reveal.all"),
		);
	} else if (reveal.phase === "halted") {
		actions.append(
			action("Resume clockwise", "reveal-resume", "reveal.resume"),
			action("Reveal all", "reveal-all", "reveal.all"),
		);
	}
	if (actions.childElementCount > 0) panel.append(actions);
	panel.append(
		el(
			"p",
			"reveal-footnote",
			"Before the first seat, G or Esc cancels the countdown and nothing is shown.",
		),
	);
	return panel;
}

function renderJoinedViewInner(): void {
	if (!current) return;
	const state = current.state;
	const pointing = state.pointing;
	if (!state.nomination) {
		if (nominationPick && nominationPick.kind !== "nominate") {
			nominationPick = null;
		}
		majorityEditing = false;
	} else if (state.nomination.locked) {
		if (nominationPick && nominationPick.kind !== "nominate") {
			nominationPick = null;
		}
		majorityEditing = false;
	}
	const me =
		state.participants.find(
			(p) => p.name === current?.name && p.role === current?.role,
		) ?? {
			name: current.name,
			role: current.role,
			seatNumber: null,
		};
	if (me.role === "player") {
		const cards = state.nightCards ?? [];
		let hasNewCard = false;
		for (const card of cards) {
			if (!playerNightKnownCardIds.has(card.id)) {
				playerNightKnownCardIds.add(card.id);
				hasNewCard = true;
			}
		}
		if (hasNewCard) playerNightPanelOpen = true;
		if (playerNightPanelOpen) {
			const unopened = cards
				.filter(
					(card) =>
						card.nightNumber === (state.nightNumber ?? 0) &&
						card.status === "sent" &&
						!playerNightOpenRequested.has(card.id),
				)
				.map((card) => card.id);
			if (unopened.length > 0) {
				for (const cardId of unopened) {
					playerNightOpenRequested.add(cardId);
				}
				const clientMessageId = sendCommand("night-card.open", {
					cardIds: unopened,
				});
				pendingPlayerNightOpen.set(clientMessageId, unopened);
			}
		}
	}
	const audioSnapshot = comms?.getSnapshot();
	const speakingPeerIds = audioSnapshot?.speakingPeerIds ?? [];
	const selfSpeaking = audioSnapshot?.selfSpeaking ?? false;
	const currentConversation =
		state.conversations?.find((conversation) => conversation.current) ?? null;
	if (!currentConversation) conversationAddMenuOpen = false;
	const focusSelector = focusSelectorFor(document.activeElement);
	const typingBefore =
		typingFocusOverride !== null
			? typingFocusOverride
			: isTypingTarget(document.activeElement);

	clearTable();
	const setupOpen = me.role === "storyteller" && setupStep !== null;
	const view = el("div", "table-view");
	if (sidebarHidden) view.classList.add("sidebar-hidden");
	if (sheetOpen) view.classList.add("sheet-open");
	if (sheetOpen && voiceTab === "text") view.classList.add("sheet-text");
	if (setupOpen) view.classList.add("setup-view");
	if (rightPanelOpen) view.classList.add("right-sheet-open");
	if (
		(nightCardDialog !== null && me.role === "storyteller") ||
		(me.role === "player" && playerNightCharacterPickerOpen) ||
		(rightPanelTab === "characters" || rightPanelTab === "night-order")
	) {
		ensureReferenceLoaded();
	}

	if (!setupOpen) {
		const panel = renderVoicePanel(state, me);
		view.append(panel);

		const restore = el("button", "restore-panel", "›");
		restore.type = "button";
		restore.dataset.action = "show-panel";
		restore.setAttribute("aria-label", "Show panel");
		restore.addEventListener("click", () => {
			sidebarHidden = false;
			renderJoinedView();
		});
		view.append(restore);
	}

	const topbar = el("header", "topbar");
	const phoneStoryteller = me.role === "storyteller" && isPhoneViewport();
	if (phoneStoryteller) topbar.classList.add("phone-storyteller");
	const titleGroup = el("div", "title-group");
	titleGroup.append(el("h1", undefined, state.name));
	const phase = state.phase ?? "day";
	const gameStarted = state.gameStarted === true || phase === "night";
	const revealStatusActive =
		state.reveal !== undefined && state.reveal.phase !== "countdown";
	const pillText = revealStatusActive
		? "Game over · revealing"
		: phase === "night"
			? "Night"
			: gameStarted
				? "Day"
				: "Setup · waiting for players";
	const statusPill = el("span", "status-pill", pillText);
	statusPill.dataset.testid = "phase-indicator";
	statusPill.dataset.phase = phase;
	titleGroup.append(statusPill);
	if (me.role === "spectator") {
		titleGroup.append(el("span", "status-pill", "Watching"));
	}
	topbar.append(titleGroup);

	const right = el("div", "topbar-right");
	const joinLink = state.joinUrl ?? `${window.location.origin}/t/${state.tableId}`;
	if (state.joinUrl && !phoneStoryteller) {
		const joinLinkDisplay = el("span", "join-link", joinLink);
		joinLinkDisplay.dataset.testid = "join-link";
		right.append(joinLinkDisplay);
	}
	if (!phoneStoryteller) {
		const seated = seatedCount(state);
		right.append(
			el(
				"span",
				"seat-count",
				`${seated} seated · ${state.seatCount - seated} seats open`,
			),
		);
	}
	let actionTarget: HTMLElement = right;
	let moreMenu: HTMLElement | null = null;
	if (me.role === "storyteller") {
		if (phoneStoryteller) {
			const phaseButton = el(
				"button",
				"topbar-button",
				phase === "night" ? "Dawn" : "Night",
			);
			phaseButton.type = "button";
			phaseButton.dataset.testid = phase === "night" ? "dawn-button" : "night-button";
			phaseButton.addEventListener("click", () => {
				sendCommand("phase.set", { phase: phase === "night" ? "day" : "night" });
			});
			right.append(phaseButton);
			const more = el(
				"button",
				"topbar-button",
				"More",
			);
			more.type = "button";
			more.dataset.testid = "toolbar-more";
			more.setAttribute("aria-expanded", String(toolbarMoreOpen));
			more.addEventListener("click", () => {
				toolbarMoreOpen = !toolbarMoreOpen;
				renderJoinedView();
			});
			right.append(more);
			if (toolbarMoreOpen) {
				moreMenu = el("div", "toolbar-more-menu");
				moreMenu.dataset.testid = "toolbar-more-menu";
				moreMenu.addEventListener("click", (event) => {
					if (
						!(event.target instanceof Element) ||
						!event.target.closest("button") ||
						!toolbarMoreOpen
					) {
						return;
					}
					toolbarMoreOpen = false;
					renderJoinedView();
				});
				actionTarget = moreMenu;
			}
		}
		if (!phoneStoryteller || toolbarMoreOpen) {
			if (!pointing) {
				const pointingButton = el(
					"button",
					"topbar-button",
					"Pointing",
				);
				pointingButton.type = "button";
				pointingButton.dataset.testid = "toolbar-pointing";
				pointingButton.addEventListener("click", () => {
					sendCommand("pointing.open", {});
				});
				actionTarget.append(pointingButton);
			}
			const revealButton = el(
				"button",
				"topbar-button",
				"Reveal grimoire",
			);
			revealButton.type = "button";
			revealButton.dataset.testid = "reveal-grimoire";
			revealButton.addEventListener("click", () => {
				const reveal = current?.state.reveal;
				if (reveal?.phase === "countdown") {
					sendCommand("reveal.cancel", {});
				} else if (!reveal) {
					sendCommand("reveal.start", {});
				}
			});
			actionTarget.append(revealButton);
			if (!phoneStoryteller && phase === "night") {
				const dawn = el("button", "topbar-button", "Dawn");
				dawn.type = "button";
				dawn.dataset.testid = "dawn-button";
				dawn.addEventListener("click", () => {
					sendCommand("phase.set", { phase: "day" });
				});
				actionTarget.append(dawn);
			}
			const undo = el("button", "topbar-button", "Undo last action");
			undo.type = "button";
			undo.dataset.testid = "undo-button";
			undo.addEventListener("click", () => void requestUndo());
			actionTarget.append(undo);
			const remove = el("button", "topbar-button", "Remove seat");
			remove.type = "button";
			remove.dataset.action = "remove-seat";
			remove.disabled = state.seatCount <= 5;
			remove.addEventListener("click", () => void seatAction("seat.remove"));
			const add = el("button", "topbar-button", "Add seat");
			add.type = "button";
			add.dataset.action = "add-seat";
			add.disabled = state.seatCount >= 20;
			add.addEventListener("click", () => void seatAction("seat.add"));
			actionTarget.append(remove, add);
			if (state.nomination?.locked) {
				const control = el("div", "vote-speed-control");
				const step = Math.round((state.votingSpeed ?? 1) * 4);
				const down = el("button", "topbar-button vote-speed-button", "−");
				down.type = "button";
				down.dataset.testid = "vote-speed-down";
				down.setAttribute("aria-label", "Slower voting speed");
				down.disabled = step <= 1;
				down.addEventListener("click", () => {
					sendCommand("nomination.speed", {
						seconds: Math.max(1, step - 1) / 4,
					});
				});
				const value = el(
					"span",
					"vote-speed-label",
					`Voting speed ${String(Number((step / 4).toFixed(2)))} s`,
				);
				value.dataset.testid = "vote-speed";
				const up = el("button", "topbar-button vote-speed-button", "+");
				up.type = "button";
				up.dataset.testid = "vote-speed-up";
				up.setAttribute("aria-label", "Faster voting speed");
				up.disabled = step >= 240;
				up.addEventListener("click", () => {
					sendCommand("nomination.speed", {
						seconds: Math.min(240, step + 1) / 4,
					});
				});
				control.append(down, value, up);
				actionTarget.append(control);
			}
			const gameResult = el("button", "topbar-button", "Game result");
			gameResult.type = "button";
			gameResult.dataset.testid = "game-result-button";
			gameResult.addEventListener("click", () => {
				victoryPanelOpen = !victoryPanelOpen;
				newGameDialogOpen = false;
				renderJoinedView();
			});
			actionTarget.append(gameResult);
			const newGame = el("button", "topbar-button", "New game");
			newGame.type = "button";
			newGame.dataset.testid = "new-game-button";
			newGame.addEventListener("click", () => {
				newGameDialogOpen = !newGameDialogOpen;
				victoryPanelOpen = false;
				renderJoinedView();
			});
			actionTarget.append(newGame);
		}
	}
	if (
		(me.role === "storyteller" || state.joinUrl) &&
		(!phoneStoryteller || toolbarMoreOpen)
	) {
		const copy = el(
			"button",
			"topbar-button",
			copyFeedback ? "Copied join link" : "Copy join link",
		);
		copy.type = "button";
		copy.dataset.action = "copy-link";
		copy.dataset.joinUrl = joinLink;
		copy.title = joinLink;
		copy.addEventListener("click", () => {
			if (navigator.clipboard?.writeText) {
				void navigator.clipboard.writeText(joinLink).catch(() => {
					// Clipboard blocked; the link stays available in the address bar.
				});
			}
			copyFeedback = true;
			if (copyTimer !== null) window.clearTimeout(copyTimer);
			copyTimer = window.setTimeout(() => {
				copyTimer = null;
				copyFeedback = false;
				if (current) renderJoinedView();
			}, 2000);
			renderJoinedView();
		});
		actionTarget.append(copy);
	}
	if (!phoneStoryteller || toolbarMoreOpen) {
		const users = el("button", "topbar-button", "Users");
		users.type = "button";
		users.dataset.testid = "open-users";
		users.addEventListener("click", () => {
			usersOpen = true;
			requestLatencyPing();
			renderJoinedView();
		});
		actionTarget.append(users);
	}
	if (moreMenu) right.append(moreMenu);
	topbar.append(right);
	view.append(topbar);
	if (state.timer) view.append(renderTimerDisplay(state.timer));

	if (setupOpen) {
		view.append(renderSetupScreen(state));
		if (timerDialog !== null && me.role === "storyteller") {
			view.append(renderTimerDialog(state));
		}
		if (victoryPanelOpen && me.role === "storyteller") {
			view.append(renderGameResultPanel());
		}
		if (newGameDialogOpen && me.role === "storyteller") {
			view.append(renderNewGameDialog());
		}
		if (recallActive) view.append(renderRecallIndicator());
		table.append(view);
		return;
	}

	const boardPhase = boardPhaseForState(state);
	const previousBoardPhase = renderedBoardPhase;
	const fadeBoard =
		boardFadeAllowed &&
		previousBoardPhase !== null &&
		previousBoardPhase !== boardPhase &&
		!(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
	boardFadeAllowed = false;
	renderedBoardPhase = boardPhase;
	const board = el("main", "board");
	board.dataset.testid = "board";
	board.dataset.phase = boardPhase;
	const boardTheme = BOARD_THEME[boardPhase];
	board.style.setProperty("--board-table-fill", boardTheme.table.fill);
	board.style.setProperty("--board-table-outline", boardTheme.table.outline);
	const dayOnBoard = BOARD_THEME.day.onBoard;
	board.style.setProperty("--board-onboard-heading", dayOnBoard.heading);
	board.style.setProperty("--board-onboard-subline", dayOnBoard.subline);
	board.style.setProperty("--board-onboard-reminder", dayOnBoard.reminder);
	board.style.setProperty("--board-onboard-clock-fill", dayOnBoard.clockFill);
	board.style.setProperty("--board-onboard-clock-ring", dayOnBoard.clockRing);
	for (const layerPhase of ["day", "night"] as const) {
		const layer = el("div", "board-layer");
		layer.dataset.testid = `board-layer-${layerPhase}`;
		layer.style.background = BOARD_THEME[layerPhase].background;
		const active = layerPhase === boardPhase;
		layer.style.opacity = active ? "1" : "0";
		board.append(layer);
		if (fadeBoard) {
			layer.animate(
				[
					{ opacity: active ? "0" : "1" },
					{ opacity: active ? "1" : "0" },
				],
				{ duration: 1000, easing: "ease-in-out" },
			);
		}
	}
	if (me.role === "player" && playerGrimoireCopy !== null) board.hidden = true;
	if (state.victory) board.append(renderVictoryBanner(state.victory, me.role));

	const storytellers = state.participants.filter(
		(p) => p.role === "storyteller",
	);
	const stRow = el("div", "storyteller-row");
	const storytellerTiles = new Map<string, HTMLElement>();
	for (const st of storytellers) {
		const stTile = el("div", "storyteller-tile");
		const square = el("div", "storyteller-square", initials(st.name));
		const name = el("div", "storyteller-name", st.name);
		const role = el("div", "storyteller-role", "Storyteller");
		stTile.append(square, name, role);
		if (me.role === "player") {
			stTile.classList.add("clickable");
			stTile.addEventListener("click", (event) => {
				event.stopPropagation();
				seatMenuSeat = null;
				storytellerMenuName =
					storytellerMenuName === st.name ? null : st.name;
				renderJoinedView();
			});
		}
		storytellerTiles.set(st.name, stTile);
		stRow.append(stTile);
	}
	board.append(stRow);

	const ellipse = el("div", "ellipse");
	board.append(ellipse);

	if (!state.nomination?.locked && !pointing) {
		const prompt = el("div", "center-prompt");
		if (me.role === "player" && me.seatNumber === null) {
			prompt.append(el("h2", undefined, "Pick a seat"));
			prompt.append(
				el(
					"p",
					undefined,
					"Click an empty seat to take it. You can move until the storyteller locks seating.",
				),
			);
		} else if (me.role === "player" || me.role === "spectator") {
			const nightNumber = state.nightNumber ?? 0;
			if (state.gameStarted !== true) {
				prompt.append(
					el("h2", undefined, "Setup"),
					" ",
					el("p", undefined, "Waiting for the game to start."),
					" ",
				);
			} else {
				const label = boardPhase === "night" ? "Night" : "Day";
				prompt.append(el("h2", undefined, `${label} ${nightNumber}`), " ");
				if (boardPhase === "day") {
					prompt.append(
						el("p", "center-nominations", "Nominations open"),
						" ",
					);
				}
			}
			const seated = state.participants.filter(
				(p) => p.role === "player" && p.seatNumber !== null,
			).length;
			const shrouded = state.seats?.filter((s) => s.shrouded).length ?? 0;
			const usedGhostVotes =
				state.seats?.filter((s) => s.ghostVoteUsed).length ?? 0;
			prompt.append(
				el(
					"p",
					"center-counts",
					`${Math.max(0, seated - shrouded)} alive · ${Math.max(0, seated - usedGhostVotes)} votes`,
				),
			);
		}
		board.append(prompt);
	}
	if (pointing && !state.nomination?.locked) {
		board.append(renderPointingCenter(state, pointing));
	}
	if (me.role === "storyteller" && state.reveal) {
		board.append(renderRevealPanel(state.reveal, state.seatCount));
	}
	if (me.role === "player" && state.youAreAwake === true) {
		const banner = el("div", "woke-banner", "You are a woke");
		banner.dataset.testid = "woke-banner";
		board.append(banner);
	}

	const seatElements: HTMLElement[] = [];
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find((s) => s.seatNumber === seatNumber);
		const reveal = state.reveal;
		const revealed = reveal?.revealedSeats.includes(seatNumber) === true;
		const revealInProgress =
			reveal !== undefined && reveal.phase !== "countdown";
		const hideSecretVotes =
			me.role === "player" && state.nomination?.secret === true;
		const voteState = hideSecretVotes
			? undefined
			: state.nomination?.votes?.[seatNumber];
		const seat = el("div", "seat");
		seat.dataset.testid = "seat";
		seat.dataset.seat = String(seatNumber);
		seat.dataset.occupied = occupant ? "true" : "false";
		if (reveal) seat.dataset.revealed = revealed ? "true" : "false";
		seat.setAttribute("role", "group");
		const seatLabel = occupant
			? `Seat ${seatNumber}: ${occupant.name}${occupant.pronouns ? ` (${occupant.pronouns})` : ""}`
			: `Seat ${seatNumber}: empty`;
		seat.setAttribute(
			"aria-label",
			voteState && !voteState.counted && voteState.raised
				? `${seatLabel}, hand raised`
				: seatLabel,
		);
		if (state.seatCount >= 14) seat.classList.add("dense");

		if (occupant) {
			const tile =
				me.role === "storyteller"
					? el("button", "seat-tile occupied")
					: el("div", "seat-tile occupied");
			tile.dataset.testid = "seat-tile";
			if (tile instanceof HTMLButtonElement) {
				tile.type = "button";
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				tile.addEventListener("click", () => {
					storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					seatMenuSeat =
						seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
			} else if (me.role === "player" && occupant.name !== me.name) {
				tile.addEventListener("click", () => {
					if (
						pointing &&
						me.seatNumber !== null &&
						pointing.eligibleSeats.includes(me.seatNumber) &&
						!pointingFrozen(pointing)
					) {
						const mine = pointing.points.find(
							(point) => point.seatNumber === me.seatNumber,
						);
						if (mine && mine.targetSeat === seatNumber) {
							sendCommand("pointing.withdraw", {});
						} else {
							sendCommand("pointing.point", { targetSeat: seatNumber });
						}
						return;
					}
					if (playerNightPickMode && playerNightPanelOpen) {
						const index = playerNightResponse.findIndex(
							(chip) =>
								chip.kind === "player" && chip.name === occupant.name,
						);
						if (index >= 0) {
							playerNightResponse.splice(index, 1);
						} else {
							playerNightResponse.push({
								kind: "player",
								name: occupant.name,
							});
						}
						renderJoinedView();
						return;
					}
					storytellerMenuName = null;
					seatMenuSeat =
						seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
			} else if (me.role === "player" && occupant.name === me.name) {
				tile.addEventListener("click", () => {
					if (state.nomination?.locked) {
						const ownVote = state.nomination.votes?.[seatNumber];
						const blocked =
							(seatData?.ghostVoteUsed === true &&
								state.nomination.exile !== true) ||
							state.nomination.ineligibleSeats?.includes(
								seatNumber,
							) === true;
						if (
							ownVote &&
							!ownVote.counted &&
							state.nomination.complete !== true &&
							!blocked
						) {
							sendCommand("nomination.hand", {
								raised: !ownVote.raised,
							});
						}
						return;
					}
					playerNightPanelOpen = true;
					renderJoinedView();
				});
			}
			const isMine = occupant.name === me.name && me.role === "player";
			if (
				me.role === "player" &&
				playerNightResponse.some(
					(chip) => chip.kind === "player" && chip.name === occupant.name,
				)
			) {
				tile.dataset.picked = "true";
			}
			if (isMine) {
				tile.classList.add("mine");
			}
			if (
				occupant.disconnected !== true &&
				occupant.room &&
				occupant.room !== "square"
			) {
				tile.dataset.dimmed = "true";
				tile.classList.add("dimmed");
			}
			tile.append(el("span", "seat-initials", initials(occupant.name)));
			if (me.role === "storyteller") {
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
			}
			if (
				isMine &&
				me.role === "player" &&
				seatData?.shownCharacter &&
				!revealInProgress
			) {
				tile.append(seatTokenElement("token-own", seatData.shownCharacter));
			}
			if (me.role === "player" && !isMine) {
				const guessedId = guessedCharacterForSeat(
					state,
					me,
					occupant.name,
				);
				const guessedName = guessedId
					? (referenceCharacters.find(
							(character) => character.id === guessedId,
						)?.name ?? guessedId)
					: null;
				const guessToken = el(
					"div",
					guessedName
						? "seat-token clickable guess-token has-guess"
						: "seat-token clickable guess-token",
				);
				guessToken.dataset.testid = "guess-token";
				guessToken.setAttribute("role", "button");
				guessToken.setAttribute(
					"aria-label",
					guessedName
						? `Guess ${occupant.name}: ${guessedName}`
						: `Guess ${occupant.name}`,
				);
				if (guessedName) {
					guessToken.append(
						el("span", "seat-character", guessedName),
					);
				}
				guessToken.addEventListener("click", (event) => {
					const pointingOwn =
						pointing &&
						me.seatNumber !== null &&
						pointing.eligibleSeats.includes(me.seatNumber) &&
						!pointingFrozen(pointing);
					if (
						pointingOwn ||
						(playerNightPickMode && playerNightPanelOpen)
					) {
						return;
					}
					event.stopPropagation();
					event.preventDefault();
					seatMenuSeat = null;
					guessPickerSeat = seatNumber;
					ensureReferenceLoaded();
					renderJoinedView();
				});
				tile.append(guessToken);
				if (guessedName) {
					const marker = el(
						"span",
						"claim-marker",
						`claim: ${guessedName}`,
					);
					marker.dataset.testid = "claim-marker";
					tile.append(marker);
				}
			}
			const nameplate = el("div", "seat-nameplate");
			nameplate.dataset.testid = "seat-nameplate";
			nameplate.append(el("span", "seat-name", occupant.name));
			if (occupant.pronouns) {
				nameplate.append(
					el("span", "seat-pronouns", occupant.pronouns),
				);
			}
			if (isMine && (audioSnapshot?.deafened ?? false)) {
				const indicator = el("span", "deafened-indicator", "Deafened");
				indicator.dataset.testid = "deafened-indicator";
				nameplate.append(indicator);
			}
			tile.append(nameplate);
			if (
				occupant.disconnected !== true &&
				((isMine && selfSpeaking) ||
					(!isMine &&
						Boolean(occupant.peerId) &&
						speakingPeerIds.includes(occupant.peerId ?? "")))
			) {
				tile.classList.add("speaking");
			}
			if (occupant.disconnected === true) {
				const icon = el("span", "disconnected-icon", "!");
				icon.dataset.testid = "disconnected-icon";
				icon.setAttribute("aria-label", "Disconnected");
				icon.title = "Disconnected";
				tile.append(icon);
			}
			if (chatIconsOpen && me.role !== "spectator" && !isMine) {
				const addIcon = (
					testid: string,
					label: string,
					className: string,
					onClick: () => void,
				) => {
					const tag = tile instanceof HTMLButtonElement ? "span" : "button";
					const icon = el(tag, `seat-chat-icon ${className}`, label);
					if (icon instanceof HTMLButtonElement) {
						icon.type = "button";
					} else {
						icon.setAttribute("role", "button");
						icon.tabIndex = 0;
					}
					icon.dataset.testid = testid;
					icon.setAttribute("aria-label", label);
					icon.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						onClick();
					});
					tile.append(icon);
				};
				addIcon(
					"chat-bubble",
					"Chat",
					"chat-bubble",
					() => {
						sendChat("request", { toName: occupant.name });
						chatIconsOpen = false;
						renderJoinedView();
					},
				);
				const neighbour =
					me.role === "storyteller" ||
					(me.seatNumber !== null &&
						(Math.abs(me.seatNumber - seatNumber) === 1 ||
							(me.seatNumber === 1 && seatNumber === state.seatCount) ||
							(me.seatNumber === state.seatCount && seatNumber === 1)));
				if (neighbour) {
					addIcon(
						"whisper-envelope",
						"Whisper",
						"whisper-envelope",
						() => {
							chatIconsOpen = false;
							activeTextTab = occupant.name;
							textTabChosen = true;
							textDraft = "";
							focusTextInput = true;
							if (isPhoneViewport()) {
								sheetOpen = true;
								voiceTab = "text";
								sidebarHidden = false;
							}
							renderJoinedView();
						},
					);
				}
			}
			if (seatData?.awake === true || seatData?.cardWaiting === true) {
				const eye = el("span", "awake-eye", "👁");
				if (me.role !== "storyteller") {
					eye.dataset.testid = "awake-eye";
					eye.setAttribute("aria-label", "Awake");
					tile.append(eye);
				} else {
					const eyeButton = el("span", "awake-eye-hit");
					eyeButton.dataset.testid = "awake-eye";
					eyeButton.setAttribute("role", "button");
					eyeButton.tabIndex = 0;
					eyeButton.setAttribute("aria-label", "Open night card");
					eyeButton.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						seatMenuSeat = null;
						nightCardDialog = {
							seatNumber,
							recipients: [{ name: occupant.name, seatNumber }],
							message: [],
							pickerOpen: false,
						};
						ensureReferenceLoaded();
						renderJoinedView();
					});
					eyeButton.addEventListener("keydown", (event) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						event.stopPropagation();
						eyeButton.click();
					});
					tile.append(eye, eyeButton);
				}
			}
			seat.append(tile);
		} else {
			const claimable = seatData?.claimable === true;
			const seatlessPlayer =
				me.role === "player" && me.seatNumber === null;
			const playerMayClaim =
				me.role === "player" &&
				(state.seatingLocked !== true || (seatlessPlayer && claimable));
			const spectatorMayClaim = me.role === "spectator" && claimable;
			const showClaimButton = playerMayClaim || spectatorMayClaim;
			const hideClaimText =
				me.role === "player" &&
				state.seatingLocked === true &&
				!playerMayClaim;
			const content = hideClaimText
				? [el("span", "seat-label", `Seat ${seatNumber}`)]
				: [
						el("span", "seat-label", `Seat ${seatNumber}`),
						el("span", "seat-claim", "click to claim"),
					];
			if (showClaimButton) {
				const tile = el("button", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				tile.dataset.action = "claim";
				tile.dataset.seat = String(seatNumber);
				tile.type = "button";
				tile.setAttribute("aria-label", `Claim seat ${seatNumber}`);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", (event) => {
					if (playerNightPickMode && playerNightPanelOpen) {
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					void seatAction("seat.claim", { seatNumber });
				});
				seat.append(tile);
			} else if (me.role === "storyteller") {
				const tile = el("button", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				tile.type = "button";
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", () => {
					storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					seatMenuSeat =
						seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
				seat.append(tile);
			} else {
				const tile = el("div", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				for (const node of content) tile.append(node);
				seat.append(tile);
			}
		}
		if (pointing) {
			const point = pointing.points.find(
				(candidate) => candidate.seatNumber === seatNumber,
			);
			if (point) {
				const hand = el("span", "pointing-hand");
				hand.dataset.testid = "pointing-hand";
				hand.dataset.targetSeat = String(point.targetSeat);
				hand.style.transform = `rotate(${pointingAngle(seatNumber, point.targetSeat, state.seatCount)}deg)`;
				hand.setAttribute("role", "img");
				hand.setAttribute(
					"aria-label",
					`Pointing at ${seatPlayerName(state, point.targetSeat)}`,
				);
				const ns = "http://www.w3.org/2000/svg";
				const svg = document.createElementNS(ns, "svg");
				svg.setAttribute("viewBox", "0 0 24 24");
				svg.setAttribute("aria-hidden", "true");
				svg.setAttribute("focusable", "false");
				svg.classList.add("pointing-hand-icon");
				const finger = document.createElementNS(ns, "rect");
				finger.setAttribute("x", "10.25");
				finger.setAttribute("y", "2");
				finger.setAttribute("width", "3.5");
				finger.setAttribute("height", "11");
				finger.setAttribute("rx", "1.75");
				const palm = document.createElementNS(ns, "path");
				palm.setAttribute(
					"d",
					"M10 9.5h5.5a3 3 0 0 1 3 3v3.5A5 5 0 0 1 13.5 21h-2.2a4.5 4.5 0 0 1-3.5-1.7l-3-3.9a1.6 1.6 0 0 1 2.3-2.1l2.9 2.2V9.5Z",
				);
				svg.append(finger, palm);
				hand.append(svg);
				seat.append(hand);
			} else if (pointing.eligibleSeats.includes(seatNumber)) {
				const mark = el("span", "pointing-x", "X");
				mark.dataset.testid = "pointing-x";
				mark.setAttribute("aria-label", "Has not pointed");
				seat.append(mark);
			}
		}
		if (revealInProgress) {
			if (revealed) {
				if (seatData?.revealedCharacter) {
					seat.append(
						seatTokenElement(
							"token-reveal",
							seatData.revealedCharacter,
						),
					);
				}
			} else if (occupant) {
				const faceDown = el("div", "seat-token token-face-down");
				faceDown.dataset.testid = "token-face-down";
				seat.append(faceDown);
			}
		}
		if (
			me.role === "storyteller" &&
			revealInProgress &&
			!revealed &&
			seatData?.character
		) {
			const peekToken = revealTokenForSeatData(seatData);
			if (peekToken) {
				const peek = el("div", "reveal-peek", peekToken.name);
				peek.dataset.testid = "reveal-peek";
				seat.append(peek);
			}
		}
		if (seatData?.shrouded) {
			const shroud = el("div", "shroud");
			shroud.dataset.testid = "shroud";
			shroud.setAttribute("aria-hidden", "true");
			seat.append(shroud);
		}
		if (seatData?.ghostVoteUsed === true) {
			const ghostToken = el("span", "ghost-vote-token");
			ghostToken.dataset.testid = "ghost-vote-token";
			ghostToken.setAttribute("aria-label", "Ghost vote used");
			seat.append(ghostToken);
		}
		if (voteState && (voteState.counted || voteState.raised)) {
			const badge = el("span", "seat-vote");
			if (voteState.counted && voteState.raised) {
				badge.classList.add("seat-vote-count");
				badge.dataset.testid = "seat-vote-count";
				badge.textContent = String(voteState.count ?? "");
			} else if (voteState.counted) {
				badge.classList.add("seat-vote-x");
				badge.dataset.testid = "seat-vote-x";
				badge.textContent = "X";
			} else {
				badge.classList.add("seat-vote-hand");
				badge.dataset.testid = "seat-vote-hand";
				badge.textContent = "✋";
			}
			seat.append(badge);
		}
		if (me.role === "storyteller" && seatData?.cardWaiting === true) {
			const waiting = el("div", "card-waiting", "✉");
			waiting.dataset.testid = "card-waiting";
			waiting.setAttribute("aria-label", "Night card waiting");
			seat.append(waiting);
		}
		if (me.role === "storyteller" && seatData?.cardReplied === true) {
			const replied = el("div", "card-replied", "👍");
			replied.dataset.testid = "card-replied";
			replied.setAttribute("aria-label", "Night card replied");
			seat.append(replied);
		}
		if (me.role === "storyteller") {
			if (expandedReminderSeat === seatNumber) {
				seat.classList.add("reminder-open");
			}
			seat.append(
				seatRemindersElement(seatNumber, seatData?.reminders ?? []),
			);
		}
		board.append(seat);
		seatElements.push(seat);
	}
	if (state.nomination) {
		board.append(renderNominationClock(state, me));
	}
	if (currentConversation) {
		board.append(
			renderConversationOverlay(
				currentConversation,
				state,
				me,
				selfSpeaking,
				speakingPeerIds,
			),
		);
	}
	view.append(board);
	view.append(renderRightPanel(state, me));
	if (state.nomination?.locked) {
		view.append(renderVoteCard(state, me));
	} else if (me.role === "storyteller" && state.nomination) {
		board.append(renderNominationPanel(state));
	}
	if (me.role === "storyteller" && pointing) {
		board.append(renderPointingPanel(state, pointing));
	}
	if (me.role === "storyteller") {
		const requests = state.nominationRequests ?? [];
		if (requests.length > 0) {
			const stack = el("div", "nomination-request-stack");
			for (const request of requests) {
				stack.append(renderNominationRequest(state, request));
			}
			view.append(stack);
		}
	}

	if (me.role === "storyteller") {
		if (reminderPopupSeat !== null) {
			const popupSeat = state.seats?.find(
				(seat) => seat.seatNumber === reminderPopupSeat,
			);
			const popupReminders = popupSeat?.reminders ?? [];
			if (popupReminders.length > 0) {
				board.append(
					renderReminderPopup(
						state,
						reminderPopupSeat,
						popupReminders,
					),
				);
			}
		}
		if (selectedReminderId) {
			for (const seat of state.seats ?? []) {
				const reminder = seat.reminders?.find(
					(candidate) => candidate.id === selectedReminderId,
				);
				if (reminder) {
					view.append(
						renderReminderActions(state, reminder, seat.seatNumber),
					);
					break;
				}
			}
		}
	}

	if (editorState && me.role === "storyteller") {
		view.append(
			renderTokenEditor(editorState.seat, editorState.slot),
		);
	}

	if (reminderPickerSeat !== null && me.role === "storyteller") {
		view.append(renderReminderPicker(state, reminderPickerSeat));
	}
	if (alignmentPickerSeat !== null && me.role === "storyteller") {
		view.append(renderAlignmentPicker(alignmentPickerSeat));
	}
	if (unseatConfirmSeat !== null && me.role === "storyteller") {
		view.append(renderUnseatConfirm(unseatConfirmSeat));
	}
	if (undoAction !== null && me.role === "storyteller") {
		view.append(renderUndoConfirm(undoAction));
	}
	if (me.role === "player") {
		const ownSeat =
			me.seatNumber !== null
				? state.seats?.find((seat) => seat.seatNumber === me.seatNumber)
				: undefined;
		if (ownSeat?.shownCharacter && ownSeat.acknowledged !== true) {
			view.append(renderCharacterReveal(ownSeat.shownCharacter));
		}
		if (state.notice) view.append(renderChangeNotice(state.notice));
	}
	if (
		me.role === "player" &&
		playerNightPanelOpen &&
		(state.nightCards?.length ?? 0) > 0
	) {
		view.append(renderPlayerNightCard(state));
	}
	if (nightCardDialog !== null && me.role === "storyteller") {
		view.append(renderNightCard(state));
	}
	if (timerDialog !== null && me.role === "storyteller") {
		view.append(renderTimerDialog(state));
	}
	if (grimoireCopyEditor !== null && me.role === "storyteller") {
		view.append(
			renderGrimoireCopyOverlay(grimoireCopyEditor.snapshot, grimoireCopyEditor),
		);
	}
	if (me.role === "player" && playerGrimoireCopy !== null) {
		view.append(
			renderGrimoireCopyOverlay(playerGrimoireCopy.snapshot, null, {
				nightNumber: playerGrimoireCopy.nightNumber,
			}),
		);
	}
	if (me.role === "player" && guessPickerSeat !== null) {
		view.append(renderGuessPicker(state, me, guessPickerSeat));
	}
	if (victoryPanelOpen && me.role === "storyteller") {
		view.append(renderGameResultPanel());
	}
	if (newGameDialogOpen && me.role === "storyteller") {
		view.append(renderNewGameDialog());
	}
	if (shortcutsOpen) view.append(renderShortcutsOverlay());
	if (leaveConfirm) view.append(renderLeaveConfirm());
	if (usersOpen) view.append(renderUsersOverlay(state));
	if (ghostVotesSeat !== null && me.role === "storyteller") {
		view.append(renderGhostVotesPanel(ghostVotesSeat));
	}
	if (nominationsOpen) view.append(renderNominationsPanel(state));
	if (
		me.role === "player" &&
		state.nomination?.locked === true &&
		typingBefore
	) {
		const warning = el(
			"div",
			"vote-typing-warning",
			"Space is typing, not voting. Leave the text box to raise or lower your hand.",
		);
		warning.dataset.testid = "vote-typing-warning";
		warning.setAttribute("role", "alert");
		view.append(warning);
	}

	const tabs = el("nav", "bottom-tabs");
	tabs.dataset.testid = "bottom-tabs";
	const tabDefs: Array<[string, boolean]> = [
		["Board", !sheetOpen && !rightPanelOpen],
		["Voice", sheetOpen && voiceTab === "voice"],
		["Text", sheetOpen && voiceTab === "text"],
		[
			"Characters",
			rightPanelOpen && rightPanelTab === "characters",
		],
		[
			"Night order",
			rightPanelOpen && rightPanelTab === "night-order",
		],
	];
	for (const [label, active] of tabDefs) {
		const tab = el("button", active ? "bottom-tab active" : "bottom-tab", label);
		tab.type = "button";
		tab.dataset.tab = label;
		tab.addEventListener("click", () => {
			if (label === "Board") {
				sheetOpen = false;
				rightPanelOpen = false;
			} else if (label === "Voice") {
				sheetOpen = true;
				voiceTab = "voice";
				rightPanelOpen = false;
				sidebarHidden = false;
			} else if (label === "Text") {
				sheetOpen = true;
				voiceTab = "text";
				rightPanelOpen = false;
				sidebarHidden = false;
				if (me.role === "player" && !textTabChosen) {
					const preferred = lastReceivedWhisperTab(state, me.name);
					if (preferred) {
						activeTextTab = preferred;
						delete textUnread[preferred];
					}
				}
			} else if (label === "Characters") {
				sheetOpen = false;
				rightPanelOpen = true;
				rightPanelTab = "characters";
				ensureReferenceLoaded();
			} else if (label === "Night order") {
				sheetOpen = false;
				rightPanelOpen = true;
				rightPanelTab = "night-order";
			}
			renderJoinedView();
		});
		tabs.append(tab);
	}
	view.append(tabs);

	if (notice) {
		const toast = el("div", "notice", notice);
		toast.setAttribute("role", "alert");
		view.append(toast);
	}
	if (recallActive) view.append(renderRecallIndicator());

	table.append(view);
	const currentTextTab = table.querySelector<HTMLElement>(
		'[data-testid="text-panel"] [data-testid="text-tab"][data-current="true"]',
	);
	const tabStrip = currentTextTab?.parentElement;
	if (currentTextTab && tabStrip) {
		const stripRect = tabStrip.getBoundingClientRect();
		const tabRect = currentTextTab.getBoundingClientRect();
		tabStrip.scrollLeft = Math.max(
			0,
			tabStrip.scrollLeft +
				tabRect.left -
				stripRect.left -
				(stripRect.width - tabRect.width) / 2,
		);
	}
	layoutSeats(board, seatElements);
	if (
		(me.role === "storyteller" || me.role === "player") &&
		seatMenuSeat !== null &&
		seatElements[seatMenuSeat - 1]
	) {
		const menu = seatMenuElement(seatMenuSeat, gameStarted);
		view.append(menu);
		positionPopupMenu(menu, seatElements[seatMenuSeat - 1]);
	}
	if (me.role === "player" && storytellerMenuName) {
		const anchor = storytellerTiles.get(storytellerMenuName);
		if (anchor) {
			const menu = storytellerMenuElement(storytellerMenuName);
			view.append(menu);
			positionPopupMenu(menu, anchor);
		}
	}
	boardObserver = new ResizeObserver(() => layoutSeats(board, seatElements));
	boardObserver.observe(board);
	if (focusSelector) {
		let next = table.querySelector<HTMLElement>(focusSelector);
		if (!next && focusSelector === '[data-action="hide-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="show-panel"]');
		} else if (!next && focusSelector === '[data-action="show-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="hide-panel"]');
		}
		if (next && !(next instanceof HTMLButtonElement && next.disabled)) {
			next.focus({ preventScroll: true });
		}
	}
	if ((focusTextInput || typingBefore) && !suppressWhisperRefocus) {
		const field = table.querySelector<HTMLInputElement>(
			'[data-testid="text-input"], [data-testid="whisper-composer"] input, [data-testid="whisper-composer"] textarea',
		);
		field?.focus();
		focusTextInput = false;
	}
}

function renderJoinedView(): void {
	if (!current || renderingJoinedView) return;
	renderingJoinedView = true;
	try {
		renderJoinedViewInner();
	} finally {
		lastTypingFocus = isTypingTarget(document.activeElement);
		renderingJoinedView = false;
	}
}

function keyLabel(code: string): string {
	if (code.startsWith("Key")) return code.slice(3);
	if (code.startsWith("Digit")) return code.slice(5);
	if (code === "Slash") return "/";
	if (code === "Period") return ".";
	if (code === "Comma") return ",";
	if (code === "Escape") return "Esc";
	return code;
}

function renderShortcutsOverlay(): HTMLElement {
	const overlay = el("div", "shortcuts-overlay");
	overlay.dataset.testid = "shortcuts-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "Keyboard shortcuts");
	for (const binding of KEY_BINDINGS) {
		const row = el("div", "shortcut-row");
		row.dataset.testid = "shortcut-row";
		row.dataset.code = binding.code;
		row.dataset.action = binding.action;
		row.append(
			el("span", "shortcut-key", keyLabel(binding.code)),
			el("span", "shortcut-description", binding.description),
		);
		overlay.append(row);
	}
	return overlay;
}

function renderLeaveConfirm(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor leave-confirm");
	dialog.dataset.testid = "leave-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Leave session");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Leave this session?"));
	dialog.append(header);
	const actions = el("div", "unseat-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.dataset.testid = "cancel-leave";
	cancel.addEventListener("click", () => {
		leaveConfirm = false;
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Leave");
	confirm.type = "button";
	confirm.dataset.testid = "confirm-leave";
	confirm.addEventListener("click", () => leaveSession());
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function leaveSession(): void {
	if (!current) return;
	const state = current.state;
	leaveConfirm = false;
	shortcutsOpen = false;
	closeSocket();
	stopComms();
	try {
		window.localStorage.removeItem(storageKeyFor(state.tableId));
	} catch {
		// Storage may be unavailable.
	}
	current = null;
	renderJoinScreen(
		state,
		null,
		new URLSearchParams(window.location.search).get("hostToken"),
	);
}

function firstVisibleTextField(): HTMLElement | null {
	const fields = [...document.querySelectorAll<HTMLElement>(
		'input, textarea, [contenteditable]:not([contenteditable="false"])',
	)].filter(
		(field) =>
			!(
				(field instanceof HTMLInputElement && field.disabled) ||
				(field instanceof HTMLTextAreaElement && field.disabled) ||
				(field instanceof HTMLInputElement && field.type === "hidden") ||
				field.getClientRects().length === 0
			),
	);
	return (
		fields.find(
			(field) => field.closest('[data-testid="text-panel"]') === null,
		) ??
		fields[0] ??
		null
	);
}

function closeOpenPopup(): boolean {
	let closed = false;
	if (setupStep !== null) {
		setupStep = null;
		closed = true;
	}
	if (newGameDialogOpen) {
		newGameDialogOpen = false;
		closed = true;
	}
	if (victoryPanelOpen) {
		victoryPanelOpen = false;
		closed = true;
	}
	if (usersOpen) {
		usersOpen = false;
		closed = true;
	}
	if (toolbarMoreOpen) {
		toolbarMoreOpen = false;
		closed = true;
	}
	if (leaveConfirm) {
		leaveConfirm = false;
		closed = true;
	}
	if (shortcutsOpen) {
		shortcutsOpen = false;
		closed = true;
	}
	if (seatMenuSeat !== null) {
		seatMenuSeat = null;
		closed = true;
	}
	if (ghostVotesSeat !== null) {
		ghostVotesSeat = null;
		closed = true;
	}
	if (nominationsOpen) {
		nominationsOpen = false;
		closed = true;
	}
	if (storytellerMenuName !== null) {
		storytellerMenuName = null;
		closed = true;
	}
	if (nominationPick !== null) {
		nominationPick = null;
		majorityEditing = false;
		closed = true;
	}
	if (editorState) {
		editorState = null;
		closed = true;
	}
	if (guessPickerSeat !== null) {
		guessPickerSeat = null;
		closed = true;
	}
	if (alignmentPickerSeat !== null) {
		alignmentPickerSeat = null;
		closed = true;
	}
	if (unseatConfirmSeat !== null) {
		unseatConfirmSeat = null;
		closed = true;
	}
	if (nightCardDialog !== null) {
		nightCardDialog = null;
		grimoireCopyEditor = null;
		closed = true;
	}
	if (timerDialog !== null) {
		timerDialog = null;
		closed = true;
	}
	if (playerGrimoireCopy !== null) {
		playerGrimoireCopy = null;
		closed = true;
	}
	if (selectedReminderId !== null) {
		selectedReminderId = null;
		closed = true;
	}
	if (reminderPopupSeat !== null) {
		reminderPopupSeat = null;
		closed = true;
	}
	if (expandedReminderSeat !== null) {
		expandedReminderSeat = null;
		closed = true;
	}
	if (reminderPickerSeat !== null) {
		reminderPickerSeat = null;
		closed = true;
	}
	if (focusTextInput) {
		focusTextInput = false;
		closed = true;
	}
	if (conversationAddMenuOpen) {
		conversationAddMenuOpen = false;
		closed = true;
	}
	if (chatIconsOpen) {
		chatIconsOpen = false;
		closed = true;
	}
	if (!closed && playerNightPanelOpen) {
		playerNightPanelOpen = false;
		playerNightPickMode = false;
		closed = true;
	}
	return closed;
}

function handleKeymapAction(
	action: KeymapAction,
	event: KeyboardEvent,
): void {
	if (!current) return;
	const acceptWaitingRequest = (index: number): boolean => {
		const incoming = (current?.state.requests ?? []).filter(
			(request) => request.direction === "incoming",
		);
		const request = incoming[index];
		if (!request) return false;
		sendChat("accept", { requestId: request.id });
		return true;
	};
	switch (action) {
		case "raise-hand": {
			const nomination = current.state.nomination;
			if (!nomination?.locked || !nomination.votes) return;
			if (current.role === "player") {
				const participant = current.state.participants.find(
					(candidate) =>
						candidate.name === current?.name &&
						candidate.role === current?.role,
				);
				const seatNumber = participant?.seatNumber ?? null;
				if (seatNumber === null) return;
				const seatData = current.state.seats?.find(
					(seat) => seat.seatNumber === seatNumber,
				);
				if (
					(seatData?.ghostVoteUsed === true && nomination.exile !== true) ||
					nomination.ineligibleSeats?.includes(seatNumber) === true
				) {
					return;
				}
				const vote = nomination.votes[seatNumber];
				if (!vote || vote.counted || nomination.complete === true) return;
				event.preventDefault();
				sendCommand("nomination.hand", { raised: !vote.raised });
				return;
			}
			if (current.role === "storyteller") {
				if (nomination.complete === true) {
					event.preventDefault();
					if (nomination.marked !== true) {
						sendCommand("nomination.mark", {});
					}
					return;
				}
				if (
					nomination.turnSeat === null ||
					nomination.turnSeat === undefined
				) {
					return;
				}
				const vote = nomination.votes[nomination.turnSeat];
				event.preventDefault();
				sendCommand("nomination.turn-hand", {
					raised: !(vote?.raised ?? false),
				});
				return;
			}
			return;
		}
		case "open-chat":
			if (current.role === "spectator") return;
			event.preventDefault();
			chatIconsOpen = !chatIconsOpen;
			renderJoinedView();
			return;
		case "accept-request-1":
			event.preventDefault();
			acceptWaitingRequest(0);
			return;
		case "accept-request-2":
			event.preventDefault();
			acceptWaitingRequest(1);
			return;
		case "accept-request-3":
			event.preventDefault();
			acceptWaitingRequest(2);
			return;
		case "leave-chat": {
			event.preventDefault();
			if (
				current.state.conversations?.some(
					(conversation) => conversation.current === true,
				)
			) {
				sendChat("leave", {});
			}
			return;
		}
		case "show-square": {
			const inConversation =
				current.state.conversations?.some(
					(conversation) => conversation.current === true,
				) ?? false;
			if (inConversation) {
				sendChat("leave", {});
			} else {
				sendRoom("square");
			}
			return;
		}
		case "gather-players":
			if (current.role !== "storyteller") return;
			event.preventDefault();
			if (acceptWaitingRequest(0)) return;
			setupStep = "seats";
			renderJoinedView();
			return;
		case "select-characters":
			if (current.role !== "storyteller") return;
			event.preventDefault();
			setupStep = "characters";
			renderJoinedView();
			return;
		case "select-edition":
			if (current.role !== "storyteller") return;
			if (acceptWaitingRequest(1)) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			setupStep = "edition";
			renderJoinedView();
			return;
		case "read-rules":
			if (current.role !== "storyteller") return;
			if (acceptWaitingRequest(2)) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			setupStep = "rules";
			renderJoinedView();
			return;
		case "toggle-phase": {
			const next =
				(current.state.phase ?? "day") === "night" ? "day" : "night";
			sendCommand("phase.set", { phase: next });
			return;
		}
		case "show-night-info": {
			if (current.role !== "player") return;
			const nightsCards = (current.state.nightCards ?? []).filter(
				(card) =>
					card.nightNumber === (current?.state.nightNumber ?? 0),
			);
			if (nightsCards.length === 0) return;
			event.preventDefault();
			playerNightPanelOpen = true;
			renderJoinedView();
			return;
		}
		case "victory": {
			if (current.role !== "storyteller") return;
			event.preventDefault();
			victoryPanelOpen = !victoryPanelOpen;
			newGameDialogOpen = false;
			renderJoinedView();
			return;
		}
		case "timer":
			if (current.role !== "storyteller") return;
			event.preventDefault();
			timerDialog =
				timerDialog === null
					? {
							minutes: "5",
							title: "",
							sound: true,
							pauseDuringNominations: true,
						}
					: null;
			renderJoinedView();
			return;
		case "recall":
			if (current.role !== "storyteller") return;
			event.preventDefault();
			sendCommand("recall.gong", {});
			return;
		case "reveal-grimoire": {
			if (current.role !== "storyteller") return;
			event.preventDefault();
			const reveal = current.state.reveal;
			if (reveal?.phase === "countdown") {
				sendCommand("reveal.cancel", {});
			} else if (!reveal) {
				sendCommand("reveal.start", {});
			}
			return;
		}
		case "shortcuts": {
			event.preventDefault();
			shortcutsOpen = !shortcutsOpen;
			renderJoinedView();
			return;
		}
		case "users": {
			usersOpen = !usersOpen;
			if (usersOpen) requestLatencyPing();
			renderJoinedView();
			return;
		}
		case "characters": {
			rightPanelTab = "characters";
			rightPanelOpen = true;
			sheetOpen = false;
			ensureReferenceLoaded();
			renderJoinedView();
			return;
		}
		case "night-order": {
			rightPanelTab = "night-order";
			rightPanelOpen = true;
			sheetOpen = false;
			renderJoinedView();
			return;
		}
		case "nominations": {
			event.preventDefault();
			nominationsOpen = !nominationsOpen;
			renderJoinedView();
			return;
		}
		case "close-popup": {
			const cancelReveal =
				current.state.reveal?.phase === "countdown";
			if (cancelReveal) sendCommand("reveal.cancel", {});
			const closed = closeOpenPopup();
			if (!closed && !cancelReveal) return;
			event.preventDefault();
			if (closed) renderJoinedView();
			return;
		}
		case "focus-text": {
			const field = firstVisibleTextField();
			if (!field) return;
			event.preventDefault();
			field.focus();
			return;
		}
		case "mute": {
			if (!comms) return;
			if (pushToTalkEnabled()) {
				if (pushToTalkTimer !== null) {
					window.clearTimeout(pushToTalkTimer);
					pushToTalkTimer = null;
				}
				pushToTalkHeld = true;
				comms.setMuted(false);
			} else {
				comms.setMuted(!comms.getSnapshot().muted);
			}
			return;
		}
		case "deafen": {
			if (!comms) return;
			comms.setDeafened(!comms.getSnapshot().deafened);
			return;
		}
		case "leave": {
			leaveConfirm = true;
			renderJoinedView();
			return;
		}
		case "fullscreen": {
			event.preventDefault();
			const result = document.fullscreenElement
				? document.exitFullscreen()
				: document.documentElement.requestFullscreen();
			void Promise.resolve(result).catch(() => {});
			return;
		}
		default:
			return;
	}
}

async function boot(): Promise<void> {
	document.getElementById("app")?.append(table);
	startDiagnosticsView();
	window.setInterval(() => {
		updateRequestCountdowns();
		updateTimerDisplays();
		updatePointingCountdownDisplays();
	}, 250);
	window.setInterval(updateTextFades, 1000);
	document.addEventListener("keydown", (event) => {
		if (!current) return;
		const binding = bindingForEvent(event, current.role);
		if (binding) handleKeymapAction(binding.action, event);
	});
	document.addEventListener("keyup", (event) => {
		if (event.code !== "Period" || !pushToTalkHeld) return;
		pushToTalkHeld = false;
		if (!comms) return;
		if (pushToTalkTimer !== null) window.clearTimeout(pushToTalkTimer);
		pushToTalkTimer = window.setTimeout(() => {
			pushToTalkTimer = null;
			comms?.setMuted(true);
		}, 250);
	});
	document.addEventListener("focusin", (event) => {
		if (renderingJoinedView) return;
		if (current?.role !== "player") return;
		if (!current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		if (lastTypingFocus) return;
		lastTypingFocus = true;
		typingFocusOverride = true;
		try {
			renderJoinedView();
		} finally {
			typingFocusOverride = null;
		}
	});
	document.addEventListener("focusout", (event) => {
		if (renderingJoinedView) return;
		if (current?.role !== "player") return;
		if (!current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		const next = isTypingTarget((event as FocusEvent).relatedTarget);
		if (next === lastTypingFocus) return;
		lastTypingFocus = next;
		typingFocusOverride = next;
		suppressWhisperRefocus = true;
		try {
			renderJoinedView();
		} finally {
			suppressWhisperRefocus = false;
			typingFocusOverride = null;
		}
	});

	const pathMatch = window.location.pathname.match(/^\/t\/([^/]+)\/?$/);
	const routeTableId = pathMatch
		? decodeURIComponent(pathMatch[1])
		: null;
	const endpoint = routeTableId
		? `/api/tables/${encodeURIComponent(routeTableId)}`
		: "/api/table";

	let state: PublicTableState;
	try {
		const res = await fetch(endpoint);
		if (!res.ok) throw new Error("table not found");
		state = (await res.json()) as PublicTableState;
	} catch {
		clearTable();
		const error = document.createElement("p");
		error.className = "panel error";
		error.setAttribute("role", "alert");
		error.textContent = "This table could not be found.";
		table.append(error);
		return;
	}

	const embeddedToken = readHashToken();
	if (embeddedToken) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${embeddedToken}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					writeStored(body.table.tableId, {
						tableId: body.table.tableId,
						token: embeddedToken,
						name: body.session.name,
						pronouns: body.session.pronouns ?? "",
						mic: false,
					});
					stripHostToken();
					stripHashToken();
					startJoined(
						body.table,
						embeddedToken,
						body.session.name,
						body.session.role,
						false,
					);
					return;
				}
			}
		} catch {
			// Fall through to stored sessions or the join screen.
		}
	}

	const stored = readStored(state.tableId);
	const hostToken = new URLSearchParams(window.location.search).get(
		"hostToken",
	);

	if (stored?.tableId === state.tableId) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${stored.token}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					stripHostToken();
					startJoined(
						body.table,
						stored.token,
						body.session.name,
						body.session.role,
						stored.mic ?? false,
					);
					return;
				}
			}
		} catch {
			// Fall through to the join screen.
		}
	}

	renderJoinScreen(state, stored, hostToken);
}

void boot();
