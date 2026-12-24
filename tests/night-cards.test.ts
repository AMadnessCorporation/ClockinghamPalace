import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
	type FullTableState,
	projectTableView,
} from "../packages/engine/src/index.js";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type CardChip =
	| { kind: "icon"; icon: string }
	| { kind: "card"; heading: string; values: CardChip[] }
	| { kind: "player"; name: string }
	| { kind: "character"; name: string }
	| { kind: "text"; text: string };

type NightCardView = {
	id: string;
	nightNumber: number;
	message: CardChip[];
	recipients?: Array<{ name: string; seatNumber: number | null }>;
};

type AnySeat = {
	seatNumber: number;
	cardWaiting?: boolean;
	[ key: string ]: unknown;
};

type AnyView = {
	seats?: AnySeat[];
	nightCards?: NightCardView[];
	[key: string]: unknown;
};

type JoinedPlayer = { token: string; seatId: string; name: string };

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-night-cards-"));
	tempDirs.push(dir);
	return dir;
}

function storedEvents(dataDir: string): StoredEvent[] {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
	try {
		const rows = db
			.prepare(
				"SELECT game_id, seq, type, payload_json, audience_json FROM events ORDER BY seq",
			)
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			gameId: String(row.game_id),
			seq: Number(row.seq),
			type: String(row.type),
			payload: JSON.parse(String(row.payload_json)) as Record<
				string,
				unknown
			>,
			audience: JSON.parse(String(row.audience_json)) as unknown,
		}));
	} finally {
		db.close();
	}
}

function setup(options: { dataDir: string }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: 5,
		dataDir: options.dataDir,
	});
	const join = (
		name: string,
		role: "storyteller" | "player",
		hostToken?: string,
	): JoinedPlayer => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error("join failed");
		return {
			token: result.token,
			seatId: result.participant.seatId,
			name,
		};
	};
	const claim = (player: JoinedPlayer, seatNumber: number) => {
		expect(
			table.command(player.token, {
				type: "seat.claim",
				payload: { seatNumber },
				clientMessageId: `claim-${player.name}`,
			}),
		).toMatchObject({ ok: true });
	};
	const st = join("Rae", "storyteller", table.hostToken);
	const ines = join("Ines", "player");
	claim(ines, 1);
	const juno = join("Juno", "player");
	claim(juno, 2);
	const teo = join("Teo", "player");
	claim(teo, 3);
	const bram = join("Bram", "player");
	claim(bram, 4);
	const wren = join("Wren", "player");
	const sora = join("Sora", "player");
	return { table, st, ines, juno, teo, bram, wren, sora };
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as AnyView;
}

function seatOf(
	table: Table,
	token: string,
	seatNumber: number,
): AnySeat | undefined {
	return viewOf(table, token).seats?.find(
		(seat) => seat.seatNumber === seatNumber,
	);
}

function latestAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

function startNight(table: Table, st: JoinedPlayer) {
	expect(
		table.command(st.token, {
			type: "phase.set",
			payload: { phase: "night" },
			clientMessageId: "night",
		}),
	).toMatchObject({ ok: true });
	expect(
		table.command(st.token, {
			type: "seat.wake",
			payload: { seatNumbers: [1, 3] },
			clientMessageId: "wake",
		}),
	).toMatchObject({ ok: true });
}

