import { requestUndo } from "./board-menus.js";
import { seatAction, sendCommand } from "./commands.js";
import { requestLatencyPing } from "./connection.js";
import { el, isPhoneViewport } from "./dom.js";
import {
	closeOverlay,
	isOpen,
	openOverlay,
	overlayCloseButton,
	toggleOverlay,
} from "./overlays.js";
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
	// Everything after the title, from left to right.
	const items: HTMLElement[] = [];
	if (!phoneStoryteller) {
		const seated = seatedCount(state);
		const count = el(
			"span",
			"seat-count",
			`${seated} seated · ${state.seatCount - seated} seats open`,
		);
		count.id = "topbar-seat-count";
		items.push(count);
	}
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
			more.setAttribute("aria-expanded", String(isOpen("toolbar-more")));
			more.addEventListener("click", () => {
				toggleOverlay("toolbar-more");
				renderJoinedView();
			});
			right.append(more);
			if (isOpen("toolbar-more")) {
				moreMenu = el("div", "toolbar-more-menu");
				moreMenu.id = "toolbar-more-menu";
				moreMenu.dataset.testid = "toolbar-more-menu";
				if (isPhoneViewport()) {
					moreMenu.append(overlayCloseButton("toolbar-more", "More menu"));
				}
				moreMenu.addEventListener("click", (event) => {
					if (
						!(event.target instanceof Element) ||
						!event.target.closest("button") ||
						!isOpen("toolbar-more")
					) {
						return;
					}
					closeOverlay("toolbar-more");
					renderJoinedView();
				});
			}
		}
		if (!phoneStoryteller || isOpen("toolbar-more")) {
			const controlsButton = el(
				"button",
				"topbar-button",
				"Storytelling controls",
			);
			controlsButton.type = "button";
			controlsButton.id = "topbar-storytelling-controls";
			controlsButton.dataset.testid = "storytelling-controls";
			controlsButton.addEventListener("click", () => {
				toggleOverlay("storytelling-controls");
				renderJoinedView();
			});
			items.push(controlsButton);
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
				items.push(revealButton);
			}
			if (!phoneStoryteller && (phase === "night" || phase === "day")) {
				const isNight = phase === "night";
				const phaseButton = el(
					"button",
					"topbar-button",
					isNight ? "Dawn" : "Night",
				);
				phaseButton.type = "button";
				phaseButton.id = isNight ? "topbar-dawn" : "topbar-night";
				phaseButton.dataset.testid = isNight ? "dawn-button" : "night-button";
				phaseButton.addEventListener("click", () => {
					sendCommand("phase.set", { phase: isNight ? "day" : "night" });
				});
				items.push(phaseButton);
			}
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
			items.push(remove, add);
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
				items.push(control);
			}
			const gameResult = el("button", "topbar-button", "Game result");
			gameResult.type = "button";
			gameResult.id = "topbar-game-result";
			gameResult.dataset.testid = "game-result-button";
			gameResult.addEventListener("click", () => {
				if (!app.current?.state.reveal) return;
				toggleOverlay("game-result");
				renderJoinedView();
			});
			items.push(gameResult);
			if (state.resultShown === true) {
				const newGame = el("button", "topbar-button", "New game");
				newGame.type = "button";
				newGame.id = "topbar-new-game";
				newGame.dataset.testid = "new-game-button";
				newGame.addEventListener("click", () => {
					toggleOverlay("new-game-dialog");
					renderJoinedView();
				});
				items.push(newGame);
			}
		}
	}
	if (
		(me.role === "storyteller" || state.joinUrl) &&
		(!phoneStoryteller || isOpen("toolbar-more"))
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
		items.push(copy);
	}
	if (!phoneStoryteller || isOpen("toolbar-more")) {
		const users = el("button", "topbar-button", "Users");
		users.type = "button";
		users.id = "topbar-users";
		users.dataset.testid = "open-users";
		users.addEventListener("click", () => {
			openOverlay("users");
			requestLatencyPing();
			renderJoinedView();
		});
		items.push(users);
	}
	app.topbarItems = items.map((item) => item.id);
	(moreMenu ?? right).append(...items);
	if (moreMenu) right.append(moreMenu);
	if (!phoneStoryteller) {
		// Buttons that do not fit beside the title wait in the More menu; fitTopbar decides which.
		const inMenu = items.filter((item) => app.topbarMenu.includes(item.id));
		if (inMenu.length > 0) {
			const more = el("button", "topbar-button", "More");
			more.type = "button";
			more.id = "topbar-overflow";
			more.dataset.testid = "topbar-overflow";
			more.setAttribute("aria-expanded", String(isOpen("topbar-overflow")));
			more.addEventListener("click", () => {
				toggleOverlay("topbar-overflow");
				renderJoinedView();
			});
			right.append(more);
			const menu = el("div", "toolbar-more-menu");
			menu.id = "topbar-overflow-menu";
			menu.dataset.testid = "topbar-overflow-menu";
			menu.hidden = !isOpen("topbar-overflow");
			menu.addEventListener("click", (event) => {
				if (
					!(event.target instanceof Element) ||
					!event.target.closest("button") ||
					!isOpen("topbar-overflow")
				) {
					return;
				}
				closeOverlay("topbar-overflow");
				renderJoinedView();
			});
			menu.append(...inMenu);
			topbar.append(menu);
		}
	}
	topbar.append(right);
	return topbar;
}

