import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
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

export function renderPointingPanel(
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

export function renderGhostVotesPanel(seatNumber: number): HTMLElement {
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

export function renderNominationsPanel(state: PublicTableState): HTMLElement {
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

export function renderNominationClock(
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
	if (nomination.countdown && Date.now() < nomination.countdown.endsAt) {
		const display = el("div", "pointing-countdown-display");
		display.dataset.testid = "nomination-countdown-display";
		display.dataset.endsAt = String(nomination.countdown.endsAt);
		display.textContent = String(
			Math.ceil((nomination.countdown.endsAt - Date.now()) / 1000),
		);
		clock.append(display);
	}
	return clock;
}

export function renderNominationPanel(state: PublicTableState): HTMLElement {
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

export function renderVoteCard(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const card = el("section", "vote-card");
	card.dataset.testid = "vote-card";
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

export function renderNominationRequest(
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
