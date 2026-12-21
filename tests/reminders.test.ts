import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
	type CharacterToken,
	type FullTableState,
	projectTableView,
	type SeatReminder,
} from "../packages/engine/src/index.js";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";
import { withoutDisconnectMarks } from "./helpers/views.js";

const CLAIRVOYANT: CharacterToken = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
};
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
};
const TOXIN_MIXER: CharacterToken = {
	id: "toxin-mixer",
	name: "Toxin Mixer",
	type: "minion",
};

type ReminderInput = {
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

const REMINDER_COMMANDS = [
	"reminder.add",
	"reminder.move",
	"reminder.remove",
] as const;

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-reminders-"));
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

function setup(options: { seatCount?: number; dataDir: string }) {
	const table = createTable({
		name: "Thornfield",
		seatCount: options.seatCount ?? 5,
		dataDir: options.dataDir,
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	const player = table.join({ name: "Ines", role: "player" });
	const spectator = table.join({ name: "Sora", role: "player" });
	if (!storyteller.ok || !player.ok || !spectator.ok) {
		throw new Error("join failed");
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		playerToken: player.token,
		spectatorToken: spectator.token,
	};
}

function addReminder(
	table: Table,
	token: string,
	seatNumber: number,
	reminder: ReminderInput,
	clientMessageId: string,
) {
	return table.command(token, {
		type: "reminder.add",
		payload: { seatNumber, reminder },
		clientMessageId,
	});
}

function latestAction(table: Table, token: string) {
	const pending = table.pendingUndo(token);
	expect(pending.ok).toBe(true);
	if (!pending.ok || !pending.action) {
		throw new Error("expected a pending undo action");
	}
	return pending.action;
}

function seatView(table: Table, token: string, seatNumber: number) {
	return table
		.viewFor(token)
		?.seats.find((seat) => seat.seatNumber === seatNumber);
}

describe("M1a.4 reminders: command list and storage", () => {
	it("registers reminder.add, reminder.move and reminder.remove as storyteller commands", () => {
		const commands = listCommands();
		for (const type of REMINDER_COMMANDS) {
			expect(commands).toContainEqual({ type, role: "storyteller" });
		}
	});

	it("adds, moves and removes reminders on any seat, logs them and rebuilds from the log", () => {
		const dataDir = tempDataDir();
		const { table, stToken, stSeatId, playerToken, spectatorToken } = setup({
			seatCount: 5,
			dataDir,
		});

		expect(
			addReminder(
				table,
				stToken,
				1,
				{
					kind: "character",
					text: "Red Herring",
					sourceCharacterId: "clairvoyant",
				},
				"add-red",
			),
		).toMatchObject({ ok: true });
		expect(
			addReminder(
				table,
				stToken,
				1,
				{ kind: "custom", text: "Checked 2" },
				"add-checked",
			),
		).toMatchObject({ ok: true });
		// Empty seats accept reminders too.
		expect(
			addReminder(
				table,
				stToken,
				3,
				{
					kind: "global",
					text: "Is The Alcoholic",
					sourceCharacterId: "alcoholic",
				},
				"add-global",
			),
		).toMatchObject({ ok: true });

		const seat1Reminders = seatView(table, stToken, 1)?.reminders ?? [];
		expect(seat1Reminders).toHaveLength(2);
		const [redReminder, checkedReminder] = seat1Reminders;
		expect(redReminder).toMatchObject({
			kind: "character",
			text: "Red Herring",
			sourceCharacterId: "clairvoyant",
		});
		expect(checkedReminder).toMatchObject({
			kind: "custom",
			text: "Checked 2",
		});
		expect(typeof redReminder.id).toBe("string");
		expect(redReminder.id.length).toBeGreaterThan(0);
		expect(checkedReminder.id).not.toBe(redReminder.id);
		const seat3Reminders = seatView(table, stToken, 3)?.reminders ?? [];
		expect(seat3Reminders).toHaveLength(1);
		const globalReminder = seat3Reminders[0];
		expect(globalReminder).toMatchObject({
			kind: "global",
			text: "Is The Alcoholic",
			sourceCharacterId: "alcoholic",
		});
		expect(seatView(table, stToken, 2)?.reminders).toBeUndefined();

		// Move a reminder to another seat.
		expect(
			table.command(stToken, {
				type: "reminder.move",
				payload: { reminderId: checkedReminder.id, seatNumber: 3 },
				clientMessageId: "move-custom",
			}),
		).toMatchObject({ ok: true });
		expect(seatView(table, stToken, 1)?.reminders).toEqual([redReminder]);
		expect(
			(seatView(table, stToken, 3)?.reminders ?? []).map(
				(reminder) => reminder.id,
			),
		).toEqual([globalReminder.id, checkedReminder.id]);

		expect(
			table.command(stToken, {
				type: "reminder.move",
				payload: { reminderId: redReminder.id, seatNumber: 2 },
				clientMessageId: "move-red",
			}),
		).toMatchObject({ ok: true });
		expect(seatView(table, stToken, 1)?.reminders).toBeUndefined();
		expect(seatView(table, stToken, 2)?.reminders).toEqual([redReminder]);

		// Remove a reminder.
		expect(
			table.command(stToken, {
				type: "reminder.remove",
				payload: { reminderId: redReminder.id },
				clientMessageId: "remove-red",
			}),
		).toMatchObject({ ok: true });
		expect(seatView(table, stToken, 2)?.reminders).toBeUndefined();

		// Invalid reminders and seats are rejected.
		expect(
			addReminder(
				table,
				stToken,
				99,
				{ kind: "custom", text: "oops" },
				"bad-seat",
			),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			addReminder(
				table,
				stToken,
				1,
				{ kind: "nonsense" as ReminderInput["kind"], text: "oops" },
				"bad-kind",
			),
		).toMatchObject({ ok: false, code: "INVALID_REMINDER" });
		expect(
			table.command(stToken, {
				type: "reminder.move",
				payload: { reminderId: "missing", seatNumber: 1 },
				clientMessageId: "move-missing",
			}),
		).toMatchObject({ ok: false, code: "INVALID_REMINDER" });
		expect(
			table.command(stToken, {
				type: "reminder.move",
				payload: { reminderId: checkedReminder.id, seatNumber: 99 },
				clientMessageId: "move-bad-seat",
			}),
		).toMatchObject({ ok: false, code: "INVALID_SEAT" });
		expect(
			table.command(stToken, {
				type: "reminder.remove",
				payload: { reminderId: "missing" },
				clientMessageId: "remove-missing",
			}),
		).toMatchObject({ ok: false, code: "INVALID_REMINDER" });

		// Non-storytellers cannot run reminder commands.
		for (const token of [playerToken, spectatorToken]) {
			expect(
				addReminder(
					table,
					token,
					1,
					{ kind: "custom", text: "nope" },
					"forbidden-add",
				),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				table.command(token, {
					type: "reminder.move",
					payload: { reminderId: checkedReminder.id, seatNumber: 1 },
					clientMessageId: "forbidden-move",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				table.command(token, {
					type: "reminder.remove",
					payload: { reminderId: checkedReminder.id },
					clientMessageId: "forbidden-remove",
				}),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
		}

		const beforeClose = table.viewFor(stToken);
		const beforePlayer = table.viewFor(playerToken);
		const beforePublic = table.publicState();
		const pending = latestAction(table, stToken);
		expect(pending.type).toBe("reminder.remove");
		expect(pending.actorName).toBe("Rae");
		expect(pending.description).toContain("Rae");
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		const reminderEvents = events.filter((event) =>
			event.type.startsWith("reminder."),
		);
		expect(reminderEvents.map((event) => event.type)).toEqual([
			"reminder.add",
			"reminder.add",
			"reminder.add",
			"reminder.move",
			"reminder.move",
			"reminder.remove",
		]);
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
		expect(events.map((event) => event.seq)).toEqual(
			events.map((_, index) => index),
		);
		for (const event of reminderEvents) {
			expect(event.payload).toMatchObject({
				actorName: "Rae",
				actorSeatId: stSeatId,
			});
			expect(JSON.stringify(event.audience)).toContain("storyteller");
		}
		expect(reminderEvents[0].payload).toMatchObject({
			seatNumber: 1,
			reminder: {
				id: redReminder.id,
				kind: "character",
				text: "Red Herring",
				sourceCharacterId: "clairvoyant",
			},
		});
		expect(reminderEvents[3].payload).toMatchObject({
			reminderId: checkedReminder.id,
			seatNumber: 3,
		});
		expect(reminderEvents[5].payload).toMatchObject({
			reminderId: redReminder.id,
		});

		// Reopen rebuilds the same state from the log, and undo restores the removal.
		const reopened = createTable({ dataDir });
		try {
			expect(withoutDisconnectMarks(reopened.viewFor(stToken))).toEqual(beforeClose);
			expect(withoutDisconnectMarks(reopened.viewFor(playerToken))).toEqual(beforePlayer);
			expect(withoutDisconnectMarks(reopened.publicState())).toEqual(beforePublic);
			const removed = latestAction(reopened, stToken);
			expect(removed.type).toBe("reminder.remove");
			expect(
				reopened.command(stToken, {
					type: "undo",
					payload: { seq: removed.seq },
					clientMessageId: "undo-remove",
				}),
			).toMatchObject({ ok: true });
			expect(seatView(reopened, stToken, 2)?.reminders).toEqual([
				redReminder,
			]);
		} finally {
			reopened.close();
		}
	});

	it("enforces custom note limits", () => {
		const dataDir = tempDataDir();
		const { table, stToken } = setup({ seatCount: 5, dataDir });
		const sixteen = "1234567890abcdef";
		expect(sixteen).toHaveLength(16);

		expect(
			addReminder(
				table,
				stToken,
				1,
				{ kind: "custom", text: sixteen },
				"custom-16",
			),
		).toMatchObject({ ok: true });
		expect(
			addReminder(
				table,
				stToken,
				1,
				{ kind: "custom", text: `${sixteen}x` },
				"custom-17",
			),
		).toMatchObject({ ok: false, code: "INVALID_REMINDER" });
		for (const empty of ["", "   "]) {
			expect(
				addReminder(
					table,
					stToken,
					1,
					{ kind: "custom", text: empty },
					"custom-empty",
				),
			).toMatchObject({ ok: false, code: "INVALID_REMINDER" });
		}
		expect(seatView(table, stToken, 1)?.reminders).toMatchObject([
			{ kind: "custom", text: sixteen },
		]);
		expect(seatView(table, stToken, 1)?.reminders).toHaveLength(1);
		table.close();
	});

	it("stores reminder effect flags without changing tokens, alignment or other state", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			seatCount: 5,
			dataDir,
		});
		expect(
			table.command(stToken, {
				type: "character.assign",
				payload: {
					seatNumber: 1,
					character: CLAIRVOYANT,
				},
				clientMessageId: "assign-1",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(stToken, {
				type: "character.assign",
				payload: { seatNumber: 2, character: TOXIN_MIXER },
				clientMessageId: "assign-2",
			}),
		).toMatchObject({ ok: true });

		const seatSnapshot = (token: string) =>
			JSON.stringify(
				table
					.viewFor(token)
					?.seats.map(({ seatNumber, character }) => ({
						seatNumber,
						character,
					})),
			);
		const tokensBefore = seatSnapshot(stToken);
		const publicBefore = JSON.stringify(table.publicState());
		const playerBefore = JSON.stringify(table.viewFor(playerToken));
		const spectatorBefore = JSON.stringify(table.viewFor(spectatorToken));

		const effects = {
			voteMultiplier: 3,
			isCharacter: "alcoholic",
			public: true,
		};
		expect(
			addReminder(
				table,
				stToken,
				1,
				{
					kind: "character",
					text: "3 Votes",
					sourceCharacterId: "poboy",
					effects,
				},
				"effect-add",
			),
		).toMatchObject({ ok: true });
		const negative = { voteMultiplier: -1 };
		expect(
			addReminder(
				table,
				stToken,
				2,
				{
					kind: "character",
					text: "Negative Vote",
					sourceCharacterId: "bandit",
					effects: negative,
				},
				"effect-add-2",
			),
		).toMatchObject({ ok: true });

		expect(seatView(table, stToken, 1)?.reminders).toMatchObject([
			{
				kind: "character",
				text: "3 Votes",
				effects,
			},
		]);
		expect(seatView(table, stToken, 2)?.reminders).toMatchObject([
			{
				kind: "character",
				text: "Negative Vote",
				effects: negative,
			},
		]);
		expect(seatSnapshot(stToken)).toBe(tokensBefore);
		expect(JSON.stringify(table.publicState())).toBe(publicBefore);
		expect(JSON.stringify(table.viewFor(playerToken))).toBe(playerBefore);
		expect(JSON.stringify(table.viewFor(spectatorToken))).toBe(
			spectatorBefore,
		);
		const gameId = table.gameId;
		table.close();

		const events = storedEvents(dataDir);
		const addEvents = events.filter(
			(event) => event.type === "reminder.add",
		);
		expect(addEvents).toHaveLength(2);
		expect(addEvents[0].payload.reminder).toMatchObject({
			text: "3 Votes",
			effects,
		});
		expect(addEvents[1].payload.reminder).toMatchObject({
			text: "Negative Vote",
			effects: negative,
		});
		expect(events.every((event) => event.gameId === gameId)).toBe(true);
	});
});

describe("M1a.4 reminders: players receive no reminders", () => {
	const reminderTexts = ["Red Herring", "Checked 2", "3 Votes"];

	it("projects reminders only to storytellers, never to players, spectators or public viewers", () => {
		const reminders: SeatReminder[] = [
			{
				id: "rem-1",
				kind: "character",
				text: "Red Herring",
				sourceCharacterId: "clairvoyant",
			},
			{
				id: "rem-2",
				kind: "custom",
				text: "Checked 2",
			},
			{
				id: "rem-3",
				kind: "character",
				text: "3 Votes",
				effects: { voteMultiplier: 3 },
			},
		];
		const emptySeatNote: SeatReminder[] = [
			{ id: "rem-4", kind: "custom", text: "Empty seat note" },
		];
		const state: FullTableState = {
			tableId: "tbl-reminders",
			gameId: "game-reminders",
			name: "Thornfield",
			scriptName: "Issues Arising",
			seatCount: 5,
			participants: [
				{
					seatId: "st-secret",
					name: "Rae",
					role: "storyteller",
					seatNumber: null,
				},
				...["Ines", "Teo", "Juno", "Bram", "Odile"].map(
					(name, index) => ({
						seatId: `p${index + 1}-secret`,
						name,
						role: "player" as const,
						seatNumber: index + 1,
					}),
				),
				{
					seatId: "sp-secret",
					name: "Sora",
					role: "spectator",
					seatNumber: null,
				},
			],
			seatTokens: new Map([[1, { officialToken: CLAIRVOYANT }]]),
			seatReminders: new Map<number, SeatReminder[]>([
				[1, reminders],
				[4, emptySeatNote],
			]),
		};

		const stView = projectTableView(state, {
			role: "storyteller",
			seatId: "st-secret",
		});
		expect(stView.seats[0]).toMatchObject({
			seatNumber: 1,
			reminders,
		});
		expect(stView.seats[3].reminders).toEqual(emptySeatNote);
		expect(Object.hasOwn(stView.seats[1], "reminders")).toBe(false);

		const terms = [
			...reminderTexts,
			"Empty seat note",
			"rem-1",
			"rem-2",
			"rem-3",
			"rem-4",
			'"reminders"',
			'"reminderId"',
			"voteMultiplier",
		];
		for (const viewer of [
			{
				role: "player" as const,
				seatId: "p1-secret",
				seatNumber: 1,
			},
			{
				role: "player" as const,
				seatId: "p-unseated",
				seatNumber: null,
			},
			{ role: "spectator" as const, seatId: "sp-secret" },
			{ role: "public" as const },
		]) {
			const view = projectTableView(state, viewer);
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "reminders")).toBe(false);
			}
			const serialized = JSON.stringify(view);
			for (const term of terms) {
				expect(serialized, `leaked ${term}`).not.toContain(term);
			}
		}
	});

	it("sends no reminders to players, spectators or public state", () => {
		const dataDir = tempDataDir();
		const { table, stToken, playerToken, spectatorToken } = setup({
			seatCount: 5,
			dataDir,
		});
		expect(
			addReminder(
				table,
				stToken,
				1,
				{ kind: "custom", text: "Checked 2" },
				"private-note",
			),
		).toMatchObject({ ok: true });
		expect(
			addReminder(
				table,
				stToken,
				2,
				{
					kind: "character",
					text: "Red Herring",
					sourceCharacterId: "clairvoyant",
					effects: { voteMultiplier: 3 },
				},
				"private-red",
			),
		).toMatchObject({ ok: true });

		for (const token of [playerToken, spectatorToken]) {
			const view = table.viewFor(token);
			expect(view).not.toBeNull();
			if (!view) continue;
			for (const seat of view.seats) {
				expect(Object.hasOwn(seat, "reminders")).toBe(false);
			}
			const serialized = JSON.stringify(view);
			for (const term of [
				...reminderTexts,
				'"reminders"',
				'"reminderId"',
				"voteMultiplier",
			]) {
				expect(serialized, `leaked ${term}`).not.toContain(term);
			}
		}
		const publicSerialized = JSON.stringify(table.publicState());
		for (const term of [
			...reminderTexts,
			'"reminders"',
			'"reminderId"',
		]) {
			expect(publicSerialized).not.toContain(term);
		}
		expect(table.viewFor(stToken)?.seats[0].reminders).toMatchObject([
			{ kind: "custom", text: "Checked 2" },
		]);
		table.close();
	});
});
