export type CommsIceServer = {
	urls: string | string[];
	username?: string;
	credential?: string;
};

export type CommsSignal =
	| { kind: "offer"; sdp: string }
	| { kind: "answer"; sdp: string }
	| { kind: "candidate"; candidate: RTCIceCandidateInit };

export type CommsPeerDiagnostics = {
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

export type CommsDiagnostics = {
	hasMic: boolean;
	muted: boolean;
	videoAvailable: false;
	iceServers: CommsIceServer[];
	peers: CommsPeerDiagnostics[];
};

export type CommsSnapshot = {
	hasMic: boolean;
	muted: boolean;
	connectedPeers: number;
};

export type CommsTransport = {
	readonly videoAvailable: false;
	handleWelcome: (message: {
		peerId: string;
		iceServers: CommsIceServer[];
		peers: string[];
	}) => void;
	handlePeers: (peers: string[]) => void;
	handleSignal: (from: string, signal: unknown) => void;
	setMuted: (muted: boolean) => void;
	getSnapshot: () => CommsSnapshot;
	getDiagnostics: () => Promise<CommsDiagnostics>;
	stop: () => void;
};

type CommsOptions = {
	mic: boolean;
	sendSignal: (to: string, signal: CommsSignal) => void;
	onUpdate?: () => void;
};

type Peer = {
	peerId: string;
	pc: RTCPeerConnection;
	pendingCandidates: RTCIceCandidateInit[];
	audioElement: HTMLAudioElement | null;
};

function numberValue(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

const MAX_QUEUE = 128;

function findAudioTransceiver(
	pc: RTCPeerConnection,
): RTCRtpTransceiver | undefined {
	return pc
		.getTransceivers()
		.find(
			(transceiver) =>
				transceiver.receiver.track?.kind === "audio" ||
				transceiver.sender.track?.kind === "audio",
		);
}

function parseSignal(signal: unknown): CommsSignal | null {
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
		const rawLineIndex = candidateRecord.sdpMLineIndex;
		if (rawLineIndex !== undefined && rawLineIndex !== null) {
			if (
				typeof rawLineIndex !== "number" ||
				!Number.isInteger(rawLineIndex) ||
				rawLineIndex < 0
			) {
				return null;
			}
		}
		return {
			kind: "candidate",
			candidate: candidate as RTCIceCandidateInit,
		};
	}
	return null;
}

export function createComms(options: CommsOptions): CommsTransport {
	let selfPeerId: string | null = null;
	let iceServers: CommsIceServer[] = [];
	let desiredPeers: string[] = [];
	let localTrack: MediaStreamTrack | null = null;
	let hasMic = false;
	let muted = false;
	let ready = false;
	let stopped = false;
	let audioContainer: HTMLDivElement | null = null;
	const peers = new Map<string, Peer>();
	const queuedSignals: Array<{ from: string; signal: unknown }> = [];

	const connectedCount = (): number =>
		[...peers.values()].filter(
			(peer) => peer.pc.connectionState === "connected",
		).length;
	let lastNotifyKey = "0:0:0";
	const notify = () => {
		if (stopped) return;
		const key = `${hasMic ? 1 : 0}:${muted ? 1 : 0}:${connectedCount()}`;
		if (key === lastNotifyKey) return;
		lastNotifyKey = key;
		options.onUpdate?.();
	};

	const ensureAudioContainer = (): HTMLDivElement => {
		if (audioContainer) return audioContainer;
		const container = document.createElement("div");
		container.setAttribute("aria-hidden", "true");
		container.style.position = "absolute";
		container.style.width = "0";
		container.style.height = "0";
		container.style.overflow = "hidden";
		document.body.append(container);
		audioContainer = container;
		return container;
	};

	const attachRemoteTrack = (peer: Peer, event: RTCTrackEvent) => {
		if (event.track.kind !== "audio") return;
		let audio = peer.audioElement;
		if (!audio) {
			audio = document.createElement("audio");
			audio.autoplay = true;
			audio.setAttribute("playsinline", "");
			audio.dataset.testid = "remote-audio";
			ensureAudioContainer().append(audio);
			peer.audioElement = audio;
		}
		const stream = event.streams[0] ?? new MediaStream([event.track]);
		audio.srcObject = stream;
		void audio.play().catch(() => {
			// Playback may need a user gesture; the stream stays attached.
		});
		notify();
	};

	const isAlive = (peer: Peer): boolean =>
		!stopped && peers.get(peer.peerId) === peer;

	const cleanupPeer = (peer: Peer): void => {
		try {
			peer.pc.onicecandidate = null;
			peer.pc.ontrack = null;
			peer.pc.onconnectionstatechange = null;
			peer.pc.close();
		} catch {
			// Already closed.
		}
		if (peer.audioElement) {
			peer.audioElement.pause();
			peer.audioElement.srcObject = null;
			peer.audioElement.remove();
			peer.audioElement = null;
		}
	};

	const ensurePeer = (peerId: string): Peer => {
		const existing = peers.get(peerId);
		if (existing) return existing;
		const pc = new RTCPeerConnection({ iceServers });
		const peer: Peer = {
			peerId,
			pc,
			pendingCandidates: [],
			audioElement: null,
		};
		pc.onicecandidate = (event) => {
			if (event.candidate) {
				options.sendSignal(peerId, {
					kind: "candidate",
					candidate: event.candidate.toJSON(),
				});
			}
		};
		pc.ontrack = (event) => attachRemoteTrack(peer, event);
		pc.onconnectionstatechange = () => notify();
		peers.set(peerId, peer);
		return peer;
	};

	const flushCandidates = async (peer: Peer): Promise<void> => {
		const pending = peer.pendingCandidates.splice(0);
		for (const candidate of pending) {
			if (!isAlive(peer)) return;
			try {
				await peer.pc.addIceCandidate(candidate);
			} catch {
				// Ignore stale candidates.
			}
		}
	};

	const initiate = async (peer: Peer): Promise<void> => {
		try {
			if (!isAlive(peer)) return;
			const transceiver = peer.pc.addTransceiver("audio", {
				direction: "sendrecv",
			});
			if (localTrack) await transceiver.sender.replaceTrack(localTrack);
			if (!isAlive(peer)) return;
			const offer = await peer.pc.createOffer();
			if (!isAlive(peer)) return;
			await peer.pc.setLocalDescription(offer);
			if (!isAlive(peer)) return;
			const sdp = peer.pc.localDescription?.sdp ?? offer.sdp;
			if (sdp) options.sendSignal(peer.peerId, { kind: "offer", sdp });
		} catch {
			// A later retry or reconnection can establish the peer.
		}
	};

	const handleOffer = async (peer: Peer, sdp: string): Promise<void> => {
		try {
			if (!isAlive(peer)) return;
			await peer.pc.setRemoteDescription({ type: "offer", sdp });
			if (!isAlive(peer)) return;
			await flushCandidates(peer);
			if (!isAlive(peer)) return;
			const transceiver = findAudioTransceiver(peer.pc);
			if (transceiver) {
				transceiver.direction = "sendrecv";
				if (localTrack && !transceiver.sender.track) {
					await transceiver.sender.replaceTrack(localTrack).catch(() => {
						// Keep the sender without a track.
					});
				}
			}
			if (!isAlive(peer)) return;
			const answer = await peer.pc.createAnswer();
			if (!isAlive(peer)) return;
			await peer.pc.setLocalDescription(answer);
			if (!isAlive(peer)) return;
			const answerSdp = peer.pc.localDescription?.sdp ?? answer.sdp;
			if (answerSdp) {
				options.sendSignal(peer.peerId, { kind: "answer", sdp: answerSdp });
			}
		} catch {
			// Ignore a failed negotiation; the next peer list resyncs state.
		}
	};

	const handleAnswer = async (peer: Peer, sdp: string): Promise<void> => {
		try {
			if (!isAlive(peer)) return;
			await peer.pc.setRemoteDescription({ type: "answer", sdp });
			if (!isAlive(peer)) return;
			await flushCandidates(peer);
		} catch {
			// Ignore a stale answer.
		}
	};

	const handleSignalNow = (from: string, signal: unknown): void => {
		const parsed = parseSignal(signal);
		if (!parsed) return;
		const peer = peers.get(from);
		if (!peer) return;
		if (parsed.kind === "offer") {
			void handleOffer(peer, parsed.sdp);
			return;
		}
		if (parsed.kind === "answer") {
			void handleAnswer(peer, parsed.sdp);
			return;
		}
		const candidate = parsed.candidate;
		if (peer.pc.remoteDescription) {
			void peer.pc.addIceCandidate(candidate).catch(() => {
				// Ignore stale candidates.
			});
		} else if (peer.pendingCandidates.length < MAX_QUEUE) {
			peer.pendingCandidates.push(candidate);
		}
	};

	const syncPeers = (wanted: string[]): void => {
		const wantedIds = new Set(
			wanted.filter((id) => id !== selfPeerId && id.length > 0),
		);
		for (const [peerId, peer] of peers) {
			if (wantedIds.has(peerId)) continue;
			cleanupPeer(peer);
			peers.delete(peerId);
		}
		for (const peerId of wantedIds) {
			if (peers.has(peerId)) continue;
			const peer = ensurePeer(peerId);
			if (selfPeerId && selfPeerId < peerId) {
				void initiate(peer);
			}
		}
		notify();
	};

	const initLocalAudio = async (): Promise<void> => {
		if (!options.mic) return;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true,
				},
				video: false,
			});
			if (stopped) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			localTrack = stream.getAudioTracks()[0] ?? null;
			hasMic = Boolean(localTrack);
			if (localTrack) localTrack.enabled = !muted;
		} catch {
			// Fall back silently to listen-only.
			hasMic = false;
		}
		if (stopped) return;
		notify();
	};

	void initLocalAudio().finally(() => {
		if (stopped) return;
		ready = true;
		syncPeers(desiredPeers);
		for (const queued of queuedSignals.splice(0)) {
			handleSignalNow(queued.from, queued.signal);
		}
		notify();
	});

	const transport: CommsTransport = {
		videoAvailable: false,
		handleWelcome(message) {
			if (stopped) return;
			queuedSignals.length = 0;
			if (selfPeerId !== null) {
				for (const peer of peers.values()) cleanupPeer(peer);
				peers.clear();
			}
			selfPeerId = message.peerId;
			iceServers = Array.isArray(message.iceServers)
				? message.iceServers
				: [];
			desiredPeers = Array.isArray(message.peers) ? message.peers : [];
			if (ready) syncPeers(desiredPeers);
		},
		handlePeers(peersList) {
			if (stopped) return;
			desiredPeers = Array.isArray(peersList) ? peersList : [];
			if (ready) syncPeers(desiredPeers);
		},
		handleSignal(from, signal) {
			if (stopped) return;
			if (!ready) {
				if (queuedSignals.length < MAX_QUEUE) {
					queuedSignals.push({ from, signal });
				}
				return;
			}
			handleSignalNow(from, signal);
		},
		setMuted(nextMuted) {
			muted = nextMuted;
			if (localTrack) localTrack.enabled = !muted;
			notify();
		},
		getSnapshot() {
			return {
				hasMic,
				muted,
				connectedPeers: connectedCount(),
			};
		},
		async getDiagnostics() {
			const peerStats: CommsPeerDiagnostics[] = [];
			for (const peer of peers.values()) {
				let report: RTCStatsReport | null = null;
				try {
					report = await peer.pc.getStats();
				} catch {
					report = null;
				}
				let bytesSent = 0;
				let bytesReceived = 0;
				let packetsSent = 0;
				let packetsReceived = 0;
				let totalAudioEnergy = 0;
				let audioLevel = 0;
				const codecs = new Set<string>();
				report?.forEach((value) => {
					const stat = value as unknown as Record<string, unknown>;
					const audio =
						stat.kind === "audio" || stat.mediaType === "audio";
					if (stat.type === "outbound-rtp" && audio) {
						bytesSent += numberValue(stat.bytesSent);
						packetsSent += numberValue(stat.packetsSent);
					} else if (stat.type === "inbound-rtp" && audio) {
						bytesReceived += numberValue(stat.bytesReceived);
						packetsReceived += numberValue(stat.packetsReceived);
						totalAudioEnergy += numberValue(stat.totalAudioEnergy);
						audioLevel = Math.max(audioLevel, numberValue(stat.audioLevel));
					} else if (stat.type === "codec" && typeof stat.mimeType === "string") {
						codecs.add(stat.mimeType);
					}
				});
				const stream = peer.audioElement?.srcObject as MediaStream | null;
				const remoteAudioTracks = stream
					? stream
							.getAudioTracks()
							.filter((track) => track.readyState === "live").length
					: 0;
				const videoTransceivers = peer.pc
					.getTransceivers()
					.filter(
						(transceiver) =>
							transceiver.receiver.track?.kind === "video" ||
							transceiver.sender.track?.kind === "video",
					).length;
				peerStats.push({
					peerId: peer.peerId,
					connectionState: peer.pc.connectionState,
					bytesSent,
					bytesReceived,
					packetsSent,
					packetsReceived,
					totalAudioEnergy,
					audioLevel,
					codecs: [...codecs],
					remoteAudioTracks,
					videoTransceivers,
				});
			}
			return {
				hasMic,
				muted,
				videoAvailable: false,
				iceServers,
				peers: peerStats,
			};
		},
		stop() {
			if (stopped) return;
			stopped = true;
			queuedSignals.length = 0;
			for (const peer of peers.values()) cleanupPeer(peer);
			peers.clear();
			localTrack?.stop();
			localTrack = null;
			hasMic = false;
			audioContainer?.remove();
			audioContainer = null;
		},
	};
	return transport;
}
