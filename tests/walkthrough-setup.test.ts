import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createTable } from "../packages/host/src/index.js";
import {
	parseScenario,
	resolveScenarioPath,
	type ScenarioDefinition,
	seedTableFromScenario,
} from "../packages/host/src/scenario.js";

const root = resolve(import.meta.dirname, "..");

const TOKENS = {
	clairvoyant: { id: "clairvoyant", name: "Clairvoyant", type: "innocent" },
	devil: { id: "devil", name: "Devil", type: "boss-monster" },
	alcoholic: { id: "alcoholic", name: "Alcoholic", type: "stranger" },
	peepingTom: { id: "peeping-tom", name: "Peeping Tom", type: "innocent" },
	aristocrat: { id: "aristocrat", name: "Aristocrat", type: "henchman" },
	introvert: { id: "introvert", name: "Introvert", type: "stranger" },
	cook: { id: "cook", name: "Cook", type: "innocent" },
	friar: { id: "friar", name: "Friar", type: "innocent" },
	hero: { id: "hero", name: "Hero", type: "innocent" },
	bookkeeper: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
	swordsman: { id: "swordsman", name: "Swordsman", type: "innocent" },
} as const;

type Token = (typeof TOKENS)[keyof typeof TOKENS];

type ScenarioReminder = {
	id?: string;
	kind: string;
	text: string;
	sourceCharacterId?: string;
};

type WalkthroughSeat = {
	seatNumber: number;
	player?: { name: string };
	character?: Token;
	shownCharacter?: Token | null;
	reminders?: ScenarioReminder[];
};

type WalkthroughSetup = {
	bag: Token[];
	bluffs: Token[];
	counts: Record<string, number>;
	distributed: boolean;
};

type WalkthroughScenario = {
	name: string;
	scriptName?: string;
	seatCount: number;
	storyteller?: { name: string };
	seats: WalkthroughSeat[];
	setup?: WalkthroughSetup;
};

const EXPECTED_SEATS = [
	{ seatNumber: 1, player: "Ana", official: TOKENS.clairvoyant, shown: TOKENS.clairvoyant },
	{ seatNumber: 2, player: "Ben", official: TOKENS.devil, shown: TOKENS.devil },
	{
		seatNumber: 3,
		player: "Cara",
		official: TOKENS.alcoholic,
		shown: TOKENS.peepingTom,
	},
	{ seatNumber: 4, player: "Dev", official: TOKENS.aristocrat, shown: TOKENS.aristocrat },
	{ seatNumber: 5, player: "Eli", official: TOKENS.introvert, shown: TOKENS.introvert },
	{ seatNumber: 6, player: "Fay", official: TOKENS.cook, shown: TOKENS.cook },
	{ seatNumber: 7, player: "Gus", official: TOKENS.friar, shown: TOKENS.friar },
] as const;

const EXPECTED_SETUP: WalkthroughSetup = {
	bag: [
		TOKENS.clairvoyant,
		TOKENS.devil,
		TOKENS.peepingTom,
		TOKENS.aristocrat,
		TOKENS.introvert,
		TOKENS.cook,
		TOKENS.friar,
	],
	bluffs: [TOKENS.hero, TOKENS.bookkeeper, TOKENS.swordsman],
	counts: { innocent: 3, stranger: 2, henchman: 1, "boss-monster": 1 },
	distributed: true,
};

const EXPECTED_REMINDERS: Record<number, ScenarioReminder[]> = {
	3: [
		{
			kind: "global",
			text: "Is The Alcoholic",
			sourceCharacterId: "alcoholic",
		},
	],
	7: [
		{
			kind: "character",
			text: "Red Herring",
			sourceCharacterId: "clairvoyant",
		},
	],
};

