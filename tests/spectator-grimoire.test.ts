import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import { createConversations } from "../packages/host/src/conversations.js";
import { createTable } from "../packages/host/src/index.js";

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};

type RequestView = {
	id: string;
	direction: "incoming" | "outgoing";
	name: string;
	kind?: "chat" | "grimoire";
	expiresAt?: number;
};

type AnyView = {
	seats?: Array<{
		seatNumber: number;
		awake?: boolean;
		[key: string]: unknown;
	}>;
	nightCards?: unknown[];
	[key: string]: unknown;
};

afterEach(() => {
	vi.useRealTimers();
});

describe("spectator grimoire requests: engine projection", () => {
	function spectatorState(): FullTableState {
		return {
			tableId: "tbl-grimoire",
			gameId: "game-1",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: [
				{
					seatId: "st-rae",
					name: "Rae",
					role: "storyteller",
					seatNumber: null,
				},
				{
					seatId: "p-ines",
					name: "Ines",
					role: "player",
					seatNumber: 1,
				},
				{
					seatId: "sp-sora",
					name: "Sora",
					role: "spectator",
					seatNumber: null,
				},
				{
					seatId: "sp-tam",
					name: "Tam",
					role: "spectator",
					seatNumber: null,
				},
			],
			seatTokens: new Map([[1, { officialToken: CLAIRVOYANT }]]),
			awakeSeats: new Map([[1, "Rae"]]),
			nightCards: [
				{
					id: "card-1",
					nightNumber: 1,
					recipientPlayerIds: ["p-ines"],
					message: [{ kind: "text", text: "Private info" }],
				},
			],
		};
	}

	it("shows grimoire-only data to an accepted spectator and keeps it from other spectators", () => {
		const state = spectatorState();
		const granted = projectTableView(state, {
			role: "spectator",
			seatId: "sp-sora",
			grimoireAccess: true,
		} as Parameters<typeof projectTableView>[1]) as unknown as AnyView;
		expect(
			granted.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBe(true);
		expect(JSON.stringify(granted)).toContain("Private info");

		const other = projectTableView(state, {
			role: "spectator",
			seatId: "sp-tam",
		}) as unknown as AnyView;
		expect(
			other.seats?.find((seat) => seat.seatNumber === 1)?.awake,
		).toBeUndefined();
		expect(Object.hasOwn(other, "nightCards")).toBe(false);
		expect(JSON.stringify(other)).not.toContain("Private info");
	});
});

describe("spectator grimoire requests: host memory", () => {
	function setup() {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		const rae = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		const ines = table.join({ name: "Ines", role: "player" });
		const sora = table.join({ name: "Sora", role: "spectator" });
		const tam = table.join({ name: "Tam", role: "spectator" });
		expect(rae.ok && ines.ok && sora.ok && tam.ok).toBe(true);
		if (!rae.ok || !ines.ok || !sora.ok || !tam.ok) {
			throw new Error("join failed");
		}
		expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
		const conversations = createConversations({
			getTable: () => table,
			peerInfo: new Map(),
			signalingHub: { setPolicy: () => {} } as never,
			broadcast: () => {},
		});
		for (const participant of [
			rae.participant,
			ines.participant,
			sora.participant,
			tam.participant,
		]) {
			conversations.rememberParticipant(participant);
		}
		const sessionOf = (token: string) => {
			const session = table.verifySession(token);
			if (!session) throw new Error("session missing");
			return session;
		};
		const requestsFor = (token: string): RequestView[] =>
			conversations.chatViewFor(sessionOf(token)).requests as unknown as RequestView[];
		return {
			table,
			conversations,
			rae: {
				seatId: rae.participant.seatId,
				token: rae.token,
				session: sessionOf(rae.token),
			},
			ines: {
				seatId: ines.participant.seatId,
				token: ines.token,
				session: sessionOf(ines.token),
			},
			sora: {
				seatId: sora.participant.seatId,
				token: sora.token,
				session: sessionOf(sora.token),
			},
			tam: {
				seatId: tam.participant.seatId,
				token: tam.token,
				session: sessionOf(tam.token),
			},
			requestsFor,
		};
	}

	it("carries a spectator's request to every storyteller without a countdown, expires nothing, and only storytellers answer it", () => {
		vi.useFakeTimers();
		const {
			table,
			conversations,
			rae,
			ines,
			sora,
			tam,
			requestsFor,
		} = setup();
		try {
			expect(
				conversations.handleChatMessage(ines.seatId, {
					action: "request-grimoire",
				}),
			).toBe(false);
			expect(
				conversations.handleChatMessage(rae.seatId, {
					action: "request-grimoire",
				}),
			).toBe(false);
			expect(
				conversations.handleChatMessage(sora.seatId, {
					action: "request-grimoire",
				}),
			).toBe(true);

			const soraRequests = requestsFor(sora.token);
			expect(soraRequests).toHaveLength(1);
			expect(soraRequests[0]).toMatchObject({
				direction: "outgoing",
				kind: "grimoire",
			});
			expect(soraRequests[0]?.expiresAt).toBeUndefined();
			const raeRequests = requestsFor(rae.token);
			expect(raeRequests).toHaveLength(1);
			expect(raeRequests[0]).toMatchObject({
				direction: "incoming",
				kind: "grimoire",
				name: "Sora",
			});
			expect(raeRequests[0]?.expiresAt).toBeUndefined();
			expect(requestsFor(ines.token)).toEqual([]);
			expect(requestsFor(tam.token)).toEqual([]);

			// It stays until a storyteller answers, well past a chat request's 10 seconds.
			vi.advanceTimersByTime(60_000);
			expect(requestsFor(sora.token)).toHaveLength(1);
			expect(requestsFor(rae.token)).toHaveLength(1);

			const requestId = raeRequests[0]?.id ?? "";
			expect(
				conversations.handleChatMessage(ines.seatId, {
					action: "accept",
					requestId,
				}),
			).toBe(false);
			expect(
				conversations.handleChatMessage(tam.seatId, {
					action: "decline",
					requestId,
				}),
			).toBe(false);
			expect(
				conversations.grimoireAccessFor(sora.session),
			).toBe(false);

			expect(
				conversations.handleChatMessage(rae.seatId, {
					action: "decline",
					requestId,
				}),
			).toBe(true);
			expect(requestsFor(sora.token)).toEqual([]);
			expect(requestsFor(rae.token)).toEqual([]);
			expect(conversations.grimoireAccessFor(sora.session)).toBe(false);
		} finally {
			table.close();
		}
	});

	it("grants read-only access only to the accepted spectator until the game ends", () => {
		vi.useFakeTimers();
		const {
			table,
			conversations,
			rae,
			ines,
			sora,
			tam,
			requestsFor,
		} = setup();
		try {
			expect(
				conversations.handleChatMessage(sora.seatId, {
					action: "request-grimoire",
				}),
			).toBe(true);
			const requestId = requestsFor(rae.token)[0]?.id ?? "";
			expect(
				conversations.handleChatMessage(rae.seatId, {
					action: "accept",
					requestId,
				}),
			).toBe(true);
			expect(requestsFor(sora.token)).toEqual([]);
			expect(requestsFor(rae.token)).toEqual([]);
			expect(conversations.grimoireAccessFor(sora.session)).toBe(true);
			expect(conversations.grimoireAccessFor(tam.session)).toBe(false);
			expect(conversations.grimoireAccessFor(ines.session)).toBe(false);
			expect(conversations.grimoireAccessFor(rae.session)).toBe(false);

			// Starting the next game ends the old grant; the spectator asks again.
			expect(
				table.command(rae.token, {
					type: "phase.set",
					payload: { phase: "night" },
					clientMessageId: "start-game",
				}),
			).toMatchObject({ ok: true });
			expect(
				table.command(rae.token, {
					type: "reveal.start",
					payload: { countdownSeconds: 300 },
					clientMessageId: "show-reveal",
				}),
			).toMatchObject({ ok: true });
			expect(
				table.command(rae.token, {
					type: "victory.show",
					payload: { winner: "good" },
					clientMessageId: "show-result",
				}),
			).toMatchObject({ ok: true });
			expect(
				table.command(rae.token, {
					type: "game.new",
					payload: {},
					clientMessageId: "new-game",
				}),
			).toMatchObject({ ok: true });
			expect(conversations.grimoireAccessFor(sora.session)).toBe(false);
			expect(
				conversations.handleChatMessage(sora.seatId, {
					action: "request-grimoire",
				}),
			).toBe(true);
			expect(requestsFor(rae.token)).toHaveLength(1);
		} finally {
			table.close();
		}
	});
});
