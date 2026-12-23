import { describe, expect, it } from "vitest";
import {
	boardLayout,
	OVAL_WIDEST,
} from "../packages/client/src/board-layout.js";

type Viewport = { width: number; height: number };

const VIEWPORTS: Viewport[] = [
	{ width: 1920, height: 600 },
	{ width: 1440, height: 900 },
	{ width: 1200, height: 450 },
	{ width: 1100, height: 800 },
	{ width: 1000, height: 900 },
	{ width: 900, height: 1000 },
	{ width: 800, height: 900 },
	{ width: 769, height: 700 },
	{ width: 768, height: 700 },
	{ width: 390, height: 844 },
	{ width: 2000, height: 1000 },
];

// The board is what is left of the viewport beside the side panels, under the
// one-row top bar and, on a phone, above the bottom tabs.
function boardSize(viewport: Viewport): { width: number; height: number } {
	const phone = viewport.width <= 768;
	const sidePanels = viewport.width >= 1100 ? 540 : 0;
	return {
		width: viewport.width - sidePanels,
		height: viewport.height - (phone ? 125 : 65),
	};
}

function problems(
	width: number,
	height: number,
	seatCount: number,
	phone: boolean,
): string[] {
	const layout = boardLayout(width, height, seatCount, phone);
	const { rx, ry, tile } = layout;
	const found: string[] = [];
	const ratio = rx / ry;
	// A hair over, for floating point.
	if (!(ratio >= 1 && ratio <= OVAL_WIDEST + 1e-9)) {
		found.push(`oval ratio ${ratio.toFixed(2)}`);
	}
	if (rx * 2 > width || ry * 2 > height) found.push("oval leaves the board");
	const half = tile / 2;
	for (const [index, seat] of layout.seats.entries()) {
		if (
			seat.x - half < -0.01 ||
			seat.x + half > width + 0.01 ||
			seat.y - half < -0.01 ||
			seat.y + half > height + 0.01
		) {
			found.push(`seat ${index + 1} leaves the board`);
		}
		for (let other = index + 1; other < layout.seats.length; other += 1) {
			const neighbour = layout.seats[other];
			if (other === undefined) continue;
			const overlapX = tile - Math.abs(seat.x - neighbour.x);
			const overlapY = tile - Math.abs(seat.y - neighbour.y);
			if (overlapX > 0.4 && overlapY > 0.4) {
				found.push(`seats ${index + 1} and ${other + 1} overlap`);
			}
		}
	}
	return found;
}

describe("C9 board layout", () => {
	for (const seatCount of [5, 10, 20]) {
		it(`keeps every seat inside the board, apart from the others, around an oval of 1 to 1.6 at ${seatCount} seats`, () => {
			for (const viewport of VIEWPORTS) {
				const { width, height } = boardSize(viewport);
				const phone = viewport.width <= 768;
				expect(
					problems(width, height, seatCount, phone),
					`${viewport.width}x${viewport.height}`,
				).toEqual([]);
			}
		});
	}

	it("holds across a sweep of board shapes and seat counts", () => {
		for (let seatCount = 5; seatCount <= 20; seatCount += 1) {
			// The narrowest desktop board is a 769 px window; a phone board is 390 px wide.
			for (const [phone, narrowest] of [
				[false, 769],
				[true, 380],
			] as const) {
				for (let width = narrowest; width <= 1500; width += 40) {
					for (let height = 440; height <= 1000; height += 40) {
						expect(
							problems(width, height, seatCount, phone),
							`${phone ? "phone " : ""}${width}x${height} ${seatCount}`,
						).toEqual([]);
					}
				}
			}
		}
	});

	it("shrinks tiles only when the space around the oval is too small", () => {
		// Roomy boards keep the current tile sizes.
		expect(boardLayout(900, 783, 10, false).tile).toBe(76);
		expect(boardLayout(900, 783, 5, false).tile).toBe(96);
		expect(boardLayout(1460, 935, 20, false).tile).toBe(64);
		// A wide, short board trades tile size for a fitting oval.
		const short = boardLayout(1380, 535, 20, false);
		expect(short.tile).toBeLessThan(64);
		expect(short.rx * 2).toBeLessThanOrEqual(1380);
		expect(short.ry * 2).toBeLessThanOrEqual(535);
		// Tiles never grow past their current size.
		expect(boardLayout(4000, 3000, 5, false).tile).toBe(96);
	});

	it("sizes the phone circle from the smaller of the board's width and height", () => {
		// 768x700: a wide, short phone board.
		const short = boardLayout(768, 575, 10, true);
		expect(short.rx).toBe(short.ry);
		expect(short.ry * 2).toBeLessThanOrEqual(575);
		// 390x844: a narrow, tall phone board.
		const tall = boardLayout(390, 719, 20, true);
		expect(tall.rx).toBe(tall.ry);
		expect(tall.rx * 2).toBeLessThanOrEqual(390);
	});

	it("gives a size the same layout after resizing through other sizes", () => {
		const direct = boardLayout(900, 783, 20, false);
		for (const viewport of VIEWPORTS) {
			const { width, height } = boardSize(viewport);
			boardLayout(width, height, 20, viewport.width <= 768);
		}
		expect(boardLayout(900, 783, 20, false)).toEqual(direct);
	});
});
