import { expect, type Page, test } from "@playwright/test";
import { patchBrowserNewContexts } from "./helpers/fake-mic.js";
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

test.beforeEach(async ({ browser }) => {
	patchBrowserNewContexts(browser);
});

type DebugPeerRow = {
	peerId: string | null;
	mode: string | null;
	codec: string | null;
	localCandidateType: string | null;
	remoteCandidateType: string | null;
	roundTripMs: string | null;
	jitterBufferDelayMs: string | null;
	packetsLost: string | null;
	packetsLostLastSecond: string | null;
	playbackBufferMs: string | null;
	framesDropped: string | null;
	text: string;
};

type DebugAudioContext = {
	state: string | null;
	baseLatencyMs: string | null;
	outputLatencyMs: string | null;
	text: string;
};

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

async function readPeerRows(page: Page): Promise<DebugPeerRow[]> {
	return page.getByTestId("diagnostics-peer").evaluateAll((nodes) =>
		nodes.map((node) => ({
			peerId: node.getAttribute("data-peer-id"),
			mode: node.getAttribute("data-mode"),
			codec: node.getAttribute("data-codec"),
			localCandidateType: node.getAttribute("data-local-candidate-type"),
			remoteCandidateType: node.getAttribute("data-remote-candidate-type"),
			roundTripMs: node.getAttribute("data-round-trip-ms"),
			jitterBufferDelayMs: node.getAttribute("data-jitter-buffer-delay-ms"),
			packetsLost: node.getAttribute("data-packets-lost"),
			packetsLostLastSecond: node.getAttribute(
				"data-packets-lost-last-second",
			),
			playbackBufferMs: node.getAttribute("data-playback-buffer-ms"),
			framesDropped: node.getAttribute("data-frames-dropped"),
			text: node.textContent ?? "",
		})),
	);
}

async function readAudioContext(page: Page): Promise<DebugAudioContext | null> {
	const locator = page.getByTestId("diagnostics-audio-context");
	if ((await locator.count()) === 0) return null;
	return locator.evaluate((node) => ({
		state: node.getAttribute("data-state"),
		baseLatencyMs: node.getAttribute("data-base-latency-ms"),
		outputLatencyMs: node.getAttribute("data-output-latency-ms"),
		text: node.textContent ?? "",
	}));
}

function isNumberText(value: string | null): boolean {
	return (
		typeof value === "string" &&
		value.trim() !== "" &&
		Number.isFinite(Number(value))
	);
}

function isIntegerText(value: string | null): boolean {
	return typeof value === "string" && /^\d+$/.test(value);
}

function isCandidateType(value: string | null): boolean {
	return value === "host" || value === "srflx" || value === "relay";
}

async function waitForDirectPeerFields(page: Page): Promise<void> {
	await expect
		.poll(
			async () => {
				const rows = await readPeerRows(page);
				const audio = await readAudioContext(page);
				const row = rows.find((candidate) => candidate.mode === "direct");
				if (!row || !audio) return false;
				return (
					Boolean(row.peerId) &&
					isCandidateType(row.localCandidateType) &&
					isCandidateType(row.remoteCandidateType) &&
					isNumberText(row.roundTripMs) &&
					isNumberText(row.jitterBufferDelayMs) &&
					isIntegerText(row.packetsLost) &&
					isIntegerText(row.packetsLostLastSecond) &&
					audio.state === "running" &&
					isNumberText(audio.baseLatencyMs) &&
					(isNumberText(audio.outputLatencyMs) ||
						audio.outputLatencyMs === "not reported")
				);
			},
			{ timeout: 30_000 },
		)
		.toBe(true);
}

test.describe("diagnostics latency stats", () => {
	test("the ?debug view shows candidate types, round-trip time, jitter-buffer delay, packets lost and audio latency for a direct Chromium pair", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({
			name: "Latency Diagnostics",
			seats: 6,
		});
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone", "clipboard-read", "clipboard-write"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone", "clipboard-read", "clipboard-write"],
		});
		try {
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			await joinAndClaimSeat(pageA, `${host.joinUrl}?debug=1`, "Ines", 1);
			await joinAndClaimSeat(pageB, `${host.joinUrl}?debug=1`, "Teo", 2);

			for (const page of [pageA, pageB]) {
				await expect(page.getByTestId("diagnostics")).toBeVisible();
				await waitForDirectPeerFields(page);
				const rows = await readPeerRows(page);
				const row = rows.find((candidate) => candidate.mode === "direct");
				const audio = await readAudioContext(page);
				expect(row).toBeDefined();
				expect(audio).not.toBeNull();
				if (!row || !audio) continue;
				expect(row.localCandidateType).toMatch(/^(host|srflx|relay)$/);
				expect(row.remoteCandidateType).toMatch(/^(host|srflx|relay)$/);
				expect(Number(row.roundTripMs)).toBeGreaterThanOrEqual(0);
				expect(Number(row.jitterBufferDelayMs)).toBeGreaterThanOrEqual(0);
				expect(Number(row.packetsLost)).toBeGreaterThanOrEqual(0);
				expect(Number(row.packetsLostLastSecond)).toBeGreaterThanOrEqual(0);
				expect(row.text).toContain(row.localCandidateType ?? "");
				expect(row.text).toContain(row.remoteCandidateType ?? "");
				expect(row.text).toContain(row.roundTripMs ?? "");
				expect(row.text).toContain(row.jitterBufferDelayMs ?? "");
				expect(row.text).toContain(row.packetsLost ?? "");
				expect(row.text).toContain(row.packetsLostLastSecond ?? "");
				expect(row.text).not.toContain("NaN");
				expect(row.text).not.toContain("undefined");
				expect(audio.text).toContain(audio.baseLatencyMs ?? "");
				expect(audio.text).toContain(audio.outputLatencyMs ?? "");
				expect(audio.text).not.toContain("NaN");
				expect(audio.text).not.toContain("undefined");
			}
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});
});
