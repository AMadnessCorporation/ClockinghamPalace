import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import { openNightCardForSeat } from "./night-cards.js";
import { isOpen, overlay } from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { characterGroups, initials } from "./shared.js";
import { app } from "./state.js";
import type {
	PublicParticipant,
	PublicTableState,
	ReferenceCharacter,
} from "./types.js";

export function guessStoreKey(
	state: PublicTableState,
	me: PublicParticipant,
): string {
	return `${state.tableId}:${me.seatNumber ?? me.name}`;
}

export function guessedCharacterForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
): string | null {
	const tableGuesses = app.playerNightGuesses[guessStoreKey(state, me)];
	if (!tableGuesses) return null;
	for (const [characterId, names] of Object.entries(tableGuesses)) {
		if (names.includes(occupantName)) return characterId;
	}
	return null;
}

export function clearGuessForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
): void {
	const tableGuesses = app.playerNightGuesses[guessStoreKey(state, me)];
	if (!tableGuesses) return;
	for (const [id, names] of Object.entries(tableGuesses)) {
		const index = names.indexOf(occupantName);
		if (index >= 0) names.splice(index, 1);
		if (names.length === 0) delete tableGuesses[id];
	}
}

export function setGuessForSeat(
	state: PublicTableState,
	me: PublicParticipant,
	occupantName: string,
	characterId: string,
): void {
	clearGuessForSeat(state, me, occupantName);
	const key = guessStoreKey(state, me);
	let tableGuesses = app.playerNightGuesses[key];
	if (!tableGuesses) {
		tableGuesses = {};
		app.playerNightGuesses[key] = tableGuesses;
	}
	let names = tableGuesses[characterId];
	if (!names) {
		names = [];
		tableGuesses[characterId] = names;
	}
	names.push(occupantName);
}

