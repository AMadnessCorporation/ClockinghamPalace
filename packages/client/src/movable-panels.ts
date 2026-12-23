import { isPhoneViewport } from "./dom.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";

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
