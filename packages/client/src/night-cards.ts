import { hasSpecial } from "@clockingham/palace-engine";
import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import {
	closeOverlay,
	openOverlay,
	overlay as overlayValue,
} from "./overlays.js";
import { ensureReferenceLoaded } from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type {
	CardChip,
	CharacterToken,
	GrimoireSeat,
	GrimoireSnapshot,
	PublicParticipant,
	PublicTableState,
	Reminder,
} from "./types.js";

export const nightIcons: ReadonlyArray<{ id: string; label: string }> = [
	{ id: "got-it", label: "Got it" },
	{ id: "yes", label: "Yes" },
	{ id: "no", label: "No" },
	{ id: "good", label: "Good" },
	{ id: "evil", label: "Evil" },
	{ id: "clockwise", label: "Clockwise" },
	{ id: "anticlockwise", label: "Anticlockwise" },
	{ id: "0", label: "0" },
	{ id: "1", label: "1" },
	{ id: "2", label: "2" },
	{ id: "3", label: "3" },
	{ id: "4", label: "4" },
	{ id: "5", label: "5" },
	{ id: "player", label: "Player" },
	{ id: "character", label: "Character" },
	{ id: "custom", label: "Custom" },
];

export const nightHeadings: ReadonlyArray<{ slug: string; label: string }> = [
	{ slug: "use-your-ability", label: "Use your ability?" },
	{ slug: "make-a-choice", label: "Make a choice" },
	{
		slug: "these-characters-are-not-in-play",
		label: "These characters are not in play",
	},
	{ slug: "this-is-the-demon", label: "This is the Demon" },
	{ slug: "these-are-your-minions", label: "These are your Minions" },
	{ slug: "you-are", label: "You are" },
	{ slug: "this-player-is", label: "This player is" },
	{
		slug: "this-character-selected-you",
		label: "This character selected you",
	},
];

export function nightChipLabel(chip: CardChip): string {
	if (chip.kind === "icon") {
		return nightIcons.find((icon) => icon.id === chip.icon)?.label ?? chip.icon;
	}
	if (chip.kind === "card") return chip.heading;
	if (chip.kind === "text") return chip.text;
	if (chip.kind === "grimoire") return "The Grimoire";
	return chip.name;
}

export function nightChipDisplay(chip: CardChip): string {
	const label = nightChipLabel(chip);
	if (chip.kind !== "card" || chip.values.length === 0) return label;
	return [label, ...chip.values.map(nightChipLabel)].join(" ");
}

export function nightHeadingValues(
	slug: string,
	state: PublicTableState,
): CardChip[] {
	const seated = state.participants
		.filter(
			(participant): participant is PublicParticipant & { seatNumber: number } =>
				participant.role === "player" && participant.seatNumber !== null,
		)
		.sort((a, b) => a.seatNumber - b.seatNumber);
	const seatOf = (number: number) =>
		state.seats?.find((seat) => seat.seatNumber === number);
	if (slug === "these-are-your-minions") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "minion",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "this-is-the-demon") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "demon",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "these-characters-are-not-in-play") {
		return (state.setup?.bluffs ?? [])
			.filter((token): token is CharacterToken => token !== null)
			.map((token) => ({ kind: "character", name: token.name }));
	}
	return [];
}

export function nightReminderWarning(reminders: Reminder[]): string | null {
	for (const reminder of reminders) {
		if (/drunk|poison/i.test(reminder.text)) return reminder.text;
		const effects = JSON.stringify(reminder.effects ?? {});
		if (/drunk|poison/i.test(effects)) {
			return reminder.text || (/drunk/i.test(effects) ? "Drunk" : "Poisoned");
		}
	}
	return null;
}

export function appendNightReminderText(container: HTMLElement, text: string): void {
	const keywordPattern =
		/\b(Townsfolks?|Outsiders?|Minions?|Demons?|Drifters?)\b/g;
	let lastIndex = 0;
	for (const match of text.matchAll(keywordPattern)) {
		const index = match.index ?? 0;
		if (index > lastIndex) {
			container.append(document.createTextNode(text.slice(lastIndex, index)));
		}
		const keyword = el("span", "night-reminder-keyword", match[0]);
		keyword.dataset.testid = "night-reminder-keyword";
		container.append(keyword);
		lastIndex = index + match[0].length;
	}
	if (lastIndex < text.length) {
		container.append(document.createTextNode(text.slice(lastIndex)));
	}
}

