import { describe, expect, it } from "vitest";
import { createConversations } from "../packages/host/src/conversations.js";
import { createTable } from "../packages/host/src/index.js";

type ConversationView = {
	id: string;
	members: Array<{ name: string; role: string; seatNumber: number | null }>;
	current: boolean;
	listening?: boolean;
};

type RequestView = {
	id: string;
	direction: "incoming" | "outgoing";
	name: string;
	kind?: "chat" | "grimoire";
};

describe("conversation visibility and listening", () => {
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
		const sora = table.join({ name: "Sora", role: "spectator" });
		if (!rae.ok || !ines.ok || !teo.ok || !bram.ok || !sora.ok) {
			throw new Error("join failed");
		}
		expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
		expect(table.claimSeat(teo.token, 2)).toMatchObject({ ok: true });
		expect(table.claimSeat(bram.token, 3)).toMatchObject({ ok: true });
		const conversations = createConversations({
			getTable: () => table,
			peerInfo: new Map(),
			signalingHub: { setPolicy: () => {} } as never,
			broadcast: () => {},
		});
		for (const participant of [rae, ines, teo, bram, sora]) {
			conversations.rememberParticipant(participant.participant);
		}
		const sessionOf = (token: string) => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			return session;
		};
		const seatIdOf = (token: string) => sessionOf(token).seatId;
		const viewsFor = (token: string) => conversations.chatViewFor(sessionOf(token));
		const conversationsFor = (token: string): ConversationView[] =>
			viewsFor(token).conversations as unknown as ConversationView[];
		const requestsFor = (token: string): RequestView[] =>
			viewsFor(token).requests as unknown as RequestView[];
		const startChat = (
			fromToken: string,
			toName: string,
			acceptToken: string,
		) => {
			expect(
				conversations.handleChatMessage(seatIdOf(fromToken), {
					action: "request",
					toName,
				}),
			).toBe(true);
			const request = requestsFor(acceptToken).find(
				(candidate) => candidate.direction === "incoming",
			);
			if (!request) throw new Error("request missing");
			expect(
				conversations.handleChatMessage(seatIdOf(acceptToken), {
					action: "accept",
					requestId: request.id,
				}),
			).toBe(true);
		};
		return {
			conversations,
			seatIdOf,
			conversationsFor,
			startChat,
			rae,
			ines,
			teo,
			bram,
			sora,
		};
	}

	it("lists a storyteller chat to spectators but never to players outside it", () => {
		const { conversationsFor, startChat, rae, ines, bram, sora } = setup();
		startChat(ines.token, "Rae", rae.token);

		const spectatorView = conversationsFor(sora.token);
		expect(spectatorView).toHaveLength(1);
		expect(
			spectatorView[0]?.members.map((member) => member.name).sort(),
		).toEqual(["Ines", "Rae"]);
		expect(spectatorView[0]?.members).not.toContainEqual(
			expect.objectContaining({ name: "Sora" }),
		);
		expect(spectatorView[0]?.current).toBe(false);
		expect(spectatorView[0]?.listening).toBeUndefined();
		expect(conversationsFor(bram.token)).toEqual([]);
		expect(conversationsFor(ines.token)).toHaveLength(1);
		expect(conversationsFor(rae.token)).toHaveLength(1);
	});

	it("lets a spectator listen to a storyteller chat without joining it", () => {
		const { conversations, seatIdOf, conversationsFor, startChat, rae, ines, sora } =
			setup();
		startChat(ines.token, "Rae", rae.token);
		const chat = conversationsFor(sora.token)[0];
		if (!chat) throw new Error("chat missing");
		expect(
			conversations.handleChatMessage(seatIdOf(sora.token), {
				action: "listen",
				conversationId: chat.id,
			}),
		).toBe(true);
		const listening = conversationsFor(sora.token);
		expect(listening).toHaveLength(1);
		expect(listening[0]?.listening).toBe(true);
		expect(listening[0]?.current).toBe(false);
		expect(
			listening[0]?.members.map((member) => member.name).sort(),
		).toEqual(["Ines", "Rae"]);
	});

	it("keeps a spectator listening after a storyteller joins and never lists or counts the spectator", () => {
		const {
			conversations,
			seatIdOf,
			conversationsFor,
			startChat,
			rae,
			ines,
			teo,
			bram,
			sora,
		} = setup();
		startChat(ines.token, "Teo", teo.token);
		expect(conversationsFor(bram.token)).toHaveLength(1);
		const conversation = conversationsFor(sora.token)[0];
		if (!conversation) throw new Error("conversation missing");
		expect(
			conversations.handleChatMessage(seatIdOf(sora.token), {
				action: "listen",
				conversationId: conversation.id,
			}),
		).toBe(true);
		expect(conversationsFor(sora.token)[0]?.listening).toBe(true);

		expect(
			conversations.handleChatMessage(seatIdOf(rae.token), {
				action: "join",
				conversationId: conversation.id,
			}),
		).toBe(true);

		const stillListening = conversationsFor(sora.token);
		expect(stillListening).toHaveLength(1);
		expect(stillListening[0]?.listening).toBe(true);
		const members = stillListening[0]?.members.map((member) => member.name) ?? [];
		expect(members.sort()).toEqual(["Ines", "Rae", "Teo"]);
		expect(members).not.toContain("Sora");
		for (const token of [ines.token, teo.token, rae.token]) {
			const memberNames = (
				conversationsFor(token)[0]?.members.map((member) => member.name) ?? []
			).sort();
			expect(memberNames).toEqual(["Ines", "Rae", "Teo"]);
			expect(memberNames).not.toContain("Sora");
		}
		expect(conversationsFor(bram.token)).toEqual([]);
	});
});
