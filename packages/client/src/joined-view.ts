import { layoutSeats, renderBoard } from "./board.js";
import {
	renderAlignmentPicker,
	renderChangeNotice,
	renderUndoConfirm,
	renderUnseatConfirm,
	seatMenuElement,
	storytellerMenuElement,
} from "./board-menus.js";
import {
	renderReminderActions,
	renderReminderPicker,
	renderReminderPopup,
} from "./board-reminders.js";
import { renderGuessPicker, renderTokenEditor } from "./board-tokens.js";
import { sendCommand } from "./commands.js";
import { updateVoteSounds } from "./comms/vote-sound.js";
import {
	el,
	focusSelectorFor,
	isPhoneViewport,
	positionPopupMenu,
} from "./dom.js";
import { renderGrimoireCopyOverlay } from "./grimoire-copy.js";
import { renderLeaveConfirm } from "./join.js";
import { isTypingTarget } from "./keymap.js";
import { renderNightCard } from "./night-cards.js";
import {
	renderGhostVotesPanel,
	renderHandCard,
	renderNominationClock,
	renderNominationPanel,
	renderNominationRequest,
	renderNominationsPanel,
	renderPointingPanel,
	renderVoteCard,
	renderVoteTally,
} from "./nominations.js";
import { renderPlayerNightCard } from "./player-night-card.js";
import {
	ensureReferenceLoaded,
	renderRightPanel,
} from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import {
	renderGameResultPanel,
	renderNewGameDialog,
} from "./reveal-victory.js";
import { renderSetupScreen } from "./setup.js";
import {
	renderSettingsPanel,
	renderShortcutsOverlay,
} from "./shortcuts.js";
import { app, table } from "./state.js";
import { lastReceivedWhisperTab } from "./text.js";
import {
	renderTimerDialog,
	renderTimerDisplay,
} from "./timer.js";
import { renderTopbar } from "./topbar.js";
import { renderUsersOverlay } from "./users.js";
import {
	renderConversationOverlay,
	renderRecallIndicator,
	renderRoomOverlay,
	renderVoicePanel,
} from "./voice.js";

function persistKey(node: Node): string | null {
	if (!(node instanceof HTMLElement)) return null;
	return node.dataset.persist ?? null;
}

function patchChildren(oldParent: HTMLElement, newParent: HTMLElement): void {
	const oldChildren = Array.from(oldParent.childNodes);
	const newChildren = Array.from(newParent.childNodes);
	const oldByKey = new Map<string, HTMLElement>();
	for (const child of oldChildren) {
		const key = persistKey(child);
		if (key && child instanceof HTMLElement) oldByKey.set(key, child);
	}
	const kept = new Set<Node>();
	const desired: Node[] = [];
	for (const newChild of newChildren) {
		const key = persistKey(newChild);
		const oldMatch = key ? oldByKey.get(key) : undefined;
		if (oldMatch && newChild instanceof HTMLElement) {
			kept.add(oldMatch);
			patchPersisted(oldMatch, newChild);
			desired.push(oldMatch);
		} else {
			desired.push(newChild);
		}
	}
	for (const child of oldChildren) {
		if (!kept.has(child) && child.parentNode === oldParent) {
			oldParent.removeChild(child);
		}
	}
	let anchor: Node | null = null;
	for (let index = desired.length - 1; index >= 0; index -= 1) {
		const node = desired[index];
		if (kept.has(node)) {
			anchor = node;
		} else {
			oldParent.insertBefore(node, anchor);
			anchor = node;
		}
	}
}

function patchPersisted(oldEl: HTMLElement, newEl: HTMLElement): HTMLElement {
	if (
		oldEl.tagName === newEl.tagName &&
		oldEl.className === newEl.className &&
		oldEl.innerHTML === newEl.innerHTML
	) {
		return oldEl;
	}
	if (oldEl.className !== newEl.className) oldEl.className = newEl.className;
	for (const attr of Array.from(newEl.attributes)) {
		if (oldEl.getAttribute(attr.name) !== attr.value) {
			oldEl.setAttribute(attr.name, attr.value);
		}
	}
	patchChildren(oldEl, newEl);
	return oldEl;
}

