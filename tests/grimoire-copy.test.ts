import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FullTableState } from "../packages/engine/src/index.js";
import { projectTableView } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";

const root = resolve(import.meta.dirname, "..");
const packCharactersDir = resolve(root, "packs", "issues-arising", "characters");

type PackCharacter = {
	id: string;
	name: string;
	team: string;
	flags?: unknown;
};

type StoredEvent = {
	gameId: string;
	seq: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type JoinedPlayer = { token: string; seatId: string; name: string };

type AnyView = {
	seats?: Array<Record<string, unknown>>;
	nightCards?: Array<{
		id?: string;
		message?: unknown[];
		recipients?: unknown;
	}>;
	setup?: unknown;
	[key: string]: unknown;
};

const SPOOK = { id: "spook", name: "Spook", type: "henchman" } as const;
const DEVIL = { id: "devil", name: "Devil", type: "boss-monster" } as const;
const TOXIN_MIXER = {
	id: "toxin-mixer",
	name: "Toxin Mixer",
	type: "henchman",
} as const;
const HERO = { id: "hero", name: "Hero", type: "innocent" } as const;
const BOOKKEEPER = {
	id: "bookkeeper",
	name: "Bookkeeper",
	type: "innocent",
} as const;
const SWORDSMAN = {
	id: "swordsman",
	name: "Swordsman",
	type: "innocent",
} as const;
const PEEPING_TOM = {
	id: "peeping-tom",
	name: "Peeping Tom",
	type: "innocent",
} as const;
const BANDIT = { id: "bandit", name: "Bandit", type: "drifter" } as const;

type Token = { id: string; name: string; type: string };

function snapshot(overrides?: {
	seatTwoToken?: Token;
	reminderText?: string;
	bluffs?: Token[];
}) {
	return {
		seats: [
			{
				seatNumber: 1,
				character: SPOOK,
				reminders: [],
			},
			{
				seatNumber: 2,
				character: overrides?.seatTwoToken ?? DEVIL,
				reminders: [],
			},
			{
				seatNumber: 3,
				character: TOXIN_MIXER,
				reminders: [
					{
						text: overrides?.reminderText ?? "Poisoned",
						kind: "character",
					},
				],
			},
			{ seatNumber: 4, character: null, reminders: [] },
			{ seatNumber: 5, character: null, reminders: [] },
		],
		bluffs: overrides?.bluffs ?? [HERO, BOOKKEEPER, SWORDSMAN],
	};
}

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-grimoire-copy-"));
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
		role: "storyteller" | "player" | "spectator",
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
	const sora = join("Sora", "spectator");
	const assign = (
		seatNumber: number,
		character: Record<string, unknown> | null,
	) => {
		expect(
			table.command(st.token, {
				type: "character.assign",
				payload: { seatNumber, character },
				clientMessageId: `assign-${seatNumber}-${String(character?.id ?? "none")}`,
			}),
		).toMatchObject({ ok: true });
	};
	assign(1, SPOOK);
	assign(2, DEVIL);
	assign(3, TOXIN_MIXER);
	const addReminder = (seatNumber: number, text: string) => {
		expect(
			table.command(st.token, {
				type: "reminder.add",
				payload: {
					seatNumber,
					reminder: { kind: "character", text },
				},
				clientMessageId: `reminder-${seatNumber}-${text}`,
			}),
		).toMatchObject({ ok: true });
	};
	addReminder(3, "Poisoned");
	const setBluff = (slot: number, character: Record<string, unknown>) => {
		expect(
			table.command(st.token, {
				type: "bluff.set",
				payload: { slot, character },
				clientMessageId: `bluff-${slot}`,
			}),
		).toMatchObject({ ok: true });
	};
	setBluff(0, HERO);
	setBluff(1, BOOKKEEPER);
	setBluff(2, SWORDSMAN);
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
			payload: { seatNumbers: [1] },
			clientMessageId: "wake",
		}),
	).toMatchObject({ ok: true });
	return { table, st, quinn, ines, juno, teo, sora };
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as AnyView;
}

