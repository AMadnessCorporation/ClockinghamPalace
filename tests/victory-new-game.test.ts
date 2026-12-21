import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createTable,
	listCommands,
	type Table,
} from "../packages/host/src/index.js";

type StoredEvent = {
	gameId: string;
	seq: number;
	timestamp: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

type VictoryView = {
	winner: "good" | "evil";
	title: string;
	announcedBy: string;
};

type ProjectedSeat = {
	seatNumber: number;
	character?: unknown;
	shownCharacter?: unknown;
	reminders?: unknown[];
	shrouded?: boolean;
	awake?: boolean;
	cardWaiting?: boolean;
	cardReplied?: boolean;
};

type ProjectedParticipant = {
	name: string;
	pronouns?: string;
	role: "storyteller" | "player" | "spectator";
	seatNumber: number | null;
};

type TestView = {
	tableId: string;
	gameId: string;
	scriptName: string;
	seatCount: number;
	phase: string;
	distributed: boolean;
	participants: ProjectedParticipant[];
	seats: ProjectedSeat[];
	victory?: VictoryView;
	resultShown?: boolean;
	reveal?: { phase: string; revealedSeats?: number[]; [key: string]: unknown };
	timer?: {
		title?: string;
		durationMs: number;
		startedAt: number;
		endsAt: number | null;
		status: string;
	};
	nightCards?: unknown[];
	nightNumber: number;
	pointing?: unknown;
	nomination?: unknown;
};

type TestTable = Table & {
	packId?: string;
	manifestHash?: string;
};

type ReplayArchive = {
	gameId?: string;
	events?: Array<StoredEvent>;
};

const tempDirs: string[] = [];

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function create(
	options: {
		name?: string;
		scriptName?: string;
		seatCount?: number;
		dataDir?: string;
		packDir?: string;
	} = {},
): TestTable {
	return createTable(
		options as unknown as Parameters<typeof createTable>[0],
	) as TestTable;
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
				"SELECT game_id, seq, timestamp, type, payload_json, audience_json FROM events ORDER BY game_id, seq",
			)
			.all() as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			gameId: String(row.game_id),
			seq: Number(row.seq),
			timestamp: Number(row.timestamp),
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

function writeTestPack(
	dir: string,
	wording: { good: string; evil: string },
	marker = "one",
): void {
	mkdirSync(join(dir, "characters"), { recursive: true });
	writeFileSync(
		join(dir, "pack.json"),
		JSON.stringify(
			{
				id: "custom-pack",
				name: "Custom Pack",
				version: "1.0.0",
				author: "Test",
				license: "MIT",
				engine: ">=1.0.0",
				// Packs may change the wording shown for each winner, never the colors.
				victory: wording,
			},
			null,
			2,
		),
	);
	writeFileSync(
		join(dir, "characters", "sample.json"),
		JSON.stringify({
			id: "sample",
			name: "Sample",
			team: "townsfolk",
			note: marker,
		}),
	);
}

function setup(
	options: {
		dataDir?: string;
		packDir?: string;
		seatCount?: number;
		secondStoryteller?: boolean;
	} = {},
) {
	const table = create({
		name: "Thornfield",
		seatCount: options.seatCount ?? 6,
		...(options.dataDir ? { dataDir: options.dataDir } : {}),
		...(options.packDir ? { packDir: options.packDir } : {}),
	});
	const storyteller = table.join({
		name: "Rae",
		role: "storyteller",
		hostToken: table.hostToken,
	});
	const quinn = options.secondStoryteller
		? table.join({
				name: "Quinn",
				role: "storyteller",
				hostToken: table.hostToken,
			})
		: null;
	const spectator = table.join({ name: "Sora", role: "player" });
	const ines = table.join({ name: "Ines", role: "player" });
	const teo = table.join({ name: "Teo", role: "player" });
	if (
		!storyteller.ok ||
		!spectator.ok ||
		!ines.ok ||
		!teo.ok ||
		(quinn && !quinn.ok)
	) {
		throw new Error("join failed");
	}
	for (const [token, seatNumber] of [
		[ines.token, 1],
		[teo.token, 2],
	] as const) {
		const claimed = table.command(token, {
			type: "seat.claim",
			payload: { seatNumber },
			clientMessageId: `claim-${seatNumber}`,
		});
		if (!claimed.ok) throw new Error("claim failed");
	}
	return {
		table,
		stToken: storyteller.token,
		stSeatId: storyteller.participant.seatId,
		quinnToken: quinn?.ok ? quinn.token : null,
		spectatorToken: spectator.token,
		inesToken: ines.token,
		teoToken: teo.token,
	};
}

const TOKEN_HERO = {
	id: "hero",
	name: "Hero",
	type: "townsfolk",
} as const;
const TOKEN_CLAIRVOYANT = {
	id: "clairvoyant",
	name: "Clairvoyant",
	type: "townsfolk",
} as const;

function viewOf(table: Table, token: string): TestView | null {
	return table.viewFor(token) as unknown as TestView | null;
}

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
	clientMessageId = `${type}-${Math.random().toString(36).slice(2)}`,
) {
	return table.command(token, { type, payload, clientMessageId });
}

