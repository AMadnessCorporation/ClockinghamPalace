import { BOARD_THEME, boardPhaseForState } from "./board-theme.js";
import type { CommsSnapshot } from "./comms/index.js";
import { el } from "./dom.js";
import { renderPointingCenter } from "./nominations.js";
import { renderJoinedView } from "./render-bus.js";
import { renderRevealPanel, renderVictoryBanner } from "./reveal-victory.js";
import { renderSeatElements } from "./seats.js";
import { initials } from "./shared.js";
import { app } from "./state.js";
import { openTextThread } from "./text.js";
import { createTile, mutedMarker, participantSpeaking } from "./tiles.js";
import type {
	PointingView,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function renderBoard(
	state: PublicTableState,
	me: PublicParticipant,
	pointing: PointingView | undefined,
	audioSnapshot: CommsSnapshot | undefined,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): {
	board: HTMLElement;
	seatElements: HTMLElement[];
	storytellerTiles: Map<string, HTMLElement>;
} {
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
		const stTile = createTile("div", "storyteller-tile", {
			speaking: participantSpeaking(
				st,
				me,
				selfSpeaking,
				speakingPeerIds,
			),
		});
		const square = el("div", "storyteller-square", initials(st.name));
		const name = el("div", "storyteller-name", st.name);
		const role = el("div", "storyteller-role", "Storyteller");
		stTile.append(square, name, role);
		if (st.muted === true) stTile.append(mutedMarker());
		if (me.role === "player") {
			stTile.classList.add("clickable");
			stTile.addEventListener("click", (event) => {
				event.stopPropagation();
				app.seatMenuSeat = null;
				app.storytellerMenuName =
					app.storytellerMenuName === st.name ? null : st.name;
				renderJoinedView();
			});
			if (app.chatIconsOpen) {
				const envelope = el(
					"button",
					"seat-chat-icon whisper-envelope",
					"Whisper",
				);
				envelope.type = "button";
				envelope.dataset.testid = "whisper-envelope";
				envelope.setAttribute("aria-label", "Whisper");
				envelope.addEventListener("click", (event) => {
					event.stopPropagation();
					event.preventDefault();
					app.chatIconsOpen = false;
					openTextThread(st.name);
				});
				stTile.append(envelope);
			}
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
	const seatElements = renderSeatElements(
		board,
		state,
		me,
		pointing,
		audioSnapshot,
		selfSpeaking,
		speakingPeerIds,
	);
	return { board, seatElements, storytellerTiles };
}

export function layoutSeats(board: HTMLElement, seats: HTMLElement[]): void {
	const width = board.clientWidth;
	const height = board.clientHeight;
	const n = seats.length;
	const ellipse = board.querySelector<HTMLElement>(".ellipse");
	if (!width || !height || n === 0) return;

	const phone = window.innerWidth <= 768;
	const dense = n >= 14;
	const tile = phone
		? n <= 5
			? 60
			: n <= 7
				? 56
				: n <= 12
					? 52
					: 45
		: n <= 5
			? 96
			: n <= 7
				? 88
				: n <= 12
					? 76
					: n <= 16
						? 68
						: 64;
	const half = tile / 2;
	const gapX = phone ? 0.5 : 12;
	const verticalMargin = dense ? 38 : 52;
	const maxRx = Math.max(40, width / 2 - half - gapX);
	const maxRy = Math.max(40, height / 2 - half - verticalMargin);
	const cx = width / 2;
	const cy = height / 2;
	let rx: number;
	let ry: number;
	if (phone) {
		rx = maxRx;
		ry = rx;
		const seatBoxesOverlap = (candidateRy: number) => {
			const centers = seats.map((_, index) => {
				const angle = (index / n) * Math.PI * 2;
				return {
					x: rx * Math.sin(angle),
					y: -candidateRy * Math.cos(angle),
				};
			});
			for (let i = 0; i < centers.length; i += 1) {
				for (let j = i + 1; j < centers.length; j += 1) {
					const overlapX =
						tile - Math.abs(centers[i].x - centers[j].x);
					const overlapY =
						tile - Math.abs(centers[i].y - centers[j].y);
					if (overlapX > 0.4 && overlapY > 0.4) return true;
				}
			}
			return false;
		};
		if (seatBoxesOverlap(ry)) {
			let lo = rx;
			let hi = rx * 1.25;
			if (!seatBoxesOverlap(hi)) {
				for (let step = 0; step < 16; step += 1) {
					const mid = (lo + hi) / 2;
					if (seatBoxesOverlap(mid)) lo = mid;
					else hi = mid;
				}
			}
			ry = hi;
		}
	} else {
		rx = maxRx;
		ry = Math.min(maxRy, height * 0.42);
	}
	if (ellipse) {
		ellipse.style.width = `${rx * 2}px`;
		ellipse.style.height = `${ry * 2}px`;
		ellipse.style.left = `${cx}px`;
		ellipse.style.top = `${cy}px`;
	}

	seats.forEach((seat, index) => {
		const angle = (index / n) * Math.PI * 2;
		const x = cx + rx * Math.sin(angle);
		const y = cy - ry * Math.cos(angle);
		seat.style.width = `${tile}px`;
		seat.style.height = `${tile}px`;
		seat.style.transform = `translate(${x - half}px, ${y - half}px)`;
		seat.dataset.half = y < cy ? "top" : "bottom";
		const dx = cx - x;
		const dy = cy - y;
		const dist = Math.hypot(dx, dy) || 1;
		const tokens = seat.querySelectorAll<HTMLElement>(".seat-token");
		const tokenSize =
			tokens.length > 1
				? phone
					? 0.44
					: 0.54
				: phone
					? n <= 5
						? 0.82
						: n <= 12
							? 0.8
							: 0.9
					: 0.8;
		const tokenOffset =
			tokens.length > 1 ? (phone ? 0.5 : 0.38) : phone ? 0.9 : 0.6;
		const baseFont = phone ? (n <= 5 ? 9 : 8) : n <= 5 ? 10 : n <= 12 ? 9 : 8;
		tokens.forEach((token, tokenIndex) => {
			const tokenPixels = tile * tokenSize;
			token.style.width = `${tokenPixels}px`;
			token.style.height = `${tokenPixels}px`;
			const label = token.querySelector<HTMLElement>(".seat-character");
			if (label) {
				const longest = Math.max(
					1,
					...(label.textContent ?? "")
						.trim()
						.split(/\s+/)
						.map((word) => word.length),
				);
				// Shrinks long single words just enough to stay on one line inside the token.
				const fit = (tokenPixels - 4) / (longest * 0.5);
				label.style.fontSize = `${Math.min(baseFont, fit)}px`;
			}
			if (tokens.length > 1) {
				const side = tokenIndex === 0 ? -1 : 1;
				const perp = side * (phone ? 0.22 : 0.28);
				const tx =
					(dx / dist) * tile * tokenOffset -
					(dy / dist) * tile * perp;
				const ty =
					(dy / dist) * tile * tokenOffset +
					(dx / dist) * tile * perp;
				token.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			} else {
				token.style.transform = `translate(-50%, -50%) translate(${(dx / dist) * tile * tokenOffset}px, ${(dy / dist) * tile * tokenOffset}px)`;
			}
		});
		const remindersBox = seat.querySelector<HTMLElement>(".seat-reminders");
		if (remindersBox) {
			const ux = dx / dist;
			const uy = dy / dist;
			const hasToken = tokens.length > 0;
			const stackOffset = phone
				? tile * (hasToken ? 1.55 : 1.22)
				: tile * (hasToken ? 1.4 : 1.05);
			remindersBox.style.transform = `translate(-50%, -50%) translate(${ux * stackOffset}px, ${uy * stackOffset}px)`;
			const controls =
				remindersBox.querySelector<HTMLElement>(".reminder-controls");
			if (controls) {
				if (hasToken) {
					const controlOffset = phone
						? -(stackOffset + tile * 0.3)
						: tile * 0.3;
					if (phone) {
						controls.style.flexDirection =
							Math.abs(dx) > Math.abs(dy) ? "column" : "row";
					}
					controls.style.transform = `translate(${ux * controlOffset}px, ${uy * controlOffset}px)`;
				} else {
					controls.style.flexDirection = "";
					controls.style.transform = "";
				}
			}
			const chips = seat.querySelectorAll<HTMLElement>(
				".reminder-stack .reminder-chip",
			);
			const perpX = -uy;
			const perpY = ux;
			chips.forEach((chip, index) => {
				const extra = hasToken
					? (phone ? 26 : tile * 0.3 + 36) +
						index * (phone ? 16 : 27)
					: (phone ? 26 : 16) + index * (phone ? 16 : 27);
				const spread =
					(index - (chips.length - 1) / 2) * (phone ? 16 : 27);
				const tx = ux * extra + perpX * spread;
				const ty = uy * extra + perpY * spread;
				chip.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			});
		}
	});
}
