import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import { nightChipDisplay, nightChipLabel } from "./night-cards.js";
import { closeOverlay, openOverlay } from "./overlays.js";
import { ensureReferenceLoaded } from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type {
	CardChip,
	NightCardView,
	PublicTableState,
} from "./types.js";

export function renderPlayerNightCard(state: PublicTableState): HTMLElement {
	const panel = el("section", "player-night-card");
	panel.id = "player-night-card";
	panel.dataset.testid = "player-night-card";
	panel.dataset.movable = "player-night-card";
	panel.setAttribute("role", "dialog");
	// "You are a woke" is the exact wording the engineer asked for; it is not a typo.
	panel.setAttribute("aria-label", "You are a woke");
	const picking = app.playerNightPickMode;
	if (picking) panel.classList.add("picking");
	if (!picking && app.playerNightCustomOpen) panel.classList.add("custom-open");
	if (!picking) {
		const header = el("div", "player-night-card-header");
		header.id = "player-night-card-header";
		header.dataset.movableHandle = "";
		// "You are a woke" is the exact wording the engineer asked for; it is not a typo.
		const title = el("h2", "player-night-card-title", "You are a woke");
		title.id = "player-night-card-title";
		title.dataset.testid = "player-night-card-title";
		const close = el("button", "player-night-card-close", "×");
		close.type = "button";
		close.id = "player-night-card-close";
		close.dataset.testid = "player-night-card-close";
		close.setAttribute("aria-label", "Close");
		close.addEventListener("click", () => {
			closeOverlay("player-night-card");
			app.playerNightPickMode = false;
			renderJoinedView();
		});
		header.append(title, close);
		panel.append(header);
	}

	const makeReceivedChip = (
		chip: CardChip,
		card: NightCardView,
		idSuffix: string,
	): HTMLElement => {
		const label = nightChipDisplay(chip);
		const isGrimoire = chip.kind === "grimoire";
		const node = el(
			isGrimoire ? "button" : "span",
			isGrimoire ? "player-night-chip grimoire" : "player-night-chip",
			label,
		);
		node.id = `player-night-chip-${encodeURIComponent(idSuffix)}`;
		node.dataset.testid = "player-night-chip";
		node.dataset.chipLabel = label;
		if (isGrimoire && node instanceof HTMLButtonElement) {
			node.type = "button";
			node.addEventListener("click", () => {
				openOverlay("player-grimoire-copy", {
					snapshot: chip.snapshot,
					nightNumber: card.nightNumber,
				});
				renderJoinedView();
			});
		}
		return node;
	};

	if (!picking) {
	const cards = state.nightCards ?? [];
	const history = el("div", "player-night-history");
	history.id = "player-night-history";
	history.dataset.testid = "player-night-history";
	const nights = [...new Set(cards.map((card) => card.nightNumber))].sort(
		(a, b) => a - b,
	);
	for (const night of nights) {
		const group = el("div", "player-night-group");
		group.id = `player-night-group-${night}`;
		group.dataset.testid = "player-night-group";
		group.dataset.night = String(night);
		const groupTitle = el("h3", "player-night-group-title", `Night ${night}`);
		groupTitle.id = `player-night-group-title-${night}`;
		group.append(groupTitle);

		const received = el("div", "player-night-received");
		received.id = `player-night-received-${night}`;
		received.dataset.testid = "player-night-received";
		const receivedLabel = el(
			"span",
			"player-night-received-label",
			"← Received",
		);
		receivedLabel.id = `player-night-received-label-${night}`;
		receivedLabel.dataset.testid = "player-night-received-label";
		received.append(receivedLabel);
		const nightCards = cards.filter((card) => card.nightNumber === night);
		for (const card of nightCards) {
			const entry = el("div", "player-night-entry");
			entry.id = `player-night-entry-${encodeURIComponent(card.id)}`;
			entry.dataset.testid = "player-night-entry";
			entry.dataset.cardId = card.id;
			entry.dataset.status = card.status ?? "sent";
			const chips = el("div", "player-night-chips");
			chips.id = `player-night-received-chips-${encodeURIComponent(card.id)}`;
			for (const [chipIndex, messageChip] of (card.message ?? []).entries()) {
				chips.append(
					makeReceivedChip(
						messageChip,
						card,
						`received-${card.id}-${chipIndex}`,
					),
				);
			}
			entry.append(chips);
			received.append(entry);
		}
		group.append(received);

		const answeredCards = nightCards.filter(
			(card) => (card.answers ?? []).length > 0,
		);
		if (answeredCards.length > 0) {
			const sent = el("div", "player-night-sent");
			sent.id = `player-night-sent-${night}`;
			sent.dataset.testid = "player-night-sent";
			const sentLabel = el("span", "player-night-sent-label", "← Sent");
			sentLabel.id = `player-night-sent-label-${night}`;
			sentLabel.dataset.testid = "player-night-sent-label";
			sent.append(sentLabel);
			for (const card of answeredCards) {
				const entry = el("div", "player-night-sent-entry");
				entry.id = `player-night-sent-entry-${encodeURIComponent(card.id)}`;
				entry.dataset.testid = "player-night-sent-entry";
				entry.dataset.cardId = card.id;
				const chips = el("div", "player-night-chips");
				chips.id = `player-night-sent-chips-${encodeURIComponent(card.id)}`;
				for (const [answerIndex, answer] of (card.answers ?? []).entries()) {
					for (const [chipIndex, chip] of (answer.message ?? []).entries()) {
						chips.append(
							makeReceivedChip(
								chip,
								card,
								`sent-${card.id}-${answerIndex}-${chipIndex}`,
							),
						);
					}
				}
				entry.append(chips);
				sent.append(entry);
			}
			group.append(sent);
		}
		history.append(group);
	}
	panel.append(history);
	}

	const palette = el("div", "player-night-palette");
	palette.id = "player-night-palette";
	const replyDefs: Array<{
		reply: string;
		label: string;
	}> = [
		{ reply: "got-it", label: "Got it" },
		{ reply: "yes", label: "Yes" },
		{ reply: "no", label: "No" },
		{ reply: "player", label: "Player" },
		{ reply: "character", label: "Character" },
		{ reply: "custom", label: "Custom" },
	];
	for (const def of replyDefs) {
		const button = el("button", "player-night-reply", def.label);
		button.type = "button";
		button.id = `player-night-reply-${def.reply}`;
		button.dataset.testid = "player-night-reply";
		button.dataset.reply = def.reply;
		if (def.reply === "player" && app.playerNightPickMode) {
			button.dataset.active = "true";
		}
		button.addEventListener("click", () => {
			if (def.reply === "got-it" || def.reply === "yes" || def.reply === "no") {
				app.playerNightResponse.push({ kind: "icon", icon: def.reply });
			} else if (def.reply === "player") {
				app.playerNightPickMode = !app.playerNightPickMode;
			} else if (def.reply === "character") {
				app.playerNightCharacterPickerOpen = !app.playerNightCharacterPickerOpen;
				if (app.playerNightCharacterPickerOpen) {
					app.playerNightCustomOpen = false;
					ensureReferenceLoaded();
				}
			} else if (def.reply === "custom") {
				app.playerNightCustomOpen = !app.playerNightCustomOpen;
				if (app.playerNightCustomOpen) {
					app.playerNightCharacterPickerOpen = false;
					app.focusNightCustomInput = true;
				}
			}
			renderJoinedView();
		});
		palette.append(button);
	}
	panel.append(palette);

	if (app.playerNightPickMode) {
		const pickRow = el("div", "player-night-pick-row");
		pickRow.id = "player-night-pick-row";
		const hint = el(
			"span",
			"player-night-pick-hint",
			"Select a player by clicking on their token in the town square",
		);
		hint.id = "player-night-pick-hint";
		hint.dataset.testid = "player-night-pick-hint";
		const cancel = el("button", "player-night-pick-cancel", "Cancel");
		cancel.type = "button";
		cancel.id = "player-night-pick-cancel";
		cancel.dataset.testid = "player-night-pick-cancel";
		cancel.addEventListener("click", () => {
			app.playerNightPickMode = false;
			renderJoinedView();
		});
		pickRow.append(hint, cancel);
		panel.append(pickRow);
	}

	if (!picking && app.playerNightCharacterPickerOpen) {
		const options = el("div", "player-night-character-options");
		options.id = "player-night-character-options";
		for (const character of app.referenceCharacters) {
			const option = el(
				"button",
				"player-night-character-option",
				character.name,
			);
			option.type = "button";
			option.id = `player-night-character-option-${encodeURIComponent(character.name)}`;
			option.dataset.testid = "player-night-character-option";
			option.dataset.name = character.name;
			option.addEventListener("click", () => {
				app.playerNightResponse.push({ kind: "character", name: character.name });
				app.playerNightCharacterPickerOpen = false;
				renderJoinedView();
			});
			options.append(option);
		}
		panel.append(options);
	}

	if (!picking && app.playerNightCustomOpen) {
		const custom = el("div", "player-night-custom");
		custom.id = "player-night-custom";
		const input = el("input", "player-night-custom-input") as HTMLInputElement;
		input.type = "text";
		input.id = "player-night-custom-input";
		input.dataset.testid = "player-night-custom-input";
		input.setAttribute("aria-label", "Custom reply");
		input.setAttribute("autocomplete", "off");
		const addText = () => {
			const text = input.value.trim();
			if (!text) return;
			app.playerNightResponse.push({ kind: "text", text });
			app.playerNightCustomOpen = false;
			renderJoinedView();
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				addText();
			} else if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				app.playerNightCustomOpen = false;
				renderJoinedView();
			}
		});
		const add = el("button", "player-night-custom-add", "Add");
		add.type = "button";
		add.id = "player-night-custom-add";
		add.dataset.testid = "player-night-custom-add";
		add.addEventListener("click", addText);
		custom.append(input, add);
		panel.append(custom);
	}

	const responseRow = el("div", "player-night-response");
	responseRow.id = "player-night-response";
	responseRow.dataset.testid = "player-night-response";
	const responseLabel = el("span", "player-night-response-label", "Response");
	responseLabel.id = "player-night-response-label";
	responseRow.append(responseLabel);
	const chipNodes: HTMLElement[] = [];
	for (const [index, chip] of app.playerNightResponse.entries()) {
		const label = nightChipLabel(chip);
		const node = el("span", "player-night-response-chip", label);
		node.id = `player-night-response-chip-${index}-${encodeURIComponent(label)}`;
		node.dataset.testid = "player-night-response-chip";
		node.dataset.kind = chip.kind;
		node.dataset.chipLabel = label;
		if (chip.kind === "player" || chip.kind === "character") {
			node.dataset.name = chip.name;
		}
		chipNodes.push(node);
	}
	if (picking) {
		const chips = el("div", "player-night-response-chips");
		chips.append(...chipNodes);
		responseRow.append(chips);
	} else {
		responseRow.append(...chipNodes);
	}
	const clear = el("button", "player-night-response-clear", "🗑");
	clear.type = "button";
	clear.id = "player-night-response-clear";
	clear.dataset.testid = "player-night-response-clear";
	clear.setAttribute("aria-label", "Clear response");
	clear.addEventListener("click", () => {
		app.playerNightResponse = [];
		renderJoinedView();
	});
	responseRow.append(clear);

	const send = el("button", "primary player-night-send", "Send");
	send.type = "button";
	send.id = "player-night-send";
	send.dataset.testid = "player-night-send";
	send.disabled =
		app.playerNightResponse.length === 0 || app.pendingPlayerNightReplyId !== null;
	send.addEventListener("click", () => {
		const latestState = app.current?.state ?? state;
		const allCards = latestState.nightCards ?? [];
		const latest = allCards[allCards.length - 1];
		if (
			!latest ||
			app.playerNightResponse.length === 0 ||
			app.pendingPlayerNightReplyId !== null
		) {
			return;
		}
		app.pendingPlayerNightReplyId = sendCommand("night-card.reply", {
			cardId: latest.id,
			message: app.playerNightResponse,
		});
		send.disabled = true;
	});
	if (picking) {
		responseRow.append(send);
		panel.append(responseRow);
		return panel;
	}
	panel.append(responseRow);

	const footer = el("div", "player-night-footer");
	footer.id = "player-night-footer";
	footer.append(send);
	panel.append(footer);
	return panel;
}
