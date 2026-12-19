export type BoardPhase = "day" | "night";

export function boardPhaseForState(state: {
	phase?: "day" | "night";
	[key: string]: unknown;
}): BoardPhase {
	return state.phase === "night" ? "night" : "day";
}

export const BOARD_THEME = {
	day: {
		background:
			"radial-gradient(ellipse at 50% 50%, #f4ecdb 0%, #e9dfc9 45%, #d6c7a6 100%)",
		table: {
			fill: "#ddd0b3",
			outline: "#c9b993",
		},
		onBoard: {
			heading: "#2a1f3d",
			subline: "#5a4a75",
			reminder: "#73638c",
			clockFill: "#2a1f3d",
			clockRing: "#5a4a75",
		},
	},
	night: {
		background:
			"radial-gradient(ellipse at 50% 50%, #241838 0%, #160f22 55%, #0d0816 100%)",
		table: {
			fill: "#181126",
			outline: "rgba(58, 44, 82, 0.5)",
		},
	},
} as const;
