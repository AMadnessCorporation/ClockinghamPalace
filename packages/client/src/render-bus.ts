import { isTypingTarget } from "./keymap.js";
import { app } from "./state.js";
import type { PublicTableState, StoredSession } from "./types.js";

// Runs after each drawing and returns true when the view must be drawn again.
type AfterRender = () => boolean;

type JoinScreenRenderer = (
	state: PublicTableState,
	remembered: StoredSession | null,
	hostToken: string | null,
) => void;

let renderJoinedViewInner: () => void = () => {};
let renderJoinScreenInner: JoinScreenRenderer = () => {};
let afterRender: AfterRender = () => false;

export function registerRenderers(
	renderJoinedInner: () => void,
	renderJoin: JoinScreenRenderer,
	after: () => boolean,
): void {
	renderJoinedViewInner = renderJoinedInner;
	renderJoinScreenInner = renderJoin;
	afterRender = after;
}

export function renderJoinedView(): void {
	if (!app.current || app.renderingJoinedView) return;
	app.renderingJoinedView = true;
	try {
		renderJoinedViewInner();
		// Buttons that do not fit beside the title move into the More menu; one
		// more drawing shows them there.
		for (let pass = 0; pass < 3 && afterRender(); pass += 1) {
			renderJoinedViewInner();
		}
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
