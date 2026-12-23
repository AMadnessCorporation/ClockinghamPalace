import {
	type CommsAudioFrame,
	type CommsDiagnostics,
	type CommsSignal,
	createComms,
} from "./comms/index.js";
import {
	closeSocket,
	handlePeerTunnelUpdate,
	sendPreferences,
	stopComms,
	subscribe,
} from "./connection.js";
import { el, pushToTalkEnabled } from "./dom.js";
import { scenarioMode } from "./env.js";
import { renderJoinedView } from "./render-bus.js";
import {
	storageKeyFor,
	stripHostToken,
	writeStored,
} from "./session-storage.js";
import { loadPack } from "./setup.js";
import { seatSummary } from "./shared.js";
import { app, clearTable, table } from "./state.js";
import type {
	PublicParticipant,
	PublicTableState,
	StoredSession,
	TokenRole,
} from "./types.js";

export function startJoined(
	state: PublicTableState,
	token: string,
	name: string,
	role: TokenRole,
	mic: boolean,
): void {
	stopComms();
	const effectiveRole =
		state.participants.find((p) => p.name === name)?.role ?? role;
	app.current = { state, token, name, role: effectiveRole };
	app.packCharacters = [];
	app.setupStep = null;
	app.editorState = null;
	app.reminderPickerSeat = null;
	app.reminderDraft = "";
	app.expandedReminderSeat = null;
	app.reminderPopupSeat = null;
	app.selectedReminderId = null;
	app.seatMenuSeat = null;
	app.ghostVotesSeat = null;
	app.nominationsOpen = false;
	app.storytellerMenuName = null;
	app.alignmentPickerSeat = null;
	app.unseatConfirmSeat = null;
	app.undoAction = null;
	app.nightCardDialog = null;
	app.grimoireCopyEditor = null;
	app.playerGrimoireCopy = null;
	app.pendingNightCardSendId = null;
	app.pendingDistributeId = null;
	app.pendingPlayerNightReplyId = null;
	app.playerNightResponse = [];
	app.playerNightPickMode = false;
	app.playerNightCharacterPickerOpen = false;
	app.playerNightCustomOpen = false;
	app.playerNightKnownCardIds = new Set(
		(state.nightCards ?? []).map((card) => card.id),
	);
	app.playerNightOpenRequested = new Set();
	app.pendingPlayerNightOpen = new Map();
	app.playerNightPanelOpen =
		effectiveRole === "player" &&
		(state.nightCards ?? []).some(
			(card) => card.nightNumber === (state.nightNumber ?? 0),
		);
	app.shortcutsOpen = false;
	app.leaveConfirm = false;
	app.chatIconsOpen = false;
	app.victoryPanelOpen = false;
	app.newGameDialogOpen = false;
	app.storytellingControlsOpen = false;
	app.clearGameDialogOpen = false;
	app.activeTextTab = null;
	app.textTabChosen = false;
	app.textDraft = "";
	app.focusTextInput = false;
	app.focusNightCustomInput = false;
	app.textUnread = {};
	app.seenTextMessageIds = new Set(
		(state.text?.messages ?? []).map((message) => message.id),
	);
	app.conversationAddMenuOpen = false;
	app.recallActive = false;
	if (app.recallTimer !== null) {
		window.clearTimeout(app.recallTimer);
		app.recallTimer = null;
	}
	app.sidebarHidden = false;
	app.sheetOpen = false;
	app.voiceTab = "voice";
	app.rightPanelOpen = false;
	app.rightPanelTab = "night-order";
	app.nightOrderTab = null;
	app.usersOpen = false;
	app.toolbarMoreOpen = false;
	app.referenceCharacters = [];
	app.referenceNightOrder = null;
	app.referenceLoaded = false;
	app.referenceLoading = false;
	app.scripts = [];
	app.scriptId = null;
	app.scriptChangeConfirm = null;
	app.renderedScriptName = null;
	app.scriptRefreshPending = false;
	app.playerNightGuesses = {};
	app.guessPickerSeat = null;
	app.latencyMs = null;
	app.pingSentAt = null;
	app.copyFeedback = false;
	if (app.copyTimer !== null) window.clearTimeout(app.copyTimer);
	app.copyTimer = null;
	app.notice = null;
	if (app.noticeTimer !== null) window.clearTimeout(app.noticeTimer);
	app.noticeTimer = null;
	app.mutating = false;
	app.socketReady = false;
	app.pendingCommandId = null;
	app.commandQueue = [];
	if (!scenarioMode) {
		const transport = createComms({
			mic,
			sendSignal: (to: string, signal: CommsSignal) => {
				if (app.socket?.readyState === WebSocket.OPEN) {
					app.socket.send(JSON.stringify({ type: "comms_signal", to, signal }));
				}
			},
			sendAudio: (to: string, frame: CommsAudioFrame) => {
				if (
					app.socket?.readyState === WebSocket.OPEN &&
					app.socket.bufferedAmount <= 65536
				) {
					app.socket.send(JSON.stringify({ type: "comms_audio", to, ...frame }));
				}
			},
			onUpdate: () => {
				if (!app.current || !app.comms) return;
				renderJoinedView();
				const muted = app.comms.getSnapshot().muted;
				if (muted !== app.lastAnnouncedMuted) {
					app.lastAnnouncedMuted = muted;
					sendPreferences();
				}
			},
			onTunnelUpdate: (tunnels) => handlePeerTunnelUpdate(tunnels),
		});
		if (pushToTalkEnabled()) transport.setMuted(true);
		app.comms = transport;
		app.lastAnnouncedMuted = transport.getSnapshot().muted;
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
	if (effectiveRole === "storyteller") void loadPack(state.tableId, token);
}

export function renderJoinScreen(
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

	const secondaryRow = document.createElement("div");
	secondaryRow.className = "secondary-row";
	secondaryRow.append(noMic);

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


export function renderLeaveConfirm(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-leave-confirm";
	const dialog = el("section", "token-editor leave-confirm");
	dialog.id = "leave-confirm";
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
		app.leaveConfirm = false;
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

export function leaveSession(): void {
	if (!app.current) return;
	const state = app.current.state;
	app.leaveConfirm = false;
	app.shortcutsOpen = false;
	closeSocket();
	stopComms();
	try {
		window.localStorage.removeItem(storageKeyFor(state.tableId));
	} catch {
		// Storage may be unavailable.
	}
	app.current = null;
	renderJoinScreen(
		state,
		null,
		new URLSearchParams(window.location.search).get("hostToken"),
	);
}
