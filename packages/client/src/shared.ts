import { SCRIPT_TEAMS, TEAM_NAMES } from "@clockingham/palace-engine";
import type { PublicTableState } from "./types.js";

export function initials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return "?";
	if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
	return (words[0][0] + words[1][0]).toUpperCase();
}

export function seatedCount(state: PublicTableState): number {
	return state.participants.filter(
		(p) => p.role === "player" && p.seatNumber !== null,
	).length;
}

export function seatPlayerName(
	state: PublicTableState,
	seatNumber: number | null,
): string {
	if (seatNumber === null) return "No nominator";
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" &&
			participant.seatNumber === seatNumber,
	);
	return occupant?.name ?? `Seat ${seatNumber}`;
}

export function seatSummary(state: PublicTableState): string {
	const seated = seatedCount(state);
	if (seated === 0) return `Empty table — ${state.seatCount} seats open`;
	return `${seated} seated · ${state.seatCount - seated} seats open`;
}

export function slugify(name: string): string {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "off-pack"
	);
}

export const characterGroups: ReadonlyArray<[string, string]> = SCRIPT_TEAMS.map(
	(team): [string, string] => [
		team,
		team === "traveller" ? "Drifters" : TEAM_NAMES[team],
	],
);
