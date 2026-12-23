import { readFileSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { PACK_ROOMS } from "./cli-args.js";
import { type SocketClient, state } from "./cli-state.js";
import type { EnrichedTableView } from "./conversations.js";
import type { Table, TokenRole } from "./index.js";
import { parseScenario, seedTableFromScenario } from "./scenario.js";

export const registerBlockedPairs = (peerId: string, name: string): void => {
	for (const [a, b] of state.testFailPairs) {
		let otherName: string | null = null;
		if (name === a) otherName = b;
		else if (name === b) otherName = a;
		if (!otherName) continue;
		for (const other of state.peerInfo.values()) {
			if (other.peerId !== peerId && other.name === otherName) {
				state.signalingHub.blockDirectPair(peerId, other.peerId);
			}
		}
	}
};

export function updateTokensForClaim(
	oldToken: string,
	newToken: string,
	role: TokenRole,
): void {
	for (const connected of state.clients) {
		if (connected.token === oldToken) connected.token = newToken;
	}
	for (const info of state.peerInfo.values()) {
		if (info.token === oldToken) {
			info.token = newToken;
			info.role = role;
		}
	}
}

function withJoinUrl<T extends object>(value: T): T & { joinUrl?: string } {
	return state.joinUrl ? { ...value, joinUrl: state.joinUrl } : value;
}

export function publicTableState() {
	return { ...withJoinUrl(state.table.publicState()), rooms: PACK_ROOMS };
}

export function tableViewFor(token: string) {
	const session = state.table.verifySession(token);
	if (session) state.conversations.rememberParticipant(session);
	const view = state.table.viewFor(token, {
		grimoireAccess: session
			? state.conversations.grimoireAccessFor(session)
			: false,
	});
	if (!view) return null;
	const enriched: EnrichedTableView = {
		...view,
		rooms: PACK_ROOMS,
		...(token ? { text: state.table.textFor(token) ?? undefined } : {}),
		participants: view.participants.map((participant) => {
			const connected = [...state.peerInfo.values()].reverse().find(
				(peer) => peer.name === participant.name,
			);
			return connected
				? {
						...participant,
						peerId: connected.peerId,
						room: connected.room,
						...(connected.muted ? { muted: true } : {}),
					}
				: participant;
		}),
		...state.conversations.chatViewFor(session),
	};
	return withJoinUrl(enriched);
}

let playerChatsEndedForNight = false;

export function broadcast(exclude?: SocketClient): void {
	if (state.conversations.pruneMissingParticipants())
		state.conversations.applyCommsPolicy();
	if (state.table.publicState().phase === "night") {
		if (!playerChatsEndedForNight) {
			playerChatsEndedForNight = true;
			state.conversations.endPlayerChats();
			for (const info of state.peerInfo.values()) info.room = "square";
			state.conversations.applyCommsPolicy();
		}
	} else {
		playerChatsEndedForNight = false;
	}
	state.seq += 1;
	for (const client of [...state.clients]) {
		if (client === exclude) continue;
		const view = tableViewFor(client.token);
		if (!view) {
			state.clients.delete(client);
			client.ws.close(4401);
			continue;
		}
		client.ws.send(JSON.stringify({ type: "event", seq: state.seq, view }));
	}
}

export function wireTableChangeListener(target: Table): void {
	target.setChangeListener(() => broadcast());
}

export function scenarioMeta() {
	if (!state.scenarioDefinition || !state.seededScenario) return null;
	return {
		name: state.scenarioDefinition.name,
		scriptName: state.scenarioDefinition.scriptName ?? "Issues Arising",
		seed: state.scenarioDefinition.seed ?? state.scenarioDefinition.name,
		tableId: state.table.tableId,
		gameId: state.table.gameId,
		stepIndex: state.seededScenario.stepIndex,
		stepCount: state.seededScenario.stepCount,
		stepLabel: state.seededScenario.stepLabel,
		stepLabels: [
			"Initial state",
			...(state.scenarioDefinition.steps ?? []).map((step) => step.label),
		],
		viewers: state.seededScenario.viewers,
		...(state.scenarioDefinition.setup
			? { setup: state.scenarioDefinition.setup }
			: {}),
	};
}

function broadcastScenarioEvent(): void {
	const meta = scenarioMeta();
	if (!meta) return;
	const payload = `data: ${JSON.stringify(meta)}\n\n`;
	for (const res of [...state.sseClients]) {
		try {
			res.write(payload);
		} catch {
			state.sseClients.delete(res);
		}
	}
}

export function applyScenarioStep(stepIndex: number): void {
	if (!state.scenarioDefinition) return;
	const next = seedTableFromScenario(state.scenarioDefinition, stepIndex);
	const previous = state.table;
	state.seededScenario = next;
	state.table = next.table;
	wireTableChangeListener(state.table);
	previous.close();
	broadcast();
	broadcastScenarioEvent();
}

function reloadScenarioFile(): void {
	if (!state.scenarioFilePath || !state.scenarioDefinition) return;
	try {
		const raw = JSON.parse(readFileSync(state.scenarioFilePath, "utf8")) as unknown;
		const next = parseScenario(raw);
		const nextStep = Math.min(
			state.seededScenario?.stepIndex ?? 0,
			next.steps?.length ?? 0,
		);
		const nextSeeded = seedTableFromScenario(next, nextStep);
		const previous = state.table;
		state.scenarioDefinition = next;
		state.seededScenario = nextSeeded;
		state.table = nextSeeded.table;
		wireTableChangeListener(state.table);
		previous.close();
		broadcast();
		broadcastScenarioEvent();
	} catch {
		// Transient invalid JSON while an editor saves; keep the last good state.
	}
}

export function startScenarioWatching(filePath: string): void {
	const directory = dirname(filePath);
	const fileName = basename(filePath);
	try {
		state.scenarioWatcher = watch(directory, (_event, filename) => {
			if (filename && String(filename) !== fileName) return;
			if (state.scenarioReloadTimer) clearTimeout(state.scenarioReloadTimer);
			state.scenarioReloadTimer = setTimeout(() => {
				state.scenarioReloadTimer = null;
				reloadScenarioFile();
			}, 150);
		});
	} catch {
		// Watching is best-effort; the runner still works without hot reload.
	}
}
