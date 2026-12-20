import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	attachCapture,
	type CapturedTraffic,
	DESKTOP,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { seatLocator } from "./helpers/ui.js";

test.use({
	launchOptions: {
		args: [
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

function attachErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	return errors;
}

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

async function seedPlayers(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<void> {
	for (const [name, seatNumber] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seatNumber);
	}
}

async function joinStorytellerWithMic(
	browser: Browser,
	host: RunningHost,
	name = "Rae",
): Promise<{ context: BrowserContext; page: Page; capture: CapturedTraffic }> {
	const context = await browser.newContext({
		viewport: DESKTOP,
		permissions: ["microphone"],
	});
	await context.addInitScript(installFakeMicTone);
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /join as storyteller/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	return { context, page, capture };
}

async function joinPlayerWithMic(
	browser: Browser,
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<{ context: BrowserContext; page: Page; capture: CapturedTraffic }> {
	const context = await browser.newContext({
		viewport: DESKTOP,
		permissions: ["microphone"],
	});
	await context.addInitScript(installFakeMicTone);
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
	return { context, page, capture };
}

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

async function storytellerTileHasAmber(
	page: Page,
	name: string,
): Promise<boolean> {
	return page
		.locator(".storyteller-tile")
		.filter({ hasText: name })
		.evaluate((tile) => {
			const amber = { r: 240, g: 180, b: 90 };
			const candidates = [tile, ...Array.from(tile.querySelectorAll("*"))];
			for (const element of candidates) {
				const style = window.getComputedStyle(element);
				if (Number.parseFloat(style.borderTopWidth) <= 0) continue;
				const match = style.borderTopColor.match(/rgba?\(([^)]+)\)/);
				if (!match) continue;
				const parts = match[1].split(/[,\s/]+/).map(Number);
				if (
					Math.abs((parts[0] ?? 0) - amber.r) < 45 &&
					Math.abs((parts[1] ?? 0) - amber.g) < 50 &&
					Math.abs((parts[2] ?? 0) - amber.b) < 50 &&
					(parts[3] ?? 1) > 0
				) {
					return true;
				}
			}
			return false;
		});
}

async function waitForAudioPair(pageA: Page, pageB: Page): Promise<void> {
	for (const page of [pageA, pageB]) {
		await expect(page.getByTestId("voice-panel")).toHaveAttribute(
			"data-audio-peers",
			"1",
			{ timeout: 15_000 },
		);
	}
}

test.describe("tiles and seat menu", () => {
	test("storyteller tiles share the tile speaking border on the storyteller's own screen and on other screens", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let stContext: BrowserContext | null = null;
		let playerContext: BrowserContext | null = null;
		try {
			await seedPlayers(host, [["Teo", 2]]);
			const st = await joinStorytellerWithMic(browser, host);
			stContext = st.context;
			const ines = await joinPlayerWithMic(browser, host, "Ines", 1);
			playerContext = ines.context;
			const errors = [...attachErrors(st.page), ...attachErrors(ines.page)];

			await waitForAudioPair(st.page, ines.page);
			expect(await storytellerTileHasAmber(st.page, "Rae")).toBe(false);
			expect(await storytellerTileHasAmber(ines.page, "Rae")).toBe(false);

			await setFakeMicTone(st.page, true);
			await expect
				.poll(() => storytellerTileHasAmber(st.page, "Rae"), {
					timeout: 5_000,
				})
				.toBe(true);
			await expect
				.poll(() => storytellerTileHasAmber(ines.page, "Rae"), {
					timeout: 5_000,
				})
				.toBe(true);

			await setFakeMicTone(st.page, false);
			await expect
				.poll(() => storytellerTileHasAmber(st.page, "Rae"), {
					timeout: 3_000,
				})
				.toBe(false);
			await expect
				.poll(() => storytellerTileHasAmber(ines.page, "Rae"), {
					timeout: 3_000,
				})
				.toBe(false);

			expect(errors).toEqual([]);
		} finally {
			await stContext?.close();
			await playerContext?.close();
			await host.stop();
		}
	});
});
