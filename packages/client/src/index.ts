import { layoutSeats } from "./board.js";
import {
	renderAlignmentPicker,
	renderChangeNotice,
	renderCharacterReveal,
	renderUndoConfirm,
	renderUnseatConfirm,
	requestUndo,
	seatMenuElement,
	storytellerMenuElement,
} from "./board-menus.js";
import {
	renderReminderActions,
	renderReminderPicker,
	renderReminderPopup,
	seatRemindersElement,
} from "./board-reminders.js";
import {
	BOARD_THEME,
	boardPhaseForState,
} from "./board-theme.js";
import {
	renderGuessPicker,
	renderTokenEditor,
} from "./board-tokens.js";
import {
	seatAction,
	sendChat,
	sendCommand,
} from "./commands.js";
import {
	requestLatencyPing,
} from "./connection.js";
import { startDiagnosticsView } from "./diagnostics.js";
import {
	el,
	focusSelectorFor,
	isPhoneViewport,
	positionPopupMenu,
} from "./dom.js";
import { renderGrimoireCopyOverlay } from "./grimoire-copy.js";
import {
	renderJoinScreen,
	renderLeaveConfirm,
	startJoined,
} from "./join.js";
import {
	bindingForEvent,
	isTypingTarget,
} from "./keymap.js";
import { renderNightCard } from "./night-cards.js";
import { renderPlayerNightCard } from "./player-night-card.js";
import {
	ensureReferenceLoaded,
	guessedCharacterForSeat,
	renderRightPanel,
} from "./reference.js";
import { registerRenderers, renderJoinedView } from "./render-bus.js";
import {
	renderGameResultPanel,
	renderNewGameDialog,
	renderRevealPanel,
	renderVictoryBanner,
} from "./reveal-victory.js";
import {
	appendStorytellerTokens,
	revealTokenForSeatData,
	seatTokenElement,
} from "./seats.js";
import {
	readHashToken,
	readStored,
	stripHashToken,
	stripHostToken,
	writeStored,
} from "./session-storage.js";
import { renderSetupScreen } from "./setup.js";
import { initials, seatedCount, seatPlayerName } from "./shared.js";
import {
	handleKeymapAction,
	renderShortcutsOverlay,
} from "./shortcuts.js";
import { app, clearTable, table } from "./state.js";
import { lastReceivedWhisperTab, updateTextFades } from "./text.js";
import {
	renderTimerDialog,
	renderTimerDisplay,
	updateTimerDisplays,
} from "./timer.js";
import type {
	NominationRequestView,
	PointingView,
	PublicParticipant,
	PublicTableState,
	Session,
} from "./types.js";
import { renderUsersOverlay } from "./users.js";
import {
	renderConversationOverlay,
	renderVoicePanel,
	updateRequestCountdowns,
} from "./voice.js";

