import {
	SCRIPT_TEAMS,
	TEAM_NAMES,
	tokenFor,
} from "@clockingham/palace-engine";
import { sendCommand } from "./commands.js";
import { el, notifyToggle } from "./dom.js";
import { closeOverlay } from "./overlays.js";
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
	token: CharacterToken,
	notify: boolean | null = null,
): void {
	sendCommand("character.assign", {
		seatNumber,
		character: token,
		...(notify === null ? {} : { notify }),
	});
}

export function characterPicker<T extends { id: string; name: string; team: string }>(
	characters: ReadonlyArray<T>,
	onPick: (character: T) => void,
	idPrefix: string,
): HTMLElement {
	const picker = el("div", "character-picker");
	picker.id = `${idPrefix}-character-picker`;
	for (const [type, headingText] of characterGroups) {
		const group = el("div", "character-group");
		group.id = `${idPrefix}-character-group-${type}`;
		group.append(el("h3", "character-group-heading", headingText));
		const options = el("div", "character-options");
		options.id = `${idPrefix}-character-options-${type}`;
		for (const character of characters.filter(
			(candidate) => candidate.team === type,
		)) {
			const option = el("button", "character-option", character.name);
			option.type = "button";
			option.id = `${idPrefix}-character-option-${encodeURIComponent(character.id)}`;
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
	overlay.id = `overlay-guess-picker-${seatNumber}`;
	const picker = el("section", "token-editor");
	picker.id = `guess-picker-${seatNumber}`;
	picker.dataset.testid = "guess-picker";
	picker.setAttribute("role", "dialog");
	picker.setAttribute("aria-label", "Guess character");
	const header = el("div", "token-editor-header");
	header.id = `guess-picker-header-${seatNumber}`;
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.id = `guess-picker-close-${seatNumber}`;
	close.addEventListener("click", () => {
		closeOverlay("guess-picker");
		renderJoinedView();
	});
	header.append(close);
	picker.append(header);
	if (existing && occupant) {
		const remove = el("button", "secondary token-remove", "Remove");
		remove.type = "button";
		remove.id = `remove-guess-${seatNumber}`;
		remove.dataset.testid = "remove-guess";
		remove.addEventListener("click", () => {
			const latest = app.current?.state ?? state;
			const latestMe =
				latest.participants.find(
					(participant) =>
						participant.name === app.current?.name &&
						participant.role === app.current?.role,
				) ?? me;
			const latestOccupant =
				latest.participants.find(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber === seatNumber,
				) ?? occupant;
			if (latestOccupant) {
				clearGuessForSeat(latest, latestMe, latestOccupant.name);
			}
			closeOverlay("guess-picker");
			renderJoinedView();
		});
		picker.append(remove);
	}
	picker.append(
		characterPicker(
			app.referenceCharacters,
			(character) => {
				const latest = app.current?.state ?? state;
				const latestMe =
					latest.participants.find(
						(participant) =>
							participant.name === app.current?.name &&
							participant.role === app.current?.role,
					) ?? me;
				const latestOccupant =
					latest.participants.find(
						(participant) =>
							participant.role === "player" &&
							participant.seatNumber === seatNumber,
					) ?? occupant;
				if (latestOccupant) {
					setGuessForSeat(
						latest,
						latestMe,
						latestOccupant.name,
						character.id,
					);
				}
				closeOverlay("guess-picker");
				renderJoinedView();
			},
			`guess-picker-${seatNumber}`,
		),
	);
	overlay.append(picker);
	return overlay;
}

export function renderTokenEditor(seatNumber: number): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	overlay.id = `overlay-token-editor-${seatNumber}`;
	const editor = el("section", "token-editor");
	editor.id = `token-editor-${seatNumber}`;
	editor.dataset.testid = "token-editor";
	editor.dataset.seat = String(seatNumber);
	editor.setAttribute("role", "dialog");
	editor.setAttribute("aria-label", `Token editor for seat ${seatNumber}`);

	const header = el("div", "token-editor-header");
	header.id = `token-editor-header-${seatNumber}`;
	header.append(el("h2", undefined, `Seat ${seatNumber} tokens`));
	const close = el("button", "token-editor-close", "Close");
	close.type = "button";
	close.id = `close-token-editor-${seatNumber}`;
	close.dataset.testid = "close-token-editor";
	close.setAttribute("aria-label", "Close token editor");
	close.addEventListener("click", () => {
		closeOverlay("token-editor");
		renderJoinedView();
	});
	header.append(close);
	editor.append(header);

	const notify =
		app.current?.state.distributed === true
			? notifyToggle(`token-editor-notify-player-${seatNumber}`)
			: null;
	if (notify) editor.append(notify.label);

	const notifyChecked = (): boolean | null => {
		const box = document.getElementById(
			`token-editor-notify-player-${seatNumber}`,
		);
		return box instanceof HTMLInputElement ? box.checked : null;
	};

	const remove = el("button", "secondary token-remove", "Remove tokens");
	remove.type = "button";
	remove.id = `remove-token-${seatNumber}`;
	remove.dataset.testid = "remove-token";
	remove.addEventListener("click", () => {
		sendCommand("character.assign", { seatNumber, character: null });
	});
	editor.append(remove);

	editor.append(
		characterPicker(
			app.packCharacters,
			(character) => {
				const latest =
					app.packCharacters.find(
						(candidate) => candidate.id === character.id,
					) ?? character;
				assignTokenToSeat(seatNumber, tokenFor(latest), notifyChecked());
			},
			`token-editor-${seatNumber}`,
		),
	);

	const offPack = el("div", "off-pack");
	offPack.id = `off-pack-${seatNumber}`;
	const nameInput = document.createElement("input");
	nameInput.id = `off-pack-name-${seatNumber}`;
	nameInput.dataset.testid = "off-pack-name";
	nameInput.setAttribute("aria-label", "Off-pack character name");
	nameInput.placeholder = "Character name";
	const typeSelect = document.createElement("select");
	typeSelect.id = `off-pack-type-${seatNumber}`;
	typeSelect.dataset.testid = "off-pack-type";
	typeSelect.setAttribute("aria-label", "Off-pack character type");
	for (const type of SCRIPT_TEAMS) {
		const option = document.createElement("option");
		option.value = type;
		option.textContent = TEAM_NAMES[type];
		typeSelect.append(option);
	}
	const add = el("button", "secondary off-pack-add", "Add off-pack");
	add.type = "button";
	add.id = `off-pack-add-${seatNumber}`;
	add.dataset.testid = "off-pack-add";
	add.addEventListener("click", () => {
		const name = nameInput.value.trim();
		if (!name) return;
		assignTokenToSeat(
			seatNumber,
			{
				id: slugify(name),
				name,
				type: typeSelect.value as CharacterToken["type"],
			},
			notifyChecked(),
		);
	});
	offPack.append(nameInput, typeSelect, add);
	editor.append(offPack);

	overlay.append(editor);
	return overlay;
}
