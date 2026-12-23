import {
	type CommsDiagnostics,
	type CommsIceServer,
	type CommsTunnelAddresses,
	parseTunnelAddresses,
} from "./comms/index.js";
import { el } from "./dom.js";
import { clearNotice, showNotice } from "./notices.js";
import { closeOverlay, isOpen, resetOverlays } from "./overlays.js";
import { renderJoinedView, renderJoinScreen } from "./render-bus.js";
import { readStored, writeStored } from "./session-storage.js";
import { loadPack } from "./setup.js";
import { app, resetForNewGame, table } from "./state.js";
import { syncIncomingText } from "./text.js";
import type { PublicTableState, TokenRole } from "./types.js";
import { spawnEnvelopeAnimation } from "./voice.js";

export function stopComms(): void {
	const previous = app.comms;
	app.comms = null;
	if (!previous) return;
	previous.stop();
	const holder = window as unknown as {
		__clockinghamComms?: { getDiagnostics: () => Promise<CommsDiagnostics> };
	};
	delete holder.__clockinghamComms;
}

export function closeSocket(): void {
	if (app.reconnectTimer !== null) {
		window.clearTimeout(app.reconnectTimer);
		app.reconnectTimer = null;
	}
	app.socketReady = false;
	const previous = app.socket;
	app.socket = null;
	if (previous) {
		previous.onopen = null;
		previous.onmessage = null;
		previous.onclose = null;
		previous.onerror = null;
		previous.close();
	}
}

export function wsUrlForBase(base: string, tableId: string): string | null {
	let url: URL;
	try {
		url = new URL(base);
	} catch {
		return null;
	}
	let protocol: string;
	if (url.protocol === "https:") {
		protocol = "wss:";
	} else if (
		url.protocol === "http:" &&
		(url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
		url.port
	) {
		protocol = "ws:";
	} else {
		return null;
	}
	return `${protocol}//${url.host}/api/tables/${encodeURIComponent(tableId)}/ws`;
}

export function localWsUrl(tableId: string): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	return `${protocol}//${window.location.host}/api/tables/${encodeURIComponent(tableId)}/ws`;
}

export function updateTunnelCandidates(tunnels: CommsTunnelAddresses): string[] {
	const previous = app.tunnelCandidates;
	const next = [tunnels.cloudflare, tunnels.localhostRun].filter(
		(candidate, index, list): candidate is string =>
			Boolean(candidate) && list.indexOf(candidate) === index,
	);
	const changed =
		next.length !== previous.length ||
		next.some((candidate, index) => candidate !== previous[index]);
	app.tunnelCandidates = next;
	if (changed) {
		const currentOrigin = app.currentBase ?? window.location.origin;
		const nextIndex = next.findIndex((candidate) => candidate !== currentOrigin);
		app.candidateCursor = Math.max(nextIndex, 0);
	}
	return previous;
}

export function pickCandidate(): string | undefined {
	if (app.tunnelCandidates.length === 0) return undefined;
	for (let offset = 0; offset < app.tunnelCandidates.length; offset += 1) {
		const index = (app.candidateCursor + offset) % app.tunnelCandidates.length;
		const candidate = app.tunnelCandidates[index];
		if (candidate !== app.currentBase || app.tunnelCandidates.length === 1) {
			app.candidateCursor = (index + 1) % app.tunnelCandidates.length;
			return candidate;
		}
	}
	return app.tunnelCandidates[0];
}

export function reconnectIfSocketNotOpen(): void {
	if (!app.current) return;
	if (app.socket && app.socket.readyState === WebSocket.OPEN) return;
	app.reconnectImmediately?.();
}

export function requestLatencyPing(): void {
	if (!app.socket || app.socket.readyState !== WebSocket.OPEN) return;
	app.pingSentAt = Date.now();
	app.socket.send(JSON.stringify({ type: "ping" }));
}

export function sendPreferences(): void {
	if (!app.socket || app.socket.readyState !== WebSocket.OPEN) return;
	app.socket.send(
		JSON.stringify({
			type: "preferences",
			muted: app.comms?.getSnapshot().muted ?? false,
		}),
	);
}

export function handleSocketTunnelUpdate(tunnels: CommsTunnelAddresses): void {
	updateTunnelCandidates(tunnels);
	app.comms?.broadcastTunnelUpdate(tunnels);
	reconnectIfSocketNotOpen();
}

