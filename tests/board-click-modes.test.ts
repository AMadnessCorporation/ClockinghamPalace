import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicTableState } from "../packages/client/src/types.js";

// The client builds elements when it loads, and Node has no document: a small stand-in element.
class FakeElement {
	className = "";
	textContent = "";
	dataset: Record<string, string> = {};
	style: Record<string, string> = {};
	children: FakeElement[] = [];
	listeners: Record<string, Array<(event: unknown) => void>> = {};
	constructor(public tag = "div") {}
	classList = {
		add: (...names: string[]) => {
			for (const name of names) this.className += ` ${name}`;
		},
	};
	setAttribute(name: string, value: string) {
		this.dataset[name] = value;
	}
	append(...nodes: FakeElement[]) {
		this.children.push(...nodes);
	}
	addEventListener(type: string, listener: (event: unknown) => void) {
		this.listeners[type] ??= [];
		this.listeners[type].push(listener);
	}
	find(id: string): FakeElement | undefined {
		if (this.id === id) return this;
		return this.children.map((child) => child.find(id)).find(Boolean);
	}
	id = "";
	type = "";
	tabIndex = 0;
}
class FakeHTMLElement extends FakeElement {}
class FakeButton extends FakeHTMLElement {}
vi.stubGlobal("HTMLElement", FakeHTMLElement);
vi.stubGlobal("HTMLButtonElement", FakeButton);
vi.stubGlobal("document", {
	createElement: (tag: string) =>
		tag === "button" ? new FakeButton() : new FakeHTMLElement(),
	createElementNS: () => new FakeHTMLElement(),
	createTextNode: (text: string) => Object.assign(new FakeHTMLElement(), { textContent: text }),
	querySelector: () => null,
	activeElement: null,
});
vi.stubGlobal("window", {
	matchMedia: () => ({ matches: false }),
	innerWidth: 1280,
});

const { app } = await import("../packages/client/src/state.js");
const { isOpen, openOverlay, overlay, resetOverlays } = await import(
	"../packages/client/src/overlays.js"
);
const bus = await import("../packages/client/src/render-bus.js");
const { renderSeatElements } = await import("../packages/client/src/seats.js");

type Viewer = "storyteller" | "player" | "spectator";
type Pick =
	| { kind: "nominate"; nominatorSeat: number }
	| { kind: "nominator" }
	| { kind: "nominee" };

// A table of five seats: Rae tells the story, Ines, Teo and Juno sit 1 to 3.
function state(): PublicTableState {
	return {
		tableId: "table-1",
		name: "Thornfield",
		scriptName: "Issues Arising",
		storytellerName: "Rae",
		seatCount: 5,
		gameStarted: true,
		participants: [
			{ name: "Rae", role: "storyteller", seatNumber: null },
			{ name: "Ines", role: "player", seatNumber: 1 },
			{ name: "Teo", role: "player", seatNumber: 2 },
			{ name: "Juno", role: "player", seatNumber: 3 },
			{ name: "Sasha", role: "spectator", seatNumber: null },
		],
		seats: [1, 2, 3].map((seatNumber) => ({ seatNumber })),
	};
}

type Row = {
	name: string;
	viewer: Viewer;
	seat: number;
	/** The mode, as the page enters it: table state and this viewer's picks. */
	enter?: (state: PublicTableState) => void;
	/** A seat menu already open on this seat. */
	menuOpenOn?: number;
	/** The player clicking has left their seat. */
	unseated?: boolean;
	commands?: Array<{ command: string; payload: Record<string, unknown> }>;
	/** The seat menu after the click: a seat number, or closed. */
	seatMenu?: number;
	nightPicks?: string[];
	pick?: Pick;
	/** How many times the board is drawn again after the click. */
	redraws?: number;
};

