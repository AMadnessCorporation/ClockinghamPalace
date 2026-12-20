import { debugMode } from "./env.js";
import { app } from "./state.js";

export function startDiagnosticsView(): void {
	if (!debugMode) return;
	const container = document.createElement("aside");
	container.dataset.testid = "diagnostics";
	container.className = "diagnostics";
	document.body.append(container);
	const formatNumber = (value: number | null): string =>
		value === null || !Number.isFinite(value)
			? "not reported"
			: String(Math.round(value * 10) / 10);
	const withMs = (formatted: string): string =>
		formatted === "not reported" ? formatted : `${formatted} ms`;
	const formatCount = (value: number | null): string =>
		value === null || !Number.isFinite(value)
			? "not reported"
			: String(Math.max(0, Math.round(value)));
	const content = document.createElement("div");
	const copyButton = document.createElement("button");
	copyButton.type = "button";
	copyButton.textContent = "Copy debug view";
	copyButton.style.pointerEvents = "auto";
	copyButton.addEventListener("click", () => {
		const text = [...content.children]
			.map((child) => (child.textContent ?? "").trim())
			.filter(Boolean)
			.join("\n");
		const fail = () => {
			copyButton.textContent = "Copy failed";
			window.setTimeout(() => {
				copyButton.textContent = "Copy debug view";
			}, 1500);
		};
		if (!navigator.clipboard?.writeText) {
			fail();
			return;
		}
		void navigator.clipboard.writeText(text).catch(fail);
	});
	container.append(copyButton, content);
	const refresh = async () => {
		const diagnostics = app.comms ? await app.comms.getDiagnostics() : null;
		const state = document.createElement("div");
		state.dataset.testid = "diagnostics-audio-context";
		state.dataset.state = diagnostics?.audioContextState ?? "none";
		const baseLatencyMs = formatNumber(diagnostics?.audioBaseLatencyMs ?? null);
		const outputLatencyMs = formatNumber(
			diagnostics?.audioOutputLatencyMs ?? null,
		);
		state.dataset.baseLatencyMs = baseLatencyMs;
		state.dataset.outputLatencyMs = outputLatencyMs;
		state.textContent = `Audio context: ${state.dataset.state} base latency ${withMs(baseLatencyMs)} output latency ${withMs(outputLatencyMs)}`;
		const rows = (diagnostics?.peers ?? []).map((peer) => {
			const mode = peer.relayed ? "relayed" : "direct";
			const row = document.createElement("div");
			row.dataset.testid = "diagnostics-peer";
			row.dataset.peerId = peer.peerId;
			row.dataset.mode = mode;
			row.dataset.codec = peer.codec;
			row.dataset.bytesSent = String(peer.bytesSentLast5s);
			row.dataset.bytesReceived = String(peer.bytesReceivedLast5s);
			const bufferMs = Math.round(peer.playbackBufferMs);
			row.dataset.playbackBufferMs = String(bufferMs);
			row.dataset.framesDropped = String(peer.framesDropped);
			const localCandidateType = peer.localCandidateType ?? "not reported";
			const remoteCandidateType = peer.remoteCandidateType ?? "not reported";
			const roundTripMs = formatNumber(peer.roundTripMs);
			const jitterBufferDelayMs = formatNumber(peer.jitterBufferDelayMs);
			const packetsLost = formatCount(peer.packetsLost);
			const packetsLostLastSecond = formatCount(peer.packetsLostLastSecond);
			row.dataset.localCandidateType = localCandidateType;
			row.dataset.remoteCandidateType = remoteCandidateType;
			row.dataset.roundTripMs = roundTripMs;
			row.dataset.jitterBufferDelayMs = jitterBufferDelayMs;
			row.dataset.packetsLost = packetsLost;
			row.dataset.packetsLostLastSecond = packetsLostLastSecond;
			row.textContent = `${peer.peerId} ${mode} ${peer.codec} local ${localCandidateType} remote ${remoteCandidateType} rtt ${withMs(roundTripMs)} jitter ${withMs(jitterBufferDelayMs)} lost ${packetsLost} last second ${packetsLostLastSecond} sent ${peer.bytesSentLast5s} received ${peer.bytesReceivedLast5s} buffer ${bufferMs} ms dropped ${peer.framesDropped}`;
			return row;
		});
		content.replaceChildren(state, ...rows);
	};
	void refresh();
	window.setInterval(() => void refresh(), 1000);
}
