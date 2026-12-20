export type CommsIceServer = {
	urls: string | string[];
	username?: string;
	credential?: string;
};

export type CommsSignal =
	| { kind: "offer"; sdp: string }
	| { kind: "answer"; sdp: string }
	| { kind: "candidate"; candidate: RTCIceCandidateInit }
	| { kind: "relay"; opus: boolean };

export type CommsAudioFrame = {
	codec: "opus" | "pcm16";
	sampleRate: number;
	data: string;
};

export type CommsTunnelAddresses = {
	cloudflare: string;
	localhostRun?: string;
};

export const RELAY_FALLBACK_TIMEOUT_MS = 10_000;

const SPEAKING_THRESHOLD = 0.02;
const SPEAKING_HOLD_MS = 500;
const SPEAKING_POLL_MS = 100;
const QUIET_VOLUME = 0.25;

export type CommsPeerDiagnostics = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
	allowed: boolean;
	volume: number;
	codec: string;
	bytesSent: number;
	bytesReceived: number;
	bytesSentLast5s: number;
	bytesReceivedLast5s: number;
	packetsSent: number;
	packetsReceived: number;
	totalAudioEnergy: number;
	audioLevel: number;
	codecs: string[];
	remoteAudioTracks: number;
	videoTransceivers: number;
	playbackBufferMs: number;
	framesDropped: number;
	localCandidateType: string | null;
	remoteCandidateType: string | null;
	roundTripMs: number | null;
	jitterBufferDelayMs: number | null;
	packetsLost: number | null;
	packetsLostLastSecond: number | null;
};

export type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	echoCancellation: boolean | string | null;
	muted: boolean;
	deafened: boolean;
	audioContextState: string;
	audioBaseLatencyMs: number | null;
	audioOutputLatencyMs: number | null;
	videoAvailable: false;
	relayDtx: boolean;
	iceServers: CommsIceServer[];
	peers: CommsPeerDiagnostics[];
};

export type CommsSnapshot = {
	hasMic: boolean;
	muted: boolean;
	deafened: boolean;
	connectedPeers: number;
	relayedPeers: number;
	relayedPeerIds: string[];
	selfSpeaking: boolean;
	speakingPeerIds: string[];
};

export type CommsTransport = {
	readonly videoAvailable: false;
	handleWelcome: (message: {
		peerId: string;
		iceServers: CommsIceServer[];
		peers: string[];
	}) => void;
	handlePeers: (peers: string[]) => void;
	handlePolicy: (
		allowedPeers: string[],
		sendPeers?: string[],
		quietPeers?: string[],
	) => void;
	handleSignal: (from: string, signal: unknown) => void;
	handleAudio: (from: string, frame: unknown) => void;
	broadcastTunnelUpdate: (tunnels: CommsTunnelAddresses) => void;
	setMuted: (muted: boolean) => void;
	setDeafened: (deafened: boolean) => void;
	getSnapshot: () => CommsSnapshot;
	getDiagnostics: () => Promise<CommsDiagnostics>;
	stop: () => void;
};

type CommsOptions = {
	mic: boolean;
	sendSignal: (to: string, signal: CommsSignal) => void;
	sendAudio?: (to: string, frame: CommsAudioFrame) => void;
	onUpdate?: () => void;
	onTunnelUpdate?: (tunnels: CommsTunnelAddresses) => void;
};

type Peer = {
	peerId: string;
	pc: RTCPeerConnection;
	dataChannel: RTCDataChannel | null;
	pendingTunnelUpdates: CommsTunnelAddresses[];
	pendingCandidates: RTCIceCandidateInit[];
	audioElement: HTMLAudioElement | null;
	relayed: boolean;
	relayTimer: number | null;
	forcePcm16: boolean;
	relayPcm16SignalSent: boolean;
	relayBytesSent: number;
	relayBytesReceived: number;
	relayPacketsSent: number;
	relayPacketsReceived: number;
	relayCodecs: Set<string>;
	lastRelayCodec: string | null;
	relayAudioEnergy: number;
	relayAudioLevel: number;
	framesDropped: number;
	catchingUp: boolean;
	statSamples: Array<{
		time: number;
		sent: number;
		received: number;
		packetsLost: number;
		jitterBufferDelay: number | null;
		jitterBufferEmittedCount: number | null;
	}>;
	decoder: AudioDecoder | null;
	decodeTimestamp: number;
	lastHeardAt: number;
	meterSource: MediaStreamAudioSourceNode | null;
	analyser: AnalyserNode | null;
	meterSink: GainNode | null;
};

type OpusEncoderConfig = AudioEncoderConfig & {
	opus?: { usedtx?: boolean };
};

function opusEncoderConfig(sampleRate: number): OpusEncoderConfig {
	return {
		codec: "opus",
		sampleRate,
		numberOfChannels: 1,
		bitrate: 32000,
		opus: { usedtx: true },
	};
}

function numberValue(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

const MAX_QUEUE = 128;
const PLAYBACK_TARGET_SECONDS = 0.06;
const PLAYBACK_MAX_SECONDS = 0.15;

const CAPTURE_WORKLET_SOURCE = `
class CaptureFrameProcessor extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.frameSize = options.processorOptions.frameSize;
		this.buffer = new Float32Array(this.frameSize);
		this.offset = 0;
	}
	process(inputs) {
		const input = inputs[0] && inputs[0][0];
		if (!input) return true;
		for (let i = 0; i < input.length; i += 1) {
			this.buffer[this.offset] = input[i];
			this.offset += 1;
			if (this.offset === this.frameSize) {
				const frame = this.buffer;
				this.buffer = new Float32Array(this.frameSize);
				this.offset = 0;
				this.port.postMessage(frame, [frame.buffer]);
			}
		}
		return true;
	}
}
registerProcessor("clockingham-capture", CaptureFrameProcessor);
`;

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

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		binary += String.fromCharCode(...bytes.subarray(i, i + step));
	}
	return btoa(binary);
}

function base64ToBytes(data: string): Uint8Array | null {
	try {
		const binary = atob(data);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	} catch {
		return null;
	}
}

function resample(
	input: Float32Array,
	fromRate: number,
	toRate: number,
): Float32Array {
	if (fromRate === toRate) return input;
	const length = Math.max(1, Math.floor((input.length * toRate) / fromRate));
	const output = new Float32Array(length);
	const ratio = fromRate / toRate;
	for (let i = 0; i < length; i += 1) {
		const position = i * ratio;
		const index = Math.floor(position);
		const frac = position - index;
		const a = input[Math.min(index, input.length - 1)] ?? 0;
		const b = input[Math.min(index + 1, input.length - 1)] ?? a;
		output[i] = a + (b - a) * frac;
	}
	return output;
}

function encodePcm16(samples: Float32Array): Uint8Array {
	const bytes = new Uint8Array(samples.length * 2);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < samples.length; i += 1) {
		const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
		view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
	}
	return bytes;
}