const nomination = (state: PublicTableState) => {
	state.nomination = {
		nominatorSeat: 1,
		nomineeSeat: 2,
		noNominator: false,
		majority: 3,
		locked: false,
	};
};
const pointing = (
	state: PublicTableState,
	points: Array<{ seatNumber: number; targetSeat: number }>,
	eligibleSeats = [1, 2, 3],
	frozen = false,
) => {
	state.pointing = {
		eligibleSeats,
		points,
		currentSelection: [],
		startedBy: "Rae",
		...(frozen
			? { countdown: { durationMs: 0, startedAt: 0, endsAt: 0, remainingMs: 0, seconds: 0, status: "frozen" } }
			: {}),
	};
};
const reveal = (state: PublicTableState, revealedSeats: number[]) => {
	state.reveal = {
		phase: "revealing",
		countdownMs: 0,
		startedAt: 0,
		endsAt: 0,
		revealedSeats,
	};
};
const nightPick = () => {
	app.playerNightPickMode = true;
	openOverlay("player-night-card");
};
const nominateWith = (nominatorSeat: number) => {
	app.nominationPick = { kind: "nominate", nominatorSeat };
};
const changeNominator = () => {
	app.nominationPick = { kind: "nominator" };
};
const changeNominee = () => {
	app.nominationPick = { kind: "nominee" };
};

