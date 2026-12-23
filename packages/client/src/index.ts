import { startDiagnosticsView } from "./diagnostics.js";
import { isPhoneViewport } from "./dom.js";
import { renderJoinScreen, startJoined } from "./join.js";
import { renderJoinedViewInner } from "./joined-view.js";
import { bindingForEvent, isTypingTarget } from "./keymap.js";
import { updatePointingCountdownDisplays } from "./nominations.js";
import { dismissOverlays, outsidePress } from "./overlays.js";
import { registerRenderers, renderJoinedView } from "./render-bus.js";
import {
	readHashToken,
	readStored,
	stripHashToken,
	stripHostToken,
	writeStored,
} from "./session-storage.js";
import { handleKeymapAction } from "./shortcuts.js";
import {
	app,
	clearTable,
	sidePanelsCollapsed,
	table,
} from "./state.js";
import { updateTextFades } from "./text.js";
import { updateTimerDisplays } from "./timer.js";
import { fitTopbar } from "./topbar.js";
import type { PublicTableState, Session } from "./types.js";
import { updateRequestCountdowns } from "./voice.js";

export const packageName = "@clockingham/palace-client";

async function boot(): Promise<void> {
	document.getElementById("app")?.append(table);
	startDiagnosticsView();
	// The top bar and the side panels follow the window width, so a size always
	// looks the same whether the window was resized to it or loaded there.
	let width = { phone: isPhoneViewport(), collapsed: sidePanelsCollapsed() };
	window.addEventListener("resize", () => {
		const next = { phone: isPhoneViewport(), collapsed: sidePanelsCollapsed() };
		if (!app.current) {
			width = next;
			return;
		}
		if (next.collapsed !== width.collapsed) {
			app.sidebarHidden = next.collapsed;
			app.rightPanelHidden = next.collapsed;
		}
		if (next.phone !== width.phone || next.collapsed !== width.collapsed) {
			width = next;
			renderJoinedView();
		} else if (fitTopbar()) {
			renderJoinedView();
		}
	});
	window.setInterval(() => {
		updateRequestCountdowns();
		updateTimerDisplays();
		updatePointingCountdownDisplays();
	}, 250);
	window.setInterval(updateTextFades, 1000);
	let swallowClickUntil = 0;
	document.addEventListener(
		"pointerdown",
		(event) => {
			swallowClickUntil = 0;
			if (app.nominationPick !== null) return; // the board is how the nominator and nominee are picked
			const phone = isPhoneViewport();
			if (!app.current || !outsidePress(event.target, phone)) return;
			dismissOverlays(phone);
			renderJoinedView();
			event.stopPropagation();
			swallowClickUntil = Date.now() + 700;
		},
		true,
	);
	document.addEventListener(
		"click",
		(event) => {
			// A keyboard or assistive click (detail 0) never follows a pointer press.
			if (event.detail === 0) return;
			if (swallowClickUntil === 0 || Date.now() > swallowClickUntil) return;
			swallowClickUntil = 0;
			event.stopPropagation();
			event.preventDefault();
		},
		true,
	);
	document.addEventListener("keydown", (event) => {
		if (!app.current) return;
		const binding = bindingForEvent(event, app.current.role);
		if (binding) handleKeymapAction(binding.action, event);
	});
	document.addEventListener("keyup", (event) => {
		if (event.code !== "Period" || !app.pushToTalkHeld) return;
		app.pushToTalkHeld = false;
		if (!app.comms) return;
		if (app.pushToTalkTimer !== null) window.clearTimeout(app.pushToTalkTimer);
		app.pushToTalkTimer = window.setTimeout(() => {
			app.pushToTalkTimer = null;
			app.comms?.setMuted(true);
		}, 250);
	});
	document.addEventListener("focusin", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		if (app.lastTypingFocus) return;
		app.lastTypingFocus = true;
		app.typingFocusOverride = true;
		try {
			renderJoinedView();
		} finally {
			app.typingFocusOverride = null;
		}
	});
	document.addEventListener("focusout", (event) => {
		if (app.renderingJoinedView) return;
		if (app.current?.role !== "player") return;
		if (!app.current.state.nomination?.locked) return;
		if (!isTypingTarget(event.target)) return;
		const next = isTypingTarget((event as FocusEvent).relatedTarget);
		if (next === app.lastTypingFocus) return;
		app.lastTypingFocus = next;
		app.typingFocusOverride = next;
		app.suppressWhisperRefocus = true;
		try {
			renderJoinedView();
		} finally {
			app.suppressWhisperRefocus = false;
			app.typingFocusOverride = null;
		}
	});

	const pathMatch = window.location.pathname.match(/^\/t\/([^/]+)\/?$/);
	const routeTableId = pathMatch
		? decodeURIComponent(pathMatch[1])
		: null;
	const endpoint = routeTableId
		? `/api/tables/${encodeURIComponent(routeTableId)}`
		: "/api/table";

	let state: PublicTableState;
	try {
		const res = await fetch(endpoint);
		if (!res.ok) throw new Error("table not found");
		state = (await res.json()) as PublicTableState;
	} catch {
		clearTable();
		const error = document.createElement("p");
		error.className = "panel error";
		error.setAttribute("role", "alert");
		error.textContent = "This table could not be found.";
		table.append(error);
		return;
	}

	const embeddedToken = readHashToken();
	if (embeddedToken) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${embeddedToken}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					writeStored(body.table.tableId, {
						tableId: body.table.tableId,
						token: embeddedToken,
						name: body.session.name,
						pronouns: body.session.pronouns ?? "",
						mic: false,
					});
					stripHostToken();
					stripHashToken();
					startJoined(
						body.table,
						embeddedToken,
						body.session.name,
						body.session.role,
						false,
					);
					return;
				}
			}
		} catch {
			// Fall through to stored sessions or the join screen.
		}
	}

	const stored = readStored(state.tableId);
	const hostToken = new URLSearchParams(window.location.search).get(
		"hostToken",
	);

	if (stored?.tableId === state.tableId) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${stored.token}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					stripHostToken();
					startJoined(
						body.table,
						stored.token,
						body.session.name,
						body.session.role,
						stored.mic ?? false,
					);
					return;
				}
			}
		} catch {
			// Fall through to the join screen.
		}
	}

	renderJoinScreen(state, stored, hostToken);
}

registerRenderers(renderJoinedViewInner, renderJoinScreen, fitTopbar);

void boot();
