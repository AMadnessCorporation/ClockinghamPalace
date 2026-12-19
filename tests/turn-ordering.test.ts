// CI has no coturn binary, so TURN-before-relay ordering is verified with a
// fake RTCPeerConnection rather than a live TURN server.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CommsIceServer,
	createComms,
	RELAY_FALLBACK_TIMEOUT_MS,
} from "../packages/client/src/comms/index.js";

type FakeDataChannel = {
	label: string;
	readyState: string;
	onopen: (() => void) | null;
	onclose: (() => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	send: (data: string) => void;
	close: () => void;
};

class FakePeerConnection {
	static instances: FakePeerConnection[] = [];
	config: RTCConfiguration;
	connectionState: RTCPeerConnectionState = "new";
	iceConnectionState: RTCIceConnectionState = "new";
	localDescription: RTCSessionDescriptionInit | null = null;
	remoteDescription: RTCSessionDescriptionInit | null = null;
	onicecandidate: ((event: { candidate: null }) => void) | null = null;
	ontrack: ((event: unknown) => void) | null = null;
	ondatachannel: ((event: unknown) => void) | null = null;
	onconnectionstatechange: (() => void) | null = null;
	oniceconnectionstatechange: (() => void) | null = null;

	constructor(config: RTCConfiguration = {}) {
		this.config = config;
		FakePeerConnection.instances.push(this);
	}

	addTransceiver() {
		return {
			direction: "sendrecv",
			sender: { track: null, replaceTrack: async () => {} },
			receiver: { track: null },
		};
	}

	createDataChannel(label: string): FakeDataChannel {
		return {
			label,
			readyState: "connecting",
			onopen: null,
			onclose: null,
			onmessage: null,
			send: () => {},
			close: () => {},
		};
	}

	async createOffer() {
		return { type: "offer", sdp: "v=0\r\n" };
	}

	async createAnswer() {
		return { type: "answer", sdp: "v=0\r\n" };
	}

	async setLocalDescription(description: RTCSessionDescriptionInit) {
		this.localDescription = description;
	}

	async setRemoteDescription(description: RTCSessionDescriptionInit) {
		this.remoteDescription = description;
	}

	async addIceCandidate() {}

	getTransceivers() {
		return [];
	}

	async getStats() {
		return new Map();
	}

	close() {}

	simulateFailure(): void {
		this.connectionState = "failed";
		this.iceConnectionState = "failed";
		this.onconnectionstatechange?.();
	}

	simulateConnected(): void {
		this.connectionState = "connected";
		this.iceConnectionState = "connected";
		this.onconnectionstatechange?.();
	}
}

type SavedGlobals = {
	RTCPeerConnection: unknown;
	window: unknown;
};

function installFakeBrowser(): SavedGlobals {
	const holder = globalThis as unknown as Record<string, unknown>;
	const saved = {
		RTCPeerConnection: holder.RTCPeerConnection,
		window: holder.window,
	};
	const fakeWindow = {
		setTimeout: (fn: () => void, ms?: number) =>
			globalThis.setTimeout(fn, ms) as unknown as number,
		clearTimeout: (id: number) => globalThis.clearTimeout(id),
		addEventListener: () => {},
		removeEventListener: () => {},
	};
	holder.RTCPeerConnection = FakePeerConnection;
	holder.window = fakeWindow;
	return saved;
}

function restoreFakeBrowser(saved: SavedGlobals): void {
	const holder = globalThis as unknown as Record<string, unknown>;
	holder.RTCPeerConnection = saved.RTCPeerConnection;
	holder.window = saved.window;
	FakePeerConnection.instances = [];
}

const STUN_ONLY: CommsIceServer[] = [
	{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

const WITH_TURN: CommsIceServer[] = [
	...STUN_ONLY,
	{
		urls: [
			"turn:turn.example.test:3478?transport=udp",
			"turns:turn.example.test:5349?transport=tcp",
		],
		username: "table-turn-user",
		credential: "table-turn-pass",
	},
];

async function startPair(iceServers: CommsIceServer[]) {
	const signals: unknown[] = [];
	const comms = createComms({
		mic: false,
		sendSignal: (to, signal) => signals.push({ to, signal }),
	});
	// Let initLocalAudio settle so the transport is ready for peers.
	await vi.advanceTimersByTimeAsync(0);
	comms.handleWelcome({
		peerId: "peer-a",
		iceServers,
		peers: ["peer-b"],
	});
	comms.handlePolicy(["peer-b"]);
	await vi.advanceTimersByTimeAsync(0);
	const pc = FakePeerConnection.instances.at(-1);
	if (!pc) throw new Error("Expected a peer connection to be created");
	return { comms, pc, signals };
}

afterEach(() => {
	vi.useRealTimers();
	FakePeerConnection.instances = [];
});

describe("M0.9 TURN: client tries TURN before the WebSocket relay (mocked)", () => {
	it("passes host-provided TURN servers to RTCPeerConnection", async () => {
		vi.useFakeTimers();
		const saved = installFakeBrowser();
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			const pair = await startPair(WITH_TURN);
			comms = pair.comms;
			expect(pair.pc.config.iceServers).toEqual(WITH_TURN);
			const turn = (pair.pc.config.iceServers ?? []).find((server) =>
				(Array.isArray(server.urls) ? server.urls : [server.urls]).some(
					(url) => /^turns?:/i.test(url),
				),
			);
			expect(turn).toEqual(
				expect.objectContaining({
					username: "table-turn-user",
					credential: "table-turn-pass",
				}),
			);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it("does not fall back to the WebSocket relay at the 10s direct timeout while TURN is still being tried, and relays only after TURN fails", async () => {
		vi.useFakeTimers();
		const saved = installFakeBrowser();
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			const pair = await startPair(WITH_TURN);
			comms = pair.comms;
			pair.pc.connectionState = "connecting";
			pair.pc.iceConnectionState = "checking";

			await vi.advanceTimersByTimeAsync(RELAY_FALLBACK_TIMEOUT_MS);
			expect(comms.getSnapshot().relayedPeers).toBe(0);
			expect(comms.getSnapshot().relayedPeerIds).toEqual([]);

			pair.pc.simulateFailure();
			expect(comms.getSnapshot().relayedPeers).toBe(1);
			expect(comms.getSnapshot().relayedPeerIds).toEqual(["peer-b"]);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it("stays direct when the TURN connection succeeds after the 10s direct timeout", async () => {
		vi.useFakeTimers();
		const saved = installFakeBrowser();
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			const pair = await startPair(WITH_TURN);
			comms = pair.comms;
			pair.pc.connectionState = "connecting";
			pair.pc.iceConnectionState = "checking";

			await vi.advanceTimersByTimeAsync(RELAY_FALLBACK_TIMEOUT_MS);
			expect(comms.getSnapshot().relayedPeers).toBe(0);

			pair.pc.simulateConnected();
			await vi.advanceTimersByTimeAsync(RELAY_FALLBACK_TIMEOUT_MS);
			expect(comms.getSnapshot().relayedPeers).toBe(0);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it("eventually falls back to the WebSocket relay when a TURN attempt hangs", async () => {
		vi.useFakeTimers();
		const saved = installFakeBrowser();
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			const pair = await startPair(WITH_TURN);
			comms = pair.comms;
			pair.pc.connectionState = "connecting";
			pair.pc.iceConnectionState = "checking";

			// A slowness backstop (between 10s and 60s) must still relay stuck pairs.
			await vi.advanceTimersByTimeAsync(60_000);
			expect(comms.getSnapshot().relayedPeers).toBe(1);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it("still switches to the WebSocket relay at 10s when no TURN is configured", async () => {
		vi.useFakeTimers();
		const saved = installFakeBrowser();
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			const pair = await startPair(STUN_ONLY);
			comms = pair.comms;
			pair.pc.connectionState = "connecting";
			pair.pc.iceConnectionState = "checking";

			await vi.advanceTimersByTimeAsync(RELAY_FALLBACK_TIMEOUT_MS);
			expect(comms.getSnapshot().relayedPeers).toBe(1);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});
});
