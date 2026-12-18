import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import {
	type CharacterToken,
	type CharacterType,
	type FullTableState,
	type ProjectedTableView,
	projectTableView,
	type SeatAssignment,
} from "@clockingham/palace-engine";

export const packageName = "@clockingham/palace-host";

export type TokenRole = "storyteller" | "player" | "spectator";

export type TokenPayload = {
	tableId: string;
	seatId: string;
	role: TokenRole;
};

const roles: readonly TokenRole[] = ["storyteller", "player", "spectator"];

function isRole(value: unknown): value is TokenRole {
	return typeof value === "string" && roles.includes(value as TokenRole);
}

export function createSigningKey(): Buffer {
	return randomBytes(32);
}

function sign(encodedPayload: string, signingKey: Buffer): string {
	return createHmac("sha256", signingKey)
		.update(encodedPayload)
		.digest("base64url");
}

export function issueToken(
	payload: TokenPayload,
	signingKey: Buffer,
): string {
	const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
		"base64url",
	);
	return `${encodedPayload}.${sign(encodedPayload, signingKey)}`;
}

export function verifyToken(
	token: string,
	signingKey: Buffer,
	expectedTableId?: string,
): TokenPayload | null {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const [encodedPayload, signature] = parts;
	if (
		!/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
		!/^[A-Za-z0-9_-]+$/.test(signature)
	) {
		return null;
	}
	try {
		const expected = sign(encodedPayload, signingKey);
		const provided = Buffer.from(signature, "base64url");
		const expectedBytes = Buffer.from(expected, "base64url");
		if (
			provided.length !== expectedBytes.length ||
			!timingSafeEqual(provided, expectedBytes)
		) {
			return null;
		}
		const parsed: unknown = JSON.parse(
			Buffer.from(encodedPayload, "base64url").toString("utf8"),
		);
		if (typeof parsed !== "object" || parsed === null) return null;
		const { tableId, seatId, role } = parsed as Record<string, unknown>;
		if (
			typeof tableId !== "string" ||
			typeof seatId !== "string" ||
			!isRole(role)
		) {
			return null;
		}
		if (expectedTableId !== undefined && tableId !== expectedTableId) {
			return null;
		}
		return { tableId, seatId, role };
	} catch {
		return null;
	}
}

export type Participant = {
	seatId: string;
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
};

export type PublicParticipant = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
};

export type PublicTableState = {
	tableId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	participants: PublicParticipant[];
};

export type JoinOptions = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	hostToken?: string;
};

export type JoinResult =
	| { ok: true; token: string; participant: Participant }
	| {
			ok: false;
			code: "INVALID_NAME" | "NAME_TAKEN" | "FORBIDDEN" | "INVALID_ROLE";
			message: string;
	  };

export type Session = Participant & { tableId: string };

export type TableOptions = {
	name?: string;
	scriptName?: string;
	seatCount?: number;
	seed?: string | number;
};

export const DEFAULT_SEAT_COUNT = 12;
export const MIN_SEATS = 5;
export const MAX_SEATS = 20;

type SeatError = {
	ok: false;
	code:
		| "UNAUTHORIZED"
		| "FORBIDDEN"
		| "INVALID_SEAT"
		| "SEAT_TAKEN"
		| "MIN_SEATS"
		| "MAX_SEATS"
		| "INVALID_CHARACTER";
	message: string;
};

export type ClaimSeatResult =
	| { ok: true; participant: Participant }
	| SeatError;

export type SeatActionResult =
	| { ok: true; participant?: Participant; seatCount?: number }
	| SeatError;

export type AssignCharacterResult = { ok: true } | SeatError;

