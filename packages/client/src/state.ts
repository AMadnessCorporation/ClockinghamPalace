import type { GameCharacter } from "@clockingham/palace-engine";
import type { BoardPhase } from "./board-theme.js";
import type { CommsTransport } from "./comms/index.js";
import type {
	CardChip,
	GrimoireSnapshot,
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
	nightOrderTab: "first" | "other" | null;
	usersOpen: boolean;
	toolbarMoreOpen: boolean;
	storytellingControlsOpen: boolean;
	clearGameDialogOpen: boolean;
	referenceCharacters: ReferenceCharacter[];
	referenceNightOrder: { first: string[]; other: string[] } | null;
	referenceLoaded: boolean;
	referenceLoading: boolean;
	scripts: Array<{ id: string; name: string | null; builtin: boolean }>;
	scriptId: string | null;
	scriptChangeConfirm: { scriptId: string; scriptName: string } | null;
	renderedScriptName: string | null;
	scriptRefreshPending: boolean;
	playerNightGuesses: Record<string, Record<string, string[]>>;
	guessPickerSeat: number | null;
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
	setupStep: "characters" | "edition" | "rules" | "seats" | null;
	editorState: { seat: number } | null;
	reminderPickerSeat: number | null;
	reminderDraft: string;
	expandedReminderSeat: number | null;
	reminderPopupSeat: number | null;
	selectedReminderId: string | null;
	seatMenuSeat: number | null;
	ghostVotesSeat: number | null;
	nominationsOpen: boolean;
	storytellerMenuName: string | null;
	nominationPick:
		| { kind: "nominate"; nominatorSeat: number }
		| { kind: "nominator" }
		| { kind: "nominee" }
		| null;
	majorityEditing: boolean;
	alignmentPickerSeat: number | null;
	unseatConfirmSeat: number | null;
	undoAction: {
		seq: number;
		actorName: string;
		description: string;
	} | null;
	nightCardDialog: {
		seatNumber: number;
		recipients: Array<{ name: string; seatNumber: number }>;
		message: CardChip[];
		pickerOpen: boolean;
		characterPickerOpen: boolean;
		customOpen: boolean;
	} | null;
	grimoireCopyEditor: {
		snapshot: GrimoireSnapshot;
		picker:
			| { kind: "seat"; seatIndex: number }
			| { kind: "bluff"; index: number }
			| null;
	} | null;
	playerGrimoireCopy: {
		snapshot: GrimoireSnapshot;
		nightNumber: number;
	} | null;
	pendingNightCardSendId: string | null;
	pendingDistributeId: string | null;
	pendingPlayerNightReplyId: string | null;
	playerNightPanelOpen: boolean;
	playerNightResponse: CardChip[];
	playerNightPickMode: boolean;
	playerNightCharacterPickerOpen: boolean;
	playerNightCustomOpen: boolean;
	playerNightKnownCardIds: Set<string>;
	playerNightOpenRequested: Set<string>;
	pendingPlayerNightOpen: Map<string, string[]>;
	shortcutsOpen: boolean;
	settingsOpen: boolean;
	leaveConfirm: boolean;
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
	conversationAddMenuOpen: boolean;
	recallActive: boolean;
	recallTimer: number | null;
	timerDialog: {
		minutes: string;
		title: string;
		sound: boolean;
		pauseDuringNominations: boolean;
	} | null;
	timerBeepedKey: string | null;
	renderingJoinedView: boolean;
	suppressWhisperRefocus: boolean;
	typingFocusOverride: boolean | null;
	lastTypingFocus: boolean;
	victoryPanelOpen: boolean;
	newGameDialogOpen: boolean;
	renderedBoardPhase: BoardPhase | null;
	boardFadeAllowed: boolean;
	lastAnnouncedMuted: boolean;
};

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
	usersOpen: false,
	toolbarMoreOpen: false,
	storytellingControlsOpen: false,
	clearGameDialogOpen: false,
	referenceCharacters: [],
	referenceNightOrder: null,
	referenceLoaded: false,
	referenceLoading: false,
	scripts: [],
	scriptId: null,
	scriptChangeConfirm: null,
	renderedScriptName: null,
	scriptRefreshPending: false,
	playerNightGuesses: {},
	guessPickerSeat: null,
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
	setupStep: null,
	editorState: null,
	reminderPickerSeat: null,
	reminderDraft: "",
	expandedReminderSeat: null,
	reminderPopupSeat: null,
	selectedReminderId: null,
	seatMenuSeat: null,
	ghostVotesSeat: null,
	nominationsOpen: false,
	storytellerMenuName: null,
	nominationPick: null,
	majorityEditing: false,
	alignmentPickerSeat: null,
	unseatConfirmSeat: null,
	undoAction: null,
	nightCardDialog: null,
	grimoireCopyEditor: null,
	playerGrimoireCopy: null,
	pendingNightCardSendId: null,
	pendingDistributeId: null,
	pendingPlayerNightReplyId: null,
	playerNightPanelOpen: false,
	playerNightResponse: [],
	playerNightPickMode: false,
	playerNightCharacterPickerOpen: false,
	playerNightCustomOpen: false,
	playerNightKnownCardIds: new Set<string>(),
	playerNightOpenRequested: new Set<string>(),
	pendingPlayerNightOpen: new Map<string, string[]>(),
	shortcutsOpen: false,
	settingsOpen: false,
	leaveConfirm: false,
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
	conversationAddMenuOpen: false,
	recallActive: false,
	recallTimer: null,
	timerDialog: null,
	timerBeepedKey: null,
	renderingJoinedView: false,
	suppressWhisperRefocus: false,
	typingFocusOverride: null,
	lastTypingFocus: false,
	victoryPanelOpen: false,
	newGameDialogOpen: false,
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
	app.scriptChangeConfirm = null;
	app.scriptRefreshPending = false;
	app.playerNightGuesses = {};
	app.guessPickerSeat = null;
	app.setupStep = null;
	app.editorState = null;
	app.reminderPickerSeat = null;
	app.reminderDraft = "";
	app.expandedReminderSeat = null;
	app.reminderPopupSeat = null;
	app.selectedReminderId = null;
	app.seatMenuSeat = null;
	app.storytellerMenuName = null;
	app.nominationPick = null;
	app.majorityEditing = false;
	app.alignmentPickerSeat = null;
	app.unseatConfirmSeat = null;
	app.undoAction = null;
	app.nightCardDialog = null;
	app.grimoireCopyEditor = null;
	app.playerGrimoireCopy = null;
	app.pendingNightCardSendId = null;
	app.pendingDistributeId = null;
	app.pendingPlayerNightReplyId = null;
	app.playerNightPanelOpen = false;
	app.playerNightResponse = [];
	app.playerNightPickMode = false;
	app.playerNightCharacterPickerOpen = false;
	app.playerNightCustomOpen = false;
	app.playerNightKnownCardIds = new Set();
	app.playerNightOpenRequested = new Set();
	app.pendingPlayerNightOpen = new Map();
	app.shortcutsOpen = false;
	app.leaveConfirm = false;
	app.chatIconsOpen = false;
	app.conversationAddMenuOpen = false;
	app.timerDialog = null;
	app.victoryPanelOpen = false;
	app.newGameDialogOpen = false;
	app.usersOpen = false;
	app.toolbarMoreOpen = false;
	app.storytellingControlsOpen = false;
	app.clearGameDialogOpen = false;
	app.rightPanelOpen = false;
	app.rightPanelHidden = false;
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

