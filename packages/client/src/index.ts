import { layoutSeats } from "./board.js";
import {
	renderAlignmentPicker,
	renderChangeNotice,
	renderCharacterReveal,
	renderUndoConfirm,
	renderUnseatConfirm,
	requestUndo,
	seatMenuElement,
	storytellerMenuElement,
} from "./board-menus.js";
import {
	renderReminderActions,
	renderReminderPicker,
	renderReminderPopup,
	seatRemindersElement,
} from "./board-reminders.js";
import {
	BOARD_THEME,
	boardPhaseForState,
} from "./board-theme.js";
import {
	renderGuessPicker,
	renderTokenEditor,
} from "./board-tokens.js";
import {
	seatAction,
	sendChat,
	sendCommand,
} from "./commands.js";
import {
	requestLatencyPing,
} from "./connection.js";
import { startDiagnosticsView } from "./diagnostics.js";
import {
	el,
	focusSelectorFor,
	isPhoneViewport,
	positionPopupMenu,
} from "./dom.js";
import {
	renderJoinScreen,
	renderLeaveConfirm,
	startJoined,
} from "./join.js";
import {
	bindingForEvent,
	isTypingTarget,
} from "./keymap.js";
import {
	ensureReferenceLoaded,
	guessedCharacterForSeat,
	renderRightPanel,
} from "./reference.js";
import { registerRenderers, renderJoinedView } from "./render-bus.js";
import {
	appendStorytellerTokens,
	revealTokenForSeatData,
	seatTokenElement,
} from "./seats.js";
import {
	readHashToken,
	readStored,
	stripHashToken,
	stripHostToken,
	writeStored,
} from "./session-storage.js";
import { characterGroups, initials, seatedCount, seatPlayerName, slugify } from "./shared.js";
import {
	handleKeymapAction,
	renderShortcutsOverlay,
} from "./shortcuts.js";
import { app, clearTable, table } from "./state.js";
import { lastReceivedWhisperTab, updateTextFades } from "./text.js";
import type {
	CardChip,
	CharacterToken,
	GrimoireSeat,
	GrimoireSnapshot,
	NightCardView,
	NominationRequestView,
	PointingView,
	PublicParticipant,
	PublicTableState,
	Reminder,
	RevealView,
	Session,
	TimerView,
	TokenRole,
	VictoryView,
} from "./types.js";
import { renderUsersOverlay } from "./users.js";
import {
	renderConversationOverlay,
	renderVoicePanel,
	updateRequestCountdowns,
} from "./voice.js";

export const packageName = "@clockingham/palace-client";

function pointingFrozen(pointing: PointingView): boolean {
	const countdown = pointing.countdown;
	if (!countdown) return false;
	return countdown.status === "frozen" || Date.now() >= countdown.endsAt;
}

function pointingAngle(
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

function handleNominationSeatPick(seatNumber: number): boolean {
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

const setupCharacterTypes = new Set(characterGroups.map(([type]) => type));

const setupReferenceCounts: Record<number, Record<string, number>> = {
	5: { innocent: 3, stranger: 0, henchman: 1, "boss-monster": 1 },
	6: { innocent: 3, stranger: 1, henchman: 1, "boss-monster": 1 },
	7: { innocent: 5, stranger: 0, henchman: 1, "boss-monster": 1 },
	8: { innocent: 5, stranger: 1, henchman: 1, "boss-monster": 1 },
	9: { innocent: 5, stranger: 2, henchman: 1, "boss-monster": 1 },
	10: { innocent: 7, stranger: 0, henchman: 2, "boss-monster": 1 },
	11: { innocent: 7, stranger: 1, henchman: 2, "boss-monster": 1 },
	12: { innocent: 7, stranger: 2, henchman: 2, "boss-monster": 1 },
	13: { innocent: 9, stranger: 0, henchman: 3, "boss-monster": 1 },
	14: { innocent: 9, stranger: 1, henchman: 3, "boss-monster": 1 },
	15: { innocent: 9, stranger: 2, henchman: 3, "boss-monster": 1 },
};

function referenceCountsFor(seatCount: number): Record<string, number> {
	const clamped = Math.min(15, Math.max(5, seatCount));
	return setupReferenceCounts[clamped] ?? setupReferenceCounts[12];
}

function allowedSetupCharacters(): CharacterToken[] {
	return app.packCharacters.filter((character) =>
		setupCharacterTypes.has(character.type),
	);
}

function toCharacterToken(character: CharacterToken): CharacterToken {
	return { id: character.id, name: character.name, type: character.type };
}

function renderSetupScreen(state: PublicTableState): HTMLElement {
	const screen = el("main", "setup-screen");
	screen.dataset.testid = "setup-screen";
	screen.dataset.step = app.setupStep ?? "characters";

	if (app.setupStep === "edition") {
		const panel = el("section", "setup-step-panel");
		panel.append(
			el("h2", undefined, "Select edition"),
			el(
				"p",
				"muted",
				`The script for this table is ${state.scriptName}.`,
			),
		);
		screen.append(panel);
		return screen;
	}

	if (app.setupStep === "rules") {
		const panel = el("section", "setup-step-panel");
		panel.append(
			el("h2", undefined, "Read the rules"),
			el(
				"p",
				"muted",
				"The storyteller runs the table and records what happens.",
			),
			el(
				"p",
				"muted",
				"Bag counts are a reference for this many players and are never enforced.",
			),
			el(
				"p",
				"muted",
				"Duplicates, off-script characters and extra tokens are always allowed.",
			),
		);
		screen.append(panel);
		return screen;
	}

	if (app.setupStep === "seats") {
		const editor = el("div", "seat-editor");
		editor.dataset.testid = "seat-editor";
		const header = el("div", "seat-editor-header");
		header.append(el("h2", undefined, "Seats"));
		const add = el("button", "secondary", "Add seat");
		add.type = "button";
		add.dataset.testid = "seat-editor-add";
		add.disabled = state.seatCount >= 20;
		add.addEventListener("click", () => sendCommand("seat.add", {}));
		const shuffle = el("button", "secondary", "Shuffle seats");
		shuffle.type = "button";
		shuffle.dataset.testid = "seat-editor-shuffle";
		shuffle.addEventListener("click", () => sendCommand("seat.shuffle", {}));
		const seatingLock = el(
			"button",
			"secondary",
			state.seatingLocked === true ? "Unlock seating" : "Lock seating",
		);
		seatingLock.type = "button";
		seatingLock.dataset.testid = "seat-editor-seating-lock";
		seatingLock.addEventListener("click", () =>
			sendCommand("seating.set", { locked: state.seatingLocked !== true }),
		);
		header.append(add, shuffle, seatingLock);
		editor.append(header);
		const list = el("div", "seat-editor-rows");
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			const occupant = state.participants.find(
				(p) => p.role === "player" && p.seatNumber === seatNumber,
			);
			const row = el("div", "seat-editor-row");
			row.dataset.testid = "seat-editor-row";
			row.dataset.seat = String(seatNumber);
			row.append(
				el("span", "seat-editor-number", String(seatNumber)),
				el("span", "seat-editor-name", occupant?.name ?? ""),
			);
			const up = el("button", "secondary seat-editor-button", "↑");
			up.type = "button";
			up.dataset.testid = "seat-editor-move-up";
			up.disabled = seatNumber === 1;
			up.setAttribute("aria-label", `Move seat ${seatNumber} up`);
			up.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "up" }),
			);
			const down = el("button", "secondary seat-editor-button", "↓");
			down.type = "button";
			down.dataset.testid = "seat-editor-move-down";
			down.disabled = seatNumber === state.seatCount;
			down.setAttribute("aria-label", `Move seat ${seatNumber} down`);
			down.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "down" }),
			);
			const remove = el("button", "secondary seat-editor-button", "Remove");
			remove.type = "button";
			remove.dataset.testid = "seat-editor-remove";
			remove.disabled = state.seatCount <= 5;
			remove.setAttribute("aria-label", `Remove seat ${seatNumber}`);
			remove.addEventListener("click", () =>
				sendCommand("seat.remove", { seatNumber }),
			);
			row.append(up, down, remove);
			list.append(row);
		}
		editor.append(list);
		screen.append(editor);
		return screen;
	}

	const allowed = allowedSetupCharacters();
	const setup = state.setup ?? { bag: [], bluffs: [null, null, null] };
	const layout = el("div", "setup-layout");

	const scriptPanel = el("aside", "setup-script");
	scriptPanel.append(el("h2", undefined, `Script: ${state.scriptName}`));
	for (const [type, headingText] of characterGroups) {
		const group = el("section", "setup-character-group");
		group.dataset.testid = "setup-character-group";
		group.dataset.type = type;
		group.append(el("h3", "setup-group-heading", headingText));
		for (const character of allowed.filter(
			(candidate) => candidate.type === type,
		)) {
			const selectedCount = setup.bag.filter(
				(token) => token.id === character.id,
			).length;
			const row = el(
				"div",
				`setup-character team-${character.type}${selectedCount > 0 ? " selected" : ""}`,
			);
			row.dataset.testid = "setup-character";
			row.dataset.characterId = character.id;
			row.dataset.type = character.type;
			row.append(
				el("span", "setup-team-dot"),
				el("span", "setup-character-name", character.name),
			);
			if (character.setupModifier === true) {
				const indicator = el("span", "setup-modifier-indicator", "!");
				indicator.dataset.testid = "setup-modifier-indicator";
				indicator.title = "Setup modifier";
				row.append(indicator);
			}
			if (character.bagDisabled === true) {
				row.append(el("span", "setup-never-bag", "never in the bag"));
			}
			if (selectedCount > 0) {
				row.append(
					el("span", "setup-selected-count", String(selectedCount)),
				);
			}
			const add = el("button", "setup-character-add", "+");
			add.type = "button";
			add.dataset.testid = "setup-character-add";
			add.dataset.characterId = character.id;
			add.setAttribute("aria-label", `Add ${character.name} to the bag`);
			add.addEventListener("click", () => {
				sendCommand("bag.add", {
					character: toCharacterToken(character),
				});
			});
			row.append(add);
			group.append(row);
		}
		scriptPanel.append(group);
	}
	layout.append(scriptPanel);

	const main = el("section", "setup-main");
	main.append(
		el(
			"h2",
			undefined,
			`Bag · ${setup.bag.length} ${setup.bag.length === 1 ? "token" : "tokens"} for ${state.seatCount} players`,
		),
	);
	const bag = el("div", "setup-bag");
	bag.dataset.testid = "setup-bag";
	if (setup.bag.length === 0) {
		bag.append(el("p", "muted", "No characters in the bag yet."));
	}
	for (const token of setup.bag) {
		const chip = el(
			"span",
			`setup-bag-chip team-${token.type}`,
		);
		chip.append(
			el("span", "setup-team-dot"),
			document.createTextNode(token.name),
		);
		chip.dataset.testid = "setup-bag-chip";
		chip.dataset.characterId = token.id;
		chip.draggable = true;
		chip.addEventListener("dragstart", (event) => {
			event.dataTransfer?.setData("text/plain", token.id);
			if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
		});
		bag.append(chip);
	}
	main.append(bag);

	const offScript = el("div", "setup-offscript");
	const nameInput = document.createElement("input");
	nameInput.dataset.testid = "bag-offscript-name";
	nameInput.setAttribute("aria-label", "Off-script character name");
	nameInput.placeholder = "Off-script character";
	const typeSelect = document.createElement("select");
	typeSelect.dataset.testid = "bag-offscript-type";
	typeSelect.setAttribute("aria-label", "Off-script character type");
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
	const addOffScript = el("button", "secondary", "Add off-script");
	addOffScript.type = "button";
	addOffScript.dataset.testid = "bag-offscript-add";
	addOffScript.addEventListener("click", () => {
		const name = nameInput.value.trim();
		if (!name) return;
		sendCommand("bag.add", {
			character: {
				id: slugify(name),
				name,
				type: typeSelect.value,
			},
		});
	});
	offScript.append(nameInput, typeSelect, addOffScript);
	main.append(offScript);

	const counts = el("div", "setup-counts");
	counts.dataset.testid = "setup-counts";
	counts.append(el("h3", undefined, "In the bag"));
	const expectedCounts = referenceCountsFor(state.seatCount);
	const countRow = el("div", "setup-counts-row");
	for (const [type, label] of [
		["innocent", "Innocents"],
		["stranger", "Strangers"],
		["henchman", "Henchmen"],
		["boss-monster", "Boss Monsters"],
	] as const) {
		const selected = setup.bag.filter((token) => token.type === type).length;
		const expected = expectedCounts[type] ?? 0;
		const cell = el("div", `setup-count team-${type}`);
		cell.dataset.testid = "setup-count";
		cell.dataset.type = type;
		cell.dataset.selected = String(selected);
		cell.dataset.expected = String(expected);
		const countLabel = el("span", "setup-count-label");
		countLabel.append(
			el("span", "setup-team-dot"),
			document.createTextNode(label),
		);
		cell.append(
			countLabel,
			el(
				"span",
				selected > expected ? "setup-count-value over" : "setup-count-value",
				`${selected} / ${expected}`,
			),
		);
		countRow.append(cell);
	}
	counts.append(
		countRow,
		el("p", "muted", `Standard for ${state.seatCount} (reference only)`),
	);
	main.append(counts);

	const bluffSection = el("section", "setup-bluffs");
	bluffSection.append(el("h3", undefined, "Boss Monster bluffs"));
	const bluffRow = el("div", "setup-bluff-row");
	for (let slot = 0; slot < 3; slot += 1) {
		const select = document.createElement("select");
		select.dataset.testid = "bluff-select";
		select.dataset.slot = String(slot);
		select.setAttribute("aria-label", `Boss Monster bluff ${slot + 1}`);
		const empty = document.createElement("option");
		empty.value = "";
		empty.textContent = "None";
		select.append(empty);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			select.append(option);
		}
		const current = setup.bluffs[slot] ?? null;
		if (current && !allowed.some((c) => c.id === current.id)) {
			const option = document.createElement("option");
			option.value = current.id;
			option.textContent = current.name;
			select.append(option);
		}
		select.value = current?.id ?? "";
		select.addEventListener("change", () => {
			const id = select.value;
			const character = allowed.find((candidate) => candidate.id === id);
			sendCommand("bluff.set", {
				slot,
				character: character ? toCharacterToken(character) : null,
			});
		});
		bluffRow.append(select);
	}
	bluffSection.append(
		bluffRow,
		el(
			"p",
			"muted",
			"Picked by hand. Sent when you wake the Boss Monster.",
		),
	);
	main.append(bluffSection);

	const standin = (() => {
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			const seatData = state.seats?.find(
				(seat) => seat.seatNumber === seatNumber,
			);
			const official = seatData?.character;
			const shown = seatData?.shownCharacter ?? official;
			if (!official || !shown || shown.id === official.id) continue;
			const packCharacter = app.packCharacters.find(
				(candidate) => candidate.id === official.id,
			);
			if (packCharacter?.bagDisabled !== true) continue;
			const occupant = state.participants.find(
				(p) => p.role === "player" && p.seatNumber === seatNumber,
			);
			return {
				shown,
				official,
				playerName: occupant?.name ?? "",
			};
		}
		return null;
	})();
	if (standin) {
		const note = el(
			"p",
			"setup-standin-note",
			`The ${standin.shown.name} token stands in for the ${standin.official.name}: ${standin.playerName} will think they are the ${standin.shown.name}.`,
		);
		note.dataset.testid = "setup-standin-note";
		main.append(note);
	}

	const actions = el("div", "setup-actions");
	const draw = el("button", "primary", "Draw randomly");
	draw.type = "button";
	draw.dataset.testid = "draw-randomly";
	draw.addEventListener("click", () => sendCommand("bag.draw", {}));
	const distribute = el("button", "primary", "Distribute characters");
	distribute.type = "button";
	distribute.dataset.testid = "distribute-characters";
	distribute.disabled = state.distributed === true;
	distribute.addEventListener("click", () => sendCommand("distribute", {}));
	actions.append(draw, distribute);
	main.append(actions);

	const seats = el("section", "setup-seats");
	seats.append(el("h2", undefined, "Seats"));
	const seatsList = el("div", "setup-seat-list");
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find(
			(seat) => seat.seatNumber === seatNumber,
		);
		const official = seatData?.character;
		const shown = seatData?.shownCharacter ?? official;
		const shownMatchesOfficial =
			!official || !shown || shown.id === official.id;
		const row = el("div", "setup-seat-row");
		row.dataset.testid = "setup-seat-row";
		row.dataset.seat = String(seatNumber);
		row.addEventListener("dragover", (event) => {
			event.preventDefault();
		});
		row.addEventListener("drop", (event) => {
			event.preventDefault();
			const id = event.dataTransfer?.getData("text/plain") ?? "";
			const token = setup.bag.find((candidate) => candidate.id === id);
			if (!token) return;
			sendCommand("character.assign", {
				seatNumber,
				character: toCharacterToken(token),
			});
		});
		const officialText = el(
			"span",
			"setup-seat-official",
			official?.name ?? "",
		);
		officialText.dataset.testid = "setup-seat-official";
		if (official) officialText.dataset.characterId = official.id;
		const shownText = el(
			"span",
			"setup-seat-shown",
			!official
				? ""
				: shownMatchesOfficial
					? "same"
					: (shown?.name ?? ""),
		);
		shownText.dataset.testid = "setup-seat-shown";
		if (shown) shownText.dataset.characterId = shown.id;
		const officialSelect = document.createElement("select");
		officialSelect.dataset.testid = "setup-seat-official-select";
		officialSelect.className = "setup-seat-select";
		officialSelect.setAttribute(
			"aria-label",
			`Official token for seat ${seatNumber}`,
		);
		const noneOption = document.createElement("option");
		noneOption.value = "";
		noneOption.textContent = "None";
		officialSelect.append(noneOption);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			officialSelect.append(option);
		}
		if (official && !allowed.some((c) => c.id === official.id)) {
			const option = document.createElement("option");
			option.value = official.id;
			option.textContent = official.name;
			officialSelect.append(option);
		}
		officialSelect.value = official?.id ?? "";
		officialSelect.addEventListener("change", () => {
			const id = officialSelect.value;
			const chosen =
				id === ""
					? undefined
					: id === official?.id
						? official
						: allowed.find((character) => character.id === id);
			if (!chosen) {
				sendCommand("character.assign", { seatNumber, character: null });
				return;
			}
			const payload: Record<string, unknown> = {
				seatNumber,
				character: toCharacterToken(chosen),
			};
			if (!shownMatchesOfficial && shown) {
				payload.shownCharacter = toCharacterToken(shown);
			}
			sendCommand("character.assign", payload);
		});
		const shownSelect = document.createElement("select");
		shownSelect.dataset.testid = "setup-seat-shown-select";
		shownSelect.className = "setup-seat-select";
		shownSelect.setAttribute(
			"aria-label",
			`Shown token for seat ${seatNumber}`,
		);
		const sameOption = document.createElement("option");
		sameOption.value = "";
		sameOption.textContent = "same";
		shownSelect.append(sameOption);
		for (const character of allowed) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			shownSelect.append(option);
		}
		if (shown && !allowed.some((c) => c.id === shown.id)) {
			const option = document.createElement("option");
			option.value = shown.id;
			option.textContent = shown.name;
			shownSelect.append(option);
		}
		shownSelect.value = shownMatchesOfficial ? "" : (shown?.id ?? "");
		shownSelect.addEventListener("change", () => {
			if (!official) return;
			const id = shownSelect.value;
			if (id === "") {
				sendCommand("character.assign", {
					seatNumber,
					character: toCharacterToken(official),
				});
				return;
			}
			const chosen =
				id === shown?.id
					? shown
					: allowed.find((character) => character.id === id);
			if (!chosen) return;
			sendCommand("character.assign", {
				seatNumber,
				character: toCharacterToken(official),
				shownCharacter: toCharacterToken(chosen),
			});
		});
		const rowChildren = [
			el("span", "setup-seat-number", String(seatNumber)),
			el("span", "setup-seat-player", occupant?.name ?? ""),
			officialText,
			shownText,
			officialSelect,
			shownSelect,
		];
		if (seatData?.acknowledged === true) {
			const ack = el("span", "setup-seat-ack", "Acknowledged");
			ack.dataset.testid = "setup-seat-ack";
			rowChildren.push(ack);
		}
		row.append(...rowChildren);
		seatsList.append(row);
	}
	seats.append(seatsList);
	layout.append(main, seats);
	screen.append(layout);
	return screen;
}

