import { expect, type Locator, type Page } from "@playwright/test";

export function seatLocator(page: Page, seatNumber: number): Locator {
	return page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
}

type Box = { x: number; y: number; width: number; height: number };

export async function clickSeatTile(
	page: Page,
	seatNumber: number,
): Promise<void> {
	const seat = seatLocator(page, seatNumber);
	const tile = seat.getByTestId("seat-tile");
	let box: Box | null = null;
	await expect
		.poll(async () => {
			box = await tile.boundingBox().catch(() => null);
			return box !== null;
		})
		.toBe(true);
	if (!box) throw new Error(`Seat ${seatNumber} tile has no bounding box`);
	const tileBox = box as Box;
	let point = { x: tileBox.width / 2, y: tileBox.height / 2 };
	const token = seat.getByTestId("token-official");
	let tokenBox: Box | null = null;
	if ((await token.count().catch(() => 0)) > 0) {
		await expect
			.poll(async () => {
				if ((await token.count().catch(() => 0)) === 0) {
					tokenBox = null;
					return true;
				}
				tokenBox = await token.boundingBox().catch(() => null);
				return tokenBox !== null;
			})
			.toBe(true);
	}
	const tokenRect = tokenBox as Box | null;
	if (tokenRect) {
		const candidates = [
			{ x: tileBox.width * 0.1, y: tileBox.height * 0.1 },
			{ x: tileBox.width * 0.9, y: tileBox.height * 0.1 },
			{ x: tileBox.width * 0.1, y: tileBox.height * 0.9 },
			{ x: tileBox.width * 0.9, y: tileBox.height * 0.9 },
		];
		const outside = candidates.find(
			(candidate) =>
				candidate.x + tileBox.x < tokenRect.x - 2 ||
				candidate.x + tileBox.x > tokenRect.x + tokenRect.width + 2 ||
				candidate.y + tileBox.y < tokenRect.y - 2 ||
				candidate.y + tileBox.y > tokenRect.y + tokenRect.height + 2,
		);
		if (outside) point = outside;
	}
	await tile.click({ position: point });
}
