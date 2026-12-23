import { can } from "@clockingham/palace-engine";
import { sendChat, sendRoom } from "./commands.js";
import { el, isPhoneViewport } from "./dom.js";
import {
	closeOverlay,
	isOpen,
	overlayCloseButton,
	toggleOverlay,
} from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { initials } from "./shared.js";
import { app } from "./state.js";
import { renderTextPanel } from "./text.js";
import type {
	ChatConversationView,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function spawnEnvelopeAnimation(
	from: string,
	to: string,
	size: number,
): void {
	if (!app.current) return;
	const seatOf = (name: string): number | null =>
		app.current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.name === name &&
				participant.seatNumber !== null,
		)?.seatNumber ?? null;
	const fromSeat = seatOf(from);
	const toSeat = seatOf(to);
	if (fromSeat === null || toSeat === null) return;
	const fromTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${fromSeat}"] [data-testid="seat-tile"]`,
	);
	const toTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${toSeat}"] [data-testid="seat-tile"]`,
	);
	if (!fromTile || !toTile) return;
	const start = fromTile.getBoundingClientRect();
	const end = toTile.getBoundingClientRect();
	const startX = start.left + start.width / 2;
	const startY = start.top + start.height / 2;
	const dx = end.left + end.width / 2 - startX;
	const dy = end.top + end.height / 2 - startY;
	const reduced =
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	const clamped = Math.max(0, Math.min(size, 180));
	const count = reduced
		? 1
		: Math.max(1, Math.min(6, 1 + Math.floor(clamped / 30)));
	const minFont = Math.max(24, start.width * 0.25);
	const maxFont = Math.max(minFont, start.width * 0.9);
	const fontSize = reduced
		? minFont
		: minFont + (maxFont - minFont) * Math.min(1, clamped / 180);
	const duration = reduced
		? 250
		: Math.max(700, Math.min(1600, 700 + clamped * 6));
	for (let index = 0; index < count; index += 1) {
		const node = el("span", "flying-envelope", "✉");
		node.dataset.testid = "flying-envelope";
		node.setAttribute("aria-hidden", "true");
		node.style.left = `${startX}px`;
		node.style.top = `${startY}px`;
		node.style.fontSize = `${Math.max(8, fontSize - (index % 2) * 2)}px`;
		document.body.append(node);
		const delay = reduced ? 0 : index * 70;
		const offset = (index - (count - 1) / 2) * 8;
		if (typeof node.animate === "function") {
			const animation = node.animate(
				[
					{
						transform:
							"translate(-50%, -50%) translate(0, 0) scale(0.75)",
						opacity: 0.9,
					},
					{
						transform: `translate(-50%, -50%) translate(${dx}px, ${dy + offset}px) scale(1)`,
						opacity: 0,
					},
				],
				{ duration, delay, easing: "ease-in-out", fill: "both" },
			);
			animation.onfinish = () => node.remove();
			animation.oncancel = () => node.remove();
		}
		window.setTimeout(() => node.remove(), duration + delay + 80);
	}
}

