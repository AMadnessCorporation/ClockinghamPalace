import { randomUUID } from "node:crypto";

export const DEFAULT_STUN_URLS = [
	"stun:stun.cloudflare.com:3478",
	"stun:stun.l.google.com:19302",
];

export type IceServerConfig = {
	urls: string | string[];
	username?: string;
	credential?: string;
};

export type IceOptions = {
	stunUrls?: string[];
	turnUrl?: string;
	turnUrls?: string[];
	turnUsername?: string;
	turnCredential?: string;
	turnKeyId?: string;
	turnKeyApiToken?: string;
};

const STUN_URL = /^stuns?:\S+$/i;
const TURN_URL = /^turns?:\S+$/i;

function commaList(value: string | undefined): string[] | undefined {
	const items = value
		?.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	return items && items.length > 0 ? items : undefined;
}

export function iceOptionsFromEnv(
	env: Record<string, string | undefined>,
): IceOptions {
	return {
		stunUrls: commaList(env.STUN_URLS),
		turnUrls: commaList(env.TURN_URLS),
		turnUsername: env.TURN_USERNAME,
		turnCredential: env.TURN_CREDENTIAL,
		turnKeyId: env.TURN_KEY_ID,
		turnKeyApiToken: env.TURN_KEY_API_TOKEN,
	};
}

function addTurnCredentials(
	server: IceServerConfig,
	options: IceOptions,
): IceServerConfig {
	if (options.turnUsername?.trim()) server.username = options.turnUsername;
	if (options.turnCredential) server.credential = options.turnCredential;
	return server;
}

function validateIceOptions(options: IceOptions): void {
	const keyId = options.turnKeyId?.trim();
	const apiToken = options.turnKeyApiToken?.trim();
	if (Boolean(keyId) !== Boolean(apiToken)) {
		throw new Error(
			"TURN_KEY_ID and TURN_KEY_API_TOKEN must both be set together.",
		);
	}
	const hasStaticTurn =
		Boolean(options.turnUrl?.trim()) ||
		Boolean(options.turnUrls && options.turnUrls.length > 0);
	if (keyId && hasStaticTurn) {
		throw new Error(
			"Set either static TURN_URLS or Cloudflare TURN key credentials, not both.",
		);
	}
}

export function buildIceServers(options: IceOptions = {}): IceServerConfig[] {
	validateIceOptions(options);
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
		servers.push(addTurnCredentials({ urls: turnUrl }, options));
	}
	if (options.turnUrls && options.turnUrls.length > 0) {
		for (const rawUrl of options.turnUrls) {
			const url = rawUrl.trim();
			if (!TURN_URL.test(url)) {
				throw new Error(
					`Invalid TURN URL: ${rawUrl} (expected a turn: or turns: address)`,
				);
			}
		}
		servers.push(
			addTurnCredentials({ urls: options.turnUrls.map((url) => url.trim()) }, options),
		);
	}
	return servers;
}

function mintedIceServers(payload: unknown): IceServerConfig[] | null {
	if (typeof payload !== "object" || payload === null) return null;
	const container = (payload as Record<string, unknown>).iceServers;
	if (
		typeof container !== "object" ||
		container === null ||
		Array.isArray(container)
	) {
		return null;
	}
	const record = container as Record<string, unknown>;
	const rawUrls = Array.isArray(record.urls)
		? record.urls
		: typeof record.urls === "string"
			? [record.urls]
			: [];
	const urls = rawUrls.filter(
		(url): url is string => typeof url === "string" && url.trim().length > 0,
	);
	if (urls.length === 0) return null;
	const stunUrls = urls.filter((url) => STUN_URL.test(url));
	const turnUrls = urls.filter((url) => TURN_URL.test(url));
	const servers: IceServerConfig[] = [
		{ urls: stunUrls.length > 0 ? stunUrls : [...DEFAULT_STUN_URLS] },
	];
	if (turnUrls.length > 0) {
		const turn: IceServerConfig = { urls: turnUrls };
		if (typeof record.username === "string" && record.username) {
			turn.username = record.username;
		}
		if (typeof record.credential === "string" && record.credential) {
			turn.credential = record.credential;
		}
		servers.push(turn);
	}
	return servers;
}

export type IceServerSource = (peerId: string) => Promise<IceServerConfig[]>;

