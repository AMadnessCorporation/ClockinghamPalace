import { describe, expect, it } from "vitest";
import {
	BOARD_THEME,
	boardPhaseForState,
} from "../packages/client/src/board-theme.js";

const DAY_LIGHT = "#f4ecdb";

function relativeLuminance(hex: string): number {
	const channels = [1, 3, 5]
		.map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
		.map((channel) =>
			channel <= 0.04045
				? channel / 12.92
				: ((channel + 0.055) / 1.055) ** 2.4,
		);
	return (
		0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
	);
}

function contrastRatio(foreground: string, background: string): number {
	const lighter = Math.max(
		relativeLuminance(foreground),
		relativeLuminance(background),
	);
	const darker = Math.min(
		relativeLuminance(foreground),
		relativeLuminance(background),
	);
	return (lighter + 0.05) / (darker + 0.05);
}

describe("M1g.1 day and night board backgrounds: theme and phase mapping", () => {
	it("maps setup, day and night to the right board phase", () => {
		expect(boardPhaseForState({})).toBe("day");
		expect(boardPhaseForState({ phase: "day", gameStarted: false })).toBe(
			"day",
		);
		expect(boardPhaseForState({ phase: "day", gameStarted: true })).toBe(
			"day",
		);
		expect(boardPhaseForState({ phase: "night", gameStarted: true })).toBe(
			"night",
		);
	});

	it("keeps the phase the game ended in on game over and grimoire reveal", () => {
		const victory = {
			winner: "good" as const,
			title: "Good Wins",
			announcedBy: "Rae",
		};
		const reveal = {
			phase: "revealing" as const,
			countdownMs: 3000,
			startedAt: 0,
			endsAt: 0,
			revealedSeats: [1],
		};
		expect(
			boardPhaseForState({ phase: "day", victory } as {
				phase?: "day" | "night";
			}),
		).toBe("day");
		expect(
			boardPhaseForState({ phase: "night", victory } as {
				phase?: "day" | "night";
			}),
		).toBe("night");
		expect(
			boardPhaseForState({ phase: "day", reveal } as {
				phase?: "day" | "night";
			}),
		).toBe("day");
		expect(
			boardPhaseForState({ phase: "night", reveal } as {
				phase?: "day" | "night";
			}),
		).toBe("night");
	});

	it("defines the default backgrounds and oval table colours as theme values per phase", () => {
		expect(BOARD_THEME.day.background).toBe(
			"radial-gradient(ellipse at 50% 50%, #f4ecdb 0%, #e9dfc9 45%, #d6c7a6 100%)",
		);
		expect(BOARD_THEME.night.background).toBe(
			"radial-gradient(ellipse at 50% 50%, #241838 0%, #160f22 55%, #0d0816 100%)",
		);
		expect(BOARD_THEME.day.table).toEqual({
			fill: "#ddd0b3",
			outline: "#c9b993",
		});
		expect(BOARD_THEME.night.table.fill).toBe("#181126");
		expect(BOARD_THEME.night.table.outline).toMatch(
			/^(#3a2c52|rgba?\(58,\s*44,\s*82(?:,\s*0?\.5)?\))$/i,
		);
	});

	it("gives every on-board day colour at least 4.5:1 contrast against #f4ecdb", () => {
		const dayColours = Object.entries(BOARD_THEME.day.onBoard);
		expect(dayColours.length).toBeGreaterThanOrEqual(5);
		for (const [name, colour] of dayColours) {
			expect(colour, `${name} should be a hex colour`).toMatch(
				/^#[0-9a-fA-F]{6}$/,
			);
			expect(
				contrastRatio(colour, DAY_LIGHT),
				`${name} (${colour}) against ${DAY_LIGHT}`,
			).toBeGreaterThanOrEqual(4.5);
		}
		const values = dayColours.map(([, colour]) => colour.toLowerCase());
		expect(values).toContain("#2a1f3d");
		expect(values).toContain("#5a4a75");
	});
});
