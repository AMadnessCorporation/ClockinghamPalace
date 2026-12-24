import { isPhoneViewport } from "./dom.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type { CardChip, GrimoireSnapshot } from "./types.js";

const overlayRoots = {
	"seat-menu": '[data-testid="seat-menu"]',
	"storyteller-menu": '[data-testid="storyteller-menu"]',
	"toolbar-more": '[data-testid="toolbar-more-menu"]',
	"topbar-overflow": '[data-testid="topbar-overflow-menu"]',
	"storytelling-controls": '[data-testid="storytelling-controls-menu"]',
	"conversation-add-menu": '[data-testid="conversation-add-menu"]',
	"reminder-actions": '[data-testid="reminder-actions"]',
	"reminder-picker": '[data-testid="reminder-picker"]',
	"reminder-popup": '[data-testid="reminder-popup"]',
	"token-editor": '[data-testid="token-editor"]',
	"alignment-picker": '[data-testid="alignment-picker"]',
	"unseat-confirm": '[data-testid="unseat-confirm"]',
	"undo-confirm": '[data-testid="undo-confirm"]',
	"leave-confirm": '[data-testid="leave-confirm"]',
	"clear-game-dialog": '[data-testid="clear-game-dialog"]',
	"new-game-dialog": '[data-testid="new-game-dialog"]',
	"game-result": '[data-testid="game-result-panel"]',
	"script-change-confirm": '[data-testid="script-change-confirm"]',
	"timer-dialog": '[data-testid="timer-dialog"]',
	"night-card": '[data-testid="night-card"]',
	"grimoire-copy-editor": ".grimoire-copy-overlay:not(.player)",
	"player-grimoire-copy": ".grimoire-copy-overlay.player",
	"guess-picker": '[data-testid="guess-picker"]',
	"player-night-card": '[data-testid="player-night-card"]',
	"ghost-votes": '[data-testid="ghost-votes-panel"]',
	"nominations-panel": '[data-testid="nominations-panel"]',
	users: '[data-testid="users-overlay"]',
	shortcuts: '[data-testid="shortcuts-overlay"]',
	settings: '[data-testid="settings-panel"]',
	setup: '[data-testid="setup-screen"]',
} as const;

export type OverlayId = keyof typeof overlayRoots;

export const OVERLAY_ROOTS: Record<string, string> = overlayRoots;

export interface OverlayValues {
	"seat-menu": number;
	"storyteller-menu": string;
	"toolbar-more": true;
	"topbar-overflow": true;
	"storytelling-controls": true;
	"conversation-add-menu": true;
	"reminder-actions": string;
	"reminder-picker": number;
	"reminder-popup": number;
	"token-editor": number;
	"alignment-picker": number;
	"unseat-confirm": number;
	"undo-confirm": {
		seq: number;
		actorName: string;
		description: string;
	};
	"leave-confirm": true;
	"clear-game-dialog": true;
	"new-game-dialog": true;
	"game-result": true;
	"script-change-confirm": { scriptId: string; scriptName: string };
	"timer-dialog": {
		minutes: string;
		title: string;
		sound: boolean;
		pauseDuringNominations: boolean;
	};
	"night-card": {
		seatNumber: number;
		recipients: Array<{ name: string; seatNumber: number }>;
		message: CardChip[];
		pickerOpen: boolean;
		characterPickerOpen: boolean;
		playerPickerOpen: boolean;
		customOpen: boolean;
	};
	"grimoire-copy-editor": {
		snapshot: GrimoireSnapshot;
		picker:
			| { kind: "seat"; seatIndex: number }
			| { kind: "bluff"; index: number }
			| null;
	};
	"player-grimoire-copy": {
		snapshot: GrimoireSnapshot;
		nightNumber: number;
	};
	"guess-picker": number;
	"player-night-card": true;
	"ghost-votes": number;
	"nominations-panel": true;
	users: true;
	shortcuts: true;
	settings: true;
	setup: "characters" | "edition" | "rules" | "seats";
}

export const CLOSES_WHEN_OPENED: Readonly<
	Partial<Record<string, readonly string[]>>
> = {
	"seat-menu": ["storyteller-menu"],
	"storyteller-menu": ["seat-menu"],
	"token-editor": ["seat-menu"],
	"alignment-picker": ["seat-menu"],
	"reminder-picker": ["seat-menu", "reminder-actions"],
	"ghost-votes": ["seat-menu"],
	"unseat-confirm": ["seat-menu"],
	"night-card": ["seat-menu"],
	"guess-picker": ["seat-menu"],
	"player-night-card": ["seat-menu"],
	"storytelling-controls": ["toolbar-more"],
	"clear-game-dialog": ["storytelling-controls"],
	setup: ["storytelling-controls"],
	"undo-confirm": ["storytelling-controls"],
	"game-result": ["new-game-dialog"],
	"new-game-dialog": ["game-result"],
};

const openOverlays = new Map<OverlayId, unknown>();

