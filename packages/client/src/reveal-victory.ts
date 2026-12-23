import { sendCommand } from "./commands.js";
import { el, isPhoneViewport } from "./dom.js";
import { closeOverlay, overlayCloseButton } from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type {
	RevealView,
	TokenRole,
	VictoryView,
} from "./types.js";

export function renderVictoryBanner(
	victory: VictoryView,
	role: TokenRole,
): HTMLElement {
	const banner = el("section", "victory-banner");
	banner.id = "victory-banner";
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

export function renderGameResultPanel(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-game-result";
	const dialog = el("section", "token-editor game-result-panel");
	dialog.id = "game-result-panel";
	dialog.dataset.testid = "game-result-panel";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Game result");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Game result"));
	if (isPhoneViewport()) {
		header.append(overlayCloseButton("game-result", "game result"));
	}
	dialog.append(header);
	const actions = el("div", "game-result-actions");
	for (const [winner, label] of [
		["good", "Good Wins"],
		["evil", "Evil Wins"],
	] as const) {
		const button = el("button", "secondary", label);
		button.type = "button";
		button.id = `victory-${winner}`;
		button.dataset.testid =
			winner === "good" ? "victory-good" : "victory-evil";
		button.addEventListener("click", () => {
			sendCommand("victory.show", { winner });
			closeOverlay("game-result");
			renderJoinedView();
		});
		actions.append(button);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

export function renderNewGameDialog(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-new-game";
	const dialog = el("section", "token-editor new-game-dialog");
	dialog.id = "new-game-dialog";
	dialog.dataset.testid = "new-game-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "New game");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "New game"));
	dialog.append(header);
	const field = el("label", "timer-field");
	field.append(el("span", undefined, "Script and pack"));
	const select = document.createElement("select");
	select.id = "new-game-pack";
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
	cancel.id = "cancel-new-game";
	cancel.dataset.testid = "cancel-new-game";
	cancel.addEventListener("click", () => {
		closeOverlay("new-game-dialog");
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Start new game");
	confirm.type = "button";
	confirm.id = "confirm-new-game";
	confirm.dataset.testid = "confirm-new-game";
	confirm.addEventListener("click", () => {
		sendCommand("game.new", { packId: select.value });
		closeOverlay("new-game-dialog");
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

export function renderClearGameDialog(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-clear-game";
	const dialog = el("section", "token-editor clear-game-dialog");
	dialog.id = "clear-game-dialog";
	dialog.dataset.testid = "clear-game-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Clear game");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Clear game"));
	dialog.append(header);
	dialog.append(
		el(
			"p",
			"muted",
			"This will clear all game state and start over. Every player stays seated.",
		),
	);
	const actions = el("div", "timer-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.id = "cancel-clear-game";
	cancel.dataset.testid = "cancel-clear-game";
	cancel.addEventListener("click", () => {
		closeOverlay("clear-game-dialog");
		renderJoinedView();
	});
	const confirm = el("button", "primary danger", "Confirm");
	confirm.type = "button";
	confirm.id = "confirm-clear-game";
	confirm.dataset.testid = "confirm-clear-game";
	confirm.addEventListener("click", () => {
		sendCommand("game.new", { force: true });
		closeOverlay("clear-game-dialog");
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

export function renderRevealPanel(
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
	panel.id = "reveal-panel";
	panel.dataset.testid = "reveal-panel";
	panel.dataset.movable = "reveal-panel";
	panel.dataset.phase = reveal.phase;
	panel.setAttribute("role", "status");
	panel.setAttribute("aria-live", "polite");
	panel.dataset.shownSeats = String(shown);
	panel.dataset.seatCount = String(seatCount);
	const title = el(
		"h2",
		"reveal-title",
		`Grimoire reveal · ${reveal.phase}`,
	);
	title.dataset.movableHandle = "";
	panel.append(
		title,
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
		button.id = `reveal-${testid}`;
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
	actions.append(action("Close", "reveal-close", "reveal.cancel"));
	panel.append(actions);
	panel.append(
		el(
			"p",
			"reveal-footnote",
			"Before the first seat, G or Esc cancels the countdown and nothing is shown.",
		),
	);
	return panel;
}