export const packageName = "@clockingham/palace-client";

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
	if (!app.nominationPick) return false;
	const pick = app.nominationPick;
	app.nominationPick = null;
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
	const state = app.current?.state;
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
		app.ghostVotesSeat = null;
		renderJoinedView();
	});
	header.append(closeButton);
	panel.append(header);
	const closeAndSend = (payload: Record<string, unknown>) => {
		sendCommand("ghost-votes", payload);
		app.ghostVotesSeat = null;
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
		app.nominationsOpen = false;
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
				app.nominationPick = { kind: "nominator" };
				renderJoinedView();
			},
		),
		seatRow(
			"Nominee",
			"nomination-nominee",
			nomination.nomineeSeat,
			"nomination-change-nominee",
			() => {
				app.nominationPick = { kind: "nominee" };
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
	if (app.packCharacters.some((character) => character.flags?.includes("secret-vote"))) {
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
	if (nomination.locked || !app.majorityEditing) {
		const edit = button("Edit", "nomination-majority-edit", () => {
			app.majorityEditing = true;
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
			app.majorityEditing = false;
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
		app.nominationPick = null;
		app.majorityEditing = false;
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
			app.nominationPick = null;
			app.majorityEditing = false;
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

function renderJoinedViewInner(): void {
	if (!app.current) return;
	const state = app.current.state;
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

	clearTable();
	const setupOpen = me.role === "storyteller" && app.setupStep !== null;
	const view = el("div", "table-view");
	if (app.sidebarHidden) view.classList.add("sidebar-hidden");
	if (app.sheetOpen) view.classList.add("sheet-open");
	if (app.sheetOpen && app.voiceTab === "text") view.classList.add("sheet-text");
	if (setupOpen) view.classList.add("setup-view");
	if (app.rightPanelOpen) view.classList.add("right-sheet-open");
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
			more.setAttribute("aria-expanded", String(app.toolbarMoreOpen));
			more.addEventListener("click", () => {
				app.toolbarMoreOpen = !app.toolbarMoreOpen;
				renderJoinedView();
			});
			right.append(more);
			if (app.toolbarMoreOpen) {
				moreMenu = el("div", "toolbar-more-menu");
				moreMenu.dataset.testid = "toolbar-more-menu";
				moreMenu.addEventListener("click", (event) => {
					if (
						!(event.target instanceof Element) ||
						!event.target.closest("button") ||
						!app.toolbarMoreOpen
					) {
						return;
					}
					app.toolbarMoreOpen = false;
					renderJoinedView();
				});
				actionTarget = moreMenu;
			}
		}
		if (!phoneStoryteller || app.toolbarMoreOpen) {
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
				const reveal = app.current?.state.reveal;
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
				app.victoryPanelOpen = !app.victoryPanelOpen;
				app.newGameDialogOpen = false;
				renderJoinedView();
			});
			actionTarget.append(gameResult);
			const newGame = el("button", "topbar-button", "New game");
			newGame.type = "button";
			newGame.dataset.testid = "new-game-button";
			newGame.addEventListener("click", () => {
				app.newGameDialogOpen = !app.newGameDialogOpen;
				app.victoryPanelOpen = false;
				renderJoinedView();
			});
			actionTarget.append(newGame);
		}
	}
	if (
		(me.role === "storyteller" || state.joinUrl) &&
		(!phoneStoryteller || app.toolbarMoreOpen)
	) {
		const copy = el(
			"button",
			"topbar-button",
			app.copyFeedback ? "Copied join link" : "Copy join link",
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
			app.copyFeedback = true;
			if (app.copyTimer !== null) window.clearTimeout(app.copyTimer);
			app.copyTimer = window.setTimeout(() => {
				app.copyTimer = null;
				app.copyFeedback = false;
				if (app.current) renderJoinedView();
			}, 2000);
			renderJoinedView();
		});
		actionTarget.append(copy);
	}
	if (!phoneStoryteller || app.toolbarMoreOpen) {
		const users = el("button", "topbar-button", "Users");
		users.type = "button";
		users.dataset.testid = "open-users";
		users.addEventListener("click", () => {
			app.usersOpen = true;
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
		table.append(view);
		return;
	}

	const boardPhase = boardPhaseForState(state);
	const previousBoardPhase = app.renderedBoardPhase;
	const fadeBoard =
		app.boardFadeAllowed &&
		previousBoardPhase !== null &&
		previousBoardPhase !== boardPhase &&
		!(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
	app.boardFadeAllowed = false;
	app.renderedBoardPhase = boardPhase;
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
	if (me.role === "player" && app.playerGrimoireCopy !== null) board.hidden = true;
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
				app.seatMenuSeat = null;
				app.storytellerMenuName =
					app.storytellerMenuName === st.name ? null : st.name;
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
					app.storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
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
					if (app.playerNightPickMode && app.playerNightPanelOpen) {
						const index = app.playerNightResponse.findIndex(
							(chip) =>
								chip.kind === "player" && chip.name === occupant.name,
						);
						if (index >= 0) {
							app.playerNightResponse.splice(index, 1);
						} else {
							app.playerNightResponse.push({
								kind: "player",
								name: occupant.name,
							});
						}
						renderJoinedView();
						return;
					}
					app.storytellerMenuName = null;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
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
					app.playerNightPanelOpen = true;
					renderJoinedView();
				});
			}
			const isMine = occupant.name === me.name && me.role === "player";
			if (
				me.role === "player" &&
				app.playerNightResponse.some(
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
					? (app.referenceCharacters.find(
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
						(app.playerNightPickMode && app.playerNightPanelOpen)
					) {
						return;
					}
					event.stopPropagation();
					event.preventDefault();
					app.seatMenuSeat = null;
					app.guessPickerSeat = seatNumber;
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
			if (app.chatIconsOpen && me.role !== "spectator" && !isMine) {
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
						app.chatIconsOpen = false;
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
							app.chatIconsOpen = false;
							app.activeTextTab = occupant.name;
							app.textTabChosen = true;
							app.textDraft = "";
							app.focusTextInput = true;
							if (isPhoneViewport()) {
								app.sheetOpen = true;
								app.voiceTab = "text";
								app.sidebarHidden = false;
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
						app.seatMenuSeat = null;
						app.nightCardDialog = {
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
					if (app.playerNightPickMode && app.playerNightPanelOpen) {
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
					app.storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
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
			if (app.expandedReminderSeat === seatNumber) {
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
		view.append(
			renderTokenEditor(app.editorState.seat, app.editorState.slot),
		);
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
		app.seatMenuSeat !== null &&
		seatElements[app.seatMenuSeat - 1]
	) {
		const menu = seatMenuElement(app.seatMenuSeat, gameStarted);
		view.append(menu);
		positionPopupMenu(menu, seatElements[app.seatMenuSeat - 1]);
	}
	if (me.role === "player" && app.storytellerMenuName) {
		const anchor = storytellerTiles.get(app.storytellerMenuName);
		if (anchor) {
			const menu = storytellerMenuElement(app.storytellerMenuName);
			view.append(menu);
			positionPopupMenu(menu, anchor);
		}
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
	if ((app.focusTextInput || typingBefore) && !app.suppressWhisperRefocus) {
		const field = table.querySelector<HTMLInputElement>(
			'[data-testid="text-input"], [data-testid="whisper-composer"] input, [data-testid="whisper-composer"] textarea',
		);
		field?.focus();
		app.focusTextInput = false;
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
		if (!app.current) return;
		const binding = bindingForEvent(event, app.current.role);
		if (binding) handleKeymapAction(binding.action, event);
	});
	document.addEventListener("keyup", (event) => {
		if (event.code !== "Period" || !app.pushToTalkHeld) return;
		app.pushToTalkHeld = false;
		if (!app.comms) return;
		if (app.pushToTalkTimer !== null) window.clearTimeout(app.pushToTalkTimer);
		app.pushToTalkTimer = window.setTimeout(() => {
			app.pushToTalkTimer = null;
			app.comms?.setMuted(true);
		}, 250);
	});
	document.addEventListener("focusin", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		if (app.lastTypingFocus) return;
		app.lastTypingFocus = true;
		app.typingFocusOverride = true;
		try {
			renderJoinedView();
		} finally {
			app.typingFocusOverride = null;
		}
	});
	document.addEventListener("focusout", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		const next = isTypingTarget((event as FocusEvent).relatedTarget);
		if (next === app.lastTypingFocus) return;
		app.lastTypingFocus = next;
		app.typingFocusOverride = next;
		app.suppressWhisperRefocus = true;
		try {
			renderJoinedView();
		} finally {
			app.suppressWhisperRefocus = false;
			app.typingFocusOverride = null;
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

registerRenderers(renderJoinedViewInner, renderJoinScreen);

void boot();
