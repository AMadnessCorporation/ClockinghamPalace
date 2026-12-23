import { sendChat, sendCommand, sendRoom } from "./commands.js";
import { requestLatencyPing } from "./connection.js";
import {
	el,
	firstVisibleTextField,
	isPhoneViewport,
	pushToTalkEnabled,
	setVoteSoundsEnabled,
	voteSoundsEnabled,
} from "./dom.js";
import { KEY_BINDINGS, type KeymapAction } from "./keymap.js";
import {
	closeOverlay,
	closeOverlays,
	isOpen,
	openOverlay,
	overlayCloseButton,
	toggleOverlay,
} from "./overlays.js";
import { ensureReferenceLoaded } from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";

export function keyLabel(code: string): string {
	if (code.startsWith("Key")) return code.slice(3);
	if (code.startsWith("Digit")) return code.slice(5);
	if (code === "Slash") return "/";
	if (code === "Period") return ".";
	if (code === "Comma") return ",";
	if (code === "Escape") return "Esc";
	return code;
}

export function renderShortcutsOverlay(): HTMLElement {
	const overlay = el("div", "shortcuts-overlay");
	overlay.dataset.testid = "shortcuts-overlay";
	overlay.id = "shortcuts-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "Keyboard shortcuts");
	if (isPhoneViewport()) {
		overlay.append(
			overlayCloseButton("shortcuts", "keyboard shortcuts"),
		);
	}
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

export function renderSettingsPanel(): HTMLElement {
	const panel = el("section", "settings-panel");
	panel.dataset.testid = "settings-panel";
	panel.id = "settings-panel";
	panel.setAttribute("aria-label", "Settings");
	if (isPhoneViewport()) {
		panel.append(overlayCloseButton("settings", "settings"));
	}
	panel.append(el("h2", "settings-title", "Settings"));
	const label = el("label", "settings-toggle");
	const input = document.createElement("input");
	input.type = "checkbox";
	input.id = "vote-sounds";
	input.dataset.testid = "vote-sounds";
	input.checked = voteSoundsEnabled();
	input.addEventListener("change", () => {
		setVoteSoundsEnabled(input.checked);
	});
	label.append(input, document.createTextNode(" Vote sounds"));
	panel.append(label);
	panel.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		closeOverlay("settings");
		renderJoinedView();
	});
	return panel;
}