function readScenarioRaw(): Record<string, unknown> {
	const path = resolveScenarioPath("walkthrough-setup", root);
	expect(path).toBe(resolve(root, "scenarios/walkthrough-setup.json"));
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function parseWalkthrough(): WalkthroughScenario {
	return parseScenario(readScenarioRaw()) as unknown as WalkthroughScenario;
}

function expectNoTokenOrReminderData(view: unknown) {
	const serialized = JSON.stringify(view);
	const hidden = [
		...Object.values(TOKENS).flatMap((token) => [token.id, token.name]),
		"Red Herring",
		"Is The Alcoholic",
		'"character"',
		'"shownCharacter"',
		'"officialToken"',
		'"reminders"',
		'"sourceCharacterId"',
	];
	for (const term of hidden) {
		expect(serialized, `leaked ${term}`).not.toContain(term);
	}
}

describe("M1a.6 walkthrough-setup scenario: layout from docs/walkthrough.md", () => {
	it("ships the walkthrough-setup scenario laying out the seven-player setup by hand", () => {
		const parsed = parseWalkthrough();

		expect(parsed.seatCount).toBe(7);
		expect(parsed.scriptName).toBe("Issues Arising");
		expect(parsed.storyteller?.name).toBe("Rae");

		expect(parsed.seats.map((seat) => seat.seatNumber)).toEqual([
			1, 2, 3, 4, 5, 6, 7,
		]);
		for (const expected of EXPECTED_SEATS) {
			const seat = parsed.seats.find(
				(candidate) => candidate.seatNumber === expected.seatNumber,
			);
			expect(seat, `seat ${expected.seatNumber}`).toBeDefined();
			if (!seat) continue;
			expect(seat.player?.name).toBe(expected.player);
			expect(seat.character).toEqual(expected.official);
			expect(seat.shownCharacter ?? seat.character).toEqual(expected.shown);
			if (expected.seatNumber === 3) {
				expect(seat.shownCharacter).toEqual(TOKENS.peepingTom);
			} else {
				expect(seat.shownCharacter?.id ?? seat.character?.id).toBe(
					expected.official.id,
				);
			}
			expect(seat.reminders ?? []).toEqual(
				EXPECTED_REMINDERS[expected.seatNumber] ?? [],
			);
		}

		expect(parsed.setup).toEqual(EXPECTED_SETUP);
	});

	it("keeps a seat's reminders when a scenario step changes that seat", () => {
		const raw = readScenarioRaw();
		const withStep = parseScenario({
			...raw,
			steps: [
				{
					label: "Change Gus",
					seats: [{ seatNumber: 7, character: TOKENS.clairvoyant }],
				},
			],
		}) as unknown as WalkthroughScenario;
		const seeded = seedTableFromScenario(
			withStep as unknown as ScenarioDefinition,
			1,
		);
		try {
			const storyteller = seeded.viewers.find(
				(viewer) => viewer.role === "storyteller",
			);
			expect(storyteller).toBeDefined();
			if (!storyteller) return;
			const seat7 = seeded.table
				.viewFor(storyteller.token)
				?.seats.find((seat) => seat.seatNumber === 7);
			expect(seat7?.character).toEqual(TOKENS.clairvoyant);
			expect(seat7?.reminders).toMatchObject([
				{
					kind: "character",
					text: "Red Herring",
					sourceCharacterId: "clairvoyant",
				},
			]);
		} finally {
			seeded.table.close();
		}
	});

	it("rejects malformed reminders and setup data in scenarios", () => {
		const raw = readScenarioRaw();
		const seats = raw.seats as Array<Record<string, unknown>>;
		const setup = raw.setup as Record<string, unknown>;

		expect(() =>
			parseScenario({
				...raw,
				seats: [
					{ ...seats[0], reminders: [{ kind: "bogus", text: "Checked" }] },
					...seats.slice(1),
				],
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				setup: {
					...setup,
					counts: { innocent: 3, stranger: 2, henchman: 1, "boss-monster": 1, innocent2: 4 },
				},
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				setup: { ...setup, counts: { innocent: -1 } },
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				setup: { ...setup, distributed: "yes" },
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				setup: { ...setup, bag: "not-a-list" },
			}),
		).toThrow();
		expect(() =>
			parseScenario({
				...raw,
				setup: { ...setup, bluffs: [] },
			}),
		).not.toThrow();
	});

	it("seeds tokens, Official/Shown set apart and reminders for storytellers only", () => {
		const raw = readScenarioRaw();
		const seeded = seedTableFromScenario(
			parseScenario(raw) as ScenarioDefinition,
		);
		try {
			const storyteller = seeded.viewers.find(
				(viewer) => viewer.role === "storyteller",
			);
			expect(storyteller).toBeDefined();
			if (!storyteller) return;
			const stView = seeded.table.viewFor(storyteller.token);
			expect(stView).not.toBeNull();
			if (!stView) return;
			expect(stView.seatCount).toBe(7);
			expect(stView.seats).toHaveLength(7);

			for (const expected of EXPECTED_SEATS) {
				const seat = stView.seats.find(
					(candidate) => candidate.seatNumber === expected.seatNumber,
				);
				expect(seat, `seat ${expected.seatNumber}`).toBeDefined();
				if (!seat) continue;
				expect(seat.character).toEqual(expected.official);
				expect(seat.shownCharacter).toEqual(expected.shown);
				const reminders = seat.reminders ?? [];
				const expectedReminders =
					EXPECTED_REMINDERS[expected.seatNumber] ?? [];
				expect(reminders).toHaveLength(expectedReminders.length);
				for (const [index, expectedReminder] of expectedReminders.entries()) {
					expect(reminders[index]).toMatchObject(expectedReminder);
					expect(reminders[index].id).toMatch(/^rem-\d+$/);
				}
			}

			const players = seeded.viewers.filter(
				(viewer) => viewer.role === "player",
			);
			expect(players).toHaveLength(7);
			for (const player of players) {
				const expected = EXPECTED_SEATS.find(
					(seat) => seat.seatNumber === player.seatNumber,
				);
				expect(expected?.player).toBe(player.name);
				const view = seeded.table.viewFor(player.token);
				expect(view).not.toBeNull();
				expectNoTokenOrReminderData(view);
				const serialized = JSON.stringify(view);
				expect(serialized).not.toContain("Alcoholic");
				expect(serialized).not.toContain("Peeping Tom");
				expect(serialized).not.toContain("Red Herring");
				expect(serialized).not.toContain("Is The Alcoholic");
			}
			expectNoTokenOrReminderData(seeded.table.publicState());
		} finally {
			seeded.table.close();
		}
	});
});

describe("M1a.6 walkthrough-setup scenario: hand layout and undo", () => {
	it("lays out the setup through the command list and corrects placements with undo", () => {
		const parsed = parseWalkthrough();
		const table = createTable({
			name: parsed.name,
			scriptName: parsed.scriptName ?? "Issues Arising",
			seatCount: parsed.seatCount,
		});
		try {
			const storyteller = table.join({
				name: parsed.storyteller?.name ?? "Rae",
				role: "storyteller",
				hostToken: table.hostToken,
			});
			if (!storyteller.ok) throw new Error(storyteller.message);
			const stToken = storyteller.token;

			let counter = 0;
			const nextId = (label: string) => {
				counter += 1;
				return `${label}-${counter}`;
			};
			const command = (
				type: string,
				payload: Record<string, unknown>,
				label = type,
			) => {
				const result = table.command(stToken, {
					type,
					payload,
					clientMessageId: nextId(label),
				});
				expect(result, type).toMatchObject({ ok: true });
				return result;
			};

			for (const seat of parsed.seats) {
				const playerName = seat.player?.name;
				if (!playerName) throw new Error("seat is missing a player");
				const joined = table.join({ name: playerName, role: "player" });
				if (!joined.ok) throw new Error(joined.message);
				expect(
					table.command(joined.token, {
						type: "seat.claim",
						payload: { seatNumber: seat.seatNumber },
						clientMessageId: nextId(`claim-${seat.seatNumber}`),
					}),
				).toMatchObject({ ok: true });
			}

			const undoLatest = () => {
				const pending = table.pendingUndo(stToken);
				expect(pending.ok).toBe(true);
				if (!pending.ok || !pending.action) {
					throw new Error("expected a pending undo action");
				}
				expect(pending.action.actorName).toBe("Rae");
				expect(pending.action.description).toContain("Rae");
				command("undo", { seq: pending.action.seq }, "undo");
			};

			// Misplace a token on seat 7, then correct it with undo.
			command("character.assign", {
				seatNumber: 7,
				character: TOKENS.devil,
			});
			expect(
				table
					.viewFor(stToken)
					?.seats.find((seat) => seat.seatNumber === 7)?.character,
			).toEqual(TOKENS.devil);
			undoLatest();
			expect(
				table
					.viewFor(stToken)
					?.seats.find((seat) => seat.seatNumber === 7)?.character,
			).toBeUndefined();
			expect(table.pendingUndo(stToken)).toEqual({ ok: true, action: null });

			// Assign the walkthrough tokens by hand, with seat 3 set apart.
			for (const expected of EXPECTED_SEATS) {
				if (expected.seatNumber === 3) continue;
				command("character.assign", {
					seatNumber: expected.seatNumber,
					character: expected.official,
				});
			}
			command("character.assign", {
				seatNumber: 3,
				character: TOKENS.alcoholic,
				shownCharacter: TOKENS.peepingTom,
			});

			// Misplace a reminder on Cara, undo it, then place both reminders.
			command("reminder.add", {
				seatNumber: 3,
				reminder: {
					kind: "character",
					text: "Red Herring",
					sourceCharacterId: "clairvoyant",
				},
			});
			expect(
				table
					.viewFor(stToken)
					?.seats.find((seat) => seat.seatNumber === 3)?.reminders,
			).toMatchObject([{ text: "Red Herring" }]);
			undoLatest();
			expect(
				table
					.viewFor(stToken)
					?.seats.find((seat) => seat.seatNumber === 3)?.reminders ?? [],
			).toEqual([]);

			for (const seatNumber of [3, 7]) {
				for (const reminder of EXPECTED_REMINDERS[seatNumber]) {
					command("reminder.add", {
						seatNumber,
						reminder: {
							kind: reminder.kind,
							text: reminder.text,
							sourceCharacterId: reminder.sourceCharacterId,
						},
					});
				}
			}

			const stView = table.viewFor(stToken);
			expect(stView).not.toBeNull();
			if (!stView) return;
			for (const expected of EXPECTED_SEATS) {
				const seat = stView.seats.find(
					(candidate) => candidate.seatNumber === expected.seatNumber,
				);
				expect(seat?.character).toEqual(expected.official);
				expect(seat?.shownCharacter).toEqual(expected.shown);
				const reminders = seat?.reminders ?? [];
				expect(reminders).toHaveLength(
					(EXPECTED_REMINDERS[expected.seatNumber] ?? []).length,
				);
				for (const [index, expectedReminder] of (
					EXPECTED_REMINDERS[expected.seatNumber] ?? []
				).entries()) {
					expect(reminders[index]).toMatchObject(expectedReminder);
				}
			}
		} finally {
			table.close();
		}
	});
});