function startGameWithReveal(table: Table, stToken: string): void {
	expect(send(table, stToken, "phase.set", { phase: "night" })).toMatchObject({
		ok: true,
	});
	expect(
		send(table, stToken, "reveal.start", { countdownSeconds: 300 }),
	).toMatchObject({ ok: true });
}

describe("M1e.3 victory reveal", () => {
	it("registers victory and new game commands as storyteller-only and rejects players and spectators", () => {
		const dataDir = tempDir("clockingham-victory-");
		const { table, stToken, inesToken, spectatorToken } = setup({ dataDir });
		const commands = listCommands();
		for (const type of ["victory.show", "victory.hide", "game.new"]) {
			expect(commands).toContainEqual({ type, role: "storyteller" });
		}
		const gameId = table.gameId;
		const beforeSt = table.viewFor(stToken);
		const beforePlayer = table.viewFor(inesToken);
		const beforeEvents = storedEvents(dataDir);
		for (const token of [inesToken, spectatorToken]) {
			for (const [type, payload] of [
				["victory.show", { winner: "good" }],
				["victory.hide", {}],
				["game.new", {}],
			] as const) {
				expect(
					send(table, token, type, payload, `forbidden-${type}`),
				).toMatchObject({ ok: false, code: "FORBIDDEN" });
			}
		}
		expect(table.gameId).toBe(gameId);
		expect(table.viewFor(stToken)).toEqual(beforeSt);
		expect(table.viewFor(inesToken)).toEqual(beforePlayer);
		expect(storedEvents(dataDir)).toEqual(beforeEvents);
		table.close();
	});

	it("shows Good Wins or Evil Wins to every viewer with the declaring storyteller, dismisses, and persists across reload", () => {
		const dataDir = tempDir("clockingham-victory-");
		const { table, stToken, quinnToken, inesToken, teoToken, spectatorToken } =
			setup({ dataDir, secondStoryteller: true });
		expect(quinnToken).toBeTruthy();
		const quinn = quinnToken ?? "";

		for (const token of [stToken, inesToken, teoToken, spectatorToken]) {
			expect(viewOf(table, token)?.victory).toBeUndefined();
		}
		startGameWithReveal(table, stToken);

		const eventsBefore = storedEvents(dataDir);
		for (const bad of [
			{},
			{ winner: "draw" },
			{ winner: "blue" },
			{ winner: 1 },
		]) {
			expect(send(table, stToken, "victory.show", bad)).toMatchObject({
				ok: false,
				code: "INVALID_VICTORY",
			});
		}
		expect(storedEvents(dataDir)).toEqual(eventsBefore);

		// Payload cannot override wording or color: only the winner is declared.
		expect(
			send(table, stToken, "victory.show", {
				winner: "good",
				title: "Hacked",
				color: "green",
			}),
		).toMatchObject({ ok: true });
		for (const token of [stToken, quinn, inesToken, teoToken, spectatorToken]) {
			expect(viewOf(table, token)?.victory).toEqual({
				winner: "good",
				title: "Good Wins",
				announcedBy: "Rae",
			});
		}

		const events = storedEvents(dataDir).filter((event) =>
			event.type.startsWith("victory."),
		);
		expect(events.map((event) => event.type)).toEqual(["victory.show"]);
		expect(events[0]?.audience).toEqual(["all"]);
		expect(events[0]?.payload).toMatchObject({
			winner: "good",
			actorName: "Rae",
		});

		expect(send(table, quinn, "victory.show", { winner: "evil" })).toMatchObject({
			ok: true,
		});
		for (const token of [stToken, quinn, inesToken, spectatorToken]) {
			expect(viewOf(table, token)?.victory).toEqual({
				winner: "evil",
				title: "Evil Wins",
				announcedBy: "Quinn",
			});
		}

		expect(send(table, stToken, "victory.hide", {})).toMatchObject({ ok: true });
		for (const token of [stToken, inesToken, teoToken, spectatorToken]) {
			expect(viewOf(table, token)?.victory).toBeUndefined();
		}
		// Dismissing again is harmless.
		expect(send(table, stToken, "victory.hide", {})).toMatchObject({ ok: true });
		table.close();

		const reopened = create({ dataDir });
		try {
			expect(send(reopened, stToken, "victory.show", { winner: "evil" })).toMatchObject({
				ok: true,
			});
		} finally {
			reopened.close();
		}
		const reloaded = create({ dataDir });
		try {
			expect(viewOf(reloaded, inesToken)?.victory).toEqual({
				winner: "evil",
				title: "Evil Wins",
				announcedBy: "Rae",
			});
			expect(send(reloaded, stToken, "victory.hide", {})).toMatchObject({
				ok: true,
			});
		} finally {
			reloaded.close();
		}
		const afterDismiss = create({ dataDir });
		try {
			expect(viewOf(afterDismiss, stToken)?.victory).toBeUndefined();
		} finally {
			afterDismiss.close();
		}
	});

	it("customizes banner wording from the pack while colors stay tied to the winner", () => {
		const packDir = tempDir("clockingham-pack-");
		writeTestPack(packDir, {
			good: "Hearth Prevails",
			evil: "Cold Prevails",
		});
		const { table, stToken, inesToken } = setup({ packDir });
		expect(table.packId).toBe("custom-pack");
		expect(table.manifestHash).toMatch(/^[0-9a-f]{64}$/);
		startGameWithReveal(table, stToken);

		expect(send(table, stToken, "victory.show", { winner: "good" })).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, inesToken)?.victory).toEqual({
			winner: "good",
			title: "Hearth Prevails",
			announcedBy: "Rae",
		});
		expect(
			send(table, stToken, "victory.show", {
				winner: "evil",
				title: "Hacked",
				color: "green",
			}),
		).toMatchObject({ ok: true });
		expect(viewOf(table, inesToken)?.victory).toEqual({
			winner: "evil",
			title: "Cold Prevails",
			announcedBy: "Rae",
		});
		table.close();

		const first = create({ packDir });
		const firstHash = first.manifestHash;
		first.close();
		const second = create({ packDir });
		expect(second.manifestHash).toBe(firstHash);
		second.close();
		writeTestPack(
			packDir,
			{ good: "Hearth Prevails", evil: "Cold Prevails" },
			"two",
		);
		const changed = create({ packDir });
		expect(changed.manifestHash).toMatch(/^[0-9a-f]{64}$/);
		expect(changed.manifestHash).not.toBe(firstHash);
		changed.close();

		const seedPack = create();
		expect(seedPack.packId).toBe("issues-arising");
		expect(seedPack.manifestHash).toMatch(/^[0-9a-f]{64}$/);
		seedPack.close();
	});

	it("stays independent of other table state while or after the grimoire reveal is showing", () => {
		const dataDir = tempDir("clockingham-victory-");
		const { table, stToken, inesToken } = setup({ dataDir });
		expect(
			send(table, stToken, "timer.start", {
				durationSeconds: 300,
				title: "Discussion",
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "phase.set", { phase: "night" })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "seat.wake", { seatNumbers: [1] })).toMatchObject({
			ok: true,
		});
		expect(
			send(table, stToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "good" }],
			}),
		).toMatchObject({ ok: true });
		const timerBefore = viewOf(table, stToken)?.timer;
		expect(timerBefore).toMatchObject({
			title: "Discussion",
			durationMs: 300_000,
			status: "running",
		});
		expect(viewOf(table, inesToken)?.nightCards).toHaveLength(1);
		expect(
			send(table, stToken, "reveal.start", { countdownSeconds: 300 }),
		).toMatchObject({ ok: true });

		expect(send(table, stToken, "victory.show", { winner: "good" })).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, stToken)?.victory).toEqual({
			winner: "good",
			title: "Good Wins",
			announcedBy: "Rae",
		});
		expect(viewOf(table, stToken)?.timer).toMatchObject({
			title: "Discussion",
			durationMs: 300_000,
			endsAt: timerBefore?.endsAt,
			status: "running",
		});
		expect(viewOf(table, stToken)?.phase).toBe("night");
		expect(viewOf(table, inesToken)?.nightCards).toHaveLength(1);

		expect(send(table, stToken, "victory.hide", {})).toMatchObject({ ok: true });
		expect(viewOf(table, stToken)?.victory).toBeUndefined();
		expect(viewOf(table, stToken)?.timer).toMatchObject({
			title: "Discussion",
			durationMs: 300_000,
			endsAt: timerBefore?.endsAt,
			status: "running",
		});
		expect(viewOf(table, inesToken)?.nightCards).toHaveLength(1);

		expect(send(table, stToken, "victory.show", { winner: "evil" })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "timer.cancel", {})).toMatchObject({ ok: true });
		expect(viewOf(table, stToken)?.timer).toBeUndefined();
		expect(viewOf(table, stToken)?.victory).toEqual({
			winner: "evil",
			title: "Evil Wins",
			announcedBy: "Rae",
		});
		table.close();
	});

	it("refuses victory before the reveal and after a cancelled reveal, and allows it again once a new reveal starts", () => {
		const dataDir = tempDir("clockingham-victory-");
		const { table, stToken, inesToken } = setup({ dataDir });
		// The game has started, but no reveal exists yet.
		expect(send(table, stToken, "phase.set", { phase: "night" })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "victory.show", { winner: "good" })).toMatchObject({
			ok: false,
		});
		expect(viewOf(table, inesToken)?.victory).toBeUndefined();

		startGameWithReveal(table, stToken);
		expect(send(table, stToken, "victory.show", { winner: "good" })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "victory.hide", {})).toMatchObject({ ok: true });
		expect(send(table, stToken, "reveal.cancel")).toMatchObject({ ok: true });
		expect(viewOf(table, stToken)?.reveal).toBeUndefined();
		expect(send(table, stToken, "victory.show", { winner: "evil" })).toMatchObject({
			ok: false,
		});
		expect(viewOf(table, inesToken)?.victory).toBeUndefined();

		expect(
			send(table, stToken, "reveal.start", { countdownSeconds: 300 }),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "victory.show", { winner: "evil" })).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, inesToken)?.victory).toEqual({
			winner: "evil",
			title: "Evil Wins",
			announcedBy: "Rae",
		});
		table.close();
	});
});

