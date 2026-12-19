import type { Locator, Page } from "@playwright/test";

export function seatLocator(page: Page, seatNumber: number): Locator {
	return page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
}

// Clicks the seat tile outside the character token so the seat menu opens
// instead of the token's shroud toggle.
async function waitForBox(
	locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const box = await locator.boundingBox().catch(() => null);
		if (box) return box;
		await locator.page().waitForTimeout(50);
	}
	return null;
}

export async function clickSeatTile(
	page: Page,
	seatNumber: number,
): Promise<void> {
	const seat = seatLocator(page, seatNumber);
	const tile = seat.getByTestId("seat-tile");
	const box = await waitForBox(tile);
	if (!box) throw new Error(`Seat ${seatNumber} tile has no bounding box`);
	let point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const token = seat.getByTestId("token-official");
	if ((await token.count()) > 0) {
		const tokenBox = await waitForBox(token);
		if (tokenBox) {
			const candidates = [
				{ x: box.x + box.width * 0.1, y: box.y + box.height * 0.1 },
				{ x: box.x + box.width * 0.9, y: box.y + box.height * 0.1 },
				{ x: box.x + box.width * 0.1, y: box.y + box.height * 0.9 },
				{ x: box.x + box.width * 0.9, y: box.y + box.height * 0.9 },
			];
			const outside = candidates.find(
				(candidate) =>
					candidate.x < tokenBox.x - 2 ||
					candidate.x > tokenBox.x + tokenBox.width + 2 ||
					candidate.y < tokenBox.y - 2 ||
					candidate.y > tokenBox.y + tokenBox.height + 2,
			);
			if (outside) point = outside;
		}
	}
	await page.mouse.click(point.x, point.y);
}
