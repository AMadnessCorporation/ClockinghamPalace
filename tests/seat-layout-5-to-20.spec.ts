import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";

type SeedPlayer = {
	name: string;
	pronouns: string;
};

const SEED_PLAYERS: SeedPlayer[] = [
	{ name: "Ines", pronouns: "she/her" },
	{ name: "Teo", pronouns: "he/him" },
	{ name: "Juno", pronouns: "they/them" },
	{ name: "Bram", pronouns: "he/him" },
	{ name: "Odile", pronouns: "she/her" },
	{ name: "Ash", pronouns: "he/him" },
	{ name: "Kit", pronouns: "he/him" },
	{ name: "Priya", pronouns: "she/her" },
	{ name: "Lena", pronouns: "she/her" },
	{ name: "Nora", pronouns: "she/her" },
	{ name: "Omar", pronouns: "he/him" },
	{ name: "Sora", pronouns: "they/them" },
	{ name: "Tessa", pronouns: "she/her" },
	{ name: "Umar", pronouns: "he/him" },
	{ name: "Vera", pronouns: "she/her" },
	{ name: "Wes", pronouns: "he/him" },
	{ name: "Yara", pronouns: "she/her" },
	{ name: "Zane", pronouns: "he/him" },
];

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		pronouns?: string;
		role: "storyteller" | "player" | "spectator";
		hostToken?: string;
	},
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

async function apiClaim(
	host: RunningHost,
	token: string,
	seatNumber: number,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(res.status).toBe(200);
}

/**
 * Seeds a table with a storyteller, spectators, and claimed + open seats,
 * leaving a few seats open so both occupied and empty seats render in every layout.
 */
async function seedTable(host: RunningHost, seatCount: number): Promise<void> {
	await apiJoin(host, {
		name: "Rae",
		role: "storyteller",
		hostToken: host.hostToken,
	});
	await apiJoin(host, { name: "Ren", role: "spectator" });
	await apiJoin(host, { name: "Tal", role: "spectator" });

	// Leave 2-3 seats open so both occupied and clickable empty seats are visible
	const openSeats =
		seatCount === 12
			? new Set([4, 9, 11])
			: new Set([Math.ceil(seatCount / 3), seatCount]);

	let playerIndex = 0;
	for (let seat = 1; seat <= seatCount; seat += 1) {
		if (openSeats.has(seat)) continue;
		const person = SEED_PLAYERS[playerIndex % SEED_PLAYERS.length];
		playerIndex += 1;
		const token = await apiJoin(host, {
			name: person.name,
			pronouns: person.pronouns,
			role: "player",
		});
		await apiClaim(host, token, seat);
	}
}

