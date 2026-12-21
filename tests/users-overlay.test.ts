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

function expectSpectatorNamesOnlyInParticipants(
	view: ReturnType<typeof projectTableView>,
	names: string[],
): void {
	const { participants: _participants, ...otherFields } =
		view as unknown as Record<string, unknown>;
	const otherSerialized = JSON.stringify(otherFields);
	for (const name of names) {
		expect(otherSerialized, `${name} outside participants`).not.toContain(name);
	}
	const spectators = view.participants.filter(
		(participant) => participant.role === "spectator",
	);
	expect(spectators.map((participant) => participant.name)).toEqual(names);
	expect(JSON.stringify(spectators)).not.toMatch(/seatId|token/i);
}

describe("M1a.8 users overlay privacy", () => {
	it("lists spectators in the Users overlay data for every joined role and keeps them out of public views and other fields", () => {
		const state: FullTableState = {
			tableId: "tbl-overlay",
			gameId: "game-overlay",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: PARTICIPANTS,
			seatTokens: new Map(),
		};

		for (const viewer of [
			{ role: "storyteller" as const, seatId: "st-rae" },
			{ role: "player" as const, seatId: "p-ines", seatNumber: 1 },
			{ role: "spectator" as const, seatId: "sp-sora" },
		]) {
			const view = projectTableView(state, viewer);
			expectSpectatorNamesOnlyInParticipants(view, ["Sora", "Tam"]);
		}

		const publicView = projectTableView(state, { role: "public" });
		const serializedPublic = JSON.stringify(publicView);
		expect(serializedPublic).not.toContain("Sora");
		expect(serializedPublic).not.toContain("Tam");
		expect(
			publicView.participants.some(
				(participant) => participant.role === "spectator",
			),
		).toBe(false);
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

	it("keeps grimoire access hidden from players and spectators and spectators out of public state while joined views list them in participants", () => {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		try {
			const storyteller = table.join({
				name: "Rae",
				role: "storyteller",
				hostToken: table.hostToken,
			});
			const player = table.join({ name: "Ines", role: "player" });
			const spectator = table.join({ name: "Sora", role: "player" });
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
				expectSpectatorNamesOnlyInParticipants(view, ["Sora"]);
				const serialized = JSON.stringify(view);
				expect(serialized).not.toMatch(/grimoire[\s_-]*access/i);
			}

			const publicSerialized = JSON.stringify(table.publicState());
			expect(publicSerialized).not.toContain("Sora");
			expect(publicSerialized).not.toMatch(/grimoire[\s_-]*access/i);
		} finally {
			table.close();
		}
	});

	it("lists an unseated joiner as a spectator for everyone, a claimant as a player, and an unseated player as a spectator again", () => {
		const table = createTable({ name: "Thornfield", seatCount: 5 });
		try {
			const storyteller = table.join({
				name: "Rae",
				role: "storyteller",
				hostToken: table.hostToken,
			});
			const sora = table.join({ name: "Sora", role: "player" });
			if (!storyteller.ok || !sora.ok) throw new Error("join failed");

			for (const token of [storyteller.token, sora.token]) {
				expect(
					table
						.viewFor(token)
						?.participants.find((participant) => participant.name === "Sora"),
				).toMatchObject({ role: "spectator", seatNumber: null });
			}
			expect(
				table.publicState().participants.some((p) => p.name === "Sora"),
			).toBe(false);

			expect(table.claimSeat(sora.token, 2)).toMatchObject({ ok: true });
			for (const token of [storyteller.token, sora.token]) {
				expect(
					table
						.viewFor(token)
						?.participants.find((participant) => participant.name === "Sora"),
				).toMatchObject({ role: "player", seatNumber: 2 });
			}
			expect(
				table.publicState().participants.find((p) => p.name === "Sora"),
			).toMatchObject({ role: "player", seatNumber: 2 });

			expect(
				table.command(storyteller.token, {
					type: "seat.unseat",
					payload: { seatNumber: 2 },
				}),
			).toMatchObject({ ok: true });
			for (const token of [storyteller.token, sora.token]) {
				expect(
					table
						.viewFor(token)
						?.participants.find((participant) => participant.name === "Sora"),
				).toMatchObject({ role: "spectator", seatNumber: null });
			}
			expect(
				table.publicState().participants.some((p) => p.name === "Sora"),
			).toBe(false);
		} finally {
			table.close();
		}
	});
});
