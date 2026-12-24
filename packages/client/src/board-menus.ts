import { can, hasSpecial } from "@clockingham/palace-engine";
import { sendChat, sendCommand } from "./commands.js";
import { el, isPhoneViewport, notifyToggle } from "./dom.js";
import { openNightCardForSeat } from "./night-cards.js";
import { showNotice } from "./notices.js";
import {
	closeOverlay,
	openOverlay,
	overlay,
	overlayCloseButton,
} from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import { openTextThread } from "./text.js";
import type { PublicTableState, SeatNotice } from "./types.js";

export function seatMenuElement(seatNumber: number, gameStarted: boolean): HTMLElement {
	const menu = el("div", "seat-menu");
	menu.dataset.testid = "seat-menu";
	menu.id = `seat-menu-${seatNumber}`;
	menu.dataset.seat = String(seatNumber);
	menu.setAttribute("role", "menu");
	const close = () => {
		closeOverlay("seat-menu");
	};
	const item = (
		label: string,
		testid: string,
		disabled: boolean,
		onClick: () => void,
	): HTMLButtonElement => {
		const button = el("button", "seat-menu-item", label);
		button.type = "button";
		button.id = `seat-menu-${seatNumber}-${testid}`;
		button.dataset.testid = testid;
		button.setAttribute("role", "menuitem");
		button.disabled = disabled;
		if (!disabled) {
			button.addEventListener("click", (event) => {
				event.stopPropagation();
				onClick();
			});
		}
		return button;
	};
	const act = (command: string, payload: Record<string, unknown>) => {
		sendCommand(command, payload);
		close();
		renderJoinedView();
	};
	const seatedPlayer = () =>
		app.current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.seatNumber === seatNumber,
		);
	const requestChat = () => {
		const latest = seatedPlayer();
		if (!latest) return;
		sendChat("request", { toName: latest.name });
		close();
		renderJoinedView();
	};
	const openMessage = () => {
		const latest = seatedPlayer();
		if (!latest) return;
		close();
		openTextThread(latest.name);
	};
	const pointingCharacter = app.packCharacters.find(
		(character) =>
			hasSpecial(character, "ability", "pointing") &&
			character.id ===
				app.current?.state.seats?.find(
					(seat) => seat.seatNumber === seatNumber,
				)?.character?.id,
	);
	const seatShrouded =
		app.current?.state.seats?.find((seat) => seat.seatNumber === seatNumber)
			?.shrouded === true;
	if (app.current?.role === "player") {
		const target = seatedPlayer();
		const mySeatNumber =
			app.current.state.participants.find(
				(participant) =>
					participant.role === "player" &&
					participant.name === app.current?.name,
			)?.seatNumber ?? null;
		if (mySeatNumber === seatNumber) {
			const latest = app.current.state;
			if (latest.gameStarted !== true) {
				if (
					can(
						{ role: app.current.role, seatNumber: mySeatNumber },
						"seat.leave",
						latest,
						{ seatNumber },
					).ok
				) {
					menu.append(
						item("Leave seat", "menu-leave-seat", false, () => {
							act("seat.leave", { seatNumber });
						}),
					);
				}
				return menu;
			}
			if (latest.nomination) {
				const ownVote = latest.nomination.votes?.[seatNumber];
				const seatData = latest.seats?.find(
					(seat) => seat.seatNumber === seatNumber,
				);
				const blocked =
					(seatData?.ghostVoteUsed === true &&
						latest.nomination.exile !== true) ||
					latest.nomination.ineligibleSeats?.includes(seatNumber) === true;
				if (
					(!latest.nomination.locked || ownVote) &&
					ownVote?.counted !== true &&
					latest.nomination.complete !== true &&
					!blocked
				) {
					menu.append(
						item(
							ownVote?.raised === true ? "Withdraw vote" : "Vote",
							"menu-hand",
							false,
							() => {
								act("nomination.hand", {
									raised: !(ownVote?.raised ?? false),
								});
							},
						),
					);
				}
			} else {
				const handRaised = latest.raisedHands?.includes(seatNumber) === true;
				menu.append(
					item(
						handRaised ? "Lower hand" : "Raise hand",
						"menu-hand",
						false,
						() => {
							act("nomination.hand", { raised: !handRaised });
						},
					),
				);
			}
			if ((latest.nightCards?.length ?? 0) > 0) {
				menu.append(
					item("Night card", "menu-night-card", false, () => {
						openOverlay("player-night-card");
						renderJoinedView();
					}),
				);
			}
			return menu;
		}
		if (
			target &&
			can(
				{ role: app.current.role, seatNumber: mySeatNumber },
				"chat.request",
				app.current.state,
				{ person: target.name },
			).ok
		) {
			menu.append(
				item("Request private chat", "menu-request-chat", false, requestChat),
			);
		}
		if (app.current.state.phase !== "night") {
			menu.append(
				item("I nominate", "menu-i-nominate", false, () => {
					sendCommand("nomination.request", { nomineeSeat: seatNumber });
					close();
					renderJoinedView();
				}),
			);
		}
		return menu;
	}
	if (!gameStarted) {
		if (seatedPlayer()) {
			menu.append(
				item("Request private chat", "menu-request-chat", false, requestChat),
				item("Message", "menu-message", false, openMessage),
			);
		}
		menu.append(
			item("Kick", "menu-kick", false, () => {
				act("seat.kick", { seatNumber });
			}),
			item("Empty seat", "menu-empty-seat", false, () => {
				act("seat.empty", { seatNumber });
			}),
			item("Unseat", "menu-unseat", false, () => {
				act("seat.unseat", { seatNumber });
			}),
		);
		return menu;
	}
	if (pointingCharacter && !app.current?.state.pointing) {
		menu.append(
			item(
				`${pointingCharacter.name}: Choose player`,
				"menu-pointing",
				false,
				() => {
					act("pointing.open", {});
				},
			),
		);
	}
	if (app.current?.state.phase === "night") {
		menu.append(
			item("Wake", "menu-wake", false, () => {
				act("seat.wake", { seatNumbers: [seatNumber] });
				openNightCardForSeat(seatNumber);
			}),
		);
	}
	menu.append(
		item("Change character", "menu-change-character", false, () => {
			openOverlay("token-editor", seatNumber);
			renderJoinedView();
		}),
		item("Change alignment", "menu-change-alignment", false, () => {
			openOverlay("alignment-picker", seatNumber);
			renderJoinedView();
		}),
		item("Follow player", "menu-follow-player", false, () => {
			close();
			renderJoinedView();
		}),
		item("Add reminder", "menu-add-reminder", false, () => {
			openOverlay("reminder-picker", seatNumber);
			app.reminderDraft = "";
			renderJoinedView();
		}),
		item("Ghost votes", "menu-ghost-votes", false, () => {
			openOverlay("ghost-votes", seatNumber);
			renderJoinedView();
		}),
		item("Message", "menu-message", false, openMessage),
		seatShrouded
			? item("Resurrect", "menu-resurrect", false, () => {
					act("shroud.set", {
						seatNumber,
						shrouded: false,
						publish: true,
					});
				})
			: item("Kill", "menu-kill", false, () => {
					act("shroud.set", {
						seatNumber,
						shrouded: true,
						publish: true,
					});
				}),
		item("Unseat", "menu-unseat", false, () => {
			const latest = app.current?.state;
			const started =
				latest?.gameStarted === true ||
				(latest?.phase ?? "day") === "night";
			if (started) {
				openOverlay("unseat-confirm", seatNumber);
				renderJoinedView();
			} else {
				act("seat.unseat", { seatNumber });
			}
		}),
		item("Kick", "menu-kick", false, () => {
			act("seat.kick", { seatNumber });
		}),
		item("Empty seat", "menu-empty-seat", false, () => {
			act("seat.empty", { seatNumber });
		}),
	);
	if ((app.current?.state.phase ?? "day") !== "night") {
		menu.append(
			item("Nominate", "menu-nominate", false, () => {
				close();
				app.nominationPick = { kind: "nominate", nominatorSeat: seatNumber };
				renderJoinedView();
			}),
		);
	}
	return menu;
}