export function closeOpenPopup(): boolean {
	let closed = false;
	if (app.setupStep !== null) {
		app.setupStep = null;
		closed = true;
	}
	if (app.newGameDialogOpen) {
		app.newGameDialogOpen = false;
		closed = true;
	}
	if (app.victoryPanelOpen) {
		app.victoryPanelOpen = false;
		closed = true;
	}
	if (app.usersOpen) {
		app.usersOpen = false;
		closed = true;
	}
	if (app.toolbarMoreOpen) {
		app.toolbarMoreOpen = false;
		closed = true;
	}
	if (app.storytellingControlsOpen) {
		app.storytellingControlsOpen = false;
		closed = true;
	}
	if (app.clearGameDialogOpen) {
		app.clearGameDialogOpen = false;
		closed = true;
	}
	if (app.leaveConfirm) {
		app.leaveConfirm = false;
		closed = true;
	}
	if (app.shortcutsOpen) {
		app.shortcutsOpen = false;
		closed = true;
	}
	if (app.settingsOpen) {
		app.settingsOpen = false;
		closed = true;
	}
	if (app.seatMenuSeat !== null) {
		app.seatMenuSeat = null;
		closed = true;
	}
	if (app.ghostVotesSeat !== null) {
		app.ghostVotesSeat = null;
		closed = true;
	}
	if (app.nominationsOpen) {
		app.nominationsOpen = false;
		closed = true;
	}
	if (app.storytellerMenuName !== null) {
		app.storytellerMenuName = null;
		closed = true;
	}
	if (app.nominationPick !== null) {
		app.nominationPick = null;
		app.majorityEditing = false;
		closed = true;
	}
	if (app.editorState) {
		app.editorState = null;
		closed = true;
	}
	if (app.guessPickerSeat !== null) {
		app.guessPickerSeat = null;
		closed = true;
	}
	if (app.alignmentPickerSeat !== null) {
		app.alignmentPickerSeat = null;
		closed = true;
	}
	if (app.unseatConfirmSeat !== null) {
		app.unseatConfirmSeat = null;
		closed = true;
	}
	if (app.scriptChangeConfirm !== null) {
		app.scriptChangeConfirm = null;
		closed = true;
	}
	if (app.nightCardDialog !== null) {
		app.nightCardDialog = null;
		app.grimoireCopyEditor = null;
		closed = true;
	}
	if (app.timerDialog !== null) {
		app.timerDialog = null;
		closed = true;
	}
	if (app.playerGrimoireCopy !== null) {
		app.playerGrimoireCopy = null;
		closed = true;
	}
	if (app.selectedReminderId !== null) {
		app.selectedReminderId = null;
		closed = true;
	}
	if (app.reminderPopupSeat !== null) {
		app.reminderPopupSeat = null;
		closed = true;
	}
	if (app.expandedReminderSeat !== null) {
		app.expandedReminderSeat = null;
		closed = true;
	}
	if (app.reminderPickerSeat !== null) {
		app.reminderPickerSeat = null;
		app.reminderDraft = "";
		closed = true;
	}
	if (app.focusTextInput) {
		app.focusTextInput = false;
		closed = true;
	}
	if (app.focusNightCustomInput) {
		app.focusNightCustomInput = false;
		closed = true;
	}
	if (app.conversationAddMenuOpen) {
		app.conversationAddMenuOpen = false;
		closed = true;
	}
	if (app.chatIconsOpen) {
		app.chatIconsOpen = false;
		closed = true;
	}
	if (!closed && app.playerNightPanelOpen) {
		app.playerNightPanelOpen = false;
		app.playerNightPickMode = false;
		closed = true;
	}
	return closed;
}
