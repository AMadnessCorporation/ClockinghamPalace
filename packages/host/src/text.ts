import type { AuthorizeResult } from "./session.js";
import type { TableState } from "./state.js";
import type {
	Participant,
	SendTextRequest,
	SendTextResult,
	TextMessageKind,
	TextMessageView,
	TextView,
} from "./types.js";
import { displayRole, isSpectator } from "./types.js";

export type TextContext = {
	state: TableState;
	authorize: (token: string) => AuthorizeResult;
	verifySession: (token: string) => import("./types.js").Session | null;
	recordEvent: (
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => void;
};

export function createText(ctx: TextContext) {
	const { state, authorize, verifySession, recordEvent } = ctx;
	const areAdjacent = (left: number, right: number): boolean =>
		Math.abs(left - right) === 1 ||
		(left === 1 && right === state.seatCount) ||
		(right === 1 && left === state.seatCount);

	const recordTextMessage = (
		kind: TextMessageKind,
		from: Participant,
		text: string,
		to?: Participant,
	): void => {
		const payload: Record<string, unknown> = {
			kind,
			fromSeatId: from.seatId,
			fromName: from.name,
			fromRole: displayRole(from),
			text,
		};
		if (to) {
			payload.toSeatId = to.seatId;
			payload.toName = to.name;
			payload.toRole = displayRole(to);
		}
		const direct =
			kind === "thread" &&
			Boolean(to) &&
			from.role === "storyteller" &&
			to?.role === "storyteller";
		if (direct) {
			payload.direct = true;
		} else if (kind === "thread" && to) {
			const player = from.role === "player" ? from : to;
			const storyteller = from.role === "storyteller" ? from : to;
			payload.playerSeatId = player.seatId;
			payload.playerName = player.name;
			payload.storytellerSeatId = storyteller.seatId;
			payload.storytellerName = storyteller.name;
		}
		const audience =
			kind === "public"
				? ["all"]
				: kind === "spectators"
					? ["storyteller", "spectator"]
					: direct
						? ["spectator", from.seatId, ...(to ? [to.seatId] : [])]
						: kind === "whisper"
							? ["storyteller", from.seatId, ...(to ? [to.seatId] : [])]
							: [
									"storyteller",
									"spectator",
									from.seatId,
									...(to ? [to.seatId] : []),
								];
		recordEvent("text.message", payload, audience);
	};

	const sendText = (
		token: string,
		request: SendTextRequest,
	): SendTextResult => {
		const auth = authorize(token);
		if (!auth.ok) return auth;
		const participant = auth.participant;
		const spectator = isSpectator(participant);
		const seatedPlayer =
			participant.role === "player" && participant.seatNumber !== null;
		const text = typeof request.text === "string" ? request.text : "";
		if (text.trim().length === 0) {
			return {
				ok: false,
				code: "INVALID_MESSAGE",
				message: "Write a message to send.",
			};
		}
		if (text.length > 300) {
			return {
				ok: false,
				code: "INVALID_MESSAGE",
				message: "That message is too long.",
			};
		}
		if (request.channel === "public") {
			if (spectator) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "Spectators cannot write in Public.",
				};
			}
			recordTextMessage("public", participant, text);
			return { ok: true };
		}
		if (request.channel === "spectators") {
			if (seatedPlayer) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "You cannot see Spectators chat.",
				};
			}
			recordTextMessage("spectators", participant, text);
			return { ok: true };
		}
		const toName = typeof request.to === "string" ? request.to.trim() : "";
		if (!toName) {
			return {
				ok: false,
				code: "INVALID_RECIPIENT",
				message: "Choose someone to message.",
			};
		}
		const lowered = toName.toLowerCase();
		const target = state.participants.find(
			(candidate) => candidate.name.toLowerCase() === lowered,
		);
		if (!target || target.seatId === participant.seatId) {
			return {
				ok: false,
				code: "INVALID_RECIPIENT",
				message: "That person is not at the table.",
			};
		}
		if (participant.role === "player" && target.role === "player") {
			if (
				!seatedPlayer ||
				target.seatNumber === null ||
				!areAdjacent(participant.seatNumber as number, target.seatNumber)
			) {
				return {
					ok: false,
					code: "FORBIDDEN",
					message: "Whispers go only between neighbouring seats.",
				};
			}
			recordTextMessage("whisper", participant, text, target);
			return {
				ok: true,
				envelope: {
					from: participant.name,
					to: target.name,
					senderSeatId: participant.seatId,
					recipientSeatId: target.seatId,
					size: text.length,
				},
			};
		}
		if (
			(seatedPlayer && target.role === "storyteller") ||
			(participant.role === "storyteller" &&
				target.role === "player" &&
				target.seatNumber !== null) ||
			(participant.role === "storyteller" && target.role === "storyteller")
		) {
			recordTextMessage("thread", participant, text, target);
			return { ok: true };
		}
		return {
			ok: false,
			code: "FORBIDDEN",
			message: "You cannot message that person.",
		};
	};

	const textFor = (token: string): TextView | null => {
		const session = verifySession(token);
		if (!session) return null;
		const participant = state.participants.find(
			(p) => p.seatId === session.seatId && p.role === session.role,
		);
		if (!participant) return null;
		const tabs: string[] = ["Public"];
		const spectator = isSpectator(participant);
		const seatedPlayer =
			participant.role === "player" && participant.seatNumber !== null;
		if (seatedPlayer) {
			const seatNumber = participant.seatNumber as number;
			const left = seatNumber === 1 ? state.seatCount : seatNumber - 1;
			const right = seatNumber === state.seatCount ? 1 : seatNumber + 1;
			const adjacent = state.participants
				.filter(
					(p) =>
						p.role === "player" &&
						p.seatId !== participant.seatId &&
						p.seatNumber !== null &&
						(p.seatNumber === left || p.seatNumber === right),
				)
				.sort((a, b) => (a.seatNumber ?? 0) - (b.seatNumber ?? 0));
			for (const neighbour of adjacent) tabs.push(neighbour.name);
			const seen = new Set<string>();
			for (const p of state.participants) {
				if (p.role !== "storyteller" || seen.has(p.name)) continue;
				seen.add(p.name);
				tabs.push(p.name);
			}
			for (const event of state.eventLog) {
				if (
					event.type !== "text.message" ||
					event.payload.kind !== "thread" ||
					event.payload.playerSeatId !== participant.seatId
				) {
					continue;
				}
				const storytellerName = String(event.payload.storytellerName ?? "");
				if (storytellerName && !seen.has(storytellerName)) {
					seen.add(storytellerName);
					tabs.push(storytellerName);
				}
			}
		} else if (participant.role === "storyteller") {
			tabs.push("Whispers", "Spectators");
			const seen = new Set<string>();
			for (const event of state.eventLog) {
				if (
					event.type !== "text.message" ||
					event.payload.kind !== "thread" ||
					event.payload.direct === true
				) {
					continue;
				}
				const playerName = String(event.payload.playerName ?? "");
				if (playerName && !seen.has(playerName)) {
					seen.add(playerName);
					tabs.push(playerName);
				}
			}
			for (const event of state.eventLog) {
				if (
					event.type !== "text.message" ||
					event.payload.kind !== "thread" ||
					event.payload.direct !== true
				) {
					continue;
				}
				if (
					event.payload.fromSeatId !== participant.seatId &&
					event.payload.toSeatId !== participant.seatId
				) {
					continue;
				}
				const otherName = String(
					event.payload.fromSeatId === participant.seatId
						? event.payload.toName
						: event.payload.fromName,
				);
				if (otherName && !seen.has(otherName)) {
					seen.add(otherName);
					tabs.push(otherName);
				}
			}
		} else {
			tabs.push("Whispers", "Spectators");
		}
		const messages: TextMessageView[] = [];
		for (const event of state.eventLog) {
			if (event.type !== "text.message") continue;
			const payload = event.payload;
			const rawKind = payload.kind;
			if (
				rawKind !== "public" &&
				rawKind !== "spectators" &&
				rawKind !== "whisper" &&
				rawKind !== "thread"
			) {
				continue;
			}
			const kind: TextMessageKind = rawKind;
			const from = String(payload.fromName ?? "");
			const to = String(payload.toName ?? "");
			const text = String(payload.text ?? "");
			const base = {
				id: `text-${event.seq}`,
				kind,
				from,
				text,
				timestamp: event.timestamp,
			};
			if (kind === "public") {
				messages.push({ ...base, tab: "Public" });
				continue;
			}
			if (kind === "spectators") {
				if (spectator || participant.role === "storyteller") {
					messages.push({ ...base, tab: "Spectators" });
				}
				continue;
			}
			if (kind === "whisper") {
				if (spectator || participant.role === "storyteller") {
					messages.push({ ...base, tab: "Whispers", to });
				} else if (
					seatedPlayer &&
					(participant.seatId === payload.fromSeatId ||
						participant.seatId === payload.toSeatId)
				) {
					const otherName =
						participant.seatId === payload.fromSeatId ? to : from;
					messages.push({ ...base, tab: otherName, to });
				}
				continue;
			}
			if (payload.direct === true) {
				if (spectator) {
					messages.push({ ...base, tab: "Whispers", to });
				} else if (
					participant.role === "storyteller" &&
					(participant.seatId === payload.fromSeatId ||
						participant.seatId === payload.toSeatId)
				) {
					const otherName =
						participant.seatId === payload.fromSeatId
							? String(payload.toName ?? "")
							: from;
					messages.push({ ...base, tab: otherName, to });
				}
			} else if (participant.role === "storyteller") {
				messages.push({
					...base,
					tab: String(payload.playerName ?? ""),
					to,
				});
			} else if (
				seatedPlayer &&
				participant.seatId === payload.playerSeatId
			) {
				messages.push({
					...base,
					tab: String(payload.storytellerName ?? ""),
					to,
				});
			} else if (spectator) {
				messages.push({ ...base, tab: "Whispers", to });
			}
		}
		return { tabs, messages };
	};

	return { recordTextMessage, sendText, textFor };
}
