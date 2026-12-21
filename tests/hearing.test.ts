import { describe, expect, it } from "vitest";
import { canHear, type HearingActor } from "../packages/host/src/hearing.js";

type LegacyHearingActor = Partial<HearingActor> & {
	hearSquareQuietly?: boolean;
};

function player(overrides: LegacyHearingActor = {}): HearingActor {
	return {
		role: "player",
		seatNumber: 1,
		room: "square",
		conversationId: null,
		listeningConversationId: null,
		// The old quiet-square setting defaulted on; the rule must ignore it.
		hearSquareQuietly: true,
		...overrides,
	} as HearingActor;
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
		const ines = player({ room: "Tavern" });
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
		expect(canHear(spectator({ room: "Tavern" }), bram)).toBe(false);
	});

	it("treats a room like a private conversation and returns a player to the square when they leave", () => {
		const inRoom = player({ room: "Tavern" });
		const sameRoom = player({ room: "Tavern", seatNumber: 2 });
		const square = player({ room: "square", seatNumber: 3 });
		const otherRoom = player({ room: "Orchard", seatNumber: 4 });
		const storytellerInRoom = storyteller({ room: "Tavern" });
		const storytellerInSquare = storyteller();

		expect(canHear(inRoom, sameRoom)).toBe(true);
		expect(canHear(sameRoom, inRoom)).toBe(true);
		expect(canHear(inRoom, square)).toBe(false);
		expect(canHear(square, inRoom)).toBe(false);
		expect(canHear(inRoom, otherRoom)).toBe(false);
		expect(canHear(square, storytellerInSquare)).toBe(true);
		expect(canHear(inRoom, storytellerInSquare)).toBe(false);
		expect(canHear(storytellerInSquare, inRoom)).toBe(false);
		expect(canHear(inRoom, storytellerInRoom)).toBe(true);
		expect(canHear(sameRoom, storytellerInRoom)).toBe(true);
		expect(canHear(storytellerInRoom, inRoom)).toBe(true);

		// Leaving the room puts the player back in the town square.
		const backInSquare = player({ room: "square" });
		expect(canHear(backInSquare, square)).toBe(true);
		expect(canHear(square, backInSquare)).toBe(true);
		expect(canHear(backInSquare, inRoom)).toBe(false);
		expect(canHear(inRoom, backInSquare)).toBe(false);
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
				player({ conversationId: "c1" }),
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

	it("keeps a storyteller-to-storyteller conversation to its two members", () => {
		const rae = storyteller({ conversationId: "st2" });
		const quinn = storyteller({ conversationId: "st2" });
		const ines = player();
		const teo = player({ seatNumber: 2 });
		const wren = storyteller();
		const sora = spectator();

		expect(canHear(rae, quinn)).toBe(true);
		expect(canHear(quinn, rae)).toBe(true);
		expect(canHear(ines, rae)).toBe(false);
		expect(canHear(teo, quinn)).toBe(false);
		expect(canHear(rae, ines)).toBe(false);
		expect(canHear(quinn, teo)).toBe(false);
		expect(canHear(wren, rae)).toBe(false);
		expect(canHear(wren, quinn)).toBe(false);
		expect(canHear(sora, rae)).toBe(false);
		expect(canHear(sora, quinn)).toBe(false);
		expect(canHear(ines, teo)).toBe(true);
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
