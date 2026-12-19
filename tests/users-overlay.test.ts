import { describe, expect, it } from "vitest";
import {
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import { createTable } from "../packages/host/src/index.js";

const PARTICIPANTS: FullTableState["participants"] = [
	{ seatId: "st-rae", name: "Rae", role: "storyteller", seatNumber: null },
	{ seatId: "st-quinn", name: "Quinn", role: "storyteller", seatNumber: null },
	{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
	{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 2 },
	{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
	{ seatId: "sp-tam", name: "Tam", role: "spectator", seatNumber: null },
];

describe("M1a.8 users overlay privacy", () => {
	it("shows spectators only to storytellers in projected views", () => {
		const state: FullTableState = {
			tableId: "tbl-overlay",
			gameId: "game-overlay",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: PARTICIPANTS,
			seatTokens: new Map(),
		};

		const storytellerView = projectTableView(state, {
			role: "storyteller",
			seatId: "st-rae",
		});
		expect(
			storytellerView.participants
				.filter((participant) => participant.role === "spectator")
				.map((participant) => participant.name),
		).toEqual(["Sora", "Tam"]);

		for (const viewer of [
			{ role: "player" as const, seatId: "p-ines", seatNumber: 1 },
			{ role: "spectator" as const, seatId: "sp-sora" },
			{ role: "public" as const },
		]) {
			const view = projectTableView(state, viewer);
			const serialized = JSON.stringify(view);
			expect(serialized).not.toContain("Sora");
			expect(serialized).not.toContain("Tam");
			expect(
				view.participants.some(
					(participant) => participant.role === "spectator",
				),
			).toBe(false);
		}
	});

	it("carries lock state to everyone and grimoire access to storytellers only", () => {
		const state = {
			tableId: "tbl-overlay",
			gameId: "game-overlay",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: PARTICIPANTS,
			seatTokens: new Map(),
			locked: true,
			grimoireAccess: "yes",
		} as unknown as FullTableState;

		const storyteller = projectTableView(state, {
			role: "storyteller",
			seatId: "st-rae",
		}) as unknown as Record<string, unknown>;
		expect(storyteller.locked).toBe(true);
		expect(storyteller.grimoireAccess).toBe("yes");

		const player = projectTableView(state, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		}) as unknown as Record<string, unknown>;
		expect(player.locked).toBe(true);
		expect(player.grimoireAccess).toBeUndefined();
	});

	it("hides spectators and grimoire access from player and spectator views and public state", () => {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		try {
			const storyteller = table.join({
				name: "Rae",
				role: "storyteller",
				hostToken: table.hostToken,
			});
			const player = table.join({ name: "Ines", role: "player" });
			const spectator = table.join({ name: "Sora", role: "spectator" });
			expect(storyteller.ok && player.ok && spectator.ok).toBe(true);
			if (!storyteller.ok || !player.ok || !spectator.ok) return;
			expect(table.claimSeat(player.token, 1).ok).toBe(true);

			const storytellerView = table.viewFor(storyteller.token);
			expect(storytellerView).not.toBeNull();
			const storytellerRecord = storytellerView as unknown as Record<
				string,
				unknown
			>;
			expect(storytellerRecord.grimoireAccess).toBe("ask");
			expect(
				storytellerView?.participants.map((participant) => participant.name),
			).toEqual(expect.arrayContaining(["Rae", "Ines", "Sora"]));

			for (const token of [player.token, spectator.token]) {
				const view = table.viewFor(token);
				expect(view).not.toBeNull();
				if (!view) continue;
				const serialized = JSON.stringify(view);
				expect(serialized).not.toContain("Sora");
				expect(
					view.participants.some(
						(participant) => participant.role === "spectator",
					),
				).toBe(false);
				expect(serialized).not.toMatch(/grimoire[\s_-]*access/i);
			}

			const publicSerialized = JSON.stringify(table.publicState());
			expect(publicSerialized).not.toContain("Sora");
			expect(publicSerialized).not.toMatch(/grimoire[\s_-]*access/i);
		} finally {
			table.close();
		}
	});
});
