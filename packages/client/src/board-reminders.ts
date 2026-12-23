import { reminderEffect } from "@clockingham/palace-engine";
import { sendCommand } from "./commands.js";
import { el, isPhoneViewport } from "./dom.js";
import {
	closeOverlay,
	openOverlay,
	overlay,
	overlayCloseButton,
} from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { initials } from "./shared.js";
import { app } from "./state.js";
import type { PublicTableState, Reminder } from "./types.js";

export function reminderChipElement(
	reminder: Reminder,
	seatNumber: number,
	idPrefix = "reminder-chip",
): HTMLButtonElement {
	const chip = el(
		"button",
		`reminder-chip${reminder.kind === "custom" ? " custom" : ""}`,
	);
	chip.type = "button";
	chip.id = `${idPrefix}-${encodeURIComponent(reminder.id)}`;
	chip.dataset.testid = "reminder-chip";
	chip.dataset.reminderId = reminder.id;
	chip.dataset.reminderKind = reminder.kind;
	chip.dataset.reminderText = reminder.text;
	const sourceCharacter =
		reminder.kind !== "custom" && reminder.sourceCharacterId
			? app.packCharacters.find(
					(character) => character.id === reminder.sourceCharacterId,
				)
			: undefined;
	if (sourceCharacter) {
		const badge = el(
			"span",
			"reminder-source-initials",
			initials(sourceCharacter.name),
		);
		badge.dataset.testid = "reminder-source-initials";
		chip.append(badge);
	}
	const text = el("span", "reminder-text", reminder.text);
	text.dataset.testid = "reminder-text";
	chip.append(text);
	if (sourceCharacter) {
		const name = el(
			"span",
			"reminder-source-name",
			sourceCharacter.name,
		);
		name.dataset.testid = "reminder-source-name";
		chip.append(name);
	}
	chip.addEventListener("click", (event) => {
		event.stopPropagation();
		openOverlay("reminder-actions", reminder.id);
		const currentSeat =
			app.current?.state.seats?.find((seat) =>
				seat.reminders?.some((candidate) => candidate.id === reminder.id),
			)?.seatNumber ?? seatNumber;
		if (!isPhoneViewport()) app.expandedReminderSeat = currentSeat;
		renderJoinedView();
	});
	return chip;
}

export function seatRemindersElement(
	seatNumber: number,
	reminders: Reminder[],
): HTMLElement {
	const box = el("div", "seat-reminders");
	box.id = `seat-reminders-${seatNumber}`;
	box.dataset.testid = "seat-reminders";
	box.dataset.seat = String(seatNumber);
	const stack = el("div", "reminder-stack");
	stack.id = `reminder-stack-${seatNumber}`;
	for (const reminder of reminders) {
		stack.append(reminderChipElement(reminder, seatNumber));
	}
	box.append(stack);
	const controls = el("div", "reminder-controls");
	controls.id = `reminder-controls-${seatNumber}`;
	const add = el("button", "reminder-add", "+");
	add.type = "button";
	add.id = `add-reminder-${seatNumber}`;
	add.dataset.testid = "add-reminder";
	add.setAttribute("aria-label", `Add reminder to seat ${seatNumber}`);
	add.addEventListener("click", (event) => {
		event.stopPropagation();
		openOverlay("reminder-picker", seatNumber);
		app.reminderDraft = "";
		renderJoinedView();
	});
	controls.append(add);
	if (reminders.length > 0) {
		const badge = el(
			"button",
			"reminder-count",
			String(reminders.length),
		);
		badge.type = "button";
		badge.id = `reminder-count-badge-${seatNumber}`;
		badge.dataset.testid = "reminder-count-badge";
		badge.setAttribute(
			"aria-label",
			`${reminders.length} reminders on seat ${seatNumber}`,
		);
		badge.addEventListener("click", (event) => {
			event.stopPropagation();
			closeOverlay("reminder-actions");
			if (isPhoneViewport()) {
				if (overlay("reminder-popup") === seatNumber) {
					closeOverlay("reminder-popup");
				} else {
					openOverlay("reminder-popup", seatNumber);
				}
			} else {
				app.expandedReminderSeat =
					app.expandedReminderSeat === seatNumber ? null : seatNumber;
			}
			renderJoinedView();
		});
		controls.append(badge);
	}
	box.append(controls);
	return box;
}

