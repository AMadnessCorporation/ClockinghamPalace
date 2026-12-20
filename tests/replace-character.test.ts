import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CharacterToken } from "../packages/engine/src/index.js";
import { createTable, type Table } from "../packages/host/src/index.js";

const root = resolve(import.meta.dirname, "..");

const ALCOHOLIC: CharacterToken = {
	id: "alcoholic",
	name: "Alcoholic",
	type: "outsider",
};
const BOOKKEEPER: CharacterToken = {
	id: "bookkeeper",
	name: "Bookkeeper",
	type: "townsfolk",
};
const COOK: CharacterToken = { id: "cook", name: "Cook", type: "townsfolk" };

type ReminderView = {
	id: string;
	kind: string;
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};

type AnySeat = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	revealedCharacter?: CharacterToken;
	reminders?: ReminderView[];
	[key: string]: unknown;
};

type AnyView = {
	distributed?: boolean;
	seats?: AnySeat[];
	reveal?: { phase: string; revealedSeats: number[] };
	[key: string]: unknown;
};

const tempDirs: string[] = [];
let commandCounter = 0;

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "clockingham-replace-"));
	tempDirs.push(dir);
	return dir;
}

function send(
	table: Table,
	token: string,
	type: string,
	payload: Record<string, unknown> = {},
) {
	commandCounter += 1;
	return table.command(token, {
		type,
		payload,
		clientMessageId: `${type}-${commandCounter}`,
	});
}

function viewOf(table: Table, token: string): AnyView {
	const view = table.viewFor(token);
	if (!view) throw new Error("expected a view");
	return view as unknown as AnyView;
}

function seatAt(view: AnyView, seatNumber: number): AnySeat {
	const seat = view.seats?.find(
		(candidate) => candidate.seatNumber === seatNumber,
	);
	if (!seat) throw new Error(`missing seat ${seatNumber}`);
	return seat;
}

