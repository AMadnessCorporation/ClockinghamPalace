import { describe, expect, it } from "vitest";
import {
	createSigningKey,
	issueToken,
	type TokenRole,
	verifyToken,
} from "../packages/host/src/auth.js";
import { createTable } from "../packages/host/src/index.js";

describe("M0.3 token issue and verify", () => {
	it("issues and verifies tokens bound to (tableId, seatId, role) for each role", () => {
		const key = createSigningKey();
		const roles: TokenRole[] = ["storyteller", "player"];

		for (const role of roles) {
			const payload = {
				tableId: "table-alpha",
				seatId: `${role}-seat-1`,
				role,
			};
			const token = issueToken(payload, key);
			expect(typeof token).toBe("string");
			expect(token.length).toBeGreaterThan(20);

			const verified = verifyToken(token, key, "table-alpha");
			expect(verified).toEqual(payload);
		}
	});

	it("rejects tokens signed with a different table key or mismatched tableId", () => {
		const keyA = createSigningKey();
		const keyB = createSigningKey();
		expect(keyA.equals(keyB)).toBe(false);

		const token = issueToken(
			{ tableId: "table-a", seatId: "seat-1", role: "player" },
			keyA,
		);

		expect(verifyToken(token, keyB)).toBeNull();
		expect(verifyToken(token, keyA, "table-b")).toBeNull();
		expect(verifyToken(token, keyA, "table-a")).toEqual({
			tableId: "table-a",
			seatId: "seat-1",
			role: "player",
		});
	});

	it("rejects tampered or malformed tokens without throwing", () => {
		const key = createSigningKey();
		const token = issueToken(
			{ tableId: "table-a", seatId: "seat-1", role: "player" },
			key,
		);

		const [encodedPayload, signature] = token.split(".");
		expect(encodedPayload).toBeTruthy();
		expect(signature).toBeTruthy();

		// Escalate role in payload while keeping original signature
		const forgedPayload = Buffer.from(
			JSON.stringify({
				tableId: "table-a",
				seatId: "seat-1",
				role: "storyteller",
			}),
		).toString("base64url");
		expect(verifyToken(`${forgedPayload}.${signature}`, key)).toBeNull();

		// Flip a character in the signature
		const flippedSig =
			(signature[0] === "A" ? "B" : "A") + signature.slice(1);
		expect(verifyToken(`${encodedPayload}.${flippedSig}`, key)).toBeNull();

		for (const bad of ["", "not-a-token", "a.b.c", "!!!.???", "."]) {
			expect(verifyToken(bad, key)).toBeNull();
		}
	});
});

describe("M0.3 table creation, unique names, and sessions", () => {
	it("creates isolated tables with unique ids and signing keys", () => {
		const tableA = createTable({ name: "Thornfield" });
		const tableB = createTable({ name: "Thornfield" });

		expect(tableA.tableId).toBeTruthy();
		expect(tableB.tableId).toBeTruthy();
		expect(tableA.tableId).not.toBe(tableB.tableId);

		const joined = tableA.join({ name: "Ada", role: "player" });
		expect(joined.ok).toBe(true);
		if (!joined.ok) return;

		expect(tableA.verifySession(joined.token)).toMatchObject({
			tableId: tableA.tableId,
			name: "Ada",
			role: "player",
		});
		expect(tableB.verifySession(joined.token)).toBeNull();
	});

	it("enforces case-insensitive unique display names and storyteller authorization", () => {
		const table = createTable({ name: "Thornfield" });

		const empty = table.join({ name: "   ", role: "player" });
		expect(empty.ok).toBe(false);
		if (!empty.ok) expect(empty.code).toBe("INVALID_NAME");

		const kit = table.join({
			name: "Kit",
			pronouns: "he/him",
			role: "player",
		});
		expect(kit.ok).toBe(true);
		if (!kit.ok) return;
		expect(kit.participant.seatId).toBeTruthy();
		expect(kit.participant.seatNumber).toBeNull();

		const dup = table.join({ name: "  kit ", role: "player" });
		expect(dup.ok).toBe(false);
		if (!dup.ok) expect(dup.code).toBe("NAME_TAKEN");

		const unauthSt = table.join({ name: "Rae", role: "storyteller" });
		expect(unauthSt.ok).toBe(false);
		if (!unauthSt.ok) expect(unauthSt.code).toBe("FORBIDDEN");

		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		expect(st.ok).toBe(true);
		if (!st.ok) return;
		expect(st.participant.role).toBe("storyteller");
		expect(st.participant.seatNumber).toBeNull();

		// Nobody chooses to be a spectator: only storyteller and player joins exist.
		const spec = table.join({
			name: "Sora",
			role: "spectator" as unknown as TokenRole,
		});
		expect(spec).toMatchObject({ ok: false, code: "INVALID_ROLE" });

		const unseated = table.join({ name: "Sora", role: "player" });
		expect(unseated.ok).toBe(true);
		if (!unseated.ok) return;
		expect(unseated.participant.role).toBe("player");
		expect(unseated.participant.seatNumber).toBeNull();

		expect(table.verifySession(kit.token)).toMatchObject({
			name: "Kit",
			pronouns: "he/him",
			role: "player",
			seatId: kit.participant.seatId,
			seatNumber: null,
		});
		expect(table.verifySession(st.token)).toMatchObject({
			name: "Rae",
			role: "storyteller",
			seatId: st.participant.seatId,
		});
		expect(table.verifySession(unseated.token)).toMatchObject({
			name: "Sora",
			role: "player",
			seatId: unseated.participant.seatId,
			seatNumber: null,
		});

		const pub = table.publicState();
		const serialized = JSON.stringify(pub);
		expect(serialized).not.toContain(kit.token);
		expect(serialized).not.toContain(st.token);
		expect(serialized).not.toContain(unseated.token);
		expect(serialized).not.toContain(kit.participant.seatId);
		expect(serialized).not.toContain(st.participant.seatId);
		expect(serialized).not.toContain(unseated.participant.seatId);
		expect(serialized).not.toContain(table.hostToken);
		expect(pub.storytellerName).toBe("Rae");
		expect(pub.seatCount).toBe(12);
	});
});
