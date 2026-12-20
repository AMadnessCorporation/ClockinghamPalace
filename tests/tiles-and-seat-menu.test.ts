import { afterEach, describe, expect, it, vi } from "vitest";
import { createTable, type Table } from "../packages/host/src/index.js";

const CLAIRVOYANT = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
} as const;

const tables: Table[] = [];

afterEach(() => {
	vi.useRealTimers();
	for (const table of tables.splice(0)) {
		try {
			table.close();
		} catch {
			// Already closed.
		}
	}
});

function track(table: Table): Table {
	tables.push(table);
	return table;
}

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
) {
	return table.command(token, {
		type,
		payload,
		clientMessageId: `${type}-${Math.random().toString(36).slice(2)}`,
	});
}

function seatView(table: Table, token: string, seatNumber: number) {
	const view = table.viewFor(token) as unknown as {
		seats: Array<Record<string, unknown>>;
	};
	return view.seats.find((seat) => seat.seatNumber === seatNumber);
}

function fullView(table: Table, token: string) {
	return table.viewFor(token) as unknown as {
		reveal?: { phase: string };
		victory?: { winner: string };
	};
}

describe("game state limits", () => {
	it("refuses a grimoire reveal before a game has started", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 5 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		const result = send(table, st.token, "reveal.start");
		expect(result).toMatchObject({ ok: false });
		expect(fullView(table, st.token).reveal).toBeUndefined();
	});

	it("allows a victory reveal only while a grimoire reveal is running or after it has finished", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 5 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		expect(
			send(table, st.token, "victory.show", { winner: "good" }),
		).toMatchObject({ ok: false });
		expect(fullView(table, st.token).victory).toBeUndefined();

		expect(send(table, st.token, "phase.set", { phase: "night" })).toMatchObject({
			ok: true,
		});
		expect(
			send(table, st.token, "victory.show", { winner: "good" }),
		).toMatchObject({ ok: false });
		expect(fullView(table, st.token).victory).toBeUndefined();

		// A cancelled reveal never finished, so victory is still refused.
		expect(
			send(table, st.token, "reveal.start", { countdownSeconds: 30 }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "reveal.cancel")).toMatchObject({
			ok: true,
		});
		expect(
			send(table, st.token, "victory.show", { winner: "evil" }),
		).toMatchObject({ ok: false });
		expect(fullView(table, st.token).victory).toBeUndefined();

		// While a reveal is running, victory is allowed.
		expect(
			send(table, st.token, "reveal.start", { countdownSeconds: 30 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "victory.show", { winner: "good" }),
		).toMatchObject({ ok: true });
		expect(fullView(table, st.token).victory).toMatchObject({
			winner: "good",
		});
		expect(send(table, st.token, "victory.hide")).toMatchObject({ ok: true });

		// After a reveal has finished, victory is allowed too.
		expect(send(table, st.token, "reveal.cancel")).toMatchObject({
			ok: true,
		});
		expect(
			send(table, st.token, "reveal.start", { countdownSeconds: 1 }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(1000);
		expect(send(table, st.token, "reveal.all")).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "victory.show", { winner: "evil" }),
		).toMatchObject({ ok: true });
		expect(fullView(table, st.token).victory).toMatchObject({
			winner: "evil",
		});
	});
});

