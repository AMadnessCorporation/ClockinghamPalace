import {
	can,
	type GameCharacter,
	hasSpecial,
	SCRIPT_TEAMS,
	TEAM_NAMES,
	tokenFor,
} from "@clockingham/palace-engine";
import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import {
	closeOverlay,
	isOpen,
	openOverlay,
	overlay as overlayValue,
} from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { characterGroups, slugify } from "./shared.js";
import { app } from "./state.js";
import type { PublicTableState } from "./types.js";

export async function loadPack(tableId: string, token: string): Promise<void> {
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/characters`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!res.ok) return;
		const body = (await res.json()) as {
			characters?: GameCharacter[];
			scripts?: Array<{ id: string; name: string | null; builtin: boolean }>;
			scriptId?: string;
		};
		if (app.current?.role !== "storyteller") return;
		app.packCharacters = Array.isArray(body.characters) ? body.characters : [];
		app.scripts = Array.isArray(body.scripts) ? body.scripts : [];
		app.scriptId = typeof body.scriptId === "string" ? body.scriptId : null;
		// Pack flags decide whether the nomination panel shows the secret-vote toggle.
		if (
			isOpen("token-editor") ||
			isOpen("reminder-picker") ||
			isOpen("setup") ||
			isOpen("night-card") ||
			isOpen("seat-menu") ||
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
	5: { townsfolk: 3, outsider: 0, minion: 1, "demon": 1 },
	6: { townsfolk: 3, outsider: 1, minion: 1, "demon": 1 },
	7: { townsfolk: 5, outsider: 0, minion: 1, "demon": 1 },
	8: { townsfolk: 5, outsider: 1, minion: 1, "demon": 1 },
	9: { townsfolk: 5, outsider: 2, minion: 1, "demon": 1 },
	10: { townsfolk: 7, outsider: 0, minion: 2, "demon": 1 },
	11: { townsfolk: 7, outsider: 1, minion: 2, "demon": 1 },
	12: { townsfolk: 7, outsider: 2, minion: 2, "demon": 1 },
	13: { townsfolk: 9, outsider: 0, minion: 3, "demon": 1 },
	14: { townsfolk: 9, outsider: 1, minion: 3, "demon": 1 },
	15: { townsfolk: 9, outsider: 2, minion: 3, "demon": 1 },
};

export function referenceCountsFor(seatCount: number): Record<string, number> {
	const clamped = Math.min(15, Math.max(5, seatCount));
	return setupReferenceCounts[clamped] ?? setupReferenceCounts[12];
}

export function allowedSetupCharacters(): GameCharacter[] {
	return app.packCharacters.filter((character) => setupCharacterTypes.has(character.team));
}

function requestScriptChange(scriptId: string): void {
	if (!scriptId || scriptId === app.scriptId) return;
	const state = app.current?.state;
	if (!state) return;
	const chosen = app.scripts.find((script) => script.id === scriptId);
	const setup = state.setup ?? {
		bag: [],
		bluffs: [null, null, null],
	};
	const hasAssigned = (state.seats ?? []).some(
		(seat) => seat.character !== undefined,
	);
	const needsConfirm =
		setup.bag.length > 0 ||
		setup.bluffs.some((bluff) => bluff !== null) ||
		hasAssigned;
	if (needsConfirm) {
		openOverlay("script-change-confirm", {
			scriptId,
			scriptName: chosen?.name ?? scriptId,
		});
		renderJoinedView();
		return;
	}
	sendCommand("script.set", { scriptId });
}

function renderScriptChangeConfirm(): HTMLElement | null {
	const pending = overlayValue("script-change-confirm");
	if (!pending) return null;
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-script-change-confirm";
	const dialog = el("section", "token-editor script-change-confirm");
	dialog.id = "script-change-confirm";
	dialog.dataset.testid = "script-change-confirm";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Change script");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, `Change to ${pending.scriptName}?`));
	const text = el(
		"p",
		"muted",
		"Changing the script clears the bag, the bluffs and any assigned characters.",
	);
	const actions = el("div", "unseat-actions");
	actions.id = "script-change-confirm-actions";
	const cancel = el("button", "secondary", "Cancel");
	cancel.type = "button";
	cancel.id = "cancel-script-change";
	cancel.dataset.testid = "cancel-script-change";
	cancel.addEventListener("click", () => {
		closeOverlay("script-change-confirm");
		renderJoinedView();
	});
	const confirm = el("button", "primary", "Change script");
	confirm.type = "button";
	confirm.id = "confirm-script-change";
	confirm.dataset.testid = "confirm-script-change";
	confirm.addEventListener("click", () => {
		const target = overlayValue("script-change-confirm");
		closeOverlay("script-change-confirm");
		if (target) sendCommand("script.set", { scriptId: target.scriptId });
		renderJoinedView();
	});
	actions.append(cancel, confirm);
	dialog.append(header, text, actions);
	overlay.append(dialog);
	return overlay;
}

export function renderSetupScreen(state: PublicTableState): HTMLElement {
	const step = overlayValue("setup") ?? "characters";
	const screen = el("main", "setup-screen");
	screen.id = "setup-screen";
	screen.dataset.testid = "setup-screen";
	screen.dataset.step = step;

	const closeBar = el("div", "setup-close-bar");
	const close = el("button", "setup-close", "×");
	close.type = "button";
	close.id = "setup-close";
	close.dataset.testid = "setup-close";
	close.setAttribute("aria-label", "Close setup");
	close.addEventListener("click", () => {
		closeOverlay("setup");
		renderJoinedView();
	});
	closeBar.append(close);
	screen.append(closeBar);

	if (step === "edition") {
		const panel = el("section", "setup-step-panel");
		panel.id = "setup-step-edition";
		panel.append(el("h2", undefined, "Script"));
		const select = document.createElement("select");
		select.id = "setup-script-select";
		select.dataset.testid = "setup-script-select";
		select.setAttribute("aria-label", "Script");
		select.disabled = !can(
			{ role: "storyteller", seatNumber: null },
			"script.set",
			state,
		).ok;
		for (const script of app.scripts) {
			const option = document.createElement("option");
			option.value = script.id;
			option.textContent = script.name ?? script.id;
			select.append(option);
		}
		select.value = app.scriptId ?? "";
		select.addEventListener("change", () =>
			requestScriptChange(select.value),
		);
		panel.append(select);
		if (state.distributed === true) {
			panel.append(
				el("p", "muted", "The script cannot be changed after Distribute characters."),
			);
		}
		const overlay = renderScriptChangeConfirm();
		if (overlay) panel.append(overlay);
		screen.append(panel);
		return screen;
	}

	if (step === "rules") {
		const panel = el("section", "setup-step-panel");
		panel.id = "setup-step-rules";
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

	if (step === "seats") {
		const editor = el("div", "seat-editor");
		editor.id = "seat-editor";
		editor.dataset.testid = "seat-editor";
		const header = el("div", "seat-editor-header");
		header.id = "seat-editor-header";
		header.append(el("h2", undefined, "Seats"));
		const add = el("button", "secondary", "Add seat");
		add.type = "button";
		add.id = "seat-editor-add";
		add.dataset.testid = "seat-editor-add";
		add.disabled = state.seatCount >= 20;
		add.addEventListener("click", () => sendCommand("seat.add", {}));
		const shuffle = el("button", "secondary", "Shuffle seats");
		shuffle.type = "button";
		shuffle.id = "seat-editor-shuffle";
		shuffle.dataset.testid = "seat-editor-shuffle";
		shuffle.addEventListener("click", () => sendCommand("seat.shuffle", {}));
		const seatingLock = el(
			"button",
			"secondary",
			state.seatingLocked === true ? "Unlock seating" : "Lock seating",
		);
		seatingLock.type = "button";
		seatingLock.id = "seat-editor-seating-lock";
		seatingLock.dataset.testid = "seat-editor-seating-lock";
		seatingLock.addEventListener("click", () =>
			sendCommand("seating.set", {
				locked: app.current?.state.seatingLocked !== true,
			}),
		);
		header.append(add, shuffle, seatingLock);
		editor.append(header);
		const list = el("div", "seat-editor-rows");
		list.id = "seat-editor-rows";
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			const occupant = state.participants.find(
				(p) => p.role === "player" && p.seatNumber === seatNumber,
			);
			const row = el("div", "seat-editor-row");
			row.id = `seat-editor-row-${seatNumber}`;
			row.dataset.testid = "seat-editor-row";
			row.dataset.seat = String(seatNumber);
			row.append(
				el("span", "seat-editor-number", String(seatNumber)),
				el("span", "seat-editor-name", occupant?.name ?? ""),
			);
			const up = el("button", "secondary seat-editor-button", "↑");
			up.type = "button";
			up.id = `seat-editor-move-up-${seatNumber}`;
			up.dataset.testid = "seat-editor-move-up";
			up.disabled = seatNumber === 1;
			up.setAttribute("aria-label", `Move seat ${seatNumber} up`);
			up.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "up" }),
			);
			const down = el("button", "secondary seat-editor-button", "↓");
			down.type = "button";
			down.id = `seat-editor-move-down-${seatNumber}`;
			down.dataset.testid = "seat-editor-move-down";
			down.disabled = seatNumber === state.seatCount;
			down.setAttribute("aria-label", `Move seat ${seatNumber} down`);
			down.addEventListener("click", () =>
				sendCommand("seat.reorder", { seatNumber, direction: "down" }),
			);
			const remove = el("button", "secondary seat-editor-button", "Remove");
			remove.type = "button";
			remove.id = `seat-editor-remove-${seatNumber}`;
			remove.dataset.testid = "seat-editor-remove";
			remove.disabled = state.seatCount <= 5;
			remove.setAttribute("aria-label", `Remove seat ${seatNumber}`);
			remove.addEventListener("click", () =>
				sendCommand("seat.remove", {}),
			);
			row.append(up, down, remove);
			list.append(row);
		}
		editor.append(list);
		screen.append(editor);
		if (app.notice) {
			const toast = el("div", "notice", app.notice);
			toast.id = "setup-notice";
			toast.setAttribute("role", "alert");
			screen.append(toast);
		}
		return screen;
	}

	const allowed = allowedSetupCharacters();
	const setup = state.setup ?? { bag: [], bluffs: [null, null, null] };
	const layout = el("div", "setup-layout");
	layout.id = "setup-layout";
	layout.dataset.testid = "setup-layout";

	const scriptPanel = el("aside", "setup-script");
	scriptPanel.id = "setup-script";
	scriptPanel.append(el("h2", undefined, `Script: ${state.scriptName}`));
	const scriptDropdown = document.createElement("select");
	scriptDropdown.id = "setup-script-dropdown";
	scriptDropdown.dataset.testid = "setup-script-dropdown";
	scriptDropdown.setAttribute("aria-label", "Script");
	scriptDropdown.disabled = !can(
		{ role: "storyteller", seatNumber: null },
		"script.set",
		state,
	).ok;
	for (const script of app.scripts) {
		const option = document.createElement("option");
		option.value = script.id;
		option.textContent = script.name ?? script.id;
		scriptDropdown.append(option);
	}
	scriptDropdown.value = app.scriptId ?? "";
	scriptDropdown.addEventListener("change", () =>
		requestScriptChange(scriptDropdown.value),
	);
	scriptPanel.append(scriptDropdown);
	if (state.distributed === true) {
		scriptPanel.append(
			el("p", "muted", "The script cannot be changed after Distribute characters."),
		);
	}
	for (const [type, headingText] of characterGroups) {
		const group = el("section", "setup-character-group");
		group.id = `setup-character-group-${type}`;
		group.dataset.testid = "setup-character-group";
		group.dataset.type = type;
		group.append(el("h3", "setup-group-heading", headingText));
		for (const character of allowed.filter(
			(candidate) => candidate.team === type,
		)) {
			const selectedCount = setup.bag.filter(
				(token) => token.id === character.id,
			).length;
			const row = el(
				"div",
				`setup-character team-${character.team}${selectedCount > 0 ? " selected" : ""}`,
			);
			row.id = `setup-character-${encodeURIComponent(character.id)}`;
			row.dataset.testid = "setup-character";
			row.dataset.characterId = character.id;
			row.dataset.type = character.team;
			row.append(
				el("span", "setup-team-dot"),
				el("span", "setup-character-name", character.name),
			);
			if (character.setup === true) {
				const indicator = el("span", "setup-modifier-indicator", "!");
				indicator.dataset.testid = "setup-modifier-indicator";
				indicator.title = "Setup modifier";
				row.append(indicator);
			}
			if (hasSpecial(character, "selection", "bag-disabled")) {
				row.append(el("span", "setup-never-bag", "never in the bag"));
			}
			if (selectedCount > 0) {
				row.append(
					el("span", "setup-selected-count", String(selectedCount)),
				);
			}
			const remove = el("button", "setup-character-remove", "−");
			remove.type = "button";
			remove.id = `setup-character-remove-${encodeURIComponent(character.id)}`;
			remove.dataset.testid = "setup-character-remove";
			remove.dataset.characterId = character.id;
			remove.disabled = selectedCount === 0;
			remove.setAttribute(
				"aria-label",
				`Remove ${character.name} from the bag`,
			);
			remove.addEventListener("click", () => {
				const latest =
					app.packCharacters.find(
						(candidate) => candidate.id === character.id,
					) ?? character;
				sendCommand("bag.remove", {
					character: tokenFor(latest),
				});
			});
			const add = el("button", "setup-character-add", "+");
			add.type = "button";
			add.id = `setup-character-add-${encodeURIComponent(character.id)}`;
			add.dataset.testid = "setup-character-add";
			add.dataset.characterId = character.id;
			add.setAttribute("aria-label", `Add ${character.name} to the bag`);
			add.addEventListener("click", () => {
				const latest =
					app.packCharacters.find(
						(candidate) => candidate.id === character.id,
					) ?? character;
				sendCommand("bag.add", {
					character: tokenFor(latest),
				});
			});
			row.append(remove, add);
			group.append(row);
		}
		scriptPanel.append(group);
	}
	layout.append(scriptPanel);

	const main = el("section", "setup-main");
	main.id = "setup-main";
	main.append(
		el(
			"h2",
			undefined,
			`Bag · ${setup.bag.length} ${setup.bag.length === 1 ? "token" : "tokens"} for ${state.seatCount} players`,
		),
	);
	const bag = el("div", "setup-bag");
	bag.id = "setup-bag";
	bag.dataset.testid = "setup-bag";
	if (setup.bag.length === 0) {
		const empty = el("p", "muted", "No characters in the bag yet.");
		empty.id = "setup-bag-empty";
		empty.dataset.testid = "setup-bag-empty";
		bag.append(empty);
	}
	for (const [bagIndex, token] of setup.bag.entries()) {
		const chip = el(
			"span",
			`setup-bag-chip team-${token.type}`,
		);
		chip.id = `setup-bag-chip-${bagIndex}-${encodeURIComponent(token.id)}`;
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
	offScript.id = "setup-offscript";
	const nameInput = document.createElement("input");
	nameInput.id = "bag-offscript-name";
	nameInput.dataset.testid = "bag-offscript-name";
	nameInput.setAttribute("aria-label", "Off-script character name");
	nameInput.placeholder = "Off-script character";
	const typeSelect = document.createElement("select");
	typeSelect.id = "bag-offscript-type";
	typeSelect.dataset.testid = "bag-offscript-type";
	typeSelect.setAttribute("aria-label", "Off-script character type");
	for (const type of SCRIPT_TEAMS) {
		const option = document.createElement("option");
		option.value = type;
		option.textContent = TEAM_NAMES[type];
		typeSelect.append(option);
	}
	const addOffScript = el("button", "secondary", "Add off-script");
	addOffScript.type = "button";
	addOffScript.id = "bag-offscript-add";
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
	counts.id = "setup-counts";
	counts.dataset.testid = "setup-counts";
	const countsTitle = el("h3", undefined, "In the bag");
	countsTitle.id = "setup-counts-title";
	counts.append(countsTitle);
	const expectedCounts = referenceCountsFor(state.seatCount);
	const countRow = el("div", "setup-counts-row");
	countRow.id = "setup-counts-row";
	for (const [type, label] of [
		["townsfolk", "Townsfolk"],
		["outsider", "Outsiders"],
		["minion", "Minions"],
		["demon", "Demon"],
	] as const) {
		const selected = setup.bag.filter((token) => token.type === type).length;
		const expected = expectedCounts[type] ?? 0;
		const cell = el("div", `setup-count team-${type}`);
		cell.id = `setup-count-${type}`;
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
	bluffSection.id = "setup-bluffs";
	const bluffTitle = el("h3", undefined, "Demon bluffs");
	bluffTitle.id = "setup-bluffs-title";
	bluffSection.append(bluffTitle);
	const bluffRow = el("div", "setup-bluff-row");
	bluffRow.id = "setup-bluff-row";
	const bluffCharacters = allowed.filter(
		(character) =>
			character.team === "townsfolk" || character.team === "outsider",
	);
	for (let slot = 0; slot < 3; slot += 1) {
		const select = document.createElement("select");
		select.id = `bluff-select-${slot}`;
		select.dataset.testid = "bluff-select";
		select.dataset.slot = String(slot);
		select.setAttribute("aria-label", `Demon bluff ${slot + 1}`);
		const empty = document.createElement("option");
		empty.value = "";
		empty.textContent = "None";
		select.append(empty);
		for (const character of bluffCharacters) {
			const option = document.createElement("option");
			option.value = character.id;
			option.textContent = character.name;
			select.append(option);
		}
		const current = setup.bluffs[slot] ?? null;
		select.value = current?.id ?? "";
		select.addEventListener("change", () => {
			const id = select.value;
			const character = app.packCharacters.find(
				(candidate) => candidate.id === id,
			);
			sendCommand("bluff.set", {
				slot,
				character: character ? tokenFor(character) : null,
			});
		});
		bluffRow.append(select);
	}
	bluffSection.append(
		bluffRow,
		el(
			"p",
			"muted",
			"Picked by hand. Sent when you wake the Demon.",
		),
	);
	main.append(bluffSection);

	const actions = el("div", "setup-actions");
	actions.id = "setup-actions";
	const draw = el("button", "primary", "Draw randomly");
	draw.type = "button";
	draw.id = "draw-randomly";
	draw.dataset.testid = "draw-randomly";
	draw.addEventListener("click", () => sendCommand("bag.draw", {}));
	const distribute = el("button", "primary", "Distribute characters");
	distribute.type = "button";
	distribute.id = "distribute-characters";
	distribute.dataset.testid = "distribute-characters";
	distribute.disabled =
		state.distributed === true || app.pendingDistributeId !== null;
	distribute.addEventListener("click", () => {
		if (app.pendingDistributeId !== null) return;
		app.pendingDistributeId = sendCommand("distribute", {});
		distribute.disabled = true;
	});
	actions.append(draw, distribute);
	main.append(actions);

	const seats = el("section", "setup-seats");
	seats.id = "setup-seats";
	const seatsTitle = el("h2", undefined, "Seats");
	seatsTitle.id = "setup-seats-title";
	seats.append(seatsTitle);
	const seatsList = el("div", "setup-seat-list");
	seatsList.id = "setup-seat-list";
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find(
			(seat) => seat.seatNumber === seatNumber,
		);
		const official = seatData?.character;
		const row = el("div", "setup-seat-row");
		row.id = `setup-seat-row-${seatNumber}`;
		row.dataset.testid = "setup-seat-row";
		row.dataset.seat = String(seatNumber);
		row.addEventListener("dragover", (event) => {
			event.preventDefault();
		});
		row.addEventListener("drop", (event) => {
			event.preventDefault();
			const id = event.dataTransfer?.getData("text/plain") ?? "";
			const token = app.current?.state.setup?.bag.find(
				(candidate) => candidate.id === id,
			);
			if (!token) return;
			sendCommand("character.assign", {
				seatNumber,
				character: token,
			});
		});
		const officialText = el(
			"span",
			"setup-seat-official",
			official?.name ?? "",
		);
		officialText.id = `setup-seat-official-${seatNumber}`;
		officialText.dataset.testid = "setup-seat-official";
		if (official) officialText.dataset.characterId = official.id;
		const officialSelect = document.createElement("select");
		officialSelect.id = `setup-seat-official-select-${seatNumber}`;
		officialSelect.dataset.testid = "setup-seat-official-select";
		officialSelect.className = "setup-seat-select";
		officialSelect.setAttribute(
			"aria-label",
			`Character token for seat ${seatNumber}`,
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
			if (id === "") {
				sendCommand("character.assign", { seatNumber, character: null });
				return;
			}
			const currentOfficial = app.current?.state.seats?.find(
				(candidate) => candidate.seatNumber === seatNumber,
			)?.character;
			const chosen =
				currentOfficial?.id === id
					? currentOfficial
					: (() => {
							const character = app.packCharacters.find(
								(character) => character.id === id,
							);
							return character ? tokenFor(character) : null;
						})();
			if (!chosen) return;
			sendCommand("character.assign", {
				seatNumber,
				character: chosen,
			});
		});
		const rowChildren = [
			el("span", "setup-seat-number", String(seatNumber)),
			el("span", "setup-seat-player", occupant?.name ?? ""),
			officialText,
			officialSelect,
		];
		row.append(...rowChildren);
		seatsList.append(row);
	}
	seats.append(seatsList);
	layout.append(main, seats);
	screen.append(layout);
	const scriptOverlay = renderScriptChangeConfirm();
	if (scriptOverlay) screen.append(scriptOverlay);
	return screen;
}