export function grimoireSnapshotFromTable(
	state: PublicTableState,
): GrimoireSnapshot {
	const seats: GrimoireSeat[] = [];
	for (
		let seatNumber = 1;
		seatNumber <= state.seatCount;
		seatNumber += 1
	) {
		const seat = state.seats?.find(
			(candidate) => candidate.seatNumber === seatNumber,
		);
		const character = seat?.character
			? {
					id: seat.character.id,
					name: seat.character.name,
					type: seat.character.type,
				}
			: null;
		const reminders = (seat?.reminders ?? []).map((reminder) => ({
			text: reminder.text,
			kind: reminder.kind,
		}));
		seats.push({ seatNumber, character, reminders });
	}
	const bluffs = (state.setup?.bluffs ?? [])
		.filter((token): token is CharacterToken => token !== null)
		.map((token) => ({ id: token.id, name: token.name, type: token.type }));
	return { seats, bluffs };
}

export function openNightCardForSeat(
	seatNumber: number,
	fallbackName?: string,
): void {
	const latestName =
		app.current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.seatNumber === seatNumber,
		)?.name ??
		fallbackName ??
		"";
	// Reuse the open dialog so handlers bound to it stay live while the card
	// is open.
	const dialog = overlayValue("night-card") ?? {
		seatNumber,
		recipients: [{ name: latestName, seatNumber }],
		message: [] as CardChip[],
		pickerOpen: false,
		characterPickerOpen: false,
		playerPickerOpen: false,
		customOpen: false,
	};
	dialog.seatNumber = seatNumber;
	dialog.recipients = [{ name: latestName, seatNumber }];
	dialog.message = [];
	dialog.pickerOpen = false;
	dialog.characterPickerOpen = false;
	dialog.playerPickerOpen = false;
	dialog.customOpen = false;
	openOverlay("night-card", dialog);
	ensureReferenceLoaded();
	renderJoinedView();
}