export function requestCountdownSeconds(expiresAt: number): number {
	return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

export function updateRequestCountdowns(): void {
	for (const countdown of document.querySelectorAll<HTMLElement>(
		'[data-testid="request-countdown"]',
	)) {
		const expiresAt = Number(countdown.dataset.expiresAt);
		if (!Number.isFinite(expiresAt)) continue;
		const remainingMs = Math.max(0, expiresAt - Date.now());
		countdown.textContent = `${Math.ceil(remainingMs / 1000)}s`;
		const card = countdown.closest<HTMLElement>('[data-testid="request-card"]');
		const progress = card?.querySelector<HTMLElement>(
			'[data-testid="request-progress"]',
		);
		if (progress) {
			progress.style.width = `${Math.max(0, Math.min(100, (remainingMs / 10_000) * 100))}%`;
		}
	}
}

export function renderRequestNodes(state: PublicTableState): HTMLElement[] {
	const nodes: HTMLElement[] = [];
	for (const request of state.requests ?? []) {
		const isGrimoire = request.kind === "grimoire";
		const card = el("div", "request-card");
		card.id = `request-card-${encodeURIComponent(request.id)}`;
		card.dataset.testid = "request-card";
		card.dataset.kind = request.kind ?? "chat";
		card.dataset.direction = request.direction;
		card.dataset.name = request.name;
		card.append(
			el(
				"strong",
				undefined,
				isGrimoire
					? request.direction === "incoming"
						? `${request.name} wants the grimoire`
						: `Asked ${request.name}`
					: request.direction === "incoming"
						? `${request.name} wants to talk`
						: `Asked ${request.name}`,
			),
		);
		if (!isGrimoire) {
			const meta = el("div", "request-meta");
			const countdown = el(
				"span",
				"request-countdown",
				`${requestCountdownSeconds(request.expiresAt ?? 0)}s`,
			);
			countdown.dataset.testid = "request-countdown";
			countdown.dataset.expiresAt = String(request.expiresAt ?? 0);
			meta.append(countdown);
			card.append(meta);
			const progress = el("div", "request-progress");
			progress.dataset.testid = "request-progress";
			progress.style.width = `${Math.max(
				0,
				Math.min(
					100,
					(((request.expiresAt ?? 0) - Date.now()) / 10_000) * 100,
				),
			)}%`;
			card.append(progress);
		}
		const actions = el("div", "request-actions");
		actions.id = `request-actions-${encodeURIComponent(request.id)}`;
		if (request.direction === "incoming") {
			const accept = el("button", "primary", "Accept");
			accept.type = "button";
			accept.id = `request-accept-${encodeURIComponent(request.id)}`;
			accept.dataset.testid = "request-accept";
			accept.addEventListener("click", () => {
				sendChat("accept", { requestId: request.id });
			});
			const decline = el("button", "secondary", "Decline");
			decline.type = "button";
			decline.id = `request-decline-${encodeURIComponent(request.id)}`;
			decline.dataset.testid = "request-decline";
			decline.addEventListener("click", () => {
				sendChat("decline", { requestId: request.id });
			});
			actions.append(accept, decline);
		} else if (!isGrimoire) {
			const cancel = el("button", "secondary", "Cancel");
			cancel.type = "button";
			cancel.id = `request-cancel-${encodeURIComponent(request.id)}`;
			cancel.dataset.testid = "request-cancel";
			cancel.addEventListener("click", () => {
				sendChat("cancel", { requestId: request.id });
			});
			actions.append(cancel);
		}
		if (actions.childNodes.length > 0) card.append(actions);
		nodes.push(card);
	}
	return nodes;
}

export function renderConversationNodes(state: PublicTableState): HTMLElement[] {
	const nodes: HTMLElement[] = [];
	for (const conversation of state.conversations ?? []) {
		const row = el("button", "conversation-row");
		row.type = "button";
		row.id = `conversation-row-${encodeURIComponent(conversation.id)}`;
		row.dataset.testid = "conversation-row";
		if (conversation.current === true) row.dataset.current = "true";
		if (conversation.listening === true) row.dataset.listening = "true";
		row.append(
			el(
				"span",
				"conversation-names",
				conversation.members.map((member) => member.name).join(", "),
			),
		);
		row.addEventListener("click", () => {
			if (app.current?.role === "storyteller") {
				sendChat("join", { conversationId: conversation.id });
			} else if (app.current?.role === "spectator") {
				sendChat("listen", { conversationId: conversation.id });
			}
		});
		nodes.push(row);
	}
	return nodes;
}

export function renderVoicePanel(state: PublicTableState, me: PublicParticipant): HTMLElement {
	const shell = el("aside", "voice-panel");
	shell.id = "voice-panel";
	const panel = el("div", "voice-content");
	panel.id = "voice-panel-content";
	panel.dataset.testid = "voice-panel";
	const audioSnapshot = app.comms?.getSnapshot() ?? {
		hasMic: false,
		muted: false,
		deafened: false,
		connectedPeers: 0,
		relayedPeers: 0,
		relayedPeerIds: [],
		selfSpeaking: false,
		speakingPeerIds: [],
	};
	panel.dataset.audioPeers = String(audioSnapshot.connectedPeers);
	panel.dataset.relayedPeers = String(audioSnapshot.relayedPeers);

	const header = el("div", "voice-header");
	header.id = "voice-header";
	header.append(el("h2", undefined, "Voice"));
	const hide = el("button", "icon-button", "‹");
	hide.type = "button";
	hide.id = "voice-hide-panel";
	hide.dataset.action = "hide-panel";
	hide.setAttribute("aria-label", "Hide panel");
	hide.addEventListener("click", () => {
		app.sidebarHidden = true;
		app.sheetOpen = false;
		renderJoinedView();
	});
	header.append(hide);
	panel.append(header);

	const myRoom = me.room ?? "square";

	if (audioSnapshot.hasMic) {
		const mute = el(
			"button",
			"secondary voice-mute",
			audioSnapshot.muted ? "Unmute" : "Mute",
		);
		mute.type = "button";
		mute.id = "voice-toggle-mute";
		mute.dataset.action = "toggle-mute";
		mute.setAttribute("aria-pressed", String(audioSnapshot.muted));
		mute.addEventListener("click", () => {
			const snapshot = app.comms?.getSnapshot();
			if (snapshot) app.comms?.setMuted(!snapshot.muted);
		});
		panel.append(mute);
	}

	const requestNodes = renderRequestNodes(state);
	if (requestNodes.length > 0) {
		panel.append(el("h3", "section-title", "Requests"));
		panel.append(...requestNodes);
	}
	panel.append(el("h3", "section-title", "Private Conversations"));
	const conversationNodes = renderConversationNodes(state);
	if (conversationNodes.length === 0) {
		panel.append(el("p", "muted", "None yet"));
	} else {
		panel.append(...conversationNodes);
	}

	panel.append(el("h3", "section-title", "Rooms"));
	const rooms = el("div", "rooms");
	rooms.id = "voice-rooms";
	const roomRow = (room: string, label: string) => {
		const row = el("button", "room-row");
		row.type = "button";
		row.id = `room-row-${encodeURIComponent(room)}`;
		row.dataset.action = `room-${room}`;
		if (
			!can(
				{ role: me.role, seatNumber: me.seatNumber },
				room === "square" ? "room.leave" : "room.enter",
				state,
				{ room },
			).ok
		) {
			row.disabled = true;
		}
		const members = state.participants
			.filter(
				(p) =>
					p.role !== "spectator" &&
					(p.room ?? "square") === room,
			)
			.map((p) => p.name);
		row.append(
			el("span", undefined, label),
			el(
				"span",
				"muted",
				members.length > 0 ? members.join(", ") : "empty",
			),
		);
		row.addEventListener("click", () => sendRoom(room));
		return row;
	};
	if (myRoom !== "square") rooms.append(roomRow("square", "Town square"));
	for (const room of state.rooms ?? []) {
		rooms.append(roomRow(room, room));
	}
	panel.append(rooms);
	panel.append(el("h3", "text-title", "Text"));

	shell.append(panel, renderTextPanel(state, me));

	return shell;
}

function renderMemberSquares(
	members: HTMLElement,
	list: ReadonlyArray<Pick<PublicParticipant, "name" | "role">>,
	state: PublicTableState,
	me: PublicParticipant,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): number {
	let count = 0;
	for (const member of list) {
		if (member.role === "spectator") continue;
		count += 1;
		const square = el("div", "conversation-member");
		square.dataset.testid = "conversation-member";
		square.dataset.name = member.name;
		const isMe = member.name === me.name && member.role === me.role;
		let speaking = false;
		if (isMe) {
			speaking = selfSpeaking;
		} else {
			const participant = state.participants.find(
				(candidate) =>
					candidate.name === member.name && candidate.role === member.role,
			);
			speaking = Boolean(
				participant?.peerId &&
					speakingPeerIds.includes(participant.peerId),
			);
		}
		if (speaking) square.classList.add("speaking");
		square.append(
			el("span", "conversation-member-initials", initials(member.name)),
			el("span", "conversation-member-name", member.name),
		);
		members.append(square);
	}
	return count;
}

function conversationMembersEl(count: number): HTMLElement {
	return el(
		"div",
		`conversation-members layout-${Math.min(count, 4)}`,
	);
}

export function renderRoomOverlay(
	room: string,
	state: PublicTableState,
	me: PublicParticipant,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): HTMLElement | null {
	if (me.role === "spectator" || room === "square") return null;
	const roomMembers = state.participants.filter(
		(participant) =>
			participant.role !== "spectator" &&
			(participant.room ?? "square") === room,
	);
	const members = conversationMembersEl(roomMembers.length);
	renderMemberSquares(
		members,
		roomMembers,
		state,
		me,
		selfSpeaking,
		speakingPeerIds,
	);
	const overlay = el("div", "conversation-overlay");
	const overlayKey = `room-${encodeURIComponent(room)}`;
	overlay.id = `conversation-overlay-${overlayKey}`;
	overlay.dataset.testid = "conversation-overlay";
	members.id = `conversation-members-${overlayKey}`;
	overlay.append(members);
	const actions = el("div", "conversation-actions");
	actions.id = `conversation-actions-${overlayKey}`;
	const leave = el("button", "secondary conversation-leave", "Leave");
	leave.type = "button";
	leave.id = `conversation-leave-${overlayKey}`;
	leave.dataset.testid = "conversation-leave";
	leave.addEventListener("click", () => sendRoom("square"));
	actions.append(leave);
	overlay.append(actions);
	return overlay;
}

export function renderConversationOverlay(
	conversation: ChatConversationView,
	state: PublicTableState,
	me: PublicParticipant,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): HTMLElement {
	const overlay = el("div", "conversation-overlay");
	const overlayKey = encodeURIComponent(conversation.id);
	overlay.id = `conversation-overlay-${overlayKey}`;
	overlay.dataset.testid = "conversation-overlay";
	const memberCount = conversation.members.filter(
		(member) => member.role !== "spectator",
	).length;
	const members = conversationMembersEl(memberCount);
	members.id = `conversation-members-${overlayKey}`;
	renderMemberSquares(
		members,
		conversation.members,
		state,
		me,
		selfSpeaking,
		speakingPeerIds,
	);
	overlay.append(members);
	const actions = el("div", "conversation-actions");
	actions.id = `conversation-actions-${overlayKey}`;
	const nightPlayer = me.role === "player" && state.phase === "night";
	if (!nightPlayer) {
		const add = el("button", "primary conversation-add-player", "Add player");
		add.type = "button";
		add.id = `conversation-add-player-${overlayKey}`;
		add.dataset.testid = "conversation-add-player";
		add.addEventListener("click", () => {
			toggleOverlay("conversation-add-menu");
			renderJoinedView();
		});
		actions.append(add);
	}
	const leave = el(
		"button",
		"secondary conversation-leave",
		"Leave (Backspace)",
	);
	leave.type = "button";
	leave.id = `conversation-leave-${overlayKey}`;
	leave.dataset.testid = "conversation-leave";
	leave.addEventListener("click", () => {
		closeOverlay("conversation-add-menu");
		sendChat("leave", {});
	});
	actions.append(leave);
	overlay.append(actions);
	if (isOpen("conversation-add-menu") && !nightPlayer) {
		const menu = el("div", "conversation-add-menu");
		menu.id = `conversation-add-menu-${overlayKey}`;
		menu.dataset.testid = "conversation-add-menu";
		if (isPhoneViewport()) {
			menu.append(
				overlayCloseButton("conversation-add-menu", "add player menu"),
			);
		}
		const memberNames = new Set(
			conversation.members.map((member) => member.name.toLowerCase()),
		);
		for (const option of state.participants.filter(
			(participant) =>
				participant.role === "player" &&
				!memberNames.has(participant.name.toLowerCase()),
		)) {
			const button = el(
				"button",
				"conversation-add-option",
				option.name,
			);
			button.type = "button";
			button.id = `conversation-add-option-${overlayKey}-${encodeURIComponent(option.name)}`;
			button.dataset.testid = "conversation-add-option";
			button.dataset.name = option.name;
			button.addEventListener("click", () => {
				closeOverlay("conversation-add-menu");
				sendChat("request", { toName: option.name });
				renderJoinedView();
			});
			menu.append(button);
		}
		overlay.append(menu);
	}
	return overlay;
}

export function renderRecallIndicator(): HTMLElement {
	const indicator = el(
		"div",
		"recall-indicator",
		"Gong — Return to the town square",
	);
	indicator.id = "recall-indicator";
	indicator.dataset.testid = "recall-indicator";
	indicator.setAttribute("role", "status");
	return indicator;
}