const nightIcons: ReadonlyArray<{ id: string; label: string }> = [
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

const nightHeadings: ReadonlyArray<{ slug: string; label: string }> = [
	{ slug: "use-your-ability", label: "Use your ability?" },
	{ slug: "make-a-choice", label: "Make a choice" },
	{
		slug: "these-characters-are-not-in-play",
		label: "These characters are not in play",
	},
	{ slug: "this-is-the-boss-monster", label: "This is the Boss Monster" },
	{ slug: "these-are-your-henchmen", label: "These are your Henchmen" },
	{ slug: "you-are", label: "You are" },
	{ slug: "this-player-is", label: "This player is" },
	{
		slug: "this-character-selected-you",
		label: "This character selected you",
	},
];

function nightChipLabel(chip: CardChip): string {
	if (chip.kind === "icon") {
		return nightIcons.find((icon) => icon.id === chip.icon)?.label ?? chip.icon;
	}
	if (chip.kind === "card") return chip.heading;
	if (chip.kind === "text") return chip.text;
	if (chip.kind === "grimoire") return "The Grimoire";
	return chip.name;
}

function nightChipDisplay(chip: CardChip): string {
	const label = nightChipLabel(chip);
	if (chip.kind !== "card" || chip.values.length === 0) return label;
	return [label, ...chip.values.map(nightChipLabel)].join(" ");
}

function nightHeadingValues(
	slug: string,
	state: PublicTableState,
	seatNumber: number,
): CardChip[] {
	const seated = state.participants
		.filter(
			(participant): participant is PublicParticipant & { seatNumber: number } =>
				participant.role === "player" && participant.seatNumber !== null,
		)
		.sort((a, b) => a.seatNumber - b.seatNumber);
	const seatOf = (number: number) =>
		state.seats?.find((seat) => seat.seatNumber === number);
	if (slug === "these-are-your-henchmen") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "henchman",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "this-is-the-boss-monster") {
		return seated
			.filter(
				(participant) =>
					seatOf(participant.seatNumber)?.character?.type === "boss-monster",
			)
			.map((participant) => ({ kind: "player", name: participant.name }));
	}
	if (slug === "these-characters-are-not-in-play") {
		return (state.setup?.bluffs ?? [])
			.filter((token): token is CharacterToken => token !== null)
			.map((token) => ({ kind: "character", name: token.name }));
	}
	if (slug === "you-are") {
		const character =
			seatOf(seatNumber)?.shownCharacter ?? seatOf(seatNumber)?.character;
		return character ? [{ kind: "character", name: character.name }] : [];
	}
	return [];
}

function nightReminderWarning(reminders: Reminder[]): string | null {
	for (const reminder of reminders) {
		if (/drunk|poison/i.test(reminder.text)) return reminder.text;
		const effects = JSON.stringify(reminder.effects ?? {});
		if (/drunk|poison/i.test(effects)) {
			return reminder.text || (/drunk/i.test(effects) ? "Drunk" : "Poisoned");
		}
	}
	return null;
}