function decodePcm16(bytes: Uint8Array): Float32Array {
	const count = Math.floor(bytes.byteLength / 2);
	const samples = new Float32Array(count);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let i = 0; i < count; i += 1) {
		samples[i] = view.getInt16(i * 2, true) / 0x8000;
	}
	return samples;
}

function parseTunnelBase(value: unknown): string | null {
	if (typeof value !== "string" || value.length === 0) return null;
	if (value !== value.trim() || /\s/.test(value)) return null;
	if (value.includes("?") || value.includes("#") || value.includes("\\")) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	if (url.username || url.password || value.includes("@")) return null;
	if (url.search || url.hash) return null;
	const afterScheme = value.slice(url.protocol.length + 2);
	const slash = afterScheme.indexOf("/");
	if (slash !== -1 && slash !== afterScheme.length - 1) return null;
	if (url.pathname !== "/") return null;
	if (url.protocol === "https:") {
		if (!url.hostname) return null;
		return url.origin;
	}
	if (url.protocol === "http:") {
		const local = value.match(
			/^http:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/i,
		);
		if (!local) return null;
		const port = Number(local[2]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		return `http://${url.hostname}:${port}`;
	}
	return null;
}

export function parseTunnelAddresses(
	value: unknown,
): CommsTunnelAddresses | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const record = value as Record<string, unknown>;
	const cloudflare = parseTunnelBase(record.cloudflare);
	if (!cloudflare) return null;
	if (record.localhostRun === undefined || record.localhostRun === "") {
		return { cloudflare };
	}
	const localhostRun = parseTunnelBase(record.localhostRun);
	if (!localhostRun) return null;
	return { cloudflare, localhostRun };
}

function parseAudioFrame(frame: unknown): CommsAudioFrame | null {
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
	if (typeof record.data !== "string" || record.data.length === 0) return null;
	return {
		codec: record.codec,
		sampleRate: record.sampleRate,
		data: record.data,
	};
}

