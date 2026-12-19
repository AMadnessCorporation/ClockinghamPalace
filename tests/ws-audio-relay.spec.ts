import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { expectAudioRouteChips } from "./helpers/audio-route.js";
import { root, startHost } from "./helpers/host.js";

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

type WsPeer = {
	ws: WebSocket;
	peerId: string;
	receivedAudio: Array<Record<string, unknown>>;
	close: () => void;
};

async function connectWsPeer(
	host: { url: string; tableId: string },
	name: string,
	seatNumber?: number,
): Promise<WsPeer> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "player" }),
		},
	);
	expect(res.ok).toBe(true);
	const body = (await res.json()) as { token: string };
	if (seatNumber !== undefined) {
		const claim = await fetch(
			`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/claim`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${body.token}`,
				},
				body: JSON.stringify({ seatNumber }),
			},
		);
		expect(claim.ok).toBe(true);
	}
	const wsUrl = host.url.replace(/^http/, "ws");
	const ws = new WebSocket(
		`${wsUrl}/api/tables/${encodeURIComponent(host.tableId)}/ws`,
	);
	const receivedAudio: Array<Record<string, unknown>> = [];

	const peerId = await new Promise<string>((resolvePeer, rejectPeer) => {
		const timer = setTimeout(
			() => rejectPeer(new Error(`Timed out waiting for comms_welcome (${name})`)),
			5_000,
		);
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ type: "auth", token: body.token }));
		});
		ws.addEventListener("message", (event) => {
			const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
			if (msg.type === "comms_welcome" && typeof msg.peerId === "string") {
				clearTimeout(timer);
				resolvePeer(msg.peerId);
			} else if (msg.type === "comms_audio") {
				receivedAudio.push(msg);
			}
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			rejectPeer(new Error(`WebSocket error (${name})`));
		});
		ws.addEventListener("close", (event) => {
			clearTimeout(timer);
			rejectPeer(
				new Error(`WebSocket closed early (${name}, code=${event.code})`),
			);
		});
	});

	return {
		ws,
		peerId,
		receivedAudio,
		close: () => ws.close(),
	};
}

function forceIceFailureScript(): void {
	const NativePC = window.RTCPeerConnection;
	const WrappedPC = function (
		this: RTCPeerConnection,
		config?: RTCConfiguration,
	) {
		return new NativePC({
			...(config ?? {}),
			iceServers: [],
			iceTransportPolicy: "relay",
		});
	} as unknown as typeof RTCPeerConnection;
	WrappedPC.prototype = NativePC.prototype;
	Object.setPrototypeOf(WrappedPC, NativePC);
	window.RTCPeerConnection = WrappedPC;
}

function disableWebCodecsScript(): void {
	const g = window as unknown as Record<string, unknown>;
	delete g.AudioEncoder;
	delete g.AudioDecoder;
	delete g.EncodedAudioChunk;
	delete g.AudioData;
}

async function claimSeat(page: Page, seatNumber: number): Promise<void> {
	const seat = page.locator(
		`[data-testid="seat"][data-seat="${seatNumber}"]`,
	);
	await seat.getByRole("button").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
}

test.describe("M0.8b zero-config WebSocket audio relay fallback", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("host WebSocket forwards valid comms_audio frames only to target peer and drops invalid, cross-table, or oversized frames", async () => {
		const host1 = await startHost({ name: "Relay One", seats: 6 });
		const host2 = await startHost({ name: "Relay Two", seats: 6 });
		let peerA: WsPeer | null = null;
		let peerB: WsPeer | null = null;
		let peerC: WsPeer | null = null;
		let peerOtherTable: WsPeer | null = null;

		try {
			peerA = await connectWsPeer(host1, "Ines", 1);
			peerB = await connectWsPeer(host1, "Teo", 2);
			peerC = await connectWsPeer(host1, "Nora");
			peerOtherTable = await connectWsPeer(host2, "Bram");

			// Valid frame from A -> B is forwarded only to B with host-verified `from`
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: peerB.peerId,
					codec: "opus",
					sampleRate: 48000,
					data: "AQIDBA==",
				}),
			);
			await expect
				.poll(() => peerB?.receivedAudio.length ?? 0, { timeout: 5_000 })
				.toBe(1);
			expect(peerB.receivedAudio[0]).toEqual({
				type: "comms_audio",
				from: peerA.peerId,
				codec: "opus",
				sampleRate: 48000,
				data: "AQIDBA==",
			});
			expect(peerA.receivedAudio).toHaveLength(0);
			expect(peerC.receivedAudio).toHaveLength(0);

			// Self-targeting, unknown peer, cross-table peer, and oversized payload (>32768 chars) are dropped safely
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: peerA.peerId,
					codec: "opus",
					sampleRate: 48000,
					data: "AQID",
				}),
			);
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: "nonexistent-peer-id",
					codec: "opus",
					sampleRate: 48000,
					data: "AQID",
				}),
			);
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: peerOtherTable.peerId,
					codec: "opus",
					sampleRate: 48000,
					data: "AQID",
				}),
			);
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: peerB.peerId,
					codec: "pcm16",
					sampleRate: 16000,
					data: "A".repeat(32769),
				}),
			);

			// Follow with a valid sentinel frame to prove earlier bad frames were dropped and the WS stayed healthy
			peerA.ws.send(
				JSON.stringify({
					type: "comms_audio",
					to: peerB.peerId,
					codec: "pcm16",
					sampleRate: 16000,
					data: "SENTINEL",
				}),
			);
			await expect
				.poll(() => peerB?.receivedAudio.length ?? 0, { timeout: 5_000 })
				.toBe(2);
			expect(peerB.receivedAudio[1]).toEqual({
				type: "comms_audio",
				from: peerA.peerId,
				codec: "pcm16",
				sampleRate: 16000,
				data: "SENTINEL",
			});
			expect(peerA.receivedAudio).toHaveLength(0);
			expect(peerC.receivedAudio).toHaveLength(0);
			expect(peerOtherTable.receivedAudio).toHaveLength(0);
		} finally {
			peerA?.close();
			peerB?.close();
			peerC?.close();
			peerOtherTable?.close();
			await host1.stop();
			await host2.stop();
		}
	});

	test("two browsers with fake mics automatically fall back to WebSocket audio relay when direct WebRTC ICE fails", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Strict NAT Hall", seats: 6 });
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			await contextA.addInitScript(forceIceFailureScript);
			await contextB.addInitScript(forceIceFailureScript);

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
			await claimSeat(pageA, 1);

			await pageB.goto(host.joinUrl);
			await pageB.getByLabel(/display name/i).fill("Teo");
			await pageB.getByRole("button", { name: /^join$/i }).click();
			await expect(pageB.getByTestId("join-screen")).toBeHidden();
			await claimSeat(pageB, 2);

			// Both browsers fall back to WS relay and exchange audio frames
			for (const page of [pageA, pageB]) {
				await expect(page.getByTestId("voice-panel")).toHaveAttribute(
					"data-audio-peers",
					"1",
					{ timeout: 20_000 },
				);
				await expect(page.getByTestId("voice-panel")).toHaveAttribute(
					"data-relayed-peers",
					"1",
					{ timeout: 20_000 },
				);

				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							const peer = diag.peers[0];
							return (
								diag.hasMic &&
								Boolean(peer) &&
								peer.relayed === true &&
								peer.bytesSent > 0 &&
								peer.bytesReceived > 0 &&
								peer.packetsSent > 0 &&
								peer.packetsReceived > 0
							);
						},
						{ timeout: 20_000 },
					)
					.toBe(true);
			}
			await expectAudioRouteChips(pageA, { Ines: "own", Teo: "host" });
			await expectAudioRouteChips(pageB, { Teo: "own", Ines: "host" });

			// Muting stops transmitting relayed frames from peer A
			const muteButton = pageA.locator('[data-action="toggle-mute"]');
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "true");
			await pageA.waitForTimeout(300);
			const sentWhileMuted1 =
				(await readCommsDiagnostics(pageA)).peers[0]?.bytesSent ?? 0;
			await pageA.waitForTimeout(600);
			const sentWhileMuted2 =
				(await readCommsDiagnostics(pageA)).peers[0]?.bytesSent ?? 0;
			expect(sentWhileMuted2).toBe(sentWhileMuted1);

			// Unmuting resumes transmitting relayed frames
			await muteButton.click();
			await expect(muteButton).toHaveAttribute("aria-pressed", "false");
			await expect
				.poll(
					async () =>
						(await readCommsDiagnostics(pageA)).peers[0]?.bytesSent ?? 0,
					{ timeout: 5_000 },
				)
				.toBeGreaterThan(sentWhileMuted2);

			// Closing peer B clears the relayed peer count and turns the chip back to solid
			await pageB.close();
			await expect(pageA.getByTestId("voice-panel")).toHaveAttribute(
				"data-audio-peers",
				"0",
				{ timeout: 10_000 },
			);
			await expect(pageA.getByTestId("voice-panel")).toHaveAttribute(
				"data-relayed-peers",
				"0",
				{ timeout: 10_000 },
			);
			await expectAudioRouteChips(pageA, { Ines: "own", Teo: "direct" });

			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("falls back cleanly to 16 kHz PCM16 over WebSocket when WebCodecs AudioEncoder is unavailable", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Safari Fallback Hall", seats: 6 });
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});

		try {
			await contextA.addInitScript(forceIceFailureScript);
			await contextA.addInitScript(disableWebCodecsScript);
			await contextB.addInitScript(forceIceFailureScript);
			await contextB.addInitScript(disableWebCodecsScript);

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
			await claimSeat(pageA, 1);

			await pageB.goto(host.joinUrl);
			await pageB.getByLabel(/display name/i).fill("Teo");
			await pageB.getByRole("button", { name: /^join$/i }).click();
			await expect(pageB.getByTestId("join-screen")).toBeHidden();
			await claimSeat(pageB, 2);

			for (const page of [pageA, pageB]) {
				await expect
					.poll(
						async () => {
							const diag = await readCommsDiagnostics(page);
							const peer = diag.peers[0];
							return (
								diag.hasMic &&
								Boolean(peer) &&
								peer.relayed === true &&
								peer.bytesSent > 0 &&
								peer.bytesReceived > 0 &&
								peer.codecs.some((c) => c.toLowerCase().includes("pcm16"))
							);
						},
						{ timeout: 20_000 },
					)
					.toBe(true);
			}

			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("mixed browser relay negotiates PCM16 when WebCodecs speaker relays to a listen-only peer without WebCodecs", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Mixed Browser Hall", seats: 6 });
		const speakerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["microphone"],
		});
		const listenerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});

		try {
			await speakerContext.addInitScript(forceIceFailureScript);
			await listenerContext.addInitScript(forceIceFailureScript);
			await listenerContext.addInitScript(disableWebCodecsScript);

			const speaker = await speakerContext.newPage();
			const listener = await listenerContext.newPage();
			const errors: string[] = [];
			for (const p of [speaker, listener]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			await speaker.goto(host.joinUrl);
			await speaker.getByLabel(/display name/i).fill("Ines");
			await speaker.getByRole("button", { name: /^join$/i }).click();
			await expect(speaker.getByTestId("join-screen")).toBeHidden();
			await claimSeat(speaker, 1);

			await listener.goto(host.joinUrl);
			await listener.getByLabel(/display name/i).fill("Teo");
			await listener
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(listener.getByTestId("join-screen")).toBeHidden();

			await expect
				.poll(
					async () => {
						const diag = await readCommsDiagnostics(listener);
						const peer = diag.peers[0];
						return (
							!diag.hasMic &&
							Boolean(peer) &&
							peer.relayed === true &&
							peer.bytesReceived > 0 &&
							peer.codecs.some((c) => c.toLowerCase().includes("pcm16"))
						);
					},
					{ timeout: 20_000 },
				)
				.toBe(true);

			expect(errors).toEqual([]);
		} finally {
			await speakerContext.close();
			await listenerContext.close();
			await host.stop();
		}
	});
});
