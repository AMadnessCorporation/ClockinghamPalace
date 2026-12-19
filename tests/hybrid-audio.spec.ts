import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { root, startHost } from "./helpers/host.js";

const hostCli = resolve(root, "packages/host/dist/cli.js");

test.use({
	launchOptions: {
		args: [
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

type PeerAudioStats = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
	allowed: boolean;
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
	peerId: string | null;
	hasMic: boolean;
	muted: boolean;
	videoAvailable: boolean;
	relayDtx: boolean;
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

function spyEncoderConfigScript(): void {
	const g = window as unknown as {
		__encoderConfigs?: unknown[];
		AudioEncoder?: typeof AudioEncoder;
	};
	g.__encoderConfigs = [];
	if (typeof g.AudioEncoder === "function") {
		const orig = g.AudioEncoder.prototype.configure;
		g.AudioEncoder.prototype.configure = function (
			this: AudioEncoder,
			config: AudioEncoderConfig,
		) {
			g.__encoderConfigs?.push(config);
			return orig.call(this, config);
		};
	}
}

function spyWsScript(): void {
	const g = window as unknown as {
		__wsInstances?: WebSocket[];
		__wsReceivedAudio?: Array<Record<string, unknown>>;
	};
	g.__wsInstances = [];
	g.__wsReceivedAudio = [];
	const NativeWS = window.WebSocket;
	const WrappedWS = function (
		this: WebSocket,
		url: string | URL,
		protocols?: string | string[],
	) {
		const ws =
			protocols === undefined
				? new NativeWS(url)
				: new NativeWS(url, protocols);
		g.__wsInstances?.push(ws);
		ws.addEventListener("message", (event) => {
			try {
				const parsed = JSON.parse(String(event.data)) as Record<
					string,
					unknown
				>;
				if (parsed.type === "comms_audio") {
					g.__wsReceivedAudio?.push(parsed);
				}
			} catch {
				// Ignore non-JSON frames.
			}
		});
		return ws;
	} as unknown as typeof WebSocket;
	WrappedWS.prototype = NativeWS.prototype;
	Object.setPrototypeOf(WrappedWS, NativeWS);
	window.WebSocket = WrappedWS;
}

test.describe("M0.8a hybrid audio", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("two Chromium contexts with fake mics hear each other directly using free public STUN and show no relayed badge", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Direct Bell", seats: 6 });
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

			await joinAndClaimSeat(pageA, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageB, host.joinUrl, "Teo", 2);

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
								peer.relayed === false &&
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

				// Free public STUN includes both Cloudflare and Google with no TURN
				const diag = await readCommsDiagnostics(page);
				const urls = diag.iceServers.flatMap((s) =>
					Array.isArray(s.urls) ? s.urls : [s.urls],
				);
				expect(
					urls.some((u) => /^stuns?:stun\.cloudflare\.com/i.test(u)),
				).toBe(true);
				expect(
					urls.some((u) => /^stuns?:stun\.l\.google\.com/i.test(u)),
				).toBe(true);
				expect(urls.some((u) => /^turns?:/i.test(u))).toBe(false);

				// Neither tile shows a relayed badge when direct
				await expect(page.getByTestId("relayed-badge")).toHaveCount(0);
			}

			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("test-only switch forces a chosen pair to relay with WebCodecs Opus DTX while other pairs stay direct and badges show on the right tiles", async ({
		browser,
	}) => {
		test.setTimeout(45_000);

		// Test-only switch must be refused in production/release builds
		const prodCheck = spawn(
			process.execPath,
			[hostCli, "--port", "0", "--test-fail-pair", "Ines,Teo"],
			{
				cwd: root,
				env: { ...process.env, NODE_ENV: "production" },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const prodExit = await new Promise<number | null>((resolveExit) => {
			prodCheck.on("exit", resolveExit);
		});
		expect(prodExit).not.toBe(0);

		const host = await startHost({
			name: "Hybrid Hall",
			seats: 6,
			extraArgs: ["--test-fail-pair", "Ines,Teo"],
		});
		const contextInes = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextNora = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(spyEncoderConfigScript);
			await contextTeo.addInitScript(spyEncoderConfigScript);

			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const pageNora = await contextNora.newPage();
			const errors: string[] = [];
			for (const p of [pageInes, pageTeo, pageNora]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await joinAndClaimSeat(pageNora, host.joinUrl, "Nora", 3);

			// Read each peer's ephemeral peerId
			await expect
				.poll(async () => {
					const [dI, dT, dN] = await Promise.all([
						readCommsDiagnostics(pageInes),
						readCommsDiagnostics(pageTeo),
						readCommsDiagnostics(pageNora),
					]);
					return Boolean(dI.peerId && dT.peerId && dN.peerId);
				})
				.toBe(true);

			const inesId = (await readCommsDiagnostics(pageInes)).peerId as string;
			const teoId = (await readCommsDiagnostics(pageTeo)).peerId as string;
			const noraId = (await readCommsDiagnostics(pageNora)).peerId as string;

			// Nora connects directly to both Ines and Teo quickly
			await expect
				.poll(
					async () => {
						const diagNora = await readCommsDiagnostics(pageNora);
						const toInes = diagNora.peers.find((p) => p.peerId === inesId);
						const toTeo = diagNora.peers.find((p) => p.peerId === teoId);
						return (
							toInes?.connectionState === "connected" &&
							toInes.relayed === false &&
							toInes.totalAudioEnergy > 0 &&
							toTeo?.connectionState === "connected" &&
							toTeo.relayed === false &&
							toTeo.totalAudioEnergy > 0
						);
					},
					{ timeout: 15_000 },
				)
				.toBe(true);

			// Pair (Ines, Teo) switches to WebSocket relay after the 10-second fallback timeout
			// and exchanges WebCodecs Opus audio with DTX on, while staying direct to Nora
			for (const [page, relayedPartnerId] of [
				[pageInes, teoId],
				[pageTeo, inesId],
			] as const) {
				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							const relayedPeer = diag.peers.find(
								(p) => p.peerId === relayedPartnerId,
							);
							const directNora = diag.peers.find((p) => p.peerId === noraId);
							return (
								diag.relayDtx === true &&
								relayedPeer?.relayed === true &&
								relayedPeer.bytesSent > 0 &&
								relayedPeer.bytesReceived > 0 &&
								relayedPeer.packetsSent > 0 &&
								relayedPeer.packetsReceived > 0 &&
								relayedPeer.totalAudioEnergy > 0 &&
								relayedPeer.codecs.some((c) =>
									c.toLowerCase().includes("opus"),
								) &&
								directNora?.connectionState === "connected" &&
								directNora.relayed === false &&
								directNora.totalAudioEnergy > 0
							);
						},
						{ timeout: 25_000 },
					)
					.toBe(true);

				// Verify WebCodecs AudioEncoder was configured with Opus DTX on
				const configs = await page.evaluate(
					() =>
						(window as unknown as { __encoderConfigs?: unknown[] })
							.__encoderConfigs ?? [],
				);
				expect(
					configs.some((cfg) => {
						const c = cfg as { codec?: string; opus?: { usedtx?: boolean } };
						return c.codec === "opus" && c.opus?.usedtx === true;
					}),
				).toBe(true);
			}

			// "Relayed" badge appears on BOTH tiles of the relayed pair (Seats 1 & 2) on Ines and Teo,
			// NOT on Nora's tile (Seat 3), and NOT on any tile on Nora's screen
			for (const page of [pageInes, pageTeo]) {
				const seat1Badge = page
					.locator('[data-testid="seat"][data-seat="1"]')
					.getByTestId("relayed-badge");
				const seat2Badge = page
					.locator('[data-testid="seat"][data-seat="2"]')
					.getByTestId("relayed-badge");
				const seat3Badge = page
					.locator('[data-testid="seat"][data-seat="3"]')
					.getByTestId("relayed-badge");

				await expect(seat1Badge).toBeVisible();
				await expect(seat1Badge).toContainText(/relayed/i);
				await expect(seat2Badge).toBeVisible();
				await expect(seat2Badge).toContainText(/relayed/i);
				await expect(seat3Badge).toHaveCount(0);
			}

			await expect(pageNora.getByTestId("relayed-badge")).toHaveCount(0);

			// Nora still has direct connections to both Ines and Teo
			const finalNora = await readCommsDiagnostics(pageNora);
			expect(finalNora.peers.every((p) => !p.relayed)).toBe(true);
			expect(
				finalNora.peers.every((p) => p.connectionState === "connected"),
			).toBe(true);

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await contextNora.close();
			await host.stop();
		}
	});

	test("a third context outside the room receives no relayed packets", async ({
		browser,
	}) => {
		test.setTimeout(45_000);

		const host = await startHost({
			name: "Room Policy Hall",
			seats: 6,
			extraArgs: [
				"--test-fail-pair",
				"Ines,Teo",
				"--test-fail-pair",
				"Ines,Bram",
				"--test-fail-pair",
				"Teo,Bram",
			],
		});
		const contextInes = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextTeo = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextBram = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			await contextInes.addInitScript(spyWsScript);
			await contextBram.addInitScript(spyWsScript);
			await contextBram.addInitScript(() => {
				try {
					window.localStorage.setItem(
						"clockingham:hear-square-quietly",
						"false",
					);
				} catch {
					// Storage may be unavailable.
				}
			});

			const pageInes = await contextInes.newPage();
			const pageTeo = await contextTeo.newPage();
			const pageBram = await contextBram.newPage();
			const errors: string[] = [];
			for (const p of [pageInes, pageTeo, pageBram]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await joinAndClaimSeat(pageInes, host.joinUrl, "Ines", 1);
			await joinAndClaimSeat(pageTeo, host.joinUrl, "Teo", 2);
			await joinAndClaimSeat(pageBram, host.joinUrl, "Bram", 3);

			// Move Bram into the Tavern room (outside the Town Square where Ines & Teo are)
			await pageBram.locator('[data-action="room-Tavern"]').click();

			// Wait until comms_policy reflects Bram outside Ines & Teo's room
			await expect
				.poll(async () => {
					const [dI, dB] = await Promise.all([
						readCommsDiagnostics(pageInes),
						readCommsDiagnostics(pageBram),
					]);
					const bramPeerId = dB.peerId;
					const bramInInes = dI.peers.find((p) => p.peerId === bramPeerId);
					return (
						Boolean(bramPeerId) &&
						bramInInes?.allowed === false &&
						dB.peers.length === 2 &&
						dB.peers.every((p) => p.allowed === false)
					);
				})
				.toBe(true);

			const inesId = (await readCommsDiagnostics(pageInes)).peerId as string;
			const teoId = (await readCommsDiagnostics(pageTeo)).peerId as string;
			const bramId = (await readCommsDiagnostics(pageBram)).peerId as string;

			// Wait for Ines & Teo to relay Opus audio to each other in Town Square
			for (const [page, partnerId] of [
				[pageInes, teoId],
				[pageTeo, inesId],
			] as const) {
				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							const partner = diag.peers.find((p) => p.peerId === partnerId);
							return (
								partner?.relayed === true &&
								partner.allowed === true &&
								partner.packetsReceived >= 3 &&
								partner.bytesReceived > 0 &&
								partner.totalAudioEnergy > 0
							);
						},
						{ timeout: 25_000 },
					)
					.toBe(true);
			}

			// Even if Ines's socket attempts to send a relayed audio frame directly to Bram,
			// the host communication policy must drop it
			await pageInes.evaluate((targetPeerId) => {
				const sockets =
					(window as unknown as { __wsInstances?: WebSocket[] })
						.__wsInstances ?? [];
				const openWs = sockets.find((ws) => ws.readyState === WebSocket.OPEN);
				openWs?.send(
					JSON.stringify({
						type: "comms_audio",
						to: targetPeerId,
						codec: "opus",
						sampleRate: 48000,
						data: "AQIDBA==",
					}),
				);
			}, bramId);

			// Give the host a moment to process any stray frames
			await pageBram.waitForTimeout(500);

			// Bram received ZERO relayed packets over WebSocket and ZERO bytes in comms diagnostics
			const bramWsAudio = await pageBram.evaluate(
				() =>
					(
						window as unknown as {
							__wsReceivedAudio?: Array<Record<string, unknown>>;
						}
					).__wsReceivedAudio ?? [],
			);
			expect(bramWsAudio).toEqual([]);

			const diagBram = await readCommsDiagnostics(pageBram);
			expect(diagBram.peers.every((p) => p.packetsReceived === 0)).toBe(true);
			expect(diagBram.peers.every((p) => p.bytesReceived === 0)).toBe(true);

			// Bram is outside the room so Bram sees no relayed badge; Ines & Teo see badges only on Seats 1 & 2
			await expect(pageBram.getByTestId("relayed-badge")).toHaveCount(0);
			for (const page of [pageInes, pageTeo]) {
				await expect(
					page
						.locator('[data-testid="seat"][data-seat="1"]')
						.getByTestId("relayed-badge"),
				).toBeVisible();
				await expect(
					page
						.locator('[data-testid="seat"][data-seat="2"]')
						.getByTestId("relayed-badge"),
				).toBeVisible();
				await expect(
					page
						.locator('[data-testid="seat"][data-seat="3"]')
						.getByTestId("relayed-badge"),
				).toHaveCount(0);
			}

			expect(errors).toEqual([]);
		} finally {
			await contextInes.close();
			await contextTeo.close();
			await contextBram.close();
			await host.stop();
		}
	});
});
