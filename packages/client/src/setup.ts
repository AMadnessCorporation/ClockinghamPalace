import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import { renderJoinedView } from "./render-bus.js";
import { characterGroups, slugify } from "./shared.js";
import { app } from "./state.js";
import type { CharacterToken, PublicTableState } from "./types.js";

export async function loadPack(tableId: string, token: string): Promise<void> {
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/characters`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!res.ok) return;
		const body = (await res.json()) as { characters?: CharacterToken[] };
		if (app.current?.role !== "storyteller") return;
		app.packCharacters = Array.isArray(body.characters) ? body.characters : [];
		// Pack flags decide whether the nomination panel shows the secret-vote toggle.
		if (
			app.editorState ||
			app.reminderPickerSeat !== null ||
			app.setupStep !== null ||
			app.nightCardDialog !== null ||
			app.seatMenuSeat !== null ||
			(app.current?.state.nomination !== undefined &&
				app.current.state.nomination.locked !== true)
		)
			renderJoinedView();
	} catch {
		// Pack is only needed for the storyteller picker.
	}
}

export const setupCharacterTypes = new Set(characterGroups.map(([type]) => type));

export const setupReferenceCounts: Record<number, Record<string, number>> = {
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

export function referenceCountsFor(seatCount: number): Record<string, number> {
	const clamped = Math.min(15, Math.max(5, seatCount));
	return setupReferenceCounts[clamped] ?? setupReferenceCounts[12];
}

export function allowedSetupCharacters(): CharacterToken[] {
	return app.packCharacters.filter((character) =>
		setupCharacterTypes.has(character.type),
	);
}

export function toCharacterToken(character: CharacterToken): CharacterToken {
	return { id: character.id, name: character.name, type: character.type };
}

export function renderSetupScreen(state: PublicTableState): HTMLElement {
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