// An overlay whose value is `true` opens without one.
type OpenArgs<K extends OverlayId> = OverlayValues[K] extends true
	? [value?: true]
	: [value: OverlayValues[K]];

export function openOverlay<K extends OverlayId>(
	id: K,
	...[value]: OpenArgs<K>
): void {
	for (const closing of CLOSES_WHEN_OPENED[id] ?? []) {
		closeOverlay(closing as OverlayId);
	}
	openOverlays.set(id, value === undefined ? true : value);
}

export function closeOverlay(id: OverlayId): void {
	openOverlays.delete(id);
}

export function toggleOverlay<K extends OverlayId>(
	id: K,
	...[value]: OpenArgs<K>
): void {
	if (openOverlays.has(id)) closeOverlay(id);
	else openOverlay(id, ...([value] as OpenArgs<K>));
}

export function overlay<K extends OverlayId>(id: K): OverlayValues[K] | null {
	if (!openOverlays.has(id)) return null;
	return openOverlays.get(id) as OverlayValues[K];
}

export function isOpen(id: OverlayId): boolean {
	return openOverlays.has(id);
}

export function openOverlayIds(): OverlayId[] {
	return [...openOverlays.keys()];
}

export function closeOverlays(): boolean {
	if (openOverlays.size === 0) return false;
	openOverlays.clear();
	return true;
}

export function dismissOverlays(phone: boolean): boolean {
	let closed = false;
	for (const id of [...openOverlays.keys()]) {
		if (id === "setup" || keepsBoardUsable(id, phone)) continue;
		openOverlays.delete(id);
		closed = true;
	}
	return closed;
}

export function resetOverlays(): void {
	openOverlays.clear();
}

// Panels the board is part of: they are used by pressing the board, so a
// press outside never closes them.
function keepsBoardUsable(id: OverlayId, phone: boolean): boolean {
	if (id === "player-night-card" || id === "reminder-popup") return true;
	return (
		!phone &&
		(id === "night-card" ||
			id === "grimoire-copy-editor" ||
			id === "player-grimoire-copy")
	);
}

export function outsidePress(target: unknown, phone: boolean): boolean {
	if (openOverlays.size === 0) return false;
	const open = [...openOverlays.keys()];
	// The setup screen fills the view, so nothing is outside it.
	if (open.every((id) => id === "setup" || keepsBoardUsable(id, phone)))
		return false;
	const closest = (
		target as { closest?: (selector: string) => unknown } | null
	)?.closest;
	if (typeof closest !== "function") return true;
	for (const id of open) {
		if (closest.call(target, OVERLAY_ROOTS[id])) return false;
	}
	return true;
}

export function overlayCloseButton(
	id: OverlayId,
	label: string,
): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "users-close";
	button.textContent = "Close";
	button.dataset.testid = "overlay-close";
	button.setAttribute("aria-label", `Close ${label}`);
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		closeOverlay(id);
		renderJoinedView();
	});
	return button;
}

type PanelPosition = { left: number; top: number };
type StoredPositions = Record<string, PanelPosition>;

const STORAGE_PREFIX = "clockingham:panel-positions:";
const MOVE_THRESHOLD = 3;

function storageKey(): string | null {
	const tableId = app.current?.state.tableId;
	return tableId ? `${STORAGE_PREFIX}${tableId}` : null;
}

function readPositions(): StoredPositions {
	const key = storageKey();
	if (!key) return {};
	try {
		const raw = window.localStorage.getItem(key);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			Array.isArray(parsed)
		) {
			return {};
		}
		const positions: StoredPositions = {};
		for (const [panelKey, value] of Object.entries(
			parsed as Record<string, unknown>,
		)) {
			if (value === null || typeof value !== "object") continue;
			const candidate = value as { left?: unknown; top?: unknown };
			if (
				typeof candidate.left !== "number" ||
				typeof candidate.top !== "number" ||
				!Number.isFinite(candidate.left) ||
				!Number.isFinite(candidate.top)
			) {
				continue;
			}
			positions[panelKey] = {
				left: candidate.left,
				top: candidate.top,
			};
		}
		return positions;
	} catch {
		return {};
	}
}

function writePositions(positions: StoredPositions): void {
	const key = storageKey();
	if (!key) return;
	try {
		if (Object.keys(positions).length === 0) {
			window.localStorage.removeItem(key);
		} else {
			window.localStorage.setItem(key, JSON.stringify(positions));
		}
	} catch {
		// Storage can be unavailable; drag still works for this render.
	}
}

function clearPosition(panel: HTMLElement): void {
	panel.style.position = "";
	panel.style.left = "";
	panel.style.top = "";
	panel.style.right = "";
	panel.style.bottom = "";
	panel.style.transform = "";
	panel.style.margin = "";
}

