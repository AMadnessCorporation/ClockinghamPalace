import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import { nightChipDisplay, nightChipLabel } from "./night-cards.js";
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
	panel.dataset.testid = "player-night-card";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "The Storyteller woke you:");
	const header = el("div", "player-night-card-header");
	const title = el("h2", "player-night-card-title", "The Storyteller woke you:");
	title.dataset.testid = "player-night-card-title";
	const close = el("button", "player-night-card-close", "×");
	close.type = "button";
	close.dataset.testid = "player-night-card-close";
	close.setAttribute("aria-label", "Close");
	close.addEventListener("click", () => {
		app.playerNightPanelOpen = false;
		app.playerNightPickMode = false;
		renderJoinedView();
	});
	header.append(title, close);
	panel.append(header);

	const makeReceivedChip = (chip: CardChip, card: NightCardView): HTMLElement => {
		const label = nightChipDisplay(chip);
		const isGrimoire = chip.kind === "grimoire";
		const node = el(
			isGrimoire ? "button" : "span",
			isGrimoire ? "player-night-chip grimoire" : "player-night-chip",
			label,
		);
		node.dataset.testid = "player-night-chip";
		node.dataset.chipLabel = label;
		if (isGrimoire && node instanceof HTMLButtonElement) {
			node.type = "button";
			node.addEventListener("click", () => {
				app.playerGrimoireCopy = {
					snapshot: chip.snapshot,
					nightNumber: card.nightNumber,
				};
				renderJoinedView();
			});
		}
		return node;
	};

	const cards = state.nightCards ?? [];
	const history = el("div", "player-night-history");
	history.dataset.testid = "player-night-history";
	const nights = [...new Set(cards.map((card) => card.nightNumber))].sort(
		(a, b) => a - b,
	);
	for (const night of nights) {
		const group = el("div", "player-night-group");
		group.dataset.testid = "player-night-group";
		group.dataset.night = String(night);
		group.append(el("h3", "player-night-group-title", `Night ${night}`));

		const received = el("div", "player-night-received");
		received.dataset.testid = "player-night-received";
		const receivedLabel = el(
			"span",
			"player-night-received-label",
			"← Received",
		);
		receivedLabel.dataset.testid = "player-night-received-label";
		received.append(receivedLabel);
		const nightCards = cards.filter((card) => card.nightNumber === night);
		for (const card of nightCards) {
			const entry = el("div", "player-night-entry");
			entry.dataset.testid = "player-night-entry";
			entry.dataset.cardId = card.id;
			entry.dataset.status = card.status ?? "sent";
			const chips = el("div", "player-night-chips");
			for (const messageChip of card.message ?? []) {
				chips.append(makeReceivedChip(messageChip, card));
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
			sent.dataset.testid = "player-night-sent";
			const sentLabel = el("span", "player-night-sent-label", "← Sent");
			sentLabel.dataset.testid = "player-night-sent-label";
			sent.append(sentLabel);
			for (const card of answeredCards) {
				const entry = el("div", "player-night-sent-entry");
				entry.dataset.testid = "player-night-sent-entry";
				entry.dataset.cardId = card.id;
				const chips = el("div", "player-night-chips");
				for (const answer of card.answers ?? []) {
					for (const chip of answer.message ?? []) {
						chips.append(makeReceivedChip(chip, card));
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

	const palette = el("div", "player-night-palette");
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
				if (app.playerNightCustomOpen) app.playerNightCharacterPickerOpen = false;
			}
			renderJoinedView();
		});
		palette.append(button);
	}
	panel.append(palette);

	if (app.playerNightPickMode) {
		const pickRow = el("div", "player-night-pick-row");
		const hint = el(
			"span",
			"player-night-pick-hint",
			"Select a player by clicking on their token in the town square",
		);
		hint.dataset.testid = "player-night-pick-hint";
		const cancel = el("button", "player-night-pick-cancel", "Cancel");
		cancel.type = "button";
		cancel.dataset.testid = "player-night-pick-cancel";
		cancel.addEventListener("click", () => {
			app.playerNightPickMode = false;
			renderJoinedView();
		});
		pickRow.append(hint, cancel);
		panel.append(pickRow);
	}

	if (app.playerNightCharacterPickerOpen) {
		const options = el("div", "player-night-character-options");
		for (const character of app.referenceCharacters) {
			const option = el(
				"button",
				"player-night-character-option",
				character.name,
			);
			option.type = "button";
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

	if (app.playerNightCustomOpen) {
		const custom = el("div", "player-night-custom");
		const input = el("input", "player-night-custom-input") as HTMLInputElement;
		input.type = "text";
		input.dataset.testid = "player-night-custom-input";
		input.setAttribute("aria-label", "Custom reply");
		const add = el("button", "player-night-custom-add", "Add");
		add.type = "button";
		add.dataset.testid = "player-night-custom-add";
		add.addEventListener("click", () => {
			const text = input.value.trim();
			if (!text) return;
			app.playerNightResponse.push({ kind: "text", text });
			app.playerNightCustomOpen = false;
			renderJoinedView();
		});
		custom.append(input, add);
		panel.append(custom);
	}

	const responseRow = el("div", "player-night-response");
	responseRow.dataset.testid = "player-night-response";
	const responseLabel = el("span", "player-night-response-label", "Response");
	responseRow.append(responseLabel);
	for (const chip of app.playerNightResponse) {
		const label = nightChipLabel(chip);
		const node = el("span", "player-night-response-chip", label);
		node.dataset.testid = "player-night-response-chip";
		node.dataset.kind = chip.kind;
		node.dataset.chipLabel = label;
		if (chip.kind === "player") node.dataset.name = chip.name;
		responseRow.append(node);
	}
	const clear = el("button", "player-night-response-clear", "🗑");
	clear.type = "button";
	clear.dataset.testid = "player-night-response-clear";
	clear.setAttribute("aria-label", "Clear response");
	clear.addEventListener("click", () => {
		app.playerNightResponse = [];
		renderJoinedView();
	});
	responseRow.append(clear);
	panel.append(responseRow);

	const footer = el("div", "player-night-footer");
	const send = el("button", "primary player-night-send", "Send");
	send.type = "button";
	send.dataset.testid = "player-night-send";
	send.disabled =
		app.playerNightResponse.length === 0 || app.pendingPlayerNightReplyId !== null;
	send.addEventListener("click", () => {
		const allCards = state.nightCards ?? [];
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
	footer.append(send);
	panel.append(footer);
	return panel;
}
