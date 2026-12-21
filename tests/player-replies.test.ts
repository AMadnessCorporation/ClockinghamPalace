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

type NightCardAnswer = {
	id: string;
	name: string;
	message: CardChip[];
};

type NightCardView = {
	id: string;
	nightNumber: number;
	message: CardChip[];
	status?: "sent" | "opened" | "answered";
	answerShape?: { pickCount?: number; notYourself?: boolean };
	recipients?: Array<{ name: string; seatNumber: number | null }>;
	answers?: NightCardAnswer[];
};

type AnySeat = {
	seatNumber: number;
	cardWaiting?: boolean;
	cardReplied?: boolean;
	reminders?: unknown[];
	[key: string]: unknown;
};

type AnyView = {
	seats?: AnySeat[];
	nightCards?: NightCardView[];
	nightNumber?: number;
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
	const dir = mkdtempSync(join(tmpdir(), "clockingham-player-replies-"));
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
	const quinn = join("Quinn", "storyteller", table.hostToken);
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
	return { table, st, quinn, ines, juno, teo, bram, wren, sora };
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

function startNight(table: Table, st: JoinedPlayer) {
	expect(
		table.command(st.token, {
			type: "phase.set",
			payload: { phase: "night" },
			clientMessageId: "night",
		}),
	).toMatchObject({ ok: true });
}

function sendCard(
	table: Table,
	st: JoinedPlayer,
	options: {
		recipientNames: string[];
		message?: CardChip[];
		answerShape?: { pickCount?: number; notYourself?: boolean };
		clientMessageId?: string;
	},
) {
	const message: CardChip[] = options.message ?? [
		{ kind: "card", heading: "Make a choice", values: [] },
	];
	const result = table.command(st.token, {
		type: "night-card.send",
		payload: {
			recipientNames: options.recipientNames,
			message,
			...(options.answerShape ? { answerShape: options.answerShape } : {}),
		},
		clientMessageId: options.clientMessageId ?? `send-${Math.random()}`,
	});
	expect(result).toMatchObject({ ok: true });
	const cards = viewOf(table, st.token).nightCards ?? [];
	const card = cards[cards.length - 1];
	if (!card) throw new Error("expected a sent card");
	return card;
}

function latestAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

describe("M1c.3 player replies and card history", () => {
	it("registers night-card.reply and night-card.open as player commands", () => {
		expect(listCommands()).toContainEqual({
			type: "night-card.reply",
			role: "player",
		});
		expect(listCommands()).toContainEqual({
			type: "night-card.open",
			role: "player",
		});
	});

	it("tracks sent, opened and answered, shows the reply under the matching entry for every storyteller, and persists and undoes it from the log", () => {
		const dataDir = tempDataDir();
		const { table, st, quinn, ines, juno, teo, bram, wren, sora } = setup({
			dataDir,
		});
		startNight(table, st);
		const answerShape = { pickCount: 2, notYourself: true };
		const card = sendCard(table, st, {
			recipientNames: [ines.name],
			message: [{ kind: "card", heading: "Make a choice", values: [] }],
			answerShape,
		});
		const cardId = card.id;

		expect(card.status).toBe("sent");
		expect(card.answerShape).toEqual(answerShape);
		expect(card.answers).toBeUndefined();
		expect(card.recipients).toEqual([{ name: "Ines", seatNumber: 1 }]);
		expect(seatOf(table, st.token, 1)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 1)?.cardReplied).toBeUndefined();

		const inesSent = viewOf(table, ines.token).nightCards?.[0];
		expect(inesSent?.status).toBe("sent");
		expect(inesSent?.answerShape).toEqual(answerShape);
		expect(inesSent?.answers).toBeUndefined();
		expect(inesSent?.recipients).toBeUndefined();
		for (const outsider of [juno, teo, bram, wren, sora]) {
			const view = viewOf(table, outsider.token);
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			const text = JSON.stringify(view);
			expect(text).not.toMatch(
				/nightCards|cardWaiting|cardReplied|Make a choice|answerShape/,
			);
		}
		expect(JSON.stringify(table.publicState())).not.toMatch(
			/nightCards|cardWaiting|cardReplied|Make a choice|answerShape/,
		);

		// Only the recipient can reply to or open a card.
		for (const [token, label] of [
			[juno.token, "juno"],
			[teo.token, "teo"],
			[sora.token, "sora"],
			[st.token, "rae"],
			[quinn.token, "quinn"],
		] as const) {
			expect(
				table.command(token, {
					type: "night-card.reply",
					payload: {
						cardId,
						message: [{ kind: "icon", icon: "got-it" }],
					},
					clientMessageId: `foreign-reply-${label}`,
				}),
				label,
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				table.command(token, {
					type: "night-card.open",
					payload: { cardIds: [cardId] },
					clientMessageId: `foreign-open-${label}`,
				}),
				label,
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}
		expect(
			table.command(ines.token, {
				type: "night-card.open",
				payload: { cardIds: ["card-unknown"] },
				clientMessageId: "open-unknown",
			}),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		expect(
			table.command(ines.token, {
				type: "night-card.open",
				payload: { cardIds: [cardId] },
				clientMessageId: "open-ines",
			}),
		).toMatchObject({ ok: true });
		const openedForSt = viewOf(table, st.token).nightCards?.[0];
		expect(openedForSt?.status).toBe("opened");
		expect(openedForSt?.answers).toBeUndefined();
		expect(seatOf(table, st.token, 1)?.cardWaiting).toBe(true);
		expect(seatOf(table, st.token, 1)?.cardReplied).toBeUndefined();
		expect(viewOf(table, ines.token).nightCards?.[0]?.status).toBe("opened");
		expect(viewOf(table, quinn.token).nightCards?.[0]?.status).toBe("opened");

		const reply: CardChip[] = [
			{ kind: "player", name: "Juno" },
			{ kind: "player", name: "Teo" },
		];
		expect(
			table.command(ines.token, {
				type: "night-card.reply",
				payload: { cardId, message: reply },
				clientMessageId: "reply-ines",
			}),
		).toMatchObject({ ok: true });

		for (const storyteller of [st, quinn]) {
			const stView = viewOf(table, storyteller.token);
			const answered = stView.nightCards?.[0];
			expect(answered?.status).toBe("answered");
			expect(answered?.answers).toHaveLength(1);
			expect(answered?.answers?.[0]).toMatchObject({
				name: "Ines",
				message: reply,
			});
			expect(typeof answered?.answers?.[0]?.id).toBe("string");
			const seat = seatOf(table, storyteller.token, 1);
			expect(seat?.cardWaiting).toBeUndefined();
			expect(seat?.cardReplied).toBe(true);
			// The storyteller places reminders by hand; nothing is added for them.
			expect(seat?.reminders ?? []).toEqual([]);
			expect(JSON.stringify(stView)).not.toContain(ines.seatId);
		}

		const inesView = viewOf(table, ines.token);
		expect(inesView.nightCards?.[0]?.status).toBe("answered");
		expect(inesView.nightCards?.[0]?.answers).toHaveLength(1);
		expect(inesView.nightCards?.[0]?.answers?.[0]).toMatchObject({
			name: "Ines",
			message: reply,
		});
		expect(inesView.nightCards?.[0]?.recipients).toBeUndefined();
		const inesText = JSON.stringify(inesView);
		expect(inesText).not.toMatch(
			/cardWaiting|cardReplied|"recipients"|"recipientPlayerIds"/,
		);
		expect(inesText).not.toContain(ines.seatId);

		for (const outsider of [juno, teo, bram, wren, sora]) {
			const view = viewOf(table, outsider.token);
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			const text = JSON.stringify(view);
			expect(text).not.toMatch(
				/nightCards|cardWaiting|cardReplied|"answers"|"kind":"player"|"kind":"icon"/,
			);
		}
		expect(JSON.stringify(table.publicState())).not.toMatch(
			/nightCards|cardWaiting|cardReplied|"answers"/,
		);

		// The reply is still the latest storyteller action to undo, not a new one.
		const pending = latestAction(table, st.token);
		expect(pending.type).toBe("night-card.send");

		const before = {
			st: table.viewFor(st.token),
			quinn: table.viewFor(quinn.token),
			ines: table.viewFor(ines.token),
			juno: table.viewFor(juno.token),
			sora: table.viewFor(sora.token),
			public: table.publicState(),
		};
		table.close();

		const events = storedEvents(dataDir);
		const replyEvent = events.find(
			(event) => event.type === "night-card.reply",
		);
		expect(replyEvent?.payload).toMatchObject({
			actorSeatId: ines.seatId,
			actorName: "Ines",
			cardId,
			message: reply,
		});
		expect(JSON.stringify(replyEvent?.payload)).not.toContain('"seatNumber"');
		const replyAudience = JSON.stringify(replyEvent?.audience);
		expect(replyAudience).toContain("storyteller");
		expect(replyAudience).toContain("grimoire-access-spectators");
		expect(replyAudience).toContain(ines.seatId);
		expect(replyAudience).not.toContain(juno.seatId);
		expect(replyAudience).not.toContain(teo.seatId);
		expect(replyAudience).not.toContain(bram.seatId);
		expect(replyAudience).not.toContain(sora.seatId);
		expect(replyAudience).not.toContain('"all"');

		const openEvent = events.find((event) => event.type === "night-card.open");
		expect(openEvent?.payload).toMatchObject({
			actorSeatId: ines.seatId,
			actorName: "Ines",
			cardIds: [cardId],
		});
		expect(JSON.stringify(openEvent?.payload)).not.toContain('"seatNumber"');
		const openAudience = JSON.stringify(openEvent?.audience);
		expect(openAudience).toContain("storyteller");
		expect(openAudience).toContain(ines.seatId);
		expect(openAudience).not.toContain(teo.seatId);
		expect(openAudience).not.toContain('"all"');

		const sendEvent = events.find(
			(event) => event.type === "night-card.send",
		);
		expect(sendEvent?.payload).toMatchObject({ answerShape });
		expect(JSON.stringify(sendEvent?.payload)).not.toContain('"seatNumber"');

		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(reopened.viewFor(st.token))).toEqual(before.st);
			expect(withoutDisconnectMarks(reopened.viewFor(quinn.token))).toEqual(before.quinn);
			expect(withoutDisconnectMarks(reopened.viewFor(ines.token))).toEqual(before.ines);
			expect(withoutDisconnectMarks(reopened.viewFor(juno.token))).toEqual(before.juno);
			expect(withoutDisconnectMarks(reopened.viewFor(sora.token))).toEqual(before.sora);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(before.public);

			const latest = latestAction(reopened, st.token);
			expect(latest.seq).toBe(sendEvent?.seq);
			expect(
				reopened.command(st.token, {
					type: "undo",
					payload: { seq: latest.seq },
					clientMessageId: "undo-send",
				}),
			).toMatchObject({ ok: true });
			for (const token of [st.token, quinn.token, ines.token]) {
				const text = JSON.stringify(withoutDisconnectMarks(viewOf(reopened, token)));
				expect(text).not.toMatch(
					/nightCards|cardWaiting|cardReplied|"answers"|Make a choice/,
				);
			}
			for (const token of [juno.token, teo.token, sora.token]) {
				expect(
					Object.hasOwn(viewOf(reopened, token), "nightCards"),
				).toBe(false);
			}
		} finally {
			reopened.close();
		}
	});

	it("keeps each recipient's answer and history private when one card goes to several recipients", () => {
		const dataDir = tempDataDir();
		const { table, st, quinn, ines, teo, juno, sora } = setup({ dataDir });
		startNight(table, st);
		const card = sendCard(table, st, {
			recipientNames: [ines.name, teo.name],
		});
		const cardId = card.id;
		expect(card.recipients).toEqual([
			{ name: "Ines", seatNumber: 1 },
			{ name: "Teo", seatNumber: 3 },
		]);

		for (const player of [ines, teo]) {
			expect(
				table.command(player.token, {
					type: "night-card.open",
					payload: { cardIds: [cardId] },
					clientMessageId: `open-${player.name}`,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			table.command(ines.token, {
				type: "night-card.reply",
				payload: { cardId, message: [{ kind: "icon", icon: "yes" }] },
				clientMessageId: "reply-ines",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(teo.token, {
				type: "night-card.reply",
				payload: { cardId, message: [{ kind: "icon", icon: "no" }] },
				clientMessageId: "reply-teo",
			}),
		).toMatchObject({ ok: true });

		for (const storyteller of [st, quinn]) {
			const answers = viewOf(table, storyteller.token).nightCards?.[0]?.answers;
			expect(answers).toHaveLength(2);
			expect(answers?.[0]).toMatchObject({
				name: "Ines",
				message: [{ kind: "icon", icon: "yes" }],
			});
			expect(answers?.[1]).toMatchObject({
				name: "Teo",
				message: [{ kind: "icon", icon: "no" }],
			});
			expect(seatOf(table, storyteller.token, 1)?.cardReplied).toBe(true);
			expect(seatOf(table, storyteller.token, 3)?.cardReplied).toBe(true);
		}

		const inesView = viewOf(table, ines.token);
		expect(inesView.nightCards?.[0]?.status).toBe("answered");
		expect(inesView.nightCards?.[0]?.answers).toHaveLength(1);
		expect(inesView.nightCards?.[0]?.answers?.[0]).toMatchObject({
			name: "Ines",
			message: [{ kind: "icon", icon: "yes" }],
		});
		const inesCards = JSON.stringify(inesView.nightCards);
		expect(inesCards).not.toContain("Teo");
		expect(inesCards).not.toContain('"icon":"no"');
		expect(inesCards).not.toContain(teo.seatId);
		expect(inesCards).not.toContain("recipients");
		expect(inesCards).not.toContain("recipientPlayerIds");

		const teoView = viewOf(table, teo.token);
		expect(teoView.nightCards?.[0]?.status).toBe("answered");
		expect(teoView.nightCards?.[0]?.answers).toHaveLength(1);
		expect(teoView.nightCards?.[0]?.answers?.[0]).toMatchObject({
			name: "Teo",
			message: [{ kind: "icon", icon: "no" }],
		});
		const teoCards = JSON.stringify(teoView.nightCards);
		expect(teoCards).not.toContain("Ines");
		expect(teoCards).not.toContain('"icon":"yes"');
		expect(teoCards).not.toContain(ines.seatId);
		expect(teoCards).not.toContain("recipients");
		expect(teoCards).not.toContain("recipientPlayerIds");

		for (const outsider of [juno, sora]) {
			const view = viewOf(table, outsider.token);
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			expect(JSON.stringify(view)).not.toMatch(
				/nightCards|cardWaiting|cardReplied|"answers"/,
			);
		}
		expect(JSON.stringify(table.publicState())).not.toMatch(
			/nightCards|cardWaiting|cardReplied|"answers"/,
		);
		table.close();
	});

	it("projects replies, status and the replied overlay only to the right viewers", () => {
		const base: FullTableState = {
			tableId: "tbl-replies",
			gameId: "game-replies",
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
			nightNumber: 1,
			nightCards: [
				{
					id: "card-1",
					nightNumber: 1,
					recipientPlayerIds: ["p-ines"],
					message: [{ kind: "card", heading: "Make a choice", values: [] }],
					answerShape: { pickCount: 2, notYourself: true },
					openedBy: ["p-ines"],
					answers: [
						{
							id: "answer-1",
							playerId: "p-ines",
							message: [
								{ kind: "player", name: "Teo" },
								{ kind: "player", name: "Juno" },
							],
						},
					],
				},
			],
		};

		const storyteller = projectTableView(base, {
			role: "storyteller",
			seatId: "st-rae",
		}) as unknown as AnyView;
		expect(storyteller.nightNumber).toBe(1);
		expect(storyteller.nightCards?.[0]?.status).toBe("answered");
		expect(storyteller.nightCards?.[0]?.answerShape).toEqual({
			pickCount: 2,
			notYourself: true,
		});
		expect(storyteller.nightCards?.[0]?.answers).toEqual([
			{
				id: "answer-1",
				name: "Ines",
				message: [
					{ kind: "player", name: "Teo" },
					{ kind: "player", name: "Juno" },
				],
			},
		]);
		expect(storyteller.nightCards?.[0]?.recipients).toEqual([
			{ name: "Ines", seatNumber: 1 },
		]);
		expect(
			storyteller.seats?.find((seat) => seat.seatNumber === 1)?.cardReplied,
		).toBe(true);
		expect(
			storyteller.seats?.find((seat) => seat.seatNumber === 1)?.cardWaiting,
		).toBeUndefined();
		expect(
			storyteller.seats?.find((seat) => seat.seatNumber === 3)?.cardWaiting,
		).toBeUndefined();
		expect(JSON.stringify(storyteller)).not.toMatch(
			/p-ines|recipientPlayerIds/,
		);

		const grimoireSpectator = projectTableView(
			{ ...base, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		) as unknown as AnyView;
		expect(grimoireSpectator.nightCards?.[0]?.status).toBe("answered");
		expect(grimoireSpectator.nightCards?.[0]?.answers).toEqual([
			{
				id: "answer-1",
				name: "Ines",
				message: [
					{ kind: "player", name: "Teo" },
					{ kind: "player", name: "Juno" },
				],
			},
		]);
		expect(JSON.stringify(grimoireSpectator)).not.toContain("p-ines");
		expect(
			grimoireSpectator.seats?.find((seat) => seat.seatNumber === 1)
				?.cardWaiting,
		).toBeUndefined();
		expect(
			grimoireSpectator.seats?.find((seat) => seat.seatNumber === 1)
				?.cardReplied,
		).toBeUndefined();

		for (const grimoireAccess of ["ask", "no"] as const) {
			const spectator = projectTableView(
				{ ...base, grimoireAccess },
				{ role: "spectator", seatId: "sp-sora" },
			);
			const text = JSON.stringify(spectator);
			expect(text).not.toMatch(
				/nightCards|cardWaiting|cardReplied|answer|Make a choice|p-ines/,
			);
		}

		const recipient = projectTableView(base, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		}) as unknown as AnyView;
		expect(recipient.nightNumber).toBe(1);
		expect(recipient.nightCards?.[0]?.status).toBe("answered");
		expect(recipient.nightCards?.[0]?.answers).toEqual([
			{
				id: "answer-1",
				name: "Ines",
				message: [
					{ kind: "player", name: "Teo" },
					{ kind: "player", name: "Juno" },
				],
			},
		]);
		expect(recipient.nightCards?.[0]?.recipients).toBeUndefined();
		const recipientText = JSON.stringify(recipient);
		expect(recipientText).not.toMatch(
			/p-ines|cardWaiting|cardReplied|recipientPlayerIds/,
		);

		const otherPlayer = projectTableView(base, {
			role: "player",
			seatId: "p-teo",
			seatNumber: 3,
		});
		const otherText = JSON.stringify(otherPlayer);
		expect(otherText).not.toMatch(
			/nightCards|cardWaiting|cardReplied|answer|Make a choice|p-ines/,
		);

		const publicView = JSON.stringify(
			projectTableView(base, { role: "public" }),
		);
		expect(publicView).not.toMatch(
			/nightCards|cardWaiting|cardReplied|answer|Make a choice|p-ines/,
		);

		// The overlay follows the latest card: an answered card followed by a
		// new waiting card shows purple waiting again.
		const withNewerCard = projectTableView(
			{
				...base,
				nightCards: [
					...(base.nightCards ?? []),
					{
						id: "card-2",
						nightNumber: 1,
						recipientPlayerIds: ["p-ines"],
						message: [{ kind: "icon", icon: "yes" }],
					},
				],
			},
			{ role: "storyteller", seatId: "st-rae" },
		) as unknown as AnyView;
		const seatOne = withNewerCard.seats?.find(
			(seat) => seat.seatNumber === 1,
		);
		expect(seatOne?.cardWaiting).toBe(true);
		expect(seatOne?.cardReplied).toBeUndefined();
	});

	it("validates only answer shape: pick count, not yourself and malformed replies", () => {
		const dataDir = tempDataDir();
		const { table, st, ines, juno, teo, bram, wren } = setup({ dataDir });
		startNight(table, st);
		const shaped = sendCard(table, st, {
			recipientNames: [ines.name],
			answerShape: { pickCount: 2, notYourself: true },
		});
		const shapedId = shaped.id;
		const plain = sendCard(table, st, {
			recipientNames: [teo.name],
			message: [{ kind: "icon", icon: "yes" }],
		});
		const plainId = plain.id;
		const otherPlain = sendCard(table, st, {
			recipientNames: [bram.name],
			message: [{ kind: "icon", icon: "yes" }],
		});
		const otherPlainId = otherPlain.id;

		const badReplies: Array<[string, unknown]> = [
			["empty", []],
			["not-array", "no"],
			["null", null],
			["unknown-icon", [{ kind: "icon", icon: "maybe" }]],
			["storyteller-only-icon", [{ kind: "icon", icon: "good" }]],
			[
				"card-chip",
				[{ kind: "card", heading: "Make a choice", values: [] }],
			],
			["unknown-player", [{ kind: "player", name: "Nobody" }]],
			["unseated-player", [{ kind: "player", name: wren.name }]],
			[
				"self-pick",
				[
					{ kind: "player", name: ines.name },
					{ kind: "player", name: juno.name },
				],
			],
			["too-few-picks", [{ kind: "player", name: juno.name }]],
			[
				"too-many-picks",
				[
					{ kind: "player", name: juno.name },
					{ kind: "player", name: teo.name },
					{ kind: "player", name: bram.name },
				],
			],
			["blank-text", [{ kind: "text", text: "   " }]],
			[
				"no-picks-for-pick-count",
				[{ kind: "icon", icon: "got-it" }],
			],
		];
		for (const [index, [label, message]] of badReplies.entries()) {
			expect(
				table.command(ines.token, {
					type: "night-card.reply",
					payload: { cardId: shapedId, message },
					clientMessageId: `bad-answer-${index}`,
				}),
				label,
			).toMatchObject({ ok: false, code: "INVALID_ANSWER" });
		}
		expect(
			viewOf(table, st.token).nightCards?.find((card) => card.id === shapedId)
				?.answers,
		).toBeUndefined();
		expect(JSON.stringify(viewOf(table, st.token))).not.toContain(
			'"kind":"player"',
		);

		// A reply with the requested shape is accepted.
		expect(
			table.command(ines.token, {
				type: "night-card.reply",
				payload: {
					cardId: shapedId,
					message: [
						{ kind: "player", name: juno.name },
						{ kind: "player", name: teo.name },
					],
				},
				clientMessageId: "good-shape",
			}),
		).toMatchObject({ ok: true });

		// Cards without an answer shape accept icons, characters and custom text.
		expect(
			table.command(teo.token, {
				type: "night-card.reply",
				payload: {
					cardId: plainId,
					message: [{ kind: "icon", icon: "got-it" }],
				},
				clientMessageId: "plain-icon",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(bram.token, {
				type: "night-card.reply",
				payload: {
					cardId: otherPlainId,
					message: [
						{ kind: "character", name: "Hero" },
						{ kind: "text", text: "Noted" },
					],
				},
				clientMessageId: "plain-text",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(teo.token, {
				type: "night-card.reply",
				payload: {
					cardId: plainId,
					message: [{ kind: "player", name: "Nobody" }],
				},
				clientMessageId: "plain-bad-player",
			}),
		).toMatchObject({ ok: false, code: "INVALID_ANSWER" });

		const stCards = viewOf(table, st.token).nightCards ?? [];
		expect(
			stCards.find((card) => card.id === shapedId)?.answers?.[0]?.message,
		).toEqual([
			{ kind: "player", name: juno.name },
			{ kind: "player", name: teo.name },
		]);
		expect(
			stCards.find((card) => card.id === plainId)?.answers?.[0]?.message,
		).toEqual([{ kind: "icon", icon: "got-it" }]);
		expect(
			stCards.find((card) => card.id === otherPlainId)?.answers?.[0]?.message,
		).toEqual([
			{ kind: "character", name: "Hero" },
			{ kind: "text", text: "Noted" },
		]);
		table.close();
	});

	it("projects the current night number to players so tonight's cards can be reopened until the next dusk", () => {
		const dataDir = tempDataDir();
		const { table, st, ines } = setup({ dataDir });
		expect(viewOf(table, ines.token).nightNumber).toBe(0);
		startNight(table, st);
		expect(viewOf(table, ines.token).nightNumber).toBe(1);
		expect(viewOf(table, st.token).nightNumber).toBe(1);
		expect(
			table.command(st.token, {
				type: "phase.set",
				payload: { phase: "day" },
				clientMessageId: "day",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, ines.token).nightNumber).toBe(1);
		expect(
			table.command(st.token, {
				type: "phase.set",
				payload: { phase: "night" },
				clientMessageId: "night-2",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, ines.token).nightNumber).toBe(2);
		table.close();
	});
});
