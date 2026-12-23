import { expect, type Page, test } from "@playwright/test";
import {
	acceptRequest,
	requestCard,
	requestChatWithEnter,
} from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";

test.use({
	launchOptions: {
		args: [
			...launchArgs,
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

const AMBER = "rgb(240, 180, 90)";
const DEFAULT_OCCUPIED_BORDER = "rgb(58, 44, 82)";
const MINE_BORDER = "rgb(110, 168, 255)";

type PeerDiagnostics = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	muted: boolean;
	peers: PeerDiagnostics[];
};

async function readCommsDiagnostics(page: Page): Promise<CommsDiagnostics> {
	return page.evaluate(async () => {
		const api = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<CommsDiagnostics>;
				};
			}
		).__clockinghamComms;
		if (!api) throw new Error("__clockinghamComms diagnostics missing");
		return api.getDiagnostics();
	});
}

// Replaces the browser microphone with a controllable oscillator so tests can
// switch between a tone and true silence without touching mute.
function installFakeMicTone(): void {
	const holder = window as unknown as {
		__setFakeMicTone?: (on: boolean) => void;
	};
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices) return;
	mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
		if (!constraints?.audio) {
			throw new Error("expected an audio-only request");
		}
		const ctx = new AudioContext();
		void ctx.resume().catch(() => {});
		const oscillator = ctx.createOscillator();
		oscillator.type = "sine";
		oscillator.frequency.value = 440;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const destination = ctx.createMediaStreamDestination();
		oscillator.connect(gain);
		gain.connect(destination);
		oscillator.start();
		holder.__setFakeMicTone = (on: boolean) => {
			gain.gain.value = on ? 0.4 : 0;
		};
		return destination.stream;
	};
}

async function setFakeMicTone(page: Page, on: boolean): Promise<void> {
	await page.waitForFunction(
		() =>
			typeof (window as unknown as { __setFakeMicTone?: unknown })
				.__setFakeMicTone === "function",
	);
	await page.evaluate((next) => {
		(
			window as unknown as { __setFakeMicTone: (on: boolean) => void }
		).__setFakeMicTone(next);
	}, on);
}