const ROWS: Row[] = [
	// Normal mode: a seat opens its menu, and a second click closes it.
	{ name: "player: another seat opens its menu", viewer: "player", seat: 2, seatMenu: 2 },
	{ name: "player: your own seat opens its own menu", viewer: "player", seat: 1, seatMenu: 1 },
	{ name: "player: an open menu closes", viewer: "player", seat: 2, menuOpenOn: 2 },
	{ name: "storyteller: a seat opens its menu", viewer: "storyteller", seat: 2, seatMenu: 2 },
	{ name: "storyteller: an empty seat opens its menu", viewer: "storyteller", seat: 5, seatMenu: 5 },
	{ name: "storyteller: an open menu closes", viewer: "storyteller", seat: 2, menuOpenOn: 2 },
	{ name: "player: an empty seat is claimed", viewer: "player", seat: 4, commands: [{ command: "seat.claim", payload: { seatNumber: 4 } }], redraws: 0 },
	{ name: "spectator: a seat has no click", viewer: "spectator", seat: 2 },

	// Night pick mode: every seat, your own included, adds or removes a name in the reply.
	{ name: "night pick: another seat is picked", viewer: "player", seat: 2, enter: nightPick, nightPicks: ["Teo"] },
	{ name: "night pick: your own seat is picked", viewer: "player", seat: 1, enter: nightPick, nightPicks: ["Ines"] },
	{ name: "night pick: a picked seat is picked again and removed", viewer: "player", seat: 2, enter: () => { nightPick(); app.playerNightResponse.push({ kind: "player", name: "Teo" }); }, nightPicks: [], redraws: 1 },
	{ name: "night pick: an empty seat does nothing", viewer: "player", seat: 4, enter: nightPick },
	{ name: "night pick: with Player off, seats open menus", viewer: "player", seat: 2, enter: () => openOverlay("player-night-card"), seatMenu: 2 },

	// Nominate mode: the click is the seat the storyteller was asked to pick.
	{ name: "nominate: the nominee is picked", viewer: "storyteller", seat: 3, enter: () => nominateWith(1), commands: [{ command: "nomination.open", payload: { nominatorSeat: 1, nomineeSeat: 3 } }] },
	{ name: "nominate: the nominee may be an empty seat", viewer: "storyteller", seat: 4, enter: () => nominateWith(1), commands: [{ command: "nomination.open", payload: { nominatorSeat: 1, nomineeSeat: 4 } }] },
	{ name: "nominate: a changed nominator is picked", viewer: "storyteller", seat: 3, enter: changeNominator, commands: [{ command: "nomination.nominator", payload: { seatNumber: 3 } }] },
	{ name: "nominate: a changed nominee is picked", viewer: "storyteller", seat: 3, enter: changeNominee, commands: [{ command: "nomination.nominee", payload: { seatNumber: 3 } }] },
	{ name: "nominate: the pick beats an open seat menu", viewer: "storyteller", seat: 2, enter: changeNominee, menuOpenOn: 2, seatMenu: 2, commands: [{ command: "nomination.nominee", payload: { seatNumber: 2 } }] },

	// Vote mode: a click still opens menus; your own menu holds the vote.
	{ name: "vote: another seat opens its menu", viewer: "player", seat: 2, enter: nomination, seatMenu: 2 },
	{ name: "vote: your own seat opens its own menu", viewer: "player", seat: 1, enter: nomination, seatMenu: 1 },
	{ name: "vote: the storyteller opens a seat menu", viewer: "storyteller", seat: 2, enter: nomination, seatMenu: 2 },
	{ name: "vote: a nominate pick is still taken", viewer: "storyteller", seat: 3, enter: (s) => { nomination(s); nominateWith(1); }, commands: [{ command: "nomination.open", payload: { nominatorSeat: 1, nomineeSeat: 3 } }] },

	// Point mode: a click points, your own seat opens its menu, a frozen round does not point.
	{ name: "point: a seat is pointed at", viewer: "player", seat: 2, enter: (s) => pointing(s, []), commands: [{ command: "pointing.point", payload: { targetSeat: 2 } }] },
	{ name: "point: your own seat opens its own menu", viewer: "player", seat: 1, enter: (s) => pointing(s, []), seatMenu: 1 },
	{ name: "point: the seat pointed at already is withdrawn", viewer: "player", seat: 2, enter: (s) => pointing(s, [{ seatNumber: 1, targetSeat: 2 }]), commands: [{ command: "pointing.withdraw", payload: {} }] },
	{ name: "point: frozen, the click is ignored", viewer: "player", seat: 2, enter: (s) => pointing(s, [], [1, 2, 3], true) },
	{ name: "point: a player without a seat opens menus", viewer: "player", seat: 2, enter: (s) => pointing(s, []), unseated: true, seatMenu: 2 },
	{ name: "point: a seat that may not point opens menus", viewer: "player", seat: 2, enter: (s) => pointing(s, [], [2, 3]), seatMenu: 2 },
	{ name: "point: the storyteller opens a seat menu", viewer: "storyteller", seat: 2, enter: (s) => pointing(s, []), seatMenu: 2 },
	{ name: "point: night pick comes first", viewer: "player", seat: 2, enter: (s) => { pointing(s, []); nightPick(); }, nightPicks: ["Teo"] },
	{ name: "point: a vote changes nothing", viewer: "player", seat: 2, enter: (s) => { nomination(s); pointing(s, []); }, commands: [{ command: "pointing.point", payload: { targetSeat: 2 } }] },

	// Reveal mode: a seat is turned over; a turned-over seat is clicked as at other times.
	{ name: "reveal: a seat is turned over", viewer: "storyteller", seat: 2, enter: (s) => reveal(s, [1]), commands: [{ command: "reveal.seat", payload: { seatNumber: 2 } }], redraws: 0 },
	{ name: "reveal: an empty seat is turned over", viewer: "storyteller", seat: 5, enter: (s) => reveal(s, [1]), commands: [{ command: "reveal.seat", payload: { seatNumber: 5 } }], redraws: 0 },
	{ name: "reveal: a turned-over seat opens its menu", viewer: "storyteller", seat: 1, enter: (s) => reveal(s, [1]), seatMenu: 1 },
	{ name: "reveal: a turned-over seat still takes a nominate pick", viewer: "storyteller", seat: 1, enter: (s) => { reveal(s, [1]); changeNominee(); }, commands: [{ command: "nomination.nominee", payload: { seatNumber: 1 } }] },
	{ name: "reveal: turning a seat over keeps a nominate pick", viewer: "storyteller", seat: 2, enter: (s) => { reveal(s, [1]); changeNominee(); }, commands: [{ command: "reveal.seat", payload: { seatNumber: 2 } }], pick: { kind: "nominee" }, redraws: 0 },
	{ name: "reveal: during the countdown seats open menus", viewer: "storyteller", seat: 2, enter: (s) => { reveal(s, []); if (s.reveal) s.reveal.phase = "countdown"; }, seatMenu: 2 },
];