export function renderReminderPopup(
	state: PublicTableState,
	seatNumber: number,
	reminders: Reminder[],
): HTMLElement {
	const popup = el("div", "reminder-popup");
	popup.id = `reminder-popup-${seatNumber}`;
	popup.dataset.testid = "reminder-popup";
	popup.dataset.seat = String(seatNumber);
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	const label = occupant ? occupant.name : `Seat ${seatNumber}`;
	const popupTitle = el(
		"div",
		"reminder-popup-title",
		`${label} · ${reminders.length} ${reminders.length === 1 ? "reminder" : "reminders"}`,
	);
	popupTitle.id = `reminder-popup-title-${seatNumber}`;
	popup.append(popupTitle);
	for (const reminder of reminders) {
		popup.append(
			reminderChipElement(reminder, seatNumber, "reminder-popup-chip"),
		);
	}
	return popup;
}

export function renderReminderActions(
	state: PublicTableState,
	reminder: Reminder,
	reminderSeat: number,
): HTMLElement {
	const panel = el("div", "reminder-actions");
	panel.id = `reminder-actions-${encodeURIComponent(reminder.id)}`;
	panel.dataset.testid = "reminder-actions";
	panel.dataset.reminderId = reminder.id;
	if (isPhoneViewport()) {
		panel.append(overlayCloseButton("reminder-actions", "reminder actions"));
	}
	const select = document.createElement("select");
	select.id = `reminder-move-seat-${encodeURIComponent(reminder.id)}`;
	select.dataset.testid = "reminder-move-seat";
	select.setAttribute("aria-label", "Move reminder to seat");
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const option = document.createElement("option");
		option.value = String(seatNumber);
		option.textContent = `Seat ${seatNumber}`;
		select.append(option);
	}
	select.value = String(reminderSeat);
	const move = el("button", "primary", "Move");
	move.type = "button";
	move.id = `reminder-move-${encodeURIComponent(reminder.id)}`;
	move.dataset.testid = "reminder-move";
	move.addEventListener("click", () => {
		sendCommand("reminder.move", {
			reminderId: reminder.id,
			seatNumber: Number(select.value),
		});
		closeOverlay("reminder-actions");
		renderJoinedView();
	});
	const remove = el("button", "secondary", "Remove");
	remove.type = "button";
	remove.id = `reminder-remove-${encodeURIComponent(reminder.id)}`;
	remove.dataset.testid = "reminder-remove";
	remove.addEventListener("click", () => {
		sendCommand("reminder.remove", { reminderId: reminder.id });
		closeOverlay("reminder-actions");
		renderJoinedView();
	});
	panel.append(select, move, remove);
	return panel;
}

