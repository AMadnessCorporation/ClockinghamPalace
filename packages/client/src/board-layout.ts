// Where the oval table and the seats go on a board of a given size. Pure
// maths, so the same board size always gives the same layout.

// The oval is never more than this many times as wide as it is tall.
export const OVAL_WIDEST = 1.6;
// Below this a tile can no longer be read; the layout gives up shrinking.
const MIN_TILE = 32;

// The tile size a roomy board uses.
export function nominalTile(seatCount: number, phone: boolean): number {
	return phone
		? seatCount <= 5
			? 60
			: seatCount <= 7
				? 56
				: seatCount <= 12
					? 52
					: 45
		: seatCount <= 5
			? 96
			: seatCount <= 7
				? 88
				: seatCount <= 12
					? 76
					: seatCount <= 16
						? 68
						: 64;
}

export type BoardLayout = {
	rx: number;
	ry: number;
	tile: number;
	// The centre of every seat, from the top clockwise.
	seats: Array<{ x: number; y: number }>;
};

function seatCentres(
	seatCount: number,
	cx: number,
	cy: number,
	rx: number,
	ry: number,
): Array<{ x: number; y: number }> {
	return Array.from({ length: seatCount }, (_, index) => {
		const angle = (index / seatCount) * Math.PI * 2;
		return { x: cx + rx * Math.sin(angle), y: cy - ry * Math.cos(angle) };
	});
}

function seatsOverlap(
	seats: Array<{ x: number; y: number }>,
	tile: number,
): boolean {
	for (let i = 0; i < seats.length; i += 1) {
		for (let j = i + 1; j < seats.length; j += 1) {
			const a = seats[i];
			const b = seats[j];
			if (!a || !b) continue;
			if (
				tile - Math.abs(a.x - b.x) > 0.4 &&
				tile - Math.abs(a.y - b.y) > 0.4
			) {
				return true;
			}
		}
	}
	return false;
}

export function boardLayout(
	width: number,
	height: number,
	seatCount: number,
	phone: boolean,
): BoardLayout {
	const cx = width / 2;
	const cy = height / 2;
	const gapX = phone ? 0.5 : 12;
	const verticalMargin = seatCount >= 14 ? 38 : 52;
	// The oval takes the largest size that fits the board with this tile; the
	// tile shrinks until no two seats overlap.
	const ovalFor = (tile: number) => {
		const half = tile / 2;
		const widest = width / 2 - half - gapX;
		const tallest = height / 2 - half - verticalMargin;
		// A phone board always gets a circle.
		const widestRatio = phone ? 1 : OVAL_WIDEST;
		const ry = Math.max(1, Math.min(tallest, widest));
		const rx = Math.max(1, Math.min(widest, ry * widestRatio));
		return { rx, ry };
	};
	let tile = nominalTile(seatCount, phone);
	let oval = ovalFor(tile);
	let seats = seatCentres(seatCount, cx, cy, oval.rx, oval.ry);
	while (tile > MIN_TILE && seatsOverlap(seats, tile)) {
		tile -= 1;
		oval = ovalFor(tile);
		seats = seatCentres(seatCount, cx, cy, oval.rx, oval.ry);
	}
	return { ...oval, tile, seats };
}