function appendNightReminderText(container: HTMLElement, text: string): void {
	const keywordPattern =
		/\b(Boss Monsters?|Henchmen|Henchman|Innocents?|Strangers?|Drifters?)\b/g;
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

function grimoireSnapshotFromTable(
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

function renderGrimoireCopyOverlay(
	snapshot: GrimoireSnapshot,
	editor: {
		snapshot: GrimoireSnapshot;
		picker:
			| { kind: "seat"; seatIndex: number }
			| { kind: "bluff"; index: number }
			| null;
	} | null,
	playerInfo?: { nightNumber: number },
): HTMLElement {
	const overlay = el(
		"div",
		editor ? "grimoire-copy-overlay" : "grimoire-copy-overlay player",
	);
	overlay.dataset.testid = "grimoire-copy-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "The Grimoire");
	const panel = el("section", "grimoire-copy");
	const title = el("h2", "grimoire-copy-title", "The Grimoire");
	title.dataset.testid = "grimoire-copy-title";
	panel.append(title);
	let subtitle = "Changes here never touch the real grimoire.";
	if (editor) {
		const recipient = app.nightCardDialog?.recipients[0];
		const recipientSeat = recipient
			? app.current?.state.seats?.find(
					(seat) => seat.seatNumber === recipient.seatNumber,
				)
			: undefined;
		const characterName = recipientSeat?.character?.name;
		if (recipient && characterName) {
			subtitle = `Copy for ${recipient.name} (${characterName}). Changes here never touch the real grimoire.`;
		} else if (recipient) {
			subtitle = `Copy for ${recipient.name}. Changes here never touch the real grimoire.`;
		}
	} else {
		const storyteller = app.current?.state.storytellerName ?? "the storyteller";
		subtitle = `Sent by ${storyteller}, night ${playerInfo?.nightNumber ?? 1}. Read only.`;
	}
	panel.append(el("p", "grimoire-copy-subtitle", subtitle));

	const board = el("div", "grimoire-copy-board");
	board.dataset.testid = "grimoire-copy-board";
	const arena = el("div", "grimoire-copy-arena");
	const totalSeats = Math.max(1, snapshot.seats.length);
	for (const [seatIndex, seat] of snapshot.seats.entries()) {
		const seatEl = el("div", "grimoire-copy-seat");
		seatEl.dataset.testid = "grimoire-copy-seat";
		seatEl.dataset.seat = String(seat.seatNumber);
		const angle = -Math.PI / 2 + (2 * Math.PI * seatIndex) / totalSeats;
		seatEl.style.setProperty("--x", `${50 + 42 * Math.cos(angle)}%`);
		seatEl.style.setProperty("--y", `${50 + 37 * Math.sin(angle)}%`);
		const openPicker = () => {
			if (!editor) return;
			editor.picker = { kind: "seat", seatIndex };
			renderJoinedView();
		};
		const editing =
			editor?.picker?.kind === "seat" &&
			editor.picker.seatIndex === seatIndex;
		if (seat.character) {
			const token = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-token",
					`team-${seat.character.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				seat.character.name,
			);
			token.dataset.testid = "grimoire-copy-token";
			token.dataset.characterId = seat.character.id;
			if (token instanceof HTMLButtonElement) {
				token.type = "button";
				token.addEventListener("click", openPicker);
			}
			seatEl.append(token);
		} else if (editor) {
			const empty = el(
				"button",
				editing ? "grimoire-copy-empty editing" : "grimoire-copy-empty",
				"Empty",
			);
			empty.type = "button";
			empty.addEventListener("click", openPicker);
			seatEl.append(empty);
		}
		if (seat.reminders.length > 0) {
			const reminders = el("div", "grimoire-copy-reminders");
			for (const reminder of seat.reminders) {
				const chip = el(
					"span",
					reminder.kind === "custom"
						? "grimoire-copy-reminder custom"
						: "grimoire-copy-reminder",
					reminder.text,
				);
				chip.dataset.testid = "grimoire-copy-reminder";
				chip.dataset.reminderText = reminder.text;
				reminders.append(chip);
			}
			seatEl.append(reminders);
		}
		arena.append(seatEl);
	}

	if (snapshot.bluffs.length > 0) {
		const bluffs = el("div", "grimoire-bluffs");
		bluffs.dataset.testid = "grimoire-bluffs";
		bluffs.append(el("h3", "grimoire-bluffs-title", "Bluffs"));
		const list = el("div", "grimoire-bluff-list");
		for (const [index, bluff] of snapshot.bluffs.entries()) {
			const editing =
				editor?.picker?.kind === "bluff" && editor.picker.index === index;
			const node = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-bluff",
					`team-${bluff.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				bluff.name,
			);
			node.dataset.testid = "grimoire-copy-bluff";
			node.dataset.characterId = bluff.id;
			if (node instanceof HTMLButtonElement) {
				node.type = "button";
				node.addEventListener("click", () => {
					if (!editor) return;
					editor.picker = { kind: "bluff", index };
					renderJoinedView();
				});
			}
			list.append(node);
		}
		bluffs.append(list);
		arena.append(bluffs);
	}
	board.append(arena);
	panel.append(board);

	if (editor?.picker) {
		const target = editor.picker;
		const closePicker = () => {
			editor.picker = null;
			renderJoinedView();
		};
		const picker = el("div", "grimoire-copy-picker");
		picker.dataset.testid = "grimoire-copy-picker";
		picker.append(el("h3", undefined, "Choose character"));
		const options = el("div", "grimoire-copy-options");
		for (const character of app.packCharacters) {
			const option = el(
				"button",
				"grimoire-copy-character-option",
				character.name,
			);
			option.type = "button";
			option.dataset.testid = "grimoire-copy-character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => {
				const token = {
					id: character.id,
					name: character.name,
					type: character.type,
				};
				if (target.kind === "seat") {
					const seat = editor.snapshot.seats[target.seatIndex];
					if (seat) {
						const previous = seat.character;
						const staleReminders = new Set(
							previous
								? (app.packCharacters.find(
										(character) => character.id === previous.id,
									)?.reminders ?? [])
								: [],
						);
						seat.character = token;
						seat.reminders = seat.reminders.filter(
							(reminder) =>
								reminder.kind !== "character" ||
								!staleReminders.has(reminder.text),
						);
					}
				} else {
					editor.snapshot.bluffs[target.index] = token;
				}
				closePicker();
			});
			options.append(option);
		}
		picker.append(options);
		const cancel = el(
			"button",
			"secondary grimoire-copy-picker-cancel",
			"Cancel",
		);
		cancel.type = "button";
		cancel.dataset.testid = "grimoire-copy-picker-cancel";
		cancel.addEventListener("click", () => {
			if (target.kind === "seat") {
				const seat = editor.snapshot.seats[target.seatIndex];
				if (seat) {
					seat.character = null;
				}
			} else {
				editor.snapshot.bluffs.splice(target.index, 1);
			}
			closePicker();
		});
		picker.append(cancel);

		if (target.kind === "seat") {
			const seat = editor.snapshot.seats[target.seatIndex];
			if (seat) {
				if (seat.reminders.length > 0) {
					const existing = el(
						"div",
						"grimoire-copy-existing-reminders",
					);
					for (const [reminderIndex, reminder] of seat.reminders.entries()) {
						const remove = el(
							"button",
							"grimoire-copy-reminder-remove",
							`× ${reminder.text}`,
						);
						remove.type = "button";
						remove.dataset.testid = "grimoire-copy-reminder-remove";
						remove.dataset.reminderText = reminder.text;
						remove.addEventListener("click", () => {
							seat.reminders.splice(reminderIndex, 1);
							closePicker();
						});
						existing.append(remove);
					}
					picker.append(existing);
				}
				const reminderOptions = el(
					"div",
					"grimoire-copy-reminder-options",
				);
				const inPlay = new Set(
					editor.snapshot.seats
						.map((copySeat) => copySeat.character?.id)
						.filter(
							(id): id is string => typeof id === "string",
						),
				);
				const seen = new Set<string>();
				const addReminderOption = (
					kind: "character" | "global",
					text: string,
				) => {
					const key = `${kind}:${text}`;
					if (seen.has(key)) return;
					seen.add(key);
					const option = el(
						"button",
						"grimoire-copy-reminder-option",
						text,
					);
					option.type = "button";
					option.dataset.testid = "grimoire-copy-reminder-option";
					option.dataset.reminderText = text;
					option.addEventListener("click", () => {
						seat.reminders.push({ text, kind });
						closePicker();
					});
					reminderOptions.append(option);
				};
				for (const character of app.packCharacters) {
					if (!inPlay.has(character.id)) continue;
					for (const reminder of character.reminders ?? []) {
						addReminderOption("character", reminder);
					}
				}
				for (const character of app.packCharacters) {
					for (const reminder of character.globalReminders ?? []) {
						addReminderOption("global", reminder);
					}
				}
				if (reminderOptions.childElementCount > 0) {
					picker.append(reminderOptions);
				}
			}
		}
		panel.append(picker);
	}

	const footer = el("div", "grimoire-copy-footer");
	if (editor) {
		const save = el("button", "primary grimoire-copy-save", "Save");
		save.type = "button";
		save.dataset.testid = "grimoire-copy-save";
		save.addEventListener("click", () => {
			if (!app.nightCardDialog || !app.grimoireCopyEditor) return;
			app.nightCardDialog.message.push({
				kind: "grimoire",
				snapshot: app.grimoireCopyEditor.snapshot,
			});
			app.grimoireCopyEditor = null;
			renderJoinedView();
		});
		const cancel = el("button", "secondary grimoire-copy-cancel", "Cancel");
		cancel.type = "button";
		cancel.dataset.testid = "grimoire-copy-cancel";
		cancel.addEventListener("click", () => {
			app.grimoireCopyEditor = null;
			renderJoinedView();
		});
		footer.append(save, cancel);
	} else {
		const close = el("button", "secondary grimoire-copy-close", "Close");
		close.type = "button";
		close.dataset.testid = "grimoire-copy-close";
		close.addEventListener("click", () => {
			app.playerGrimoireCopy = null;
			renderJoinedView();
		});
		footer.append(close);
	}
	panel.append(footer);
	overlay.append(panel);
	return overlay;
}