export async function fetchReference(): Promise<void> {
	if (!app.current) return;
	const tableId = app.current.state.tableId;
	const token = app.current.token;
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/reference`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!res.ok) return;
		const body = (await res.json()) as {
			characters?: ReferenceCharacter[];
			nightOrder?: { first?: unknown; other?: unknown };
		};
		if (app.current?.state.tableId !== tableId) return;
		app.referenceCharacters = Array.isArray(body.characters)
			? body.characters
			: [];
		const first = body.nightOrder?.first;
		const other = body.nightOrder?.other;
		app.referenceNightOrder = {
			first: Array.isArray(first)
				? first.filter((id): id is string => typeof id === "string")
				: [],
			other: Array.isArray(other)
				? other.filter((id): id is string => typeof id === "string")
				: [],
		};
		app.referenceLoaded = true;
	} catch {
		// The reference loads again the next time Characters is opened.
	}
}

export function ensureReferenceLoaded(): void {
	if (!app.current || app.referenceLoaded || app.referenceLoading) return;
	app.referenceLoading = true;
	void (async () => {
		try {
			await fetchReference();
			if (
				app.current &&
				(isOpen("night-card") ||
					app.playerNightCharacterPickerOpen ||
					overlay("guess-picker") !== null ||
					(app.rightPanelTab === "characters" || app.rightPanelTab === "night-order"))
			) {
				renderJoinedView();
			}
		} finally {
			app.referenceLoading = false;
		}
	})();
}

export function renderCharacterReference(state: PublicTableState): HTMLElement {
	const reference = el("section", "character-reference");
	reference.dataset.testid = "character-reference";
	reference.id = "character-reference";
	const header = el("div", "character-reference-header");
	header.id = "character-reference-header";
	const title = el("h2", "character-reference-title", state.scriptName);
	title.id = "character-reference-title";
	title.dataset.testid = "character-reference-title";
	header.append(title);
	reference.append(header);
	const list = el("div", "character-reference-list");
	list.dataset.testid = "character-reference-list";
	list.id = "character-reference-list";
	for (const [type, headingText] of characterGroups) {
		const group = el("section", "reference-group");
		group.id = `reference-group-${type}`;
		group.dataset.testid = "reference-group";
		group.dataset.type = type;
		group.append(el("h3", "reference-group-heading", headingText));
		for (const character of app.referenceCharacters.filter(
			(candidate) => candidate.team === type,
		)) {
			const entry = el("article", "reference-character");
			entry.id = `reference-character-${encodeURIComponent(character.id)}`;
			entry.dataset.testid = "reference-character";
			entry.dataset.characterId = character.id;
			const icon = el(
				"span",
				`reference-character-icon team-${character.team}`,
				initials(character.name),
			);
			icon.dataset.testid = "reference-character-icon";
			icon.setAttribute("aria-hidden", "true");
			const body = el("div", "reference-character-body");
			body.append(
				el("strong", "reference-character-name", character.name),
				el("p", "reference-character-ability", character.ability),
			);
			entry.append(icon, body);
			group.append(entry);
		}
		list.append(group);
	}
	reference.append(list);
	return reference;
}

export function renderNightOrder(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const reference = el("section", "night-order");
	reference.dataset.testid = "night-order";
	reference.id = "night-order";
	const selected =
		app.nightOrderTab ?? (state.nightType === "other" ? "other" : "first");
	const header = el("div", "night-order-header");
	header.id = "night-order-header";
	const title = el("h2", "night-order-title", "Night order");
	title.id = "night-order-title";
	header.append(title);
	const tabs = el("div", "night-order-tabs");
	tabs.id = "night-order-tabs";
	const tab = (label: string, value: "first" | "other", testid: string) => {
		const button = el(
			"button",
			selected === value ? "night-order-tab active" : "night-order-tab",
			label,
		);
		button.type = "button";
		button.id = testid;
		button.dataset.testid = testid;
		button.setAttribute("aria-pressed", String(selected === value));
		button.addEventListener("click", () => {
			app.nightOrderTab = value;
			renderJoinedView();
		});
		return button;
	};
	tabs.append(
		tab("First night", "first", "night-order-tab-first"),
		tab("Other nights", "other", "night-order-tab-other"),
	);
	header.append(tabs);
	reference.append(header);
	const isPlayer = me.role === "player";
	const guessKey = guessStoreKey(state, me);
	// Players and spectators see the same list; only players add guesses and only storytellers add holder data.

	const steps = el("div", "night-order-steps");
	steps.id = "night-order-steps";
	const fixedStep = (stepId: string, label: string) => {
		const step = el("div", "night-order-step fixed", label);
		step.id = `night-order-step-${stepId}`;
		step.dataset.testid = "night-order-step";
		step.dataset.stepId = stepId;
		return step;
	};
	steps.append(fixedStep("dusk", "Dusk"));
	if (selected === "first") {
		steps.append(
			fixedStep("minion-info", "Minion info"),
			fixedStep("demon-info", "Demon info"),
		);
	}
	const seatedIds = new Set(
		(state.seats ?? []).map((seat) => seat.character?.id),
	);
	const nightNumber = (character: ReferenceCharacter) =>
		selected === "first" ? character.firstNight : character.otherNight;
	const order = app.referenceNightOrder?.[selected] ?? [];
	const orderIndex = new Map(order.map((id, index) => [id, index]));
	const roles = app.referenceCharacters
		.filter((character) => {
			const number = nightNumber(character);
			const isSeatedDrifter =
				character.team === "traveller" && seatedIds.has(character.id);
			if (character.team === "traveller" && !isSeatedDrifter) {
				return false;
			}
			if (order.length > 0) {
				if (orderIndex.has(character.id)) return true;
				if (!isSeatedDrifter) return false;
			}
			return typeof number === "number" && number > 0;
		})
		.sort((a, b) => {
			const ia = orderIndex.get(a.id);
			const ib = orderIndex.get(b.id);
			if (ia !== undefined && ib !== undefined) return ia - ib;
			const diff = (nightNumber(a) ?? 0) - (nightNumber(b) ?? 0);
			if (diff !== 0) return diff;
			return a.id.localeCompare(b.id);
		});
	for (const character of roles) {
		const step = el("div", "night-order-step");
		step.id = `night-order-step-${encodeURIComponent(character.id)}`;
		step.dataset.testid = "night-order-step";
		step.dataset.characterId = character.id;
		const roleName = el(
			"span",
			`night-order-role team-${character.team}`,
			character.name,
		);
		roleName.id = `night-order-role-${encodeURIComponent(character.id)}`;
		step.append(roleName);
		const instruction =
			selected === "first"
				? character.firstNightReminder
				: character.otherNightReminder;
		if (typeof instruction === "string" && instruction.length > 0) {
			const note = el("p", "night-order-instruction", instruction);
			note.id = `night-order-instruction-${encodeURIComponent(character.id)}`;
			note.dataset.testid = "night-order-instruction";
			step.append(note);
		}
		if (isPlayer) {
			// shortcut: guesses live in client memory keyed by table and seat; move to saved personal-board storage later.
			let tableGuesses = app.playerNightGuesses[guessKey];
			if (!tableGuesses) {
				tableGuesses = {};
				app.playerNightGuesses[guessKey] = tableGuesses;
			}
			for (const [guessIndex, guess] of (
				tableGuesses[character.id] ?? []
			).entries()) {
				const item = el("span", "night-order-guess", guess);
				item.id = `night-order-guess-${encodeURIComponent(character.id)}-${guessIndex}-${encodeURIComponent(guess)}`;
				item.dataset.testid = "night-order-guess";
				step.append(item);
			}
		} else if (me.role === "storyteller") {
			const holderSeats = (state.seats ?? []).filter(
				(seat) => seat.character?.id === character.id,
			);
			const inPlay = holderSeats.length > 0;
			const complete =
				inPlay && holderSeats.every((seat) => seat.awake === true);
			const current =
				typeof state.lastWokenSeat === "number" &&
				holderSeats.some(
					(seat) => seat.seatNumber === state.lastWokenSeat,
				);
			step.dataset.inPlay = String(inPlay);
			step.dataset.complete = String(complete);
			step.dataset.current = String(current);
			if (!inPlay) step.classList.add("not-in-play");
			if (complete) step.classList.add("complete");
			if (current) step.classList.add("current");
			for (const seat of holderSeats) {
				const occupant = state.participants.find(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber === seat.seatNumber,
				);
				const holder = el(
					"button",
					seat.awake === true
						? "night-order-holder awake"
						: "night-order-holder",
					seat.awake === true && seat.wokenBy
						? `${occupant?.name ?? `Seat ${seat.seatNumber}`} · with ${seat.wokenBy}`
						: (occupant?.name ?? `Seat ${seat.seatNumber}`),
				);
				holder.type = "button";
				holder.id = `night-order-holder-${encodeURIComponent(character.id)}-${seat.seatNumber}`;
				holder.dataset.testid = "night-order-holder";
				holder.dataset.seat = String(seat.seatNumber);
				holder.addEventListener("click", () => {
					sendCommand("seat.wake", {
						seatNumbers: [seat.seatNumber],
					});
					openNightCardForSeat(seat.seatNumber);
				});
				step.append(holder);
			}
			if (complete) {
				const mark = el("span", "night-order-complete", "✓");
				mark.id = `night-order-complete-${encodeURIComponent(character.id)}`;
				mark.dataset.testid = "night-order-complete";
				step.append(mark);
			}
		}
		steps.append(step);
	}
	steps.append(fixedStep("dawn", "Dawn"));
	reference.append(steps);
	return reference;
}

export function renderRightPanel(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const panel = el("aside", "right-panel");
	panel.dataset.testid = "right-panel";
	panel.id = "right-panel";
	if (me.role === "player" && me.seatNumber !== null) {
		const ownSeat = state.seats?.find(
			(seat) => seat.seatNumber === me.seatNumber,
		);
		if (ownSeat?.shownCharacter) {
			const card = el("section", "your-character");
			card.id = "your-character";
			card.dataset.testid = "your-character";
			const ownTitle = el("h2", undefined, "Your character");
			ownTitle.id = "your-character-title";
			const ownName = el("strong", "your-character-name", ownSeat.shownCharacter.name);
			ownName.id = "your-character-name";
			card.append(ownTitle, ownName);
			if (ownSeat.alignment) {
				const alignment = el(
					"span",
					`your-character-alignment team-${ownSeat.shownCharacter.type}`,
					ownSeat.alignment === "good" ? "Good" : "Evil",
				);
				alignment.id = "your-character-alignment";
				card.append(alignment);
			}
			panel.append(card);
		}
	}
	const header = el("div", "right-panel-header");
	header.id = "right-panel-header";
	const tabs = el("div", "right-panel-tabs");
	tabs.id = "right-panel-tabs";
	const tabButton = (label: string, tab: "characters" | "night-order") => {
		const button = el(
			"button",
			app.rightPanelTab === tab ? "right-tab active" : "right-tab",
		);
		button.type = "button";
		button.id = `right-tab-${tab}`;
		button.dataset.tab = tab;
		button.append(
			el("span", undefined, label),
			el("span", "key-hint", tab === "characters" ? "C" : "O"),
		);
		button.setAttribute("aria-pressed", String(app.rightPanelTab === tab));
		button.addEventListener("click", () => {
			app.rightPanelTab = tab;
			app.rightPanelOpen = true;
			if (tab === "characters") ensureReferenceLoaded();
			renderJoinedView();
		});
		return button;
	};
	tabs.append(
		tabButton("Characters", "characters"),
		tabButton("Night order", "night-order"),
	);
	const hide = el("button", "icon-button", "›");
	hide.type = "button";
	hide.id = "right-panel-hide";
	hide.dataset.action = "hide-panel";
	hide.setAttribute("aria-label", "Hide panel");
	hide.addEventListener("click", () => {
		app.rightPanelHidden = true;
		app.rightPanelOpen = false;
		renderJoinedView();
	});
	header.append(tabs, hide);
	panel.append(header);
	if (app.rightPanelTab === "characters") {
		panel.append(renderCharacterReference(state));
	} else {
		panel.append(renderNightOrder(state, me));
	}
	return panel;
}