function mountTableView(view: HTMLElement): HTMLElement {
	const existing = new Set<Node>();
	const positions = new Map<string, number>();
	for (const scroller of table.querySelectorAll<HTMLElement>(
		"[data-scroll-key]",
	)) {
		existing.add(scroller);
		const key = scroller.dataset.scrollKey;
		if (key) positions.set(key, scroller.scrollTop);
	}
	const oldView = table.querySelector<HTMLElement>(
		":scope > [data-persist='table-view']",
	);
	const mountedView = oldView ? patchPersisted(oldView, view) : view;
	if (!oldView) table.replaceChildren(view);
	for (const scroller of table.querySelectorAll<HTMLElement>(
		"[data-scroll-key]",
	)) {
		if (existing.has(scroller)) continue;
		const saved = scroller.dataset.scrollKey
			? positions.get(scroller.dataset.scrollKey)
			: undefined;
		if (saved) scroller.scrollTop = saved;
	}
	return mountedView;
}

export function renderJoinedViewInner(): void {
	if (!app.current) return;
	const state = app.current.state;
	updateVoteSounds(state);
	const pointing = state.pointing;
	if (!state.nomination) {
		if (app.nominationPick && app.nominationPick.kind !== "nominate") {
			app.nominationPick = null;
		}
		app.majorityEditing = false;
	} else if (state.nomination.locked) {
		if (app.nominationPick && app.nominationPick.kind !== "nominate") {
			app.nominationPick = null;
		}
		app.majorityEditing = false;
	}
	const me =
		state.participants.find(
			(p) => p.name === app.current?.name && p.role === app.current?.role,
		) ?? {
			name: app.current.name,
			role: app.current.role,
			seatNumber: null,
		};
	if (me.role === "player") {
		const cards = state.nightCards ?? [];
		let hasNewCard = false;
		for (const card of cards) {
			if (!app.playerNightKnownCardIds.has(card.id)) {
				app.playerNightKnownCardIds.add(card.id);
				hasNewCard = true;
			}
		}
		if (hasNewCard) app.playerNightPanelOpen = true;
		if (app.playerNightPanelOpen) {
			const unopened = cards
				.filter(
					(card) =>
						card.nightNumber === (state.nightNumber ?? 0) &&
						card.status === "sent" &&
						!app.playerNightOpenRequested.has(card.id),
				)
				.map((card) => card.id);
			if (unopened.length > 0) {
				for (const cardId of unopened) {
					app.playerNightOpenRequested.add(cardId);
				}
				const clientMessageId = sendCommand("night-card.open", {
					cardIds: unopened,
				});
				app.pendingPlayerNightOpen.set(clientMessageId, unopened);
			}
		}
	}
	const audioSnapshot = app.comms?.getSnapshot();
	const speakingPeerIds = audioSnapshot?.speakingPeerIds ?? [];
	const selfSpeaking = audioSnapshot?.selfSpeaking ?? false;
	const currentConversation =
		state.conversations?.find((conversation) => conversation.current) ?? null;
	if (!currentConversation) app.conversationAddMenuOpen = false;
	const focusSelector = focusSelectorFor(document.activeElement);
	const typingBefore =
		app.typingFocusOverride !== null
			? app.typingFocusOverride
			: isTypingTarget(document.activeElement);

	app.boardObserver?.disconnect();
	app.boardObserver = null;
	const setupOpen = me.role === "storyteller" && app.setupStep !== null;
	const view = el("div", "table-view");
	view.dataset.persist = "table-view";
	if (app.sidebarHidden) view.classList.add("sidebar-hidden");
	if (app.sheetOpen) view.classList.add("sheet-open");
	if (app.sheetOpen && app.voiceTab === "text") view.classList.add("sheet-text");
	if (setupOpen) view.classList.add("setup-view");
	if (app.rightPanelOpen) view.classList.add("right-sheet-open");
	if (app.rightPanelHidden) view.classList.add("right-panel-hidden");
	if (
		(app.nightCardDialog !== null && me.role === "storyteller") ||
		(me.role === "player" && app.playerNightCharacterPickerOpen) ||
		(app.rightPanelTab === "characters" || app.rightPanelTab === "night-order")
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
			app.sidebarHidden = false;
			renderJoinedView();
		});
		view.append(restore);

		const restoreRight = el("button", "restore-right-panel", "‹");
		restoreRight.type = "button";
		restoreRight.dataset.action = "show-panel";
		restoreRight.setAttribute("aria-label", "Show panel");
		restoreRight.addEventListener("click", () => {
			app.rightPanelHidden = false;
			renderJoinedView();
		});
		view.append(restoreRight);
	}

	const gameStarted = state.gameStarted === true || (state.phase ?? "day") === "night";
	view.append(renderTopbar(state, me, pointing));
	if (state.timer) view.append(renderTimerDisplay(state.timer));

	if (setupOpen) {
		view.append(renderSetupScreen(state));
		if (app.timerDialog !== null && me.role === "storyteller") {
			view.append(renderTimerDialog(state));
		}
		if (app.victoryPanelOpen && me.role === "storyteller") {
			view.append(renderGameResultPanel());
		}
		if (app.newGameDialogOpen && me.role === "storyteller") {
			view.append(renderNewGameDialog());
		}
		if (app.recallActive) view.append(renderRecallIndicator());
		mountTableView(view);
		return;
	}

	const { board, seatElements, storytellerTiles } = renderBoard(
		state,
		me,
		pointing,
		audioSnapshot,
		selfSpeaking,
		speakingPeerIds,
	);
	if (state.nomination) {
		board.append(renderNominationClock(state, me));
		const tally = renderVoteTally(state, me);
		if (tally) board.append(tally);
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
	} else if (me.room && me.room !== "square") {
		const roomOverlay = renderRoomOverlay(
			me.room,
			state,
			me,
			selfSpeaking,
			speakingPeerIds,
		);
		if (roomOverlay) board.append(roomOverlay);
	}
	view.append(board);
	view.append(renderRightPanel(state, me));
	if (
		state.nomination &&
		(state.nomination.locked || me.role === "player")
	) {
		view.append(renderVoteCard(state, me));
	} else if (me.role === "storyteller" && state.nomination) {
		board.append(renderNominationPanel(state));
	}
	if (
		!state.nomination &&
		me.role === "player" &&
		me.seatNumber !== null &&
		!isPhoneViewport()
	) {
		view.append(renderHandCard());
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
		if (app.reminderPopupSeat !== null) {
			const popupSeat = state.seats?.find(
				(seat) => seat.seatNumber === app.reminderPopupSeat,
			);
			const popupReminders = popupSeat?.reminders ?? [];
			if (popupReminders.length > 0) {
				board.append(
					renderReminderPopup(
						state,
						app.reminderPopupSeat,
						popupReminders,
					),
				);
			}
		}
		if (app.selectedReminderId) {
			for (const seat of state.seats ?? []) {
				const reminder = seat.reminders?.find(
					(candidate) => candidate.id === app.selectedReminderId,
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

	if (app.editorState && me.role === "storyteller") {
		view.append(renderTokenEditor(app.editorState.seat));
	}

	if (app.reminderPickerSeat !== null && me.role === "storyteller") {
		view.append(renderReminderPicker(state, app.reminderPickerSeat));
	}
	if (app.alignmentPickerSeat !== null && me.role === "storyteller") {
		view.append(renderAlignmentPicker(app.alignmentPickerSeat));
	}
	if (app.unseatConfirmSeat !== null && me.role === "storyteller") {
		view.append(renderUnseatConfirm(app.unseatConfirmSeat));
	}
	if (app.undoAction !== null && me.role === "storyteller") {
		view.append(renderUndoConfirm(app.undoAction));
	}
	if (me.role === "player") {
		if (state.notice) view.append(renderChangeNotice(state.notice));
	}
	if (
		me.role === "player" &&
		app.playerNightPanelOpen &&
		(state.nightCards?.length ?? 0) > 0
	) {
		view.append(renderPlayerNightCard(state));
	}
	if (app.nightCardDialog !== null && me.role === "storyteller") {
		view.append(renderNightCard(state));
	}
	if (app.timerDialog !== null && me.role === "storyteller") {
		view.append(renderTimerDialog(state));
	}
	if (app.grimoireCopyEditor !== null && me.role === "storyteller") {
		view.append(
			renderGrimoireCopyOverlay(app.grimoireCopyEditor.snapshot, app.grimoireCopyEditor),
		);
	}
	if (me.role === "player" && app.playerGrimoireCopy !== null) {
		view.append(
			renderGrimoireCopyOverlay(app.playerGrimoireCopy.snapshot, null, {
				nightNumber: app.playerGrimoireCopy.nightNumber,
			}),
		);
	}
	if (me.role === "player" && app.guessPickerSeat !== null) {
		view.append(renderGuessPicker(state, me, app.guessPickerSeat));
	}
	if (app.victoryPanelOpen && me.role === "storyteller") {
		view.append(renderGameResultPanel());
	}
	if (app.newGameDialogOpen && me.role === "storyteller") {
		view.append(renderNewGameDialog());
	}
	if (app.shortcutsOpen) view.append(renderShortcutsOverlay());
	if (app.settingsOpen) view.append(renderSettingsPanel());
	if (app.leaveConfirm) view.append(renderLeaveConfirm());
	if (app.usersOpen) view.append(renderUsersOverlay(state));
	if (app.ghostVotesSeat !== null && me.role === "storyteller") {
		view.append(renderGhostVotesPanel(app.ghostVotesSeat));
	}
	if (app.nominationsOpen) view.append(renderNominationsPanel(state));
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
		["Board", !app.sheetOpen && !app.rightPanelOpen],
		["Voice", app.sheetOpen && app.voiceTab === "voice"],
		["Text", app.sheetOpen && app.voiceTab === "text"],
		[
			"Characters",
			app.rightPanelOpen && app.rightPanelTab === "characters",
		],
		[
			"Night order",
			app.rightPanelOpen && app.rightPanelTab === "night-order",
		],
	];
	for (const [label, active] of tabDefs) {
		const tab = el("button", active ? "bottom-tab active" : "bottom-tab", label);
		tab.type = "button";
		tab.dataset.tab = label;
		tab.addEventListener("click", () => {
			if (label === "Board") {
				app.sheetOpen = false;
				app.rightPanelOpen = false;
			} else if (label === "Voice") {
				app.sheetOpen = true;
				app.voiceTab = "voice";
				app.rightPanelOpen = false;
				app.sidebarHidden = false;
			} else if (label === "Text") {
				app.sheetOpen = true;
				app.voiceTab = "text";
				app.rightPanelOpen = false;
				app.sidebarHidden = false;
				if (me.role === "player" && !app.textTabChosen) {
					const preferred = lastReceivedWhisperTab(state, me.name);
					if (preferred) {
						app.activeTextTab = preferred;
						delete app.textUnread[preferred];
					}
				}
			} else if (label === "Characters") {
				app.sheetOpen = false;
				app.rightPanelOpen = true;
				app.rightPanelTab = "characters";
				ensureReferenceLoaded();
			} else if (label === "Night order") {
				app.sheetOpen = false;
				app.rightPanelOpen = true;
				app.rightPanelTab = "night-order";
				app.nightOrderTab ??=
					state.nightType === "other" ? "other" : "first";
			}
			renderJoinedView();
		});
		tabs.append(tab);
	}
	view.append(tabs);

	if (app.notice) {
		const toast = el("div", "notice", app.notice);
		toast.setAttribute("role", "alert");
		view.append(toast);
	}
	if (app.recallActive) view.append(renderRecallIndicator());

	let seatMenu: HTMLElement | null = null;
	let seatMenuAnchor: HTMLElement | null = null;
	if (
		(me.role === "storyteller" || me.role === "player") &&
		app.seatMenuSeat !== null &&
		seatElements[app.seatMenuSeat - 1]
	) {
		seatMenu = seatMenuElement(app.seatMenuSeat, gameStarted);
		seatMenuAnchor = seatElements[app.seatMenuSeat - 1] ?? null;
		view.append(seatMenu);
	}
	let storytellerMenu: HTMLElement | null = null;
	let storytellerAnchor: HTMLElement | null = null;
	if (me.role === "player" && app.storytellerMenuName) {
		storytellerAnchor = storytellerTiles.get(app.storytellerMenuName) ?? null;
		if (storytellerAnchor) {
			storytellerMenu = storytellerMenuElement(app.storytellerMenuName);
			view.append(storytellerMenu);
		}
	}
	const mountedView = mountTableView(view);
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
	if (seatMenu && seatMenuAnchor) {
		const liveSeatMenu =
			mountedView.querySelector<HTMLElement>('[data-testid="seat-menu"]') ??
			seatMenu;
		positionPopupMenu(liveSeatMenu, seatMenuAnchor);
	}
	if (storytellerMenu && storytellerAnchor) {
		const liveStorytellerMenu =
			mountedView.querySelector<HTMLElement>('[data-testid="storyteller-menu"]') ??
			storytellerMenu;
		positionPopupMenu(liveStorytellerMenu, storytellerAnchor);
	}
	app.boardObserver = new ResizeObserver(() => layoutSeats(board, seatElements));
	app.boardObserver.observe(board);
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
	if (
		(app.focusTextInput || (typingBefore && !focusSelector)) &&
		!app.suppressWhisperRefocus
	) {
		const field = table.querySelector<HTMLInputElement>(
			'[data-testid="text-input"], [data-testid="whisper-composer"] input, [data-testid="whisper-composer"] textarea',
		);
		field?.focus();
		app.focusTextInput = false;
	}
}