export function storytellerMenuElement(name: string): HTMLElement {
	const menu = el("div", "seat-menu");
	menu.dataset.testid = "storyteller-menu";
	menu.id = `storyteller-menu-${encodeURIComponent(name)}`;
	menu.setAttribute("role", "menu");
	if (isPhoneViewport()) {
		const closeButton = overlayCloseButton("storyteller-menu", "storyteller menu");
		closeButton.classList.add("seat-menu-item");
		menu.append(closeButton);
	}
	const request = el("button", "seat-menu-item", "Request private chat");
	request.type = "button";
	request.id = `storyteller-menu-${encodeURIComponent(name)}-menu-request-chat`;
	request.dataset.testid = "menu-request-chat";
	request.setAttribute("role", "menuitem");
	request.addEventListener("click", (event) => {
		event.stopPropagation();
		sendChat("request", { toName: name });
		closeOverlay("storyteller-menu");
		renderJoinedView();
	});
	menu.append(request);
	if (app.current?.role === "storyteller") {
		const message = el("button", "seat-menu-item", "Message");
		message.type = "button";
		message.id = `storyteller-menu-${encodeURIComponent(name)}-menu-message`;
		message.dataset.testid = "menu-message";
		message.setAttribute("role", "menuitem");
		message.addEventListener("click", (event) => {
			event.stopPropagation();
			closeOverlay("storyteller-menu");
			openTextThread(name);
		});
		menu.append(message);
	}
	return menu;
}

