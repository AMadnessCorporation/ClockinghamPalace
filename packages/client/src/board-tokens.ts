import { sendCommand } from "./commands.js";
import { el, notifyToggle } from "./dom.js";
import {
	clearGuessForSeat,
	guessedCharacterForSeat,
	setGuessForSeat,
} from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import { characterGroups, slugify } from "./shared.js";
import { app } from "./state.js";
import type {
	CharacterToken,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function assignTokenToSeat(
	seatNumber: number,
	slot: "official" | "shown",
	token: CharacterToken,
	notify: boolean | null = null,
): void {
	const seatData = app.current?.state.seats?.find(
		(seat) => seat.seatNumber === seatNumber,
	);
	const official = seatData?.character;
	const shown = seatData?.shownCharacter ?? official;
	const notifyPayload = notify === null ? {} : { notify };
	if (slot === "official") {
		if (official && shown && shown.id !== official.id) {
			sendCommand("character.assign", {
				seatNumber,
				character: token,
				shownCharacter: shown,
				...notifyPayload,
			});
		} else {
			sendCommand("character.assign", {
				seatNumber,
				character: token,
				...notifyPayload,
			});
		}
		return;
	}
	if (official) {
		sendCommand("character.assign", {
			seatNumber,
			character: official,
			shownCharacter: token,
			...notifyPayload,
		});
	} else {
		sendCommand("character.assign", {
			seatNumber,
			character: token,
			...notifyPayload,
		});
	}
}

export function characterPicker<T extends { id: string; name: string; type: string }>(
	characters: ReadonlyArray<T>,
	onPick: (character: T) => void,
): HTMLElement {
	const picker = el("div", "character-picker");
	for (const [type, headingText] of characterGroups) {
		const group = el("div", "character-group");
		group.append(el("h3", "character-group-heading", headingText));
		const options = el("div", "character-options");
		for (const character of characters.filter(
			(candidate) => candidate.type === type,
		)) {
			const option = el("button", "character-option", character.name);
			option.type = "button";
			option.dataset.testid = "character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => onPick(character));
			options.append(option);
		}
		group.append(options);
		picker.append(group);
	}
	return picker;
}

export function renderGuessPicker(
	state: PublicTableState,
	me: PublicParticipant,
	seatNumber: number,
): HTMLElement {
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	const existing = occupant
		? guessedCharacterForSeat(state, me, occupant.name)
		: null;
	const overlay = el("div", "token-editor-overlay");
	const picker = el("section", "token-editor");
	picker.dataset.testid = "guess-picker";
	picker.setAttribute("role", "dialog");
	picker.setAttribute(
		"aria-label",
		`Guess for ${occupant?.name ?? `seat ${seatNumber}`}`,
	);
	const header = el("div", "token-editor-header");
	header.append(
		el("h2", undefined, `Guess for ${occupant?.name ?? `seat ${seatNumber}`}`),
	);
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.addEventListener("click", () => {
		app.guessPickerSeat = null;
		renderJoinedView();
	});
	header.append(close);
	picker.append(header);
	if (existing && occupant) {
		const remove = el("button", "secondary token-remove", "Remove guess");
		remove.type = "button";
		remove.dataset.testid = "remove-guess";
		remove.addEventListener("click", () => {
			clearGuessForSeat(state, me, occupant.name);
			app.guessPickerSeat = null;
			renderJoinedView();
		});
		picker.append(remove);
	}
	picker.append(
		characterPicker(app.referenceCharacters, (character) => {
			if (occupant) setGuessForSeat(state, me, occupant.name, character.id);
			app.guessPickerSeat = null;
			renderJoinedView();
		}),
	);
	overlay.append(picker);
	return overlay;
}

export function renderTokenEditor(
	seatNumber: number,
	activeSlot: "official" | "shown",
): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const editor = el("section", "token-editor");
	editor.dataset.testid = "token-editor";
	editor.dataset.seat = String(seatNumber);
	editor.setAttribute("role", "dialog");
	editor.setAttribute("aria-label", `Token editor for seat ${seatNumber}`);

	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, `Seat ${seatNumber} tokens`));
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.dataset.testid = "close-token-editor";
	close.setAttribute("aria-label", "Close token editor");
	close.addEventListener("click", () => {
		app.editorState = null;
		renderJoinedView();
	});
	header.append(close);
	editor.append(header);

	const seatData = app.current?.state.seats?.find(
		(seat) => seat.seatNumber === seatNumber,
	);
	const official = seatData?.character;
	const shown = seatData?.shownCharacter ?? official;
	const slots = el("div", "token-slots");
	const slotButton = (
		slot: "official" | "shown",
		label: string,
		character: CharacterToken | undefined,
	) => {
		const button = el(
			"button",
			activeSlot === slot ? "token-slot active" : "token-slot",
			`${label}: ${character?.name ?? "Empty"}`,
		);
		button.type = "button";
		button.dataset.testid = `slot-${slot}`;
		button.setAttribute("aria-pressed", String(activeSlot === slot));
		if (slot === "shown" && !official) {
			button.disabled = true;
			button.title = "Place an Official token first";
			button.setAttribute(
				"aria-label",
				`${label}: ${character?.name ?? "Empty"}. Place an Official token first`,
			);
		}
		button.addEventListener("click", () => {
			app.editorState = { seat: seatNumber, slot };
			renderJoinedView();
		});
		return button;
	};
	slots.append(
		slotButton("official", "Official", official),
		slotButton("shown", "Shown", shown),
	);
	editor.append(slots);
	const notify =
		app.current?.state.distributed === true ? notifyToggle() : null;
	if (notify) editor.append(notify.label);

	const remove = el("button", "secondary token-remove", "Remove tokens");
	remove.type = "button";
	remove.dataset.testid = "remove-token";
	remove.addEventListener("click", () => {
		sendCommand("character.assign", { seatNumber, character: null });
	});
	editor.append(remove);

	editor.append(
		characterPicker(app.packCharacters, (character) => {
			assignTokenToSeat(
				seatNumber,
				activeSlot,
				character,
				notify ? notify.input.checked : null,
			);
		}),
	);

	const offPack = el("div", "off-pack");
	const nameInput = document.createElement("input");
	nameInput.dataset.testid = "off-pack-name";
	nameInput.setAttribute("aria-label", "Off-pack character name");
	nameInput.placeholder = "Character name";
	const typeSelect = document.createElement("select");
	typeSelect.dataset.testid = "off-pack-type";
	typeSelect.setAttribute("aria-label", "Off-pack character type");
	for (const [type, label] of [
		["innocent", "Innocent"],
		["stranger", "Stranger"],
		["henchman", "Henchman"],
		["boss-monster", "Boss Monster"],
		["drifter", "Drifter"],
	]) {
		const option = document.createElement("option");
		option.value = type;
		option.textContent = label;
		typeSelect.append(option);
	}
	const add = el("button", "secondary off-pack-add", "Add off-pack");
	add.type = "button";
	add.dataset.testid = "off-pack-add";
	add.addEventListener("click", () => {
		const name = nameInput.value.trim();
		if (!name) return;
		assignTokenToSeat(
			seatNumber,
			activeSlot,
			{
				id: slugify(name),
				name,
				type: typeSelect.value,
			},
			notify ? notify.input.checked : null,
		);
	});
	offPack.append(nameInput, typeSelect, add);
	editor.append(offPack);

	overlay.append(editor);
	return overlay;
}
