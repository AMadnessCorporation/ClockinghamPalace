import { describe, expect, it } from "vitest";
import { canHear, type HearingActor } from "../packages/host/src/hearing.js";

function player(overrides: Partial<HearingActor> = {}): HearingActor {
	return {
		role: "player",
		seatNumber: 1,
		room: "square",
		conversationId: null,
		listeningConversationId: null,
		hearSquareQuietly: true,
		...overrides,
	};
}

function storyteller(overrides: Partial<HearingActor> = {}): HearingActor {
	return player({ role: "storyteller", seatNumber: null, ...overrides });
}

function spectator(overrides: Partial<HearingActor> = {}): HearingActor {
	return player({ role: "spectator", seatNumber: null, ...overrides });
}

describe("host hearing rule", () => {
	it("lets everyone in the town square hear each seated player and storyteller", () => {
		const ines = player();
		const teo = player({ seatNumber: 2 });
		const rae = storyteller();

		expect(canHear(ines, teo)).toBe(true);
		expect(canHear(teo, ines)).toBe(true);
		expect(canHear(ines, rae)).toBe(true);
		expect(canHear(rae, ines)).toBe(true);
		expect(canHear(spectator(), ines)).toBe(true);
		expect(canHear(spectator(), rae)).toBe(true);
	});

	it("never lets anyone hear an unseated player or a spectator", () => {
		const seated = player();
		const unseated = player({ seatNumber: null });
		const sora = spectator();

		expect(canHear(seated, unseated)).toBe(false);
		expect(canHear(unseated, seated)).toBe(true);
		expect(canHear(seated, sora)).toBe(false);
		expect(canHear(sora, sora)).toBe(false);
		expect(
			canHear(spectator({ listeningConversationId: "c1" }), sora),
		).toBe(false);
	});

	it("keeps room audio inside the room", () => {
		const ines = player({ room: "Tavern", hearSquareQuietly: false });
		const teo = player({ room: "Tavern", seatNumber: 2 });
		const juno = player({ room: "Orchard", seatNumber: 3 });
		const bram = player({ room: "square", seatNumber: 4 });

		expect(canHear(ines, teo)).toBe(true);
		expect(canHear(teo, ines)).toBe(true);
		expect(canHear(ines, juno)).toBe(false);
		expect(canHear(juno, ines)).toBe(false);
		expect(canHear(ines, bram)).toBe(false);
		expect(canHear(bram, ines)).toBe(false);
		expect(canHear(spectator({ room: "Tavern" }), teo)).toBe(true);
		expect(canHear(spectator({ room: "Orchard" }), teo)).toBe(false);
	});

	it("plays the town square quietly to a room listener only when the setting is on", () => {
		const inRoom = player({ room: "Tavern" });
		const square = player({ seatNumber: 2 });

		expect(canHear(inRoom, square)).toBe("quiet");
		expect(
			canHear(player({ room: "Tavern", hearSquareQuietly: false }), square),
		).toBe(false);
		expect(canHear(square, inRoom)).toBe(false);
		expect(canHear(spectator({ room: "Tavern" }), square)).toBe(false);
	});

	it("sends a private conversation only between its members", () => {
		const ines = player({ conversationId: "c1" });
		const teo = player({ seatNumber: 2, conversationId: "c1" });
		const juno = player({ seatNumber: 3 });
		const otherConversation = player({
			seatNumber: 4,
			conversationId: "c2",
		});

		expect(canHear(ines, teo)).toBe(true);
		expect(canHear(teo, ines)).toBe(true);
		expect(canHear(ines, juno)).toBe(false);
		expect(canHear(juno, ines)).toBe(false);
		expect(canHear(ines, otherConversation)).toBe(false);
		expect(canHear(otherConversation, ines)).toBe(false);
		expect(
			canHear(
				player({ conversationId: "c1", hearSquareQuietly: true }),
				player({ seatNumber: 5 }),
			),
		).toBe(false);
	});

	it("keeps a storyteller chat to its members and lets the storyteller be heard inside it", () => {
		const ines = player({ conversationId: "st1" });
		const rae = storyteller({ conversationId: "st1" });
		const teo = player({ seatNumber: 2 });
		const otherStoryteller = storyteller();

		expect(canHear(ines, rae)).toBe(true);
		expect(canHear(rae, ines)).toBe(true);
		expect(canHear(ines, teo)).toBe(false);
		expect(canHear(teo, ines)).toBe(false);
		expect(canHear(teo, rae)).toBe(false);
		expect(canHear(rae, teo)).toBe(false);
		expect(canHear(otherStoryteller, ines)).toBe(false);
		expect(canHear(otherStoryteller, rae)).toBe(false);
	});

	it("lets a spectator listen to a conversation without being heard", () => {
		const ines = player({ conversationId: "c1" });
		const teo = player({ seatNumber: 2, conversationId: "c1" });
		const juno = player({ seatNumber: 3 });
		const sora = spectator({
			room: "square",
			listeningConversationId: "c1",
		});

		expect(canHear(sora, ines)).toBe(true);
		expect(canHear(sora, teo)).toBe(true);
		expect(canHear(sora, juno)).toBe(false);
		expect(canHear(ines, sora)).toBe(false);
		expect(canHear(teo, sora)).toBe(false);
		expect(canHear(juno, sora)).toBe(false);
		// Listening to a conversation excludes the rest of the square.
		expect(
			canHear(
				spectator({ listeningConversationId: "c1" }),
				player({ seatNumber: 7 }),
			),
		).toBe(false);
		// A spectator not listening hears the square and rooms, not conversations.
		const watching = spectator();
		expect(canHear(watching, juno)).toBe(true);
		expect(canHear(watching, ines)).toBe(false);
		expect(
			canHear(watching, player({ seatNumber: 8, room: "Tavern" })),
		).toBe(false);
		expect(
			canHear(
				spectator({ room: "Tavern" }),
				player({ seatNumber: 9, room: "Tavern" }),
			),
		).toBe(true);
	});

	it("treats any unseated non-storyteller as a spectator who can listen to a conversation and is never heard", () => {
		const unseated = player({
			seatNumber: null,
			listeningConversationId: "c1",
		});
		const member = player({ seatNumber: 1, conversationId: "c1" });
		const other = player({ seatNumber: 2, conversationId: "c2" });

		expect(canHear(unseated, member)).toBe(true);
		expect(canHear(unseated, other)).toBe(false);
		expect(canHear(member, unseated)).toBe(false);
		expect(canHear(other, unseated)).toBe(false);
	});
});