export function renderAlignmentPicker(seatNumber: number): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = `overlay-alignment-picker-${seatNumber}`;
	const picker = el("section", "token-editor alignment-picker");
	picker.id = `alignment-picker-${seatNumber}`;
	picker.dataset.testid = "alignment-picker";
	picker.dataset.seat = String(seatNumber);
	picker.setAttribute("role", "dialog");
	picker.setAttribute("aria-label", `Alignment for seat ${seatNumber}`);
	const header = el("div", "token-editor-header");
	header.id = `alignment-picker-header-${seatNumber}`;
	header.append(el("h2", undefined, `Seat ${seatNumber} alignment`));
	if (isPhoneViewport()) {
		header.append(overlayCloseButton("alignment-picker", "alignment picker"));
	}
	picker.append(header);
	const notify =
		app.current?.state.distributed === true
			? notifyToggle(`alignment-notify-player-${seatNumber}`)
			: null;
	if (notify) picker.append(notify.label);
	const option = (
		label: string,
		testid: string,
		alignment: "good" | "evil" | null,
	): HTMLButtonElement => {
		const button = el("button", "token-slot", label);
		button.type = "button";
		button.id = `alignment-${seatNumber}-${testid}`;
		button.dataset.testid = testid;
		button.addEventListener("click", () => {
			const box = document.getElementById(
				`alignment-notify-player-${seatNumber}`,
			);
			sendCommand("alignment.set", {
				seatNumber,
				alignment,
				...(box instanceof HTMLInputElement
					? { notify: box.checked }
					: {}),
			});
			closeOverlay("alignment-picker");
			renderJoinedView();
		});
		return button;
	};
	picker.append(
		option("Good", "alignment-good", "good"),
		option("Evil", "alignment-evil", "evil"),
		option("Clear", "alignment-clear", null),
	);
	overlay.append(picker);
	return overlay;
}

export function renderChangeNotice(notice: SeatNotice): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-change-notice";
	const dialog = el("section", "token-editor change-notice");
	dialog.id = "change-notice";
	dialog.dataset.testid = "change-notice";
	dialog.setAttribute("role", "dialog");
	const text =
		notice.kind === "character"
			? `The storyteller changed your character to ${notice.character.name}.`
			: notice.alignment === null
				? "The storyteller cleared your alignment."
				: `The storyteller changed your alignment to ${notice.alignment === "good" ? "Good" : "Evil"}.`;
	const textLine = el("p", undefined, text);
	textLine.id = "change-notice-text";
	dialog.append(textLine);
	const dismiss = el("button", "primary", "Got it");
	dismiss.type = "button";
	dismiss.id = "dismiss-notice";
	dismiss.dataset.testid = "dismiss-notice";
	dismiss.addEventListener("click", () =>
		sendCommand("character.acknowledge", {}),
	);
	dialog.append(dismiss);
	overlay.append(dialog);
	return overlay;
}