describe("kill and resurrect", () => {
	it("resurrecting clears the shroud and removes the used ghost vote token", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 5 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		const tokens: string[] = [];
		for (const [name, seatNumber] of [
			["Ines", 1],
			["Teo", 2],
			["Juno", 3],
		] as const) {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			expect(
				table.command(joined.token, {
					type: "seat.claim",
					payload: { seatNumber },
					clientMessageId: `claim-revive-${seatNumber}`,
				}),
			).toMatchObject({ ok: true });
			tokens.push(joined.token);
		}
		expect(
			send(table, st.token, "shroud.set", {
				seatNumber: 1,
				shrouded: true,
				publish: true,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "nomination.start")).toMatchObject({
			ok: true,
		});
		expect(
			send(table, tokens[0], "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(5000);
		expect(seatView(table, st.token, 1)).toMatchObject({
			shrouded: true,
			ghostVoteUsed: true,
		});
		expect(seatView(table, tokens[0], 1)).toMatchObject({
			shrouded: true,
			ghostVoteUsed: true,
		});
		expect(send(table, st.token, "nomination.close")).toMatchObject({
			ok: true,
		});

		expect(
			send(table, st.token, "shroud.set", {
				seatNumber: 1,
				shrouded: false,
				publish: true,
			}),
		).toMatchObject({ ok: true });
		for (const token of [st.token, tokens[0], tokens[1]]) {
			expect(seatView(table, token, 1)?.shrouded ?? false).toBe(false);
			expect(seatView(table, token, 1)?.ghostVoteUsed).toBeUndefined();
		}
	});
});

describe("dawn markers", () => {
	it("clears the open vote and its raised hands at dawn", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 5 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		const tokens: string[] = [];
		for (const [name, seatNumber] of [
			["Ines", 1],
			["Teo", 2],
			["Juno", 3],
		] as const) {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			expect(
				table.command(joined.token, {
					type: "seat.claim",
					payload: { seatNumber },
					clientMessageId: `claim-dawn-${seatNumber}`,
				}),
			).toMatchObject({ ok: true });
			tokens.push(joined.token);
		}
		expect(send(table, st.token, "phase.set", { phase: "night" })).toMatchObject({
			ok: true,
		});
		expect(
			send(table, st.token, "seat.wake", { seatNumbers: [1] }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "good" }],
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.speed", { seconds: 10 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 3,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "nomination.start")).toMatchObject({
			ok: true,
		});
		expect(
			send(table, tokens[0], "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		const nightView = table.viewFor(st.token) as unknown as {
			nomination?: {
				locked: boolean;
				votes?: Record<number, { raised: boolean }>;
			};
		};
		expect(nightView.nomination?.votes?.[1]?.raised).toBe(true);
		expect(seatView(table, st.token, 1)).toMatchObject({
			awake: true,
			cardWaiting: true,
		});

		expect(send(table, st.token, "phase.set", { phase: "day" })).toMatchObject({
			ok: true,
		});
		const dawnView = table.viewFor(st.token) as unknown as {
			nomination?: unknown;
		};
		expect(dawnView.nomination).toBeUndefined();
		expect(seatView(table, st.token, 1)?.awake).toBeUndefined();
	});
});

