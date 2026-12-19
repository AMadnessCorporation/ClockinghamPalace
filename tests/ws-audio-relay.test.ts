import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildIceServers,
	createSignalingHub,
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

describe("M0.8b ws audio relay: host signaling hub relayAudio", () => {
	it("forwards valid opus and pcm16 audio frames only to the target peer with host-verified sender", () => {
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
		hub.addPeer((msg) => inboxC.push(msg as Record<string, unknown>));
		inboxA.length = 0;
		inboxB.length = 0;
		inboxC.length = 0;

		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: 48000,
				data: "AQIDBA==",
			}),
		).toBe(true);
		expect(
			hub.relayAudio(peerB, peerA, {
				codec: "pcm16",
				sampleRate: 16000,
				data: "AAAA//8=",
			}),
		).toBe(true);

		expect(inboxB).toEqual([
			{
				type: "comms_audio",
				from: peerA,
				codec: "opus",
				sampleRate: 48000,
				data: "AQIDBA==",
			},
		]);
		expect(inboxA).toEqual([
			{
				type: "comms_audio",
				from: peerB,
				codec: "pcm16",
				sampleRate: 16000,
				data: "AAAA//8=",
			},
		]);
		expect(inboxC).toEqual([]);
	});

	it("rejects self-targeting, unknown peers, and cross-table peers", () => {
		const iceServers = buildIceServers();
		const table1Hub = createSignalingHub({ iceServers });
		const table2Hub = createSignalingHub({ iceServers });
		const inbox1A: Record<string, unknown>[] = [];
		const inbox2A: Record<string, unknown>[] = [];

		const peer1A = table1Hub.addPeer((msg) =>
			inbox1A.push(msg as Record<string, unknown>),
		);
		const peer2A = table2Hub.addPeer((msg) =>
			inbox2A.push(msg as Record<string, unknown>),
		);
		inbox1A.length = 0;
		inbox2A.length = 0;

		const validFrame = { codec: "opus", sampleRate: 48000, data: "AQID" };

		expect(table1Hub.relayAudio(peer1A, peer1A, validFrame)).toBe(false);
		expect(table1Hub.relayAudio(peer1A, "unknown-peer", validFrame)).toBe(
			false,
		);
		expect(table1Hub.relayAudio("unknown-peer", peer1A, validFrame)).toBe(
			false,
		);
		expect(table1Hub.relayAudio(peer1A, peer2A, validFrame)).toBe(false);
		expect(inbox1A).toEqual([]);
		expect(inbox2A).toEqual([]);
	});

	it("caps data length at 32768 chars and rejects malformed audio frames", () => {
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

		const maxData = "A".repeat(32768);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "pcm16",
				sampleRate: 16000,
				data: maxData,
			}),
		).toBe(true);
		expect(inboxB).toHaveLength(1);

		const oversizedData = "A".repeat(32769);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "pcm16",
				sampleRate: 16000,
				data: oversizedData,
			}),
		).toBe(false);
		expect(inboxB).toHaveLength(1);

		// Reject invalid codec, sampleRate, data, or non-object payloads
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "mp3",
				sampleRate: 48000,
				data: "AQID",
			}),
		).toBe(false);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: 0,
				data: "AQID",
			}),
		).toBe(false);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: -16000,
				data: "AQID",
			}),
		).toBe(false);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: Number.NaN,
				data: "AQID",
			}),
		).toBe(false);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: 48000,
				data: "",
			}),
		).toBe(false);
		expect(
			hub.relayAudio(peerA, peerB, {
				codec: "opus",
				sampleRate: 48000,
				data: 1234,
			}),
		).toBe(false);
		expect(hub.relayAudio(peerA, peerB, null)).toBe(false);
		expect(inboxB).toHaveLength(1);
	});
});

describe("M0.8b ws audio relay: comms module containment", () => {
	it("keeps WebCodecs, Web Audio, and WebRTC APIs strictly inside packages/client/src/comms/", () => {
		const packagesDir = resolve(root, "packages");
		const files = collectTsFiles(packagesDir);
		const forbidden =
			/\b(RTCPeerConnection|RTCSessionDescription|RTCIceCandidate|getUserMedia|AudioEncoder|AudioDecoder|AudioContext|webkitAudioContext)\b/;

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