function positionPanel(
	panel: HTMLElement,
	left: number,
	top: number,
): PanelPosition {
	panel.style.position = "fixed";
	panel.style.right = "auto";
	panel.style.bottom = "auto";
	panel.style.transform = "none";
	panel.style.margin = "0";
	const rect = panel.getBoundingClientRect();
	const viewportWidth = window.innerWidth;
	const viewportHeight = window.innerHeight;
	const clamped = {
		left:
			rect.width >= viewportWidth
				? 0
				: Math.max(0, Math.min(left, viewportWidth - rect.width)),
		top:
			rect.height >= viewportHeight
				? 0
				: Math.max(0, Math.min(top, viewportHeight - rect.height)),
	};
	// Viewport units keep the panel on screen as soon as the window resizes.
	panel.style.left = `max(0px, min(${left}px, calc(100vw - ${rect.width}px)))`;
	panel.style.top = `max(0px, min(${top}px, calc(100vh - ${rect.height}px)))`;
	return clamped;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	if (
		target.closest(
			'button, input, select, textarea, a, [role="button"]',
		)
	) {
		return true;
	}
	const editable = target.closest("[contenteditable]");
	return (
		editable !== null &&
		editable.getAttribute("contenteditable")?.toLowerCase() !== "false"
	);
}

function panelFor(key: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(
		`[data-movable="${key}"]`,
	);
}

function startDrag(key: string, event: PointerEvent): void {
	if (event.button !== 0) return;
	if (isInteractiveTarget(event.target)) return;
	if (isPhoneViewport()) return;
	const panel = panelFor(key);
	if (!panel) return;
	const rect = panel.getBoundingClientRect();
	const baseLeft = rect.left;
	const baseTop = rect.top;
	const startX = event.clientX;
	const startY = event.clientY;
	let dragging = false;
	let lastLeft = baseLeft;
	let lastTop = baseTop;
	const onMove = (moveEvent: PointerEvent) => {
		const dx = moveEvent.clientX - startX;
		const dy = moveEvent.clientY - startY;
		if (!dragging && Math.hypot(dx, dy) <= MOVE_THRESHOLD) return;
		dragging = true;
		moveEvent.preventDefault();
		const livePanel = panelFor(key);
		if (!livePanel) return;
		const clamped = positionPanel(livePanel, baseLeft + dx, baseTop + dy);
		lastLeft = clamped.left;
		lastTop = clamped.top;
	};
	const stop = () => {
		window.removeEventListener("pointermove", onMove);
		window.removeEventListener("pointerup", stop);
		window.removeEventListener("pointercancel", stop);
		if (!dragging) return;
		const positions = readPositions();
		positions[key] = { left: lastLeft, top: lastTop };
		writePositions(positions);
		const livePanel = panelFor(key);
		if (livePanel) positionPanel(livePanel, lastLeft, lastTop);
	};
	window.addEventListener("pointermove", onMove);
	window.addEventListener("pointerup", stop);
	window.addEventListener("pointercancel", stop);
}

function resetPanel(key: string, event: Event): void {
	if (isInteractiveTarget(event.target)) return;
	event.preventDefault();
	event.stopPropagation();
	const positions = readPositions();
	if (key in positions) {
		delete positions[key];
		writePositions(positions);
	}
	const panel = panelFor(key);
	if (panel) clearPosition(panel);
	renderJoinedView();
}

function bindHandle(key: string, handle: HTMLElement): void {
	if (handle.dataset.movableBound === "true") return;
	handle.dataset.movableBound = "true";
	handle.tabIndex = 0;
	if (key === "vote-card") {
		handle.setAttribute(
			"aria-label",
			"Vote. Press Enter to put this panel back in place",
		);
	}
	if (key === "timer-display") {
		handle.setAttribute(
			"aria-label",
			"Timer. Press Enter to put this panel back in place",
		);
	}
	handle.addEventListener("pointerdown", (event) => startDrag(key, event));
	handle.addEventListener("dblclick", (event) => resetPanel(key, event));
	handle.addEventListener("keydown", (event) => {
		if (event.key !== "Enter") return;
		resetPanel(key, event);
	});
}

let resizeListenerBound = false;

function ensureResizeListener(): void {
	if (resizeListenerBound) return;
	resizeListenerBound = true;
	window.addEventListener("resize", () => {
		if (app.current) syncMovablePanels();
	});
}

export function syncMovablePanels(): void {
	ensureResizeListener();
	if (!app.current) return;
	const panels = document.querySelectorAll<HTMLElement>("[data-movable]");
	if (isPhoneViewport()) {
		for (const panel of panels) clearPosition(panel);
		return;
	}
	const positions = readPositions();
	for (const panel of panels) {
		if (panel.classList.contains("picking")) {
			clearPosition(panel);
			continue;
		}
		const key = panel.dataset.movable;
		if (!key) continue;
		const stored = positions[key];
		if (stored) positionPanel(panel, stored.left, stored.top);
		else clearPosition(panel);
		const handle = panel.matches("[data-movable-handle]")
			? panel
			: panel.querySelector<HTMLElement>("[data-movable-handle]");
		if (handle) bindHandle(key, handle);
	}
}
