import { BOARD_THEME, boardPhaseForState } from "./board-theme.js";
import type { CommsSnapshot } from "./comms/index.js";
import { el } from "./dom.js";
import { layoutVoteClock, renderPointingCenter } from "./nominations.js";
import { closeOverlay, openOverlay, overlay } from "./overlays.js";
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
	board.id = "board";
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
		layer.id = `board-layer-${layerPhase}`;
		layer.dataset.testid = `board-layer-${layerPhase}`;
		layer.style.background = BOARD_THEME[layerPhase].background;
		const active = layerPhase === boardPhase;
		layer.style.opacity = active ? "1" : "0";
		board.append(layer);
		if (fadeBoard) {
			const liveLayer = document.querySelector<HTMLElement>(
				`#board-layer-${layerPhase}`,
			);
			(liveLayer ?? layer).animate(
				[
					{ opacity: active ? "0" : "1" },
					{ opacity: active ? "1" : "0" },
				],
				{ duration: 1000, easing: "ease-in-out" },
			);
		}
	}
	if (me.role === "player" && overlay("player-grimoire-copy") !== null)
		board.hidden = true;
	if (state.victory) board.append(renderVictoryBanner(state.victory, me.role));

	const storytellers = state.participants.filter(
		(p) => p.role === "storyteller",
	);
	const stRow = el("div", "storyteller-row");
	stRow.id = "storyteller-row";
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
		stTile.id = `storyteller-tile-${encodeURIComponent(st.name)}`;
		const square = el("div", "storyteller-square", initials(st.name));
		const name = el("div", "storyteller-name", st.name);
		const role = el("div", "storyteller-role", "Storyteller");
		stTile.append(square, name, role);
		if (st.muted === true) stTile.append(mutedMarker());
		if (st.disconnected === true) {
			const icon = el("span", "disconnected-icon", "!");
			icon.dataset.testid = "disconnected-icon";
			icon.setAttribute("aria-label", "Disconnected");
			icon.title = "Disconnected";
			stTile.append(icon);
		}
		if (
			me.role === "player" ||
			(me.role === "storyteller" && st.name !== me.name)
		) {
			stTile.classList.add("clickable");
			stTile.addEventListener("click", (event) => {
				event.stopPropagation();
				if (overlay("storyteller-menu") === st.name) {
					closeOverlay("storyteller-menu");
				} else {
					openOverlay("storyteller-menu", st.name);
				}
				renderJoinedView();
			});
			if (me.role === "player" && app.chatIconsOpen) {
				const envelope = el(
					"button",
					"seat-chat-icon whisper-envelope",
					"Whisper",
				);
				envelope.type = "button";
				envelope.id = `storyteller-whisper-envelope-${encodeURIComponent(st.name)}`;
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
	ellipse.id = "board-ellipse";
	board.append(ellipse);

	if (!state.nomination?.locked && !pointing) {
		const prompt = el("div", "center-prompt");
		prompt.id = "center-prompt";
		if (me.role !== "storyteller" && me.seatNumber === null && state.gameStarted !== true) {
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
	layoutVoteClock(board, rx, ry, n);

	type SeatGeometry = {
		seat: HTMLElement;
		x: number;
		y: number;
		dx: number;
		dy: number;
		dist: number;
		tokens: NodeListOf<HTMLElement>;
	};
	const geometries: SeatGeometry[] = [];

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
		geometries.push({ seat, x, y, dx, dy, dist, tokens });
	});

	if (!phone) {
		layoutDesktopReminders(board, geometries, width, height, cx, cy);
		return;
	}

	geometries.forEach(({ seat, dx, dy, dist, tokens }) => {
		const remindersBox = seat.querySelector<HTMLElement>(".seat-reminders");
		if (!remindersBox) return;
		const ux = dx / dist;
		const uy = dy / dist;
		const hasToken = tokens.length > 0;
		const stackOffset = tile * (hasToken ? 1.55 : 1.22);
		remindersBox.style.transform = `translate(-50%, -50%) translate(${ux * stackOffset}px, ${uy * stackOffset}px)`;
		const controls =
			remindersBox.querySelector<HTMLElement>(".reminder-controls");
		if (controls) {
			if (hasToken) {
				const controlOffset = -(stackOffset + tile * 0.3);
				controls.style.flexDirection =
					Math.abs(dx) > Math.abs(dy) ? "column" : "row";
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
			const extra = 26 + index * 16;
			const spread = (index - (chips.length - 1) / 2) * 16;
			const tx = ux * extra + perpX * spread;
			const ty = uy * extra + perpY * spread;
			chip.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
		});
	});
}

type LayoutBox = { x: number; y: number; w: number; h: number };

function layoutDesktopReminders(
	board: HTMLElement,
	geometries: Array<{
		seat: HTMLElement;
		x: number;
		y: number;
		dx: number;
		dy: number;
		dist: number;
		tokens: NodeListOf<HTMLElement>;
	}>,
	width: number,
	height: number,
	cx: number,
	cy: number,
): void {
	const boardRect = board.getBoundingClientRect();
	const placed: LayoutBox[] = [];
	type SeatData = {
		seat: HTMLElement;
		remindersBox: HTMLElement;
		tokenRect: LayoutBox | null;
		tokenCenter: { x: number; y: number };
		u: { x: number; y: number };
		p: { x: number; y: number };
		tokenSupport: number;
		parentOrigin: { x: number; y: number };
	};
	const seatData: SeatData[] = [];
	for (const geometry of geometries) {
		const token = geometry.seat.querySelector<HTMLElement>(
			'[data-testid="token-official"]',
		);
		let tokenRect: LayoutBox | null = null;
		if (token) {
			const r = token.getBoundingClientRect();
			tokenRect = {
				x: r.left - boardRect.left,
				y: r.top - boardRect.top,
				w: r.width,
				h: r.height,
			};
			placed.push(tokenRect);
		}
		const seatRect = geometry.seat.getBoundingClientRect();
		const tileRect: LayoutBox = {
			x: seatRect.left - boardRect.left,
			y: seatRect.top - boardRect.top,
			w: seatRect.width,
			h: seatRect.height,
		};
		// Without a character token the line starts past the seat tile instead.
		const anchorRect = tokenRect ?? tileRect;
		const tokenCenter = {
			x: anchorRect.x + anchorRect.w / 2,
			y: anchorRect.y + anchorRect.h / 2,
		};
		let dx = cx - tokenCenter.x;
		let dy = cy - tokenCenter.y;
		let len = Math.hypot(dx, dy);
		if (!len) {
			dx = geometry.dx;
			dy = geometry.dy;
			len = geometry.dist;
		}
		const u = { x: dx / len, y: dy / len };
		const p = { x: -u.y, y: u.x };
		const tokenSupport =
			Math.abs(u.x) * (anchorRect.w / 2) +
			Math.abs(u.y) * (anchorRect.h / 2);
		const remindersBox = geometry.seat.querySelector<HTMLElement>(
			".seat-reminders",
		);
		if (!remindersBox) continue;
		const parentOrigin = {
			x: tokenCenter.x + u.x * (tokenSupport + 8),
			y: tokenCenter.y + u.y * (tokenSupport + 8),
		};
		const ox = parentOrigin.x - geometry.x;
		const oy = parentOrigin.y - geometry.y;
		remindersBox.style.transform = `translate(-50%, -50%) translate(${ox}px, ${oy}px)`;
		seatData.push({
			seat: geometry.seat,
			remindersBox,
			tokenRect,
			tokenCenter,
			u,
			p,
			tokenSupport,
			parentOrigin,
		});
	}

	const collides = (rect: LayoutBox): boolean => {
		const pad = 1;
		if (
			rect.x < 1 ||
			rect.y < 1 ||
			rect.x + rect.w > width - 1 ||
			rect.y + rect.h > height - 1
		) {
			return true;
		}
		for (const other of placed) {
			if (
				rect.x < other.x + other.w + pad &&
				rect.x + rect.w + pad > other.x &&
				rect.y < other.y + other.h + pad &&
				rect.y + rect.h + pad > other.y
			) {
				return true;
			}
		}
		return false;
	};

	const seatCount = seatData.length;
	for (const data of seatData) {
		const chips = Array.from(
			data.seat.querySelectorAll<HTMLElement>(
				".reminder-stack .reminder-chip",
			),
		);
		const charDiameter = data.tokenRect
			? Math.min(data.tokenRect.w, data.tokenRect.h)
			: 0;
		let factor =
			seatCount <= 5
				? 0.5
				: seatCount <= 12
					? 0.46
					: seatCount <= 16
						? 0.44
						: 0.42;
		if (chips.length > 4) factor *= 0.85;
		const tokenDiameter = Math.max(16, charDiameter * factor);
		for (const chip of chips) {
			const initialsEl = chip.querySelector<HTMLElement>(
				'[data-testid="reminder-source-initials"]',
			);
			if (!initialsEl) continue;
			initialsEl.style.width = `${tokenDiameter}px`;
			initialsEl.style.height = `${tokenDiameter}px`;
			initialsEl.style.fontSize = `${Math.max(7, Math.min(12, tokenDiameter * 0.36))}px`;
		}
		type Item = {
			el: HTMLElement;
			w: number;
			h: number;
			isControls?: boolean;
		};
		const items: Item[] = chips.map((el) => ({
			el,
			w: Math.max(1, el.offsetWidth),
			h: Math.max(1, el.offsetHeight),
		}));
		const controls =
			data.remindersBox.querySelector<HTMLElement>(".reminder-controls");
		if (controls) {
			items.push({
				el: controls,
				w: Math.max(1, controls.offsetWidth),
				h: Math.max(1, controls.offsetHeight),
				isControls: true,
			});
		}
		const addButton = controls?.querySelector<HTMLElement>(".reminder-add");
		const controlsAddInset =
			controls && addButton
				? Math.max(
						0,
						(Math.max(1, controls.offsetWidth) -
							Math.max(1, addButton.offsetWidth)) /
							2,
					)
				: 0;
		const maxFullPerp = items.reduce(
			(max, item) =>
				Math.max(
					max,
					Math.abs(data.p.x) * item.w + Math.abs(data.p.y) * item.h,
				),
			0,
		);
		const laneStep = maxFullPerp + 4;
		const tokenDist = Math.hypot(
			cx - data.tokenCenter.x,
			cy - data.tokenCenter.y,
		);
		const maxT = Math.max(20, tokenDist - 70);
		const halfAlong = (item: Item): number =>
			Math.abs(data.u.x) * (item.w / 2) +
			Math.abs(data.u.y) * (item.h / 2);
		// Places the item at the first free spot from t up to limit; null if none.
		const placeFrom = (
			item: Item,
			from: number,
			limit: number,
			laneOffset: number,
		): number | null => {
			for (let t = from; t <= limit; t += 2) {
				const px =
					data.tokenCenter.x +
					data.u.x * t +
					data.p.x * laneOffset;
				const py =
					data.tokenCenter.y +
					data.u.y * t +
					data.p.y * laneOffset;
				const rect = {
					x: px - item.w / 2,
					y: py - item.h / 2,
					w: item.w,
					h: item.h,
				};
				if (collides(rect)) continue;
				const tx = px - data.parentOrigin.x;
				const ty = py - data.parentOrigin.y;
				item.el.style.transform =
					`translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
				placed.push(rect);
				return t;
			}
			return null;
		};
		const laneOffsetFor = (laneIndex: number): number => {
			if (laneIndex === 0) return 0;
			const magnitude = Math.ceil(laneIndex / 2) * laneStep;
			return (laneIndex % 2 === 1 ? 1 : -1) * magnitude;
		};
		let firstRowEnd = data.tokenSupport + 5;
		let lastChipT: number | null = null;
		let farthestChipT = 0;
		const placeInLanes = (list: Item[]): void => {
			let itemIndex = 0;
			for (let pass = 0; pass < 2 && itemIndex < list.length; pass += 1) {
				const limit = pass === 0 ? maxT : tokenDist - 8;
				const maxLanes = pass === 0 ? 6 : 14;
				for (
					let laneIndex = 0;
					laneIndex < maxLanes && itemIndex < list.length;
					laneIndex += 1
				) {
					const laneOffset = laneOffsetFor(laneIndex);
					let cursor = data.tokenSupport + 5;
					while (itemIndex < list.length) {
						const item = list[itemIndex];
						const hu = halfAlong(item);
						// The add slot ends the line: keep it past the last reminder,
						// allowing for the part of the add button offset along the line.
						const controlsMinT =
							item.isControls && lastChipT !== null
								? lastChipT +
									2 +
									controlsAddInset * Math.max(0, data.u.x)
								: 0;
						const t = placeFrom(
							item,
							Math.max(
								cursor + hu,
								data.tokenSupport + 5 + hu,
								controlsMinT,
							),
							limit,
							laneOffset,
						);
						if (t === null) break;
						cursor = t + hu + 4;
						if (laneIndex === 0) firstRowEnd = cursor;
						if (!item.isControls) {
							lastChipT = t;
							farthestChipT = Math.max(farthestChipT, t);
						}
						itemIndex += 1;
					}
				}
			}
		};
		const addSlot = items.find((item) => item.isControls);
		placeInLanes(items.filter((item) => !item.isControls));
		if (addSlot) {
			// The add slot ends the first row, past every reminder even when that
			// row is full; a taken spot falls back to the lanes below.
			const t = Math.max(
				firstRowEnd + halfAlong(addSlot),
				farthestChipT + 2 + controlsAddInset * Math.max(0, data.u.x),
			);
			if (placeFrom(addSlot, t, Math.max(t, maxT), 0) === null) {
				placeInLanes([addSlot]);
			}
		}
	}
}
