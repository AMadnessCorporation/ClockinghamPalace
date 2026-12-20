import { isTypingTarget } from "./keymap.js";
import { app } from "./state.js";
import type { PublicTableState, StoredSession } from "./types.js";

type JoinScreenRenderer = (
	state: PublicTableState,
	remembered: StoredSession | null,
	hostToken: string | null,
) => void;

let renderJoinedViewInner: () => void = () => {};
let renderJoinScreenInner: JoinScreenRenderer = () => {};

export function registerRenderers(
	renderJoinedInner: () => void,
	renderJoin: JoinScreenRenderer,
): void {
	renderJoinedViewInner = renderJoinedInner;
	renderJoinScreenInner = renderJoin;
}

export function renderJoinedView(): void {
	if (!app.current || app.renderingJoinedView) return;
	app.renderingJoinedView = true;
	try {
		renderJoinedViewInner();
	} finally {
		app.lastTypingFocus = isTypingTarget(document.activeElement);
		app.renderingJoinedView = false;
	}
}

export function renderJoinScreen(
	state: PublicTableState,
	remembered: StoredSession | null,
	hostToken: string | null,
): void {
	renderJoinScreenInner(state, remembered, hostToken);
}
