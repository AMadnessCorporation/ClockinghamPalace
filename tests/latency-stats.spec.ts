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

// Simulates a browser that does not report outputLatency or a round-trip time,
// and supplies deterministic inbound audio stats that grow linearly over time.
function missingLatencyStatsScript(): void {
	const g = window as unknown as {
		AudioContext?: typeof AudioContext;
		RTCPeerConnection?: {
			prototype: {
				getStats: (...args: unknown[]) => Promise<RTCStatsReport>;
			};
		};
	};
	const NativeAudio = g.AudioContext;
	if (typeof NativeAudio === "function") {
		const Wrapped = function (
			this: unknown,
			...args: ConstructorParameters<typeof AudioContext>
		) {
			const ctx = new NativeAudio(...args);
			Object.defineProperty(ctx, "outputLatency", {
				configurable: true,
				get: () => undefined,
			});
			return ctx;
		} as unknown as typeof AudioContext;
		Wrapped.prototype = NativeAudio.prototype;
		Object.setPrototypeOf(Wrapped, NativeAudio);
		g.AudioContext = Wrapped;
	}
	const proto = g.RTCPeerConnection?.prototype;
	if (!proto) return;
	const original = proto.getStats;
	let startedAt: number | null = null;
	proto.getStats = function (
		this: unknown,
		...args: unknown[]
	): Promise<RTCStatsReport> {
		return original.apply(this, args).then((report) => {
			const entries: Array<[string, Record<string, unknown>]> = [];
			let hasInboundAudio = false;
			report.forEach((value, key) => {
				const stat = { ...(value as unknown as Record<string, unknown>) };
				entries.push([key, stat]);
				if (stat.type === "candidate-pair") {
					delete stat.currentRoundTripTime;
				}
				if (
					stat.type === "inbound-rtp" &&
					(stat.kind === "audio" || stat.mediaType === "audio")
				) {
					hasInboundAudio = true;
				}
			});
			if (hasInboundAudio) {
				if (startedAt === null) startedAt = performance.now();
				const elapsed = (performance.now() - startedAt) / 1000;
				for (const [, stat] of entries) {
					if (
						stat.type === "inbound-rtp" &&
						(stat.kind === "audio" || stat.mediaType === "audio")
					) {
						// Change over one second gives 0.5 / 100 seconds = 5 ms, while
						// the cumulative ratio stays above 25 ms.
						stat.jitterBufferDelay = 10 + 0.5 * elapsed;
						stat.jitterBufferEmittedCount = Math.floor(100 + 100 * elapsed);
						stat.packetsLost = Math.floor(10 + 3 * elapsed);
					}
				}
			}
			return new Map(entries) as unknown as RTCStatsReport;
		});
	};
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

	test("the ?debug copy button copies the whole debug view as text", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({
			name: "Latency Copy",
			seats: 6,
		});
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone", "clipboard-read", "clipboard-write"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextC = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		try {
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const pageC = await contextC.newPage();
			await joinAndClaimSeat(pageA, `${host.joinUrl}?debug=1`, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);
			await joinAndClaimSeat(pageC, host.joinUrl, "Nora", 3);

			await expect
				.poll(
					async () => {
						const rows = await readPeerRows(pageA);
						const audio = await readAudioContext(pageA);
						return (
							rows.length === 2 &&
							rows.every(
								(row) =>
									row.mode === "direct" &&
									Boolean(row.peerId) &&
									isCandidateType(row.localCandidateType) &&
									isCandidateType(row.remoteCandidateType) &&
									isNumberText(row.roundTripMs) &&
									isNumberText(row.jitterBufferDelayMs) &&
									isIntegerText(row.packetsLost) &&
									isIntegerText(row.packetsLostLastSecond),
							) &&
							audio?.state === "running" &&
							isNumberText(audio.baseLatencyMs)
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);

			const diagnostics = pageA.getByTestId("diagnostics");
			const copyButton = diagnostics.getByRole("button", { name: /copy/i });
			await expect(copyButton).toBeVisible();
			await pageA.evaluate(() => {
				const capture = (event: Event) => {
					const button = event.target;
					if (!(button instanceof HTMLElement)) return;
					const content = button.nextElementSibling;
					if (!(content instanceof HTMLElement)) return;
					const text = [...content.children]
						.map((child) => (child.textContent ?? "").trim())
						.filter(Boolean)
						.join("\n");
					(
						window as unknown as { __debugCopySnapshot?: string }
					).__debugCopySnapshot = text;
				};
				document.addEventListener("click", capture, {
					capture: true,
					once: true,
				});
			});
			await copyButton.click();
			const snapshot = await pageA.evaluate(() => {
				const value = (
					window as unknown as { __debugCopySnapshot?: string }
				).__debugCopySnapshot;
				if (value === undefined) throw new Error("copy snapshot not captured");
				return value;
			});
			let copied = "";
			await expect
				.poll(async () => {
					copied = await pageA.evaluate(() =>
						navigator.clipboard.readText(),
					);
					return copied;
				})
				.toBe(snapshot);
			expect(copied).toContain("Audio context");
			const lines = copied.split("\n");
			expect(lines).toHaveLength(3);
			expect(lines[0]).toMatch(
				/^Audio context: running base latency \d+(?:\.\d+)? ms output latency (?:\d+(?:\.\d+)? ms|not reported)$/,
			);
			for (const row of lines.slice(1)) {
				expect(row).toMatch(
					/^\S+ direct (?:audio\/)?(?:opus|pcm16) local (?:host|srflx|relay) remote (?:host|srflx|relay) rtt (?:\d+(?:\.\d+)? ms|not reported) jitter (?:\d+(?:\.\d+)? ms|not reported) lost \d+ last second \d+ sent \d+ received \d+ buffer \d+ ms dropped \d+$/,
				);
			}
			expect(copied).not.toContain("NaN");
			expect(copied).not.toContain("undefined");
		} finally {
			await contextA.close();
			await contextB.close();
			await contextC.close();
			await host.stop();
		}
	});

	test("the ?debug view shows not reported for missing latency and packets lost total plus the change over the last second", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({
			name: "Latency Missing Stats",
			seats: 6,
		});
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		await contextA.addInitScript(missingLatencyStatsScript);
		try {
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			await joinAndClaimSeat(pageA, `${host.joinUrl}?debug=1`, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);

			await expect
				.poll(
					async () => {
						const rows = await readPeerRows(pageA);
						const audio = await readAudioContext(pageA);
						const row = rows.find((candidate) => candidate.mode === "direct");
						if (!row || !audio) return false;
						const jitter = Number(row.jitterBufferDelayMs);
						const lost = Number(row.packetsLost);
						const lostLastSecond = Number(row.packetsLostLastSecond);
						return (
							Boolean(row.peerId) &&
							isCandidateType(row.localCandidateType) &&
							isCandidateType(row.remoteCandidateType) &&
							row.roundTripMs === "not reported" &&
							audio.outputLatencyMs === "not reported" &&
							audio.state === "running" &&
							isNumberText(audio.baseLatencyMs) &&
							isNumberText(row.jitterBufferDelayMs) &&
							jitter >= 4 &&
							jitter <= 6.5 &&
							isIntegerText(row.packetsLost) &&
							isIntegerText(row.packetsLostLastSecond) &&
							lost >= 13 &&
							lostLastSecond >= 1 &&
							lostLastSecond <= 5 &&
							lostLastSecond < lost
						);
					},
					{ timeout: 30_000 },
				)
				.toBe(true);

			const rows = await readPeerRows(pageA);
			const row = rows.find((candidate) => candidate.mode === "direct");
			const audio = await readAudioContext(pageA);
			expect(row).toBeDefined();
			expect(audio).not.toBeNull();
			if (!row || !audio) return;
			expect(row.roundTripMs).toBe("not reported");
			expect(row.text).toContain("not reported");
			expect(row.text).not.toContain("NaN");
			expect(row.text).not.toContain("undefined");
			expect(audio.outputLatencyMs).toBe("not reported");
			expect(audio.text).toContain("not reported");
			expect(audio.text).not.toContain("NaN");
			expect(audio.text).not.toContain("undefined");
			expect(row.text).toContain(row.packetsLost ?? "");
			expect(row.text).toContain(row.packetsLostLastSecond ?? "");
			expect(row.text).toContain(row.jitterBufferDelayMs ?? "");
			const diagnosticsText = await pageA
				.getByTestId("diagnostics")
				.textContent();
			expect(diagnosticsText).not.toContain("NaN");
			expect(diagnosticsText).not.toContain("undefined");
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});
});
