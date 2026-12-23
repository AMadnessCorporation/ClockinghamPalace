import { describe, expect, it } from "vitest";
import {
	BOARD_THEME,
	boardPhaseForState,
} from "../packages/client/src/board-theme.js";
import { tokenValue } from "./helpers/tokens.js";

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

	it("reads every board colour from a token in styles/tokens.css", () => {
		const values: string[] = [];
		const collect = (value: unknown) => {
			if (typeof value === "object" && value !== null) {
				Object.values(value).forEach(collect);
			} else values.push(String(value));
		};
		collect(BOARD_THEME);
		expect(values.length).toBeGreaterThan(5);
		for (const value of values) {
			// A value is one token, or the background gradient built from tokens.
			expect(value).toMatch(
				/^(var\(--board-[a-z-]+\)|radial-gradient\(ellipse at 50% 50%, (var\(--board-[a-z-]+\) \d+%,? ?){3}\))$/,
			);
			for (const [, name] of value.matchAll(/var\((--board-[a-z-]+)\)/g)) {
				expect(() => tokenValue(name), name).not.toThrow();
			}
		}
	});

	it("gives every on-board day colour at least 4.5:1 contrast against the day light token", () => {
		const dayColours = Object.keys(BOARD_THEME.day.onBoard);
		expect(dayColours.length).toBeGreaterThanOrEqual(5);
		const toToken = (name: string) =>
			tokenValue(
				`--board-day-${name.replaceAll(/[A-Z]/g, (cap) => `-${cap.toLowerCase()}`)}`,
			);
		for (const name of dayColours) {
			const colour = toToken(name);
			expect(colour, `${name} should be a hex colour`).toMatch(
				/^#[0-9a-f]{6}$/i,
			);
			const dayLight = tokenValue("--board-day-light");
			expect(
				contrastRatio(colour, dayLight),
				`${name} (${colour}) against ${dayLight}`,
			).toBeGreaterThanOrEqual(4.5);
		}
		const values = dayColours.map((name) => toToken(name).toLowerCase());
		expect(values).toContain("#2a1f3d");
		expect(values).toContain("#5a4a75");
	});
});
