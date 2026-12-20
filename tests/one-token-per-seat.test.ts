import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { CharacterToken } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";

const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "outsider",
};
const COOK: CharacterToken = { id: "cook", name: "Cook", type: "townsfolk" };
const PEEPING_TOM: CharacterToken = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "townsfolk",
};

type SeatView = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	[key: string]: unknown;
};

type TableView = {
	distributed?: boolean;
	seats: SeatView[];
	notice?: { kind: string; character?: CharacterToken; alignment?: string | null };
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-one-token-"));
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

function setup(options: { dataDir?: string } = {}) {
	const table = createTable({
		name: "Thornfield",
		seatCount: 5,
		...(options.dataDir ? { dataDir: options.dataDir } : {}),
	});
	const join = (
		name: string,
		role: "storyteller" | "player" | "spectator",
		hostToken?: string,
	) => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error(result.message);
		return result;
	};
	const st = join("Rae", "storyteller", table.hostToken);
	const ines = join("Ines", "player");
	const teo = join("Teo", "player");
	const sora = join("Sora", "spectator");
	expect(table.claimSeat(ines.token, 1)).toMatchObject({ ok: true });
	expect(table.claimSeat(teo.token, 2)).toMatchObject({ ok: true });
	return { table, st, ines, teo, sora };
}

let counter = 0;

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
) {
	counter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `one-token-${counter}`,
	});
}

function viewOf(table: Table, token: string): TableView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as TableView;
}

function seatAt(view: TableView, seatNumber: number): SeatView {
	const seat = view.seats.find((candidate) => candidate.seatNumber === seatNumber);
	if (!seat) throw new Error(`missing seat ${seatNumber}`);
	return seat;
}

function youAreMessage(character: CharacterToken) {
	return [
		{
			kind: "card",
			heading: "You are",
			values: [
				{
					kind: "character",
					id: character.id,
					name: character.name,
					type: character.type,
				},
			],
		},
	];
}

describe("one character token per seat", () => {
	it("stores one token per seat with no Shown token in events or views", () => {
		const dataDir = tempDataDir();
		const { table, st, ines } = setup({ dataDir });
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });

		const stView = viewOf(table, st.token);
		expect(seatAt(stView, 1).character).toEqual(ALCOHOLIC);
		expect(Object.hasOwn(seatAt(stView, 1), "shownCharacter")).toBe(false);
		expect(Object.hasOwn(seatAt(stView, 2), "shownCharacter")).toBe(false);
		expect(JSON.stringify(stView)).not.toContain('"shownCharacter"');

		const before = viewOf(table, ines.token);
		expect(Object.hasOwn(seatAt(before, 1), "shownCharacter")).toBe(false);
		table.close();

		const events = storedEvents(dataDir);
		const assign = events.find((event) => event.type === "character.assign");
		expect(assign?.payload).toMatchObject({
			seatNumber: 1,
			officialToken: ALCOHOLIC,
		});
		expect(Object.hasOwn(assign?.payload ?? {}, "shownToken")).toBe(false);
	});

	it("on Distribute shows a player the character from the card they were sent, or their seat's real token if none", () => {
		const dataDir = tempDataDir();
		const { table, st, ines, teo, sora } = setup({ dataDir });
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "night-card.send", {
				recipientNames: ["Ines"],
				message: youAreMessage(PEEPING_TOM),
			}),
		).toMatchObject({ ok: true });

		// Before Distribute the card is visible but no seat character is shown.
		const before = JSON.stringify(viewOf(table, ines.token));
		expect(before).not.toContain("Alcoholic");
		expect(before).not.toContain('"shownCharacter"');

		expect(send(table, st.token, "distribute")).toMatchObject({ ok: true });
		const inesView = viewOf(table, ines.token);
		expect(seatAt(inesView, 1).shownCharacter).toEqual(PEEPING_TOM);
		expect(Object.hasOwn(seatAt(inesView, 1), "character")).toBe(false);
		expect(JSON.stringify(inesView)).not.toContain("Alcoholic");

		const teoView = viewOf(table, teo.token);
		expect(seatAt(teoView, 2).shownCharacter).toEqual(COOK);
		expect(seatAt(teoView, 1).shownCharacter).toBeUndefined();
		expect(JSON.stringify(teoView)).not.toContain("Peeping Tom");
		expect(JSON.stringify(teoView)).not.toContain("Alcoholic");

		const specSerialized = JSON.stringify(viewOf(table, sora.token));
		for (const hidden of [
			"Peeping Tom",
			"peeping-tom",
			"Alcoholic",
			"alcoholic",
			"Cook",
			"cook",
		]) {
			expect(specSerialized, `leaked ${hidden}`).not.toContain(hidden);
		}

		const stView = viewOf(table, st.token);
		expect(seatAt(stView, 1).character).toEqual(ALCOHOLIC);
		expect(Object.hasOwn(seatAt(stView, 1), "shownCharacter")).toBe(false);
		table.close();

		// The card and the single token rebuild from the saved log.
		const reopened = createTable({ name: "Thornfield", seatCount: 5, dataDir });
		try {
			const rebuilt = reopened.viewFor(ines.token) as unknown as TableView;
			expect(seatAt(rebuilt, 1).shownCharacter).toEqual(PEEPING_TOM);
			const rebuiltSt = reopened.viewFor(st.token) as unknown as TableView;
			expect(seatAt(rebuiltSt, 1).character).toEqual(ALCOHOLIC);
			expect(Object.hasOwn(seatAt(rebuiltSt, 1), "shownCharacter")).toBe(
				false,
			);
		} finally {
			reopened.close();
		}
	});

	it("keeps the player's perceived card character in character-change notices instead of the real token", () => {
		const dataDir = tempDataDir();
		const { table, st, ines, teo } = setup({ dataDir });
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 1,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "night-card.send", {
				recipientNames: ["Ines"],
				message: youAreMessage(PEEPING_TOM),
			}),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "distribute")).toMatchObject({ ok: true });

		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 1,
				character: COOK,
				notify: true,
			}),
		).toMatchObject({ ok: true });
		const inesView = viewOf(table, ines.token);
		expect(seatAt(inesView, 1).shownCharacter).toEqual(PEEPING_TOM);
		expect(inesView.notice).toEqual({
			kind: "character",
			character: PEEPING_TOM,
		});
		const serialized = JSON.stringify(inesView);
		expect(serialized).not.toContain("Cook");
		expect(serialized).not.toContain("cook");
		expect(serialized).not.toContain("Alcoholic");
		const teoView = viewOf(table, teo.token);
		expect(teoView.notice).toBeUndefined();
		expect(JSON.stringify(teoView)).not.toContain("Peeping Tom");
		table.close();
	});
});