async function joinAndClaimSeat(
	page: Page,
	joinUrl: string,
	name: string,
	seatNumber: number,
): Promise<void> {
	await page.goto(joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await page
		.locator(`[data-testid="seat"][data-seat="${seatNumber}"]`)
		.getByRole("button")
		.click();
	await expect(
		page.locator(`[data-testid="seat"][data-seat="${seatNumber}"]`),
	).toHaveAttribute("data-occupied", "true");
}

async function tileBorderColor(page: Page, seatNumber: number): Promise<string> {
	return page
		.locator(
			`[data-testid="seat"][data-seat="${seatNumber}"] [data-testid="seat-tile"]`,
		)
		.evaluate((el) => window.getComputedStyle(el).borderTopColor);
}

async function conversationSquareBorderColor(
	page: Page,
	name: string,
): Promise<string> {
	return page
		.locator(
			`[data-testid="conversation-member"][data-name="${name}"]`,
		)
		.evaluate((el) => window.getComputedStyle(el).borderTopColor);
}

async function waitForDirectPair(pageA: Page, pageB: Page): Promise<void> {
	for (const page of [pageA, pageB]) {
		await expect(page.getByTestId("voice-panel")).toHaveAttribute(
			"data-audio-peers",
			"1",
			{ timeout: 15_000 },
		);
		await expect(page.getByTestId("remote-audio")).toHaveCount(1, {
			timeout: 15_000,
		});
	}
}

test.describe("M0.10 speaking indicator", () => {
	test("fake-mic tone lights the speaker's amber border on both screens, holds briefly, and silence clears it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Amber Bell", seats: 6 });
		const contextInes = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await waitForDirectPair(pageInes, pageTeo);

			// Nobody is talking at first: own tile has the blue "you" border and
			// the listener sees the ordinary occupied border.
			expect(await tileBorderColor(pageInes, 1)).toBe(MINE_BORDER);
			expect(await tileBorderColor(pageTeo, 1)).toBe(DEFAULT_OCCUPIED_BORDER);

			// Ines speaks: her own tile and Teo's view of her tile both show amber,
			// while Teo's silent tile stays normal.
			await setFakeMicTone(pageInes, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => tileBorderColor(page, 1), { timeout: 5_000 })
					.toBe(AMBER);
			}
			expect(await tileBorderColor(pageInes, 2)).toBe(
				DEFAULT_OCCUPIED_BORDER,
			);
			expect(await tileBorderColor(pageTeo, 2)).toBe(MINE_BORDER);

			// Silence does not drop the border instantly (short hold), then clears it.
			await setFakeMicTone(pageInes, false);
			await pageInes.waitForTimeout(150);
			expect(await tileBorderColor(pageInes, 1)).toBe(AMBER);
			expect(await tileBorderColor(pageTeo, 1)).toBe(AMBER);
			await expect
				.poll(() => tileBorderColor(pageInes, 1), { timeout: 3_000 })
				.toBe(MINE_BORDER);
			await expect
				.poll(() => tileBorderColor(pageTeo, 1), { timeout: 3_000 })
				.toBe(DEFAULT_OCCUPIED_BORDER);

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});

	test("a relayed pair lights the speaker's border on both screens and clears on silence", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({
			name: "Amber Relay",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const contextInes = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);

			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							return (
								diag.hasMic &&
								diag.peers.length === 1 &&
								diag.peers[0]?.relayed === true
							);
						},
						{ timeout: 25_000 },
					)
					.toBe(true);
			}

			await setFakeMicTone(pageInes, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => tileBorderColor(page, 1), { timeout: 5_000 })
					.toBe(AMBER);
			}

			await setFakeMicTone(pageInes, false);
			await expect
				.poll(() => tileBorderColor(pageInes, 1), { timeout: 3_000 })
				.toBe(MINE_BORDER);
			await expect
				.poll(() => tileBorderColor(pageTeo, 1), { timeout: 3_000 })
				.toBe(DEFAULT_OCCUPIED_BORDER);

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});

	test("a muted player never lights on either screen", async ({ browser }) => {
		const host = await startHost({ name: "Quiet Bell", seats: 6 });
		const contextInes = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);

			const muteButton = pageInes.locator('[data-action="toggle-mute"]');
			await expect(muteButton).toBeVisible({ timeout: 10_000 });
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "true");
			expect((await readCommsDiagnostics(pageInes)).muted).toBe(true);

			await waitForDirectPair(pageInes, pageTeo);
			await setFakeMicTone(pageInes, true);

			for (let sample = 0; sample < 20; sample += 1) {
				expect(await tileBorderColor(pageInes, 1)).toBe(MINE_BORDER);
				expect(await tileBorderColor(pageTeo, 1)).toBe(
					DEFAULT_OCCUPIED_BORDER,
				);
				await pageInes.waitForTimeout(50);
			}

			// Unmuting the same tone lights the tile, proving the muted state is
			// what kept it dark.
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "false");
			await expect
				.poll(() => tileBorderColor(pageInes, 1), { timeout: 5_000 })
				.toBe(AMBER);
			await expect
				.poll(() => tileBorderColor(pageTeo, 1), { timeout: 5_000 })
				.toBe(AMBER);

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});

	test("phone view shows own tile light blue, amber while speaking with the hold, and another player's tile amber only while they speak", async ({
		browser,
	}) => {
		const viewport = { width: 390, height: 844 };
		const host = await startHost({ name: "Blue Bell", seats: 6 });
		const contextInes = await browser.newContext({
			viewport,
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport,
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await waitForDirectPair(pageInes, pageTeo);

			// Silent: each own tile is light blue; the other player's tile has
			// the ordinary occupied border (no amber).
			expect(await tileBorderColor(pageInes, 1)).toBe(MINE_BORDER);
			expect(await tileBorderColor(pageInes, 2)).toBe(
				DEFAULT_OCCUPIED_BORDER,
			);
			expect(await tileBorderColor(pageTeo, 2)).toBe(MINE_BORDER);
			expect(await tileBorderColor(pageTeo, 1)).toBe(
				DEFAULT_OCCUPIED_BORDER,
			);

			// Ines speaks: her own tile switches to amber on both screens,
			// while Teo's silent tiles keep their light blue and occupied borders.
			await setFakeMicTone(pageInes, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => tileBorderColor(page, 1), { timeout: 5_000 })
					.toBe(AMBER);
			}
			expect(await tileBorderColor(pageInes, 2)).toBe(
				DEFAULT_OCCUPIED_BORDER,
			);
			expect(await tileBorderColor(pageTeo, 2)).toBe(MINE_BORDER);

			// Silence holds amber briefly, then the own tile returns to light
			// blue and the other screen's tile to the ordinary occupied border.
			await setFakeMicTone(pageInes, false);
			await pageInes.waitForTimeout(150);
			expect(await tileBorderColor(pageInes, 1)).toBe(AMBER);
			expect(await tileBorderColor(pageTeo, 1)).toBe(AMBER);
			await expect
				.poll(() => tileBorderColor(pageInes, 1), { timeout: 3_000 })
				.toBe(MINE_BORDER);
			await expect
				.poll(() => tileBorderColor(pageTeo, 1), { timeout: 3_000 })
				.toBe(DEFAULT_OCCUPIED_BORDER);

			// Another player's tile: Teo speaks, so his tile turns amber on
			// both screens while Ines's silent tile stays non-amber.
			await setFakeMicTone(pageTeo, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => tileBorderColor(page, 2), { timeout: 5_000 })
					.toBe(AMBER);
			}
			expect(await tileBorderColor(pageInes, 1)).toBe(MINE_BORDER);
			expect(await tileBorderColor(pageTeo, 1)).toBe(
				DEFAULT_OCCUPIED_BORDER,
			);

			await setFakeMicTone(pageTeo, false);
			await expect
				.poll(() => tileBorderColor(pageInes, 2), { timeout: 3_000 })
				.toBe(DEFAULT_OCCUPIED_BORDER);
			await expect
				.poll(() => tileBorderColor(pageTeo, 2), { timeout: 3_000 })
				.toBe(MINE_BORDER);

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});

	test("the speaking member's room square has the amber border on both screens", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Amber Room", seats: 6 });
		const contextInes = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await waitForDirectPair(pageInes, pageTeo);
			for (const page of [pageInes, pageTeo]) {
				await page.locator('[data-action="room-Tavern"]').click();
				await expect(page.getByTestId("conversation-overlay")).toBeVisible();
			}
			expect(
				await conversationSquareBorderColor(pageInes, "Ines"),
			).not.toBe(AMBER);
			expect(
				await conversationSquareBorderColor(pageTeo, "Teo"),
			).not.toBe(AMBER);

			// Ines speaks: her room square turns amber on both screens; Teo's does not.
			await setFakeMicTone(pageInes, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Ines"), {
						timeout: 5_000,
					})
					.toBe(AMBER);
				await expect(
					conversationSquareBorderColor(page, "Teo"),
				).not.toBe(AMBER);
			}
			await setFakeMicTone(pageInes, false);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Ines"), {
						timeout: 3_000,
					})
					.not.toBe(AMBER);
			}

			// Teo speaks: his room square turns amber on both screens; Ines's does not.
			await setFakeMicTone(pageTeo, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Teo"), {
						timeout: 5_000,
					})
					.toBe(AMBER);
				await expect(
					conversationSquareBorderColor(page, "Ines"),
				).not.toBe(AMBER);
			}
			await setFakeMicTone(pageTeo, false);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Teo"), {
						timeout: 3_000,
					})
					.not.toBe(AMBER);
			}

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});

	test("the speaking member's conversation square has the amber border on both screens", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Amber Chat", seats: 6 });
		const contextInes = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1440, height: 900 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(installFakeMicTone);
			await contextTeo.addInitScript(installFakeMicTone);
			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const errors: string[] = [];
			for (const page of [pageInes, pageTeo]) {
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await waitForDirectPair(pageInes, pageTeo);
			await requestChatWithEnter(pageInes, 2);
			await expect(requestCard(pageTeo, "incoming", "Ines")).toBeVisible();
			await acceptRequest(pageTeo, "Ines");
			for (const page of [pageInes, pageTeo]) {
				await expect(page.getByTestId("conversation-overlay")).toBeVisible();
			}
			expect(await conversationSquareBorderColor(pageInes, "Ines")).not.toBe(
				AMBER,
			);
			expect(await conversationSquareBorderColor(pageTeo, "Ines")).not.toBe(
				AMBER,
			);

			// Ines speaks: her square turns amber on both screens; Teo's does not.
			await setFakeMicTone(pageInes, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Ines"), {
						timeout: 5_000,
					})
					.toBe(AMBER);
				await expect(
					conversationSquareBorderColor(page, "Teo"),
				).not.toBe(AMBER);
			}
			await setFakeMicTone(pageInes, false);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Ines"), {
						timeout: 3_000,
					})
					.not.toBe(AMBER);
			}

			// Teo speaks: his square turns amber on both screens; Ines's does not.
			await setFakeMicTone(pageTeo, true);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Teo"), {
						timeout: 5_000,
					})
					.toBe(AMBER);
				await expect(
					conversationSquareBorderColor(page, "Ines"),
				).not.toBe(AMBER);
			}
			await setFakeMicTone(pageTeo, false);
			for (const page of [pageInes, pageTeo]) {
				await expect
					.poll(() => conversationSquareBorderColor(page, "Teo"), {
						timeout: 3_000,
					})
					.not.toBe(AMBER);
			}

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await host.stop();
		}
	});
});
