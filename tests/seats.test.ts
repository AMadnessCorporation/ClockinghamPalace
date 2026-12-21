import { describe, expect, it } from "vitest";
import { createTable } from "../packages/host/src/index.js";

describe("M0.4 seats: claiming, moving, and storyteller add/remove", () => {
	it("defaults to 12 seats, accepts 5 to 20, and rejects out-of-range seat counts", () => {
		const defaultTable = createTable({ name: "Thornfield" });
		expect(defaultTable.publicState().seatCount).toBe(12);

		for (const count of [5, 7, 12, 20]) {
			const t = createTable({ name: "Thornfield", seatCount: count });
			expect(t.publicState().seatCount).toBe(count);
		}

		for (const bad of [0, 4, 21, 7.5, -1]) {
			expect(() =>
				createTable({ name: "Thornfield", seatCount: bad }),
			).toThrow();
		}
	});

	it("lets players claim an empty seat, move to another empty seat, and rejects contention", () => {
		const table = createTable({ name: "Thornfield", seatCount: 7 });

		const ines = table.join({
			name: "Ines",
			pronouns: "she/her",
			role: "player",
		});
		const teo = table.join({
			name: "Teo",
			pronouns: "he/him",
			role: "player",
		});
		expect(ines.ok).toBe(true);
		expect(teo.ok).toBe(true);
		if (!ines.ok || !teo.ok) return;

		// New joiners start unseated
		expect(ines.participant.seatNumber).toBeNull();
		expect(teo.participant.seatNumber).toBeNull();

		// Ines claims seat 3
		const claim1 = table.claimSeat(ines.token, 3);
		expect(claim1.ok).toBe(true);
		if (!claim1.ok) return;
		expect(claim1.participant.seatNumber).toBe(3);
		expect(table.verifySession(ines.token)?.seatNumber).toBe(3);

		// First click wins: Teo cannot claim seat 3
		const contention = table.claimSeat(teo.token, 3);
		expect(contention.ok).toBe(false);
		if (!contention.ok) expect(contention.code).toBe("SEAT_TAKEN");
		expect(table.verifySession(teo.token)?.seatNumber).toBeNull();

		// Ines moves to seat 6; seat 3 becomes free for Teo
		const move = table.claimSeat(ines.token, 6);
		expect(move.ok).toBe(true);
		if (!move.ok) return;
		expect(move.participant.seatNumber).toBe(6);

		const teoClaim = table.claimSeat(teo.token, 3);
		expect(teoClaim.ok).toBe(true);
		if (!teoClaim.ok) return;
		expect(teoClaim.participant.seatNumber).toBe(3);

		// Claiming the seat you already hold is a safe no-op
		const same = table.claimSeat(ines.token, 6);
		expect(same.ok).toBe(true);
		if (!same.ok) return;
		expect(same.participant.seatNumber).toBe(6);

		// Out-of-range seat numbers fail cleanly
		for (const badSeat of [0, 8, -2, 2.5]) {
			const bad = table.claimSeat(ines.token, badSeat);
			expect(bad.ok).toBe(false);
			if (!bad.ok) expect(bad.code).toBe("INVALID_SEAT");
		}
	});

	it("blocks storytellers and invalid tokens from claiming seats, and lets an unseated spectator claim an open seat", () => {
		const table = createTable({ name: "Thornfield", seatCount: 7 });
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const spec = table.join({ name: "Sora", role: "player" });
		expect(st.ok).toBe(true);
		expect(spec.ok).toBe(true);
		if (!st.ok || !spec.ok) return;

		// Before claiming a seat the person is a spectator to everyone.
		expect(
			table
				.viewFor(st.token)
				?.participants.find((participant) => participant.name === "Sora"),
		).toMatchObject({ role: "spectator", seatNumber: null });
		expect(
			table.publicState().participants.some((p) => p.name === "Sora"),
		).toBe(false);

		const stClaim = table.claimSeat(st.token, 1);
		expect(stClaim.ok).toBe(false);
		if (!stClaim.ok) expect(stClaim.code).toBe("FORBIDDEN");

		const badToken = table.claimSeat("not-a-valid-token", 1);
		expect(badToken.ok).toBe(false);
		if (!badToken.ok) expect(badToken.code).toBe("UNAUTHORIZED");

		// Claiming an open seat makes the spectator a player, heard and seated.
		const specClaim = table.claimSeat(spec.token, 1);
		expect(specClaim).toMatchObject({
			ok: true,
			participant: { name: "Sora", role: "player", seatNumber: 1 },
		});
		expect(table.verifySession(spec.token)).toMatchObject({
			role: "player",
			seatNumber: 1,
		});
		expect(
			table
				.viewFor(st.token)
				?.participants.find((participant) => participant.name === "Sora"),
		).toMatchObject({ role: "player", seatNumber: 1 });
		expect(
			table.publicState().participants.find((p) => p.name === "Sora"),
		).toMatchObject({ role: "player", seatNumber: 1 });
		expect(
			table.command(spec.token, {
				type: "nomination.hand",
				payload: { raised: true },
			}),
		).toMatchObject({ ok: true });
	});

	it("makes a player a spectator again when they leave their seat, with spectator rules applying", () => {
		const table = createTable({ name: "Thornfield", seatCount: 7 });
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const ines = table.join({ name: "Ines", role: "player" });
		expect(st.ok && ines.ok).toBe(true);
		if (!st.ok || !ines.ok) return;
		expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
		expect(
			table.command(ines.token, {
				type: "nomination.hand",
				payload: { raised: true },
			}),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(ines.token, { channel: "public", text: "hello" }),
		).toEqual({ ok: true });
		expect(
			table.command(st.token, {
				type: "phase.set",
				payload: { phase: "night" },
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: ["Ines"],
					message: [{ kind: "text", text: "A night card" }],
				},
			}),
		).toMatchObject({ ok: true });
		const cardId = table.viewFor(st.token)?.nightCards?.[0]?.id;
		expect(cardId).toBeTruthy();
		if (!cardId) return;

		expect(
			table.command(st.token, {
				type: "seat.unseat",
				payload: { seatNumber: 1 },
			}),
		).toMatchObject({ ok: true });

		expect(table.verifySession(ines.token)?.seatNumber).toBeNull();
		expect(
			table
				.viewFor(st.token)
				?.participants.find((participant) => participant.name === "Ines"),
		).toMatchObject({ role: "spectator", seatNumber: null });
		expect(
			table.publicState().participants.some((p) => p.name === "Ines"),
		).toBe(false);

		// Spectator rules apply again: no hand raising or Public chat, read/write
		// Spectators chat, and the seat can be claimed again.
		expect(
			table.command(ines.token, {
				type: "nomination.hand",
				payload: { raised: true },
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(ines.token, { channel: "public", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(ines.token, { channel: "spectators", text: "hello" }),
		).toEqual({ ok: true });
		expect(
			table.command(ines.token, {
				type: "night-card.open",
				payload: { cardIds: [cardId] },
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.command(ines.token, {
				type: "night-card.reply",
				payload: {
					cardId,
					message: [{ kind: "icon", icon: "got-it" }],
				},
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(table.claimSeat(ines.token, 2)).toMatchObject({
			ok: true,
			participant: { role: "player", seatNumber: 2 },
		});
	});

	it("lets storytellers add and remove seats within 5 to 20, shifting seated players down", () => {
		const table = createTable({ name: "Thornfield", seatCount: 6 });
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const juno = table.join({ name: "Juno", role: "player" });
		const bram = table.join({ name: "Bram", role: "player" });
		const spec = table.join({ name: "Tal", role: "player" });
		expect(st.ok && juno.ok && bram.ok && spec.ok).toBe(true);
		if (!st.ok || !juno.ok || !bram.ok || !spec.ok) return;

		// Non-storytellers and invalid tokens cannot add/remove seats
		expect(table.addSeat(juno.token)).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		expect(table.removeSeat(juno.token)).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		expect(table.addSeat(spec.token)).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		expect(table.addSeat("bad-token")).toMatchObject({
			ok: false,
			code: "UNAUTHORIZED",
		});

		// Juno sits in seat 6, Bram sits in seat 5
		expect(table.claimSeat(juno.token, 6).ok).toBe(true);
		expect(table.claimSeat(bram.token, 5).ok).toBe(true);

		// Seats 1-4 are empty; removing takes the highest empty seat (4) and
		// shifts Bram from 5 to 4 and Juno from 6 to 5.
		const removed = table.removeSeat(st.token);
		expect(removed.ok).toBe(true);
		expect(table.publicState().seatCount).toBe(5);
		expect(table.verifySession(bram.token)?.seatNumber).toBe(4);
		expect(table.verifySession(juno.token)?.seatNumber).toBe(5);

		// Cannot go below 5 seats
		const tooFew = table.removeSeat(st.token);
		expect(tooFew.ok).toBe(false);
		if (!tooFew.ok) expect(tooFew.code).toBe("MIN_SEATS");
		expect(table.publicState().seatCount).toBe(5);

		// Add seats up to 20
		for (let expected = 6; expected <= 20; expected += 1) {
			const added = table.addSeat(st.token);
			expect(added.ok).toBe(true);
			expect(table.publicState().seatCount).toBe(expected);
		}

		// Cannot go above 20 seats
		const tooMany = table.addSeat(st.token);
		expect(tooMany.ok).toBe(false);
		if (!tooMany.ok) expect(tooMany.code).toBe("MAX_SEATS");
		expect(table.publicState().seatCount).toBe(20);
	});
});
