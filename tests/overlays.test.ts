import { afterEach, describe, expect, it, vi } from "vitest";

// state.ts builds the table element when it loads, and Node has no document.
vi.stubGlobal("document", {
	createElement: () => ({ dataset: {}, setAttribute() {} }),
});

const {
	CLOSES_WHEN_OPENED,
	closeOverlay,
	closeOverlays,
	dismissOverlays,
	isOpen,
	OVERLAY_ROOTS,
	openOverlay,
	openOverlayIds,
	overlay,
	outsidePress,
	resetOverlays,
	toggleOverlay,
} = await import("../packages/client/src/overlays.js");

type Target = { closest(selector: string): unknown };

// A stand-in value for each overlay; the manager only stores it.
const SAMPLES: Record<string, unknown> = {
	"night-card": {},
	"timer-dialog": {},
	"undo-confirm": {},
	"script-change-confirm": {},
	"grimoire-copy-editor": {},
	"player-grimoire-copy": {},
};
const sample = (id: string) => SAMPLES[id] ?? true;
// The unit test opens every overlay with a stand-in value, whatever its type.
const open = openOverlay as unknown as (id: string, value?: unknown) => void;
const is = isOpen as unknown as (id: string) => boolean;
const ALL_IDS = Object.keys(OVERLAY_ROOTS);

const outside = { closest: () => null };
const inside = (root: string): Target => ({
	closest: (selector: string) => (selector === root ? {} : null),
});

// Panels the board is part of: a press on the board is how they are used.
const BOARD_USABLE = ["player-night-card", "reminder-popup"];
const DESKTOP_BOARD_USABLE = [
	"night-card",
	"grimoire-copy-editor",
	"player-grimoire-copy",
];

