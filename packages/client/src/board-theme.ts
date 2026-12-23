export type BoardPhase = "day" | "night";

export function boardPhaseForState(state: {
	phase?: "day" | "night";
	[key: string]: unknown;
}): BoardPhase {
	return state.phase === "night" ? "night" : "day";
}

// Every colour is a token from styles/tokens.css.
export const BOARD_THEME = {
	day: {
		background:
			"radial-gradient(ellipse at 50% 50%, var(--board-day-light) 0%, var(--board-day-mid) 45%, var(--board-day-dark) 100%)",
		table: {
			fill: "var(--board-day-table-fill)",
			outline: "var(--board-day-table-outline)",
		},
		onBoard: {
			heading: "var(--board-day-heading)",
			subline: "var(--board-day-subline)",
			reminder: "var(--board-day-reminder)",
			clockFill: "var(--board-day-clock-fill)",
			clockRing: "var(--board-day-clock-ring)",
		},
	},
	night: {
		background:
			"radial-gradient(ellipse at 50% 50%, var(--board-night-light) 0%, var(--board-night-mid) 55%, var(--board-night-dark) 100%)",
		table: {
			fill: "var(--board-night-table-fill)",
			outline: "var(--board-night-table-outline)",
		},
	},
} as const;