describe("M1c.2 night cards: command list and sending", () => {
	it("registers night-card.send as a storyteller command", () => {
		expect(listCommands()).toContainEqual({
			type: "night-card.send",
			role: "storyteller",
		});
	});

	it("sends one card to several recipients, logged by player id, shared with storytellers, projected only to recipients, and rebuilt and undone from the log", () => {
		const dataDir = tempDataDir();
		const {
			table,
			st,
			ines,
			juno,
			teo,
			sora,
		} = setup({ dataDir });
		startNight(table, st);

		const message: CardChip[] = [
			{ kind: "icon", icon: "yes" },
			{
				kind: "card",
				heading: "These are your Minions",
				values: [{ kind: "player", name: "Teo" }],
			},
			{ kind: "text", text: "Secret card text for two" },
		];

		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: [ines.name, teo.name],
					message,
				},
				clientMessageId: "send-two",
			}),
		).toMatchObject({ ok: true });

		const stView = viewOf(table, st.token);
		expect(stView.nightCards).toHaveLength(1);
		const stCard = stView.nightCards?.[0];
		expect(stCard).toBeDefined();
		expect(typeof stCard?.id).toBe("string");
		expect(String(stCard?.id).length).toBeGreaterThan(0);
		expect(stCard?.nightNumber).toBe(1);
		expect(stCard?.message).toEqual(message);
		expect(stCard?.recipients).toEqual([
			{ name: "Ines", seatNumber: 1 },
			{ name: "Teo", seatNumber: 3 },
		]);
		expect(seatOf(table, st.token, 1)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 3)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 2)?.cardWaiting).toBeUndefined();
		expect(seatOf(table, st.token, 4)?.cardWaiting).toBeUndefined();
		expect(JSON.stringify(stView)).not.toContain(ines.seatId);
		expect(JSON.stringify(stView)).not.toContain(teo.seatId);

		for (const recipient of [ines, teo]) {
			const view = viewOf(table, recipient.token);
			expect(view.nightCards).toHaveLength(1);
			expect(view.nightCards?.[0]?.message).toEqual(message);
			expect(view.nightCards?.[0]?.recipients).toBeUndefined();
			const cardsText = JSON.stringify(view.nightCards);
			expect(cardsText).not.toContain("recipients");
			expect(cardsText).not.toContain("recipientPlayerIds");
			expect(JSON.stringify(view)).not.toContain("cardWaiting");
			expect(JSON.stringify(view)).not.toContain(recipient.seatId);
		}

		for (const outsider of [juno, sora]) {
			const view = viewOf(table, outsider.token);
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			const text = JSON.stringify(view);
			expect(text).not.toContain("Secret card text for two");
			expect(text).not.toContain("cardWaiting");
			expect(text).not.toContain("nightCards");
		}
		expect(JSON.stringify(table.publicState())).not.toContain(
			"Secret card text for two",
		);
		expect(JSON.stringify(table.publicState())).not.toContain("cardWaiting");

		const pending = latestAction(table, st.token);
		expect(pending.type).toBe("night-card.send");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toMatch(/sent a night card/i);
		expect(pending.description).not.toMatch(/kill|die|win|cause|execute/i);
		expect(pending.description).not.toContain("Secret card text");

		const before = {
			st: table.viewFor(st.token),
			ines: table.viewFor(ines.token),
			teo: table.viewFor(teo.token),
			juno: table.viewFor(juno.token),
			sora: table.viewFor(sora.token),
			public: table.publicState(),
		};
		table.close();

		const events = storedEvents(dataDir);
		const sends = events.filter((event) => event.type === "night-card.send");
		expect(sends).toHaveLength(1);
		expect(sends[0]?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: st.seatId,
			recipientPlayerIds: [ines.seatId, teo.seatId],
			message,
		});
		const payloadText = JSON.stringify(sends[0]?.payload);
		expect(payloadText).not.toContain('"seatNumber"');
		expect(payloadText).not.toContain('"seatNumbers"');
		expect(payloadText).not.toContain('"recipientNames"');
		for (const key of [
			"result",
			"outcome",
			"winner",
			"died",
			"killed",
			"effects",
		]) {
			expect(sends[0]?.payload).not.toHaveProperty(key);
		}
		const audienceText = JSON.stringify(sends[0]?.audience);
		expect(audienceText).toContain("storyteller");
		expect(audienceText).toContain("grimoire-access-spectators");
		expect(audienceText).toContain(ines.seatId);
		expect(audienceText).toContain(teo.seatId);
		expect(audienceText).not.toContain('"all"');

		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(reopened.viewFor(st.token))).toEqual(before.st);
			expect(withoutDisconnectMarks(reopened.viewFor(ines.token))).toEqual(before.ines);
			expect(withoutDisconnectMarks(reopened.viewFor(teo.token))).toEqual(before.teo);
			expect(withoutDisconnectMarks(reopened.viewFor(juno.token))).toEqual(before.juno);
			expect(withoutDisconnectMarks(reopened.viewFor(sora.token))).toEqual(before.sora);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(before.public);

			const latest = latestAction(reopened, st.token);
			expect(latest.type).toBe("night-card.send");
			expect(latest.seq).toBe(sends[0]?.seq);
			expect(
				reopened.command(st.token, {
					type: "undo",
					payload: { seq: latest.seq },
					clientMessageId: "undo-send",
				}),
			).toMatchObject({ ok: true });
			const stAfter = JSON.stringify(withoutDisconnectMarks(reopened.viewFor(st.token)));
			expect(stAfter).not.toContain("Secret card text for two");
			expect(stAfter).not.toMatch(/nightCards|cardWaiting/);
			for (const recipient of [ines, teo]) {
				const text = JSON.stringify(withoutDisconnectMarks(reopened.viewFor(recipient.token)));
				expect(text).not.toContain("Secret card text for two");
				expect(text).not.toMatch(/nightCards|cardWaiting/);
			}
		} finally {
			reopened.close();
		}
	});

	it("routes cards by player id across a mid-night seat swap and rejects empty seats, invalid messages and non-storytellers", () => {
		const dataDir = tempDataDir();
		const { table, st, ines, teo, wren, sora } = setup({ dataDir });
		startNight(table, st);

		const firstMessage: CardChip[] = [
			{ kind: "text", text: "Only Teo sees this card" },
		];
		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: [teo.name],
					message: firstMessage,
				},
				clientMessageId: "send-teo",
			}),
		).toMatchObject({ ok: true });
		expect(seatOf(table, st.token, 3)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 1)?.cardWaiting).toBeUndefined();
		expect(viewOf(table, teo.token).nightCards?.[0]?.message).toEqual(
			firstMessage,
		);
		expect(Object.hasOwn(viewOf(table, ines.token), "nightCards")).toBe(false);

		// Mid-night seat swap: Ines moves from seat 1 to the empty seat 5,
		// then Teo moves from seat 3 to seat 1.
		expect(
			table.command(ines.token, {
				type: "seat.claim",
				payload: { seatNumber: 5 },
				clientMessageId: "ines-moves",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(teo.token, {
				type: "seat.claim",
				payload: { seatNumber: 1 },
				clientMessageId: "teo-moves",
			}),
		).toMatchObject({ ok: true });

		const stAfterSwap = viewOf(table, st.token);
		expect(stAfterSwap.nightCards?.[0]?.recipients).toEqual([
			{ name: "Teo", seatNumber: 1 },
		]);
		expect(seatOf(table, st.token, 1)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 2)?.cardWaiting).toBeUndefined();
		expect(seatOf(table, st.token, 3)?.cardWaiting).toBeUndefined();
		expect(seatOf(table, st.token, 5)?.cardWaiting).toBeUndefined();
		expect(viewOf(table, teo.token).nightCards?.[0]?.message).toEqual(
			firstMessage,
		);
		const inesAfterSwap = JSON.stringify(viewOf(table, ines.token));
		expect(inesAfterSwap).not.toContain("Only Teo sees this card");
		expect(inesAfterSwap).not.toMatch(/nightCards|cardWaiting/);

		// A second send after the swap still resolves the player by name to the same id.
		const secondMessage: CardChip[] = [{ kind: "icon", icon: "no" }];
		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: [teo.name],
					message: secondMessage,
				},
				clientMessageId: "send-teo-after-swap",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, teo.token).nightCards).toHaveLength(2);
		expect(viewOf(table, teo.token).nightCards?.[1]?.message).toEqual(
			secondMessage,
		);
		expect(viewOf(table, teo.token).nightCards?.[0]?.message).toEqual(
			firstMessage,
		);

		// Empty seats, unseated players, spectators and storytellers cannot receive.
		expect(
			table.command(st.token, {
				type: "seat.unseat",
				payload: { seatNumber: 5 },
				clientMessageId: "unseat-ines",
			}),
		).toMatchObject({ ok: true });
		const badRecipients: Array<unknown> = [
			[],
			["Wren"],
			["Sora"],
			["Rae"],
			["Nobody"],
			[ines.name],
			[teo.name, "Nobody"],
			"s",
		];
		for (const [index, recipientNames] of badRecipients.entries()) {
			expect(
				table.command(st.token, {
					type: "night-card.send",
					payload: {
						recipientNames,
						message: [{ kind: "icon", icon: "yes" }],
					},
					clientMessageId: `bad-recipients-${index}`,
				}),
			).toMatchObject({ ok: false, code: "INVALID_RECIPIENT" });
		}

		const badMessages: Array<unknown> = [[], "not chips", null];
		for (const [index, message] of badMessages.entries()) {
			expect(
				table.command(st.token, {
					type: "night-card.send",
					payload: {
						recipientNames: [teo.name],
						message,
					},
					clientMessageId: `bad-message-${index}`,
				}),
			).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
		}

		for (const token of [teo.token, sora.token, wren.token]) {
			expect(
				table.command(token, {
					type: "night-card.send",
					payload: {
						recipientNames: [teo.name],
						message: [{ kind: "icon", icon: "yes" }],
					},
					clientMessageId: `forbidden-${token.slice(0, 4)}`,
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}

		expect(viewOf(table, teo.token).nightCards).toHaveLength(2);
		table.close();
		const sends = storedEvents(dataDir).filter(
			(event) => event.type === "night-card.send",
		);
		expect(sends).toHaveLength(2);
		for (const send of sends) {
			expect(send.payload.recipientPlayerIds).toEqual([teo.seatId]);
			const payloadText = JSON.stringify(send.payload);
			expect(payloadText).not.toContain('"seatNumber"');
			expect(payloadText).not.toContain('"seatNumbers"');
		}
	});

	it("projects night cards only to storytellers, their recipients and grimoire-access spectators", () => {
		const message: CardChip[] = [
			{ kind: "text", text: "Card only for Ines" },
		];
		const base: FullTableState = {
			tableId: "tbl-cards",
			gameId: "game-cards",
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
				{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
				{ seatId: "p-teo", name: "Teo", role: "player", seatNumber: 3 },
				{ seatId: "sp-sora", name: "Sora", role: "spectator", seatNumber: null },
			],
			seatTokens: new Map(),
			nightCards: [
				{
					id: "card-1",
					nightNumber: 1,
					recipientPlayerIds: ["p-ines"],
					message,
				},
			],
		};

		const storyteller = projectTableView(base, {
			role: "storyteller",
			seatId: "st-rae",
		}) as unknown as AnyView;
		expect(storyteller.nightCards?.[0]?.message).toEqual(message);
		expect(storyteller.nightCards?.[0]?.recipients).toEqual([
			{ name: "Ines", seatNumber: 1 },
		]);
		expect(
			storyteller.seats?.find((seat) => seat.seatNumber === 1)?.cardWaiting,
		).toBe(true);
		expect(
			storyteller.seats?.find((seat) => seat.seatNumber === 3)?.cardWaiting,
		).toBeUndefined();
		expect(JSON.stringify(storyteller)).not.toContain("p-ines");

		const grimoireSpectator = projectTableView(
			{ ...base, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		) as unknown as AnyView;
		expect(grimoireSpectator.nightCards?.[0]?.message).toEqual(message);
		expect(JSON.stringify(grimoireSpectator)).not.toContain("p-ines");
		expect(
			grimoireSpectator.seats?.find((seat) => seat.seatNumber === 1)
				?.cardWaiting,
		).toBeUndefined();

		for (const grimoireAccess of ["ask", "no"] as const) {
			const spectator = projectTableView(
				{ ...base, grimoireAccess },
				{ role: "spectator", seatId: "sp-sora" },
			);
			const text = JSON.stringify(spectator);
			expect(text).not.toContain("Card only for Ines");
			expect(text).not.toMatch(/nightCards|cardWaiting|p-ines/);
		}

		const recipient = projectTableView(base, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		}) as unknown as AnyView;
		expect(recipient.nightCards?.[0]?.message).toEqual(message);
		expect(recipient.nightCards?.[0]?.recipients).toBeUndefined();
		expect(JSON.stringify(recipient.nightCards)).not.toContain("p-ines");
		expect(JSON.stringify(recipient)).not.toContain("cardWaiting");
		expect(
			recipient.seats?.find((seat) => seat.seatNumber === 1)?.cardWaiting,
		).toBeUndefined();

		const otherPlayer = projectTableView(base, {
			role: "player",
			seatId: "p-teo",
			seatNumber: 3,
		});
		const otherText = JSON.stringify(otherPlayer);
		expect(otherText).not.toContain("Card only for Ines");
		expect(otherText).not.toMatch(/nightCards|cardWaiting|p-ines/);

		const publicView = JSON.stringify(
			projectTableView(base, { role: "public" }),
		);
		expect(publicView).not.toContain("Card only for Ines");
		expect(publicView).not.toMatch(/nightCards|cardWaiting|p-ines/);
	});
});