describe("overlay manager", () => {
	afterEach(() => {
		resetOverlays();
	});

	it("opens an overlay with its value, toggles it and closes it", () => {
		expect(overlay("seat-menu")).toBeNull();
		expect(isOpen("seat-menu")).toBe(false);
		open("seat-menu", 3);
		expect(overlay("seat-menu")).toBe(3);
		expect(isOpen("seat-menu")).toBe(true);
		toggleOverlay("seat-menu", 3);
		expect(isOpen("seat-menu")).toBe(false);
		toggleOverlay("seat-menu", 5);
		expect(overlay("seat-menu")).toBe(5);
		closeOverlay("seat-menu");
		expect(isOpen("seat-menu")).toBe(false);

		open("timer-dialog", {
			minutes: "5",
			title: "",
			sound: true,
			pauseDuringNominations: true,
		});
		// A draft keeps its identity, so a field can edit it in place.
		const draft = overlay("timer-dialog");
		if (!draft) throw new Error("The timer dialog is open");
		draft.minutes = "7";
		expect(overlay("timer-dialog")?.minutes).toBe("7");
	});

	it("opens an overlay without a value", () => {
		open("users");
		expect(overlay("users")).toBe(true);
		expect(openOverlayIds()).toEqual(["users"]);
	});

	it("closes the overlays the table names when another opens, and no others", () => {
		const ids = ALL_IDS;
		expect(Object.keys(CLOSES_WHEN_OPENED).sort()).toEqual(
			[
				"alignment-picker",
				"clear-game-dialog",
				"game-result",
				"ghost-votes",
				"guess-picker",
				"new-game-dialog",
				"night-card",
				"player-night-card",
				"reminder-picker",
				"seat-menu",
				"setup",
				"storyteller-menu",
				"storytelling-controls",
				"token-editor",
				"unseat-confirm",
				"undo-confirm",
			].sort(),
		);
		for (const id of ids) {
			resetOverlays();
			open("users");
			const closed = CLOSES_WHEN_OPENED[id] ?? [];
			for (const other of closed) open(other as never, sample(other));
			open(id as never, sample(id));
			for (const other of closed) {
				expect(is(other), `${id} closes ${other}`).toBe(false);
			}
			expect(is("users"), `${id} leaves users alone`).toBe(true);
			expect(is(id)).toBe(true);
		}
	});

	it("toggling one of a pair that close each other leaves only the one opened", () => {
		open("new-game-dialog");
		toggleOverlay("game-result");
		expect(isOpen("new-game-dialog")).toBe(false);
		expect(isOpen("game-result")).toBe(true);
		toggleOverlay("new-game-dialog");
		expect(isOpen("game-result")).toBe(false);
		expect(isOpen("new-game-dialog")).toBe(true);
	});

	it("Esc closes every open overlay, the player night card included", () => {
		for (const id of ALL_IDS) open(id as never, sample(id));
		expect(closeOverlays()).toBe(true);
		for (const id of ALL_IDS) expect(is(id)).toBe(false);
		expect(closeOverlays()).toBe(false);
	});

	it("a press outside closes every open overlay except the setup screen", () => {
		open("setup", "characters");
		open("timer-dialog", { minutes: "5", title: "", sound: true, pauseDuringNominations: true });
		expect(outsidePress(outside, false)).toBe(true);
		expect(dismissOverlays(false)).toBe(true);
		expect(isOpen("timer-dialog")).toBe(false);
		expect(isOpen("setup")).toBe(true);
	});

	it("a press outside with a menu open beside a board-usable panel closes only the menu", () => {
		openOverlay("night-card", {});
		openOverlay("seat-menu", 3);
		expect(outsidePress(outside, false)).toBe(true);
		expect(dismissOverlays(false)).toBe(true);
		expect(isOpen("seat-menu")).toBe(false);
		expect(isOpen("night-card")).toBe(true);

		resetOverlays();
		openOverlay("player-night-card");
		openOverlay("users");
		expect(dismissOverlays(true)).toBe(true);
		expect(isOpen("users")).toBe(false);
		expect(isOpen("player-night-card")).toBe(true);
	});

	it("nothing is outside a setup screen, a dismissed board or a lone board-usable panel", () => {
		expect(outsidePress(outside, false)).toBe(false);
		open("setup", "characters");
		expect(outsidePress(outside, false)).toBe(false);
		resetOverlays();
		for (const id of [...BOARD_USABLE, ...DESKTOP_BOARD_USABLE]) {
			resetOverlays();
			open(id as never, sample(id));
			expect(outsidePress(outside, false), `${id} on desktop`).toBe(false);
		}
	});

	it("on a phone the night card and the grimoire copies are sheets that close from outside", () => {
		for (const id of DESKTOP_BOARD_USABLE) {
			resetOverlays();
			open(id as never, sample(id));
			expect(outsidePress(outside, true), `${id} on a phone`).toBe(true);
		}
		for (const id of BOARD_USABLE) {
			resetOverlays();
			open(id as never, sample(id));
			expect(outsidePress(outside, true), `${id} on a phone`).toBe(false);
		}
	});

	it("a press inside an open overlay is not outside", () => {
		open("new-game-dialog");
		expect(outsidePress(inside('[data-testid="new-game-dialog"]'), false)).toBe(false);
		// The backdrop around a dialog is outside it.
		expect(outsidePress(inside(".token-editor-overlay"), false)).toBe(true);
		resetOverlays();
		for (const id of ALL_IDS) {
			if ([...BOARD_USABLE, ...DESKTOP_BOARD_USABLE, "setup"].includes(id)) {
				continue;
			}
			resetOverlays();
			open(id as never, sample(id));
			expect(
				outsidePress(inside(OVERLAY_ROOTS[id]), false),
				`inside ${id}`,
			).toBe(false);
			expect(outsidePress(inside(".table-view"), false), id).toBe(true);
		}
	});

	it("resetting for a new table or game closes every overlay", () => {
		open("seat-menu", 2);
		open("users");
		resetOverlays();
		expect(openOverlayIds()).toEqual([]);
	});
});