export function renderUnseatConfirm(seatNumber: number): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = `overlay-unseat-confirm-${seatNumber}`;
	const dialog = el("section", "token-editor unseat-confirm");
	dialog.id = `unseat-confirm-${seatNumber}`;
	dialog.dataset.testid = "unseat-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", `Unseat seat ${seatNumber}`);
	const header = el("div", "token-editor-header");
	header.id = `unseat-confirm-header-${seatNumber}`;
	header.append(el("h2", undefined, `Unseat seat ${seatNumber}?`));
	dialog.append(header);
	const actions = el("div", "unseat-actions");
	actions.id = `unseat-confirm-actions-${seatNumber}`;
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.id = `cancel-unseat-${seatNumber}`;
	cancel.dataset.testid = "cancel-unseat";
	cancel.addEventListener("click", () => {
		closeOverlay("unseat-confirm");
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Unseat");
	confirm.type = "button";
	confirm.id = `confirm-unseat-${seatNumber}`;
	confirm.dataset.testid = "confirm-unseat";
	confirm.addEventListener("click", () => {
		closeOverlay("unseat-confirm");
		sendCommand("seat.unseat", { seatNumber });
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

export async function requestUndo(): Promise<void> {
	if (app.current?.role !== "storyteller") return;
	const tableId = app.current.state.tableId;
	const token = app.current.token;
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/undo`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!app.current || app.current.state.tableId !== tableId) return;
		if (!res.ok) {
			showNotice("Could not check the last action.");
			return;
		}
		const body = (await res.json()) as {
			action?: {
				seq: number;
				actorName: string;
				description: string;
			} | null;
		};
		if (!body.action) {
			showNotice("There is nothing to undo.");
			return;
		}
		openOverlay("undo-confirm", body.action);
		renderJoinedView();
	} catch {
		showNotice("Could not check the last action.");
	}
}

export function confirmUndo(): void {
	const action = overlay("undo-confirm");
	if (!app.current || !action) return;
	const { seq } = action;
	const tableId = app.current.state.tableId;
	const token = app.current.token;
	closeOverlay("undo-confirm");
	renderJoinedView();
	void (async () => {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(tableId)}/undo`,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ seq }),
				},
			);
			if (!res.ok) {
				let message = "Could not undo that action.";
				try {
					const error = (await res.json()) as { message?: unknown };
					if (typeof error.message === "string" && error.message) {
						message = error.message;
					}
				} catch {
					// Use the fallback message.
				}
				showNotice(message);
				return;
			}
			const body = (await res.json()) as { table?: PublicTableState };
			if (body.table && app.current?.state.tableId === tableId) {
				app.current.state = body.table;
				renderJoinedView();
			}
		} catch {
			// The next broadcast resyncs the table.
		}
	})();
}

export function renderUndoConfirm(action: {
	seq: number;
	actorName: string;
	description: string;
}): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-undo-confirm";
	const dialog = el("section", "token-editor undo-confirm");
	dialog.id = "undo-confirm";
	dialog.dataset.testid = "undo-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Undo last action");
	const header = el("div", "token-editor-header");
	header.id = "undo-confirm-header";
	header.append(
		el("h2", undefined, `Undo last action by ${action.actorName}?`),
	);
	const description = el("p", "muted", action.description);
	description.id = "undo-confirm-description";
	dialog.append(header, description);
	const actions = el("div", "unseat-actions");
	actions.id = "undo-confirm-actions";
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.id = "cancel-undo";
	cancel.dataset.testid = "cancel-undo";
	cancel.addEventListener("click", () => {
		closeOverlay("undo-confirm");
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Undo");
	confirm.type = "button";
	confirm.id = "confirm-undo";
	confirm.dataset.testid = "confirm-undo";
	confirm.addEventListener("click", () => confirmUndo());
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}