describe("PT2 custom messages on night cards", () => {
	const limit = 300;

	it("a sent card carries text chips up to the text limit and refuses longer text or unknown chips", () => {
		const dataDir = tempDataDir();
		const { table, st, ines } = setup({ dataDir });
		startNight(table, st);
		const send = (message: unknown, id: string) =>
			table.command(st.token, {
				type: "night-card.send",
				payload: { recipientNames: [ines.name], message },
				clientMessageId: id,
			});

		expect(send([{ kind: "text", text: "a".repeat(limit) }], "at-limit")).toMatchObject({
			ok: true,
		});
		expect(
			send([{ kind: "text", text: "a".repeat(limit + 1) }], "too-long"),
		).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
		expect(send([{ kind: "nonsense" }], "unknown-kind")).toMatchObject({
			ok: false,
			code: "INVALID_MESSAGE",
		});
		expect(send([{ kind: "text", text: "   " }], "blank")).toMatchObject({
			ok: false,
			code: "INVALID_MESSAGE",
		});
		expect(viewOf(table, ines.token).nightCards).toHaveLength(1);
	});

	it("a reply carries text chips up to the text limit and refuses longer text", () => {
		const dataDir = tempDataDir();
		const { table, st, ines } = setup({ dataDir });
		startNight(table, st);
		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: [ines.name],
					message: [{ kind: "icon", icon: "yes" }],
				},
				clientMessageId: "send",
			}),
		).toMatchObject({ ok: true });
		const cardId = String(viewOf(table, ines.token).nightCards?.[0]?.id);
		const reply = (message: unknown, id: string) =>
			table.command(ines.token, {
				type: "night-card.reply",
				payload: { cardId, message },
				clientMessageId: id,
			});

		expect(
			reply([{ kind: "text", text: "b".repeat(limit) }], "at-limit"),
		).toMatchObject({ ok: true });
		expect(
			reply([{ kind: "text", text: "b".repeat(limit + 1) }], "too-long"),
		).toMatchObject({ ok: false });
	});

	it("clears cardReplied and cardWaiting when moving from Night 1 to Day and Night 2", () => {
		const dataDir = tempDataDir();
		const { table, st, ines } = setup({ dataDir });
		startNight(table, st);
		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: {
					recipientNames: [ines.name],
					message: [{ kind: "icon", icon: "yes" }],
				},
				clientMessageId: "send-n1",
			}),
		).toMatchObject({ ok: true });
		const cardId = String(viewOf(table, ines.token).nightCards?.[0]?.id);
		expect(
			table.command(ines.token, {
				type: "night-card.reply",
				payload: { cardId, message: [{ kind: "icon", icon: "got-it" }] },
				clientMessageId: "reply-n1",
			}),
		).toMatchObject({ ok: true });
		const stSeatN1 = (
			viewOf(table, st.token) as unknown as {
				seats?: Array<{ seatNumber: number; cardReplied?: boolean }>;
			}
		).seats?.find((s) => s.seatNumber === 1);
		expect(stSeatN1?.cardReplied).toBe(true);

		expect(
			table.command(st.token, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "to-day",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(st.token, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "to-n2",
			}),
		).toMatchObject({ ok: true });
		const stSeatN2 = (
			viewOf(table, st.token) as unknown as {
				seats?: Array<{
					seatNumber: number;
					cardReplied?: boolean;
					cardWaiting?: boolean;
				}>;
			}
		).seats?.find((s) => s.seatNumber === 1);
		expect(stSeatN2?.cardReplied).toBeUndefined();
		expect(stSeatN2?.cardWaiting).toBeUndefined();
	});
});

