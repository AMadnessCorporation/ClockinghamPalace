import { app } from "./state.js";
import type { PublicParticipant, PublicTableState } from "./types.js";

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