function setup(dataDir: string) {
	const table = createTable({
		name: "Thornfield",
		seatCount: 5,
		dataDir,
	});
	type Role = "storyteller" | "player" | "spectator";
	const join = (name: string, role: Role, hostToken?: string) => {
		const result = table.join({
			name,
			role,
			...(hostToken ? { hostToken } : {}),
		});
		if (!result.ok) throw new Error(result.message);
		return { token: result.token, name };
	};
	const st = join("Rae", "storyteller", table.hostToken);
	const names = ["Ines", "Teo", "Juno", "Bram", "Odile"] as const;
	const players = names.map((name, index) => {
		const player = join(name, "player");
		const seatNumber = index + 1;
		expect(table.claimSeat(player.token, seatNumber)).toMatchObject({
			ok: true,
		});
		return { ...player, seatNumber };
	});
	const spectator = join("Sora", "spectator");
	return { table, st, players, spectator };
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

function replaceCharacterReminder(
	text = "Is The Alcoholic",
	sourceCharacterId = "alcoholic",
) {
	return {
		kind: "global",
		text,
		sourceCharacterId,
		effects: { revealRule: "replace-character" },
	};
}

function revealAll(table: Table, stToken: string): void {
	expect(send(table, stToken, "reveal.start")).toMatchObject({ ok: true });
	vi.advanceTimersByTime(3000);
	expect(send(table, stToken, "reveal.all")).toMatchObject({ ok: true });
}

describe("replace-character reveal rule: pack marking", () => {
	it("the seed pack's Is The Alcoholic reminder carries the replace-character reveal rule", () => {
		const alcoholic = JSON.parse(
			readFileSync(
				join(root, "packs/issues-arising/characters/alcoholic.json"),
				"utf8",
			),
		) as {
			globalReminders?: string[];
			reminderEffects?: Record<string, Record<string, unknown>>;
		};
		expect(alcoholic.globalReminders).toContain("Is The Alcoholic");
		expect(alcoholic.reminderEffects?.["Is The Alcoholic"]).toMatchObject({
			revealRule: "replace-character",
		});
	});
});

describe("replace-character reveal rule: grimoire reveal", () => {
	it("shows the player the sent Bookkeeper card during the game and turns the seat to the Alcoholic for everyone at the reveal", () => {
		vi.useFakeTimers();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const juno = players[2];

		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 3,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		for (const seatNumber of [1, 2, 4, 5]) {
			expect(
				send(table, st.token, "character.assign", {
					seatNumber,
					character: COOK,
				}),
			).toMatchObject({ ok: true });
		}
		expect(
			send(table, st.token, "night-card.send", {
				recipientNames: [juno.name],
				message: youAreMessage(BOOKKEEPER),
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 3,
				reminder: replaceCharacterReminder(),
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "distribute")).toMatchObject({
			ok: true,
		});

		// During the game the player sees the card they were sent.
		const playerBefore = viewOf(table, juno.token);
		expect(seatAt(playerBefore, 3).shownCharacter).toEqual(BOOKKEEPER);
		expect(seatAt(playerBefore, 3).revealedCharacter).toBeUndefined();
		expect(JSON.stringify(playerBefore)).not.toContain("Alcoholic");
		const spectatorBefore = JSON.stringify(viewOf(table, spectator.token));
		expect(spectatorBefore).not.toContain("Alcoholic");
		expect(spectatorBefore).not.toContain("Bookkeeper");
		expect(spectatorBefore).not.toContain("Is The Alcoholic");
		expect(
			Object.hasOwn(seatAt(viewOf(table, st.token), 3), "shownCharacter"),
		).toBe(false);
		expect(seatAt(viewOf(table, st.token), 3).character).toEqual(ALCOHOLIC);
		expect(seatAt(viewOf(table, st.token), 3).reminders).toMatchObject([
			{
				text: "Is The Alcoholic",
				effects: { revealRule: "replace-character" },
			},
		]);

		expect(send(table, st.token, "reveal.start")).toMatchObject({
			ok: true,
		});
		vi.advanceTimersByTime(3000);
		// The reveal starts face down, with reminders hidden.
		for (const token of [st.token, juno.token, spectator.token]) {
			const view = viewOf(table, token);
			const seat = seatAt(view, 3);
			expect(seat.revealedCharacter).toBeUndefined();
			expect(Object.hasOwn(seat, "reminders")).toBe(false);
			expect(JSON.stringify(view)).not.toContain("Is The Alcoholic");
		}
		expect(Object.hasOwn(seatAt(viewOf(table, st.token), 3), "reminders")).toBe(
			false,
		);

		expect(send(table, st.token, "reveal.all")).toMatchObject({ ok: true });
		for (const [role, token] of [
			["player", juno.token],
			["spectator", spectator.token],
			["storyteller", st.token],
		] as const) {
			const view = viewOf(table, token);
			const seat = seatAt(view, 3);
			expect(seat.revealedCharacter, role).toEqual(ALCOHOLIC);
			expect(Object.hasOwn(seat, "character"), role).toBe(false);
			expect(Object.hasOwn(seat, "shownCharacter"), role).toBe(false);
			expect(Object.hasOwn(seat, "reminders"), role).toBe(false);
		}
		table.close();
	});

	it("turns the seat to the reminder's source character at the reveal with no card ever sent", () => {
		vi.useFakeTimers();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);
		const juno = players[2];

		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 3,
				character: ALCOHOLIC,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 3,
				reminder: replaceCharacterReminder(),
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "distribute")).toMatchObject({
			ok: true,
		});

		expect(seatAt(viewOf(table, juno.token), 3).shownCharacter).toEqual(
			ALCOHOLIC,
		);

		revealAll(table, st.token);
		for (const [role, token] of [
			["player", juno.token],
			["spectator", spectator.token],
			["storyteller", st.token],
		] as const) {
			const seat = seatAt(viewOf(table, token), 3);
			expect(seat.revealedCharacter, role).toEqual(ALCOHOLIC);
			expect(Object.hasOwn(seat, "reminders"), role).toBe(false);
		}
		table.close();
	});

	it("reads the replace-character rule from the reminder and shows its source character instead of the seat token", () => {
		vi.useFakeTimers();
		const dataDir = tempDataDir();
		const { table, st, players, spectator } = setup(dataDir);

		// Seat 1: the rule names the Alcoholic, so the reveal uses the Alcoholic.
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 1,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 1,
				reminder: replaceCharacterReminder(),
			}),
		).toMatchObject({ ok: true });
		// Seat 2: same reminder without the rule, so the reveal keeps the seat token.
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 2,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 2,
				reminder: {
					kind: "global",
					text: "Is The Alcoholic",
					sourceCharacterId: "alcoholic",
				},
			}),
		).toMatchObject({ ok: true });
		// Seat 3: a custom note never binds to state, even with the effects.
		expect(
			send(table, st.token, "character.assign", {
				seatNumber: 3,
				character: COOK,
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "reminder.add", {
				seatNumber: 3,
				reminder: {
					kind: "custom",
					text: "Alibi",
					sourceCharacterId: "alcoholic",
					effects: { revealRule: "replace-character" },
				},
			}),
		).toMatchObject({ ok: true });
		expect(
			send(table, st.token, "phase.set", { phase: "night" }),
		).toMatchObject({ ok: true });
		expect(send(table, st.token, "distribute")).toMatchObject({
			ok: true,
		});

		revealAll(table, st.token);
		for (const [role, token] of [
			["player", players[0].token],
			["player", players[1].token],
			["spectator", spectator.token],
			["storyteller", st.token],
		] as const) {
			const view = viewOf(table, token);
			expect(seatAt(view, 1).revealedCharacter, role).toEqual(ALCOHOLIC);
			expect(seatAt(view, 2).revealedCharacter, role).toEqual(COOK);
			expect(seatAt(view, 3).revealedCharacter, role).toEqual(COOK);
		}
		table.close();
	});
});
