import { sendChat } from "./commands.js";
import { el } from "./dom.js";
import { closeOverlay } from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type { PublicParticipant, PublicTableState } from "./types.js";

export function renderUsersOverlay(state: PublicTableState): HTMLElement {
	const overlay = el("section", "users-overlay");
	overlay.dataset.testid = "users-overlay";
	overlay.id = "users-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "Users");
	const storyteller = app.current?.role === "storyteller";
	const joinLink = state.joinUrl ?? `${window.location.origin}/t/${state.tableId}`;

	const header = el("div", "users-overlay-header");
	header.id = "users-overlay-header";
	const title = el("h2", "users-overlay-title", "Users");
	title.id = "users-overlay-title";
	header.append(title);
	const close = el("button", "users-close");
	close.type = "button";
	close.id = "users-overlay-close";
	close.append("Close ", el("span", "key-hint", "Esc"));
	close.addEventListener("click", () => {
		closeOverlay("users");
		renderJoinedView();
	});
	header.append(close);
	overlay.append(header);

	const row = (
		testid: string | null,
		label: string,
		value: string | HTMLElement,
	): HTMLElement => {
		const line = el("div", "users-row");
		if (testid) line.dataset.testid = testid;
		line.append(el("span", "users-row-label", label));
		const valueEl = el("span", "users-row-value");
		if (typeof value === "string") valueEl.textContent = value;
		else valueEl.append(value);
		line.append(valueEl);
		return line;
	};
	const detailRow = (cells: HTMLElement[], single = false): HTMLElement => {
		const line = el(
			"div",
			single ? "users-detail-row single" : "users-detail-row",
		);
		line.append(...cells);
		return line;
	};

	const tableValue = el("span", "users-table-value");
	tableValue.id = "users-table-value";
	tableValue.append(el("span", undefined, state.name));
	const copy = el("button", "users-copy-link", "Copy link");
	copy.type = "button";
	copy.id = "users-copy-link";
	copy.dataset.action = "overlay-copy-link";
	copy.addEventListener("click", () => {
		if (navigator.clipboard?.writeText) {
			void navigator.clipboard.writeText(joinLink).catch(() => {
				// Clipboard blocked; the link stays available in the address bar.
			});
		}
	});
	tableValue.append(copy);
	const gameInProgress =
		state.gameStarted === true || (state.phase ?? "day") === "night";
	const revealNotStarted =
		state.reveal === undefined || state.reveal.phase === "countdown";
	const pendingGrimoireRequest = (state.requests ?? []).some(
		(request) =>
			request.kind === "grimoire" && request.direction === "outgoing",
	);
	if (
		app.current?.role === "spectator" &&
		gameInProgress &&
		revealNotStarted &&
		state.grimoireReadOnly !== true &&
		!pendingGrimoireRequest
	) {
		const requestGrimoire = el(
			"button",
			"users-request-grimoire",
			"Request grimoire",
		);
		requestGrimoire.type = "button";
		requestGrimoire.id = "users-request-grimoire";
		requestGrimoire.addEventListener("click", () => {
			sendChat("request-grimoire");
		});
		tableValue.append(requestGrimoire);
	}
	const tableRow = row("users-table", "Table", tableValue);

	const details = el("div", "users-details");
	details.id = "users-details";
	if (storyteller) {
		const grimoireAccess = state.grimoireAccess ?? "ask";
		const grimoireLabel =
			grimoireAccess === "yes"
				? "Yes"
				: grimoireAccess === "no"
					? "No"
					: "Ask";
		details.append(
			detailRow([
				tableRow,
				row("users-grimoire-access", "Grimoire access", grimoireLabel),
			]),
		);
	} else {
		details.append(detailRow([tableRow], true));
	}
	const connectionValue = el("span", "users-connection");
	connectionValue.id = "users-connection";
	connectionValue.append(
		el("span", "connection-dot"),
		app.latencyMs === null ? "Connected · measuring" : `Connected · ${app.latencyMs} ms`,
	);
	details.append(
		detailRow([
			row("users-host-connection", "Host connection", connectionValue),
			row("users-script", "Script", state.scriptName),
		]),
	);
	const phase = state.phase ?? "day";
	details.append(
		detailRow([
			row(
				null,
				"Joining",
				state.locked ? "Locked" : "Open to new players",
			),
			row("users-phase", "Phase", phase === "night" ? "Night" : "Day"),
		]),
	);
	overlay.append(details);

	const groups: Array<[string, string, PublicParticipant["role"]]> = [
		["storytellers", "Storytellers", "storyteller"],
		["players", "Players", "player"],
		["spectators", "Spectators", "spectator"],
	];
	for (const [key, label, role] of groups) {
		const members = state.participants.filter(
			(participant) => participant.role === role,
		);
		const group = el("section", "users-group");
		group.id = `users-group-${key}`;
		group.dataset.testid = `users-group-${key}`;
		const heading = el("h3", "users-group-heading");
		heading.append(
			el("span", undefined, label),
			el("span", "users-group-count", `· ${members.length}\u00a0`),
		);
		group.append(heading);
		const chips = el("div", "users-chips");
		chips.id = `users-chips-${key}`;
		const relayed = app.comms?.getSnapshot()?.relayedPeerIds ?? [];
		for (const member of members) {
			const chip = el("span", "chip", member.name);
			chip.id = `users-chip-${key}-${encodeURIComponent(member.name)}`;
			chip.dataset.testid = "users-chip";
			const isSelf =
				app.current?.name === member.name && app.current?.role === member.role;
			if (member.disconnected === true) {
				chip.dataset.disconnected = "true";
				chip.title = "Disconnected";
				chip.setAttribute("aria-label", "Disconnected");
			}
			if (!isSelf && member.peerId && relayed.includes(member.peerId)) {
				chip.style.borderStyle = "dashed";
				const label =
					member.disconnected === true
						? "Disconnected, through the host"
						: "Through the host";
				chip.title = label;
				chip.setAttribute("aria-label", label);
			}
			chips.append(chip);
		}
		group.append(chips);
		overlay.append(group);
	}
	return overlay;
}
