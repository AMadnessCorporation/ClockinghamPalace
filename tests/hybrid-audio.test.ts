import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RELAY_FALLBACK_TIMEOUT_MS } from "../packages/client/src/comms/index.js";
import {
	buildIceServers,
	createSignalingHub,
	DEFAULT_STUN_URLS,
} from "../packages/host/src/comms.js";

const root = resolve(import.meta.dirname, "..");

function collectTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const info = statSync(full);
		if (info.isDirectory()) {
			results.push(...collectTsFiles(full));
		} else if (entry.endsWith(".ts")) {
			results.push(full);
		}
	}
	return results;
}

describe("M0.8a hybrid audio: default STUN and fallback timing", () => {
	it("includes both Cloudflare and Google free public STUN servers with no TURN by default", () => {
		expect(
			DEFAULT_STUN_URLS.some((u) => /^stuns?:stun\.cloudflare\.com/i.test(u)),
		).toBe(true);
		expect(
			DEFAULT_STUN_URLS.some((u) => /^stuns?:stun\.l\.google\.com/i.test(u)),
		).toBe(true);

		const servers = buildIceServers();
		const urls = servers.flatMap((s) =>
			Array.isArray(s.urls) ? s.urls : [s.urls],
		);
		expect(urls.some((u) => /^stuns?:stun\.cloudflare\.com/i.test(u))).toBe(
			true,
		);
		expect(urls.some((u) => /^stuns?:stun\.l\.google\.com/i.test(u))).toBe(
			true,
		);
		expect(urls.some((u) => /^turns?:/i.test(u))).toBe(false);
	});

	it("uses a 10-second direct-to-relay fallback timeout", () => {
		expect(RELAY_FALLBACK_TIMEOUT_MS).toBe(10_000);
	});
});

describe("M0.8a hybrid audio: host policy and per-pair direct blocking", () => {
	it("forwards relayed audio only to policy-allowed listeners and pushes comms_policy lists", () => {
		const hub = createSignalingHub({ iceServers: buildIceServers() });
		const inboxA: Record<string, unknown>[] = [];
		const inboxB: Record<string, unknown>[] = [];
		const inboxC: Record<string, unknown>[] = [];

		const peerA = hub.addPeer((msg) =>
			inboxA.push(msg as Record<string, unknown>),
		);
		const peerB = hub.addPeer((msg) =>
			inboxB.push(msg as Record<string, unknown>),
		);
		const peerC = hub.addPeer((msg) =>
			inboxC.push(msg as Record<string, unknown>),
		);
		inboxA.length = 0;
		inboxB.length = 0;
		inboxC.length = 0;

		const rooms = new Map<string, string>([
			[peerA, "square"],
			[peerB, "square"],
			[peerC, "Tavern"],
		]);
		hub.setPolicy((from, to) => rooms.get(from) === rooms.get(to));

		expect(inboxA).toContainEqual({
			type: "comms_policy",
			allowedPeers: [peerB],
		});
		expect(inboxB).toContainEqual({
			type: "comms_policy",
			allowedPeers: [peerA],
		});
		expect(inboxC).toContainEqual({
			type: "comms_policy",
			allowedPeers: [],
		});

		inboxA.length = 0;
		inboxB.length = 0;
		inboxC.length = 0;

		const frame = { codec: "opus", sampleRate: 48000, data: "AQIDBA==" };
		expect(hub.relayAudio(peerA, peerB, frame)).toBe(true);
		expect(hub.relayAudio(peerA, peerC, frame)).toBe(false);
		expect(hub.relayAudio(peerC, peerA, frame)).toBe(false);

		expect(inboxB).toEqual([{ type: "comms_audio", from: peerA, ...frame }]);
		expect(inboxA).toEqual([]);
		expect(inboxC).toEqual([]);
	});

	it("blocks direct WebRTC signaling only for a chosen pair while allowing relay signals and other pairs", () => {
		const hub = createSignalingHub({ iceServers: buildIceServers() });
		const inboxA: Record<string, unknown>[] = [];
		const inboxB: Record<string, unknown>[] = [];
		const inboxC: Record<string, unknown>[] = [];

		const peerA = hub.addPeer((msg) =>
			inboxA.push(msg as Record<string, unknown>),
		);
		const peerB = hub.addPeer((msg) =>
			inboxB.push(msg as Record<string, unknown>),
		);
		const peerC = hub.addPeer((msg) =>
			inboxC.push(msg as Record<string, unknown>),
		);
		inboxA.length = 0;
		inboxB.length = 0;
		inboxC.length = 0;

		hub.blockDirectPair(peerA, peerB);

		const offer = { kind: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" };
		const answer = { kind: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" };
		const candidate = {
			kind: "candidate",
			candidate: { candidate: "candidate:1 1 udp 2122260223 127.0.0.1 5000 typ host" },
		};

		// Blocked pair drops direct WebRTC signals in both directions
		expect(hub.relaySignal(peerA, peerB, offer)).toBe(false);
		expect(hub.relaySignal(peerB, peerA, answer)).toBe(false);
		expect(hub.relaySignal(peerA, peerB, candidate)).toBe(false);

		// Relay negotiation and relayed audio still work for the blocked pair
		expect(hub.relaySignal(peerA, peerB, { kind: "relay", opus: false })).toBe(
			true,
		);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: 48000,
				data: "AQID",
			}),
		).toBe(true);

		// Unblocked pairs stay completely unaffected
		expect(hub.relaySignal(peerA, peerC, offer)).toBe(true);
		expect(hub.relaySignal(peerB, peerC, offer)).toBe(true);
		expect(inboxC).toHaveLength(2);
		expect(inboxB).toHaveLength(2);
		expect(inboxA).toHaveLength(0);
	});
});

describe("M0.8a hybrid audio: comms containment", () => {
	it("keeps all WebRTC, WebCodecs, Web Audio, and media device APIs inside packages/client/src/comms/", () => {
		const packagesDir = resolve(root, "packages");
		const files = collectTsFiles(packagesDir);
		const forbidden =
			/\b(RTCPeerConnection|RTCSessionDescription|RTCIceCandidate|getUserMedia|AudioEncoder|AudioDecoder|AudioData|EncodedAudioChunk|AudioContext|webkitAudioContext)\b/;

		const violations: string[] = [];
		for (const file of files) {
			const rel = relative(packagesDir, file).replace(/\\/g, "/");
			if (rel.startsWith("client/src/comms/")) continue;
			const content = readFileSync(file, "utf8");
			if (forbidden.test(content)) {
				violations.push(rel);
			}
		}
		expect(violations).toEqual([]);
	});
});