// The width each button had in the bar, by id, so a button waiting in the More menu can be placed back.
const barWidths = new Map<string, number>();
// Buttons used during play and at the table stay in the bar longest, then the
// ones used around a game; the seat count and Add and Remove seat move into
// the More menu first.
const KEEP_PLAY = [
	"topbar-storytelling-controls",
	"topbar-reveal",
	"topbar-dawn",
	"vote-speed-control",
	"topbar-copy-link",
	"topbar-users",
];
const KEEP_AROUND_GAME = ["topbar-game-result", "topbar-new-game"];

function keepRank(id: string): number {
	if (KEEP_PLAY.includes(id)) return 2;
	return KEEP_AROUND_GAME.includes(id) ? 1 : 0;
}

// Moves top bar buttons that do not fit beside the title into the More menu and back. Returns true when the bar must be drawn again.
export function fitTopbar(): boolean {
	const topbar = document.querySelector<HTMLElement>("#topbar");
	const title = topbar?.querySelector<HTMLElement>(".title-group");
	const right = topbar?.querySelector<HTMLElement>("#topbar-right");
	if (!topbar || !title || !right) return false;
	if (topbar.classList.contains("phone-storyteller")) return false;
	for (const item of right.children) {
		if (item instanceof HTMLElement) {
			barWidths.set(item.id, item.getBoundingClientRect().width);
		}
	}
	const ids = app.topbarItems;
	const widths = ids.map((id) => barWidths.get(id));
	if (
		app.topbarMenu.length > 0 &&
		(widths.some((width) => width === undefined) ||
			barWidths.get("topbar-overflow") === undefined)
	) {
		// A button has never been measured in the bar: draw them all there once.
		app.topbarMenu = [];
		return true;
	}
	const barStyle = getComputedStyle(topbar);
	const titleStyle = getComputedStyle(title);
	let titleWidth =
		(parseFloat(titleStyle.columnGap) || 0) * (title.children.length - 1);
	for (const child of title.children) {
		if (child instanceof HTMLElement) {
			titleWidth += Math.max(child.offsetWidth, child.scrollWidth);
		}
	}
	const available =
		topbar.clientWidth -
		(parseFloat(barStyle.paddingLeft) || 0) -
		(parseFloat(barStyle.paddingRight) || 0) -
		titleWidth -
		(parseFloat(barStyle.columnGap) || 0);
	const gap = parseFloat(getComputedStyle(right).columnGap) || 0;
	const total = ids.length;
	// The More button has not been drawn yet: assume nothing of it, and the next drawing measures it.
	const moreWidth = barWidths.get("topbar-overflow") ?? 0;
	const taken = new Set<number>();
	let width = 0;
	// The widest first to go, so the buttons that stay are the ones that fit.
	const candidates = ids
		.map((_, index) => index)
		.sort((a, b) => keepRank(ids[b]) - keepRank(ids[a]));
	for (const index of candidates) {
		// The More button takes a place while any button waits in the menu.
		const more = taken.size + 1 < total ? moreWidth + gap : 0;
		if (width + (widths[index] ?? 0) + gap + more <= available + 0.5) {
			taken.add(index);
			width += (widths[index] ?? 0) + gap;
		}
	}
	const menu = ids.filter((_, index) => !taken.has(index));
	if (menu.join("|") === app.topbarMenu.join("|")) return false;
	app.topbarMenu = menu;
	return true;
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
	if (isPhoneViewport()) {
		menu.append(
			overlayCloseButton("storytelling-controls", "storytelling controls"),
		);
	}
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
				openOverlay("clear-game-dialog");
				renderJoinedView();
			},
			false,
			"topbar-button danger",
		),
	);
	if (!pointing) {
		menu.append(
			item("Pointing", "toolbar-pointing", () => {
				closeOverlay("storytelling-controls");
				sendCommand("pointing.open", {});
				renderJoinedView();
			}),
		);
	}
	const betweenGames = isBetweenGames(state);
	if (betweenGames) {
		menu.append(
			item("Assign roles", "assign-roles", () => {
				openOverlay("setup", "characters");
				renderJoinedView();
			}),
		);
	}
	menu.append(
		item(
			"Shuffle seats",
			"shuffle-seats",
			() => {
				closeOverlay("storytelling-controls");
				sendCommand("seat.shuffle", {});
				renderJoinedView();
			},
			!betweenGames,
		),
		item("Undo last action", "undo-button", () => {
			closeOverlay("storytelling-controls");
			renderJoinedView();
			void requestUndo();
		}),
	);
	return menu;
}
