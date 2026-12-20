import { sendCommand } from "./commands.js";
import { el } from "./dom.js";
import type { CharacterToken, ProjectedSeat } from "./types.js";

export function seatTokenElement(
	testid: string,
	character: CharacterToken,
	onClick?: (event: MouseEvent) => void,
): HTMLElement {
	const token = el(
		"div",
		`seat-token has-character team-${character.type}`,
	);
	token.dataset.testid = testid;
	token.dataset.characterId = character.id;
	token.append(el("span", "seat-character", character.name));
	if (onClick) {
		token.classList.add("clickable");
		token.addEventListener("click", onClick);
	}
	return token;
}

export function revealTokenForSeatData(
	seatData: ProjectedSeat | undefined,
): CharacterToken | undefined {
	const character = seatData?.character;
	if (!character) return undefined;
	const overrides = (seatData?.reminders ?? []).some((reminder) => {
		if (reminder.kind === "custom") return false;
		const value = reminder.effects?.isCharacter;
		return (
			value === true ||
			(typeof value === "string" && value.length > 0) ||
			/^is the\s+\S/i.test(reminder.text)
		);
	});
	return overrides ? character : (seatData?.shownCharacter ?? character);
}

export function appendStorytellerTokens(
	tile: HTMLElement,
	seatNumber: number,
	seatData: ProjectedSeat | undefined,
	reveal?: { active: boolean; revealed: boolean },
): void {
	if (!seatData?.character) return;
	if (reveal?.active) return;
	tile.append(
		seatTokenElement("token-official", seatData.character, (event) => {
			event.stopPropagation();
			sendCommand("shroud.set", {
				seatNumber,
				shrouded: !(seatData.shrouded ?? false),
			});
		}),
	);
	if (
		seatData.shownCharacter &&
		seatData.shownCharacter.id !== seatData.character.id
	) {
		tile.append(seatTokenElement("token-shown", seatData.shownCharacter));
	}
	const preview = el("div", "shroud-preview");
	preview.dataset.testid = "shroud-preview";
	tile.append(preview);
}
