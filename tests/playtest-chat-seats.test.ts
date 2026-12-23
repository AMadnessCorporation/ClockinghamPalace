import { describe, expect, it } from "vitest";
import { createConversations } from "../packages/host/src/conversations.js";
import { createTable } from "../packages/host/src/index.js";

type Member = { name: string };

describe("PT1 chat and seat rules on the host", () => {
	function setup() {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		const rae = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const ines = table.join({ name: "Ines", role: "player" });
		const teo = table.join({ name: "Teo", role: "player" });
		const bram = table.join({ name: "Bram", role: "player" });
		for (const joined of [rae, ines, teo, bram]) {
			if (!joined.ok) throw new Error("join failed");
		}
		if (!ines.ok || !teo.ok || !bram.ok || !rae.ok) throw new Error("join failed");
		expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
		expect(table.claimSeat(teo.token, 2)).toMatchObject({ ok: true });
		expect(table.claimSeat(bram.token, 3)).toMatchObject({ ok: true });
		const conversations = createConversations({
			getTable: () => table,
			peerInfo: new Map(),
			signalingHub: { setPolicy: () => {} } as never,
			broadcast: () => {},
		});
		for (const joined of [rae, ines, teo, bram]) {
			conversations.rememberParticipant(joined.participant);
		}
		const seatIdOf = (token: string) => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			return session.seatId;
		};
		const request = (fromToken: string, toName: string) =>
			conversations.handleChatMessage(seatIdOf(fromToken), {
				action: "request",
				toName,
			});
		const accept = (token: string, fromName: string) => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			const incoming = conversations
				.chatViewFor(session)
				.requests.find(
					(candidate) =>
						candidate.direction === "incoming" && candidate.name === fromName,
				);
			if (!incoming) throw new Error("request missing");
			return conversations.handleChatMessage(session.seatId, {
				action: "accept",
				requestId: incoming.id,
			});
		};
		const membersFor = (token: string): string[][] => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			return conversations
				.chatViewFor(session)
				.conversations.map((conversation) =>
					(conversation.members as Member[]).map((member) => member.name).sort(),
				)
				.sort((a, b) => a.join(",").localeCompare(b.join(",")));
		};
		const requestsFor = (token: string) => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			return conversations.chatViewFor(session).requests;
		};
		return { table, rae, ines, teo, bram, conversations, request, accept, membersFor, requestsFor };
	}

	it("night ends player conversations and waiting requests, keeps storyteller chats, and refuses new player requests", () => {
		const { table, rae, ines, teo, bram, conversations, request, accept, membersFor, requestsFor } =
			setup();

		expect(request(ines.token, "Teo")).toBe(true);
		expect(accept(teo.token, "Ines")).toBe(true);
		expect(request(bram.token, "Rae")).toBe(true);
		expect(accept(rae.token, "Bram")).toBe(true);
		expect(request(bram.token, "Ines")).toBe(true);
		expect(membersFor(ines.token)).toEqual([["Ines", "Teo"]]);
		expect(membersFor(bram.token)).toEqual([["Bram", "Rae"], ["Ines", "Teo"]]);
		expect(requestsFor(ines.token)).toHaveLength(1);

		expect(
			table.command(rae.token, { type: "phase.set", payload: { phase: "night" } }),
		).toMatchObject({ ok: true });
		conversations.endPlayerChats();

		expect(membersFor(ines.token)).toEqual([]);
		expect(membersFor(teo.token)).toEqual([]);
		expect(membersFor(bram.token)).toEqual([["Bram", "Rae"]]);
		expect(membersFor(rae.token)).toEqual([["Bram", "Rae"]]);
		expect(requestsFor(ines.token)).toEqual([]);

		expect(request(ines.token, "Teo")).toBe(false);
		expect(request(ines.token, "Bram")).toBe(false);
		expect(requestsFor(teo.token)).toEqual([]);
		expect(request(ines.token, "Rae")).toBe(true);
		expect(request(rae.token, "Ines")).toBe(true);
		expect(accept(rae.token, "Ines")).toBe(true);
		expect(membersFor(ines.token)).toEqual([["Ines", "Rae"]]);

		expect(
			table.command(rae.token, { type: "phase.set", payload: { phase: "day" } }),
		).toMatchObject({ ok: true });
		expect(request(ines.token, "Teo")).toBe(true);
	});

	it("a player leaves only their own seat, only before the game starts", () => {
		const { table, rae, ines, teo } = setup();
		const seated = (token: string) =>
			table.verifySession(token)?.seatNumber ?? null;

		const other = table.command(ines.token, {
			type: "seat.leave",
			payload: { seatNumber: 2 },
		});
		expect(other).toMatchObject({ ok: false, code: "NOT_YOUR_SEAT" });
		expect(seated(teo.token)).toBe(2);

		const own = table.command(ines.token, {
			type: "seat.leave",
			payload: { seatNumber: 1 },
		});
		expect(own).toMatchObject({ ok: true });
		expect(seated(ines.token)).toBeNull();

		expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
		expect(
			table.command(rae.token, { type: "phase.set", payload: { phase: "night" } }),
		).toMatchObject({ ok: true });
		const started = table.command(ines.token, {
			type: "seat.leave",
			payload: { seatNumber: 1 },
		});
		expect(started).toMatchObject({ ok: false });
		expect(seated(ines.token)).toBe(1);
		const spectator = table.join({ name: "Sora", role: "player" });
		if (!spectator.ok) throw new Error("join failed");
		expect(
			table.command(spectator.token, {
				type: "seat.leave",
				payload: { seatNumber: 3 },
			}),
		).toMatchObject({ ok: false, code: "NOT_YOUR_SEAT" });
	});
});