beforeEach(() => {
	resetOverlays();
	app.current = null;
	app.commandQueue = [];
	app.mutating = false;
	app.nominationPick = null;
	app.playerNightPickMode = false;
	app.playerNightResponse = [];
});

afterEach(() => {
	vi.restoreAllMocks();
});

function click(element: FakeElement | undefined) {
	const stopped = { propagation: false };
	const event = {
		stopPropagation: () => {
			stopped.propagation = true;
		},
		preventDefault: () => {},
	};
	for (const listener of element?.listeners.click ?? []) listener(event);
	return stopped.propagation;
}

function sent(): Array<{ command: string; payload: Record<string, unknown> }> {
	return app.commandQueue
		.map((frame) => JSON.parse(frame))
		.map(({ command, payload }) => ({ command, payload }));
}

describe.each(ROWS)("a click on a seat: $name", (row) => {
	it("does what the board does today", () => {
		const table = state();
		row.enter?.(table);
		if (row.unseated) {
			for (const participant of table.participants) {
				if (participant.name === "Ines") participant.seatNumber = null;
			}
		}
		app.current = { state: table, token: "token", name: row.viewer === "storyteller" ? "Rae" : row.viewer === "spectator" ? "Sasha" : "Ines", role: row.viewer };
		if (row.menuOpenOn) openOverlay("seat-menu", row.menuOpenOn);
		const render = vi.spyOn(bus, "renderJoinedView");
		const board = new FakeHTMLElement();
		renderSeatElements(
			board as unknown as HTMLElement,
			table,
			table.participants.find((participant) => participant.role === row.viewer) as never,
			undefined,
			undefined,
			false,
			[],
		);
		app.commandQueue = [];
		const tile = board.find(`seat-tile-${row.seat}`);

		if (row.viewer === "spectator") {
			expect(tile?.listeners.click).toBeUndefined();
			return;
		}
		click(tile);

		expect(sent()).toEqual(row.commands ?? []);
		expect(overlay("seat-menu")).toBe(row.seatMenu ?? null);
		expect(app.playerNightResponse.filter((chip) => chip.kind === "player").map((chip) => chip.name)).toEqual(row.nightPicks ?? []);
		expect(app.nominationPick).toEqual(row.pick ?? null);
		// A menu, a nomination pick or a night reply is drawn again once it changes.
		const nominationPickSent = sent().some(({ command }) => command.startsWith("nomination."));
		const changed =
			nominationPickSent ||
			row.seatMenu !== undefined ||
			row.menuOpenOn !== undefined ||
			(row.nightPicks?.length ?? 0) > 0;
		expect(render).toHaveBeenCalledTimes(row.redraws ?? (changed ? 1 : 0));
	});
});

describe("the guess token on another player's seat", () => {
	const guessClick = (enter?: (state: PublicTableState) => void) => {
		const table = state();
		enter?.(table);
		app.current = { state: table, token: "token", name: "Ines", role: "player" };
		const board = new FakeHTMLElement();
		renderSeatElements(board as unknown as HTMLElement, table, table.participants[1] as never, undefined, undefined, false, []);
		return { board, stopped: click(board.find("guess-token-2")) };
	};

	it("opens the guess picker outside pick and point modes", () => {
		const { stopped } = guessClick();
		expect(stopped).toBe(true);
		expect(overlay("guess-picker")).toBe(2);
	});

	it("leaves the click to the seat while picking at night", () => {
		const { stopped } = guessClick(nightPick);
		expect(stopped).toBe(false);
		expect(overlay("guess-picker")).toBeNull();
		expect(isOpen("player-night-card")).toBe(true);
	});

	it("leaves the click to the seat while pointing", () => {
		const { stopped } = guessClick((s) => pointing(s, []));
		expect(stopped).toBe(false);
		expect(overlay("guess-picker")).toBeNull();
	});
});