describe("M1c.4 grimoire copy: seed pack flag", () => {
	it("marks Spook with the grimoire signal flag and no other seed pack character", () => {
		const characters = readdirSync(packCharactersDir)
			.filter((file) => file.endsWith(".json"))
			.sort()
			.map(
				(file) =>
					JSON.parse(
						readFileSync(join(packCharactersDir, file), "utf8"),
					) as PackCharacter,
			);
		const byId = new Map(characters.map((character) => [character.id, character]));

		expect(byId.get("spook")?.flags).toEqual(
			expect.arrayContaining(["grimoire"]),
		);
		expect(
			characters
				.filter(
					(character) =>
						Array.isArray(character.flags) &&
						character.flags.includes("grimoire"),
				)
				.map((character) => character.id),
		).toEqual(["spook"]);
	});
});

describe("M1c.4 grimoire copy: snapshot storage and audience", () => {
	it("stores the grimoire snapshot in the card event scoped to the recipient, co-storytellers and grimoire-access spectators, and later board changes never touch it", () => {
		const dataDir = tempDataDir();
		const { table, st, quinn, ines, juno, teo, sora } = setup({ dataDir });
		const copy = snapshot({ seatTwoToken: BANDIT, reminderText: "Red Herring" });
		const message = [
			{ kind: "icon", icon: "got-it" },
			{ kind: "grimoire", snapshot: copy },
		];

		expect(
			table.command(st.token, {
				type: "night-card.send",
				payload: { recipientNames: [ines.name], message },
				clientMessageId: "send-grimoire",
			}),
		).toMatchObject({ ok: true });

		for (const viewer of [st, quinn, ines]) {
			const card = viewOf(table, viewer.token).nightCards?.[0];
			expect(card?.message).toEqual(message);
			expect(JSON.stringify(card?.message)).toContain('"kind":"grimoire"');
			expect(JSON.stringify(card?.message)).toContain('"id":"bandit"');
		}
		expect(
			JSON.stringify(viewOf(table, ines.token).nightCards),
		).not.toContain("recipients");
		expect(JSON.stringify(viewOf(table, ines.token))).not.toContain(
			ines.seatId,
		);

		for (const outsider of [juno, teo, sora]) {
			const view = viewOf(table, outsider.token);
			expect(Object.hasOwn(view, "nightCards")).toBe(false);
			const text = JSON.stringify(view);
			expect(text).not.toMatch(/grimoire|snapshot|bandit|Red Herring/i);
		}
		const publicText = JSON.stringify(table.publicState());
		expect(publicText).not.toMatch(/grimoire|snapshot|bandit|Red Herring/i);

		const events = storedEvents(dataDir);
		const send = events.find((event) => event.type === "night-card.send");
		expect(send).toBeDefined();
		expect(send?.payload).toMatchObject({
			actorName: "Rae",
			actorSeatId: st.seatId,
			recipientPlayerIds: [ines.seatId],
			message,
		});
		const audienceText = JSON.stringify(send?.audience);
		expect(audienceText).toContain("storyteller");
		expect(audienceText).toContain("grimoire-access-spectators");
		expect(audienceText).toContain(ines.seatId);
		expect(audienceText).not.toContain(juno.seatId);
		expect(audienceText).not.toContain(teo.seatId);
		expect(audienceText).not.toContain(sora.seatId);
		expect(audienceText).not.toContain('"all"');
		const payloadText = JSON.stringify(send?.payload);
		expect(payloadText).toContain('"kind":"grimoire"');
		expect(payloadText).toContain('"seatNumber":3');
		for (const forbidden of [
			"Ines",
			"Juno",
			"Teo",
			"Sora",
			"Rae",
			"Quinn",
		]) {
			expect(JSON.stringify(copy)).not.toContain(forbidden);
		}

		// Change the real board after the snapshot was sent.
		expect(
			table.command(st.token, {
				type: "character.assign",
				payload: { seatNumber: 2, character: PEEPING_TOM },
				clientMessageId: "real-seat-two",
			}),
		).toMatchObject({ ok: true });
		expect(
			table.command(st.token, {
				type: "reminder.add",
				payload: {
					seatNumber: 2,
					reminder: { kind: "character", text: "Safe" },
				},
				clientMessageId: "real-reminder",
			}),
		).toMatchObject({ ok: true });

		const inesCard = viewOf(table, ines.token).nightCards?.[0];
		expect(inesCard?.message).toEqual(message);
		const inesText = JSON.stringify(viewOf(table, ines.token));
		expect(inesText).not.toContain('"id":"peeping-tom"');
		expect(inesText).not.toContain('"text":"Safe"');
		const stSeatTwo = viewOf(table, st.token).seats?.find(
			(seat) => seat.seatNumber === 2,
		);
		expect(stSeatTwo?.character).toMatchObject({ id: "peeping-tom" });
		expect(stSeatTwo?.reminders).toContainEqual(
			expect.objectContaining({ text: "Safe" }),
		);
		const afterEvents = storedEvents(dataDir);
		const sendAfter = afterEvents.find(
			(event) => event.type === "night-card.send",
		);
		expect(sendAfter?.payload).toMatchObject({ message });

		// The snapshot survives a restart from the event log unchanged.
		table.close();
		const reopened = createTable({ dataDir });
		try {
			for (const viewer of [st, quinn, ines]) {
				expect(viewOf(reopened, viewer.token).nightCards?.[0]?.message).toEqual(
					message,
				);
			}
			const reopenedJuno = viewOf(reopened, juno.token);
			expect(JSON.stringify(reopenedJuno)).not.toMatch(
				/grimoire|snapshot|bandit|Red Herring/i,
			);
		} finally {
			reopened.close();
		}
	});

	it("projects a grimoire snapshot only to storytellers, the recipient and grimoire-access spectators", () => {
		const copy = snapshot();
		const message = [{ kind: "grimoire", snapshot: copy }];
		const base: FullTableState = {
			tableId: "tbl-copy",
			gameId: "game-copy",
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
					seatId: "st-quinn",
					name: "Quinn",
					role: "storyteller",
					seatNumber: null,
				},
				{ seatId: "p-ines", name: "Ines", role: "player", seatNumber: 1 },
				{ seatId: "p-juno", name: "Juno", role: "player", seatNumber: 2 },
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

		for (const viewer of [
			{ role: "storyteller" as const, seatId: "st-rae" },
			{ role: "storyteller" as const, seatId: "st-quinn" },
		]) {
			const view = projectTableView(base, viewer) as unknown as AnyView;
			expect(view.nightCards?.[0]?.message).toEqual(message);
			expect(JSON.stringify(view)).not.toMatch(
				/p-ines|"recipientPlayerIds"/,
			);
		}

		const recipient = projectTableView(base, {
			role: "player",
			seatId: "p-ines",
			seatNumber: 1,
		}) as unknown as AnyView;
		expect(recipient.nightCards?.[0]?.message).toEqual(message);
		expect(JSON.stringify(recipient)).not.toMatch(
			/p-ines|"recipients"|"recipientPlayerIds"/,
		);

		const grimoireSpectator = projectTableView(
			{ ...base, grimoireAccess: "yes" },
			{ role: "spectator", seatId: "sp-sora" },
		) as unknown as AnyView;
		expect(grimoireSpectator.nightCards?.[0]?.message).toEqual(message);
		expect(JSON.stringify(grimoireSpectator)).not.toContain("p-ines");

		for (const grimoireAccess of ["ask", "no"] as const) {
			const spectator = projectTableView(
				{ ...base, grimoireAccess },
				{ role: "spectator", seatId: "sp-sora" },
			);
			expect(JSON.stringify(spectator)).not.toMatch(
				/grimoire|snapshot|Poisoned|p-ines/i,
			);
		}

		const otherPlayer = projectTableView(base, {
			role: "player",
			seatId: "p-juno",
			seatNumber: 2,
		});
		expect(JSON.stringify(otherPlayer)).not.toMatch(
			/grimoire|snapshot|Poisoned|p-ines/i,
		);

		const publicView = projectTableView(base, { role: "public" });
		expect(JSON.stringify(publicView)).not.toMatch(
			/grimoire|snapshot|Poisoned|p-ines/i,
		);
	});
});
