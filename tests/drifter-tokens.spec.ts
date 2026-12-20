import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	joinPlayer,
	joinSpectator,
	joinStoryteller,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	seatLocator,
} from "./helpers/ui.js";

const DRIFTER_IDS = [
	"bandit",
	"poboy",
	"cowboy",
	"escape-hatch",
	"paper-pusher",
] as const;

async function apiJoin(
	host: RunningHost,
	body: { name: string; role: "storyteller" | "player" | "spectator" },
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

async function distributeCharacters(page: Page): Promise<void> {
	await page.keyboard.press("5");
	const setup = page.getByTestId("setup-screen");
	await expect(setup).toBeVisible();
	const distribute = setup.getByTestId("distribute-characters");
	await expect(distribute).toBeEnabled();
	await distribute.click();
	await expect(distribute).toBeDisabled();
	await page.keyboard.press("Escape");
	await expect(setup).toHaveCount(0);
}

async function openNightOrder(page: Page): Promise<Locator> {
	await page.keyboard.press("o");
	const nightOrder = page
		.getByTestId("right-panel")
		.getByTestId("night-order");
	await expect(nightOrder).toBeVisible();
	await expect(
		nightOrder
			.locator('[data-testid="night-order-step"][data-character-id]')
			.first(),
	).toBeVisible();
	return nightOrder;
}

function drifterTokenText(seat: Locator): Locator {
	return seat.getByText(/^(Bandit|BA)$/i).first();
}

test.describe("drifter tokens and night order", () => {
	test("a player sees a Drifter's token face up while a non-Drifter's token on another seat stays face down", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const junoToken = await apiJoin(host, { name: "Juno", role: "player" });
			await apiClaim(host, junoToken, 3);
			const teoToken = await apiJoin(host, { name: "Teo", role: "player" });
			await apiClaim(host, teoToken, 2);

			await assignCharacterOnBoard(st.page, 1, "cook");
			await assignCharacterOnBoard(st.page, 2, "bandit");
			await assignCharacterOnBoard(st.page, 3, "clairvoyant");
			await distributeCharacters(st.page);

			await expect(drifterTokenText(seatLocator(ines.page, 2))).toBeVisible();
			await expect(
				seatLocator(ines.page, 3).locator(
					'[data-character-id="clairvoyant"]',
				),
			).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 3).getByText(/^(Clairvoyant|CL)$/i),
			).toHaveCount(0);
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toContainText(/cook/i);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a spectator sees the same", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const inesToken = await apiJoin(host, { name: "Ines", role: "player" });
			await apiClaim(host, inesToken, 1);
			const teoToken = await apiJoin(host, { name: "Teo", role: "player" });
			await apiClaim(host, teoToken, 2);

			await assignCharacterOnBoard(st.page, 1, "cook");
			await assignCharacterOnBoard(st.page, 2, "bandit");
			await distributeCharacters(st.page);

			await expect(drifterTokenText(seatLocator(sora.page, 2))).toBeVisible();
			await expect(
				seatLocator(sora.page, 1).locator('[data-character-id="cook"]'),
			).toHaveCount(0);
			await expect(
				seatLocator(sora.page, 1).getByText(/^(Cook|CO)$/i),
			).toHaveCount(0);
			expect(sora.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the storyteller's view is unchanged for both", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const inesToken = await apiJoin(host, { name: "Ines", role: "player" });
			await apiClaim(host, inesToken, 1);
			const teoToken = await apiJoin(host, { name: "Teo", role: "player" });
			await apiClaim(host, teoToken, 2);

			await assignCharacterOnBoard(st.page, 1, "cook");
			await assignCharacterOnBoard(st.page, 2, "bandit");

			for (const seatNumber of [1, 2]) {
				await expect(
					seatLocator(st.page, seatNumber).getByTestId("token-official"),
				).toHaveCount(1);
			}
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toContainText("Cook");
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toHaveAttribute("data-character-id", "cook");
			await expect(
				seatLocator(st.page, 2).getByTestId("token-official"),
			).toContainText("Bandit");
			await expect(
				seatLocator(st.page, 2).getByTestId("token-official"),
			).toHaveAttribute("data-character-id", "bandit");
			await expect(
				seatLocator(st.page, 2).getByTestId("token-official"),
			).toHaveClass(/team-drifter/);

			await distributeCharacters(st.page);
			await expect(
				seatLocator(st.page, 1).getByTestId("token-official"),
			).toContainText("Cook");
			await expect(
				seatLocator(st.page, 2).getByTestId("token-official"),
			).toContainText("Bandit");
			expect(st.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("with a Drifter on a seat, the Night order lists that character for the storyteller and for players on the nights it has an action", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await assignCharacterOnBoard(st.page, 1, "bandit");
			await distributeCharacters(st.page);

			for (const entry of [
				{ label: "storyteller", page: st.page },
				{ label: "player", page: ines.page },
			]) {
				const nightOrder = await openNightOrder(entry.page);
				for (const night of ["first", "other"] as const) {
					await nightOrder.getByTestId(`night-order-tab-${night}`).click();
					await expect(
						nightOrder.getByTestId(`night-order-tab-${night}`),
					).toHaveAttribute("aria-pressed", "true");
					await expect(
						nightOrder.locator(
							'[data-testid="night-order-step"][data-character-id="bandit"]',
						),
						`${entry.label} ${night} bandit`,
					).toHaveCount(1);
					await expect(
						nightOrder.locator(
							'[data-testid="night-order-step"][data-character-id="bandit"]',
						),
						`${entry.label} ${night} bandit visible`,
					).toBeVisible();
					await expect(
						nightOrder.locator(
							'[data-testid="night-order-step"][data-character-id="poboy"]',
						),
						`${entry.label} ${night} poboy`,
					).toHaveCount(0);
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("with no Drifter on any seat, the Night order leaves every Drifter out, even if the Drifter is among the game's chosen characters", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await st.page.keyboard.press("5");
			const setup = st.page.getByTestId("setup-screen");
			await expect(setup).toBeVisible();
			for (const characterId of ["bandit", "poboy"]) {
				await setup
					.locator(
						`[data-testid="setup-character-add"][data-character-id="${characterId}"]`,
					)
					.click();
				await expect(
					setup.locator(
						`[data-testid="setup-bag-chip"][data-character-id="${characterId}"]`,
					),
				).toHaveCount(1);
			}
			await st.page.keyboard.press("Escape");
			await expect(setup).toHaveCount(0);

			for (const entry of [
				{ label: "storyteller", page: st.page },
				{ label: "player", page: ines.page },
			]) {
				const nightOrder = await openNightOrder(entry.page);
				for (const night of ["first", "other"] as const) {
					await nightOrder.getByTestId(`night-order-tab-${night}`).click();
					await expect(
						nightOrder.getByTestId(`night-order-tab-${night}`),
					).toHaveAttribute("aria-pressed", "true");
					const ids = await nightOrder
						.locator(
							'[data-testid="night-order-step"][data-character-id]',
						)
						.evaluateAll((elements) =>
							elements.map(
								(element) => element.getAttribute("data-character-id") ?? "",
							),
						);
					for (const drifterId of DRIFTER_IDS) {
						expect(ids, `${entry.label} ${night} ${drifterId}`).not.toContain(
							drifterId,
						);
					}
					expect(ids, `${entry.label} ${night} clairvoyant`).toContain(
						"clairvoyant",
					);
					expect(ids, `${entry.label} ${night} toxin mixer`).toContain(
						"toxin-mixer",
					);
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the grimoire reveal still starts with every token face down", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			for (const [name, seat] of [
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			] as const) {
				const token = await apiJoin(host, { name, role: "player" });
				await apiClaim(host, token, seat);
			}

			await assignCharacterOnBoard(st.page, 1, "cook");
			await assignCharacterOnBoard(st.page, 2, "clairvoyant");
			await assignCharacterOnBoard(st.page, 3, "toxin-mixer");
			await assignCharacterOnBoard(st.page, 4, "devil");
			await assignCharacterOnBoard(st.page, 5, "bandit");
			await distributeCharacters(st.page);

			await expect(drifterTokenText(seatLocator(ines.page, 5))).toBeVisible();
			await expect(drifterTokenText(seatLocator(sora.page, 5))).toBeVisible();

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await st.page.evaluate(() => {
				const observer = new MutationObserver(() => {
					const panel = document.querySelector(
						'[data-testid="reveal-panel"]',
					);
					if (panel?.getAttribute("data-phase") !== "revealing") return;
					const button = document.querySelector<HTMLButtonElement>(
						'[data-testid="reveal-halt"]',
					);
					if (button) {
						button.click();
						observer.disconnect();
					}
				});
				observer.observe(document.body, {
					childList: true,
					subtree: true,
					attributes: true,
				});
			});
			await st.page.keyboard.press("g");
			const panel = st.page.getByTestId("reveal-panel");
			await expect(panel).toHaveAttribute("data-phase", "halted", {
				timeout: 12_000,
			});

			const revealedSeats = await st.page
				.locator('[data-testid="seat"][data-revealed="true"]')
				.evaluateAll((elements) =>
					elements.map((element) => Number(element.getAttribute("data-seat"))),
				);
			expect(revealedSeats).not.toContain(5);

			for (const page of [st.page, ines.page, sora.page]) {
				await expect(seatLocator(page, 5)).toHaveAttribute(
					"data-revealed",
					"false",
				);
				for (let seatNumber = 1; seatNumber <= 5; seatNumber += 1) {
					const seat = seatLocator(page, seatNumber);
					if (revealedSeats.includes(seatNumber)) {
						await expect(seat.getByTestId("token-reveal")).toBeVisible();
						await expect(seat.getByTestId("token-face-down")).toHaveCount(0);
						continue;
					}
					await expect(seat.getByTestId("token-face-down")).toBeVisible();
					await expect(
						seat.locator(".seat-token.has-character"),
					).toHaveCount(0);
					await expect(seat.getByTestId("token-reveal")).toHaveCount(0);
					await expect(seat).not.toContainText(/Bandit/i);
				}
			}
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(sora.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});
});
