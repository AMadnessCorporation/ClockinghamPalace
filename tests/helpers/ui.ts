import { expect, type Locator, type Page } from "@playwright/test";

export function seatLocator(page: Page, seatNumber: number): Locator {
	return page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
}

// Clicks a top bar button. One that is waiting in the More menu, because it
// does not fit beside the title at this window width, is reached through it.
export async function clickTopBarButton(
	page: Page,
	selector: string,
): Promise<void> {
	const button = page.locator(selector).first();
	if (await button.isVisible()) {
		await button.click();
		return;
	}
	const menu = page.getByTestId("topbar-overflow-menu");
	if (!(await menu.isVisible())) await page.getByTestId("topbar-overflow").click();
	await menu.locator(selector).click();
}

export async function ensureGameStarted(page: Page): Promise<void> {
	const indicator = page.getByTestId("phase-indicator");
	if (!(await indicator.isVisible().catch(() => false))) return;
	const storytellerControls = page.locator(
		'[data-testid="night-button"], [data-testid="dawn-button"], [data-testid="reveal-grimoire"], [data-testid="game-result-button"]',
	);
	if ((await storytellerControls.count()) === 0) return;
	const label = await indicator.innerText().catch(() => "");
	if (!/setup/i.test(label)) return;
	await page.keyboard.press("n");
	await expect(indicator).toHaveAttribute("data-phase", "night");
	const dawn = page.getByTestId("dawn-button");
	if (await dawn.isVisible().catch(() => false)) {
		await dawn.click();
		await expect(indicator).toHaveAttribute("data-phase", "day");
	}
}

export async function assignCharacterOnBoard(
	page: Page,
	seatNumber: number,
	characterId: string | null,
	shownCharacterId?: string | null,
): Promise<void> {
	await page.evaluate(
		async ({ seatNumber, characterId, shownCharacterId }) => {
			let token: string | null = null;
			let tableId: string | null = null;
			for (let i = 0; i < window.localStorage.length; i += 1) {
				const key = window.localStorage.key(i);
				if (!key?.startsWith("clockingham:")) continue;
				const raw = window.localStorage.getItem(key);
				if (!raw) continue;
				try {
					const parsed = JSON.parse(raw) as {
						token?: unknown;
						tableId?: unknown;
					};
					if (
						typeof parsed.token === "string" &&
						typeof parsed.tableId === "string"
					) {
						token = parsed.token;
						tableId = parsed.tableId;
					}
				} catch {
					// Ignore non-JSON values.
				}
			}
			if (!token || !tableId) throw new Error("No stored storyteller session");
			const headers = {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			};
			const base = `/api/tables/${encodeURIComponent(tableId)}`;
			const resolveToken = async (id: string | null | undefined) => {
				if (!id) return undefined;
				const response = await fetch(`${base}/characters`, { headers });
				if (!response.ok) throw new Error("Could not load pack characters");
				const body = (await response.json()) as {
					characters?: Array<{ id: string; name: string; team: string }>;
				};
				const found = (body.characters ?? []).find(
					(character) => character.id === id,
				);
				if (!found) throw new Error(`Unknown character ${id}`);
				return { id: found.id, name: found.name, type: found.team };
			};
			const official =
				characterId === null ? null : await resolveToken(characterId);
			const shown = await resolveToken(shownCharacterId);
			const response = await fetch(`${base}/seats/character`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					seatNumber,
					character: official,
					...(shown ? { shownCharacter: shown } : {}),
				}),
			});
			if (!response.ok) {
				throw new Error(
					`Could not assign character: ${await response.text()}`,
				);
			}
		},
		{ seatNumber, characterId, shownCharacterId },
	);
}

