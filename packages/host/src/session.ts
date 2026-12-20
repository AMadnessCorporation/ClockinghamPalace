import { verifyToken } from "./auth.js";
import type { TableState } from "./state.js";
import type { Participant, Session, TokenRole } from "./types.js";

export type AuthorizeResult =
	| { ok: true; participant: Participant }
	| { ok: false; code: "UNAUTHORIZED" | "FORBIDDEN"; message: string };

export function createSessionAuth(state: TableState) {
	const findParticipant = (seatId: string, role: TokenRole) =>
		state.participants.find((p) => p.seatId === seatId && p.role === role);

	const verifySession = (token: string): Session | null => {
		if (typeof token !== "string" || !token) return null;
		const payload = verifyToken(token, state.signingKey, state.tableId);
		if (!payload) return null;
		const participant = findParticipant(payload.seatId, payload.role);
		if (!participant) return null;
		return { ...participant, tableId: state.tableId };
	};

	const authorize = (
		token: string,
		role?: TokenRole,
	): AuthorizeResult => {
		const session = verifySession(token);
		if (!session) {
			return {
				ok: false as const,
				code: "UNAUTHORIZED" as const,
				message: "Join the table first.",
			};
		}
		if (role && session.role !== role) {
			return {
				ok: false as const,
				code: "FORBIDDEN" as const,
				message: "You cannot do that.",
			};
		}
		const participant = state.participants.find(
			(p) => p.seatId === session.seatId && p.role === session.role,
		);
		if (!participant) {
			return {
				ok: false as const,
				code: "UNAUTHORIZED" as const,
				message: "Join the table first.",
			};
		}
		return { ok: true as const, participant };
	};

	return { findParticipant, verifySession, authorize };
}