describe("remove seat", () => {
	it("removes the highest-numbered empty seat, shifts occupied seats above it down and moves their game state", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 7 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		const players = new Map<number, string>();
		for (const [name, seatNumber] of [
			["Ines", 1],
			["Teo", 2],
			["Juno", 3],
			["Bram", 5],
			["Odile", 7],
		] as const) {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			expect(
				table.command(joined.token, {
					type: "seat.claim",
					payload: { seatNumber },
					clientMessageId: `claim-${seatNumber}`,
				}),
			).toMatchObject({ ok: true });
			players.set(seatNumber, joined.token);
		}
		const odileToken = players.get(7) as string;

		// Seat 4 and seat 6 are empty; seat 6 is the highest-numbered empty seat.
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 7,
				character: CLAIRVOYANT,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 7,
				reminder: { kind: "custom", text: "Watched closely" },
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "alignment.set", {
				seatNumber: 7,
				alignment: "evil",
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "shroud.set", {
				seatNumber: 7,
				shrouded: true,
				publish: true,
			}),
		).toMatchObject({ ok: true });

		// Use the dead seat's ghost vote so the white token has state to move.
		expect(
			send(table, st.token, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 2,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "nomination.start")).toMatchObject({
			ok: true,
		});
		expect(
			send(table, odileToken, "nomination.hand", { raised: true }),
		).toMatchObject({ ok: true });
		vi.advanceTimersByTime(6000);
		expect(seatView(table, st.token, 7)).toMatchObject({
			shrouded: true,
			ghostVoteUsed: true,
		});
		expect(send(table, st.token, "nomination.close")).toMatchObject({
			ok: true,
		});

		// The editor's Remove sends seat.remove without a target seat.
		expect(send(table, st.token, "seat.remove")).toMatchObject({ ok: true });
		expect(table.publicState().seatCount).toBe(6);
		expect(table.verifySession(odileToken)?.seatNumber).toBe(6);
		expect(seatView(table, st.token, 7)).toBeUndefined();
		expect(seatView(table, st.token, 6)).toMatchObject({
			character: CLAIRVOYANT,
			alignment: "evil",
			shrouded: true,
			ghostVoteUsed: true,
		});
		expect(seatView(table, st.token, 6)?.reminders).toEqual([
			expect.objectContaining({ kind: "custom", text: "Watched closely" }),
		]);
		// The earlier gap at seat 4 stays a gap; seat 5 does not move.
		expect(table.verifySession(players.get(5) as string)?.seatNumber).toBe(5);
		expect(
			table.publicState().participants.some(
				(participant) =>
					participant.role === "player" && participant.seatNumber === 4,
			),
		).toBe(false);
	});

	it("moves the marked nominee and today's nominations down when a seat above them is removed", () => {
		vi.useFakeTimers();
		const table = track(createTable({ name: "Thornfield", seatCount: 7 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		for (const [name, seatNumber] of [
			["Ines", 1],
			["Teo", 2],
			["Juno", 3],
			["Bram", 5],
			["Odile", 7],
		] as const) {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			expect(
				table.command(joined.token, {
					type: "seat.claim",
					payload: { seatNumber },
					clientMessageId: `claim-marked-${seatNumber}`,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			send(table, st.token, "nomination.speed", { seconds: 0.25 }),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "nomination.open", {
				nominatorSeat: 1,
				nomineeSeat: 7,
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "nomination.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(6000);
		expect(send(table, st.token, "nomination.mark")).toMatchObject({
			ok: true,
		});
		const marked = table.viewFor(st.token) as unknown as {
			dayHighest?: { nomineeSeat: number | null };
			dayNominations?: Array<{ nomineeSeat: number }>;
		};
		expect(marked.dayHighest?.nomineeSeat).toBe(7);

		expect(send(table, st.token, "seat.remove")).toMatchObject({ ok: true });
		const shifted = table.viewFor(st.token) as unknown as {
			dayHighest?: { nomineeSeat: number | null };
			dayNominations?: Array<{ nomineeSeat: number }>;
		};
		expect(shifted.dayHighest?.nomineeSeat).toBe(6);
		expect(shifted.dayNominations?.[0]?.nomineeSeat).toBe(6);
	});

	it("refuses to remove a seat when every seat is occupied and changes nothing", () => {
		const table = track(createTable({ name: "Thornfield", seatCount: 6 }));
		const st = table.join({
			name: "Rae",
			role: "storyteller",
			hostToken: table.hostToken,
		});
		if (!st.ok) throw new Error("storyteller join failed");
		for (const [name, seatNumber] of [
			["Ines", 1],
			["Teo", 2],
			["Juno", 3],
			["Bram", 4],
			["Odile", 5],
			["Kit", 6],
		] as const) {
			const joined = table.join({ name, role: "player" });
			if (!joined.ok) throw new Error("player join failed");
			expect(
				table.command(joined.token, {
					type: "seat.claim",
					payload: { seatNumber },
					clientMessageId: `claim-full-${seatNumber}`,
				}),
			).toMatchObject({ ok: true });
		}
		const before = table.publicState().participants.map((participant) => ({
			name: participant.name,
			seatNumber: participant.seatNumber,
		}));
		const result = send(table, st.token, "seat.remove");
		expect(result).toMatchObject({ ok: false });
		if (!result.ok) {
			expect(result.message.trim().length).toBeGreaterThan(0);
		}
		expect(table.publicState().seatCount).toBe(6);
		expect(
			table.publicState().participants.map((participant) => ({
				name: participant.name,
				seatNumber: participant.seatNumber,
			})),
		).toEqual(before);
	});
});