export async function assignShownCharacterOnBoard(
	page: Page,
	seatNumber: number,
	shownCharacterId: string,
): Promise<void> {
	const officialId = await page.evaluate(async (seatNumber) => {
		let token: string | null = null;
		let tableId: string | null = null;
		for (let i = 0; i < window.localStorage.length; i += 1) {
			const key = window.localStorage.key(i);
			if (!key?.startsWith("clockingham:")) continue;
			const raw = window.localStorage.getItem(key);
			if (!raw) continue;
			try {
				const parsed = JSON.parse(raw) as {
					token?: unknown;
					tableId?: unknown;
				};
				if (
					typeof parsed.token === "string" &&
					typeof parsed.tableId === "string"
				) {
					token = parsed.token;
					tableId = parsed.tableId;
				}
			} catch {
				// Ignore non-JSON values.
			}
		}
		if (!token || !tableId) throw new Error("No stored storyteller session");
		const response = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/session`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!response.ok) throw new Error("Could not load session");
		const body = (await response.json()) as {
			table?: {
				seats?: Array<{
					seatNumber: number;
					character?: { id: string };
				}>;
			};
		};
		const seat = body.table?.seats?.find(
			(candidate) => candidate.seatNumber === seatNumber,
		);
		const id = seat?.character?.id;
		if (!id) throw new Error(`Seat ${seatNumber} has no official character`);
		return id;
	}, seatNumber);
	await assignCharacterOnBoard(page, seatNumber, officialId, shownCharacterId);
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

export type PanelBox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

/**
 * The drag handle of a movable panel (chunk N1): the panel carries
 * `data-movable="<key>"` and its handle carries `data-movable-handle`, either on
 * a descendant or on the panel itself.
 */
export function panelHandle(page: Page, key: string): Locator {
	return page
		.locator(
			`[data-movable="${key}"] [data-movable-handle], [data-movable="${key}"][data-movable-handle]`,
		)
		.first();
}

/** Drags a movable panel by its handle; the pointer stops at the viewport edge. */
export async function dragPanel(
	page: Page,
	panel: Locator,
	key: string,
	dx: number,
	dy: number,
): Promise<{ before: PanelBox | null; after: PanelBox | null }> {
	const handle = panelHandle(page, key);
	await expect(handle).toBeVisible();
	const handleBox = await handle.boundingBox();
	if (!handleBox) throw new Error(`panel ${key} handle has no box`);
	const viewport = page.viewportSize() ?? { width: 0, height: 0 };
	const clamp = (value: number, max: number) =>
		Math.max(1, Math.min(max - 1, value));
	const start = {
		x: handleBox.x + handleBox.width / 2,
		y: handleBox.y + handleBox.height / 2,
	};
	const end = {
		x: clamp(start.x + dx, viewport.width),
		y: clamp(start.y + dy, viewport.height),
	};
	const before = await panel.boundingBox();
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, {
		steps: 4,
	});
	await page.mouse.move(end.x, end.y, { steps: 4 });
	await page.mouse.up();
	const after = await panel.boundingBox();
	return { before, after };
}

export function expectPanelMoved(
	boxes: { before: PanelBox | null; after: PanelBox | null },
	dx: number,
	dy: number,
): void {
	expect(boxes.before).not.toBeNull();
	expect(boxes.after).not.toBeNull();
	if (!boxes.before || !boxes.after) return;
	expect(Math.abs(boxes.after.x - boxes.before.x - dx)).toBeLessThanOrEqual(2);
	expect(Math.abs(boxes.after.y - boxes.before.y - dy)).toBeLessThanOrEqual(2);
}

export function expectSamePlace(
	before: PanelBox | null,
	after: PanelBox | null,
): void {
	expect(before).not.toBeNull();
	expect(after).not.toBeNull();
	if (!before || !after) return;
	expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
	expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
}

/** The whole panel is inside the viewport. */
export async function expectPanelOnScreen(
	page: Page,
	panel: Locator,
): Promise<void> {
	const viewport = page.viewportSize();
	const box = await panel.boundingBox();
	expect(viewport).not.toBeNull();
	expect(box).not.toBeNull();
	if (!viewport || !box) return;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

/**
 * The position this browser keeps for a panel of one table, read from local
 * storage: a key naming the table whose value holds an entry for the panel.
 */
export function storedPanelPosition(
	page: Page,
	tableId: string,
	key: string,
): Promise<{ storageKey: string; value: unknown } | null> {
	return page.evaluate(
		({ tableId, key }) => {
			for (let index = 0; index < window.localStorage.length; index += 1) {
				const storageKey = window.localStorage.key(index);
				if (!storageKey?.includes(tableId)) continue;
				try {
					const parsed: unknown = JSON.parse(
						window.localStorage.getItem(storageKey) ?? "",
					);
					if (
						parsed !== null &&
						typeof parsed === "object" &&
						key in (parsed as Record<string, unknown>)
					) {
						return {
							storageKey,
							value: (parsed as Record<string, unknown>)[key],
						};
					}
				} catch {
					// Not a JSON value.
				}
			}
			return null;
		},
		{ tableId, key },
	);
}
