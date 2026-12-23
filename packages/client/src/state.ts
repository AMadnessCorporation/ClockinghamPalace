import type { GameCharacter } from "@clockingham/palace-engine";
import type { BoardPhase } from "./board-theme.js";
import type { CommsTransport } from "./comms/index.js";
import type {
	CardChip,
	PublicTableState,
	ReferenceCharacter,
	TokenRole,
} from "./types.js";

export const table = document.createElement("div");
table.dataset.testid = "table";
table.setAttribute("aria-label", "Table");

type ClientState = {
	current: {
		state: PublicTableState;
		token: string;
		name: string;
		role: TokenRole;
	} | null;
	comms: CommsTransport | null;
	socket: WebSocket | null;
	reconnectTimer: number | null;
	reconnectAttempt: number;
	tunnelCandidates: string[];
	candidateCursor: number;
	currentBase: string | null;
	reconnectImmediately: (() => void) | null;
	redirecting: boolean;
	boardObserver: ResizeObserver | null;
	sidebarHidden: boolean;
	sheetOpen: boolean;
	voiceTab: "voice" | "text";
	rightPanelOpen: boolean;
	rightPanelHidden: boolean;
	rightPanelTab: "characters" | "night-order";
	// Top bar buttons waiting in the More menu, and every button's id in order.
	topbarMenu: string[];
	topbarItems: string[];
	nightOrderTab: "first" | "other" | null;
	referenceCharacters: ReferenceCharacter[];
	referenceNightOrder: { first: string[]; other: string[] } | null;
	referenceLoaded: boolean;
	referenceLoading: boolean;
	scripts: Array<{ id: string; name: string | null; builtin: boolean }>;
	scriptId: string | null;
	renderedScriptName: string | null;
	scriptRefreshPending: boolean;
	playerNightGuesses: Record<string, Record<string, string[]>>;
	latencyMs: number | null;
	pingSentAt: number | null;
	copyFeedback: boolean;
	copyTimer: number | null;
	notice: string | null;
	noticeTimer: number | null;
	mutating: boolean;
	socketReady: boolean;
	pendingCommandId: string | null;
	commandQueue: string[];
	commandCounter: number;
	packCharacters: GameCharacter[];
	reminderDraft: string;
	expandedReminderSeat: number | null;
	nominationPick:
		| { kind: "nominate"; nominatorSeat: number }
		| { kind: "nominator" }
		| { kind: "nominee" }
		| null;
	majorityEditing: boolean;
	pendingNightCardSendId: string | null;
	pendingDistributeId: string | null;
	pendingPlayerNightReplyId: string | null;
	playerNightResponse: CardChip[];
	playerNightPickMode: boolean;
	playerNightCharacterPickerOpen: boolean;
	playerNightCustomOpen: boolean;
	playerNightKnownCardIds: Set<string>;
	playerNightOpenRequested: Set<string>;
	pendingPlayerNightOpen: Map<string, string[]>;
	pushToTalkTimer: number | null;
	pushToTalkHeld: boolean;
	chatIconsOpen: boolean;
	activeTextTab: string | null;
	textTabChosen: boolean;
	textDraft: string;
	focusTextInput: boolean;
	focusNightCustomInput: boolean;
	textUnread: Record<string, number>;
	seenTextMessageIds: Set<string>;
	recallActive: boolean;
	recallTimer: number | null;
	timerBeepedKey: string | null;
	renderingJoinedView: boolean;
	suppressWhisperRefocus: boolean;
	typingFocusOverride: boolean | null;
	lastTypingFocus: boolean;
	renderedBoardPhase: BoardPhase | null;
	boardFadeAllowed: boolean;
	lastAnnouncedMuted: boolean;
};

// Below this width the side panels would squeeze the board, so they start closed.
export function sidePanelsCollapsed(): boolean {
	return window.innerWidth > 768 && window.innerWidth < 1100;
}

export const app: ClientState = {
	current: null,
	comms: null,
	socket: null,
	reconnectTimer: null,
	reconnectAttempt: 0,
	tunnelCandidates: [],
	candidateCursor: 0,
	currentBase: null,
	reconnectImmediately: null,
	redirecting: false,
	boardObserver: null,
	sidebarHidden: false,
	sheetOpen: false,
	voiceTab: "voice",
	rightPanelOpen: false,
	rightPanelHidden: false,
	rightPanelTab: "night-order",
	nightOrderTab: null,
	topbarMenu: [],
	topbarItems: [],
	referenceCharacters: [],
	referenceNightOrder: null,
	referenceLoaded: false,
	referenceLoading: false,
	scripts: [],
	scriptId: null,
	renderedScriptName: null,
	scriptRefreshPending: false,
	playerNightGuesses: {},
	latencyMs: null,
	pingSentAt: null,
	copyFeedback: false,
	copyTimer: null,
	notice: null,
	noticeTimer: null,
	mutating: false,
	socketReady: false,
	pendingCommandId: null,
	commandQueue: [],
	commandCounter: 0,
	packCharacters: [],
	reminderDraft: "",
	expandedReminderSeat: null,
	nominationPick: null,
	majorityEditing: false,
	pendingNightCardSendId: null,
	pendingDistributeId: null,
	pendingPlayerNightReplyId: null,
	playerNightResponse: [],
	playerNightPickMode: false,
	playerNightCharacterPickerOpen: false,
	playerNightCustomOpen: false,
	playerNightKnownCardIds: new Set<string>(),
	playerNightOpenRequested: new Set<string>(),
	pendingPlayerNightOpen: new Map<string, string[]>(),
	pushToTalkTimer: null,
	pushToTalkHeld: false,
	chatIconsOpen: false,
	activeTextTab: null,
	textTabChosen: false,
	textDraft: "",
	focusTextInput: false,
	focusNightCustomInput: false,
	textUnread: {},
	seenTextMessageIds: new Set<string>(),
	recallActive: false,
	recallTimer: null,
	timerBeepedKey: null,
	renderingJoinedView: false,
	suppressWhisperRefocus: false,
	typingFocusOverride: null,
	lastTypingFocus: false,
	renderedBoardPhase: null,
	boardFadeAllowed: false,
	lastAnnouncedMuted: false,
};

export function resetForNewGame(): void {
	app.packCharacters = [];
	app.referenceCharacters = [];
	app.referenceNightOrder = null;
	app.referenceLoaded = false;
	app.referenceLoading = false;
	app.scriptRefreshPending = false;
	app.playerNightGuesses = {};
	app.reminderDraft = "";
	app.expandedReminderSeat = null;
	app.nominationPick = null;
	app.majorityEditing = false;
	app.pendingNightCardSendId = null;
	app.pendingDistributeId = null;
	app.pendingPlayerNightReplyId = null;
	app.playerNightResponse = [];
	app.playerNightPickMode = false;
	app.playerNightCharacterPickerOpen = false;
	app.playerNightCustomOpen = false;
	app.playerNightKnownCardIds = new Set();
	app.playerNightOpenRequested = new Set();
	app.pendingPlayerNightOpen = new Map();
	app.chatIconsOpen = false;
	app.rightPanelOpen = false;
	app.rightPanelHidden = sidePanelsCollapsed();
	app.topbarMenu = [];
	app.topbarItems = [];
	app.sheetOpen = false;
	app.recallActive = false;
	if (app.recallTimer !== null) {
		window.clearTimeout(app.recallTimer);
		app.recallTimer = null;
	}
}

export function clearTable(): void {
	app.boardObserver?.disconnect();
	app.boardObserver = null;
	table.replaceChildren();
}
