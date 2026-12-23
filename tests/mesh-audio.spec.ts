import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { patchBrowserNewContexts } from "./helpers/fake-mic.js";
import { root, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";

const hostCli = resolve(root, "packages/host/dist/cli.js");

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

type PeerAudioStats = {
	peerId: string;
	connectionState: string;
	bytesSent: number;
	bytesReceived: number;
	packetsSent: number;
	packetsReceived: number;
	totalAudioEnergy: number;
	audioLevel: number;
	codecs: string[];
	remoteAudioTracks: number;
	videoTransceivers: number;
};

type CommsDiagnostics = {
	hasMic: boolean;
	muted: boolean;
	videoAvailable: boolean;
	iceServers: Array<{
		urls: string | string[];
		username?: string;
		credential?: string;
	}>;
	peers: PeerAudioStats[];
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

async function startHostWithArgs(extraArgs: string[]): Promise<{
	url: string;
	joinUrl: string;
	tableId: string;
	stop: () => Promise<number | null>;
}> {
	const child: ChildProcess = spawn(
		process.execPath,
		[hostCli, "--port", "0", ...extraArgs],
		{
			cwd: root,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const started = await new Promise<{
		url: string;
		joinUrl: string;
		tableId: string;
	}>((resolveStart, rejectStart) => {
		let stdout = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectStart(
				new Error(`Host timed out.\nstdout: ${stdout}\nstderr: ${stderr}`),
			);
		}, 10_000);
		child.on("error", (err) => {
			clearTimeout(timer);
			rejectStart(err);
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Host exited early (${code}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		});
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const baseMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const joinMatch = stdout.match(
				/Join link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			if (baseMatch && joinMatch) {
				clearTimeout(timer);
				resolveStart({
					url: baseMatch[1],
					joinUrl: joinMatch[1],
					tableId: joinMatch[2],
				});
			}
		});
	});

	const stop = () =>
		new Promise<number | null>((resolveStop) => {
			if (child.exitCode !== null) {
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
			child.once("exit", (code) => {
				clearTimeout(timer);
				resolveStop(code);
			});
			child.kill("SIGTERM");
		});

	return { ...started, stop };
}

test.describe("M0.8 mesh audio", () => {
	test("two Chromium contexts with fake mics connect over WebRTC mesh and exchange Opus audio", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Bell Tower", seats: 6 });
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const p of [pageA, pageB]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await pageA.goto(host.joinUrl);
			await pageA.getByLabel(/display name/i).fill("Ines");
			await pageA.getByRole("button", { name: /^join$/i }).click();
			await expect(pageA.getByTestId("join-screen")).toBeHidden();

			await pageB.goto(host.joinUrl);
			await pageB.getByLabel(/display name/i).fill("Teo");
			await pageB.getByRole("button", { name: /^join$/i }).click();
			await expect(pageB.getByTestId("join-screen")).toBeHidden();

			for (const [page, seatNumber] of [
				[pageA, 1],
				[pageB, 2],
			] as const) {
				await page
					.locator(`[data-testid="seat"][data-seat="${seatNumber}"]`)
					.getByRole("button")
					.click();
				await expect(
					page.locator(
						`[data-testid="seat"][data-seat="${seatNumber}"]`,
					),
				).toHaveAttribute("data-occupied", "true");
			}

			// Both browsers establish a connected audio-only WebRTC peer and exchange real Opus audio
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

			for (const page of [pageA, pageB]) {
				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							const peer = diag.peers[0];
							return (
								diag.hasMic &&
								!diag.videoAvailable &&
								Boolean(peer) &&
								peer.connectionState === "connected" &&
								peer.bytesSent > 0 &&
								peer.bytesReceived > 0 &&
								peer.packetsReceived > 0 &&
								peer.totalAudioEnergy > 0 &&
								peer.remoteAudioTracks === 1 &&
								peer.videoTransceivers === 0 &&
								peer.codecs.some((c) => c.toLowerCase().includes("opus"))
							);
						},
						{ timeout: 15_000 },
					)
					.toBe(true);
			}

			// Default ICE config includes STUN and no TURN
			const diagA = await readCommsDiagnostics(pageA);
			const urlsA = diagA.iceServers.flatMap((s) =>
				Array.isArray(s.urls) ? s.urls : [s.urls],
			);
			expect(urlsA.some((u) => /^stuns?:/i.test(u))).toBe(true);
			expect(urlsA.some((u) => /^turns?:/i.test(u))).toBe(false);

			// Remote <audio> element carries a live audio MediaStreamTrack with no video tracks
			const remoteTrackInfo = await pageB.evaluate(() => {
				const audio = document.querySelector<HTMLAudioElement>(
					'[data-testid="remote-audio"]',
				);
				const stream = audio?.srcObject as MediaStream | null;
				return {
					audioTracks: stream
						? stream.getAudioTracks().map((t) => ({
								kind: t.kind,
								readyState: t.readyState,
							}))
						: [],
					videoTracks: stream ? stream.getVideoTracks().length : -1,
				};
			});
			expect(remoteTrackInfo.audioTracks).toEqual([
				{ kind: "audio", readyState: "live" },
			]);
			expect(remoteTrackInfo.videoTracks).toBe(0);

			// Mute and unmute mic from the Voice panel
			const muteButton = pageA.locator('[data-action="toggle-mute"]');
			await expect(muteButton).toBeVisible();
			await expect(muteButton).toHaveAttribute("aria-pressed", "false");
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "true");
			expect((await readCommsDiagnostics(pageA)).muted).toBe(true);
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "false");
			expect((await readCommsDiagnostics(pageA)).muted).toBe(false);

			// Moving to another seat triggers a table UI re-render without interrupting remote audio playback
			await pageA
				.locator('[data-testid="seat"][data-seat="3"]')
				.getByRole("button")
				.click();
			await expect(
				pageA.locator('[data-testid="seat"][data-seat="3"]'),
			).toHaveAttribute("data-occupied", "true");
			await expect(
				pageA.locator('[data-testid="seat"][data-seat="1"]'),
			).toHaveAttribute("data-occupied", "false");
			await expect(pageA.getByTestId("remote-audio")).toHaveCount(1);
			const afterRender = await readCommsDiagnostics(pageA);
			expect(afterRender.peers[0]?.connectionState).toBe("connected");

			// Closing peer B tears down peer A's connection and removes the remote <audio> element
			await pageB.close();
			await expect(pageA.getByTestId("voice-panel")).toHaveAttribute(
				"data-audio-peers",
				"0",
				{ timeout: 10_000 },
			);
			await expect(pageA.getByTestId("remote-audio")).toHaveCount(0);

			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("listen-only player without microphone still hears a speaking peer", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Quiet Chapel", seats: 6 });
		const speakerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const listenerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});

		try {
			const speaker = await speakerContext.newPage();
			const listener = await listenerContext.newPage();

			await speaker.goto(host.joinUrl);
			await speaker.getByLabel(/display name/i).fill("Ines");
			await speaker.getByRole("button", { name: /^join$/i }).click();
			await expect(speaker.getByTestId("join-screen")).toBeHidden();
			await speaker
				.locator('[data-testid="seat"][data-seat="1"]')
				.getByRole("button")
				.click();
			await expect(
				speaker.locator('[data-testid="seat"][data-seat="1"]'),
			).toHaveAttribute("data-occupied", "true");

			await listener.goto(host.joinUrl);
			await listener.getByLabel(/display name/i).fill("Teo");
			await listener
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(listener.getByTestId("join-screen")).toBeHidden();

			await expect(listener.getByTestId("remote-audio")).toHaveCount(1, {
				timeout: 15_000,
			});
			await expect
				.poll(
					async () => {
						const diag = await readCommsDiagnostics(listener);
						const peer = diag.peers[0];
						return (
							!diag.hasMic &&
							Boolean(peer) &&
							peer.connectionState === "connected" &&
							peer.bytesReceived > 0 &&
							peer.totalAudioEnergy > 0
						);
					},
					{ timeout: 15_000 },
				)
				.toBe(true);
		} finally {
			await speakerContext.close();
			await listenerContext.close();
			await host.stop();
		}
	});

	test("optional TURN server is delivered only to authenticated peers and invalid TURN flags fail cleanly", async ({
		browser,
	}) => {
		const host = await startHostWithArgs([
			"--name",
			"Turn Table",
			"--seats",
			"5",
			"--turn-url",
			"turn:turn.example.test:3478",
			"--turn-user",
			"demo-user",
			"--turn-pass",
			"demo-secret",
		]);
		const context = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			// Unauthenticated endpoints never expose TURN URL or credentials
			const publicBody = await (await fetch(`${host.url}/api/table`)).text();
			expect(publicBody).not.toContain("turn.example.test");
			expect(publicBody).not.toContain("demo-secret");

			const page = await context.newPage();
			await page.goto(host.joinUrl);
			await page.getByLabel(/display name/i).fill("Ines");
			await page.getByRole("button", { name: /^join$/i }).click();
			await expect(page.getByTestId("join-screen")).toBeHidden();

			await expect
				.poll(async () => {
					const diag = await readCommsDiagnostics(page);
					return diag.iceServers.some(
						(s) =>
							s.urls === "turn:turn.example.test:3478" &&
							s.username === "demo-user" &&
							s.credential === "demo-secret",
					);
				})
				.toBe(true);
		} finally {
			await context.close();
			await host.stop();
		}

		// Invalid --turn-url exits non-zero with a clear message
		const bad = spawn(
			process.execPath,
			[hostCli, "--port", "0", "--turn-url", "http://not-a-turn.example"],
			{ cwd: root, stdio: ["ignore", "pipe", "pipe"] },
		);
		let stderr = "";
		bad.stderr?.setEncoding("utf8");
		bad.stderr?.on("data", (c: string) => {
			stderr += c;
		});
		const code = await new Promise<number | null>((resolveExit) => {
			bad.on("exit", resolveExit);
		});
		expect(code).not.toBe(0);
		expect(stderr).toMatch(/turn/i);
	});
});
