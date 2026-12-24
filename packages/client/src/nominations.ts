import { hasSpecial } from "@clockingham/palace-engine";
import { sendCommand } from "./commands.js";
import { unlockVoteAudio } from "./comms/vote-sound.js";
import { el } from "./dom.js";
import { closeOverlay } from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { seatPlayerName } from "./shared.js";
import { app } from "./state.js";
import type {
	NominationRequestView,
	PointingView,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function pointingFrozen(pointing: PointingView): boolean {
	const countdown = pointing.countdown;
	if (!countdown) return false;
	return countdown.status === "frozen" || Date.now() >= countdown.endsAt;
}

export function pointingAngle(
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

export function handleNominationSeatPick(seatNumber: number): boolean {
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

export function updatePointingCountdownDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="pointing-countdown-display"], [data-testid="nomination-countdown-display"]',
	)) {
		const endsAt = Number(display.dataset.endsAt);
		if (!Number.isFinite(endsAt)) continue;
		if (Date.now() >= endsAt) {
			if (display.dataset.testid === "nomination-countdown-display") {
				display.remove();
				continue;
			}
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

export function attachHandDrag(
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

export function renderPointingCenter(
	state: PublicTableState,
	pointing: PointingView,
): HTMLElement {
	const center = el("div", "pointing-center");
	center.id = "pointing-center";
	const frozen = pointingFrozen(pointing);
	if (pointing.countdown) {
		const display = el("div", "pointing-countdown-display");
		display.id = "pointing-countdown-display";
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
	selection.id = "pointing-current-selection";
	selection.dataset.testid = "pointing-current-selection";
	const hint = el(
		"p",
		"pointing-hint",
		"Click a token to point; change or withdraw until FREEZE.",
	);
	hint.id = "pointing-hint";
	center.append(selection, hint);
	return center;
}

export function renderPointingPanel(
	state: PublicTableState,
	pointing: PointingView,
): HTMLElement {
	const panel = el("section", "pointing-panel");
	panel.id = "pointing-panel";
	panel.dataset.testid = "pointing-panel";
	panel.dataset.movable = "pointing-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Pointing");
	const title = el("h2", "pointing-title", "Pointing");
	title.id = "pointing-title";
	title.dataset.movableHandle = "";
	panel.append(title);
	const button = (
		label: string,
		testid: string,
		onClick: () => void,
	): HTMLButtonElement => {
		const node = el("button", "pointing-button", label);
		node.type = "button";
		node.id = `pointing-${testid}`;
		node.dataset.testid = testid;
		node.addEventListener("click", onClick);
		return node;
	};
	const started = Boolean(pointing.countdown);
	if (!started) {
		const eligibility = el("div", "pointing-eligible");
		eligibility.id = "pointing-eligible";
		const pointingLabel = el("span", "pointing-label", "Eligible seats");
		pointingLabel.id = "pointing-label";
		eligibility.append(pointingLabel);
		const row = el("div", "pointing-eligible-row");
		row.id = "pointing-eligible-row";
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
			toggle.id = `pointing-eligible-${seatNumber}`;
			toggle.dataset.testid = "pointing-eligible-toggle";
			toggle.dataset.seat = String(seatNumber);
			toggle.setAttribute("aria-pressed", eligible ? "true" : "false");
			toggle.setAttribute(
				"aria-label",
				`Seat ${seatNumber} ${eligible ? "eligible" : "not eligible"}`,
			);
			toggle.addEventListener("click", () => {
				const currentPointing = app.current?.state.pointing;
				if (!currentPointing) return;
				const currentEligible =
					currentPointing.eligibleSeats.includes(seatNumber);
				const next = currentEligible
					? currentPointing.eligibleSeats.filter(
							(value) => value !== seatNumber,
						)
					: [...currentPointing.eligibleSeats, seatNumber].sort(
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
	actions.id = "pointing-actions";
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
		chosenLine.id = "pointing-chosen";
		chosenLine.dataset.testid = "pointing-chosen";
		panel.append(chosenLine);
	}
	return panel;
}

export function renderGhostVotesPanel(seatNumber: number): HTMLElement {
	const state = app.current?.state;
	const panel = el("section", "users-overlay ghost-votes-panel");
	panel.id = `ghost-votes-panel-${seatNumber}`;
	panel.dataset.testid = "ghost-votes-panel";
	panel.dataset.seat = String(seatNumber);
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Ghost votes");
	const header = el("div", "users-overlay-header");
	header.id = `ghost-votes-header-${seatNumber}`;
	const ghostTitle = el("h2", undefined, `Seat ${seatNumber} ghost votes`);
	ghostTitle.id = `ghost-votes-title-${seatNumber}`;
	header.append(ghostTitle);
	const closeButton = el("button", "users-close", "Close");
	closeButton.type = "button";
	closeButton.id = `ghost-votes-close-${seatNumber}`;
	closeButton.addEventListener("click", () => {
		closeOverlay("ghost-votes");
		renderJoinedView();
	});
	header.append(closeButton);
	panel.append(header);
	const closeAndSend = (payload: Record<string, unknown>) => {
		sendCommand("ghost-votes", payload);
		closeOverlay("ghost-votes");
		renderJoinedView();
	};
	const returnButton = el("button", "primary", "Return ghost vote");
	returnButton.type = "button";
	returnButton.id = `ghost-votes-return-${seatNumber}`;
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
	returnAll.id = `ghost-votes-return-all-${seatNumber}`;
	returnAll.dataset.testid = "ghost-votes-return-all";
	returnAll.addEventListener("click", () => {
		closeAndSend({ action: "return-all" });
	});
	const moveRow = el("div", "ghost-votes-move");
	moveRow.id = `ghost-votes-move-${seatNumber}`;
	const select = document.createElement("select");
	select.id = `ghost-votes-move-seat-${seatNumber}`;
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
	move.id = `ghost-votes-move-button-${seatNumber}`;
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

export function renderNominationsPanel(state: PublicTableState): HTMLElement {
	const panel = el("section", "users-overlay nominations-panel");
	panel.id = "nominations-panel";
	panel.dataset.testid = "nominations-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Today's nominations");
	const header = el("div", "users-overlay-header");
	header.id = "nominations-panel-header";
	const nominationsTitle = el("h2", undefined, "Today's nominations");
	nominationsTitle.id = "nominations-panel-title";
	header.append(nominationsTitle);
	const closeButton = el("button", "users-close", "Close");
	closeButton.type = "button";
	closeButton.id = "nominations-panel-close";
	closeButton.addEventListener("click", () => {
		closeOverlay("nominations-panel");
		renderJoinedView();
	});
	header.append(closeButton);
	panel.append(header);
	const entries = state.dayNominations ?? [];
	if (entries.length === 0) {
		const empty = el("div", "nominations-empty", "No nominations today.");
		empty.id = "nominations-empty";
		empty.dataset.testid = "nominations-empty";
		panel.append(empty);
		return panel;
	}
	const list = el("div", "nominations-list");
	list.id = "nominations-list";
	for (const [entryIndex, entry] of entries.entries()) {
		const row = el("div", "nominations-entry");
		row.id = `nominations-entry-${entryIndex}-${entry.nomineeSeat}-${entry.nominatorSeat}`;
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
		highest.id = "nominations-highest";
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

const SVG_NS = "http://www.w3.org/2000/svg";

let clockRx = 1;
let clockRy = 1;

export function clockHandAngle(
	seatNumber: number,
	seatCount: number,
	rx: number,
	ry: number,
): number {
	const a = ((seatNumber - 1) / seatCount) * Math.PI * 2;
	const degrees =
		(Math.atan2(rx * Math.sin(a), ry * Math.cos(a)) * 180) / Math.PI;
	return ((degrees % 360) + 360) % 360;
}

const pulsedSeats = new Set<number>();

export function prepareVoteLockPulses(
	nomination: PublicTableState["nomination"],
): void {
	if (!nomination?.locked) {
		pulsedSeats.clear();
		return;
	}
	const counted = Object.values(nomination.votes ?? {}).filter(
		(vote) => vote.counted,
	).length;
	if (counted === 0 && pulsedSeats.size > 0) pulsedSeats.clear();
}

export function consumeVoteLockPulse(seatNumber: number): boolean {
	if (pulsedSeats.has(seatNumber)) return false;
	pulsedSeats.add(seatNumber);
	return true;
}

function handPath(length: number): string {
	const shoulder = (length * 0.2).toFixed(2);
	const tip = length.toFixed(2);
	return `M 6 0 Q 8.6 0 9.4 ${shoulder} L 11 ${tip} L 1 ${tip} L 2.6 ${shoulder} Q 3.4 0 6 0 Z`;
}

// The hand's colour comes from the .clock-hand-short and .clock-hand-long rules.
function ensureHandSvg(hand: HTMLElement): void {
	if (hand.querySelector("svg")) return;
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 12 100");
	svg.setAttribute("width", "12");
	svg.setAttribute("height", "100");
	svg.setAttribute("preserveAspectRatio", "none");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("focusable", "false");
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", handPath(100));
	path.setAttribute("stroke-linecap", "round");
	path.setAttribute("stroke-linejoin", "round");
	svg.append(path);
	hand.append(svg);
}

function arcRadius(rx: number, ry: number): number {
	return (
		(3 * (rx + ry) -
			Math.sqrt((3 * rx + ry) * (rx + 3 * ry))) /
		2
	);
}

function progressArcPath(
	fraction: number,
	startAngle: number,
	rx: number,
	ry: number,
): string {
	const cx = 70;
	const cy = 70;
	const radius = arcRadius(rx, ry);
	const point = (angle: number): [number, number] => [
		cx + radius * Math.sin(angle),
		cy - radius * Math.cos(angle),
	];
	const [sx, sy] = point(startAngle);
	if (!Number.isFinite(fraction) || fraction <= 0) {
		return "";
	}
	if (fraction >= 1) {
		const [mx, my] = point(startAngle + Math.PI);
		return `M ${sx} ${sy} A ${radius} ${radius} 0 1 1 ${mx} ${my} A ${radius} ${radius} 0 1 1 ${sx} ${sy}`;
	}
	const [ex, ey] = point(startAngle + fraction * Math.PI * 2);
	const large = fraction > 0.5 ? 1 : 0;
	return `M ${sx} ${sy} A ${radius} ${radius} 0 ${large} 1 ${ex} ${ey}`;
}

function clockRingDistance(
	seatNumber: number,
	seatCount: number,
	rx: number,
	ry: number,
): number {
	const angle = ((seatNumber - 1) / seatCount) * Math.PI * 2;
	const sin = Math.sin(angle);
	const cos = Math.cos(angle);
	return 1 / Math.sqrt((sin / rx) ** 2 + (cos / ry) ** 2);
}

function clockHandLength(
	seatNumber: number,
	seatCount: number,
	rx: number,
	ry: number,
	kind: "short" | "long",
): number {
	const ringDistance = clockRingDistance(seatNumber, seatCount, rx, ry);
	if (!Number.isFinite(ringDistance)) return 0;
	return Math.max(1, ringDistance * (kind === "short" ? 0.55 : 0.85));
}

export function layoutVoteClock(
	board: HTMLElement,
	rx: number,
	ry: number,
	seatCount: number,
): void {
	if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
		return;
	}
	clockRx = rx;
	clockRy = ry;
	for (const kind of ["short", "long"] as const) {
		const hand = board.querySelector<HTMLElement>(
			`[data-testid="clock-hand-${kind}"]`,
		);
		if (!hand || hand.dataset.seat === undefined) continue;
		const seatNumber = Number(hand.dataset.seat);
		if (!Number.isFinite(seatNumber)) continue;
		const length = clockHandLength(seatNumber, seatCount, rx, ry, kind);
		if (length <= 0) continue;
		const aimed = clockHandAngle(seatNumber, seatCount, rx, ry);
		hand.style.transform = `rotate(${aimed}deg)`;
		hand.dataset.rotation = String(aimed);
		hand.style.height = `${length}px`;
		hand.style.marginTop = `-${length}px`;
		const svg = hand.querySelector("svg");
		if (svg) {
			svg.setAttribute("viewBox", `0 0 12 ${length}`);
			svg.setAttribute("width", "12");
			svg.setAttribute("height", String(length));
			const path = svg.querySelector("path");
			if (path) path.setAttribute("d", handPath(length));
		}
	}
	const arc = board.querySelector<SVGPathElement>(
		'[data-testid="vote-progress-arc"]',
	);
	if (arc) {
		const counted = Number(arc.dataset.counted ?? "0");
		const startSeat = Number(arc.dataset.startSeat ?? "1");
		const startAngle = ((startSeat - 1) / seatCount) * Math.PI * 2;
		const radius = arcRadius(rx, ry);
		const scaleX = (rx - 0.5) / radius;
		const scaleY = (ry - 0.5) / radius;
		arc.setAttribute(
			"transform",
			`translate(70 70) scale(${scaleX} ${scaleY}) translate(-70 -70)`,
		);
		arc.setAttribute(
			"d",
			progressArcPath(
				Number.isFinite(counted) ? counted / seatCount : 0,
				startAngle,
				rx,
				ry,
			),
		);
	}
}

export function renderVoteTally(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement | null {
	const nomination = state.nomination;
	if (!nomination?.locked) return null;
	if (me.role !== "storyteller" && nomination.secret === true) return null;
	const votes = nomination.votes ?? {};
	const countedRaised = Object.values(votes).filter(
		(vote) => vote.counted && vote.raised,
	);
	const maxCount = countedRaised.reduce(
		(max, vote) => Math.max(max, vote.count ?? 0),
		0,
	);
	const fallback = maxCount > 0 ? maxCount : countedRaised.length;
	const count =
		typeof nomination.yesCount === "number"
			? nomination.yesCount
			: fallback;
	const reached = count >= nomination.majority;
	const complete = nomination.complete === true;
	const text = complete
		? `${count} votes · ${reached ? "on the block" : "not enough"}`
		: `${count} of ${nomination.majority}`;
	const tally = el(
		"div",
		reached ? "vote-tally majority" : "vote-tally",
		text,
	);
	tally.id = "vote-tally";
	tally.dataset.testid = "vote-tally";
	return tally;
}

export function renderNominationClock(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const clock = el("div", "nomination-clock");
	clock.id = "nomination-clock";
	clock.dataset.testid = "nomination-clock";
	if (!nomination) return clock;
	const isLocked = nomination.locked === true;
	if (isLocked) {
		const startSeat = nomination.nomineeSeat;
		const counted = Object.values(nomination.votes ?? {}).filter(
			(vote) => vote.counted,
		).length;
		const svg = document.createElementNS(SVG_NS, "svg");
		svg.id = "vote-progress-arc-svg";
		svg.classList.add("vote-progress-arc-svg");
		svg.setAttribute("viewBox", "0 0 140 140");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("focusable", "false");
		const arc = document.createElementNS(SVG_NS, "path");
		arc.id = "vote-progress-arc";
		arc.classList.add("vote-progress-arc");
		arc.dataset.testid = "vote-progress-arc";
		arc.dataset.startSeat = String(startSeat);
		arc.dataset.counted = String(counted);
		svg.append(arc);
		clock.append(svg);
	}
	const reducedMotion =
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	const addHand = (kind: "short" | "long", seatNumber: number) => {
		const existing = document.querySelector<HTMLElement>(
			`[data-testid="clock-hand-${kind}"]`,
		);
		const hand = el("div", `clock-hand clock-hand-${kind}`);
		hand.id = `clock-hand-${kind}`;
		hand.dataset.testid = `clock-hand-${kind}`;
		ensureHandSvg(hand);
		const angle = clockHandAngle(
			seatNumber,
			state.seatCount,
			clockRx,
			clockRy,
		);
		const prevSeat =
			existing?.dataset.seat !== undefined
				? Number(existing.dataset.seat)
				: null;
		const prevRotation =
			existing?.dataset.rotation !== undefined
				? Number(existing.dataset.rotation)
				: null;
		let rotation = angle;
		let animate = false;
		if (
			prevSeat !== null &&
			prevRotation !== null &&
			prevSeat !== seatNumber
		) {
			if (isLocked && kind === "long") {
				const steps =
					(seatNumber - prevSeat + state.seatCount) % state.seatCount;
				if (steps > 0) {
					const aimed = clockHandAngle(
						seatNumber,
						state.seatCount,
						clockRx,
						clockRy,
					);
					const previousAimed = clockHandAngle(
						prevSeat,
						state.seatCount,
						clockRx,
						clockRy,
					);
					rotation =
						prevRotation + ((aimed - previousAimed + 360) % 360);
					animate = !reducedMotion;
				}
			}
		}
		hand.dataset.seat = String(seatNumber);
		hand.dataset.rotation = String(rotation);
		const targetTransform = `rotate(${rotation}deg)`;
		hand.style.transform = targetTransform;
		if (animate && prevRotation !== null) {
			(existing ?? hand).animate(
				[
					{ transform: `rotate(${prevRotation}deg)` },
					{ transform: targetTransform },
				],
				{ duration: 150, easing: "ease-out" },
			);
		}
		if (me.role === "storyteller" && !nomination.locked) {
			hand.classList.add("draggable");
			if (hand.dataset.dragAttached !== "true") {
				hand.dataset.dragAttached = "true";
				attachHandDrag(
					hand,
					kind === "short" ? "nominator" : "nominee",
				);
			}
		} else {
			hand.classList.remove("draggable");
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
	if (nomination.countdown && Date.now() < nomination.countdown.endsAt) {
		const display = el("div", "pointing-countdown-display");
		display.id = "nomination-countdown-display";
		display.dataset.testid = "nomination-countdown-display";
		display.dataset.endsAt = String(nomination.countdown.endsAt);
		display.textContent = String(
			Math.ceil((nomination.countdown.endsAt - Date.now()) / 1000),
		);
		clock.append(display);
	}
	return clock;
}

export function renderVoteSpeedSlider(
	state: PublicTableState,
	idPrefix: string,
): HTMLElement {
	const row = el("div", "vote-speed-slider-row");
	const slider = document.createElement("input");
	slider.type = "range";
	slider.min = "1";
	slider.max = "16";
	slider.step = "1";
	slider.id = `${idPrefix}-vote-speed-slider`;
	slider.dataset.testid = "vote-speed-slider";
	slider.setAttribute("aria-label", "Vote speed");
	slider.value = String(
		Math.max(
			1,
			Math.min(16, 17 - Math.round((state.votingSpeed ?? 1) * 4)),
		),
	);
	const label = document.createElement("label");
	label.className = "vote-speed-slider-label";
	label.htmlFor = slider.id;
	const valueLabel = el("span", "vote-speed-slider-value");
	label.append(document.createTextNode("Vote speed "), valueLabel);
	const secondsFor = (value: number) => (17 - value) / 4;
	let lastSent: number | null = null;
	const update = () => {
		valueLabel.textContent = `${Number(secondsFor(Number(slider.value)).toFixed(2))}s`;
	};
	const send = () => {
		const seconds = secondsFor(Number(slider.value));
		if (lastSent === seconds) return;
		lastSent = seconds;
		sendCommand("nomination.speed", { seconds });
	};
	update();
	slider.addEventListener("input", () => {
		update();
		send();
	});
	slider.addEventListener("change", () => {
		update();
		send();
	});
	row.append(label, slider);
	return row;
}

export function renderNominationPanel(state: PublicTableState): HTMLElement {
	const nomination = state.nomination;
	const panel = el("section", "nomination-panel");
	panel.id = "nomination-panel";
	panel.dataset.testid = "nomination-panel";
	panel.dataset.movable = "nomination-panel";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Nomination");
	if (!nomination) return panel;
	const title = el("h2", "nomination-title", "Nomination");
	title.id = "nomination-title";
	title.dataset.movableHandle = "";
	panel.append(title);
	const button = (
		label: string,
		testid: string,
		onClick: () => void,
	): HTMLButtonElement => {
		const node = el("button", "nomination-button", label);
		node.type = "button";
		node.id = `nomination-${testid}`;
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
	checkLabel.id = "nomination-check-no-nominator";
	const checkbox = document.createElement("input");
	checkbox.type = "checkbox";
	checkbox.id = "nomination-no-nominator";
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
		label.id = `nomination-check-${testid}`;
		const input = document.createElement("input");
		input.type = "checkbox";
		input.id = testid;
		input.dataset.testid = testid;
		input.checked = checked;
		input.disabled = nomination.locked;
		input.addEventListener("change", () => {
			sendCommand(command, { enabled: input.checked });
		});
		label.append(input, document.createTextNode(labelText));
		panel.append(label);
	};
	if (
		app.packCharacters.some((character) =>
			hasSpecial(character, "vote", "hidden"),
		)
	) {
		addToggle("Secret vote", "nomination-secret", nomination.secret === true, "nomination.secret");
	}
	addToggle("Exile mode", "nomination-exile", nomination.exile === true, "nomination.exile");
	const majorityRow = el("div", "nomination-row");
	majorityRow.id = "nomination-majority-row";
	majorityRow.append(el("span", "nomination-label", "Majority"));
	const majority = el(
		"span",
		"nomination-value",
		`${nomination.majority} votes`,
	);
	majority.id = "nomination-majority";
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
		input.id = "nomination-majority-input";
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
	panel.append(renderVoteSpeedSlider(state, "nomination"));
	const actions = el("div", "nomination-actions");
	actions.id = "nomination-actions";
	const countdown = button("Countdown", "nomination-countdown", () => {
		unlockVoteAudio();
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

export function renderVoteCard(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const card = el("section", "vote-card");
	card.id = "vote-card";
	card.dataset.testid = "vote-card";
	card.dataset.movable = "vote-card";
	card.dataset.movableHandle = "";
	card.setAttribute("aria-label", "Vote");
	if (!nomination) return card;
	card.dataset.marked =
		nomination.marked === true || nomination.markApplied === true
			? "true"
			: "false";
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
		node.id = `vote-card-${testid}`;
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
				const current =
					app.current?.state.nomination?.paused === true;
				sendCommand("nomination.pause", { paused: !current });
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
		card.append(renderVoteSpeedSlider(state, "vote-card"), actions);
	} else if (me.role === "player" && me.seatNumber !== null) {
		const ownVote = nomination.votes?.[me.seatNumber];
		const ownCounted =
			(nomination.locked === true && ownVote === undefined) ||
			ownVote?.counted === true ||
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

export function renderHandCard(): HTMLElement {
	const card = el("section", "vote-card hand-card");
	card.dataset.testid = "hand-card";
	card.setAttribute("aria-label", "Hand");
	const voteButton = (
		label: string,
		testid: string,
		raises: boolean,
	): HTMLButtonElement => {
		const node = el("button", "nomination-button vote-card-button", label);
		node.type = "button";
		node.dataset.testid = testid;
		node.addEventListener("click", () => {
			sendCommand("nomination.hand", { raised: raises });
		});
		return node;
	};
	const actions = el("div", "vote-card-actions vote-card-hands");
	actions.append(
		voteButton("Hand up", "vote-hand-up", true),
		voteButton("Hand down", "vote-hand-down", false),
	);
	card.append(actions);
	return card;
}

export function renderNominationRequest(
	state: PublicTableState,
	request: NominationRequestView,
): HTMLElement {
	const box = el("div", "nomination-request");
	box.id = `nomination-request-${encodeURIComponent(request.id)}`;
	box.dataset.testid = "nomination-request";
	const nominator = seatPlayerName(state, request.nominatorSeat);
	const nominee = seatPlayerName(state, request.nomineeSeat);
	box.append(
		el("span", "nomination-request-text", `${nominator} nominates ${nominee}`),
	);
	const confirm = el("button", "nomination-button", "Confirm");
	confirm.type = "button";
	confirm.id = `nomination-request-confirm-${encodeURIComponent(request.id)}`;
	confirm.dataset.testid = "nomination-request-confirm";
	confirm.addEventListener("click", () => {
		sendCommand("nomination.open", {
			nominatorSeat: request.nominatorSeat,
			nomineeSeat: request.nomineeSeat,
		});
		renderJoinedView();
	});
	const reject = el("button", "nomination-button", "Reject");
	reject.type = "button";
	reject.id = `nomination-request-reject-${encodeURIComponent(request.id)}`;
	reject.dataset.testid = "nomination-request-reject";
	reject.addEventListener("click", () => {
		sendCommand("nomination.reject", { requestId: request.id });
		renderJoinedView();
	});
	box.append(confirm, reject);
	return box;
}