export function createComms(options: CommsOptions): CommsTransport {
	let selfPeerId: string | null = null;
	let iceServers: CommsIceServer[] = [];
	let desiredPeers: string[] = [];
	let localTrack: MediaStreamTrack | null = null;
	let hasMic = false;
	let echoCancellation: boolean | string | null = null;
	let muted = false;
	let deafened = false;
	let ready = false;
	let stopped = false;
	let audioContainer: HTMLDivElement | null = null;
	let audioContext: AudioContext | null = null;
	let opusDecoderSupport: Promise<boolean> | null = null;
	let opusDecoderAvailable: boolean | null = null;
	let encoder: AudioEncoder | null = null;
	let relayDtx = false;
	let allowedPeerIds = new Set<string>();
	let sendPeerIds = new Set<string>();
	let quietPeerIds = new Set<string>();
	let captureGeneration = 0;
	let captureActive = false;
	let captureStarting = false;
	let captureSource: MediaStreamAudioSourceNode | null = null;
	let captureWorklet: AudioWorkletNode | null = null;
	let captureProcessor: ScriptProcessorNode | null = null;
	let captureSink: GainNode | null = null;
	let captureWorkletUrl: string | null = null;
	let captureWorkletModule: Promise<boolean> | null = null;
	let localMeterSource: MediaStreamAudioSourceNode | null = null;
	let localAnalyser: AnalyserNode | null = null;
	let localMeterSink: GainNode | null = null;
	let lastSelfHeardAt = 0;
	let selfSpeaking = false;
	let meterTimer: number | null = null;
	const speakingPeerIds = new Set<string>();
	const meterSamples = new Float32Array(512);
	const peerPlayheads = new Map<string, number>();
	const peers = new Map<string, Peer>();
	const queuedSignals: Array<{ from: string; signal: unknown }> = [];

	const isAllowed = (peerId: string): boolean =>
		allowedPeerIds.has(peerId);
	const volumeFor = (peerId: string): number => {
		if (!allowedPeerIds.has(peerId)) return 0;
		return quietPeerIds.has(peerId) ? QUIET_VOLUME : 1;
	};
	const canSendTo = (peerId: string): boolean => sendPeerIds.has(peerId);
	const relayedIds = (): string[] =>
		[...peers.values()]
			.filter((peer) => peer.relayed && isAllowed(peer.peerId))
			.map((peer) => peer.peerId);
	const connectedCount = (): number =>
		[...peers.values()].filter(
			(peer) => peer.pc.connectionState === "connected" || peer.relayed,
		).length;
	let lastNotifyKey = "0:0:0:0:0:";
	const notify = () => {
		if (stopped) return;
		const key = `${hasMic ? 1 : 0}:${muted ? 1 : 0}:${deafened ? 1 : 0}:${connectedCount()}:${relayedIds().sort().join(",")}:${selfSpeaking ? 1 : 0}:${[...speakingPeerIds].sort().join(",")}`;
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

	const ensurePeerMeter = (peer: Peer): void => {
		if (!isAllowed(peer.peerId) || peer.analyser) return;
		const stream = peer.audioElement?.srcObject;
		if (!stream) return;
		if (!(stream instanceof MediaStream)) return;
		const meter = createMeter(stream);
		if (!meter) return;
		peer.meterSource = meter.source;
		peer.analyser = meter.analyser;
		peer.meterSink = meter.sink;
		startSpeakingMeter();
	};

	const applyPolicyToPeer = (peer: Peer): void => {
		const allowed = isAllowed(peer.peerId);
		const transceiver = findAudioTransceiver(peer.pc);
		if (transceiver) {
			const nextTrack =
				canSendTo(peer.peerId) && localTrack ? localTrack : null;
			if (transceiver.sender.track !== nextTrack) {
				void transceiver.sender.replaceTrack(nextTrack).catch(() => {
					// Keep the current sender track.
				});
			}
		}
		if (peer.audioElement) {
			peer.audioElement.muted = !allowed || deafened;
			peer.audioElement.volume = volumeFor(peer.peerId);
		}
		if (!allowed) {
			stopPeerDecoder(peer);
			teardownMeter(peer.meterSource, peer.analyser, peer.meterSink);
			peer.meterSource = null;
			peer.analyser = null;
			peer.meterSink = null;
		} else {
			ensurePeerMeter(peer);
		}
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
		audio.muted = !isAllowed(peer.peerId) || deafened;
		audio.volume = volumeFor(peer.peerId);
		const stream = event.streams[0] ?? new MediaStream([event.track]);
		audio.srcObject = stream;
		void audio.play().catch(() => {
			// Playback may need a user gesture; the stream stays attached.
		});
		teardownMeter(peer.meterSource, peer.analyser, peer.meterSink);
		peer.meterSource = null;
		peer.analyser = null;
		peer.meterSink = null;
		ensurePeerMeter(peer);
		notify();
	};

	const isAlive = (peer: Peer): boolean =>
		!stopped && peers.get(peer.peerId) === peer;

	const audioContextCtor = (): typeof AudioContext | undefined =>
		window.AudioContext ??
		(window as unknown as { webkitAudioContext?: typeof AudioContext })
			.webkitAudioContext;

	const ensureAudioContext = (): AudioContext | null => {
		if (stopped) return null;
		if (audioContext) return audioContext;
		const Ctor = audioContextCtor();
		if (!Ctor) return null;
		audioContext = new Ctor({ latencyHint: "interactive" });
		return audioContext;
	};

	const teardownMeter = (
		source: AudioNode | null,
		analyser: AnalyserNode | null,
		sink: AudioNode | null,
	): void => {
		try {
			source?.disconnect();
			analyser?.disconnect();
			sink?.disconnect();
		} catch {
			// Already disconnected.
		}
	};

	const createMeter = (
		stream: MediaStream,
	): {
		source: MediaStreamAudioSourceNode;
		analyser: AnalyserNode;
		sink: GainNode;
	} | null => {
		const ctx = ensureAudioContext();
		if (!ctx) return null;
		try {
			if (ctx.state === "suspended") void ctx.resume().catch(() => {});
			const source = ctx.createMediaStreamSource(stream);
			const analyser = ctx.createAnalyser();
			analyser.fftSize = meterSamples.length;
			const sink = ctx.createGain();
			sink.gain.value = 0;
			source.connect(analyser);
			analyser.connect(sink);
			sink.connect(ctx.destination);
			return { source, analyser, sink };
		} catch {
			return null;
		}
	};

	const meterLevel = (analyser: AnalyserNode | null): number => {
		if (!analyser) return 0;
		try {
			analyser.getFloatTimeDomainData(meterSamples);
		} catch {
			return 0;
		}
		let sum = 0;
		for (let i = 0; i < meterSamples.length; i += 1) {
			const sample = meterSamples[i] ?? 0;
			sum += sample * sample;
		}
		return Math.sqrt(sum / meterSamples.length);
	};

	const updateSpeaking = (): void => {
		if (stopped) return;
		const now = Date.now();
		if (hasMic && !muted && meterLevel(localAnalyser) > SPEAKING_THRESHOLD) {
			lastSelfHeardAt = now;
		}
		const nextSelf =
			hasMic && !muted && now - lastSelfHeardAt <= SPEAKING_HOLD_MS;
		const nextPeers = new Set<string>();
		for (const peer of peers.values()) {
			if (!isAllowed(peer.peerId)) continue;
			if (meterLevel(peer.analyser) > SPEAKING_THRESHOLD) {
				peer.lastHeardAt = now;
			}
			if (now - peer.lastHeardAt <= SPEAKING_HOLD_MS) {
				nextPeers.add(peer.peerId);
			}
		}
		let changed = nextSelf !== selfSpeaking;
		selfSpeaking = nextSelf;
		for (const peerId of speakingPeerIds) {
			if (!nextPeers.has(peerId)) {
				speakingPeerIds.delete(peerId);
				changed = true;
			}
		}
		for (const peerId of nextPeers) {
			if (!speakingPeerIds.has(peerId)) {
				speakingPeerIds.add(peerId);
				changed = true;
			}
		}
		if (changed) notify();
	};

	const startSpeakingMeter = (): void => {
		if (meterTimer !== null || stopped) return;
		if (typeof window.setInterval !== "function") return;
		meterTimer = window.setInterval(updateSpeaking, SPEAKING_POLL_MS);
	};

	const playSamples = (
		peerId: string,
		samples: Float32Array,
		sampleRate: number,
	): void => {
		if (deafened || samples.length === 0) return;
		let sumSquares = 0;
		for (let i = 0; i < samples.length; i += 1) {
			const sample = samples[i] ?? 0;
			sumSquares += sample * sample;
		}
		const peer = peers.get(peerId);
		if (peer) {
			const meanSquare = sumSquares / samples.length;
			const rms = Math.sqrt(meanSquare);
			peer.relayAudioEnergy += meanSquare * (samples.length / sampleRate);
			peer.relayAudioLevel = Math.max(peer.relayAudioLevel, rms);
			if (rms > SPEAKING_THRESHOLD) {
				peer.lastHeardAt = Date.now();
				startSpeakingMeter();
			}
		}
		const ctx = ensureAudioContext();
		if (!ctx) return;
		if (ctx.state !== "running") {
			peerPlayheads.set(peerId, 0);
			if (ctx.state === "suspended") void ctx.resume().catch(() => {});
			return;
		}
		const now = ctx.currentTime;
		const scheduled = peerPlayheads.get(peerId) ?? 0;
		const start = Math.max(now + PLAYBACK_TARGET_SECONDS, scheduled);
		const projectedEnd = start + samples.length / sampleRate;
		if (peer) {
			if (projectedEnd - now > PLAYBACK_MAX_SECONDS) peer.catchingUp = true;
			if (peer.catchingUp) {
				if (scheduled - now > PLAYBACK_TARGET_SECONDS) {
					peer.framesDropped += 1;
					return;
				}
				peer.catchingUp = false;
			}
		}
		try {
			const buffer = ctx.createBuffer(1, samples.length, sampleRate);
			buffer.getChannelData(0).set(samples);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			const gain = ctx.createGain();
			gain.gain.value = volumeFor(peerId);
			source.connect(gain);
			gain.connect(ctx.destination);
			source.start(start);
			peerPlayheads.set(peerId, start + buffer.duration);
		} catch {
			// Drop a frame the browser could not schedule.
		}
	};

	const unlockAudio = (): void => {
		const ctx = ensureAudioContext();
		if (ctx?.state === "suspended") {
			void ctx.resume().catch(() => {});
		}
		for (const audio of document.querySelectorAll<HTMLAudioElement>(
			'audio[data-testid="remote-audio"]',
		)) {
			if (audio.paused) void audio.play().catch(() => {});
		}
	};

	const sendRelayedFrame = (
		codec: "opus" | "pcm16",
		sampleRate: number,
		bytes: Uint8Array,
		target: "all" | "opus" | "pcm16" = "all",
	): void => {
		if (
			stopped ||
			muted ||
			!hasMic ||
			!options.sendAudio ||
			bytes.length === 0
		) {
			return;
		}
		const data = bytesToBase64(bytes);
		for (const peer of peers.values()) {
			if (!peer.relayed || !canSendTo(peer.peerId)) continue;
			if (target === "opus" && peer.forcePcm16) continue;
			if (target === "pcm16" && !peer.forcePcm16) continue;
			options.sendAudio(peer.peerId, { codec, sampleRate, data });
			peer.relayBytesSent += bytes.length;
			peer.relayPacketsSent += 1;
			peer.relayCodecs.add(`audio/${codec}`);
			peer.lastRelayCodec = codec;
		}
	};

	const resolveEncoderMode = async (): Promise<{
		codec: "opus" | "pcm16";
		sampleRate: number;
	}> => {
		if (
			typeof AudioEncoder !== "undefined" &&
			typeof AudioData !== "undefined" &&
			typeof AudioEncoder.isConfigSupported === "function"
		) {
			try {
				const support = await AudioEncoder.isConfigSupported(
					opusEncoderConfig(48000),
				);
				if (support.supported) return { codec: "opus", sampleRate: 48000 };
			} catch {
				// Fall through to PCM16.
			}
		}
		return { codec: "pcm16", sampleRate: 16000 };
	};

	const wantsCapture = (): boolean =>
		!stopped &&
		hasMic &&
		!muted &&
		Boolean(localTrack) &&
		[...peers.values()].some(
			(peer) => peer.relayed && canSendTo(peer.peerId),
		);

	const closeEncoder = (): void => {
		if (!encoder) return;
		try {
			if (encoder.state !== "closed") encoder.close();
		} catch {
			// Already closed.
		}
		encoder = null;
		relayDtx = false;
	};

	const revokeCaptureWorkletUrl = (): void => {
		if (!captureWorkletUrl) return;
		try {
			URL.revokeObjectURL(captureWorkletUrl);
		} catch {
			// Ignore URLs the browser already released.
		}
		captureWorkletUrl = null;
	};

	const stopCapture = (): void => {
		captureGeneration += 1;
		revokeCaptureWorkletUrl();
		if (captureWorklet) {
			captureWorklet.port.onmessage = null;
			captureWorklet.disconnect();
			captureWorklet = null;
		}
		if (captureProcessor) {
			captureProcessor.onaudioprocess = null;
			captureProcessor.disconnect();
			captureProcessor = null;
		}
		captureSource?.disconnect();
		captureSource = null;
		captureSink?.disconnect();
		captureSink = null;
		closeEncoder();
		captureActive = false;
	};

	const loadCaptureWorklet = (ctx: AudioContext): Promise<boolean> => {
		if (captureWorkletModule) return captureWorkletModule;
		const audioWorklet = ctx.audioWorklet as AudioWorklet | undefined;
		if (!audioWorklet || typeof audioWorklet.addModule !== "function") {
			return Promise.resolve(false);
		}
		const load = Promise.resolve()
			.then(() => {
				revokeCaptureWorkletUrl();
				const url = URL.createObjectURL(
					new Blob([CAPTURE_WORKLET_SOURCE], { type: "application/javascript" }),
				);
				captureWorkletUrl = url;
				return audioWorklet.addModule(url);
			})
			.then(
				() => true,
				() => false,
			)
			.then((loaded) => {
				revokeCaptureWorkletUrl();
				if (!loaded) captureWorkletModule = null;
				return loaded;
			});
		captureWorkletModule = load;
		return load;
	};

	const startCapture = async (): Promise<void> => {
		if (captureActive || captureStarting) return;
		captureStarting = true;
		const generation = ++captureGeneration;
		let failed = false;
		try {
			const mode = await resolveEncoderMode();
			if (stopped || generation !== captureGeneration || !wantsCapture()) {
				return;
			}
			const ctx = ensureAudioContext();
			if (!ctx || !localTrack) return;
			if (ctx.state === "suspended") void ctx.resume().catch(() => {});
			let codec = mode.codec;
			let sampleRate = mode.sampleRate;
			let timestamp = 0;
			let encoderRef: AudioEncoder | null = null;
			let sawOpusChunk = false;
			let silentOpusSeconds = 0;
			const fallbackToPcm16 = (): void => {
				if (encoderRef) {
					try {
						if (encoderRef.state !== "closed") encoderRef.close();
					} catch {
						// Already closed.
					}
				}
				if (encoder === encoderRef) encoder = null;
				relayDtx = false;
				encoderRef = null;
				codec = "pcm16";
				sampleRate = 16000;
			};
			if (codec === "opus" && typeof AudioEncoder !== "undefined") {
				let nextEncoder: AudioEncoder | null = null;
				try {
					nextEncoder = new AudioEncoder({
						output: (chunk) => {
							if (codec !== "opus") return;
							sawOpusChunk = true;
							const bytes = new Uint8Array(chunk.byteLength);
							chunk.copyTo(bytes);
							sendRelayedFrame("opus", sampleRate, bytes, "opus");
						},
						error: () => {
							if (encoderRef === nextEncoder) fallbackToPcm16();
						},
					});
					nextEncoder.configure(opusEncoderConfig(sampleRate));
					relayDtx = true;
					encoderRef = nextEncoder;
					encoder = nextEncoder;
				} catch {
					try {
						if (nextEncoder && nextEncoder.state !== "closed") {
							nextEncoder.close();
						}
					} catch {
						// Already closed.
					}
					fallbackToPcm16();
				}
			}
			let useWorklet = typeof window.AudioWorkletNode === "function";
			if (useWorklet) {
				useWorklet = await loadCaptureWorklet(ctx);
				if (stopped || generation !== captureGeneration || !wantsCapture()) {
					return;
				}
			}
			const source = ctx.createMediaStreamSource(
				new MediaStream([localTrack]),
			);
			const sink = ctx.createGain();
			sink.gain.value = 0;
			const handleSamples = (input: Float32Array): void => {
				if (codec === "opus") {
					if (encoderRef?.state === "configured") {
						const samples = resample(input, ctx.sampleRate, sampleRate);
						const audioData = new AudioData({
							format: "f32-planar",
							sampleRate,
							numberOfFrames: samples.length,
							numberOfChannels: 1,
							timestamp,
							data: new Float32Array(samples),
						});
						timestamp += Math.round((samples.length / sampleRate) * 1e6);
						let encoded = false;
						try {
							encoderRef.encode(audioData);
							encoded = true;
						} catch {
							fallbackToPcm16();
						} finally {
							audioData.close();
						}
						if (encoded) {
							if (!sawOpusChunk) {
								let sumSquares = 0;
								for (let i = 0; i < input.length; i += 1) {
									const sample = input[i] ?? 0;
									sumSquares += sample * sample;
								}
								const rms = Math.sqrt(
									sumSquares / Math.max(1, input.length),
								);
								if (rms > 0.001) {
									silentOpusSeconds += input.length / ctx.sampleRate;
									if (silentOpusSeconds >= 0.75) fallbackToPcm16();
								}
							}
							if (codec === "opus") {
								const needsPcm16 = [...peers.values()].some(
									(peer) => peer.relayed && peer.forcePcm16,
								);
								if (needsPcm16) {
									sendRelayedFrame(
										"pcm16",
										16000,
										encodePcm16(resample(input, ctx.sampleRate, 16000)),
										"pcm16",
									);
								}
								return;
							}
						}
					} else {
						fallbackToPcm16();
					}
				}
				sendRelayedFrame(
					"pcm16",
					16000,
					encodePcm16(resample(input, ctx.sampleRate, 16000)),
					"all",
				);
			};
			let workletNode: AudioWorkletNode | null = null;
			if (useWorklet) {
				try {
					const frameSize = Math.max(1, Math.round(ctx.sampleRate * 0.02));
					workletNode = new window.AudioWorkletNode(
						ctx,
						"clockingham-capture",
						{
							numberOfInputs: 1,
							numberOfOutputs: 1,
							channelCount: 1,
							processorOptions: { frameSize },
						},
					);
					workletNode.port.onmessage = (event) => {
						if (stopped || muted || !wantsCapture()) return;
						handleSamples(event.data as Float32Array);
					};
					source.connect(workletNode);
					workletNode.connect(sink);
					sink.connect(ctx.destination);
				} catch {
					if (workletNode) workletNode.port.onmessage = null;
					try {
						source.disconnect();
						workletNode?.disconnect();
						sink.disconnect();
					} catch {
						// Ignore partial disconnects.
					}
					workletNode = null;
					useWorklet = false;
				}
			}
			let processor: ScriptProcessorNode | null = null;
			if (!useWorklet) {
				try {
					processor = ctx.createScriptProcessor(4096, 1, 1);
					processor.onaudioprocess = (event) => {
						if (stopped || muted || !wantsCapture()) return;
						handleSamples(event.inputBuffer.getChannelData(0));
					};
					source.connect(processor);
					processor.connect(sink);
					sink.connect(ctx.destination);
				} catch {
					if (processor) processor.onaudioprocess = null;
					try {
						source.disconnect();
						processor?.disconnect();
						sink.disconnect();
					} catch {
						// Ignore partial disconnects.
					}
					fallbackToPcm16();
					throw new Error("Could not start capture");
				}
			}
			captureSource = source;
			captureWorklet = workletNode;
			captureProcessor = processor;
			captureSink = sink;
			captureActive = true;
		} catch {
			closeEncoder();
			failed = true;
		} finally {
			captureStarting = false;
			if (
				!failed &&
				!captureActive &&
				generation === captureGeneration &&
				wantsCapture()
			) {
				updateCapture();
			}
		}
	};

	const updateCapture = (): void => {
		if (wantsCapture()) {
			if (!captureActive && !captureStarting) void startCapture();
		} else if (captureActive || captureStarting) {
			stopCapture();
		}
	};

	const resetPeerDecoder = (peer: Peer): void => {
		const decoder = peer.decoder;
		peer.decoder = null;
		peer.decodeTimestamp = 0;
		if (!decoder) return;
		try {
			if (decoder.state !== "closed") decoder.close();
		} catch {
			// Already closed.
		}
	};

	const stopPeerDecoder = (peer: Peer): void => {
		peerPlayheads.delete(peer.peerId);
		peer.catchingUp = false;
		resetPeerDecoder(peer);
	};

	const supportsOpusDecoder = (): Promise<boolean> => {
		if (opusDecoderSupport) return opusDecoderSupport;
		if (
			typeof AudioDecoder === "undefined" ||
			typeof EncodedAudioChunk === "undefined" ||
			typeof AudioDecoder.isConfigSupported !== "function"
		) {
			opusDecoderAvailable = false;
			opusDecoderSupport = Promise.resolve(false);
			return opusDecoderSupport;
		}
		opusDecoderSupport = AudioDecoder.isConfigSupported({
			codec: "opus",
			sampleRate: 48000,
			numberOfChannels: 1,
		})
			.then((result) => {
				opusDecoderAvailable = Boolean(result.supported);
				return opusDecoderAvailable;
			})
			.catch(() => {
				opusDecoderAvailable = false;
				return false;
			});
		return opusDecoderSupport;
	};

	const requestPcm16 = (peer: Peer): void => {
		if (!isAlive(peer) || peer.relayPcm16SignalSent) return;
		peer.relayPcm16SignalSent = true;
		options.sendSignal(peer.peerId, { kind: "relay", opus: false });
	};

	const tellPeerNeedPcm16 = (peer: Peer): void => {
		if (!isAlive(peer) || peer.relayPcm16SignalSent) return;
		void supportsOpusDecoder().then((ok) => {
			if (!ok) requestPcm16(peer);
		});
	};

	const markRelayed = (peer: Peer): void => {
		if (!isAlive(peer) || peer.relayed) return;
		peer.relayed = true;
		if (peer.relayTimer !== null) {
			window.clearTimeout(peer.relayTimer);
			peer.relayTimer = null;
		}
		tellPeerNeedPcm16(peer);
		startSpeakingMeter();
		notify();
		updateCapture();
	};

	const clearRelayed = (peer: Peer): void => {
		if (!peer.relayed) return;
		peer.relayed = false;
		stopPeerDecoder(peer);
		notify();
		updateCapture();
	};

	const hasTurnServer = (): boolean =>
		iceServers.some((server) =>
			(Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) =>
				/^turns?:/i.test(url),
			),
		);

	const scheduleRelayFallback = (peer: Peer): void => {
		if (peer.relayTimer !== null || peer.relayed) return;
		// With TURN, wait for failure or a slower backstop so TURN gets a chance.
		const delay = hasTurnServer() ? 30_000 : RELAY_FALLBACK_TIMEOUT_MS;
		peer.relayTimer = window.setTimeout(() => {
			peer.relayTimer = null;
			if (!isAlive(peer)) return;
			if (peer.pc.connectionState !== "connected") markRelayed(peer);
		}, delay);
	};

	const sendTunnelUpdate = (
		channel: RTCDataChannel,
		tunnels: CommsTunnelAddresses,
	): boolean => {
		if (channel.readyState !== "open") return false;
		try {
			channel.send(JSON.stringify({ type: "tunnel_update", tunnels }));
			return true;
		} catch {
			return false;
		}
	};

	const flushTunnelUpdates = (peer: Peer): void => {
		const channel = peer.dataChannel;
		if (channel?.readyState !== "open") return;
		for (const tunnels of peer.pendingTunnelUpdates.splice(0)) {
			sendTunnelUpdate(channel, tunnels);
		}
	};

	const setupTunnelChannel = (peer: Peer, channel: RTCDataChannel): void => {
		if (channel.label !== "tunnel") return;
		if (peer.dataChannel && peer.dataChannel !== channel) {
			try {
				peer.dataChannel.close();
			} catch {
				// Already closed.
			}
		}
		peer.dataChannel = channel;
		channel.onopen = () => {
			if (!isAlive(peer)) return;
			flushTunnelUpdates(peer);
		};
		channel.onclose = () => {
			if (peer.dataChannel === channel) peer.dataChannel = null;
		};
		channel.onmessage = (event) => {
			if (!isAlive(peer) || typeof event.data !== "string") return;
			try {
				const parsed = JSON.parse(event.data) as unknown;
				if (
					typeof parsed !== "object" ||
					parsed === null ||
					Array.isArray(parsed)
				) {
					return;
				}
				const record = parsed as Record<string, unknown>;
				if (record.type !== "tunnel_update") return;
				const tunnels = parseTunnelAddresses(record.tunnels);
				if (tunnels) options.onTunnelUpdate?.(tunnels);
			} catch {
				// Ignore malformed channel frames.
			}
		};
		if (channel.readyState === "open") flushTunnelUpdates(peer);
	};

	const cleanupPeer = (peer: Peer): void => {
		if (peer.relayTimer !== null) {
			window.clearTimeout(peer.relayTimer);
			peer.relayTimer = null;
		}
		stopPeerDecoder(peer);
		teardownMeter(peer.meterSource, peer.analyser, peer.meterSink);
		peer.meterSource = null;
		peer.analyser = null;
		peer.meterSink = null;
		peer.lastHeardAt = 0;
		speakingPeerIds.delete(peer.peerId);
		try {
			peer.pc.onicecandidate = null;
			peer.pc.ontrack = null;
			peer.pc.ondatachannel = null;
			peer.pc.onconnectionstatechange = null;
			peer.pc.oniceconnectionstatechange = null;
			if (peer.dataChannel) {
				peer.dataChannel.onopen = null;
				peer.dataChannel.onmessage = null;
				peer.dataChannel.onclose = null;
				peer.dataChannel.close();
			}
			peer.pc.close();
		} catch {
			// Already closed.
		}
		peer.dataChannel = null;
		peer.pendingTunnelUpdates.length = 0;
		if (peer.audioElement) {
			peer.audioElement.pause();
			peer.audioElement.srcObject = null;
			peer.audioElement.remove();
			peer.audioElement = null;
		}
	};

	const ensurePeer = (peerId: string, initiator: boolean): Peer => {
		const existing = peers.get(peerId);
		if (existing) return existing;
		const pc = new RTCPeerConnection({ iceServers });
		const peer: Peer = {
			peerId,
			pc,
			dataChannel: null,
			pendingTunnelUpdates: [],
			pendingCandidates: [],
			audioElement: null,
			relayed: false,
			relayTimer: null,
			forcePcm16: false,
			relayPcm16SignalSent: false,
			relayBytesSent: 0,
			relayBytesReceived: 0,
			relayPacketsSent: 0,
			relayPacketsReceived: 0,
			relayCodecs: new Set<string>(),
			lastRelayCodec: null,
			relayAudioEnergy: 0,
			relayAudioLevel: 0,
			framesDropped: 0,
			catchingUp: false,
			statSamples: [],
			decoder: null,
			decodeTimestamp: 0,
			lastHeardAt: 0,
			meterSource: null,
			analyser: null,
			meterSink: null,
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
		const handleStateChange = () => {
			if (!isAlive(peer)) return;
			if (
				peer.pc.connectionState === "failed" ||
				peer.pc.iceConnectionState === "failed"
			) {
				markRelayed(peer);
			} else if (peer.pc.connectionState === "connected") {
				if (peer.relayTimer !== null) {
					window.clearTimeout(peer.relayTimer);
					peer.relayTimer = null;
				}
				if (peer.relayed) clearRelayed(peer);
			}
			notify();
		};
		pc.onconnectionstatechange = handleStateChange;
		pc.oniceconnectionstatechange = handleStateChange;
		pc.ondatachannel = (event) => setupTunnelChannel(peer, event.channel);
		if (initiator) {
			setupTunnelChannel(peer, pc.createDataChannel("tunnel"));
		}
		peers.set(peerId, peer);
		scheduleRelayFallback(peer);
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
		scheduleRelayFallback(peer);
		try {
			if (!isAlive(peer)) return;
			const transceiver = peer.pc.addTransceiver("audio", {
				direction: "sendrecv",
			});
			if (localTrack && canSendTo(peer.peerId)) {
				await transceiver.sender.replaceTrack(localTrack);
			}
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
		scheduleRelayFallback(peer);
		try {
			if (!isAlive(peer)) return;
			await peer.pc.setRemoteDescription({ type: "offer", sdp });
			if (!isAlive(peer)) return;
			await flushCandidates(peer);
			if (!isAlive(peer)) return;
			const transceiver = findAudioTransceiver(peer.pc);
			if (transceiver) {
				transceiver.direction = "sendrecv";
				const nextTrack =
					canSendTo(peer.peerId) && localTrack ? localTrack : null;
				if (transceiver.sender.track !== nextTrack) {
					await transceiver.sender.replaceTrack(nextTrack).catch(() => {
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

	const handleAudioNow = (from: string, frame: unknown): void => {
		const peer = peers.get(from);
		if (!peer) return;
		if (!isAllowed(from)) return;
		if (peer.pc.connectionState === "connected") {
			if (peer.relayed) clearRelayed(peer);
			return;
		}
		if (deafened) return;
		const parsed = parseAudioFrame(frame);
		if (!parsed) return;
		const bytes = base64ToBytes(parsed.data);
		if (!bytes || bytes.length === 0) return;
		if (!peer.relayed) markRelayed(peer);
		if (parsed.codec === "pcm16") peer.forcePcm16 = true;
		peer.relayBytesReceived += bytes.length;
		peer.relayPacketsReceived += 1;
		peer.relayCodecs.add(`audio/${parsed.codec}`);
		peer.lastRelayCodec = parsed.codec;
		if (parsed.codec === "pcm16") {
			playSamples(peer.peerId, decodePcm16(bytes), parsed.sampleRate);
			return;
		}
		if (opusDecoderAvailable !== true) {
			tellPeerNeedPcm16(peer);
			void supportsOpusDecoder();
			return;
		}
		if (
			typeof AudioDecoder === "undefined" ||
			typeof EncodedAudioChunk === "undefined"
		) {
			return;
		}
		if (!peer.decoder) {
			let decoder: AudioDecoder | null = null;
			try {
				decoder = new AudioDecoder({
					output: (audioData) => {
						try {
							if (!isAlive(peer) || !isAllowed(peer.peerId)) return;
							if (audioData.numberOfChannels > 0) {
								const samples = new Float32Array(audioData.numberOfFrames);
								audioData.copyTo(samples, {
									planeIndex: 0,
									format: "f32-planar",
								});
								playSamples(peer.peerId, samples, audioData.sampleRate);
							}
						} catch {
							// Ignore a frame the decoder could not expose.
						} finally {
							audioData.close();
						}
					},
					error: () => {
						if (peer.decoder === decoder) {
							resetPeerDecoder(peer);
							requestPcm16(peer);
						}
					},
				});
				decoder.configure({
					codec: "opus",
					sampleRate: parsed.sampleRate,
					numberOfChannels: 1,
				});
				peer.decoder = decoder;
			} catch {
				try {
					if (decoder && decoder.state !== "closed") decoder.close();
				} catch {
					// Already closed.
				}
				requestPcm16(peer);
				return;
			}
		}
		const activeDecoder = peer.decoder;
		if (!activeDecoder) return;
		try {
			const chunk = new EncodedAudioChunk({
				type: "key",
				timestamp: peer.decodeTimestamp,
				data: bytes,
			});
			peer.decodeTimestamp += 20000;
			activeDecoder.decode(chunk);
		} catch {
			resetPeerDecoder(peer);
			requestPcm16(peer);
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
		if (parsed.kind === "relay") {
			if (!parsed.opus) peer.forcePcm16 = true;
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
			const initiator = Boolean(selfPeerId && selfPeerId < peerId);
			const peer = ensurePeer(peerId, initiator);
			if (initiator) {
				void initiate(peer);
			}
		}
		updateCapture();
		notify();
	};

	const initLocalAudio = async (): Promise<void> => {
		if (!options.mic) return;
		const requestMic = (mode: "all" | true) =>
			navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					echoCancellation: mode,
					noiseSuppression: true,
					autoGainControl: true,
				},
				video: false,
			} as MediaStreamConstraints);
		const isEchoConstraintRejection = (error: unknown): boolean => {
			if (error instanceof TypeError) return true;
			const name =
				typeof error === "object" && error !== null && "name" in error
					? (error as { name?: unknown }).name
					: null;
			return (
				name === "OverconstrainedError" ||
				name === "ConstraintNotSatisfiedError"
			);
		};
		try {
			let stream: MediaStream;
			try {
				stream = await requestMic("all");
			} catch (error) {
				if (!isEchoConstraintRejection(error)) throw error;
				stream = await requestMic(true);
			}
			if (stopped) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			localTrack = stream.getAudioTracks()[0] ?? null;
			hasMic = Boolean(localTrack);
			const settings = localTrack?.getSettings?.();
			const rawEchoCancellation: unknown = settings?.echoCancellation;
			echoCancellation =
				typeof rawEchoCancellation === "boolean" ||
				typeof rawEchoCancellation === "string"
					? rawEchoCancellation
					: null;
			if (localTrack) localTrack.enabled = !muted;
			if (localTrack) {
				const meter = createMeter(new MediaStream([localTrack]));
				if (meter) {
					localMeterSource = meter.source;
					localAnalyser = meter.analyser;
					localMeterSink = meter.sink;
					startSpeakingMeter();
				}
			}
		} catch {
			// Fall back silently to listen-only.
			hasMic = false;
		}
		if (stopped) return;
		for (const peer of peers.values()) applyPolicyToPeer(peer);
		updateCapture();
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
			allowedPeerIds = new Set<string>();
			sendPeerIds = new Set<string>();
			quietPeerIds = new Set<string>();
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
		handlePolicy(allowedPeers, sendPeers, quietPeers) {
			if (stopped) return;
			allowedPeerIds = new Set(
				Array.isArray(allowedPeers) ? allowedPeers : [],
			);
			sendPeerIds = new Set(
				Array.isArray(sendPeers) ? sendPeers : allowedPeerIds,
			);
			quietPeerIds = new Set(
				Array.isArray(quietPeers) ? quietPeers : [],
			);
			for (const peer of peers.values()) applyPolicyToPeer(peer);
			updateCapture();
			notify();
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
		handleAudio(from, frame) {
			if (stopped || !ready) return;
			handleAudioNow(from, frame);
		},
		broadcastTunnelUpdate(tunnels) {
			if (stopped) return;
			for (const peer of peers.values()) {
				const channel = peer.dataChannel;
				if (channel && sendTunnelUpdate(channel, tunnels)) continue;
				if (peer.pendingTunnelUpdates.length < MAX_QUEUE) {
					peer.pendingTunnelUpdates.push(tunnels);
				}
			}
		},
		setMuted(nextMuted) {
			muted = nextMuted;
			if (localTrack) localTrack.enabled = !muted;
			if (muted) {
				lastSelfHeardAt = 0;
				selfSpeaking = false;
			}
			updateCapture();
			notify();
		},
		setDeafened(nextDeafened) {
			deafened = nextDeafened;
			for (const peer of peers.values()) {
				if (peer.audioElement) {
					peer.audioElement.muted = !isAllowed(peer.peerId) || deafened;
				}
			}
			notify();
		},
		getSnapshot() {
			const relayedPeerIds = relayedIds();
			return {
				hasMic,
				muted,
				deafened,
				connectedPeers: connectedCount(),
				relayedPeers: relayedPeerIds.length,
				relayedPeerIds,
				selfSpeaking,
				speakingPeerIds: [...speakingPeerIds],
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
				let packetsLost = 0;
				const stats: Array<Record<string, unknown>> = [];
				const codecs = new Set<string>();
				report?.forEach((value) => {
					const stat = value as unknown as Record<string, unknown>;
					stats.push(stat);
					const audio =
						stat.kind === "audio" || stat.mediaType === "audio";
					if (stat.type === "outbound-rtp" && audio) {
						bytesSent += numberValue(stat.bytesSent);
						packetsSent += numberValue(stat.packetsSent);
					} else if (stat.type === "inbound-rtp" && audio) {
						bytesReceived += numberValue(stat.bytesReceived);
						packetsReceived += numberValue(stat.packetsReceived);
						packetsLost += numberValue(stat.packetsLost);
						totalAudioEnergy += numberValue(stat.totalAudioEnergy);
						audioLevel = Math.max(audioLevel, numberValue(stat.audioLevel));
					} else if (stat.type === "codec" && typeof stat.mimeType === "string") {
						codecs.add(stat.mimeType);
					}
				});
				const byId = new Map<string, Record<string, unknown>>();
				for (const stat of stats) {
					if (typeof stat.id === "string") byId.set(stat.id, stat);
				}
				const transport = stats.find((stat) => stat.type === "transport");
				const selectedId =
					typeof transport?.selectedCandidatePairId === "string"
						? transport.selectedCandidatePairId
						: null;
				const pair =
					(selectedId ? byId.get(selectedId) : undefined) ??
					stats.find(
						(stat) =>
							stat.type === "candidate-pair" &&
							stat.state === "succeeded" &&
							stat.nominated === true,
					) ??
					stats.find(
						(stat) =>
							stat.type === "candidate-pair" && stat.state === "succeeded",
					) ??
					stats.find(
						(stat) =>
							stat.type === "candidate-pair" &&
							(stat.selected === true || stat.nominated === true),
					);
				const candidateType = (id: unknown): string | null => {
					if (typeof id !== "string") return null;
					const candidate = byId.get(id);
					return candidate && typeof candidate.candidateType === "string"
						? candidate.candidateType
						: null;
				};
				const localCandidateType = candidateType(pair?.localCandidateId);
				const remoteCandidateType = candidateType(pair?.remoteCandidateId);
				const rawRoundTrip = pair?.currentRoundTripTime;
				const roundTripMs =
					typeof rawRoundTrip === "number" && Number.isFinite(rawRoundTrip)
						? rawRoundTrip * 1000
						: null;
				let jitterDelay: number | null = null;
				let jitterEmitted: number | null = null;
				for (const stat of stats) {
					if (
						stat.type !== "inbound-rtp" ||
						!(stat.kind === "audio" || stat.mediaType === "audio")
					) {
						continue;
					}
					if (
						typeof stat.jitterBufferDelay === "number" &&
						Number.isFinite(stat.jitterBufferDelay)
					) {
						jitterDelay = (jitterDelay ?? 0) + stat.jitterBufferDelay;
					}
					if (
						typeof stat.jitterBufferEmittedCount === "number" &&
						Number.isFinite(stat.jitterBufferEmittedCount)
					) {
						jitterEmitted =
							(jitterEmitted ?? 0) + stat.jitterBufferEmittedCount;
					}
				}
				bytesSent += peer.relayBytesSent;
				bytesReceived += peer.relayBytesReceived;
				packetsSent += peer.relayPacketsSent;
				packetsReceived += peer.relayPacketsReceived;
				totalAudioEnergy += peer.relayAudioEnergy;
				audioLevel = Math.max(audioLevel, peer.relayAudioLevel);
				for (const codec of peer.relayCodecs) codecs.add(codec);
				const directCodecs = [...codecs].filter((mime) =>
					mime.toLowerCase().includes("audio"),
				);
				const codec = peer.relayed
					? peer.forcePcm16
						? "pcm16"
						: peer.lastRelayCodec ?? directCodecs[0] ?? ""
					: directCodecs[0] ?? peer.lastRelayCodec ?? "";
				const now = Date.now();
				let baseline: Peer["statSamples"][number] | null = null;
				for (let i = peer.statSamples.length - 1; i >= 0; i -= 1) {
					const sample = peer.statSamples[i];
					if (!sample) continue;
					if (now - sample.time >= 900) {
						baseline = sample;
						break;
					}
				}
				if (!baseline) {
					const oldestSample = peer.statSamples[0];
					if (oldestSample && now - oldestSample.time >= 250) {
						baseline = oldestSample;
					}
				}
				let packetsLostLastSecond = 0;
				let jitterBufferDelayMs: number | null = null;
				if (baseline) {
					packetsLostLastSecond = Math.max(
						0,
						Math.round(packetsLost - baseline.packetsLost),
					);
					if (
						jitterDelay !== null &&
						jitterEmitted !== null &&
						baseline.jitterBufferDelay !== null &&
						baseline.jitterBufferEmittedCount !== null
					) {
						const emittedDelta =
							jitterEmitted - baseline.jitterBufferEmittedCount;
						const delayDelta = jitterDelay - baseline.jitterBufferDelay;
						if (emittedDelta > 0) {
							jitterBufferDelayMs = Math.max(
								0,
								(delayDelta / emittedDelta) * 1000,
							);
						}
					}
				}
				peer.statSamples.push({
					time: now,
					sent: bytesSent,
					received: bytesReceived,
					packetsLost,
					jitterBufferDelay: jitterDelay,
					jitterBufferEmittedCount: jitterEmitted,
				});
				while (
					peer.statSamples.length > 1 &&
					now - peer.statSamples[0].time > 5000
				) {
					peer.statSamples.shift();
				}
				const oldest = peer.statSamples[0];
				const bytesSentLast5s = bytesSent - oldest.sent;
				const bytesReceivedLast5s = bytesReceived - oldest.received;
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
				const playbackEnd = peerPlayheads.get(peer.peerId) ?? 0;
				const playbackBufferMs = audioContext
					? Math.max(0, (playbackEnd - audioContext.currentTime) * 1000)
					: 0;
				peerStats.push({
					peerId: peer.peerId,
					connectionState: peer.pc.connectionState,
					relayed: peer.relayed,
					allowed: isAllowed(peer.peerId),
					volume: volumeFor(peer.peerId),
					codec,
					bytesSent,
					bytesReceived,
					bytesSentLast5s,
					bytesReceivedLast5s,
					packetsSent,
					packetsReceived,
					totalAudioEnergy,
					audioLevel,
					codecs: [...codecs],
					remoteAudioTracks,
					videoTransceivers,
					playbackBufferMs,
					framesDropped: peer.framesDropped,
					localCandidateType: peer.relayed ? null : localCandidateType,
					remoteCandidateType: peer.relayed ? null : remoteCandidateType,
					roundTripMs: peer.relayed ? null : roundTripMs,
					jitterBufferDelayMs: peer.relayed ? null : jitterBufferDelayMs,
					packetsLost: peer.relayed ? null : Math.max(0, Math.round(packetsLost)),
					packetsLostLastSecond: peer.relayed
						? null
						: packetsLostLastSecond,
				});
			}
			const baseLatency = audioContext?.baseLatency;
			const outputLatency = audioContext?.outputLatency;
			return {
				peerId: selfPeerId,
				hasMic,
				echoCancellation,
				muted,
				deafened,
				audioContextState: audioContext?.state ?? "none",
				audioBaseLatencyMs:
					typeof baseLatency === "number" && Number.isFinite(baseLatency)
						? baseLatency * 1000
						: null,
				audioOutputLatencyMs:
					typeof outputLatency === "number" && Number.isFinite(outputLatency)
						? outputLatency * 1000
						: null,
				videoAvailable: false,
				relayDtx,
				iceServers,
				peers: peerStats,
			};
		},
		stop() {
			if (stopped) return;
			stopped = true;
			if (meterTimer !== null) {
				window.clearInterval(meterTimer);
				meterTimer = null;
			}
			teardownMeter(localMeterSource, localAnalyser, localMeterSink);
			localMeterSource = null;
			localAnalyser = null;
			localMeterSink = null;
			speakingPeerIds.clear();
			selfSpeaking = false;
			stopCapture();
			window.removeEventListener("pointerdown", unlockAudio);
			window.removeEventListener("keydown", unlockAudio);
			queuedSignals.length = 0;
			for (const peer of peers.values()) cleanupPeer(peer);
			peers.clear();
			peerPlayheads.clear();
			localTrack?.stop();
			localTrack = null;
			hasMic = false;
			echoCancellation = null;
			if (audioContext) {
				void audioContext.close().catch(() => {});
				audioContext = null;
			}
			audioContainer?.remove();
			audioContainer = null;
		},
	};
	window.addEventListener("pointerdown", unlockAudio);
	window.addEventListener("keydown", unlockAudio);
	return transport;
}
