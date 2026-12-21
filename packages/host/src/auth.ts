import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type TokenRole = "storyteller" | "player";

export type DisplayRole = "storyteller" | "player" | "spectator";

export type TokenPayload = {
	tableId: string;
	seatId: string;
	role: TokenRole;
};

const roles: readonly TokenRole[] = ["storyteller", "player"];

export function isRole(value: unknown): value is TokenRole {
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
