import { requestUndo } from "./board-menus.js";
import { seatAction, sendCommand } from "./commands.js";
import { requestLatencyPing } from "./connection.js";
import { el, isPhoneViewport } from "./dom.js";
import { renderJoinedView } from "./render-bus.js";
import { seatedCount } from "./shared.js";
import { app } from "./state.js";
import type {
	PointingView,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function renderTopbar(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const topbar = el("header", "topbar");
	topbar.id = "topbar";
	topbar.dataset.testid = "topbar";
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
	statusPill.id = "phase-indicator";
	statusPill.dataset.testid = "phase-indicator";
	statusPill.dataset.phase = phase;
	titleGroup.append(statusPill);
	if (me.role === "spectator") {
		titleGroup.append(el("span", "status-pill", "Watching"));
	}
	topbar.append(titleGroup);

	const right = el("div", "topbar-right");
	right.id = "topbar-right";
	const joinLink = state.joinUrl ?? `${window.location.origin}/t/${state.tableId}`;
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
			phaseButton.id = "topbar-phase";
			phaseButton.dataset.testid = phase === "night" ? "dawn-button" : "night-button";
			phaseButton.addEventListener("click", () => {
				const currentPhase =
					app.current?.state.phase === "night" ? "night" : "day";
				sendCommand("phase.set", {
					phase: currentPhase === "night" ? "day" : "night",
				});
			});
			right.append(phaseButton);
			const more = el(
				"button",
				"topbar-button",
				"More",
			);
			more.type = "button";
			more.id = "topbar-more";
			more.dataset.testid = "toolbar-more";
			more.setAttribute("aria-expanded", String(app.toolbarMoreOpen));
			more.addEventListener("click", () => {
				app.toolbarMoreOpen = !app.toolbarMoreOpen;
				renderJoinedView();
			});
			right.append(more);
			if (app.toolbarMoreOpen) {
				moreMenu = el("div", "toolbar-more-menu");
				moreMenu.id = "toolbar-more-menu";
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
			const controlsButton = el(
				"button",
				"topbar-button",
				"Storytelling controls",
			);
			controlsButton.type = "button";
			controlsButton.id = "topbar-storytelling-controls";
			controlsButton.dataset.testid = "storytelling-controls";
			controlsButton.addEventListener("click", () => {
				app.storytellingControlsOpen = !app.storytellingControlsOpen;
				if (phoneStoryteller) app.toolbarMoreOpen = false;
				renderJoinedView();
			});
			actionTarget.append(controlsButton);
			if (gameStarted) {
				const revealButton = el(
					"button",
					"topbar-button",
					"Reveal grimoire",
				);
				revealButton.type = "button";
				revealButton.id = "topbar-reveal";
				revealButton.dataset.testid = "reveal-grimoire";
				revealButton.addEventListener("click", () => {
					if (app.current?.state.gameStarted !== true) return;
					const reveal = app.current?.state.reveal;
					if (reveal?.phase === "countdown") {
						sendCommand("reveal.cancel", {});
					} else if (!reveal) {
						sendCommand("reveal.start", {});
					}
				});
				actionTarget.append(revealButton);
			} else if (state.distributed === true) {
				const finishButton = el("button", "topbar-button", "Finish");
				finishButton.type = "button";
				finishButton.id = "topbar-finish";
				finishButton.dataset.testid = "finish-setup";
				finishButton.addEventListener("click", () => {
					app.setupStep = null;
					renderJoinedView();
				});
				actionTarget.append(finishButton);
			}
			if (!phoneStoryteller && phase === "night") {
				const dawn = el("button", "topbar-button", "Dawn");
				dawn.type = "button";
				dawn.id = "topbar-dawn";
				dawn.dataset.testid = "dawn-button";
				dawn.addEventListener("click", () => {
					sendCommand("phase.set", { phase: "day" });
				});
				actionTarget.append(dawn);
			}
			const undo = el("button", "topbar-button", "Undo last action");
			undo.type = "button";
			undo.id = "topbar-undo";
			undo.dataset.testid = "undo-button";
			undo.addEventListener("click", () => void requestUndo());
			actionTarget.append(undo);
			const remove = el("button", "topbar-button", "Remove seat");
			remove.type = "button";
			remove.id = "topbar-remove-seat";
			remove.dataset.action = "remove-seat";
			remove.disabled = state.seatCount <= 5;
			remove.addEventListener("click", () => void seatAction("seat.remove"));
			const add = el("button", "topbar-button", "Add seat");
			add.type = "button";
			add.id = "topbar-add-seat";
			add.dataset.action = "add-seat";
			add.disabled = state.seatCount >= 20;
			add.addEventListener("click", () => void seatAction("seat.add"));
			actionTarget.append(remove, add);
			if (state.nomination?.locked) {
				const control = el("div", "vote-speed-control");
				control.id = "vote-speed-control";
				const step = Math.round((state.votingSpeed ?? 1) * 4);
				const down = el("button", "topbar-button vote-speed-button", "−");
				down.type = "button";
				down.id = "vote-speed-down";
				down.dataset.testid = "vote-speed-down";
				down.setAttribute("aria-label", "Slower voting speed");
				down.disabled = step <= 1;
				down.addEventListener("click", () => {
					const currentStep = Math.round(
						(app.current?.state.votingSpeed ?? 1) * 4,
					);
					sendCommand("nomination.speed", {
						seconds: Math.max(1, currentStep - 1) / 4,
					});
				});
				const value = el(
					"span",
					"vote-speed-label",
					`Voting speed ${String(Number((step / 4).toFixed(2)))} s`,
				);
				value.dataset.testid = "vote-speed";
				value.id = "vote-speed";
				const up = el("button", "topbar-button vote-speed-button", "+");
				up.type = "button";
				up.id = "vote-speed-up";
				up.dataset.testid = "vote-speed-up";
				up.setAttribute("aria-label", "Faster voting speed");
				up.disabled = step >= 240;
				up.addEventListener("click", () => {
					const currentStep = Math.round(
						(app.current?.state.votingSpeed ?? 1) * 4,
					);
					sendCommand("nomination.speed", {
						seconds: Math.min(240, currentStep + 1) / 4,
					});
				});
				control.append(down, value, up);
				actionTarget.append(control);
			}
			const gameResult = el("button", "topbar-button", "Game result");
			gameResult.type = "button";
			gameResult.id = "topbar-game-result";
			gameResult.dataset.testid = "game-result-button";
			gameResult.addEventListener("click", () => {
				if (!app.current?.state.reveal) return;
				app.victoryPanelOpen = !app.victoryPanelOpen;
				app.newGameDialogOpen = false;
				renderJoinedView();
			});
			actionTarget.append(gameResult);
			if (state.resultShown === true) {
				const newGame = el("button", "topbar-button", "New game");
				newGame.type = "button";
				newGame.id = "topbar-new-game";
				newGame.dataset.testid = "new-game-button";
				newGame.addEventListener("click", () => {
					app.newGameDialogOpen = !app.newGameDialogOpen;
					app.victoryPanelOpen = false;
					renderJoinedView();
				});
				actionTarget.append(newGame);
			}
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
		copy.id = "topbar-copy-link";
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
		users.id = "topbar-users";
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
	return topbar;
}

function isBetweenGames(state: PublicTableState): boolean {
	const phase = state.phase ?? "day";
	return (
		state.resultShown === true ||
		(state.gameStarted !== true &&
			state.distributed !== true &&
			phase === "day")
	);
}

export function renderStorytellingControlsMenu(
	state: PublicTableState,
	pointing: PointingView | undefined,
): HTMLElement {
	const menu = el("div", "toolbar-more-menu storytelling-controls-menu");
	menu.id = "storytelling-controls-menu";
	menu.dataset.testid = "storytelling-controls-menu";
	const item = (
		label: string,
		testid: string,
		onClick: () => void,
		disabled = false,
		className = "topbar-button",
	): HTMLButtonElement => {
		const button = el("button", className, label);
		button.type = "button";
		button.id = `storytelling-controls-${testid}`;
		button.dataset.testid = testid;
		button.disabled = disabled;
		if (!disabled) button.addEventListener("click", onClick);
		return button;
	};
	menu.append(
		item(
			"Clear game",
			"clear-game",
			() => {
				app.storytellingControlsOpen = false;
				app.clearGameDialogOpen = true;
				renderJoinedView();
			},
			false,
			"topbar-button danger",
		),
	);
	if (!pointing) {
		menu.append(
			item("Pointing", "toolbar-pointing", () => {
				app.storytellingControlsOpen = false;
				sendCommand("pointing.open", {});
				renderJoinedView();
			}),
		);
	}
	const betweenGames = isBetweenGames(state);
	if (betweenGames) {
		menu.append(
			item("Assign roles", "assign-roles", () => {
				app.storytellingControlsOpen = false;
				app.setupStep = "characters";
				renderJoinedView();
			}),
		);
	}
	menu.append(
		item(
			"Shuffle seats",
			"shuffle-seats",
			() => {
				app.storytellingControlsOpen = false;
				sendCommand("seat.shuffle", {});
				renderJoinedView();
			},
			!betweenGames,
		),
	);
	return menu;
}