export type Table = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	hostToken: string;
	join: (options: JoinOptions) => JoinResult;
	claimSeat: (token: string, seatNumber: number) => ClaimSeatResult;
	addSeat: (token: string) => SeatActionResult;
	removeSeat: (token: string, seatNumber?: number) => SeatActionResult;
	assignCharacter: (
		token: string,
		seatNumber: number,
		officialToken: CharacterToken | null,
		shownToken?: CharacterToken | null,
	) => AssignCharacterResult;
	verifySession: (token: string) => Session | null;
	viewFor: (token: string) => ProjectedTableView | null;
	publicState: () => PublicTableState;
};

const characterTypes: readonly CharacterType[] = [
	"innocent",
	"stranger",
	"henchman",
	"boss-monster",
];

function isCharacterToken(value: unknown): value is CharacterToken {
	if (typeof value !== "object" || value === null) return false;
	const token = value as Record<string, unknown>;
	return (
		typeof token.id === "string" &&
		token.id.trim().length > 0 &&
		typeof token.name === "string" &&
		token.name.trim().length > 0 &&
		typeof token.type === "string" &&
		characterTypes.includes(token.type as CharacterType)
	);
}

function sameSecret(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export function createTable(options: TableOptions = {}): Table {
	const seed = options.seed === undefined ? null : String(options.seed);
	let seedCounter = 0;
	const bytes = (size: number): Buffer => {
		if (seed === null) return randomBytes(size);
		const digest = createHash("sha256")
			.update(`${seed}:${seedCounter}`)
			.digest();
		seedCounter += 1;
		return digest.subarray(0, size);
	};
	const tableId = bytes(9).toString("base64url");
	const gameId = bytes(9).toString("base64url");
	const signingKey = bytes(32);
	const hostToken = bytes(24).toString("base64url");
	const name = options.name ?? "Clockingham Palace";
	const scriptName = options.scriptName ?? "Issues Arising";
	let seatCount = options.seatCount ?? DEFAULT_SEAT_COUNT;
	if (
		!Number.isInteger(seatCount) ||
		seatCount < MIN_SEATS ||
		seatCount > MAX_SEATS
	) {
		throw new RangeError(
			`seatCount must be an integer from ${MIN_SEATS} to ${MAX_SEATS}`,
		);
	}
	const participants: Participant[] = [];
	let seatTokens = new Map<number, SeatAssignment>();

	const findParticipant = (seatId: string, role: TokenRole) =>
		participants.find((p) => p.seatId === seatId && p.role === role);

	const verifySession = (token: string): Session | null => {
		if (typeof token !== "string" || !token) return null;
		const payload = verifyToken(token, signingKey, tableId);
		if (!payload) return null;
		const participant = findParticipant(payload.seatId, payload.role);
		if (!participant) return null;
		return { ...participant, tableId };
	};

	const authorize = (token: string, role?: TokenRole) => {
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
		const participant = participants.find(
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

	return {
		tableId,
		gameId,
		name,
		scriptName,
		hostToken,
		join(joinOptions) {
			const trimmedName = joinOptions.name.trim();
			if (!trimmedName) {
				return {
					ok: false,
					code: "INVALID_NAME",
					message: "Enter a display name.",
				};
			}
			if (!isRole(joinOptions.role)) {
				return {
					ok: false,
					code: "INVALID_ROLE",
					message: "Unknown role.",
				};
			}
			if (joinOptions.role === "storyteller") {
				if (
					typeof joinOptions.hostToken !== "string" ||
					!sameSecret(joinOptions.hostToken, hostToken)
				) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "Only the host can join as storyteller.",
					};
				}
			}
			const lowered = trimmedName.toLowerCase();
			if (participants.some((p) => p.name.toLowerCase() === lowered)) {
				return {
					ok: false,
					code: "NAME_TAKEN",
					message: `${trimmedName} is already at this table. Pick another name.`,
				};
			}
			const pronouns = joinOptions.pronouns?.trim() || undefined;
			const participant: Participant = {
				seatId: bytes(12).toString("base64url"),
				name: trimmedName,
				...(pronouns ? { pronouns } : {}),
				role: joinOptions.role,
				seatNumber: null,
			};
			participants.push(participant);
			const token = issueToken(
				{ tableId, seatId: participant.seatId, role: participant.role },
				signingKey,
			);
			return { ok: true, token, participant };
		},
		claimSeat(token, seatNumber) {
			const auth = authorize(token, "player");
			if (!auth.ok) return auth;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			const taken = participants.some(
				(p) =>
					p.role === "player" &&
					p.seatNumber === seatNumber &&
					p.seatId !== auth.participant.seatId,
			);
			if (taken) {
				return {
					ok: false,
					code: "SEAT_TAKEN",
					message: "Someone already took that seat.",
				};
			}
			auth.participant.seatNumber = seatNumber;
			return { ok: true, participant: auth.participant };
		},
		addSeat(token) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			if (seatCount >= MAX_SEATS) {
				return {
					ok: false,
					code: "MAX_SEATS",
					message: `A table can have at most ${MAX_SEATS} seats.`,
				};
			}
			seatCount += 1;
			return { ok: true, seatCount };
		},
		removeSeat(token, seatNumber) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			if (seatCount <= MIN_SEATS) {
				return {
					ok: false,
					code: "MIN_SEATS",
					message: `A table needs at least ${MIN_SEATS} seats.`,
				};
			}
			const target = seatNumber ?? seatCount;
			if (
				!Number.isInteger(target) ||
				target < 1 ||
				target > seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			for (const participant of participants) {
				if (participant.seatNumber === target) {
					participant.seatNumber = null;
				} else if (
					participant.seatNumber !== null &&
					participant.seatNumber > target
				) {
					participant.seatNumber -= 1;
				}
			}
			seatCount -= 1;
			const nextTokens = new Map<number, SeatAssignment>();
			for (const [number, assignment] of seatTokens) {
				if (number === target) continue;
				nextTokens.set(number > target ? number - 1 : number, assignment);
			}
			seatTokens = nextTokens;
			return { ok: true, seatCount };
		},
		assignCharacter(token, seatNumber, officialToken, shownToken) {
			const auth = authorize(token, "storyteller");
			if (!auth.ok) return auth;
			if (
				!Number.isInteger(seatNumber) ||
				seatNumber < 1 ||
				seatNumber > seatCount
			) {
				return {
					ok: false,
					code: "INVALID_SEAT",
					message: "That seat does not exist.",
				};
			}
			if (officialToken === null) {
				seatTokens.delete(seatNumber);
				return { ok: true };
			}
			if (!isCharacterToken(officialToken)) {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			if (
				shownToken !== undefined &&
				shownToken !== null &&
				!isCharacterToken(shownToken)
			) {
				return {
					ok: false,
					code: "INVALID_CHARACTER",
					message: "That character token is not valid.",
				};
			}
			const official: CharacterToken = {
				id: officialToken.id,
				name: officialToken.name,
				type: officialToken.type,
			};
			const shown: CharacterToken | undefined = shownToken
				? { id: shownToken.id, name: shownToken.name, type: shownToken.type }
				: undefined;
			seatTokens.set(
				seatNumber,
				shown
					? { officialToken: official, shownToken: shown }
					: { officialToken: official },
			);
			return { ok: true };
		},
		verifySession,
		viewFor(token) {
			const session = verifySession(token);
			if (!session) return null;
			const state: FullTableState = {
				tableId,
				gameId,
				name,
				scriptName,
				seatCount,
				participants,
				seatTokens,
			};
			return projectTableView(state, {
				role: session.role,
				seatId: session.seatId,
				seatNumber: session.seatNumber,
			});
		},
		publicState() {
			return {
				tableId,
				name,
				scriptName,
				storytellerName:
					participants.find((p) => p.role === "storyteller")?.name ?? null,
				seatCount,
				participants: participants.map((p) => ({
					name: p.name,
					...(p.pronouns ? { pronouns: p.pronouns } : {}),
					role: p.role,
					seatNumber: p.seatNumber,
				})),
			};
		},
	};
}