export function handlePeerTunnelUpdate(tunnels: CommsTunnelAddresses): void {
	const previous = updateTunnelCandidates(tunnels);
	if (!app.current) return;
	const socketOpen = app.socket?.readyState === WebSocket.OPEN;
	if (
		!socketOpen &&
		!app.redirecting &&
		previous.includes(window.location.origin)
	) {
		app.redirecting = true;
		const url = `${tunnels.cloudflare}/t/${encodeURIComponent(app.current.state.tableId)}#token=${encodeURIComponent(app.current.token)}`;
		window.location.replace(url);
		return;
	}
	reconnectIfSocketNotOpen();
}

export function subscribe(tableId: string, token: string): void {
	closeSocket();
	app.tunnelCandidates = [];
	app.candidateCursor = 0;
	app.currentBase = null;
	const connect = (base?: string) => {
		const tunnelUrl = base ? wsUrlForBase(base, tableId) : null;
		app.currentBase = tunnelUrl ? (base ?? null) : null;
		const ws = new WebSocket(tunnelUrl ?? localWsUrl(tableId));
		app.socket = ws;
		ws.onopen = () => {
			if (app.socket !== ws) return;
			ws.send(JSON.stringify({ type: "auth", token }));
		};
		ws.onmessage = (event) => {
			if (app.socket !== ws || !app.current) return;
			try {
				const message = JSON.parse(String(event.data)) as {
					type?: string;
					view?: PublicTableState;
					tunnels?: unknown;
					peerId?: string;
					iceServers?: CommsIceServer[];
					peers?: string[];
					from?: string;
					to?: string;
					size?: unknown;
					signal?: unknown;
					allowedPeers?: string[];
					sendPeers?: string[];
					codec?: unknown;
					sampleRate?: unknown;
					data?: unknown;
					clientMessageId?: string;
					code?: string;
					message?: string;
					token?: string;
					participant?: { role?: TokenRole };
				};
				if (message.type === "ack" || message.type === "reject") {
					if (
						message.type === "ack" &&
						typeof message.token === "string" &&
						app.current
					) {
						app.current.token = message.token;
						if (message.participant?.role) {
							app.current.role = message.participant.role;
						}
						const stored = readStored(app.current.state.tableId);
						writeStored(app.current.state.tableId, {
							tableId: app.current.state.tableId,
							token: message.token,
							name: app.current.name,
							pronouns: stored?.pronouns ?? "",
							mic: stored?.mic ?? false,
						});
					}
					let nightCardAcked = false;
					let playerNightReplyAcked = false;
					let distributeAcked = false;
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === app.pendingCommandId
					) {
						app.pendingCommandId = null;
						app.mutating = false;
					}
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === app.pendingNightCardSendId
					) {
						app.pendingNightCardSendId = null;
						if (message.type === "ack") {
							closeOverlay("night-card");
							nightCardAcked = true;
						}
					}
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === app.pendingDistributeId
					) {
						app.pendingDistributeId = null;
						if (message.type === "ack") {
							closeOverlay("setup");
							distributeAcked = true;
						}
					}
					if (typeof message.clientMessageId === "string") {
						const openCards = app.pendingPlayerNightOpen.get(
							message.clientMessageId,
						);
						if (openCards) {
							app.pendingPlayerNightOpen.delete(message.clientMessageId);
							if (message.type === "reject") {
								for (const cardId of openCards) {
									app.playerNightOpenRequested.delete(cardId);
								}
							}
						}
					}
					if (
						typeof message.clientMessageId === "string" &&
						message.clientMessageId === app.pendingPlayerNightReplyId
					) {
						app.pendingPlayerNightReplyId = null;
						if (message.type === "ack") {
							closeOverlay("player-night-card");
							app.playerNightResponse = [];
							app.playerNightPickMode = false;
							app.playerNightCharacterPickerOpen = false;
							app.playerNightCustomOpen = false;
							playerNightReplyAcked = true;
						}
					}
					if (message.type === "reject") {
						showNotice(
							typeof message.message === "string" && message.message
								? message.message
								: "That action could not be completed.",
						);
					} else if (
						app.notice ||
						nightCardAcked ||
						playerNightReplyAcked ||
						distributeAcked
					) {
						if (app.notice) clearNotice();
						renderJoinedView();
					}
					return;
				}
				if (message.type === "new_game") {
					resetForNewGame();
					resetOverlays();
					if (app.current?.role === "storyteller") {
						void loadPack(app.current.state.tableId, app.current.token);
					}
					return;
				}
				if (message.type === "welcome") {
					const tunnels = parseTunnelAddresses(message.tunnels);
					if (tunnels) updateTunnelCandidates(tunnels);
					app.socketReady = true;
					for (const frame of app.commandQueue.splice(0)) ws.send(frame);
					sendPreferences();
					app.pingSentAt = Date.now();
					ws.send(JSON.stringify({ type: "ping" }));
				}
				if (message.type === "recall") {
					app.recallActive = true;
					if (app.recallTimer !== null) window.clearTimeout(app.recallTimer);
					app.recallTimer = window.setTimeout(() => {
						app.recallTimer = null;
						app.recallActive = false;
						if (app.current) renderJoinedView();
					}, 4000);
					renderJoinedView();
					return;
				}
				if (message.type === "pong") {
					if (app.pingSentAt !== null) {
						app.latencyMs = Math.max(0, Math.round(Date.now() - app.pingSentAt));
						app.pingSentAt = null;
						if (app.current && isOpen("users")) {
							const connection = table.querySelector<HTMLElement>(
								".users-connection",
							);
							if (connection) {
								connection.replaceChildren(
									el("span", "connection-dot"),
									`Connected · ${app.latencyMs} ms`,
								);
							}
						}
					}
					return;
				}
				if (
					message.type === "envelope" &&
					typeof message.from === "string" &&
					typeof message.to === "string" &&
					typeof message.size === "number"
				) {
					spawnEnvelopeAnimation(message.from, message.to, message.size);
					return;
				}
				if (message.type === "tunnel_update") {
					const tunnels = parseTunnelAddresses(message.tunnels);
					if (tunnels) handleSocketTunnelUpdate(tunnels);
					return;
				}
				if (
					message.type === "comms_welcome" &&
					app.comms &&
					typeof message.peerId === "string"
				) {
					app.comms.handleWelcome({
						peerId: message.peerId,
						iceServers: message.iceServers ?? [],
						peers: message.peers ?? [],
					});
					return;
				}
				if (message.type === "comms_peers" && app.comms) {
					app.comms.handlePeers(message.peers ?? []);
					return;
				}
				if (message.type === "comms_policy" && app.comms) {
					app.comms.handlePolicy(
						Array.isArray(message.allowedPeers) ? message.allowedPeers : [],
						Array.isArray(message.sendPeers) ? message.sendPeers : undefined,
					);
					return;
				}
				if (
					message.type === "comms_signal" &&
					app.comms &&
					typeof message.from === "string"
				) {
					app.comms.handleSignal(message.from, message.signal);
					return;
				}
				if (
					message.type === "comms_audio" &&
					app.comms &&
					typeof message.from === "string"
				) {
					app.comms.handleAudio(message.from, {
						codec: message.codec,
						sampleRate: message.sampleRate,
						data: message.data,
					});
					return;
				}
				if (
					(message.type === "welcome" || message.type === "event") &&
					message.view?.tableId === app.current.state.tableId
				) {
					app.reconnectAttempt = 0;
					if (JSON.stringify(app.current.state) !== JSON.stringify(message.view)) {
						app.boardFadeAllowed = message.type === "event";
						app.current.state = message.view;
						syncIncomingText(message.view.text);
						renderJoinedView();
					}
				}
			} catch {
				// Ignore a malformed frame; the next event resyncs.
			}
		};
		ws.onclose = (event) => {
			if (app.socket !== ws) return;
			app.socket = null;
			app.socketReady = false;
			if (app.pendingCommandId !== null) {
				app.pendingCommandId = null;
				app.mutating = false;
			}
			app.pendingNightCardSendId = null;
			app.pendingDistributeId = null;
			app.pendingPlayerNightReplyId = null;
			for (const cardIds of app.pendingPlayerNightOpen.values()) {
				for (const cardId of cardIds) {
					app.playerNightOpenRequested.delete(cardId);
				}
			}
			app.pendingPlayerNightOpen = new Map();
			if (!app.current || app.current.state.tableId !== tableId) return;
			if (event.code === 4401) {
				const leaving = app.current;
				app.current = null;
				app.reconnectImmediately = null;
				stopComms();
				renderJoinScreen(leaving.state, readStored(tableId), null);
				return;
			}
			if (navigator.onLine === false) {
				window.addEventListener(
					"online",
					() => {
						if (
							app.current?.state.tableId === tableId &&
							(!app.socket || app.socket.readyState !== WebSocket.OPEN)
						) {
							app.reconnectAttempt = 0;
							connect(pickCandidate());
						}
					},
					{ once: true },
				);
				return;
			}
			const delay =
				Math.min(5000, 250 * 2 ** Math.min(app.reconnectAttempt, 5)) +
				Math.random() * 250;
			app.reconnectAttempt += 1;
			app.reconnectTimer = window.setTimeout(() => {
				app.reconnectTimer = null;
				if (app.current?.state.tableId === tableId) connect(pickCandidate());
			}, delay);
		};
	};
	app.reconnectImmediately = () => {
		closeSocket();
		if (!app.current || app.current.state.tableId !== tableId) return;
		connect(pickCandidate());
	};
	connect();
}