function renderPlayerNightCard(state: PublicTableState): HTMLElement {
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

function renderNightCard(state: PublicTableState): HTMLElement {
	const dialog = app.nightCardDialog;
	const overlay = el("div", "night-card-overlay");
	if (!dialog) return overlay;
	const card = el("section", "night-card");
	card.dataset.testid = "night-card";
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-label", "Night card");

	const header = el("div", "night-card-header");
	const headingGroup = el("div", "night-card-heading-group");
	const title = el("h2", "night-card-title", "Wake");
	title.dataset.testid = "night-card-title";
	headingGroup.append(title);
	for (const recipient of dialog.recipients) {
		const chip = el(
			"span",
			"night-card-recipient",
			recipient.name,
		);
		chip.dataset.testid = "night-card-recipient";
		chip.dataset.seat = String(recipient.seatNumber);
		headingGroup.append(chip);
	}
	const addRecipient = el("button", "night-card-add-recipient", "+");
	addRecipient.type = "button";
	addRecipient.dataset.testid = "night-card-add-recipient";
	addRecipient.setAttribute("aria-label", "Add recipient");
	addRecipient.addEventListener("click", () => {
		if (!app.nightCardDialog) return;
		app.nightCardDialog.pickerOpen = !app.nightCardDialog.pickerOpen;
		renderJoinedView();
	});
	headingGroup.append(addRecipient);
	const close = el("button", "night-card-close", "×");
	close.type = "button";
	close.dataset.testid = "night-card-close";
	close.setAttribute("aria-label", "Close night card");
	close.addEventListener("click", () => {
		app.nightCardDialog = null;
		app.grimoireCopyEditor = null;
		renderJoinedView();
	});
	header.append(headingGroup, close);
	card.append(header);

	if (dialog.pickerOpen) {
		const picker = el("div", "night-card-recipient-picker");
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
			option.dataset.testid = "night-card-recipient-option";
			option.dataset.seat = String(candidate.seatNumber);
			option.addEventListener("click", () => {
				if (!app.nightCardDialog) return;
				app.nightCardDialog.recipients.push({
					name: candidate.name,
					seatNumber: candidate.seatNumber,
				});
				app.nightCardDialog.pickerOpen = false;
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
		...(packCharacter?.globalReminders ?? []),
	];
	if (reminderLabels.length > 0) {
		const reminder = el("p", "night-reminder");
		reminder.dataset.testid = "night-reminder";
		appendNightReminderText(reminder, reminderLabels.join(" · "));
		card.append(reminder);
	}
	const warning = nightReminderWarning(seatData?.reminders ?? []);
	if (warning !== null) {
		const line = el("p", "night-card-warning", `Warning: ${warning}`);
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
		history.dataset.testid = "night-card-history";
		const nights = [...new Set(sentCards.map((sent) => sent.nightNumber))].sort(
			(a, b) => a - b,
		);
		for (const night of nights) {
			const group = el("div", "night-card-history-group");
			group.dataset.testid = "night-card-history-group";
			group.dataset.night = String(night);
			group.append(
				el("h3", "night-card-history-title", `Night ${night}`),
			);
			for (const sent of sentCards.filter(
				(candidate) => candidate.nightNumber === night,
			)) {
				const entry = el("div", "night-card-sent-entry");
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
				statusEl.dataset.testid = "night-card-entry-status";
				entry.append(
					statusEl,
					el(
						"span",
						"night-card-entry-message",
						sent.message.map(nightChipDisplay).join(" "),
					),
				);
				for (const answer of sent.answers ?? []) {
					const reply = el(
						"div",
						"night-card-reply-entry",
						answer.message.map(nightChipLabel).join(" "),
					);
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
	messageRow.append(el("span", "night-message-label", "New message"));
	const chips = el("div", "night-message-chips");
	for (const [chipIndex, messageChip] of dialog.message.entries()) {
		const chip = el(
			"span",
			messageChip.kind === "grimoire"
				? "night-message-chip grimoire"
				: "night-message-chip",
		);
		chip.dataset.testid = "night-message-chip";
		const label = nightChipLabel(messageChip);
		chip.dataset.chipLabel = label;
		chip.append(el("span", "night-message-chip-label", label));
		if (messageChip.kind === "card") {
			for (const [valueIndex, value] of messageChip.values.entries()) {
				if (value.kind !== "player" && value.kind !== "character") continue;
				const suggestion = el("span", "night-card-suggestion");
				suggestion.dataset.testid = "night-card-suggestion";
				suggestion.dataset.name = value.name;
				suggestion.append(
					el("span", "night-card-suggestion-name", value.name),
				);
				const remove = el("button", "night-card-suggestion-remove", "×");
				remove.type = "button";
				remove.dataset.testid = "night-card-suggestion-remove";
				remove.setAttribute("aria-label", `Remove ${value.name}`);
				remove.addEventListener("click", () => {
					if (!app.nightCardDialog) return;
					const target = app.nightCardDialog.message[chipIndex];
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
	clear.dataset.testid = "night-message-clear";
	clear.setAttribute("aria-label", "Clear message");
	clear.addEventListener("click", () => {
		if (!app.nightCardDialog) return;
		app.nightCardDialog.message = [];
		renderJoinedView();
	});
	messageRow.append(chips, clear);
	card.append(messageRow);

	const iconRow = el("div", "night-icon-row");
	for (const icon of nightIcons) {
		const button = el("button", "night-icon", icon.label);
		button.type = "button";
		button.dataset.testid = "night-icon";
		button.dataset.icon = icon.id;
		button.setAttribute("aria-label", icon.label);
		button.addEventListener("click", () => {
			if (!app.nightCardDialog) return;
			app.nightCardDialog.message.push({ kind: "icon", icon: icon.id });
			renderJoinedView();
		});
		iconRow.append(button);
	}
	card.append(iconRow);

	if (official && packCharacter?.flags?.includes("grimoire")) {
		const showGrimoire = el(
			"button",
			"night-show-grimoire",
			`${official.name}: Show Grimoire`,
		);
		showGrimoire.type = "button";
		showGrimoire.dataset.testid = "night-show-grimoire";
		showGrimoire.addEventListener("click", () => {
			app.grimoireCopyEditor = {
				snapshot: grimoireSnapshotFromTable(state),
				picker: null,
			};
			renderJoinedView();
		});
		card.append(showGrimoire);
	}

	const headingRow = el("div", "night-card-heading-row");
	for (const heading of nightHeadings) {
		const button = el("button", "night-card-heading", heading.label);
		button.type = "button";
		button.dataset.testid = "night-card-heading";
		button.dataset.heading = heading.slug;
		button.addEventListener("click", () => {
			if (!app.nightCardDialog) return;
			app.nightCardDialog.message.push({
				kind: "card",
				heading: heading.label,
				values: nightHeadingValues(
					heading.slug,
					state,
					dialog.seatNumber,
				),
			});
			renderJoinedView();
		});
		headingRow.append(button);
	}
	card.append(headingRow);

	const footer = el("div", "night-card-footer");
	const send = el("button", "primary night-card-send", "Send");
	send.type = "button";
	send.dataset.testid = "night-card-send";
	send.disabled =
		dialog.message.length === 0 || app.pendingNightCardSendId !== null;
	send.addEventListener("click", () => {
		if (
			!app.nightCardDialog ||
			app.nightCardDialog.message.length === 0 ||
			app.pendingNightCardSendId !== null
		) {
			return;
		}
		app.pendingNightCardSendId = sendCommand("night-card.send", {
			recipientNames: app.nightCardDialog.recipients.map(
				(recipient) => recipient.name,
			),
			message: app.nightCardDialog.message,
		});
		send.disabled = true;
	});
	footer.append(send);
	card.append(footer);

	overlay.append(card);
	return overlay;
}

function formatTimerRemaining(ms: number): string {
	const total = Math.ceil(Math.max(0, ms) / 1000);
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function playTimerBeep(): void {
	const beep = new Audio(
		"data:audio/wav;base64,UklGRtQEAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YbAEAACAgIKDgX55d3l/h42NhntwbHB9jJeYjXpoYGZ5kKGjlHphVVx0k6qvnXxcSlFulbO6p39XQEVnlbvGsYRTNjlek8HSvYpRLC1UkcfdyZJRJCBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r+AQB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv4BAHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1Af7/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUCAv+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139uubTYiOG6r0tOudUItPmyhxsmse045RGqYur+of1hFTGqRrrWjg2JQVWyLo6qehWtcXm+GmZ+XhXJnaHOCj5OPhHlycniAhoiGgX58fX8=",
	);
	void beep.play().catch(() => {
		// Audio may be unavailable; the visual countdown still finishes.
	});
}

function updateTimerDisplayElement(display: HTMLElement): void {
	const previousStatus = display.dataset.status;
	const endsRaw = display.dataset.endsAt;
	const endsAt = endsRaw === undefined ? null : Number(endsRaw);
	const hasEnds = endsAt !== null && Number.isFinite(endsAt);
	const remainingMs = hasEnds
		? Math.max(0, (endsAt as number) - Date.now())
		: Math.max(0, Number(display.dataset.remainingMs) || 0);
	const status =
		remainingMs <= 0
			? "finished"
			: hasEnds
				? "running"
				: "paused";
	display.dataset.status = status;
	const time = display.querySelector<HTMLElement>(".timer-time");
	if (time) time.textContent = formatTimerRemaining(remainingMs);
	if (
		previousStatus !== undefined &&
		previousStatus !== "finished" &&
		status === "finished" &&
		display.dataset.sound === "true"
	) {
		const key = display.dataset.timerKey ?? "";
		if (app.timerBeepedKey !== key) {
			app.timerBeepedKey = key;
			playTimerBeep();
		}
	}
}

function updateTimerDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="timer-display"]',
	)) {
		updateTimerDisplayElement(display);
	}
}

function updatePointingCountdownDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="pointing-countdown-display"]',
	)) {
		const endsAt = Number(display.dataset.endsAt);
		if (!Number.isFinite(endsAt)) continue;
		if (Date.now() >= endsAt) {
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

function renderTimerDisplay(timer: TimerView): HTMLElement {
	const display = el("div", "timer-display");
	display.dataset.testid = "timer-display";
	if (timer.title) {
		display.append(el("span", "timer-title", timer.title));
	}
	const time = el("span", "timer-time");
	display.append(time);
	display.dataset.remainingMs = String(timer.remainingMs);
	display.dataset.sound = timer.sound ? "true" : "false";
	display.dataset.timerKey = `${timer.startedAt}:${timer.durationMs}`;
	display.dataset.status = timer.status;
	if (timer.endsAt !== null) display.dataset.endsAt = String(timer.endsAt);
	updateTimerDisplayElement(display);
	return display;
}

function renderTimerDialog(state: PublicTableState): HTMLElement {
	const dialogState = app.timerDialog;
	const overlay = el("div", "token-editor-overlay");
	if (!dialogState) return overlay;
	const dialog = el("section", "token-editor timer-dialog");
	dialog.dataset.testid = "timer-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Timer");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Timer"));
	dialog.append(header);

	const minutesLabel = el("label", "timer-field");
	minutesLabel.append(el("span", undefined, "Minutes"));
	const minutesInput = document.createElement("input");
	minutesInput.type = "number";
	minutesInput.min = "0";
	minutesInput.max = "60";
	minutesInput.step = "any";
	minutesInput.dataset.testid = "timer-minutes";
	minutesInput.value = dialogState.minutes;
	minutesInput.addEventListener("input", () => {
		if (app.timerDialog) app.timerDialog.minutes = minutesInput.value;
	});
	minutesLabel.append(minutesInput);
	dialog.append(minutesLabel);

	const titleLabel = el("label", "timer-field");
	titleLabel.append(el("span", undefined, "Title"));
	const titleInput = document.createElement("input");
	titleInput.type = "text";
	titleInput.dataset.testid = "timer-title";
	titleInput.value = dialogState.title;
	titleInput.addEventListener("input", () => {
		if (app.timerDialog) app.timerDialog.title = titleInput.value;
	});
	titleLabel.append(titleInput);
	dialog.append(titleLabel);

	const soundLabel = el("label", "timer-check");
	const soundInput = document.createElement("input");
	soundInput.type = "checkbox";
	soundInput.dataset.testid = "timer-sound";
	soundInput.checked = dialogState.sound;
	soundInput.addEventListener("change", () => {
		if (app.timerDialog) app.timerDialog.sound = soundInput.checked;
	});
	soundLabel.append(soundInput, document.createTextNode(" Sound at zero"));
	dialog.append(soundLabel);

	const pauseLabel = el("label", "timer-check");
	const pauseInput = document.createElement("input");
	pauseInput.type = "checkbox";
	pauseInput.dataset.testid = "timer-pause-during-nominations";
	pauseInput.checked = dialogState.pauseDuringNominations;
	pauseInput.addEventListener("change", () => {
		if (app.timerDialog) {
			app.timerDialog.pauseDuringNominations = pauseInput.checked;
		}
	});
	pauseLabel.append(
		pauseInput,
		document.createTextNode(" Pause during nominations and votes"),
	);
	dialog.append(pauseLabel);

	const actions = el("div", "timer-actions");
	const start = el("button", "primary", "Start timer");
	start.type = "button";
	start.dataset.testid = "start-timer";
	start.addEventListener("click", () => {
		if (!app.timerDialog) return;
		const minutes = Number(app.timerDialog.minutes);
		if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60) return;
		const durationSeconds = Math.round(minutes * 60);
		if (durationSeconds < 1) return;
		const title = app.timerDialog.title.trim();
		sendCommand("timer.start", {
			durationSeconds,
			...(title ? { title } : {}),
			sound: app.timerDialog.sound,
			pauseDuringNominations: app.timerDialog.pauseDuringNominations,
		});
		app.timerDialog = null;
		renderJoinedView();
	});
	actions.append(start);
	if (state.timer) {
		const cancel = el("button", "secondary", "Cancel timer");
		cancel.type = "button";
		cancel.dataset.testid = "cancel-timer";
		cancel.addEventListener("click", () => {
			sendCommand("timer.cancel", {});
			app.timerDialog = null;
			renderJoinedView();
		});
		actions.append(cancel);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderRecallIndicator(): HTMLElement {
	const indicator = el(
		"div",
		"recall-indicator",
		"Gong — Return to the town square",
	);
	indicator.dataset.testid = "recall-indicator";
	indicator.setAttribute("role", "status");
	return indicator;
}

function attachHandDrag(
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

function renderPointingCenter(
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

function renderPointingPanel(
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

function renderGhostVotesPanel(seatNumber: number): HTMLElement {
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

function renderNominationsPanel(state: PublicTableState): HTMLElement {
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

function renderNominationClock(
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
	return clock;
}

function renderNominationPanel(state: PublicTableState): HTMLElement {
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

function renderVoteCard(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const nomination = state.nomination;
	const card = el("section", "vote-card");
	card.dataset.testid = "vote-card";
	card.setAttribute("aria-label", "Vote");
	if (!nomination) return card;
	card.dataset.marked = nomination.marked === true ? "true" : "false";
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
			ownVote === undefined ||
			ownVote.counted ||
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

function renderNominationRequest(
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

function renderVictoryBanner(
	victory: VictoryView,
	role: TokenRole,
): HTMLElement {
	const banner = el("section", "victory-banner");
	banner.dataset.testid = "victory-banner";
	banner.dataset.winner = victory.winner;
	banner.setAttribute("role", "status");
	const title = el("h2", "victory-title", victory.title);
	title.dataset.testid = "victory-title";
	banner.append(title);
	if (role === "storyteller") {
		const dismiss = el("button", "victory-dismiss", "Dismiss");
		dismiss.type = "button";
		dismiss.dataset.testid = "victory-dismiss";
		dismiss.addEventListener("click", () => {
			sendCommand("victory.hide", {});
		});
		banner.append(dismiss);
	}
	return banner;
}

function renderGameResultPanel(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor game-result-panel");
	dialog.dataset.testid = "game-result-panel";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Game result");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Game result"));
	dialog.append(header);
	const actions = el("div", "game-result-actions");
	for (const [winner, label] of [
		["good", "Good Wins"],
		["evil", "Evil Wins"],
	] as const) {
		const button = el("button", "secondary", label);
		button.type = "button";
		button.dataset.testid =
			winner === "good" ? "victory-good" : "victory-evil";
		button.addEventListener("click", () => {
			sendCommand("victory.show", { winner });
			app.victoryPanelOpen = false;
			renderJoinedView();
		});
		actions.append(button);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderNewGameDialog(): HTMLElement {
	const overlay = el("div", "token-editor-overlay");
	const dialog = el("section", "token-editor new-game-dialog");
	dialog.dataset.testid = "new-game-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "New game");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "New game"));
	dialog.append(header);
	const field = el("label", "timer-field");
	field.append(el("span", undefined, "Script and pack"));
	const select = document.createElement("select");
	select.dataset.testid = "new-game-pack";
	const option = document.createElement("option");
	option.value = "issues-arising";
	option.textContent = "Issues Arising";
	select.append(option);
	field.append(select);
	dialog.append(field);
	const actions = el("div", "timer-actions");
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.dataset.testid = "cancel-new-game";
	cancel.addEventListener("click", () => {
		app.newGameDialogOpen = false;
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Start new game");
	confirm.type = "button";
	confirm.dataset.testid = "confirm-new-game";
	confirm.addEventListener("click", () => {
		sendCommand("game.new", { packId: select.value });
		app.newGameDialogOpen = false;
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}

function renderRevealPanel(
	reveal: RevealView,
	seatCount: number,
): HTMLElement {
	const shown = reveal.revealedSeats.length;
	const shownLabel = `${shown} seat${shown === 1 ? "" : "s"} shown`;
	const supporting =
		reveal.phase === "countdown"
			? "Get ready — the grimoire will be revealed clockwise."
			: reveal.phase === "complete"
				? `${shownLabel}.`
				: `${shownLabel}. Click a hidden seat to reveal it.`;
	const panel = el("section", "reveal-panel");
	panel.dataset.testid = "reveal-panel";
	panel.dataset.phase = reveal.phase;
	panel.setAttribute("role", "status");
	panel.setAttribute("aria-live", "polite");
	panel.dataset.shownSeats = String(shown);
	panel.dataset.seatCount = String(seatCount);
	panel.append(
		el("h2", "reveal-title", `Grimoire reveal · ${reveal.phase}`),
		el("p", "reveal-subtitle", supporting),
	);
	const actions = el("div", "reveal-actions");
	const action = (
		label: string,
		testid: string,
		command: string,
	): HTMLButtonElement => {
		const button = el("button", "reveal-action", label);
		button.type = "button";
		button.dataset.testid = testid;
		button.addEventListener("click", () => sendCommand(command, {}));
		return button;
	};
	if (reveal.phase === "revealing") {
		actions.append(
			action("Halt", "reveal-halt", "reveal.halt"),
			action("Reveal all", "reveal-all", "reveal.all"),
		);
	} else if (reveal.phase === "halted") {
		actions.append(
			action("Resume clockwise", "reveal-resume", "reveal.resume"),
			action("Reveal all", "reveal-all", "reveal.all"),
		);
	}
	if (actions.childElementCount > 0) panel.append(actions);
	panel.append(
		el(
			"p",
			"reveal-footnote",
			"Before the first seat, G or Esc cancels the countdown and nothing is shown.",
		),
	);
	return panel;
}

function renderJoinedViewInner(): void {
	if (!app.current) return;
	const state = app.current.state;
	const pointing = state.pointing;
	if (!state.nomination) {
		if (app.nominationPick && app.nominationPick.kind !== "nominate") {
			app.nominationPick = null;
		}
		app.majorityEditing = false;
	} else if (state.nomination.locked) {
		if (app.nominationPick && app.nominationPick.kind !== "nominate") {
			app.nominationPick = null;
		}
		app.majorityEditing = false;
	}
	const me =
		state.participants.find(
			(p) => p.name === app.current?.name && p.role === app.current?.role,
		) ?? {
			name: app.current.name,
			role: app.current.role,
			seatNumber: null,
		};
	if (me.role === "player") {
		const cards = state.nightCards ?? [];
		let hasNewCard = false;
		for (const card of cards) {
			if (!app.playerNightKnownCardIds.has(card.id)) {
				app.playerNightKnownCardIds.add(card.id);
				hasNewCard = true;
			}
		}
		if (hasNewCard) app.playerNightPanelOpen = true;
		if (app.playerNightPanelOpen) {
			const unopened = cards
				.filter(
					(card) =>
						card.nightNumber === (state.nightNumber ?? 0) &&
						card.status === "sent" &&
						!app.playerNightOpenRequested.has(card.id),
				)
				.map((card) => card.id);
			if (unopened.length > 0) {
				for (const cardId of unopened) {
					app.playerNightOpenRequested.add(cardId);
				}
				const clientMessageId = sendCommand("night-card.open", {
					cardIds: unopened,
				});
				app.pendingPlayerNightOpen.set(clientMessageId, unopened);
			}
		}
	}
	const audioSnapshot = app.comms?.getSnapshot();
	const speakingPeerIds = audioSnapshot?.speakingPeerIds ?? [];
	const selfSpeaking = audioSnapshot?.selfSpeaking ?? false;
	const currentConversation =
		state.conversations?.find((conversation) => conversation.current) ?? null;
	if (!currentConversation) app.conversationAddMenuOpen = false;
	const focusSelector = focusSelectorFor(document.activeElement);
	const typingBefore =
		app.typingFocusOverride !== null
			? app.typingFocusOverride
			: isTypingTarget(document.activeElement);

	clearTable();
	const setupOpen = me.role === "storyteller" && app.setupStep !== null;
	const view = el("div", "table-view");
	if (app.sidebarHidden) view.classList.add("sidebar-hidden");
	if (app.sheetOpen) view.classList.add("sheet-open");
	if (app.sheetOpen && app.voiceTab === "text") view.classList.add("sheet-text");
	if (setupOpen) view.classList.add("setup-view");
	if (app.rightPanelOpen) view.classList.add("right-sheet-open");
	if (
		(app.nightCardDialog !== null && me.role === "storyteller") ||
		(me.role === "player" && app.playerNightCharacterPickerOpen) ||
		(app.rightPanelTab === "characters" || app.rightPanelTab === "night-order")
	) {
		ensureReferenceLoaded();
	}

	if (!setupOpen) {
		const panel = renderVoicePanel(state, me);
		view.append(panel);

		const restore = el("button", "restore-panel", "›");
		restore.type = "button";
		restore.dataset.action = "show-panel";
		restore.setAttribute("aria-label", "Show panel");
		restore.addEventListener("click", () => {
			app.sidebarHidden = false;
			renderJoinedView();
		});
		view.append(restore);
	}

	const topbar = el("header", "topbar");
	const phoneStoryteller = me.role === "storyteller" && isPhoneViewport();
	if (phoneStoryteller) topbar.classList.add("phone-storyteller");
	const titleGroup = el("div", "title-group");
	titleGroup.append(el("h1", undefined, state.name));
	const phase = state.phase ?? "day";
	const gameStarted = state.gameStarted === true || phase === "night";
	const revealStatusActive =
		state.reveal !== undefined && state.reveal.phase !== "countdown";
	const pillText = revealStatusActive
		? "Game over · revealing"
		: phase === "night"
			? "Night"
			: gameStarted
				? "Day"
				: "Setup · waiting for players";
	const statusPill = el("span", "status-pill", pillText);
	statusPill.dataset.testid = "phase-indicator";
	statusPill.dataset.phase = phase;
	titleGroup.append(statusPill);
	if (me.role === "spectator") {
		titleGroup.append(el("span", "status-pill", "Watching"));
	}
	topbar.append(titleGroup);

	const right = el("div", "topbar-right");
	const joinLink = state.joinUrl ?? `${window.location.origin}/t/${state.tableId}`;
	if (state.joinUrl && !phoneStoryteller) {
		const joinLinkDisplay = el("span", "join-link", joinLink);
		joinLinkDisplay.dataset.testid = "join-link";
		right.append(joinLinkDisplay);
	}
	if (!phoneStoryteller) {
		const seated = seatedCount(state);
		right.append(
			el(
				"span",
				"seat-count",
				`${seated} seated · ${state.seatCount - seated} seats open`,
			),
		);
	}
	let actionTarget: HTMLElement = right;
	let moreMenu: HTMLElement | null = null;
	if (me.role === "storyteller") {
		if (phoneStoryteller) {
			const phaseButton = el(
				"button",
				"topbar-button",
				phase === "night" ? "Dawn" : "Night",
			);
			phaseButton.type = "button";
			phaseButton.dataset.testid = phase === "night" ? "dawn-button" : "night-button";
			phaseButton.addEventListener("click", () => {
				sendCommand("phase.set", { phase: phase === "night" ? "day" : "night" });
			});
			right.append(phaseButton);
			const more = el(
				"button",
				"topbar-button",
				"More",
			);
			more.type = "button";
			more.dataset.testid = "toolbar-more";
			more.setAttribute("aria-expanded", String(app.toolbarMoreOpen));
			more.addEventListener("click", () => {
				app.toolbarMoreOpen = !app.toolbarMoreOpen;
				renderJoinedView();
			});
			right.append(more);
			if (app.toolbarMoreOpen) {
				moreMenu = el("div", "toolbar-more-menu");
				moreMenu.dataset.testid = "toolbar-more-menu";
				moreMenu.addEventListener("click", (event) => {
					if (
						!(event.target instanceof Element) ||
						!event.target.closest("button") ||
						!app.toolbarMoreOpen
					) {
						return;
					}
					app.toolbarMoreOpen = false;
					renderJoinedView();
				});
				actionTarget = moreMenu;
			}
		}
		if (!phoneStoryteller || app.toolbarMoreOpen) {
			if (!pointing) {
				const pointingButton = el(
					"button",
					"topbar-button",
					"Pointing",
				);
				pointingButton.type = "button";
				pointingButton.dataset.testid = "toolbar-pointing";
				pointingButton.addEventListener("click", () => {
					sendCommand("pointing.open", {});
				});
				actionTarget.append(pointingButton);
			}
			const revealButton = el(
				"button",
				"topbar-button",
				"Reveal grimoire",
			);
			revealButton.type = "button";
			revealButton.dataset.testid = "reveal-grimoire";
			revealButton.addEventListener("click", () => {
				const reveal = app.current?.state.reveal;
				if (reveal?.phase === "countdown") {
					sendCommand("reveal.cancel", {});
				} else if (!reveal) {
					sendCommand("reveal.start", {});
				}
			});
			actionTarget.append(revealButton);
			if (!phoneStoryteller && phase === "night") {
				const dawn = el("button", "topbar-button", "Dawn");
				dawn.type = "button";
				dawn.dataset.testid = "dawn-button";
				dawn.addEventListener("click", () => {
					sendCommand("phase.set", { phase: "day" });
				});
				actionTarget.append(dawn);
			}
			const undo = el("button", "topbar-button", "Undo last action");
			undo.type = "button";
			undo.dataset.testid = "undo-button";
			undo.addEventListener("click", () => void requestUndo());
			actionTarget.append(undo);
			const remove = el("button", "topbar-button", "Remove seat");
			remove.type = "button";
			remove.dataset.action = "remove-seat";
			remove.disabled = state.seatCount <= 5;
			remove.addEventListener("click", () => void seatAction("seat.remove"));
			const add = el("button", "topbar-button", "Add seat");
			add.type = "button";
			add.dataset.action = "add-seat";
			add.disabled = state.seatCount >= 20;
			add.addEventListener("click", () => void seatAction("seat.add"));
			actionTarget.append(remove, add);
			if (state.nomination?.locked) {
				const control = el("div", "vote-speed-control");
				const step = Math.round((state.votingSpeed ?? 1) * 4);
				const down = el("button", "topbar-button vote-speed-button", "−");
				down.type = "button";
				down.dataset.testid = "vote-speed-down";
				down.setAttribute("aria-label", "Slower voting speed");
				down.disabled = step <= 1;
				down.addEventListener("click", () => {
					sendCommand("nomination.speed", {
						seconds: Math.max(1, step - 1) / 4,
					});
				});
				const value = el(
					"span",
					"vote-speed-label",
					`Voting speed ${String(Number((step / 4).toFixed(2)))} s`,
				);
				value.dataset.testid = "vote-speed";
				const up = el("button", "topbar-button vote-speed-button", "+");
				up.type = "button";
				up.dataset.testid = "vote-speed-up";
				up.setAttribute("aria-label", "Faster voting speed");
				up.disabled = step >= 240;
				up.addEventListener("click", () => {
					sendCommand("nomination.speed", {
						seconds: Math.min(240, step + 1) / 4,
					});
				});
				control.append(down, value, up);
				actionTarget.append(control);
			}
			const gameResult = el("button", "topbar-button", "Game result");
			gameResult.type = "button";
			gameResult.dataset.testid = "game-result-button";
			gameResult.addEventListener("click", () => {
				app.victoryPanelOpen = !app.victoryPanelOpen;
				app.newGameDialogOpen = false;
				renderJoinedView();
			});
			actionTarget.append(gameResult);
			const newGame = el("button", "topbar-button", "New game");
			newGame.type = "button";
			newGame.dataset.testid = "new-game-button";
			newGame.addEventListener("click", () => {
				app.newGameDialogOpen = !app.newGameDialogOpen;
				app.victoryPanelOpen = false;
				renderJoinedView();
			});
			actionTarget.append(newGame);
		}
	}
	if (
		(me.role === "storyteller" || state.joinUrl) &&
		(!phoneStoryteller || app.toolbarMoreOpen)
	) {
		const copy = el(
			"button",
			"topbar-button",
			app.copyFeedback ? "Copied join link" : "Copy join link",
		);
		copy.type = "button";
		copy.dataset.action = "copy-link";
		copy.dataset.joinUrl = joinLink;
		copy.title = joinLink;
		copy.addEventListener("click", () => {
			if (navigator.clipboard?.writeText) {
				void navigator.clipboard.writeText(joinLink).catch(() => {
					// Clipboard blocked; the link stays available in the address bar.
				});
			}
			app.copyFeedback = true;
			if (app.copyTimer !== null) window.clearTimeout(app.copyTimer);
			app.copyTimer = window.setTimeout(() => {
				app.copyTimer = null;
				app.copyFeedback = false;
				if (app.current) renderJoinedView();
			}, 2000);
			renderJoinedView();
		});
		actionTarget.append(copy);
	}
	if (!phoneStoryteller || app.toolbarMoreOpen) {
		const users = el("button", "topbar-button", "Users");
		users.type = "button";
		users.dataset.testid = "open-users";
		users.addEventListener("click", () => {
			app.usersOpen = true;
			requestLatencyPing();
			renderJoinedView();
		});
		actionTarget.append(users);
	}
	if (moreMenu) right.append(moreMenu);
	topbar.append(right);
	view.append(topbar);
	if (state.timer) view.append(renderTimerDisplay(state.timer));

	if (setupOpen) {
		view.append(renderSetupScreen(state));
		if (app.timerDialog !== null && me.role === "storyteller") {
			view.append(renderTimerDialog(state));
		}
		if (app.victoryPanelOpen && me.role === "storyteller") {
			view.append(renderGameResultPanel());
		}
		if (app.newGameDialogOpen && me.role === "storyteller") {
			view.append(renderNewGameDialog());
		}
		if (app.recallActive) view.append(renderRecallIndicator());
		table.append(view);
		return;
	}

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
		layer.dataset.testid = `board-layer-${layerPhase}`;
		layer.style.background = BOARD_THEME[layerPhase].background;
		const active = layerPhase === boardPhase;
		layer.style.opacity = active ? "1" : "0";
		board.append(layer);
		if (fadeBoard) {
			layer.animate(
				[
					{ opacity: active ? "0" : "1" },
					{ opacity: active ? "1" : "0" },
				],
				{ duration: 1000, easing: "ease-in-out" },
			);
		}
	}
	if (me.role === "player" && app.playerGrimoireCopy !== null) board.hidden = true;
	if (state.victory) board.append(renderVictoryBanner(state.victory, me.role));

	const storytellers = state.participants.filter(
		(p) => p.role === "storyteller",
	);
	const stRow = el("div", "storyteller-row");
	const storytellerTiles = new Map<string, HTMLElement>();
	for (const st of storytellers) {
		const stTile = el("div", "storyteller-tile");
		const square = el("div", "storyteller-square", initials(st.name));
		const name = el("div", "storyteller-name", st.name);
		const role = el("div", "storyteller-role", "Storyteller");
		stTile.append(square, name, role);
		if (me.role === "player") {
			stTile.classList.add("clickable");
			stTile.addEventListener("click", (event) => {
				event.stopPropagation();
				app.seatMenuSeat = null;
				app.storytellerMenuName =
					app.storytellerMenuName === st.name ? null : st.name;
				renderJoinedView();
			});
		}
		storytellerTiles.set(st.name, stTile);
		stRow.append(stTile);
	}
	board.append(stRow);

	const ellipse = el("div", "ellipse");
	board.append(ellipse);

	if (!state.nomination?.locked && !pointing) {
		const prompt = el("div", "center-prompt");
		if (me.role === "player" && me.seatNumber === null) {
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
	if (me.role === "player" && state.youAreAwake === true) {
		const banner = el("div", "woke-banner", "You are a woke");
		banner.dataset.testid = "woke-banner";
		board.append(banner);
	}

	const seatElements: HTMLElement[] = [];
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find((s) => s.seatNumber === seatNumber);
		const reveal = state.reveal;
		const revealed = reveal?.revealedSeats.includes(seatNumber) === true;
		const revealInProgress =
			reveal !== undefined && reveal.phase !== "countdown";
		const hideSecretVotes =
			me.role === "player" && state.nomination?.secret === true;
		const voteState = hideSecretVotes
			? undefined
			: state.nomination?.votes?.[seatNumber];
		const seat = el("div", "seat");
		seat.dataset.testid = "seat";
		seat.dataset.seat = String(seatNumber);
		seat.dataset.occupied = occupant ? "true" : "false";
		if (reveal) seat.dataset.revealed = revealed ? "true" : "false";
		seat.setAttribute("role", "group");
		const seatLabel = occupant
			? `Seat ${seatNumber}: ${occupant.name}${occupant.pronouns ? ` (${occupant.pronouns})` : ""}`
			: `Seat ${seatNumber}: empty`;
		seat.setAttribute(
			"aria-label",
			voteState && !voteState.counted && voteState.raised
				? `${seatLabel}, hand raised`
				: seatLabel,
		);
		if (state.seatCount >= 14) seat.classList.add("dense");

		if (occupant) {
			const tile =
				me.role === "storyteller"
					? el("button", "seat-tile occupied")
					: el("div", "seat-tile occupied");
			tile.dataset.testid = "seat-tile";
			if (tile instanceof HTMLButtonElement) {
				tile.type = "button";
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				tile.addEventListener("click", () => {
					app.storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
			} else if (me.role === "player" && occupant.name !== me.name) {
				tile.addEventListener("click", () => {
					if (
						pointing &&
						me.seatNumber !== null &&
						pointing.eligibleSeats.includes(me.seatNumber) &&
						!pointingFrozen(pointing)
					) {
						const mine = pointing.points.find(
							(point) => point.seatNumber === me.seatNumber,
						);
						if (mine && mine.targetSeat === seatNumber) {
							sendCommand("pointing.withdraw", {});
						} else {
							sendCommand("pointing.point", { targetSeat: seatNumber });
						}
						return;
					}
					if (app.playerNightPickMode && app.playerNightPanelOpen) {
						const index = app.playerNightResponse.findIndex(
							(chip) =>
								chip.kind === "player" && chip.name === occupant.name,
						);
						if (index >= 0) {
							app.playerNightResponse.splice(index, 1);
						} else {
							app.playerNightResponse.push({
								kind: "player",
								name: occupant.name,
							});
						}
						renderJoinedView();
						return;
					}
					app.storytellerMenuName = null;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
			} else if (me.role === "player" && occupant.name === me.name) {
				tile.addEventListener("click", () => {
					if (state.nomination?.locked) {
						const ownVote = state.nomination.votes?.[seatNumber];
						const blocked =
							(seatData?.ghostVoteUsed === true &&
								state.nomination.exile !== true) ||
							state.nomination.ineligibleSeats?.includes(
								seatNumber,
							) === true;
						if (
							ownVote &&
							!ownVote.counted &&
							state.nomination.complete !== true &&
							!blocked
						) {
							sendCommand("nomination.hand", {
								raised: !ownVote.raised,
							});
						}
						return;
					}
					app.playerNightPanelOpen = true;
					renderJoinedView();
				});
			}
			const isMine = occupant.name === me.name && me.role === "player";
			if (
				me.role === "player" &&
				app.playerNightResponse.some(
					(chip) => chip.kind === "player" && chip.name === occupant.name,
				)
			) {
				tile.dataset.picked = "true";
			}
			if (isMine) {
				tile.classList.add("mine");
			}
			if (
				occupant.disconnected !== true &&
				occupant.room &&
				occupant.room !== "square"
			) {
				tile.dataset.dimmed = "true";
				tile.classList.add("dimmed");
			}
			tile.append(el("span", "seat-initials", initials(occupant.name)));
			if (me.role === "storyteller") {
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
			}
			if (
				isMine &&
				me.role === "player" &&
				seatData?.shownCharacter &&
				!revealInProgress
			) {
				tile.append(seatTokenElement("token-own", seatData.shownCharacter));
			}
			if (me.role === "player" && !isMine) {
				const guessedId = guessedCharacterForSeat(
					state,
					me,
					occupant.name,
				);
				const guessedName = guessedId
					? (app.referenceCharacters.find(
							(character) => character.id === guessedId,
						)?.name ?? guessedId)
					: null;
				const guessToken = el(
					"div",
					guessedName
						? "seat-token clickable guess-token has-guess"
						: "seat-token clickable guess-token",
				);
				guessToken.dataset.testid = "guess-token";
				guessToken.setAttribute("role", "button");
				guessToken.setAttribute(
					"aria-label",
					guessedName
						? `Guess ${occupant.name}: ${guessedName}`
						: `Guess ${occupant.name}`,
				);
				if (guessedName) {
					guessToken.append(
						el("span", "seat-character", guessedName),
					);
				}
				guessToken.addEventListener("click", (event) => {
					const pointingOwn =
						pointing &&
						me.seatNumber !== null &&
						pointing.eligibleSeats.includes(me.seatNumber) &&
						!pointingFrozen(pointing);
					if (
						pointingOwn ||
						(app.playerNightPickMode && app.playerNightPanelOpen)
					) {
						return;
					}
					event.stopPropagation();
					event.preventDefault();
					app.seatMenuSeat = null;
					app.guessPickerSeat = seatNumber;
					ensureReferenceLoaded();
					renderJoinedView();
				});
				tile.append(guessToken);
				if (guessedName) {
					const marker = el(
						"span",
						"claim-marker",
						`claim: ${guessedName}`,
					);
					marker.dataset.testid = "claim-marker";
					tile.append(marker);
				}
			}
			const nameplate = el("div", "seat-nameplate");
			nameplate.dataset.testid = "seat-nameplate";
			nameplate.append(el("span", "seat-name", occupant.name));
			if (occupant.pronouns) {
				nameplate.append(
					el("span", "seat-pronouns", occupant.pronouns),
				);
			}
			if (isMine && (audioSnapshot?.deafened ?? false)) {
				const indicator = el("span", "deafened-indicator", "Deafened");
				indicator.dataset.testid = "deafened-indicator";
				nameplate.append(indicator);
			}
			tile.append(nameplate);
			if (
				occupant.disconnected !== true &&
				((isMine && selfSpeaking) ||
					(!isMine &&
						Boolean(occupant.peerId) &&
						speakingPeerIds.includes(occupant.peerId ?? "")))
			) {
				tile.classList.add("speaking");
			}
			if (occupant.disconnected === true) {
				const icon = el("span", "disconnected-icon", "!");
				icon.dataset.testid = "disconnected-icon";
				icon.setAttribute("aria-label", "Disconnected");
				icon.title = "Disconnected";
				tile.append(icon);
			}
			if (app.chatIconsOpen && me.role !== "spectator" && !isMine) {
				const addIcon = (
					testid: string,
					label: string,
					className: string,
					onClick: () => void,
				) => {
					const tag = tile instanceof HTMLButtonElement ? "span" : "button";
					const icon = el(tag, `seat-chat-icon ${className}`, label);
					if (icon instanceof HTMLButtonElement) {
						icon.type = "button";
					} else {
						icon.setAttribute("role", "button");
						icon.tabIndex = 0;
					}
					icon.dataset.testid = testid;
					icon.setAttribute("aria-label", label);
					icon.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						onClick();
					});
					tile.append(icon);
				};
				addIcon(
					"chat-bubble",
					"Chat",
					"chat-bubble",
					() => {
						sendChat("request", { toName: occupant.name });
						app.chatIconsOpen = false;
						renderJoinedView();
					},
				);
				const neighbour =
					me.role === "storyteller" ||
					(me.seatNumber !== null &&
						(Math.abs(me.seatNumber - seatNumber) === 1 ||
							(me.seatNumber === 1 && seatNumber === state.seatCount) ||
							(me.seatNumber === state.seatCount && seatNumber === 1)));
				if (neighbour) {
					addIcon(
						"whisper-envelope",
						"Whisper",
						"whisper-envelope",
						() => {
							app.chatIconsOpen = false;
							app.activeTextTab = occupant.name;
							app.textTabChosen = true;
							app.textDraft = "";
							app.focusTextInput = true;
							if (isPhoneViewport()) {
								app.sheetOpen = true;
								app.voiceTab = "text";
								app.sidebarHidden = false;
							}
							renderJoinedView();
						},
					);
				}
			}
			if (seatData?.awake === true || seatData?.cardWaiting === true) {
				const eye = el("span", "awake-eye", "👁");
				if (me.role !== "storyteller") {
					eye.dataset.testid = "awake-eye";
					eye.setAttribute("aria-label", "Awake");
					tile.append(eye);
				} else {
					const eyeButton = el("span", "awake-eye-hit");
					eyeButton.dataset.testid = "awake-eye";
					eyeButton.setAttribute("role", "button");
					eyeButton.tabIndex = 0;
					eyeButton.setAttribute("aria-label", "Open night card");
					eyeButton.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						app.seatMenuSeat = null;
						app.nightCardDialog = {
							seatNumber,
							recipients: [{ name: occupant.name, seatNumber }],
							message: [],
							pickerOpen: false,
						};
						ensureReferenceLoaded();
						renderJoinedView();
					});
					eyeButton.addEventListener("keydown", (event) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						event.stopPropagation();
						eyeButton.click();
					});
					tile.append(eye, eyeButton);
				}
			}
			seat.append(tile);
		} else {
			const claimable = seatData?.claimable === true;
			const seatlessPlayer =
				me.role === "player" && me.seatNumber === null;
			const playerMayClaim =
				me.role === "player" &&
				(state.seatingLocked !== true || (seatlessPlayer && claimable));
			const spectatorMayClaim = me.role === "spectator" && claimable;
			const showClaimButton = playerMayClaim || spectatorMayClaim;
			const hideClaimText =
				me.role === "player" &&
				state.seatingLocked === true &&
				!playerMayClaim;
			const content = hideClaimText
				? [el("span", "seat-label", `Seat ${seatNumber}`)]
				: [
						el("span", "seat-label", `Seat ${seatNumber}`),
						el("span", "seat-claim", "click to claim"),
					];
			if (showClaimButton) {
				const tile = el("button", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				tile.dataset.action = "claim";
				tile.dataset.seat = String(seatNumber);
				tile.type = "button";
				tile.setAttribute("aria-label", `Claim seat ${seatNumber}`);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", (event) => {
					if (app.playerNightPickMode && app.playerNightPanelOpen) {
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					void seatAction("seat.claim", { seatNumber });
				});
				seat.append(tile);
			} else if (me.role === "storyteller") {
				const tile = el("button", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				tile.type = "button";
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", () => {
					app.storytellerMenuName = null;
					if (revealInProgress && !revealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
				seat.append(tile);
			} else {
				const tile = el("div", "seat-tile empty");
				tile.dataset.testid = "seat-tile";
				for (const node of content) tile.append(node);
				seat.append(tile);
			}
		}
		if (pointing) {
			const point = pointing.points.find(
				(candidate) => candidate.seatNumber === seatNumber,
			);
			if (point) {
				const hand = el("span", "pointing-hand");
				hand.dataset.testid = "pointing-hand";
				hand.dataset.targetSeat = String(point.targetSeat);
				hand.style.transform = `rotate(${pointingAngle(seatNumber, point.targetSeat, state.seatCount)}deg)`;
				hand.setAttribute("role", "img");
				hand.setAttribute(
					"aria-label",
					`Pointing at ${seatPlayerName(state, point.targetSeat)}`,
				);
				const ns = "http://www.w3.org/2000/svg";
				const svg = document.createElementNS(ns, "svg");
				svg.setAttribute("viewBox", "0 0 24 24");
				svg.setAttribute("aria-hidden", "true");
				svg.setAttribute("focusable", "false");
				svg.classList.add("pointing-hand-icon");
				const finger = document.createElementNS(ns, "rect");
				finger.setAttribute("x", "10.25");
				finger.setAttribute("y", "2");
				finger.setAttribute("width", "3.5");
				finger.setAttribute("height", "11");
				finger.setAttribute("rx", "1.75");
				const palm = document.createElementNS(ns, "path");
				palm.setAttribute(
					"d",
					"M10 9.5h5.5a3 3 0 0 1 3 3v3.5A5 5 0 0 1 13.5 21h-2.2a4.5 4.5 0 0 1-3.5-1.7l-3-3.9a1.6 1.6 0 0 1 2.3-2.1l2.9 2.2V9.5Z",
				);
				svg.append(finger, palm);
				hand.append(svg);
				seat.append(hand);
			} else if (pointing.eligibleSeats.includes(seatNumber)) {
				const mark = el("span", "pointing-x", "X");
				mark.dataset.testid = "pointing-x";
				mark.setAttribute("aria-label", "Has not pointed");
				seat.append(mark);
			}
		}
		if (revealInProgress) {
			if (revealed) {
				if (seatData?.revealedCharacter) {
					seat.append(
						seatTokenElement(
							"token-reveal",
							seatData.revealedCharacter,
						),
					);
				}
			} else if (occupant) {
				const faceDown = el("div", "seat-token token-face-down");
				faceDown.dataset.testid = "token-face-down";
				seat.append(faceDown);
			}
		}
		if (
			me.role === "storyteller" &&
			revealInProgress &&
			!revealed &&
			seatData?.character
		) {
			const peekToken = revealTokenForSeatData(seatData);
			if (peekToken) {
				const peek = el("div", "reveal-peek", peekToken.name);
				peek.dataset.testid = "reveal-peek";
				seat.append(peek);
			}
		}
		if (seatData?.shrouded) {
			const shroud = el("div", "shroud");
			shroud.dataset.testid = "shroud";
			shroud.setAttribute("aria-hidden", "true");
			seat.append(shroud);
		}
		if (seatData?.ghostVoteUsed === true) {
			const ghostToken = el("span", "ghost-vote-token");
			ghostToken.dataset.testid = "ghost-vote-token";
			ghostToken.setAttribute("aria-label", "Ghost vote used");
			seat.append(ghostToken);
		}
		if (voteState && (voteState.counted || voteState.raised)) {
			const badge = el("span", "seat-vote");
			if (voteState.counted && voteState.raised) {
				badge.classList.add("seat-vote-count");
				badge.dataset.testid = "seat-vote-count";
				badge.textContent = String(voteState.count ?? "");
			} else if (voteState.counted) {
				badge.classList.add("seat-vote-x");
				badge.dataset.testid = "seat-vote-x";
				badge.textContent = "X";
			} else {
				badge.classList.add("seat-vote-hand");
				badge.dataset.testid = "seat-vote-hand";
				badge.textContent = "✋";
			}
			seat.append(badge);
		}
		if (me.role === "storyteller" && seatData?.cardWaiting === true) {
			const waiting = el("div", "card-waiting", "✉");
			waiting.dataset.testid = "card-waiting";
			waiting.setAttribute("aria-label", "Night card waiting");
			seat.append(waiting);
		}
		if (me.role === "storyteller" && seatData?.cardReplied === true) {
			const replied = el("div", "card-replied", "👍");
			replied.dataset.testid = "card-replied";
			replied.setAttribute("aria-label", "Night card replied");
			seat.append(replied);
		}
		if (me.role === "storyteller") {
			if (app.expandedReminderSeat === seatNumber) {
				seat.classList.add("reminder-open");
			}
			seat.append(
				seatRemindersElement(seatNumber, seatData?.reminders ?? []),
			);
		}
		board.append(seat);
		seatElements.push(seat);
	}
	if (state.nomination) {
		board.append(renderNominationClock(state, me));
	}
	if (currentConversation) {
		board.append(
			renderConversationOverlay(
				currentConversation,
				state,
				me,
				selfSpeaking,
				speakingPeerIds,
			),
		);
	}
	view.append(board);
	view.append(renderRightPanel(state, me));
	if (state.nomination?.locked) {
		view.append(renderVoteCard(state, me));
	} else if (me.role === "storyteller" && state.nomination) {
		board.append(renderNominationPanel(state));
	}
	if (me.role === "storyteller" && pointing) {
		board.append(renderPointingPanel(state, pointing));
	}
	if (me.role === "storyteller") {
		const requests = state.nominationRequests ?? [];
		if (requests.length > 0) {
			const stack = el("div", "nomination-request-stack");
			for (const request of requests) {
				stack.append(renderNominationRequest(state, request));
			}
			view.append(stack);
		}
	}

	if (me.role === "storyteller") {
		if (app.reminderPopupSeat !== null) {
			const popupSeat = state.seats?.find(
				(seat) => seat.seatNumber === app.reminderPopupSeat,
			);
			const popupReminders = popupSeat?.reminders ?? [];
			if (popupReminders.length > 0) {
				board.append(
					renderReminderPopup(
						state,
						app.reminderPopupSeat,
						popupReminders,
					),
				);
			}
		}
		if (app.selectedReminderId) {
			for (const seat of state.seats ?? []) {
				const reminder = seat.reminders?.find(
					(candidate) => candidate.id === app.selectedReminderId,
				);
				if (reminder) {
					view.append(
						renderReminderActions(state, reminder, seat.seatNumber),
					);
					break;
				}
			}
		}
	}

	if (app.editorState && me.role === "storyteller") {
		view.append(
			renderTokenEditor(app.editorState.seat, app.editorState.slot),
		);
	}

	if (app.reminderPickerSeat !== null && me.role === "storyteller") {
		view.append(renderReminderPicker(state, app.reminderPickerSeat));
	}
	if (app.alignmentPickerSeat !== null && me.role === "storyteller") {
		view.append(renderAlignmentPicker(app.alignmentPickerSeat));
	}
	if (app.unseatConfirmSeat !== null && me.role === "storyteller") {
		view.append(renderUnseatConfirm(app.unseatConfirmSeat));
	}
	if (app.undoAction !== null && me.role === "storyteller") {
		view.append(renderUndoConfirm(app.undoAction));
	}
	if (me.role === "player") {
		const ownSeat =
			me.seatNumber !== null
				? state.seats?.find((seat) => seat.seatNumber === me.seatNumber)
				: undefined;
		if (ownSeat?.shownCharacter && ownSeat.acknowledged !== true) {
			view.append(renderCharacterReveal(ownSeat.shownCharacter));
		}
		if (state.notice) view.append(renderChangeNotice(state.notice));
	}
	if (
		me.role === "player" &&
		app.playerNightPanelOpen &&
		(state.nightCards?.length ?? 0) > 0
	) {
		view.append(renderPlayerNightCard(state));
	}
	if (app.nightCardDialog !== null && me.role === "storyteller") {
		view.append(renderNightCard(state));
	}
	if (app.timerDialog !== null && me.role === "storyteller") {
		view.append(renderTimerDialog(state));
	}
	if (app.grimoireCopyEditor !== null && me.role === "storyteller") {
		view.append(
			renderGrimoireCopyOverlay(app.grimoireCopyEditor.snapshot, app.grimoireCopyEditor),
		);
	}
	if (me.role === "player" && app.playerGrimoireCopy !== null) {
		view.append(
			renderGrimoireCopyOverlay(app.playerGrimoireCopy.snapshot, null, {
				nightNumber: app.playerGrimoireCopy.nightNumber,
			}),
		);
	}
	if (me.role === "player" && app.guessPickerSeat !== null) {
		view.append(renderGuessPicker(state, me, app.guessPickerSeat));
	}
	if (app.victoryPanelOpen && me.role === "storyteller") {
		view.append(renderGameResultPanel());
	}
	if (app.newGameDialogOpen && me.role === "storyteller") {
		view.append(renderNewGameDialog());
	}
	if (app.shortcutsOpen) view.append(renderShortcutsOverlay());
	if (app.leaveConfirm) view.append(renderLeaveConfirm());
	if (app.usersOpen) view.append(renderUsersOverlay(state));
	if (app.ghostVotesSeat !== null && me.role === "storyteller") {
		view.append(renderGhostVotesPanel(app.ghostVotesSeat));
	}
	if (app.nominationsOpen) view.append(renderNominationsPanel(state));
	if (
		me.role === "player" &&
		state.nomination?.locked === true &&
		typingBefore
	) {
		const warning = el(
			"div",
			"vote-typing-warning",
			"Space is typing, not voting. Leave the text box to raise or lower your hand.",
		);
		warning.dataset.testid = "vote-typing-warning";
		warning.setAttribute("role", "alert");
		view.append(warning);
	}

	const tabs = el("nav", "bottom-tabs");
	tabs.dataset.testid = "bottom-tabs";
	const tabDefs: Array<[string, boolean]> = [
		["Board", !app.sheetOpen && !app.rightPanelOpen],
		["Voice", app.sheetOpen && app.voiceTab === "voice"],
		["Text", app.sheetOpen && app.voiceTab === "text"],
		[
			"Characters",
			app.rightPanelOpen && app.rightPanelTab === "characters",
		],
		[
			"Night order",
			app.rightPanelOpen && app.rightPanelTab === "night-order",
		],
	];
	for (const [label, active] of tabDefs) {
		const tab = el("button", active ? "bottom-tab active" : "bottom-tab", label);
		tab.type = "button";
		tab.dataset.tab = label;
		tab.addEventListener("click", () => {
			if (label === "Board") {
				app.sheetOpen = false;
				app.rightPanelOpen = false;
			} else if (label === "Voice") {
				app.sheetOpen = true;
				app.voiceTab = "voice";
				app.rightPanelOpen = false;
				app.sidebarHidden = false;
			} else if (label === "Text") {
				app.sheetOpen = true;
				app.voiceTab = "text";
				app.rightPanelOpen = false;
				app.sidebarHidden = false;
				if (me.role === "player" && !app.textTabChosen) {
					const preferred = lastReceivedWhisperTab(state, me.name);
					if (preferred) {
						app.activeTextTab = preferred;
						delete app.textUnread[preferred];
					}
				}
			} else if (label === "Characters") {
				app.sheetOpen = false;
				app.rightPanelOpen = true;
				app.rightPanelTab = "characters";
				ensureReferenceLoaded();
			} else if (label === "Night order") {
				app.sheetOpen = false;
				app.rightPanelOpen = true;
				app.rightPanelTab = "night-order";
			}
			renderJoinedView();
		});
		tabs.append(tab);
	}
	view.append(tabs);

	if (app.notice) {
		const toast = el("div", "notice", app.notice);
		toast.setAttribute("role", "alert");
		view.append(toast);
	}
	if (app.recallActive) view.append(renderRecallIndicator());

	table.append(view);
	const currentTextTab = table.querySelector<HTMLElement>(
		'[data-testid="text-panel"] [data-testid="text-tab"][data-current="true"]',
	);
	const tabStrip = currentTextTab?.parentElement;
	if (currentTextTab && tabStrip) {
		const stripRect = tabStrip.getBoundingClientRect();
		const tabRect = currentTextTab.getBoundingClientRect();
		tabStrip.scrollLeft = Math.max(
			0,
			tabStrip.scrollLeft +
				tabRect.left -
				stripRect.left -
				(stripRect.width - tabRect.width) / 2,
		);
	}
	layoutSeats(board, seatElements);
	if (
		(me.role === "storyteller" || me.role === "player") &&
		app.seatMenuSeat !== null &&
		seatElements[app.seatMenuSeat - 1]
	) {
		const menu = seatMenuElement(app.seatMenuSeat, gameStarted);
		view.append(menu);
		positionPopupMenu(menu, seatElements[app.seatMenuSeat - 1]);
	}
	if (me.role === "player" && app.storytellerMenuName) {
		const anchor = storytellerTiles.get(app.storytellerMenuName);
		if (anchor) {
			const menu = storytellerMenuElement(app.storytellerMenuName);
			view.append(menu);
			positionPopupMenu(menu, anchor);
		}
	}
	app.boardObserver = new ResizeObserver(() => layoutSeats(board, seatElements));
	app.boardObserver.observe(board);
	if (focusSelector) {
		let next = table.querySelector<HTMLElement>(focusSelector);
		if (!next && focusSelector === '[data-action="hide-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="show-panel"]');
		} else if (!next && focusSelector === '[data-action="show-panel"]') {
			next = table.querySelector<HTMLElement>('[data-action="hide-panel"]');
		}
		if (next && !(next instanceof HTMLButtonElement && next.disabled)) {
			next.focus({ preventScroll: true });
		}
	}
	if ((app.focusTextInput || typingBefore) && !app.suppressWhisperRefocus) {
		const field = table.querySelector<HTMLInputElement>(
			'[data-testid="text-input"], [data-testid="whisper-composer"] input, [data-testid="whisper-composer"] textarea',
		);
		field?.focus();
		app.focusTextInput = false;
	}
}

async function boot(): Promise<void> {
	document.getElementById("app")?.append(table);
	startDiagnosticsView();
	window.setInterval(() => {
		updateRequestCountdowns();
		updateTimerDisplays();
		updatePointingCountdownDisplays();
	}, 250);
	window.setInterval(updateTextFades, 1000);
	document.addEventListener("keydown", (event) => {
		if (!app.current) return;
		const binding = bindingForEvent(event, app.current.role);
		if (binding) handleKeymapAction(binding.action, event);
	});
	document.addEventListener("keyup", (event) => {
		if (event.code !== "Period" || !app.pushToTalkHeld) return;
		app.pushToTalkHeld = false;
		if (!app.comms) return;
		if (app.pushToTalkTimer !== null) window.clearTimeout(app.pushToTalkTimer);
		app.pushToTalkTimer = window.setTimeout(() => {
			app.pushToTalkTimer = null;
			app.comms?.setMuted(true);
		}, 250);
	});
	document.addEventListener("focusin", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		if (app.lastTypingFocus) return;
		app.lastTypingFocus = true;
		app.typingFocusOverride = true;
		try {
			renderJoinedView();
		} finally {
			app.typingFocusOverride = null;
		}
	});
	document.addEventListener("focusout", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		const next = isTypingTarget((event as FocusEvent).relatedTarget);
		if (next === app.lastTypingFocus) return;
		app.lastTypingFocus = next;
		app.typingFocusOverride = next;
		app.suppressWhisperRefocus = true;
		try {
			renderJoinedView();
		} finally {
			app.suppressWhisperRefocus = false;
			app.typingFocusOverride = null;
		}
	});

	const pathMatch = window.location.pathname.match(/^\/t\/([^/]+)\/?$/);
	const routeTableId = pathMatch
		? decodeURIComponent(pathMatch[1])
		: null;
	const endpoint = routeTableId
		? `/api/tables/${encodeURIComponent(routeTableId)}`
		: "/api/table";

	let state: PublicTableState;
	try {
		const res = await fetch(endpoint);
		if (!res.ok) throw new Error("table not found");
		state = (await res.json()) as PublicTableState;
	} catch {
		clearTable();
		const error = document.createElement("p");
		error.className = "panel error";
		error.setAttribute("role", "alert");
		error.textContent = "This table could not be found.";
		table.append(error);
		return;
	}

	const embeddedToken = readHashToken();
	if (embeddedToken) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${embeddedToken}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					writeStored(body.table.tableId, {
						tableId: body.table.tableId,
						token: embeddedToken,
						name: body.session.name,
						pronouns: body.session.pronouns ?? "",
						mic: false,
					});
					stripHostToken();
					stripHashToken();
					startJoined(
						body.table,
						embeddedToken,
						body.session.name,
						body.session.role,
						false,
					);
					return;
				}
			}
		} catch {
			// Fall through to stored sessions or the join screen.
		}
	}

	const stored = readStored(state.tableId);
	const hostToken = new URLSearchParams(window.location.search).get(
		"hostToken",
	);

	if (stored?.tableId === state.tableId) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${stored.token}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					stripHostToken();
					startJoined(
						body.table,
						stored.token,
						body.session.name,
						body.session.role,
						stored.mic ?? false,
					);
					return;
				}
			}
		} catch {
			// Fall through to the join screen.
		}
	}

	renderJoinScreen(state, stored, hostToken);
}

registerRenderers(renderJoinedViewInner, renderJoinScreen);

void boot();