export function renderReminderPicker(
	state: PublicTableState,
	seatNumber: number,
): HTMLElement {
	const overlay = el("div", "reminder-picker-overlay");
	overlay.id = `reminder-picker-overlay-${seatNumber}`;
	const picker = el("section", "reminder-picker");
	picker.id = `reminder-picker-${seatNumber}`;
	picker.dataset.testid = "reminder-picker";
	picker.dataset.seat = String(seatNumber);
	picker.setAttribute("role", "dialog");
	picker.setAttribute("aria-label", `Reminders for seat ${seatNumber}`);

	const header = el("div", "reminder-picker-header");
	header.id = `reminder-picker-header-${seatNumber}`;
	const pickerTitle = el("h2", undefined, `Seat ${seatNumber} reminders`);
	pickerTitle.id = `reminder-picker-title-${seatNumber}`;
	header.append(pickerTitle);
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.id = `close-reminder-picker-${seatNumber}`;
	close.dataset.testid = "close-reminder-picker";
	close.setAttribute("aria-label", "Close reminder picker");
	close.addEventListener("click", () => {
		closeOverlay("reminder-picker");
		app.reminderDraft = "";
		renderJoinedView();
	});
	header.append(close);
	picker.append(header);

	const inPlay = new Set<string>();
	for (const seat of state.seats ?? []) {
		if (seat.character) inPlay.add(seat.character.id);
	}
	const seen = new Set<string>();
	const options = el("div", "reminder-options");
	options.id = `reminder-options-${seatNumber}`;
	const addOption = (
		container: HTMLElement,
		kind: "character" | "global",
		text: string,
		sourceCharacterId: string,
		effects?: Record<string, unknown>,
	) => {
		const key = `${sourceCharacterId}:${kind}:${text}`;
		if (seen.has(key)) return;
		seen.add(key);
		const option = el("button", "reminder-option", text);
		option.type = "button";
		option.id = `reminder-option-${seatNumber}-${encodeURIComponent(key)}`;
		option.dataset.testid = "reminder-option";
		option.dataset.reminderKind = kind;
		option.dataset.reminderText = text;
		option.addEventListener("click", () => {
			sendCommand("reminder.add", {
				seatNumber,
				reminder: {
					kind,
					text,
					sourceCharacterId,
					...(effects ? { effects } : {}),
				},
			});
			closeOverlay("reminder-picker");
			app.reminderDraft = "";
			renderJoinedView();
		});
		container.append(option);
	};
	for (const character of app.packCharacters) {
		const characterReminders = inPlay.has(character.id)
			? (character.reminders ?? [])
			: [];
		const globalReminders = character.remindersGlobal ?? [];
		if (characterReminders.length === 0 && globalReminders.length === 0) {
			continue;
		}
		const group = el("div", "reminder-picker-group");
		group.id = `reminder-picker-group-${seatNumber}-${encodeURIComponent(character.id)}`;
		group.dataset.testid = "reminder-picker-group";
		group.dataset.sourceCharacterId = character.id;
		const groupName = el("div", "reminder-picker-group-name", character.name);
		groupName.id = `reminder-picker-group-name-${seatNumber}-${encodeURIComponent(character.id)}`;
		group.append(groupName);
		const groupOptions = el("div", "reminder-picker-group-options");
		groupOptions.id = `reminder-picker-group-options-${seatNumber}-${encodeURIComponent(character.id)}`;
		for (const reminder of characterReminders) {
			addOption(
				groupOptions,
				"character",
				reminder,
				character.id,
				reminderEffect(character, reminder),
			);
		}
		for (const reminder of globalReminders) {
			addOption(
				groupOptions,
				"global",
				reminder,
				character.id,
				reminderEffect(character, reminder),
			);
		}
		group.append(groupOptions);
		options.append(group);
	}
	picker.append(options);

	const custom = el("div", "reminder-custom");
	custom.id = `reminder-custom-${seatNumber}`;
	const input = document.createElement("input");
	input.id = `custom-reminder-input-${seatNumber}`;
	input.dataset.testid = "custom-reminder-input";
	input.dataset.action = "custom-reminder-input";
	input.maxLength = 16;
	input.placeholder = "Custom note";
	input.setAttribute("aria-label", "Custom reminder");
	input.value = app.reminderDraft;
	input.setAttribute("value", app.reminderDraft);
	const addCustom = el("button", "primary", "Add note");
	addCustom.type = "button";
	addCustom.id = `add-custom-reminder-${seatNumber}`;
	addCustom.dataset.testid = "add-custom-reminder";
	addCustom.disabled = input.value.trim().length === 0;
	input.addEventListener("input", () => {
		app.reminderDraft = input.value;
		addCustom.disabled = input.value.trim().length === 0;
	});
	addCustom.addEventListener("click", () => {
		const text = input.value.trim();
		if (!text) return;
		sendCommand("reminder.add", {
			seatNumber,
			reminder: { kind: "custom", text },
		});
		closeOverlay("reminder-picker");
		app.reminderDraft = "";
		renderJoinedView();
	});
	custom.append(input, addCustom);
	picker.append(custom);

	overlay.append(picker);
	return overlay;
}
