import { randomUUID } from "node:crypto";

export const DEFAULT_STUN_URLS = ["stun:stun.l.google.com:19302"];

export type IceServerConfig = {
	urls: string | string[];
	username?: string;
	credential?: string;
};

export type IceOptions = {
	stunUrls?: string[];
	turnUrl?: string;
	turnUsername?: string;
	turnCredential?: string;
};

const STUN_URL = /^stuns?:\S+$/i;
const TURN_URL = /^turns?:\S+$/i;

export function buildIceServers(options: IceOptions = {}): IceServerConfig[] {
	const stunUrls =
		options.stunUrls && options.stunUrls.length > 0
			? options.stunUrls
			: DEFAULT_STUN_URLS;
	for (const url of stunUrls) {
		if (!STUN_URL.test(url)) {
			throw new Error(
				`Invalid STUN URL: ${url} (expected a stun: or stuns: address)`,
			);
		}
	}
	const servers: IceServerConfig[] = [{ urls: [...stunUrls] }];
	const turnUrl = options.turnUrl?.trim();
	if (turnUrl) {
		if (!TURN_URL.test(turnUrl)) {
			throw new Error(
				`Invalid TURN URL: ${turnUrl} (expected a turn: or turns: address)`,
			);
		}
		const turn: IceServerConfig = { urls: turnUrl };
		if (options.turnUsername?.trim()) turn.username = options.turnUsername;
		if (options.turnCredential) turn.credential = options.turnCredential;
		servers.push(turn);
	}
	return servers;
}

export type SignalPayload = {
	kind: "offer" | "answer";
	sdp: string;
} | {
	kind: "candidate";
	candidate: Record<string, unknown>;
} | {
	kind: "relay";
	opus: boolean;
};

export type CommsAudioFrame = {
	codec: "opus" | "pcm16";
	sampleRate: number;
	data: string;
};

type CommsMessage =
	| {
			type: "comms_welcome";
			peerId: string;
			iceServers: IceServerConfig[];
			peers: string[];
	  }
	| { type: "comms_peers"; peers: string[] }
	| { type: "comms_signal"; from: string; signal: SignalPayload }
	| ({ type: "comms_audio"; from: string } & CommsAudioFrame);

function normalizeAudio(frame: unknown): CommsAudioFrame | null {
	if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
		return null;
	}
	const record = frame as Record<string, unknown>;
	if (record.codec !== "opus" && record.codec !== "pcm16") return null;
	if (
		typeof record.sampleRate !== "number" ||
		!Number.isFinite(record.sampleRate) ||
		record.sampleRate <= 0
	) {
		return null;
	}
	if (
		typeof record.data !== "string" ||
		record.data.length === 0 ||
		record.data.length > 32768
	) {
		return null;
	}
	return {
		codec: record.codec,
		sampleRate: record.sampleRate,
		data: record.data,
	};
}

function normalizeSignal(signal: unknown): SignalPayload | null {
	if (typeof signal !== "object" || signal === null || Array.isArray(signal)) {
		return null;
	}
	const record = signal as Record<string, unknown>;
	if (record.kind === "offer" || record.kind === "answer") {
		if (typeof record.sdp !== "string" || record.sdp.trim().length === 0) {
			return null;
		}
		return { kind: record.kind, sdp: record.sdp };
	}
	if (record.kind === "relay") {
		if (typeof record.opus !== "boolean") return null;
		return { kind: "relay", opus: record.opus };
	}
	if (record.kind === "candidate") {
		const candidate = record.candidate;
		if (
			typeof candidate !== "object" ||
			candidate === null ||
			Array.isArray(candidate)
		) {
			return null;
		}
		const candidateRecord = candidate as Record<string, unknown>;
		if (typeof candidateRecord.candidate !== "string") return null;
		const normalized: Record<string, unknown> = {
			candidate: candidateRecord.candidate,
		};
		if (typeof candidateRecord.sdpMid === "string") {
			normalized.sdpMid = candidateRecord.sdpMid;
		}
		const rawLineIndex = candidateRecord.sdpMLineIndex;
		if (rawLineIndex !== undefined && rawLineIndex !== null) {
			if (
				typeof rawLineIndex !== "number" ||
				!Number.isInteger(rawLineIndex) ||
				rawLineIndex < 0
			) {
				return null;
			}
			normalized.sdpMLineIndex = rawLineIndex;
		}
		if (typeof candidateRecord.usernameFragment === "string") {
			normalized.usernameFragment = candidateRecord.usernameFragment;
		}
		return { kind: "candidate", candidate: normalized };
	}
	return null;
}

export type SignalingHub = {
	addPeer: (send: (message: CommsMessage) => void) => string;
	removePeer: (peerId: string) => void;
	relaySignal: (fromPeerId: string, toPeerId: string, signal: unknown) => boolean;
	relayAudio: (fromPeerId: string, toPeerId: string, frame: unknown) => boolean;
};

export function createSignalingHub({
	iceServers,
}: {
	iceServers: IceServerConfig[];
}): SignalingHub {
	const peers = new Map<string, (message: CommsMessage) => void>();

	const peerListFor = (forPeerId: string): string[] =>
		[...peers.keys()].filter((id) => id !== forPeerId);

	return {
		addPeer(send) {
			const peerId = randomUUID();
			const existing = [...peers.keys()];
			peers.set(peerId, send);
			send({
				type: "comms_welcome",
				peerId,
				iceServers,
				peers: existing,
			});
			for (const [otherId, otherSend] of peers) {
				if (otherId === peerId) continue;
				otherSend({ type: "comms_peers", peers: peerListFor(otherId) });
			}
			return peerId;
		},
		removePeer(peerId) {
			if (!peers.delete(peerId)) return;
			for (const [otherId, otherSend] of peers) {
				otherSend({ type: "comms_peers", peers: peerListFor(otherId) });
			}
		},
		relaySignal(fromPeerId, toPeerId, signal) {
			if (fromPeerId === toPeerId) return false;
			if (!peers.has(fromPeerId) || !peers.has(toPeerId)) return false;
			const normalized = normalizeSignal(signal);
			if (!normalized) return false;
			peers.get(toPeerId)?.({
				type: "comms_signal",
				from: fromPeerId,
				signal: normalized,
			});
			return true;
		},
		relayAudio(fromPeerId, toPeerId, frame) {
			if (fromPeerId === toPeerId) return false;
			if (!peers.has(fromPeerId) || !peers.has(toPeerId)) return false;
			const audio = normalizeAudio(frame);
			if (!audio) return false;
			peers.get(toPeerId)?.({
				type: "comms_audio",
				from: fromPeerId,
				...audio,
			});
			return true;
		},
	};
}
