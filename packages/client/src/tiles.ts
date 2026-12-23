import { el } from "./dom.js";
import type { PublicParticipant } from "./types.js";

export type TileState = {
	speaking?: boolean;
	mine?: boolean;
	picked?: boolean;
	dimmed?: boolean;
	conversation?: boolean;
};

export function applyTileState(tile: HTMLElement, state: TileState): void {
	if (state.speaking) tile.classList.add("speaking");
	if (state.mine) tile.classList.add("mine");
	if (state.picked) tile.dataset.picked = "true";
	if (state.dimmed) {
		tile.dataset.dimmed = "true";
		tile.classList.add("dimmed");
	}
	if (state.conversation) {
		tile.dataset.conversation = "true";
		tile.classList.add("in-conversation");
	}
}

export function createTile(
	tag: "button" | "div",
	className: string,
	state: TileState = {},
): HTMLElement {
	const tile = el(tag, className);
	if (tile instanceof HTMLButtonElement) tile.type = "button";
	applyTileState(tile, state);
	return tile;
}

export function participantSpeaking(
	participant: Pick<
		PublicParticipant,
		"name" | "peerId" | "disconnected"
	>,
	me: Pick<PublicParticipant, "name">,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): boolean {
	if (participant.disconnected === true) return false;
	if (participant.name === me.name) return selfSpeaking;
	return (
		Boolean(participant.peerId) &&
		speakingPeerIds.includes(participant.peerId ?? "")
	);
}

export function mutedMarker(): HTMLElement {
	const marker = el("span", "muted-marker", "Muted");
	marker.dataset.testid = "muted-marker";
	marker.setAttribute("aria-label", "Muted");
	return marker;
}

export function roomMarker(room: string): HTMLElement {
	const marker = el("span", "room-marker", room);
	marker.dataset.testid = "room-marker";
	marker.setAttribute("aria-label", `In ${room}`);
	return marker;
}
