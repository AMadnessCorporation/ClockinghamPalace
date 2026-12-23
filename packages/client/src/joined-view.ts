import { Idiomorph } from "idiomorph";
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
	positionPopupMenu,
	syncElementListeners,
} from "./dom.js";
import { renderGrimoireCopyOverlay } from "./grimoire-copy.js";
import { renderLeaveConfirm } from "./join.js";
import { isTypingTarget } from "./keymap.js";
import { syncMovablePanels } from "./movable-panels.js";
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
	fetchReference,
	renderRightPanel,
} from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import {
	renderClearGameDialog,
	renderGameResultPanel,
	renderNewGameDialog,
} from "./reveal-victory.js";
import { loadPack, renderSetupScreen } from "./setup.js";
import { seatPlayerName } from "./shared.js";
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
import {
	renderStorytellingControlsMenu,
	renderTopbar,
} from "./topbar.js";
import { renderUsersOverlay } from "./users.js";
import {
	renderConversationOverlay,
	renderRecallIndicator,
	renderRoomOverlay,
	renderVoicePanel,
} from "./voice.js";

function mountTableView(view: HTMLElement): HTMLElement {
	const oldView = table.querySelector<HTMLElement>("#table-view");
	if (!oldView) {
		table.replaceChildren(view);
		return view;
	}
	const added: Array<{ live: Node; original: Node }> = [];
	const morphed = new WeakSet<Node>();
	const pendingBefore: Node[] = [];
	const pairs = new Map<Element, Element>();
	// Each fresh option moved in below takes the list's selection with it, so remember the chosen value first.
	const selectValues = new Map<Element, string>();
	for (const select of view.querySelectorAll("select")) {
		selectValues.set(select, select.value);
	}
	Idiomorph.morph(oldView, view, {
		morphStyle: "outerHTML",
		callbacks: {
			beforeNodeAdded(node) {
				pendingBefore.push(node);
				return true;
			},
			afterNodeAdded(node) {
				const original = pendingBefore.pop();
				if (original) added.push({ live: node, original });
			},
			beforeNodeMorphed(node, newNode) {
				morphed.add(node);
				if (node instanceof Element && newNode instanceof Element) {
					pairs.set(newNode, node);
				}
				return true;
			},
			beforeAttributeUpdated(attribute, element) {
				if (
					attribute === "value" &&
					element === document.activeElement &&
					(element instanceof HTMLInputElement ||
						element instanceof HTMLTextAreaElement)
				) {
					return false;
				}
				return true;
			},
		},
	});
	for (const { live, original } of added) {
		if (!morphed.has(live) && live.isConnected) {
			live.parentNode?.replaceChild(original, live);
		}
	}
	for (const [fresh, live] of pairs) {
		if (!live.isConnected) continue;
		syncElementListeners(fresh, live);
		if (live instanceof HTMLSelectElement) {
			live.value = selectValues.get(fresh) ?? "";
		}
	}
	return oldView;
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
	const found = state.participants.find(
		(p) => p.name === app.current?.name,
	);
	if (found) app.current.role = found.role;
	const me = found ?? {
		name: app.current.name,
		role: app.current.role,
		seatNumber: null,
	};
	if (
		app.renderedScriptName !== null &&
		app.renderedScriptName !== state.scriptName
	) {
		if (!app.scriptRefreshPending) {
			app.scriptRefreshPending = true;
			app.scriptChangeConfirm = null;
			app.referenceLoaded = false;
			app.referenceLoading = true;
			app.referenceCharacters = [];
			app.referenceNightOrder = null;
			const storyteller = me.role === "storyteller";
			if (storyteller) app.packCharacters = [];
			const tableId = state.tableId;
			const token = app.current.token;
			const scriptName = state.scriptName;
			void (async () => {
				try {
					await Promise.all([
						fetchReference(),
						storyteller ? loadPack(tableId, token) : Promise.resolve(),
					]);
				} finally {
					app.referenceLoading = false;
					app.scriptRefreshPending = false;
					if (app.current?.state.scriptName === scriptName) {
						app.renderedScriptName = scriptName;
					}
					if (app.current?.state.tableId === tableId) renderJoinedView();
				}
			})();
		}
		return;
	}
	app.renderedScriptName = state.scriptName;
	if (me.role === "player") {
		const cards = state.nightCards ?? [];
		let hasNewCard = false;
		for (const card of cards) {
			if (!app.playerNightKnownCardIds.has(card.id)) {
				app.playerNightKnownCardIds.add(card.id);
				hasNewCard = true;
			}
		}
		if (hasNewCard) {
			app.playerNightPanelOpen = true;
			app.playerNightPickMode = false;
		}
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
	const customFieldSelector =
		'[data-testid="night-custom-input"], [data-testid="player-night-custom-input"]';
	const customBefore =
		document.activeElement instanceof HTMLElement &&
		document.activeElement.matches(customFieldSelector);
	const typingBefore =
		app.typingFocusOverride !== null
			? app.typingFocusOverride
			: isTypingTarget(document.activeElement);

	app.boardObserver?.disconnect();
	app.boardObserver = null;
	const setupOpen = me.role === "storyteller" && app.setupStep !== null;
	const view = el("div", "table-view");
	view.id = "table-view";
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
		restore.id = "restore-left-panel";
		restore.dataset.action = "show-panel";
		restore.setAttribute("aria-label", "Show panel");
		restore.addEventListener("click", () => {
			app.sidebarHidden = false;
			renderJoinedView();
		});
		view.append(restore);

		const restoreRight = el("button", "restore-right-panel", "‹");
		restoreRight.type = "button";
		restoreRight.id = "restore-right-panel";
		restoreRight.dataset.action = "show-panel";
		restoreRight.setAttribute("aria-label", "Show panel");
		restoreRight.addEventListener("click", () => {
			app.rightPanelHidden = false;
			renderJoinedView();
		});
		view.append(restoreRight);
	}

	const gameStarted = state.gameStarted === true || (state.phase ?? "day") === "night";
	view.append(renderTopbar(state, me));
	if (me.role === "storyteller" && app.storytellingControlsOpen) {
		view.append(renderStorytellingControlsMenu(state, pointing));
	}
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
		if (app.clearGameDialogOpen && me.role === "storyteller") {
			view.append(renderClearGameDialog());
		}
		if (app.undoAction !== null && me.role === "storyteller") {
			view.append(renderUndoConfirm(app.undoAction));
		}
		if (app.recallActive) view.append(renderRecallIndicator());
		if (app.rightPanelOpen) view.append(renderRightPanel(state, me));
		mountTableView(view);
		syncMovablePanels();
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
		me.seatNumber !== null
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
	if (me.role === "player") {
		const declined = state.declinedNominations ?? [];
		if (declined.length > 0) {
			const stack = el("div", "nomination-request-stack");
			const notice = el("div", "nomination-request");
			notice.dataset.testid = "nomination-declined-notice";
			notice.setAttribute("role", "status");
			const last = declined[declined.length - 1];
			notice.append(
				el(
					"span",
					"nomination-request-text",
					`The storyteller declined your request to nominate ${seatPlayerName(state, last?.nomineeSeat ?? null)}.`,
				),
			);
			stack.append(notice);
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
	if (app.clearGameDialogOpen && me.role === "storyteller") {
		view.append(renderClearGameDialog());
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
		warning.id = "vote-typing-warning";
		warning.dataset.testid = "vote-typing-warning";
		warning.setAttribute("role", "alert");
		view.append(warning);
	}

	const tabs = el("nav", "bottom-tabs");
	tabs.id = "bottom-tabs";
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
		tab.id = `bottom-tab-${encodeURIComponent(label)}`;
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
	if (
		(me.role === "player" || me.role === "storyteller") &&
		app.storytellerMenuName &&
		app.storytellerMenuName !== me.name
	) {
		storytellerAnchor = storytellerTiles.get(app.storytellerMenuName) ?? null;
		if (storytellerAnchor) {
			storytellerMenu = storytellerMenuElement(app.storytellerMenuName);
			view.append(storytellerMenu);
		}
	}
	const mountedView = mountTableView(view);
	syncMovablePanels();
	const liveBoard = mountedView.querySelector<HTMLElement>("#board") ?? board;
	const liveSeats = Array.from(
		liveBoard.querySelectorAll<HTMLElement>('[data-testid="seat"]'),
	);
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
	layoutSeats(liveBoard, liveSeats);
	if (seatMenu && app.seatMenuSeat !== null) {
		const liveSeatMenu =
			mountedView.querySelector<HTMLElement>(
				`#seat-menu-${app.seatMenuSeat}`,
			) ?? seatMenu;
		const liveAnchor =
			liveBoard.querySelector<HTMLElement>(
				`[data-testid="seat"][data-seat="${app.seatMenuSeat}"]`,
			) ?? seatMenuAnchor ?? seatMenu;
		positionPopupMenu(liveSeatMenu, liveAnchor);
	}
	if (storytellerMenu && storytellerAnchor && app.storytellerMenuName) {
		const liveStorytellerMenu =
			mountedView.querySelector<HTMLElement>(
				`#storyteller-menu-${encodeURIComponent(app.storytellerMenuName)}`,
			) ?? storytellerMenu;
		const liveAnchor =
			mountedView.querySelector<HTMLElement>(
				`#storyteller-tile-${encodeURIComponent(app.storytellerMenuName)}`,
			) ?? storytellerAnchor;
		positionPopupMenu(liveStorytellerMenu, liveAnchor);
	}
	app.boardObserver = new ResizeObserver(() =>
		layoutSeats(liveBoard, liveSeats),
	);
	app.boardObserver.observe(liveBoard);
	if (focusSelector) {
		let next = table.querySelector<HTMLElement>(focusSelector);
		if (!next && focusSelector === '[data-action="hide-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="show-panel"]');
		} else if (!next && focusSelector === '[data-action="show-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="hide-panel"]');
		}
		if (
			next &&
			document.activeElement !== next &&
			!(next instanceof HTMLButtonElement && next.disabled)
		) {
			next.focus({ preventScroll: true });
		}
	}
	if (customBefore) {
		const field = table.querySelector<HTMLInputElement>(customFieldSelector);
		if (field && document.activeElement !== field) {
			field.focus({ preventScroll: true });
		}
	}
	if (
		(app.focusTextInput ||
			app.focusNightCustomInput ||
			(typingBefore && !focusSelector && !customBefore)) &&
		!app.suppressWhisperRefocus
	) {
		const customField = app.focusNightCustomInput
			? table.querySelector<HTMLInputElement>(customFieldSelector)
			: null;
		const field =
			customField ??
			table.querySelector<HTMLInputElement>(
				'[data-testid="text-input"], [data-testid="whisper-composer"] input, [data-testid="whisper-composer"] textarea',
			);
		if (field && document.activeElement !== field) {
			field.focus();
			if (customField) field.scrollIntoView({ block: "nearest" });
		}
		app.focusTextInput = false;
		app.focusNightCustomInput = false;
	}
}
