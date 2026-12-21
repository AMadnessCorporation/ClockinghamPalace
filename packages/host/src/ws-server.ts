import { createServer } from "node:http";
import { ALLOWED_ROOMS } from "./cli-args.js";
import {
	broadcast,
	registerBlockedPairs,
	tableViewFor,
	updateTokensForClaim,
} from "./cli-runtime.js";
import { type SocketClient, state } from "./cli-state.js";
import { tunnelAddresses } from "./cli-tunnels.js";
import { handler } from "./http-routes.js";
import { displayRole } from "./types.js";
import { upgradeWebSocket } from "./ws.js";

const AUTH_TIMEOUT_MS = 5000;
const socketCounts = new Map<string, number>();

export function createHostServer() {
	const server = createServer((req, res) => {
		handler(req, res).catch(() => {
			if (!res.headersSent) {
				res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
			}
			res.end();
		});
	});

server.on("upgrade", (req, socket, head) => {
	socket.on("error", () => {
		socket.destroy();
	});
	const rawPath = (req.url ?? "/").split("?")[0];
	const match = rawPath.match(/^\/api\/tables\/([^/]+)\/ws$/);
	let tableId: string | null = null;
	if (match) {
		try {
			tableId = decodeURIComponent(match[1]);
		} catch {
			tableId = null;
		}
	}
	if (
		req.method !== "GET" ||
		req.headers.upgrade?.toLowerCase() !== "websocket" ||
		tableId !== state.table.tableId
	) {
		socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
		socket.destroy();
		return;
	}
	const ws = upgradeWebSocket(req, socket, head);
	if (!ws) return;
	state.sockets.add(ws);
	let authed = false;
	let client: SocketClient | null = null;
	let authedSeatId: string | null = null;
	const authTimer = setTimeout(() => {
		if (!authed) ws.close(4401);
	}, AUTH_TIMEOUT_MS);

	let peerId: string | null = null;
	ws.onClose(() => {
		clearTimeout(authTimer);
		state.sockets.delete(ws);
		if (client) state.clients.delete(client);
		if (authedSeatId) {
			const seatId = authedSeatId;
			authedSeatId = null;
			const remaining = (socketCounts.get(seatId) ?? 1) - 1;
			if (remaining <= 0) {
				socketCounts.delete(seatId);
				state.table.setParticipantConnected(seatId, false);
			} else {
				socketCounts.set(seatId, remaining);
			}
		}
		if (peerId) {
			const stalePeerId = peerId;
			peerId = null;
			const removePeer = () => {
				const staleInfo = state.peerInfo.get(stalePeerId);
				state.peerInfo.delete(stalePeerId);
				state.signalingHub.removePeer(stalePeerId);
				if (
					staleInfo &&
					![...state.peerInfo.values()].some(
						(peer) => peer.token === staleInfo.token,
					)
				) {
					const session = state.table.verifySession(staleInfo.token);
					if (session) state.conversations.cleanupChatForSeat(session.seatId);
				}
				state.conversations.applyCommsPolicy();
				broadcast();
			};
			// A tunnel swap drops the WS while peer data channels stay up.
			if (state.tunnelEnabled) {
				setTimeout(removePeer, 30_000);
			} else {
				removePeer();
			}
		}
	});

	ws.onMessage((text) => {
		if (ws.isClosed()) return;
		let message: unknown;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof message !== "object" || message === null) return;
		const record = message as Record<string, unknown>;
		if (!authed) {
			if (
				record.type !== "auth" ||
				typeof record.token !== "string"
			) {
				ws.close(4401);
				return;
			}
			const session = state.table.verifySession(record.token);
			const view = tableViewFor(record.token);
			if (!session || !view) {
				ws.close(4401);
				return;
			}
			state.conversations.rememberParticipant(session);
			if (ws.isClosed()) return;
			clearTimeout(authTimer);
			authed = true;
			authedSeatId = session.seatId;
			const socketCount = (socketCounts.get(session.seatId) ?? 0) + 1;
			socketCounts.set(session.seatId, socketCount);
			if (socketCount === 1) {
				state.table.setParticipantConnected(session.seatId, true);
			}
			client = { token: record.token, ws };
			state.clients.add(client);
			const tunnels = tunnelAddresses();
			ws.send(
				JSON.stringify({
					type: "welcome",
					role: displayRole(session),
					tableId: state.table.tableId,
					gameId: state.table.gameId,
					seq: state.seq,
					view,
					...(tunnels ? { tunnels } : {}),
				}),
			);
			peerId = state.signalingHub.addPeer((message) => {
				ws.send(JSON.stringify(message));
			});
			if (ws.isClosed()) {
				state.signalingHub.removePeer(peerId);
				peerId = null;
				return;
			}
			state.peerInfo.set(peerId, {
				peerId,
				name: session.name,
				role: displayRole(session),
				room: "square",
				hearSquareQuietly: true,
				muted: false,
				token: record.token,
			});
			registerBlockedPairs(peerId, session.name);
			state.conversations.applyCommsPolicy();
			broadcast(client);
			return;
		}
		if (record.type === "ping") {
			ws.send(JSON.stringify({ type: "pong", serverTime: Date.now() }));
			return;
		}
		if (record.type === "preferences" && peerId) {
			const info = state.peerInfo.get(peerId);
			if (info && typeof record.hearSquareQuietly === "boolean") {
				info.hearSquareQuietly = record.hearSquareQuietly;
				state.conversations.applyCommsPolicy();
			}
			if (info && typeof record.muted === "boolean" && info.muted !== record.muted) {
				info.muted = record.muted;
				broadcast();
			}
			return;
		}
		if (record.type === "command") {
			const clientMessageId =
				typeof record.clientMessageId === "string"
					? record.clientMessageId
					: undefined;
			const payload =
				typeof record.payload === "object" &&
				record.payload !== null &&
				!Array.isArray(record.payload)
					? (record.payload as Record<string, unknown>)
					: {};
			const result = state.table.command(client?.token ?? "", {
				type: typeof record.command === "string" ? record.command : "",
				payload,
				clientMessageId,
			});
			if (!result.ok) {
				ws.send(
					JSON.stringify({
						type: "reject",
						clientMessageId,
						code: result.code,
						message: result.message,
					}),
				);
				return;
			}
			if (result.token && client) {
				const oldToken = client.token;
				updateTokensForClaim(
					oldToken,
					result.token,
					result.participant?.role ?? "player",
				);
			}
			const ack: Record<string, unknown> = {
				type: "ack",
				clientMessageId,
				ok: true,
			};
			if (result.token !== undefined) ack.token = result.token;
			if (result.seatCount !== undefined) ack.seatCount = result.seatCount;
			if (result.participant) {
				const participant = result.participant;
				ack.participant = {
					name: participant.name,
					...(participant.pronouns ? { pronouns: participant.pronouns } : {}),
					role: displayRole(participant),
					seatNumber: participant.seatNumber,
				};
			}
			ws.send(JSON.stringify(ack));
			if (result.participant) state.conversations.rememberParticipant(result.participant);
			if (
				record.command === "phase.set" &&
				payload.phase === "night"
			) {
				state.conversations.clearChatState();
				for (const info of state.peerInfo.values()) info.room = "square";
			}
			if (!result.replayed) {
				if (record.command === "game.new") {
					const frame = JSON.stringify({
						type: "new_game",
						gameId: state.table.gameId,
						packId: state.table.packId,
						manifestHash: state.table.manifestHash,
					});
					for (const connected of state.clients) connected.ws.send(frame);
				}
				if (record.command === "recall.gong") {
					const frame = JSON.stringify({ type: "recall" });
					for (const connected of state.clients) connected.ws.send(frame);
				}
				state.conversations.applyCommsPolicy();
				broadcast();
			}
			return;
		}
		if (record.type === "chat" && peerId && client) {
			const session = state.table.verifySession(client.token);
			if (session) {
				state.conversations.rememberParticipant(session);
				if (state.conversations.handleChatMessage(session.seatId, record)) {
					state.conversations.applyCommsPolicy();
					broadcast();
				}
			}
			return;
		}
		if (record.type === "text" && peerId && client) {
			const session = state.table.verifySession(client.token);
			if (session) {
				state.conversations.rememberParticipant(session);
				const result = state.table.sendText(client.token, {
					channel:
						typeof record.channel === "string" ? record.channel : undefined,
					to: typeof record.to === "string" ? record.to : undefined,
					text: typeof record.text === "string" ? record.text : "",
				});
				if (!result.ok) {
					ws.send(
						JSON.stringify({
							type: "reject",
							code: result.code,
							message: result.message,
						}),
					);
					return;
				}
				if (result.envelope) {
					const frame = JSON.stringify({
						type: "envelope",
						from: result.envelope.from,
						to: result.envelope.to,
						size: result.envelope.size,
					});
					for (const recipient of state.clients) {
						const recipientSession = state.table.verifySession(recipient.token);
						if (!recipientSession) continue;
						if (
							recipientSession.seatId === result.envelope.senderSeatId ||
							recipientSession.seatId === result.envelope.recipientSeatId
						) {
							continue;
						}
						recipient.ws.send(frame);
					}
				}
				broadcast();
			}
			return;
		}
		if (record.type === "set_room" && peerId) {
			const info = state.peerInfo.get(peerId);
			if (
				info &&
				typeof record.room === "string" &&
				ALLOWED_ROOMS.has(record.room)
			) {
				info.room = record.room;
				state.conversations.applyCommsPolicy();
				broadcast();
			}
			return;
		}
		if (
			record.type === "comms_signal" &&
			peerId &&
			typeof record.to === "string"
		) {
			state.signalingHub.relaySignal(peerId, record.to, record.signal);
		}
		if (
			record.type === "comms_audio" &&
			peerId &&
			typeof record.to === "string"
		) {
			state.signalingHub.relayAudio(peerId, record.to, {
				codec: record.codec,
				sampleRate: record.sampleRate,
				data: record.data,
			});
		}
	});
});

	return server;
}