export function renderNightCard(state: PublicTableState): HTMLElement {
	const dialog = overlayValue("night-card");
	const overlay = el("div", "night-card-overlay");
	overlay.id = "night-card-overlay";
	if (overlayValue("grimoire-copy-editor") !== null) overlay.classList.add("behind-editor");
	if (!dialog) return overlay;
	const card = el("section", "night-card");
	card.id = "night-card";
	card.dataset.testid = "night-card";
	card.dataset.movable = "night-card";
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-label", "Night card");

	const header = el("div", "night-card-header");
	header.id = "night-card-header";
	header.dataset.movableHandle = "";
	const headingGroup = el("div", "night-card-heading-group");
	headingGroup.id = "night-card-heading-group";
	const title = el("h2", "night-card-title", "Wake");
	title.id = "night-card-title";
	title.dataset.testid = "night-card-title";
	headingGroup.append(title);
	for (const recipient of dialog.recipients) {
		const chip = el(
			"span",
			"night-card-recipient",
			recipient.name,
		);
		chip.id = `night-card-recipient-${recipient.seatNumber}`;
		chip.dataset.testid = "night-card-recipient";
		chip.dataset.seat = String(recipient.seatNumber);
		headingGroup.append(chip);
	}
	const addRecipient = el("button", "night-card-add-recipient", "+");
	addRecipient.type = "button";
	addRecipient.id = "night-card-add-recipient";
	addRecipient.dataset.testid = "night-card-add-recipient";
	addRecipient.setAttribute("aria-label", "Add recipient");
	addRecipient.addEventListener("click", () => {
		const current = overlayValue("night-card");
		if (!current) return;
		current.pickerOpen = !current.pickerOpen;
		renderJoinedView();
	});
	headingGroup.append(addRecipient);
	const close = el("button", "night-card-close", "×");
	close.type = "button";
	close.id = "night-card-close";
	close.dataset.testid = "night-card-close";
	close.setAttribute("aria-label", "Close night card");
	close.addEventListener("click", () => {
		closeOverlay("night-card");
		closeOverlay("grimoire-copy-editor");
		renderJoinedView();
	});
	header.append(headingGroup, close);
	card.append(header);

	if (dialog.pickerOpen) {
		const picker = el("div", "night-card-recipient-picker");
		picker.id = "night-card-recipient-picker";
		picker.dataset.testid = "night-card-recipient-picker";
		const recipients = dialog.recipients;
		const candidates = state.participants
			.filter(
				(participant): participant is PublicParticipant & { seatNumber: number } =>
					participant.role === "player" &&
					participant.seatNumber !== null &&
					!recipients.some(
						(recipient) =>
							recipient.seatNumber === participant.seatNumber ||
							recipient.name === participant.name,
					),
			)
			.sort((a, b) => a.seatNumber - b.seatNumber);
		for (const candidate of candidates) {
			const option = el(
				"button",
				"night-card-recipient-option",
				candidate.name,
			);
			option.type = "button";
			option.id = `night-card-recipient-option-${candidate.seatNumber}`;
			option.dataset.testid = "night-card-recipient-option";
			option.dataset.seat = String(candidate.seatNumber);
			option.addEventListener("click", () => {
				const current = overlayValue("night-card");
				if (!current) return;
				const latest =
					app.current?.state.participants.find(
						(participant) =>
							participant.role === "player" &&
							participant.seatNumber === candidate.seatNumber,
					) ?? candidate;
				current.recipients.push({
					name: latest.name,
					seatNumber: candidate.seatNumber,
				});
				current.pickerOpen = false;
				renderJoinedView();
			});
			picker.append(option);
		}
		card.append(picker);
	}

	const seatData = state.seats?.find(
		(seat) => seat.seatNumber === dialog.seatNumber,
	);
	const official = seatData?.character;
	const packCharacter = official
		? app.packCharacters.find((character) => character.id === official.id)
		: undefined;
	const reminderLabels = [
		...(packCharacter?.reminders ?? []),
		...(packCharacter?.remindersGlobal ?? []),
	];
	if (reminderLabels.length > 0) {
		const reminder = el("p", "night-reminder");
		reminder.id = "night-reminder";
		reminder.dataset.testid = "night-reminder";
		appendNightReminderText(reminder, reminderLabels.join(" · "));
		card.append(reminder);
	}
	const warning = nightReminderWarning(seatData?.reminders ?? []);
	if (warning !== null) {
		const line = el("p", "night-card-warning", `Warning: ${warning}`);
		line.id = "night-card-warning";
		line.dataset.testid = "night-card-warning";
		card.append(line);
	}

	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === dialog.seatNumber,
	);
	const sentCards = (state.nightCards ?? []).filter((sent) =>
		sent.recipients?.some(
			(recipient) =>
				recipient.name === occupant?.name ||
				recipient.seatNumber === dialog.seatNumber,
		),
	);
	if (sentCards.length > 0) {
		const history = el("div", "night-card-history");
		history.id = "night-card-history";
		history.dataset.testid = "night-card-history";
		const nights = [...new Set(sentCards.map((sent) => sent.nightNumber))].sort(
			(a, b) => a - b,
		);
		for (const night of nights) {
			const group = el("div", "night-card-history-group");
			group.id = `night-card-history-group-${night}`;
			group.dataset.testid = "night-card-history-group";
			group.dataset.night = String(night);
			const groupTitle = el("h3", "night-card-history-title", `Night ${night}`);
			groupTitle.id = `night-card-history-title-${night}`;
			group.append(groupTitle);
			for (const sent of sentCards.filter(
				(candidate) => candidate.nightNumber === night,
			)) {
				const entry = el("div", "night-card-sent-entry");
				entry.id = `night-card-sent-entry-${encodeURIComponent(sent.id)}`;
				entry.dataset.testid = "night-card-sent-entry";
				entry.dataset.cardId = sent.id;
				const status = sent.status ?? "sent";
				entry.dataset.status = status;
				const statusLabel =
					status === "answered"
						? "Answered"
						: status === "opened"
							? "Opened"
							: "Sent";
				const statusEl = el(
					"span",
					"night-card-entry-status",
					statusLabel,
				);
				statusEl.id = `night-card-entry-status-${encodeURIComponent(sent.id)}`;
				statusEl.dataset.testid = "night-card-entry-status";
				const messageText = el(
					"span",
					"night-card-entry-message",
					sent.message.map(nightChipDisplay).join(" "),
				);
				messageText.dataset.testid = "night-card-entry-message";
				entry.append(statusEl, messageText);
				for (const [answerIndex, answer] of (sent.answers ?? []).entries()) {
					const reply = el(
						"div",
						"night-card-reply-entry",
						answer.message.map(nightChipLabel).join(" "),
					);
					reply.id = `night-card-reply-entry-${encodeURIComponent(sent.id)}-${answerIndex}`;
					reply.dataset.testid = "night-card-reply-entry";
					reply.dataset.from = answer.name;
					entry.append(reply);
				}
				group.append(entry);
			}
			history.append(group);
		}
		card.append(history);
	}

	const messageRow = el("div", "night-message-row");
	messageRow.id = "night-message-row";
	const messageLabel = el("span", "night-message-label", "New message");
	messageLabel.id = "night-message-label";
	messageRow.append(messageLabel);
	const chips = el("div", "night-message-chips");
	chips.id = "night-message-chips";
	for (const [chipIndex, messageChip] of dialog.message.entries()) {
		const chip = el(
			"span",
			messageChip.kind === "grimoire"
				? "night-message-chip grimoire"
				: "night-message-chip",
		);
		const label = nightChipLabel(messageChip);
		chip.id = `night-message-chip-${chipIndex}-${encodeURIComponent(label)}`;
		chip.dataset.testid = "night-message-chip";
		chip.dataset.chipLabel = label;
		chip.title = "Click to remove";
		chip.addEventListener("click", (event) => {
			if ((event.target as HTMLElement).closest("button")) return;
			const current = overlayValue("night-card");
			if (!current) return;
			current.message.splice(chipIndex, 1);
			renderJoinedView();
		});
		chip.append(el("span", "night-message-chip-label", label));
		const chipRemove = el("button", "night-card-suggestion-remove", "×");
		chipRemove.type = "button";
		chipRemove.setAttribute("aria-label", "Remove " + label);
		chipRemove.addEventListener("click", () => {
			const current = overlayValue("night-card");
			if (!current) return;
			current.message.splice(chipIndex, 1);
			renderJoinedView();
		});
		chip.append(chipRemove);
		if (messageChip.kind === "card") {
			for (const [valueIndex, value] of messageChip.values.entries()) {
				if (value.kind !== "player" && value.kind !== "character") continue;
				const suggestion = el("span", "night-card-suggestion");
				suggestion.id = `night-card-suggestion-${chipIndex}-${valueIndex}-${encodeURIComponent(value.name)}`;
				suggestion.dataset.testid = "night-card-suggestion";
				suggestion.dataset.name = value.name;
				suggestion.append(
					el("span", "night-card-suggestion-name", value.name),
				);
				const remove = el("button", "night-card-suggestion-remove", "×");
				remove.type = "button";
				remove.id = `night-card-suggestion-remove-${chipIndex}-${valueIndex}-${encodeURIComponent(value.name)}`;
				remove.dataset.testid = "night-card-suggestion-remove";
				remove.setAttribute("aria-label", `Remove ${value.name}`);
				remove.addEventListener("click", () => {
					const current = overlayValue("night-card");
					if (!current) return;
					const target = current.message[chipIndex];
					if (target?.kind !== "card") return;
					target.values.splice(valueIndex, 1);
					renderJoinedView();
				});
				suggestion.append(remove);
				chip.append(suggestion);
			}
		}
		chips.append(chip);
	}
	const clear = el("button", "night-message-clear", "Clear");
	clear.type = "button";
	clear.id = "night-message-clear";
	clear.dataset.testid = "night-message-clear";
	clear.setAttribute("aria-label", "Clear message");
	clear.addEventListener("click", () => {
		const current = overlayValue("night-card");
		if (!current) return;
		current.message = [];
		renderJoinedView();
	});
	messageRow.append(chips, clear);
	card.append(messageRow);

	const iconRow = el("div", "night-icon-row");
	iconRow.id = "night-icon-row";
	for (const icon of nightIcons) {
		const button = el("button", "night-icon", icon.label);
		button.type = "button";
		button.id = `night-icon-${icon.id}`;
		button.dataset.testid = "night-icon";
		button.dataset.icon = icon.id;
		button.setAttribute("aria-label", icon.label);
		button.addEventListener("click", () => {
			const current = overlayValue("night-card");
			if (!current) return;
			if (icon.id === "custom") {
				current.customOpen = !current.customOpen;
				if (current.customOpen) app.focusNightCustomInput = true;
				renderJoinedView();
				return;
			}
			if (icon.id === "player") {
				current.playerPickerOpen = !current.playerPickerOpen;
				current.characterPickerOpen = false;
				renderJoinedView();
				return;
			}
			if (icon.id === "character") {
				current.characterPickerOpen = !current.characterPickerOpen;
				current.playerPickerOpen = false;
				renderJoinedView();
				return;
			}
			current.message.push({ kind: "icon", icon: icon.id });
			renderJoinedView();
		});
		iconRow.append(button);
	}
	card.append(iconRow);

	if (dialog.customOpen) {
		const custom = el("div", "night-custom");
		custom.id = "night-custom";
		const input = el("input", "night-custom-input") as HTMLInputElement;
		input.type = "text";
		input.id = "night-custom-input";
		input.dataset.testid = "night-custom-input";
		input.setAttribute("aria-label", "Custom message");
		input.setAttribute("autocomplete", "off");
		const addText = () => {
			const current = overlayValue("night-card");
			if (!current) return;
			const text = input.value.trim();
			if (!text) return;
			current.message.push({ kind: "text", text });
			current.customOpen = false;
			renderJoinedView();
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				addText();
			} else if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				const current = overlayValue("night-card");
				if (!current) return;
				current.customOpen = false;
				renderJoinedView();
			}
		});
		const add = el("button", "night-custom-add", "Add");
		add.type = "button";
		add.id = "night-custom-add";
		add.dataset.testid = "night-custom-add";
		add.addEventListener("click", addText);
		custom.append(input, add);
		card.append(custom);
	}

	if (official && hasSpecial(packCharacter, "signal", "grimoire")) {
		const showGrimoire = el(
			"button",
			"night-show-grimoire",
			`${official.name}: Show Grimoire`,
		);
		showGrimoire.type = "button";
		showGrimoire.id = "night-show-grimoire";
		showGrimoire.dataset.testid = "night-show-grimoire";
		showGrimoire.addEventListener("click", () => {
			const latest = app.current?.state ?? state;
			openOverlay("grimoire-copy-editor", {
				snapshot: grimoireSnapshotFromTable(latest),
				picker: null,
			});
			renderJoinedView();
		});
		card.append(showGrimoire);
	}

	const headingRow = el("div", "night-card-heading-row");
	headingRow.id = "night-card-heading-row";
	for (const heading of nightHeadings) {
		const button = el("button", "night-card-heading", heading.label);
		button.type = "button";
		button.id = `night-card-heading-${heading.slug}`;
		button.dataset.testid = "night-card-heading";
		button.dataset.heading = heading.slug;
		button.addEventListener("click", () => {
			const current = overlayValue("night-card");
			if (!current) return;
			if (heading.slug === "you-are") {
				current.characterPickerOpen = true;
				renderJoinedView();
				return;
			}
			const latest = app.current?.state ?? state;
			current.message.push(
				{ kind: "card", heading: heading.label, values: [] },
				...nightHeadingValues(heading.slug, latest),
			);
			renderJoinedView();
		});
		headingRow.append(button);
	}
	card.append(headingRow);
	if (dialog.characterPickerOpen) {
		const characterPicker = el("div", "night-card-character-picker");
		characterPicker.id = "night-card-character-picker";
		characterPicker.dataset.testid = "night-card-character-picker";
		for (const character of app.packCharacters) {
			const option = el(
				"button",
				"night-card-character-option",
				character.name,
			);
			option.type = "button";
			option.id = `night-card-character-option-${encodeURIComponent(character.id)}`;
			option.dataset.testid = "night-card-character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => {
				const current = overlayValue("night-card");
				if (!current) return;
				current.message.push({
					kind: "card",
					heading: "You are",
					values: [
						{
							kind: "character",
							id: character.id,
							name: character.name,
							type: character.team,
						},
					],
				});
				current.characterPickerOpen = false;
				renderJoinedView();
			});
			characterPicker.append(option);
		}
		card.append(characterPicker);
	}
	if (dialog.playerPickerOpen) {
		const playerPicker = el("div", "night-card-character-picker");
		playerPicker.id = "night-card-player-picker";
		playerPicker.dataset.testid = "night-card-player-picker";
		const players = state.participants
			.filter(
				(participant): participant is PublicParticipant & { seatNumber: number } =>
					participant.role === "player" && participant.seatNumber !== null,
			)
			.sort((a, b) => a.seatNumber - b.seatNumber);
		for (const player of players) {
			const option = el(
				"button",
				"night-card-character-option",
				player.name,
			);
			option.type = "button";
			option.id = `night-card-player-option-${player.seatNumber}`;
			option.dataset.testid = "night-card-player-option";
			option.dataset.seat = String(player.seatNumber);
			option.addEventListener("click", () => {
				const current = overlayValue("night-card");
				if (!current) return;
				current.message.push({ kind: "player", name: player.name });
				current.playerPickerOpen = false;
				renderJoinedView();
			});
			playerPicker.append(option);
		}
		card.append(playerPicker);
	}

	const footer = el("div", "night-card-footer");
	footer.id = "night-card-footer";
	const send = el("button", "primary night-card-send", "Send");
	send.type = "button";
	send.id = "night-card-send";
	send.dataset.testid = "night-card-send";
	send.disabled =
		dialog.message.length === 0 || app.pendingNightCardSendId !== null;
	send.addEventListener("click", () => {
		const current = overlayValue("night-card");
		if (
			!current ||
			current.message.length === 0 ||
			app.pendingNightCardSendId !== null
		) {
			return;
		}
		app.pendingNightCardSendId = sendCommand("night-card.send", {
			recipientNames: current.recipients.map(
				(recipient) => recipient.name,
			),
			message: current.message,
		});
		send.disabled = true;
	});
	footer.append(send);
	card.append(footer);

	overlay.append(card);
	return overlay;
}