export function handleKeymapAction(
	action: KeymapAction,
	event: KeyboardEvent,
): void {
	if (!app.current) return;
	const acceptWaitingRequest = (index: number): boolean => {
		const incoming = (app.current?.state.requests ?? []).filter(
			(request) => request.direction === "incoming",
		);
		const request = incoming[index];
		if (!request) return false;
		sendChat("accept", { requestId: request.id });
		return true;
	};
	switch (action) {
		case "raise-hand": {
			const nomination = app.current.state.nomination;
			if (!nomination) {
				if (app.current.role !== "player") return;
				const participant = app.current.state.participants.find(
					(candidate) =>
						candidate.name === app.current?.name &&
						candidate.role === app.current?.role,
				);
				const seatNumber = participant?.seatNumber ?? null;
				if (seatNumber === null) return;
				event.preventDefault();
				sendCommand("nomination.hand", {
					raised:
						app.current.state.raisedHands?.includes(seatNumber) !== true,
				});
				return;
			}
			if (app.current.role === "player") {
				if (nomination.locked && !nomination.votes) return;
				const participant = app.current.state.participants.find(
					(candidate) =>
						candidate.name === app.current?.name &&
						candidate.role === app.current?.role,
				);
				const seatNumber = participant?.seatNumber ?? null;
				if (seatNumber === null) return;
				const seatData = app.current.state.seats?.find(
					(seat) => seat.seatNumber === seatNumber,
				);
				if (
					(seatData?.ghostVoteUsed === true && nomination.exile !== true) ||
					nomination.ineligibleSeats?.includes(seatNumber) === true
				) {
					return;
				}
				const vote = nomination.votes?.[seatNumber];
				if (
					(nomination.locked && !vote) ||
					vote?.counted ||
					nomination.complete === true
				) {
					return;
				}
				event.preventDefault();
				sendCommand("nomination.hand", { raised: !(vote?.raised ?? false) });
				return;
			}
			if (!nomination.locked || !nomination.votes) return;
			if (app.current.role === "storyteller") {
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
			if (app.current.role === "spectator") return;
			event.preventDefault();
			app.chatIconsOpen = !app.chatIconsOpen;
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
				app.current.state.conversations?.some(
					(conversation) => conversation.current === true,
				)
			) {
				sendChat("leave", {});
			}
			return;
		}
		case "show-square": {
			const inConversation =
				app.current.state.conversations?.some(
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
			if (app.current.role !== "storyteller") return;
			event.preventDefault();
			if (acceptWaitingRequest(0)) return;
			openOverlay("setup", "seats");
			renderJoinedView();
			return;
		case "select-characters":
			if (app.current.role !== "storyteller") return;
			event.preventDefault();
			openOverlay("setup", "characters");
			renderJoinedView();
			return;
		case "select-edition":
			if (app.current.role !== "storyteller") return;
			if (acceptWaitingRequest(1)) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			openOverlay("setup", "edition");
			renderJoinedView();
			return;
		case "read-rules":
			if (app.current.role !== "storyteller") return;
			if (acceptWaitingRequest(2)) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			openOverlay("setup", "rules");
			renderJoinedView();
			return;
		case "toggle-phase": {
			const next =
				(app.current.state.phase ?? "day") === "night" ? "day" : "night";
			sendCommand("phase.set", { phase: next });
			return;
		}
		case "show-night-info": {
			if (app.current.role !== "player") return;
			const nightsCards = (app.current.state.nightCards ?? []).filter(
				(card) =>
					card.nightNumber === (app.current?.state.nightNumber ?? 0),
			);
			if (nightsCards.length === 0) return;
			event.preventDefault();
			openOverlay("player-night-card");
			renderJoinedView();
			return;
		}
		case "victory": {
			if (app.current.role !== "storyteller") return;
			if (!app.current.state.reveal) return;
			event.preventDefault();
			toggleOverlay("game-result");
			renderJoinedView();
			return;
		}
		case "timer":
			if (app.current.role !== "storyteller") return;
			event.preventDefault();
			toggleOverlay("timer-dialog", {
				minutes: "5",
				title: "",
				sound: true,
				pauseDuringNominations: true,
			});
			renderJoinedView();
			return;
		case "recall":
			if (app.current.role !== "storyteller") return;
			event.preventDefault();
			sendCommand("recall.gong", {});
			return;
		case "reveal-grimoire": {
			if (app.current.role !== "storyteller") return;
			if (app.current.state.gameStarted !== true) return;
			event.preventDefault();
			const reveal = app.current.state.reveal;
			if (reveal?.phase === "countdown") {
				sendCommand("reveal.cancel", {});
			} else if (!reveal) {
				sendCommand("reveal.start", {});
			}
			return;
		}
		case "settings": {
			event.preventDefault();
			toggleOverlay("settings");
			renderJoinedView();
			return;
		}
		case "shortcuts": {
			event.preventDefault();
			toggleOverlay("shortcuts");
			renderJoinedView();
			return;
		}
		case "users": {
			toggleOverlay("users");
			if (isOpen("users")) requestLatencyPing();
			renderJoinedView();
			return;
		}
		case "characters": {
			app.rightPanelTab = "characters";
			app.rightPanelOpen = true;
			app.sheetOpen = false;
			ensureReferenceLoaded();
			renderJoinedView();
			return;
		}
		case "night-order": {
			app.rightPanelTab = "night-order";
			app.rightPanelOpen = true;
			app.sheetOpen = false;
			renderJoinedView();
			return;
		}
		case "nominations": {
			event.preventDefault();
			toggleOverlay("nominations-panel");
			renderJoinedView();
			return;
		}
		case "close-popup": {
			const cancelReveal =
				app.current.state.reveal?.phase === "countdown";
			if (cancelReveal) sendCommand("reveal.cancel", {});
			if (isOpen("player-night-card")) app.playerNightPickMode = false;
		let closed = closeOverlays();
		if (app.nominationPick !== null) {
			app.nominationPick = null;
			app.majorityEditing = false;
			closed = true;
		}
		if (app.expandedReminderSeat !== null) {
			app.expandedReminderSeat = null;
			closed = true;
		}
		if (app.chatIconsOpen) {
			app.chatIconsOpen = false;
			closed = true;
		}
		if (app.focusNightCustomInput) {
			app.focusNightCustomInput = false;
			closed = true;
		}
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
			if (!app.comms) return;
			if (pushToTalkEnabled()) {
				if (app.pushToTalkTimer !== null) {
					window.clearTimeout(app.pushToTalkTimer);
					app.pushToTalkTimer = null;
				}
				app.pushToTalkHeld = true;
				app.comms.setMuted(false);
			} else {
				app.comms.setMuted(!app.comms.getSnapshot().muted);
			}
			return;
		}
		case "deafen": {
			if (!app.comms) return;
			app.comms.setDeafened(!app.comms.getSnapshot().deafened);
			return;
		}
		case "leave": {
			openOverlay("leave-confirm");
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