export function createIceServerSource(
	options: IceOptions,
	deps: { fetch?: typeof fetch } = {},
): IceServerSource {
	validateIceOptions(options);
	const keyId = options.turnKeyId?.trim();
	const apiToken = options.turnKeyApiToken?.trim();
	if (!keyId || !apiToken) {
		const servers = buildIceServers(options);
		return async () => servers;
	}
	const fetchImpl = deps.fetch ?? fetch;
	return async () => {
		try {
			const response = await fetchImpl(
				`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${apiToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ ttl: 3_600 }),
				},
			);
			if (!response.ok) throw new Error("TURN credential mint failed");
			const servers = mintedIceServers(await response.json());
			if (!servers) throw new Error("Invalid TURN credential response");
			return servers;
		} catch {
			return buildIceServers(options);
		}
	};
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
	| {
			type: "comms_policy";
			allowedPeers: string[];
			sendPeers?: string[];
			quietPeers?: string[];
	  }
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
	setPolicy: (
		canHear: (
			listenerPeerId: string,
			speakerPeerId: string,
		) => boolean | "quiet",
	) => void;
	blockDirectPair: (peerA: string, peerB: string) => void;
	relaySignal: (fromPeerId: string, toPeerId: string, signal: unknown) => boolean;
	relayAudio: (fromPeerId: string, toPeerId: string, frame: unknown) => boolean;
};

export function createSignalingHub({
	iceServers,
}: {
	iceServers: IceServerConfig[] | IceServerSource;
}): SignalingHub {
	const peers = new Map<string, (message: CommsMessage) => void>();
	const pendingPeers = new Map<string, (message: CommsMessage) => void>();
	const blockedPairs = new Set<string>();
	const lastPolicy = new Map<string, string>();
	let policy:
		| ((
				listenerPeerId: string,
				speakerPeerId: string,
		  ) => boolean | "quiet")
		| null = null;

	const peerListFor = (forPeerId: string): string[] =>
		[...peers.keys()].filter((id) => id !== forPeerId);

	const pairKey = (a: string, b: string): string =>
		a < b ? `${a}|${b}` : `${b}|${a}`;

	const pushPolicy = (): void => {
		if (!policy) return;
		for (const [peerId, send] of peers) {
			const allowedPeers = peerListFor(peerId).filter((other) =>
				Boolean(policy?.(peerId, other)),
			);
			const quietPeers = peerListFor(peerId).filter(
				(other) => policy?.(peerId, other) === "quiet",
			);
			const sendPeers = peerListFor(peerId).filter((other) =>
				Boolean(policy?.(other, peerId)),
			);
			const key = JSON.stringify([allowedPeers, sendPeers, quietPeers]);
			if (lastPolicy.get(peerId) === key) continue;
			lastPolicy.set(peerId, key);
			const sameSend =
				sendPeers.length === allowedPeers.length &&
				sendPeers.every((id, index) => id === allowedPeers[index]);
			send({
				type: "comms_policy",
				allowedPeers,
				...(sameSend ? {} : { sendPeers }),
				...(quietPeers.length > 0 ? { quietPeers } : {}),
			});
		}
	};

	return {
		addPeer(send) {
			const peerId = randomUUID();
			if (typeof iceServers !== "function") {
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
				pushPolicy();
				return peerId;
			}
			pendingPeers.set(peerId, send);
			void iceServers(peerId)
				.catch(() => buildIceServers())
				.then((resolved) => {
					if (pendingPeers.get(peerId) !== send) return;
					pendingPeers.delete(peerId);
					const existing = [...peers.keys()];
					peers.set(peerId, send);
					send({
						type: "comms_welcome",
						peerId,
						iceServers: resolved,
						peers: existing,
					});
					for (const [otherId, otherSend] of peers) {
						if (otherId === peerId) continue;
						otherSend({ type: "comms_peers", peers: peerListFor(otherId) });
					}
					pushPolicy();
				});
			return peerId;
		},
		removePeer(peerId) {
			if (pendingPeers.delete(peerId)) return;
			if (!peers.delete(peerId)) return;
			lastPolicy.delete(peerId);
			for (const key of [...blockedPairs]) {
				const [a, b] = key.split("|");
				if (a === peerId || b === peerId) blockedPairs.delete(key);
			}
			for (const [otherId, otherSend] of peers) {
				otherSend({ type: "comms_peers", peers: peerListFor(otherId) });
			}
			pushPolicy();
		},
		setPolicy(canHear) {
			policy = canHear;
			pushPolicy();
		},
		blockDirectPair(peerA, peerB) {
			if (peerA === peerB) return;
			blockedPairs.add(pairKey(peerA, peerB));
		},
		relaySignal(fromPeerId, toPeerId, signal) {
			if (fromPeerId === toPeerId) return false;
			if (!peers.has(fromPeerId) || !peers.has(toPeerId)) return false;
			const normalized = normalizeSignal(signal);
			if (!normalized) return false;
			if (
				normalized.kind !== "relay" &&
				blockedPairs.has(pairKey(fromPeerId, toPeerId))
			) {
				return false;
			}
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
			if (policy && !policy(toPeerId, fromPeerId)) return false;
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
