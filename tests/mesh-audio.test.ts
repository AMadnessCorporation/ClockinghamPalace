import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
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

describe("M0.8 mesh audio: ICE servers (STUN + optional TURN)", () => {
	it("defaults to STUN-only with no TURN relay configured", () => {
		const servers = buildIceServers();
		expect(servers.length).toBeGreaterThanOrEqual(1);
		const allUrls = servers.flatMap((s) =>
			Array.isArray(s.urls) ? s.urls : [s.urls],
		);
		expect(allUrls.length).toBe(DEFAULT_STUN_URLS.length);
		expect(allUrls.every((u) => /^stuns?:/i.test(u))).toBe(true);
		expect(allUrls.some((u) => /^turns?:/i.test(u))).toBe(false);
	});

	it("accepts custom STUN URLs and includes optional TURN credentials when configured", () => {
		const servers = buildIceServers({
			stunUrls: ["stun:stun.example.test:3478"],
			turnUrl: "turns:turn.example.test:5349?transport=tcp",
			turnUsername: "alice",
			turnCredential: "secret-pass",
		});
		expect(servers).toEqual([
			{ urls: ["stun:stun.example.test:3478"] },
			{
				urls: "turns:turn.example.test:5349?transport=tcp",
				username: "alice",
				credential: "secret-pass",
			},
		]);
	});

	it("omits empty TURN credentials while keeping the TURN URL", () => {
		const servers = buildIceServers({
			turnUrl: "turn:turn.example.test:3478",
		});
		const turn = servers.find((s) => s.urls === "turn:turn.example.test:3478");
		expect(turn).toEqual({ urls: "turn:turn.example.test:3478" });
		expect("username" in (turn ?? {})).toBe(false);
		expect("credential" in (turn ?? {})).toBe(false);
	});

	it("rejects invalid STUN or TURN URL schemes", () => {
		expect(() =>
			buildIceServers({ stunUrls: ["https://not-stun.example"] }),
		).toThrow(/stun/i);
		expect(() =>
			buildIceServers({ turnUrl: "http://not-turn.example" }),
		).toThrow(/turn/i);
	});
});

describe("M0.8 mesh audio: host signaling hub", () => {
	it("assigns ephemeral peerIds, pushes peer lists on join/leave, and never leaks seatIds", () => {
		const iceServers = buildIceServers();
		const hub = createSignalingHub({ iceServers });
		const inboxA: unknown[] = [];
		const inboxB: unknown[] = [];

		const peerA = hub.addPeer((msg) => inboxA.push(msg));
		expect(typeof peerA).toBe("string");
		expect(peerA.length).toBeGreaterThanOrEqual(8);
		expect(inboxA).toEqual([
			{
				type: "comms_welcome",
				peerId: peerA,
				iceServers,
				peers: [],
			},
		]);

		const peerB = hub.addPeer((msg) => inboxB.push(msg));
		expect(peerB).not.toBe(peerA);
		expect(inboxB).toEqual([
			{
				type: "comms_welcome",
				peerId: peerB,
				iceServers,
				peers: [peerA],
			},
		]);
		expect(inboxA[1]).toEqual({
			type: "comms_peers",
			peers: [peerB],
		});

		hub.removePeer(peerB);
		expect(inboxA[2]).toEqual({
			type: "comms_peers",
			peers: [],
		});
	});

	it("relays valid offers, answers, and ICE candidates with host-verified sender and rejects invalid signals", () => {
		const hub = createSignalingHub({ iceServers: buildIceServers() });
		const inboxA: Record<string, unknown>[] = [];
		const inboxB: Record<string, unknown>[] = [];

		const peerA = hub.addPeer((msg) =>
			inboxA.push(msg as Record<string, unknown>),
		);
		const peerB = hub.addPeer((msg) =>
			inboxB.push(msg as Record<string, unknown>),
		);
		inboxA.length = 0;
		inboxB.length = 0;

		expect(
			hub.relaySignal(peerA, peerB, {
				kind: "offer",
				sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
			}),
		).toBe(true);
		expect(inboxB).toEqual([
			{
				type: "comms_signal",
				from: peerA,
				signal: {
					kind: "offer",
					sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
				},
			},
		]);

		expect(
			hub.relaySignal(peerB, peerA, {
				kind: "answer",
				sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
			}),
		).toBe(true);
		expect(
			hub.relaySignal(peerA, peerB, {
				kind: "candidate",
				candidate: { candidate: "candidate:1 1 udp 2122260223 127.0.0.1 5000 typ host" },
			}),
		).toBe(true);
		expect(inboxA).toHaveLength(1);
		expect(inboxB).toHaveLength(2);

		// Rejects self-targeting, unknown peers, and invalid signal payloads
		expect(
			hub.relaySignal(peerA, peerA, { kind: "offer", sdp: "v=0" }),
		).toBe(false);
		expect(
			hub.relaySignal(peerA, "unknown-peer", { kind: "offer", sdp: "v=0" }),
		).toBe(false);
		expect(
			hub.relaySignal("unknown-peer", peerB, { kind: "offer", sdp: "v=0" }),
		).toBe(false);
		expect(
			hub.relaySignal(peerA, peerB, { kind: "video-hack", sdp: "v=0" }),
		).toBe(false);
		expect(hub.relaySignal(peerA, peerB, { kind: "offer", sdp: 123 })).toBe(
			false,
		);
		expect(hub.relaySignal(peerA, peerB, null)).toBe(false);
	});
});

describe("M0.8 mesh audio: comms module containment", () => {
	it("keeps RTCPeerConnection and getUserMedia strictly inside packages/client/src/comms/", () => {
		const packagesDir = resolve(root, "packages");
		const files = collectTsFiles(packagesDir);
		const forbidden =
			/\b(RTCPeerConnection|RTCSessionDescription|RTCIceCandidate|getUserMedia)\b/;

		const commsFiles = files.filter((f) =>
			relative(packagesDir, f).replace(/\\/g, "/").startsWith("client/src/comms/"),
		);
		expect(commsFiles.length).toBeGreaterThanOrEqual(1);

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