async function joinViewer(
	page: Page,
	host: RunningHost,
	name: string,
): Promise<void> {
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

type Rect = { x: number; y: number; width: number; height: number };

function rectsOverlap(a: Rect, b: Rect): boolean {
	return (
		a.x < b.x + b.width - 1 &&
		a.x + a.width - 1 > b.x &&
		a.y < b.y + b.height - 1 &&
		a.y + a.height - 1 > b.y
	);
}

async function assertSeatGeometry(
	page: Page,
	expectedSeats: number,
	viewport: { width: number; height: number },
): Promise<void> {
	const seats = page.getByTestId("seat");
	await expect(seats).toHaveCount(expectedSeats);

	const tiles = page.getByTestId("seat-tile");
	await expect(tiles).toHaveCount(expectedSeats);

	const transforms = await seats.evaluateAll((els) =>
		els.map((el) => window.getComputedStyle(el).transform),
	);
	for (const transform of transforms) {
		expect(transform).not.toBe("none");
	}

	const boxes: Rect[] = [];
	for (let i = 0; i < expectedSeats; i += 1) {
		const box = await tiles.nth(i).boundingBox();
		expect(box).not.toBeNull();
		if (!box) continue;
		expect(box.width).toBeGreaterThanOrEqual(44);
		expect(box.height).toBeGreaterThanOrEqual(44);
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
		expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
		boxes.push(box);
	}

	for (let i = 0; i < boxes.length; i += 1) {
		for (let j = i + 1; j < boxes.length; j += 1) {
			expect(
				rectsOverlap(boxes[i], boxes[j]),
				`Seat tiles ${i + 1} and ${j + 1} overlapped (${JSON.stringify(boxes[i])} vs ${JSON.stringify(boxes[j])})`,
			).toBe(false);
		}
	}
}

test.describe("M0.4 scenario: seat-layout-5-to-20", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	for (const seatCount of [5, 6, 7, 12, 20]) {
		test(`desktop layout for ${seatCount} seats renders cleanly with visual baseline`, async ({
			page,
		}) => {
			const viewport = { width: 1280, height: 800 };
			await page.setViewportSize(viewport);
			const host = await startHost({ name: "Thornfield", seats: seatCount });
			try {
				await seedTable(host, seatCount);
				await joinViewer(page, host, "Mo");

				await expect(page.getByTestId("voice-panel")).toBeVisible();
				await expect(page.getByTestId("bottom-tabs")).toBeHidden();
				await assertSeatGeometry(page, seatCount, viewport);

				await expect(page).toHaveScreenshot(`desktop-${seatCount}.png`, {
					animations: "disabled",
					maxDiffPixelRatio: 0.01,
				});

				// Sidebar can be hidden and restored
				if (seatCount === 12) {
					await page.getByRole("button", { name: /hide.*panel/i }).click();
					await expect(page.getByTestId("voice-panel")).toBeHidden();
					await page.getByRole("button", { name: /show.*panel/i }).click();
					await expect(page.getByTestId("voice-panel")).toBeVisible();
				}
			} finally {
				await host.stop();
			}
		});
	}

	for (const seatCount of [5, 12, 20]) {
		test(`phone layout for ${seatCount} seats collapses panels to bottom tabs with visual baseline`, async ({
			page,
		}) => {
			const viewport = { width: 390, height: 844 };
			await page.setViewportSize(viewport);
			const host = await startHost({ name: "Thornfield", seats: seatCount });
			try {
				await seedTable(host, seatCount);
				await joinViewer(page, host, "Mo");

				const bottomTabs = page.getByTestId("bottom-tabs");
				await expect(bottomTabs).toBeVisible();
				await expect(page.getByTestId("voice-panel")).toBeHidden();

				// Bottom tab buttons meet 44px touch target requirement
				const voiceTab = bottomTabs.getByRole("button", { name: /^voice$/i });
				const boardTab = bottomTabs.getByRole("button", { name: /^board$/i });
				const voiceBox = await voiceTab.boundingBox();
				expect(voiceBox?.height ?? 0).toBeGreaterThanOrEqual(44);

				await assertSeatGeometry(page, seatCount, viewport);

				await expect(page).toHaveScreenshot(`phone-${seatCount}.png`, {
					animations: "disabled",
					maxDiffPixelRatio: 0.01,
				});

				// Tapping Voice opens the Voice/Text sheet without listing anyone; tapping Board closes it
				await voiceTab.click();
				await expect(page.getByTestId("voice-panel")).toBeVisible();
				await expect(page.getByTestId("voice-panel")).toContainText(/voice/i);
				await expect(page.getByTestId("voice-panel")).not.toContainText("Mo");
				await boardTab.click();
				await expect(page.getByTestId("voice-panel")).toBeHidden();
			} finally {
				await host.stop();
			}
		});
	}

	test("storyteller Copy join link button stays unsquished at mobile width", async ({
		page,
	}) => {
		const viewport = { width: 390, height: 844 };
		await page.setViewportSize(viewport);
		const host = await startHost({ name: "Thornfield", seats: 12 });
		try {
			await page.goto(host.hostUrl);
			await page.getByLabel(/display name/i).fill("Rae");
			await page.getByRole("button", { name: /join as storyteller/i }).click();
			await expect(page.getByTestId("join-screen")).toBeHidden();

			await page.getByTestId("toolbar-more").click();
			const copyButton = page
				.getByTestId("toolbar-more-menu")
				.getByRole("button", { name: /copy join link/i });
			await expect(copyButton).toBeVisible();
			const box = await copyButton.boundingBox();
			expect(box).not.toBeNull();
			if (box) {
				expect(box.height).toBeGreaterThanOrEqual(44);
				expect(box.height).toBeLessThanOrEqual(52);
				expect(box.x).toBeGreaterThanOrEqual(0);
				expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
			}
			const clipped = await copyButton.evaluate(
				(el) => el.scrollWidth > el.clientWidth + 1,
			);
			expect(clipped).toBe(false);
		} finally {
			await host.stop();
		}
	});
});