describe("M1e.3 new game", () => {
	it("archives the finished log to a compressed replay, resets per-game state at sequence 0, and keeps seats, names and roles", () => {
		const dataDir = tempDir("clockingham-newgame-");
		const {
			table,
			stToken,
			stSeatId,
			quinnToken,
			spectatorToken,
			inesToken,
			teoToken,
		} = setup({ dataDir, secondStoryteller: true });
		const oldGameId = table.gameId;
		const beforePublic = table.publicState();
		const beforeParticipants = beforePublic.participants;

		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 1,
				character: TOKEN_HERO,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "character.assign", {
				seatNumber: 2,
				character: TOKEN_CLAIRVOYANT,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "reminder.add", {
				seatNumber: 1,
				reminder: { kind: "custom", text: "Checked" },
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "shroud.set", {
				seatNumber: 2,
				shrouded: true,
				publish: true,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "timer.start", {
				durationSeconds: 300,
				title: "Discussion",
			}),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "phase.set", { phase: "night" })).toMatchObject({
			ok: true,
		});
		expect(send(table, stToken, "seat.wake", { seatNumbers: [1] })).toMatchObject({
			ok: true,
		});
		expect(
			send(table, stToken, "night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "good" }],
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, stToken, "reveal.start", { countdownSeconds: 300 }),
		).toMatchObject({ ok: true });
		expect(send(table, stToken, "victory.show", { winner: "good" })).toMatchObject({
			ok: true,
		});
		const oldEvents = storedEvents(dataDir).filter(
			(event) => event.gameId === oldGameId,
		);
		expect(oldEvents.length).toBeGreaterThan(0);
		expect(viewOf(table, stToken)?.seats[0]?.character).toBeDefined();
		expect(viewOf(table, stToken)?.seats[0]?.reminders).toHaveLength(1);
		expect(viewOf(table, stToken)?.seats[1]?.shrouded).toBe(true);
		expect(viewOf(table, stToken)?.timer).toBeTruthy();
		expect(viewOf(table, inesToken)?.nightCards).toHaveLength(1);
		expect(viewOf(table, stToken)?.victory).toBeTruthy();
		expect(viewOf(table, stToken)?.resultShown).toBe(true);

		expect(send(table, stToken, "game.new", {})).toMatchObject({ ok: true });
		const newGameId = table.gameId;
		expect(newGameId).not.toBe(oldGameId);
		expect(table.publicState().tableId).toBe(beforePublic.tableId);
		expect(table.publicState().participants).toEqual(beforeParticipants);
		expect(table.name).toBe("Thornfield");

		for (const token of [
			stToken,
			quinnToken ?? "",
			inesToken,
			teoToken,
			spectatorToken,
		]) {
			const view = viewOf(table, token);
			expect(view?.gameId).toBe(newGameId);
			expect(view?.phase).toBe("day");
			expect(view?.distributed).toBe(false);
			expect(view?.victory).toBeUndefined();
			expect(view?.timer).toBeUndefined();
			expect(view?.nightCards ?? []).toHaveLength(0);
			expect(view?.pointing).toBeUndefined();
			expect(view?.nomination).toBeUndefined();
			for (const seat of view?.seats ?? []) {
				expect(seat.character).toBeUndefined();
				expect(seat.shownCharacter).toBeUndefined();
				expect(seat.reminders).toBeUndefined();
				expect(seat.shrouded).not.toBe(true);
				expect(seat.awake).not.toBe(true);
				expect(seat.cardWaiting).not.toBe(true);
				expect(seat.cardReplied).not.toBe(true);
			}
		}
		expect(table.verifySession(stToken)).toMatchObject({
			seatId: stSeatId,
			role: "storyteller",
		});
		expect(table.verifySession(inesToken)).toMatchObject({
			role: "player",
			seatNumber: 1,
		});
		expect(table.verifySession(teoToken)).toMatchObject({
			role: "player",
			seatNumber: 2,
		});
		expect(table.verifySession(spectatorToken)).toMatchObject({
			role: "player",
			seatNumber: null,
		});

		// The finished game's log is archived as a gzipped replay containing every old event.
		const replayDir = join(dataDir, "replays");
		const replayFiles = readdirSync(replayDir);
		expect(replayFiles.length).toBeGreaterThan(0);
		let archived: ReplayArchive | null = null;
		for (const file of replayFiles) {
			const raw = readFileSync(join(replayDir, file));
			expect(raw.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
			const parsed = JSON.parse(
				gunzipSync(raw).toString("utf8"),
			) as ReplayArchive;
			if (parsed.gameId === oldGameId) archived = parsed;
		}
		expect(archived).not.toBeNull();
		expect(archived?.events?.map((event) => event.seq)).toEqual(
			oldEvents.map((event) => event.seq),
		);
		expect(archived?.events?.map((event) => event.type)).toEqual(
			oldEvents.map((event) => event.type),
		);
		expect(
			archived?.events?.every((event) => event.gameId === oldGameId),
		).toBe(true);

		// The new game starts its own sequence at 0.
		expect(send(table, stToken, "phase.set", { phase: "day" })).toMatchObject({
			ok: true,
		});
		const newRows = storedEvents(dataDir).filter(
			(event) => event.gameId === newGameId,
		);
		expect(newRows.length).toBeGreaterThan(0);
		expect(newRows.map((event) => event.seq)).toEqual(
			newRows.map((_, index) => index),
		);
		expect(newRows[0]?.seq).toBe(0);
		expect(newRows.map((event) => event.type)).toContain("phase.set");
		table.close();

		const reopened = create({ dataDir });
		try {
			expect(reopened.gameId).toBe(newGameId);
			expect(viewOf(reopened, inesToken)?.gameId).toBe(newGameId);
			expect(viewOf(reopened, stToken)?.phase).toBe("day");
			expect(viewOf(reopened, stToken)?.victory).toBeUndefined();
			expect(viewOf(reopened, stToken)?.timer).toBeUndefined();
			expect(viewOf(reopened, stToken)?.seats[0]?.character).toBeUndefined();
			expect(reopened.verifySession(inesToken)?.seatNumber).toBe(1);
		} finally {
			reopened.close();
		}
	});

	it("refuses New game until the win result has been shown and clears the result when a new game starts", () => {
		const dataDir = tempDir("clockingham-newgame-");
		const { table, stToken, inesToken } = setup({ dataDir });
		const gameIdBefore = table.gameId;
		expect(viewOf(table, stToken)?.resultShown).toBeUndefined();
		expect(
			send(table, stToken, "game.new", {}),
		).toMatchObject({ ok: false });
		expect(table.gameId).toBe(gameIdBefore);
		startGameWithReveal(table, stToken);

		expect(
			send(table, stToken, "victory.show", { winner: "good" }),
		).toMatchObject({ ok: true });
		expect(viewOf(table, stToken)?.resultShown).toBe(true);
		expect(viewOf(table, inesToken)?.resultShown).toBeUndefined();

		// Dismissing the banner does not take the result back.
		expect(send(table, stToken, "victory.hide", {})).toMatchObject({
			ok: true,
		});
		expect(viewOf(table, stToken)?.resultShown).toBe(true);
		expect(send(table, stToken, "game.new", {})).toMatchObject({ ok: true });
		expect(table.gameId).not.toBe(gameIdBefore);
		expect(viewOf(table, stToken)?.resultShown).toBeUndefined();
		expect(
			send(table, stToken, "game.new", {}),
		).toMatchObject({ ok: false });
		table.close();
	});

	it("optionally picks the script and pack, rejecting unknown packs without changing the game", () => {
		const packDir = tempDir("clockingham-pack-");
		writeTestPack(packDir, { good: "Good Wins", evil: "Evil Wins" });
		const dataDir = tempDir("clockingham-newgame-");
		const { table, stToken, inesToken } = setup({ dataDir, packDir });
		const gameIdBefore = table.gameId;
		const participantsBefore = viewOf(table, inesToken)?.participants;
		startGameWithReveal(table, stToken);
		expect(
			send(table, stToken, "victory.show", { winner: "good" }),
		).toMatchObject({ ok: true });

		expect(
			send(table, stToken, "game.new", {
				packId: "not-installed",
				scriptName: "Second Script",
			}),
		).toMatchObject({ ok: false, code: "UNKNOWN_PACK" });
		expect(table.gameId).toBe(gameIdBefore);
		expect(table.scriptName).toBe("Issues Arising");
		expect(viewOf(table, inesToken)?.participants).toEqual(
			participantsBefore,
		);

		expect(
			send(table, stToken, "game.new", {
				packId: "custom-pack",
				scriptName: "  Second Script  ",
			}),
		).toMatchObject({ ok: true });
		expect(table.gameId).not.toBe(gameIdBefore);
		expect(table.scriptName).toBe("Second Script");
		expect(viewOf(table, stToken)?.scriptName).toBe("Second Script");
		expect(table.verifySession(inesToken)?.seatNumber).toBe(1);
		expect(viewOf(table, stToken)?.seats[0]?.character).toBeUndefined();
		table.close();
	});
});
