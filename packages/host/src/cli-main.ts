import {
	existsSync,
	type FSWatcher,
	readdirSync,
	readFileSync,
	statSync,
	watch,
} from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectedTableView } from "@clockingham/palace-engine";
import {
	buildIceServers,
	createIceServerSource,
	createSignalingHub,
	type IceOptions,
	iceOptionsFromEnv,
} from "./comms.js";
import {
	createTable,
	MAX_SEATS,
	MIN_SEATS,
	type Table,
	type TextView,
	type TokenRole,
} from "./index.js";
import {
	parseScenario,
	resolveScenarioPath,
	type ScenarioDefinition,
	type SeededScenario,
	seedTableFromScenario,
} from "./scenario.js";
import {
	startLocalhostRunTunnel,
	startQuickTunnel,
	type TunnelHandle,
} from "./tunnel.js";
import {
	upgradeWebSocket,
	type WebSocketConnection,
} from "./ws.js";

const distDir = fileURLToPath(new URL("../../client/dist", import.meta.url));
const MAX_BODY_BYTES = 16 * 1024;

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
};

function portFromArgs(): number {
	const index = process.argv.indexOf("--port");
	const raw =
		index >= 0 ? (process.argv[index + 1] ?? "") : (process.env.PORT ?? "3000");
	if (!/^\d+$/.test(raw)) {
		throw new Error(`Invalid port: ${raw}`);
	}
	const port = Number(raw);
	if (port > 65535) {
		throw new Error(`Invalid port: ${raw}`);
	}
	return port;
}

function nameFromArgs(): string | undefined {
	const index = process.argv.indexOf("--name");
	if (index >= 0) return process.argv[index + 1] || undefined;
	return undefined;
}

function seatsFromArgs(): number | undefined {
	const index = process.argv.indexOf("--seats");
	if (index < 0) return undefined;
	const raw = process.argv[index + 1] ?? "";
	const seats = Number(raw);
	if (
		!/^\d+$/.test(raw) ||
		!Number.isInteger(seats) ||
		seats < MIN_SEATS ||
		seats > MAX_SEATS
	) {
		throw new Error(
			`Invalid seat count: ${raw} (must be ${MIN_SEATS} to ${MAX_SEATS})`,
		);
	}
	return seats;
}

function scenarioFromArgs(): string | undefined {
	const index = process.argv.indexOf("--scenario");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --scenario");
	}
	return value;
}

function tunnelBinFromArgs(): string | undefined {
	const index = process.argv.indexOf("--tunnel-bin");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --tunnel-bin");
	}
	return value;
}

function localhostRunBinFromArgs(): string | undefined {
	const index = process.argv.indexOf("--localhost-run-bin");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --localhost-run-bin");
	}
	return value;
}

function argValue(flag: string): string | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0) return undefined;
	return process.argv[index + 1];
}

function loadSettingsFile(): void {
	const index = process.argv.indexOf("--env-file");
	let file: string;
	if (index >= 0) {
		const value = process.argv[index + 1];
		if (!value || value.startsWith("--")) {
			throw new Error("Missing path after --env-file");
		}
		file =
			existsSync(value) && statSync(value).isDirectory()
				? join(value, ".env")
				: value;
	} else {
		file = fileURLToPath(new URL("../../../.env", import.meta.url));
	}
	if (existsSync(file)) {
		process.loadEnvFile(file);
		process.stdout.write(`Settings file: ${file}\n`);
	}
}

function dataDirFromArgs(): string | undefined {
	const raw = argValue("--data-dir");
	if (raw !== undefined) {
		if (!raw || raw.startsWith("--")) {
			throw new Error("Missing path after --data-dir");
		}
		return raw;
	}
	const fromEnv = process.env.DATA_DIR?.trim();
	return fromEnv ? fromEnv : undefined;
}

const PACK_ROOMS: string[] = (() => {
	const file = fileURLToPath(
		new URL("../../../packs/issues-arising/theme/rooms.json", import.meta.url),
	);
	const parsed = JSON.parse(readFileSync(file, "utf8")) as {
		rooms?: unknown;
	};
	return Array.isArray(parsed.rooms)
		? parsed.rooms.filter((room): room is string => typeof room === "string")
		: [];
})();
const ALLOWED_ROOMS = new Set(["square", ...PACK_ROOMS]);

type FailPair = [string, string];

function testMsFromArgs(flag: string): number | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0) return undefined;
	const raw = process.argv[index + 1] ?? "";
	if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
		throw new Error(`Invalid ${flag}: ${raw}`);
	}
	return Number(raw);
}

function failPairsFromArgs(): FailPair[] {
	const pairs: FailPair[] = [];
	for (let i = 0; i < process.argv.length; i += 1) {
		if (process.argv[i] !== "--test-fail-pair") continue;
		const value = process.argv[i + 1];
		if (!value || value.startsWith("--")) {
			throw new Error("Missing pair after --test-fail-pair");
		}
		const parts = value.split(",").map((part) => part.trim());
		if (parts.length !== 2 || !parts[0] || !parts[1]) {
			throw new Error(
				`Invalid --test-fail-pair: ${value} (expected NameA,NameB)`,
			);
		}
		pairs.push([parts[0], parts[1]]);
	}
	return pairs;
}

function iceOptionsFromArgs(turnEnabled: boolean): IceOptions {
	const fromEnv = iceOptionsFromEnv(process.env);
	const stunRaw = argValue("--stun");
	const stunUrls = stunRaw
		?.split(",")
		.map((url) => url.trim())
		.filter(Boolean);
	const stun = stunUrls && stunUrls.length > 0 ? stunUrls : fromEnv.stunUrls;
	if (!turnEnabled) return { stunUrls: stun };
	return {
		...fromEnv,
		stunUrls: stun,
		turnUrl: argValue("--turn-url") ?? process.env.TURN_URL,
		turnUsername: argValue("--turn-user") ?? fromEnv.turnUsername,
		turnCredential: argValue("--turn-pass") ?? fromEnv.turnCredential,
	};
}

function resolveScenarioFile(arg: string): string {
	const direct = resolve(arg);
	try {
		readFileSync(direct);
		return direct;
	} catch {
		// Try a named scenario under scenarios/.
	}
	if (!arg.includes("/") && !arg.includes("\\")) {
		try {
			return resolveScenarioPath(arg, process.cwd());
		} catch {
			// Fall through to the direct path error.
		}
	}
	return direct;
}

try {
	loadSettingsFile();
} catch (error) {
	process.stderr.write(
		error instanceof Error && error.message.startsWith("Missing path")
			? `${error.message}\n`
			: "Could not load settings file\n",
	);
	process.exit(1);
}

const scenarioArg = scenarioFromArgs();
const failPairFlag = process.argv.includes("--test-fail-pair");
const disconnectGraceFlag = process.argv.includes("--test-disconnect-grace-ms");
const disconnectRemoveFlag = process.argv.includes("--test-disconnect-remove-ms");
const tunnelEnabled = process.argv.includes("--tunnel");
const tunnelBin = tunnelBinFromArgs();
const localhostRunBin = localhostRunBinFromArgs();
if (
	(scenarioArg !== undefined ||
		failPairFlag ||
		disconnectGraceFlag ||
		disconnectRemoveFlag) &&
	(process.env.NODE_ENV === "production" ||
		process.env.CLOCKINGHAM_RELEASE === "1")
) {
	process.stderr.write(
		"Scenario and test-only modes are not available in production or release builds.\n",
	);
	process.exit(1);
}

let testFailPairs: FailPair[] = [];
if (failPairFlag) {
	try {
		testFailPairs = failPairsFromArgs();
	} catch (error) {
		process.stderr.write(
			`${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	}
}
let testDisconnectGraceMs: number | undefined;
let testDisconnectRemoveMs: number | undefined;
try {
	testDisconnectGraceMs = testMsFromArgs("--test-disconnect-grace-ms");
	testDisconnectRemoveMs = testMsFromArgs("--test-disconnect-remove-ms");
} catch (error) {
	process.stderr.write(
		`${error instanceof Error ? error.message : String(error)}\n`,
	);
	process.exit(1);
}

let scenarioDefinition: ScenarioDefinition | null = null;
let scenarioFilePath: string | null = null;
let seededScenario: SeededScenario | null = null;
let table: Table;
if (scenarioArg !== undefined) {
	scenarioFilePath = resolveScenarioFile(scenarioArg);
	try {
		const raw = JSON.parse(
			readFileSync(scenarioFilePath, "utf8"),
		) as unknown;
		scenarioDefinition = parseScenario(raw);
		seededScenario = seedTableFromScenario(scenarioDefinition, 0);
		table = seededScenario.table;
	} catch (error) {
		process.stderr.write(
			`Could not load scenario: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	}
} else {
	const dataDir = dataDirFromArgs();
	table = createTable({
		name: nameFromArgs(),
		seatCount: seatsFromArgs(),
		...(dataDir ? { dataDir } : {}),
		...(testDisconnectGraceMs !== undefined
			? { disconnectGraceMs: testDisconnectGraceMs }
			: {}),
		...(testDisconnectRemoveMs !== undefined
			? { disconnectRemoveMs: testDisconnectRemoveMs }
			: {}),
	});
}
if (tunnelEnabled) table.setTunnelsUp(false);

const turnEnabled = ["--turn", "--turn-url", "--turn-user", "--turn-pass"].some(
	(flag) => process.argv.includes(flag),
);
let iceServerSource: ReturnType<typeof createIceServerSource>;
try {
	const iceOptions = iceOptionsFromArgs(turnEnabled);
	buildIceServers(iceOptions);
	if (turnEnabled) {
		const hasCloudflare = Boolean(
			iceOptions.turnKeyId?.trim() && iceOptions.turnKeyApiToken?.trim(),
		);
		const hasStatic = Boolean(
			iceOptions.turnUrl?.trim() ||
				(iceOptions.turnUrls && iceOptions.turnUrls.length > 0),
		);
		if (!hasCloudflare && !hasStatic) {
			throw new Error(
				"TURN is on but no TURN settings are set. Add TURN_KEY_ID and TURN_KEY_API_TOKEN, or TURN_URLS with TURN_USERNAME and TURN_CREDENTIAL, to .env or pass --turn-url, --turn-user and --turn-pass.",
			);
		}
		iceServerSource = createIceServerSource(iceOptions);
		process.stdout.write(
			`TURN: ${hasCloudflare ? "Cloudflare key" : "own server"}\n`,
		);
	} else {
		iceServerSource = createIceServerSource(iceOptions);
		process.stdout.write("TURN: off\n");
	}
} catch (error) {
	process.stderr.write(
		`${error instanceof Error ? error.message : String(error)}\n`,
	);
	process.exit(1);
}
const signalingHub = createSignalingHub({ iceServers: iceServerSource });

type ConnectedPeerInfo = {
	peerId: string;
	name: string;
	role: TokenRole;
	room: string;
	hearSquareQuietly: boolean;
	token: string;
};
const peerInfo = new Map<string, ConnectedPeerInfo>();

type ChatParticipant = {
	seatId: string;
	name: string;
	role: TokenRole;
	seatNumber: number | null;
};
type ChatConversation = {
	id: string;
	members: string[];
	listeners: Set<string>;
};
type ChatRequest = {
	id: string;
	from: string;
	to: string;
	fromName: string;
	toName: string;
	expiresAt: number;
	timer: NodeJS.Timeout;
};
type ChatMemberView = { name: string; role: TokenRole; seatNumber: number | null };
type ChatConversationView = {
	id: string;
	members: ChatMemberView[];
	current: boolean;
	listening?: boolean;
};
type ChatRequestView = {
	id: string;
	direction: "incoming" | "outgoing";
	name: string;
	expiresAt: number;
};
type EnrichedTableView = ProjectedTableView & {
	conversations: ChatConversationView[];
	requests: ChatRequestView[];
	rooms: string[];
	text?: TextView;
};

const knownParticipants = new Map<string, ChatParticipant>();
const conversations = new Map<string, ChatConversation>();
let chatRequests: ChatRequest[] = [];
let chatSeq = 0;
const nextChatId = (prefix: string): string => {
	chatSeq += 1;
	return `${prefix}-${chatSeq}`;
};
const rememberParticipant = (participant: {
	seatId: string;
	name: string;
	role: TokenRole;
	seatNumber: number | null;
}): void => {
	knownParticipants.set(participant.seatId, {
		seatId: participant.seatId,
		name: participant.name,
		role: participant.role,
		seatNumber: participant.seatNumber,
	});
};
const roomOf = (peerId: string): string =>
	peerInfo.get(peerId)?.room ?? "square";
const sessionOfPeer = (peerId: string) => {
	const info = peerInfo.get(peerId);
	if (!info) return null;
	return table.verifySession(info.token);
};
const conversationOfSeat = (seatId: string): ChatConversation | null => {
	for (const conversation of conversations.values()) {
		if (conversation.members.includes(seatId)) return conversation;
	}
	return null;
};
const listeningConversationOf = (seatId: string): ChatConversation | null => {
	for (const conversation of conversations.values()) {
		if (conversation.listeners.has(seatId)) return conversation;
	}
	return null;
};
const audibleOf = (peerId: string): boolean => {
	const info = peerInfo.get(peerId);
	if (!info) return false;
	const session = table.verifySession(info.token);
	return (
		session?.role === "storyteller" ||
		(session?.role === "player" && session.seatNumber !== null)
	);
};
const applyCommsPolicy = (): void => {
	signalingHub.setPolicy((listener, speaker) => {
		if (!audibleOf(speaker)) return false;
		const listenerSession = sessionOfPeer(listener);
		const speakerSession = sessionOfPeer(speaker);
		if (!listenerSession || !speakerSession) return false;
		const speakerConversation = conversationOfSeat(speakerSession.seatId);
		if (listenerSession.role === "spectator") {
			const listening = listeningConversationOf(listenerSession.seatId);
			if (listening) return speakerConversation?.id === listening.id;
			if (speakerConversation) return false;
			return roomOf(listener) === roomOf(speaker);
		}
		const listenerConversation = conversationOfSeat(listenerSession.seatId);
		if (listenerConversation) {
			return speakerConversation?.id === listenerConversation.id;
		}
		if (speakerConversation) return false;
		const listenerRoom = roomOf(listener);
		const speakerRoom = roomOf(speaker);
		if (listenerRoom === speakerRoom) return true;
		if (
			speakerRoom === "square" &&
			listenerRoom !== "square" &&
			(peerInfo.get(listener)?.hearSquareQuietly ?? true)
		) {
			return "quiet";
		}
		return false;
	});
};
const registerBlockedPairs = (peerId: string, name: string): void => {
	for (const [a, b] of testFailPairs) {
		let otherName: string | null = null;
		if (name === a) otherName = b;
		else if (name === b) otherName = a;
		if (!otherName) continue;
		for (const other of peerInfo.values()) {
			if (other.peerId !== peerId && other.name === otherName) {
				signalingHub.blockDirectPair(peerId, other.peerId);
			}
		}
	}
};
applyCommsPolicy();

type SocketClient = { token: string; ws: WebSocketConnection };
const clients = new Set<SocketClient>();
const sockets = new Set<WebSocketConnection>();
const socketCounts = new Map<string, number>();

function updateTokensForClaim(
	oldToken: string,
	newToken: string,
	role: TokenRole,
): void {
	for (const connected of clients) {
		if (connected.token === oldToken) connected.token = newToken;
	}
	for (const info of peerInfo.values()) {
		if (info.token === oldToken) {
			info.token = newToken;
			info.role = role;
		}
	}
}
const sseClients = new Set<ServerResponse>();
let seq = 0;
let joinUrl: string | undefined;
let activeTunnel: TunnelHandle | null = null;
let backupTunnel: TunnelHandle | null = null;
let singleReplaceTimer: NodeJS.Timeout | null = null;
let singleReplaceSlot: "primary" | "backup" | null = null;
let localBase = "";
let stopping = false;

type TunnelAddresses = { cloudflare: string; localhostRun?: string };

function tunnelAddresses(): TunnelAddresses | null {
	const primaryUrl = activeTunnel?.url;
	const backupUrl = backupTunnel?.url;
	if (!primaryUrl && !backupUrl) return null;
	const cloudflare = primaryUrl ?? backupUrl;
	if (!cloudflare) return null;
	return backupUrl && primaryUrl
		? { cloudflare, localhostRun: backupUrl }
		: { cloudflare };
}

function withJoinUrl<T extends object>(state: T): T & { joinUrl?: string } {
	return joinUrl ? { ...state, joinUrl } : state;
}

function publicTableState() {
	return { ...withJoinUrl(table.publicState()), rooms: PACK_ROOMS };
}

function tableViewFor(token: string) {
	const view = table.viewFor(token);
	if (!view) return null;
	const session = table.verifySession(token);
	if (session) rememberParticipant(session);
	const enriched: EnrichedTableView = {
		...view,
		rooms: PACK_ROOMS,
		...(token ? { text: table.textFor(token) ?? undefined } : {}),
		participants: view.participants.map((participant) => {
			const connected = [...peerInfo.values()].reverse().find(
				(peer) =>
					peer.name === participant.name && peer.role === participant.role,
			);
			return connected
				? { ...participant, peerId: connected.peerId, room: connected.room }
				: participant;
		}),
		conversations: [...conversations.values()]
			.filter((conversation) => {
				const hasStoryteller = conversation.members.some(
					(seatId) =>
						knownParticipants.get(seatId)?.role === "storyteller",
				);
				return (
					!hasStoryteller ||
					Boolean(session && conversation.members.includes(session.seatId))
				);
			})
			.map((conversation) => ({
				id: conversation.id,
				members: conversation.members
					.map((seatId) => knownParticipants.get(seatId))
					.filter(
						(member): member is ChatParticipant =>
							Boolean(member) && member?.role !== "spectator",
					)
					.map((member) => ({
						name: member.name,
						role: member.role,
						seatNumber: member.seatNumber,
					})),
				current: session
					? conversation.members.includes(session.seatId)
					: false,
				...(session &&
				session.role === "spectator" &&
				conversation.listeners.has(session.seatId)
					? { listening: true }
					: {}),
			})),
		requests: session
			? chatRequests
					.filter(
						(request) =>
							request.from === session.seatId ||
							request.to === session.seatId,
					)
					.map((request) => ({
						id: request.id,
						direction:
							request.from === session.seatId
								? ("outgoing" as const)
								: ("incoming" as const),
						name:
							request.from === session.seatId
								? request.toName
								: request.fromName,
						expiresAt: request.expiresAt,
					}))
			: [],
	};
	return withJoinUrl(enriched);
}

function cleanupChatForSeat(seatId: string): void {
	removeRequestsWhere(
		(request) => request.from === seatId || request.to === seatId,
	);
	for (const conversation of [...conversations.values()]) {
		conversation.listeners.delete(seatId);
		if (!conversation.members.includes(seatId)) continue;
		conversation.members = conversation.members.filter(
			(member) => member !== seatId,
		);
		if (conversation.members.length <= 1) {
			deleteConversation(conversation.id);
		}
	}
}

function pruneMissingParticipants(): boolean {
	const present = new Set(
		table
			.publicState()
			.participants.map(
				(participant) => `${participant.role}:${participant.name.toLowerCase()}`,
			),
	);
	let changed = false;
	for (const participant of [...knownParticipants.values()]) {
		if (participant.role === "spectator") continue;
		if (
			present.has(
				`${participant.role}:${participant.name.toLowerCase()}`,
			)
		) {
			continue;
		}
		knownParticipants.delete(participant.seatId);
		cleanupChatForSeat(participant.seatId);
		changed = true;
	}
	return changed;
}

function broadcast(exclude?: SocketClient): void {
	if (pruneMissingParticipants()) applyCommsPolicy();
	seq += 1;
	for (const client of [...clients]) {
		if (client === exclude) continue;
		const view = tableViewFor(client.token);
		if (!view) {
			clients.delete(client);
			client.ws.close(4401);
			continue;
		}
		client.ws.send(JSON.stringify({ type: "event", seq, view }));
	}
}

function wireTableChangeListener(target: Table): void {
	target.setChangeListener(() => broadcast());
}
wireTableChangeListener(table);

function removeRequestsWhere(
	predicate: (request: ChatRequest) => boolean,
): void {
	const removed = chatRequests.filter(predicate);
	if (removed.length === 0) return;
	for (const request of removed) clearTimeout(request.timer);
	chatRequests = chatRequests.filter((request) => !removed.includes(request));
}

function deleteConversation(conversationId: string): void {
	conversations.delete(conversationId);
}

function moveMemberToConversation(
	conversation: ChatConversation,
	seatId: string,
): void {
	for (const other of [...conversations.values()]) {
		if (other.id === conversation.id) continue;
		if (!other.members.includes(seatId)) continue;
		other.members = other.members.filter((member) => member !== seatId);
		if (other.members.length <= 1) deleteConversation(other.id);
	}
	if (!conversation.members.includes(seatId)) {
		conversation.members.push(seatId);
	}
}

function findChatParticipant(name: string): ChatParticipant | null {
	const lowered = name.toLowerCase();
	for (const participant of knownParticipants.values()) {
		if (
			participant.role !== "spectator" &&
			participant.name.toLowerCase() === lowered
		) {
			return participant;
		}
	}
	return null;
}

function createChatRequest(fromSeatId: string, toSeatId: string): void {
	const from = knownParticipants.get(fromSeatId);
	const to = knownParticipants.get(toSeatId);
	if (!from || !to || fromSeatId === toSeatId) return;
	if (from.role === "spectator" || to.role === "spectator") return;
	const id = nextChatId("req");
	const expiresAt = Date.now() + 10_000;
	const timer = setTimeout(() => {
		removeRequestsWhere((request) => request.id === id);
		broadcast();
	}, 10_000);
	timer.unref?.();
	chatRequests.push({
		id,
		from: fromSeatId,
		to: toSeatId,
		fromName: from.name,
		toName: to.name,
		expiresAt,
		timer,
	});
}

function acceptChatRequest(request: ChatRequest): void {
	const requester = knownParticipants.get(request.from);
	const target = knownParticipants.get(request.to);
	const isStorytellerChat =
		requester?.role === "storyteller" || target?.role === "storyteller";
	let conversation: ChatConversation;
	if (isStorytellerChat) {
		conversation = {
			id: nextChatId("conv"),
			members: [],
			listeners: new Set<string>(),
		};
		conversations.set(conversation.id, conversation);
	} else {
		const requesterConversation = conversationOfSeat(request.from);
		const targetConversation = conversationOfSeat(request.to);
		conversation =
			requesterConversation ??
			targetConversation ?? {
				id: nextChatId("conv"),
				members: [],
				listeners: new Set<string>(),
			};
		if (!conversations.has(conversation.id)) {
			conversations.set(conversation.id, conversation);
		}
	}
	removeRequestsWhere(
		(candidate) =>
			candidate.id === request.id ||
			candidate.to === request.to ||
			candidate.from === request.to ||
			candidate.from === request.from,
	);
	moveMemberToConversation(conversation, request.from);
	moveMemberToConversation(conversation, request.to);
}

function leaveCurrentConversation(seatId: string): boolean {
	const conversation = conversationOfSeat(seatId);
	if (!conversation) return false;
	conversation.members = conversation.members.filter(
		(member) => member !== seatId,
	);
	removeRequestsWhere((request) => request.from === seatId);
	if (conversation.members.length <= 1) {
		deleteConversation(conversation.id);
	}
	return true;
}

function listenToConversation(seatId: string, conversationId: string): boolean {
	const conversation = conversations.get(conversationId);
	if (!conversation) return false;
	for (const other of conversations.values()) other.listeners.delete(seatId);
	conversation.listeners.add(seatId);
	return true;
}

function joinConversation(seatId: string, conversationId: string): boolean {
	const conversation = conversations.get(conversationId);
	if (!conversation) return false;
	moveMemberToConversation(conversation, seatId);
	conversation.listeners.clear();
	return true;
}

function clearChatState(): void {
	for (const request of chatRequests) clearTimeout(request.timer);
	chatRequests = [];
	conversations.clear();
}

function handleChatMessage(
	seatId: string,
	record: Record<string, unknown>,
): boolean {
	const participant = knownParticipants.get(seatId);
	if (!participant) return false;
	const action = typeof record.action === "string" ? record.action : "";
	if (participant.role === "spectator") {
		if (action === "listen" && typeof record.conversationId === "string") {
			return listenToConversation(seatId, record.conversationId);
		}
		return false;
	}
	if (action === "request") {
		const toName = typeof record.toName === "string" ? record.toName : "";
		const target = findChatParticipant(toName);
		if (!target) return false;
		createChatRequest(seatId, target.seatId);
		return true;
	}
	if (action === "cancel" || action === "decline" || action === "accept") {
		const requestId =
			typeof record.requestId === "string" ? record.requestId : "";
		const request = chatRequests.find((candidate) => candidate.id === requestId);
		if (!request) return false;
		if (action === "cancel") {
			if (request.from !== seatId) return false;
			removeRequestsWhere((candidate) => candidate.id === request.id);
			return true;
		}
		if (request.to !== seatId) return false;
		if (action === "decline") {
			removeRequestsWhere((candidate) => candidate.id === request.id);
			return true;
		}
		acceptChatRequest(request);
		return true;
	}
	if (action === "leave") return leaveCurrentConversation(seatId);
	if (
		action === "join" &&
		participant.role === "storyteller" &&
		typeof record.conversationId === "string"
	) {
		return joinConversation(seatId, record.conversationId);
	}
	return false;
}

function notifyTunnelUpdate(tunnels: TunnelAddresses): void {
	const frame = JSON.stringify({ type: "tunnel_update", tunnels });
	for (const client of clients) client.ws.send(frame);
}

function scenarioMeta() {
	if (!scenarioDefinition || !seededScenario) return null;
	return {
		name: scenarioDefinition.name,
		scriptName: scenarioDefinition.scriptName ?? "Issues Arising",
		seed: scenarioDefinition.seed ?? scenarioDefinition.name,
		tableId: table.tableId,
		gameId: table.gameId,
		stepIndex: seededScenario.stepIndex,
		stepCount: seededScenario.stepCount,
		stepLabel: seededScenario.stepLabel,
		stepLabels: [
			"Initial state",
			...(scenarioDefinition.steps ?? []).map((step) => step.label),
		],
		viewers: seededScenario.viewers,
		...(scenarioDefinition.setup ? { setup: scenarioDefinition.setup } : {}),
	};
}

function broadcastScenarioEvent(): void {
	const meta = scenarioMeta();
	if (!meta) return;
	const payload = `data: ${JSON.stringify(meta)}\n\n`;
	for (const res of [...sseClients]) {
		try {
			res.write(payload);
		} catch {
			sseClients.delete(res);
		}
	}
}

function applyScenarioStep(stepIndex: number): void {
	if (!scenarioDefinition) return;
	const next = seedTableFromScenario(scenarioDefinition, stepIndex);
	const previous = table;
	seededScenario = next;
	table = next.table;
	wireTableChangeListener(table);
	previous.close();
	broadcast();
	broadcastScenarioEvent();
}

let scenarioWatcher: FSWatcher | null = null;
let scenarioReloadTimer: NodeJS.Timeout | null = null;

function reloadScenarioFile(): void {
	if (!scenarioFilePath || !scenarioDefinition) return;
	try {
		const raw = JSON.parse(readFileSync(scenarioFilePath, "utf8")) as unknown;
		const next = parseScenario(raw);
		const nextStep = Math.min(
			seededScenario?.stepIndex ?? 0,
			next.steps?.length ?? 0,
		);
		const nextSeeded = seedTableFromScenario(next, nextStep);
		const previous = table;
		scenarioDefinition = next;
		seededScenario = nextSeeded;
		table = nextSeeded.table;
		wireTableChangeListener(table);
		previous.close();
		broadcast();
		broadcastScenarioEvent();
	} catch {
		// Transient invalid JSON while an editor saves; keep the last good state.
	}
}

function startScenarioWatching(filePath: string): void {
	const directory = dirname(filePath);
	const fileName = basename(filePath);
	try {
		scenarioWatcher = watch(directory, (_event, filename) => {
			if (filename && String(filename) !== fileName) return;
			if (scenarioReloadTimer) clearTimeout(scenarioReloadTimer);
			scenarioReloadTimer = setTimeout(() => {
				scenarioReloadTimer = null;
				reloadScenarioFile();
			}, 150);
		});
	} catch {
		// Watching is best-effort; the runner still works without hot reload.
	}
}

function tableViewHtml(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Table view</title>
<style>
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
	font-family: "Inter", "Space Grotesk", system-ui, sans-serif;
	background: #0c0814;
	color: #efe8f7;
	display: flex;
	flex-direction: column;
	height: 100vh;
	overflow: hidden;
}
.toolbar {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	flex-wrap: wrap;
	padding: 10px 14px;
	background: #0e0917;
	border-bottom: 1px solid #241a35;
}
.title { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.toolbar h1 {
	margin: 0;
	font-family: "Space Grotesk", "Inter", system-ui, sans-serif;
	font-size: 17px;
	font-weight: 600;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.step-label { color: #cbbfe0; font-size: 12.5px; white-space: nowrap; }
.controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
button, select {
	min-height: 36px;
	padding: 0 12px;
	border-radius: 8px;
	border: 1px solid #3a2c52;
	background: #241a35;
	color: #efe8f7;
	font: inherit;
	font-size: 13px;
	font-weight: 600;
}
button { cursor: pointer; }
button:disabled { opacity: 0.45; cursor: not-allowed; }
button[data-action="reset-scenario"] { border-color: #f0b45a; }
button:focus-visible, select:focus-visible { outline: 2px solid #f0b45a; outline-offset: 2px; }
.panes {
	flex: 1 1 auto;
	min-height: 0;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
	gap: 8px;
	padding: 10px;
	overflow: auto;
}
.pane {
	min-width: 0;
	min-height: 180px;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	border: 1px solid #241a35;
	border-radius: 10px;
	background: #120c1c;
}
.pane-header {
	flex: 0 0 auto;
	padding: 6px 10px;
	font-size: 12px;
	font-weight: 600;
	color: #cbbfe0;
	background: #0e0917;
	border-bottom: 1px solid #241a35;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.pane iframe {
	flex: 1 1 auto;
	width: 100%;
	min-height: 140px;
	border: 0;
	background: #0c0814;
}
</style>
</head>
<body>
<header class="toolbar" data-testid="scenario-toolbar">
	<div class="title">
		<h1 id="scenario-name">Scenario</h1>
		<span class="step-label" id="step-label"></span>
	</div>
	<div class="controls">
		<button type="button" data-action="prev-step">Previous</button>
		<select data-action="jump-step" aria-label="Jump to step"></select>
		<button type="button" data-action="next-step">Next</button>
		<button type="button" data-action="reset-scenario">Reset</button>
	</div>
</header>
<main class="panes" id="panes"></main>
<script>
(function () {
	var panes = document.getElementById("panes");
	var nameEl = document.getElementById("scenario-name");
	var stepLabelEl = document.getElementById("step-label");
	var prevBtn = document.querySelector('[data-action="prev-step"]');
	var nextBtn = document.querySelector('[data-action="next-step"]');
	var jumpSelect = document.querySelector('[data-action="jump-step"]');
	var resetBtn = document.querySelector('[data-action="reset-scenario"]');
	var currentMeta = null;
	var paneSignature = "";

	function signature(meta) {
		return JSON.stringify({
			tableId: meta.tableId,
			gameId: meta.gameId,
			viewers: meta.viewers.map(function (viewer) {
				return {
					token: viewer.token,
					role: viewer.role,
					name: viewer.name,
					seatNumber: viewer.seatNumber
				};
			})
		});
	}

	function paneTitle(viewer) {
		if (viewer.role === "storyteller") return "Storyteller · " + viewer.name;
		if (viewer.role === "player") {
			return "Seat " + viewer.seatNumber + " · " + viewer.name;
		}
		return "Spectator · " + viewer.name;
	}

	function frameUrl(meta, token) {
		var url = new URL("/t/" + encodeURIComponent(meta.tableId), window.location.origin);
		url.searchParams.set("scenario", "1");
		url.hash = "token=" + encodeURIComponent(token);
		return url.toString();
	}

	function renderPanes(meta) {
		panes.replaceChildren();
		for (var i = 0; i < meta.viewers.length; i += 1) {
			var viewer = meta.viewers[i];
			var pane = document.createElement("section");
			pane.className = "pane";
			pane.dataset.testid = "scenario-pane";
			pane.dataset.role = viewer.role;
			if (viewer.role === "player" && viewer.seatNumber !== null) {
				pane.dataset.seat = String(viewer.seatNumber);
			}
			var header = document.createElement("div");
			header.className = "pane-header";
			header.textContent = paneTitle(viewer);
			var frame = document.createElement("iframe");
			frame.title = paneTitle(viewer);
			frame.src = frameUrl(meta, viewer.token);
			pane.append(header, frame);
			panes.append(pane);
		}
	}

	function renderSteps(meta) {
		var labels = meta.stepLabels || [];
		jumpSelect.replaceChildren();
		for (var i = 0; i < labels.length; i += 1) {
			var option = document.createElement("option");
			option.value = String(i);
			option.textContent = labels[i];
			jumpSelect.append(option);
		}
		jumpSelect.value = String(meta.stepIndex);
	}

	function applyMeta(meta) {
		if (!meta) return;
		currentMeta = meta;
		nameEl.textContent = meta.name;
		stepLabelEl.textContent = meta.stepLabel || "";
		renderSteps(meta);
		prevBtn.disabled = meta.stepIndex <= 0;
		nextBtn.disabled = meta.stepIndex >= meta.stepCount - 1;
		var nextSignature = signature(meta);
		if (nextSignature !== paneSignature) {
			paneSignature = nextSignature;
			renderPanes(meta);
		}
	}

	async function post(url, body) {
		try {
			var res = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body || {})
			});
			if (res.ok) applyMeta(await res.json());
		} catch {
			// The next event or reload resyncs the view.
		}
	}

	prevBtn.addEventListener("click", function () {
		if (!currentMeta) return;
		post("/api/dev/scenario/step", { stepIndex: currentMeta.stepIndex - 1 });
	});
	nextBtn.addEventListener("click", function () {
		if (!currentMeta) return;
		post("/api/dev/scenario/step", { stepIndex: currentMeta.stepIndex + 1 });
	});
	jumpSelect.addEventListener("change", function () {
		post("/api/dev/scenario/step", { stepIndex: Number(jumpSelect.value) });
	});
	resetBtn.addEventListener("click", function () {
		post("/api/dev/scenario/reset", {});
	});

	fetch("/api/dev/scenario")
		.then(function (res) { return res.ok ? res.json() : null; })
		.then(applyMeta)
		.catch(function () {});

	try {
		var events = new EventSource("/api/dev/scenario/events");
		events.onmessage = function (event) {
			try {
				applyMeta(JSON.parse(event.data));
			} catch {
				// Ignore malformed frames.
			}
		};
	} catch {
		// SSE is unavailable; controls still work through POST responses.
	}
})();
</script>
</body>
</html>`;
}

function bearerToken(req: IncomingMessage): string {
	const auth = req.headers.authorization ?? "";
	return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

// shortcut: seed pack is cached for the process lifetime, reload when packs become editable/imported
type PackCharacter = {
	id: string;
	name: string;
	type: string;
	ability: string;
	reminders: string[];
	globalReminders: string[];
	reminderEffects?: Record<string, Record<string, unknown>>;
	flags?: string[];
	setupModifier?: boolean;
	bagDisabled?: boolean;
	night?: { first?: number; other?: number };
};
let cachedPackCharacters: PackCharacter[] | null = null;

function packCharacters(): PackCharacter[] {
	if (cachedPackCharacters) return cachedPackCharacters;
	const dir = fileURLToPath(
		new URL("../../../packs/issues-arising/characters/", import.meta.url),
	);
	cachedPackCharacters = readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
				id: string;
				name: string;
				team: string;
				ability?: unknown;
				reminders?: unknown;
				globalReminders?: unknown;
				reminderEffects?: unknown;
				flags?: unknown;
				setupModifier?: unknown;
				bagDisabled?: unknown;
				night?: unknown;
			};
			const night =
				typeof raw.night === "object" &&
				raw.night !== null &&
				!Array.isArray(raw.night)
					? (raw.night as { first?: number; other?: number })
					: undefined;
			return {
				id: raw.id,
				name: raw.name,
				type: raw.team,
				ability: typeof raw.ability === "string" ? raw.ability : "",
				reminders: Array.isArray(raw.reminders)
					? raw.reminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				globalReminders: Array.isArray(raw.globalReminders)
					? raw.globalReminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				...(typeof raw.reminderEffects === "object" &&
				raw.reminderEffects !== null &&
				!Array.isArray(raw.reminderEffects)
					? {
							reminderEffects: raw.reminderEffects as Record<
								string,
								Record<string, unknown>
							>,
						}
					: {}),
				...(Array.isArray(raw.flags)
					? {
							flags: raw.flags.filter(
								(item): item is string => typeof item === "string",
							),
						}
					: {}),
				...(raw.setupModifier === true ? { setupModifier: true } : {}),
				...(raw.bagDisabled === true ? { bagDisabled: true } : {}),
				...(night ? { night } : {}),
			};
		});
	return cachedPackCharacters;
}

function seatErrorStatus(code: string): number {
	if (code === "UNAUTHORIZED") return 401;
	if (code === "FORBIDDEN" || code === "KICKED") return 403;
	if (code === "SEAT_TAKEN" || code === "UNDO_CONFLICT") return 409;
	return 400;
}

async function readJsonObject(
	req: IncomingMessage,
	res: ServerResponse,
	allowEmpty: boolean,
): Promise<Record<string, unknown> | undefined> {
	const bodyResult = await readBody(req);
	if (!bodyResult.ok) {
		if (bodyResult.status === 413) {
			res.once("finish", () => req.destroy());
		}
		sendJson(res, bodyResult.status, {
			error: bodyResult.status === 413 ? "BODY_TOO_LARGE" : "INVALID_BODY",
			message: bodyResult.message,
		});
		return undefined;
	}
	if (!bodyResult.body.trim()) {
		if (allowEmpty) return {};
		sendJson(res, 400, {
			error: "INVALID_BODY",
			message: "Send a JSON body.",
		});
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(bodyResult.body);
	} catch {
		parsed = null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		sendJson(res, 400, {
			error: "INVALID_BODY",
			message: "Send a JSON body.",
		});
		return undefined;
	}
	return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const data = Buffer.from(JSON.stringify(body));
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": data.length,
	});
	res.end(data);
}

type BodyResult =
	| { ok: true; body: string }
	| { ok: false; status: 400 | 413; message: string };

function readBody(req: IncomingMessage): Promise<BodyResult> {
	return new Promise((resolveBody) => {
		let settled = false;
		let size = 0;
		const chunks: Buffer[] = [];
		const finish = (result: BodyResult) => {
			if (settled) return;
			settled = true;
			req.off("data", onData);
			req.off("end", onEnd);
			req.off("error", onAbort);
			req.off("aborted", onAbort);
			req.off("close", onClose);
			resolveBody(result);
		};
		const onData = (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				req.pause();
				finish({
					ok: false,
					status: 413,
					message: "Request body is too large.",
				});
				return;
			}
			chunks.push(chunk);
		};
		const onEnd = () => {
			finish({ ok: true, body: Buffer.concat(chunks).toString("utf8") });
		};
		const onAbort = () => {
			finish({
				ok: false,
				status: 400,
				message: "Request body could not be read.",
			});
		};
		const onClose = () => {
			if (!req.complete) onAbort();
		};
		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onAbort);
		req.on("aborted", onAbort);
		req.on("close", onClose);
	});
}

function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		(ch) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				ch
			] ?? ch,
	);
}

function injectTableMeta(html: string, record: Table): string {
	const name = escapeHtml(record.name);
	const script = escapeHtml(record.scriptName);
	const title = `${name} · Clockingham Palace`;
	const tags = `<title>${title}</title>
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${script} · Clockingham Palace" />`;
	return /<title>[\s\S]*?<\/title>/i.test(html)
		? html.replace(/<title>[\s\S]*?<\/title>/i, () => tags)
		: html.replace(/<\/head>/i, () => `${tags}\n</head>`);
}

async function handler(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	const rawPath = (req.url ?? "/").split("?")[0];
	const method = req.method ?? "GET";

	if (rawPath === "/health") {
		if (method !== "GET" && method !== "HEAD") {
			res.writeHead(405).end();
			return;
		}
		const data = Buffer.from(JSON.stringify({ ok: true }));
		res.writeHead(200, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": data.length,
		});
		res.end(method === "HEAD" ? undefined : data);
		return;
	}

	if (rawPath === "/scenario" || rawPath === "/scenario/") {
		if (!scenarioDefinition) {
			res.writeHead(404).end();
			return;
		}
		if (method !== "GET" && method !== "HEAD") {
			res.writeHead(405).end();
			return;
		}
		const body = tableViewHtml();
		res.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Length": Buffer.byteLength(body),
		});
		res.end(method === "HEAD" ? undefined : body);
		return;
	}

	if (rawPath.startsWith("/api/")) {
		if (rawPath.startsWith("/api/dev/")) {
			if (!scenarioDefinition) {
				sendJson(res, 404, { error: "Not found" });
				return;
			}
			if (method === "GET" && rawPath === "/api/dev/scenario") {
				sendJson(res, 200, scenarioMeta());
				return;
			}
			if (method === "GET" && rawPath === "/api/dev/scenario/events") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});
				res.write(`data: ${JSON.stringify(scenarioMeta())}\n\n`);
				sseClients.add(res);
				const cleanup = () => {
					sseClients.delete(res);
				};
				req.on("close", cleanup);
				req.on("aborted", cleanup);
				return;
			}
			if (method === "POST" && rawPath === "/api/dev/scenario/reset") {
				applyScenarioStep(0);
				sendJson(res, 200, scenarioMeta());
				return;
			}
			if (method === "POST" && rawPath === "/api/dev/scenario/step") {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const current = seededScenario?.stepIndex ?? 0;
				const count = seededScenario?.stepCount ?? 1;
				let target: number;
				if (typeof body.stepIndex === "number") {
					target = body.stepIndex;
				} else if (typeof body.delta === "number") {
					target = current + body.delta;
				} else {
					target = current + 1;
				}
				if (
					!Number.isInteger(target) ||
					target < 0 ||
					target >= count
				) {
					sendJson(res, 400, {
						error: "INVALID_STEP",
						message: "Step is out of range.",
					});
					return;
				}
				applyScenarioStep(target);
				sendJson(res, 200, scenarioMeta());
				return;
			}
			sendJson(res, 404, { error: "Not found" });
			return;
		}

		let segments: string[];
		try {
			segments = rawPath
				.split("/")
				.filter(Boolean)
				.map((s) => decodeURIComponent(s));
		} catch {
			sendJson(res, 400, { error: "Bad path" });
			return;
		}

		if (method === "GET" && rawPath === "/api/table") {
			sendJson(res, 200, publicTableState());
			return;
		}

		if (segments[0] === "api" && segments[1] === "tables" && segments[2]) {
			const tableId = segments[2];
			if (tableId !== table.tableId) {
				sendJson(res, 404, { error: "Unknown table" });
				return;
			}
			if (method === "GET" && segments.length === 3) {
				sendJson(res, 200, publicTableState());
				return;
			}
			if (method === "POST" && segments.length === 4 && segments[3] === "join") {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const result = table.join({
					name: typeof body.name === "string" ? body.name : "",
					pronouns: typeof body.pronouns === "string" ? body.pronouns : undefined,
					role: body.role as TokenRole,
					hostToken:
						typeof body.hostToken === "string" ? body.hostToken : undefined,
				});
				if (!result.ok) {
					const status =
						result.code === "FORBIDDEN" || result.code === "KICKED"
							? 403
							: result.code === "NAME_TAKEN"
								? 409
								: 400;
					sendJson(res, status, { error: result.code, message: result.message });
					return;
				}
				rememberParticipant(result.participant);
				broadcast();
				sendJson(res, 200, {
					token: result.token,
					participant: result.participant,
					table: tableViewFor(result.token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "reference"
			) {
				const token = bearerToken(req);
				const session = token ? table.verifySession(token) : null;
				if (!session) {
					sendJson(res, 401, { error: "UNAUTHORIZED" });
					return;
				}
				sendJson(res, 200, {
					characters: packCharacters().map(
						({ id, name, type, ability, night }) => ({
							id,
							name,
							type,
							ability,
							...(night ? { night } : {}),
						}),
					),
				});
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "characters"
			) {
				const token = bearerToken(req);
				const session = token ? table.verifySession(token) : null;
				if (!session) {
					sendJson(res, 401, { error: "UNAUTHORIZED" });
					return;
				}
				if (session.role !== "storyteller") {
					sendJson(res, 403, { error: "FORBIDDEN" });
					return;
				}
				sendJson(res, 200, { characters: packCharacters() });
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "session"
			) {
				const token = bearerToken(req);
				const session = token ? table.verifySession(token) : null;
				const view = session ? tableViewFor(token) : null;
				sendJson(res, 200, {
					session,
					table: view ?? publicTableState(),
				});
				return;
			}
			if (method === "GET" && segments.length === 4 && segments[3] === "undo") {
				const token = bearerToken(req);
				const result = table.pendingUndo(token);
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				sendJson(res, 200, { action: result.action });
				return;
			}
			if (
				method === "POST" &&
				segments.length === 4 &&
				segments[3] === "undo"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = table.command(token, {
					type: "undo",
					payload: { seq: body.seq },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "claim"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = table.command(token, {
					type: "seat.claim",
					payload: { seatNumber: body.seatNumber },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				const p = result.participant;
				if (result.token) {
					updateTokensForClaim(token, result.token, p?.role ?? "player");
				}
				if (p) rememberParticipant(p);
				applyCommsPolicy();
				broadcast();
				const responseToken = result.token ?? token;
				sendJson(res, 200, {
					...(result.token ? { token: result.token } : {}),
					participant: {
						name: p?.name,
						...(p?.pronouns ? { pronouns: p.pronouns } : {}),
						role: p?.role,
						seatNumber: p?.seatNumber ?? null,
					},
					table: tableViewFor(responseToken) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "add"
			) {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = table.command(token, {
					type: "seat.add",
					payload: {},
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "remove"
			) {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = table.command(token, {
					type: "seat.remove",
					payload: { seatNumber: body.seatNumber },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				applyCommsPolicy();
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "character"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = table.command(token, {
					type: "character.assign",
					payload: {
						seatNumber: body.seatNumber,
						character: body.character,
						shownCharacter: body.shownCharacter,
					},
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
		}

		sendJson(res, 404, { error: "Not found" });
		return;
	}

	if (method !== "GET" && method !== "HEAD") {
		res.writeHead(405).end();
		return;
	}

	let decoded: string;
	try {
		decoded = decodeURIComponent(rawPath);
	} catch {
		res.writeHead(400).end();
		return;
	}
	if (decoded.includes("\0")) {
		res.writeHead(400).end();
		return;
	}

	const tableRoute = decoded.match(/^\/t\/([^/]+)\/?$/);
	let relative: string;
	if (decoded === "/") {
		relative = "index.html";
	} else if (tableRoute) {
		if (tableRoute[1] !== table.tableId) {
			res.writeHead(404).end();
			return;
		}
		relative = "index.html";
	} else {
		relative = decoded.replace(/^\/+/, "");
	}

	const filePath = resolve(distDir, relative);
	if (filePath !== distDir && !filePath.startsWith(`${distDir}${sep}`)) {
		res.writeHead(403).end();
		return;
	}

	try {
		const realRoot = await realpath(distDir);
		const realPath = await realpath(filePath);
		if (realPath !== realRoot && !realPath.startsWith(`${realRoot}${sep}`)) {
			res.writeHead(403).end();
			return;
		}
		const info = await stat(realPath);
		if (!info.isFile()) {
			res.writeHead(404).end();
			return;
		}
		let body = await readFile(realPath);
		if (tableRoute && relative === "index.html") {
			body = Buffer.from(injectTableMeta(body.toString("utf8"), table));
		}
		res.writeHead(200, {
			"Content-Type": types[extname(filePath)] ?? "application/octet-stream",
			"Content-Length": body.length,
		});
		res.end(req.method === "HEAD" ? undefined : body);
	} catch {
		res.writeHead(404).end();
	}
}

const server = createServer((req, res) => {
	handler(req, res).catch(() => {
		if (!res.headersSent) {
			res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
		}
		res.end();
	});
});

const AUTH_TIMEOUT_MS = 5000;

server.on("upgrade", (req, socket, head) => {
	socket.on("error", () => {
		socket.destroy();
	});
	const rawPath = (req.url ?? "/").split("?")[0];
	const match = rawPath.match(/^\/api\/tables\/([^/]+)\/ws$/);
	let tableId: string | null = null;
	if (match) {
		try {
			tableId = decodeURIComponent(match[1]);
		} catch {
			tableId = null;
		}
	}
	if (
		req.method !== "GET" ||
		req.headers.upgrade?.toLowerCase() !== "websocket" ||
		tableId !== table.tableId
	) {
		socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
		socket.destroy();
		return;
	}
	const ws = upgradeWebSocket(req, socket, head);
	if (!ws) return;
	sockets.add(ws);
	let authed = false;
	let client: SocketClient | null = null;
	let authedSeatId: string | null = null;
	const authTimer = setTimeout(() => {
		if (!authed) ws.close(4401);
	}, AUTH_TIMEOUT_MS);

	let peerId: string | null = null;
	ws.onClose(() => {
		clearTimeout(authTimer);
		sockets.delete(ws);
		if (client) clients.delete(client);
		if (authedSeatId) {
			const seatId = authedSeatId;
			authedSeatId = null;
			const remaining = (socketCounts.get(seatId) ?? 1) - 1;
			if (remaining <= 0) {
				socketCounts.delete(seatId);
				table.setParticipantConnected(seatId, false);
			} else {
				socketCounts.set(seatId, remaining);
			}
		}
		if (peerId) {
			const stalePeerId = peerId;
			peerId = null;
			const removePeer = () => {
				const staleInfo = peerInfo.get(stalePeerId);
				peerInfo.delete(stalePeerId);
				signalingHub.removePeer(stalePeerId);
				if (
					staleInfo &&
					![...peerInfo.values()].some(
						(peer) => peer.token === staleInfo.token,
					)
				) {
					const session = table.verifySession(staleInfo.token);
					if (session) cleanupChatForSeat(session.seatId);
				}
				applyCommsPolicy();
				broadcast();
			};
			// A tunnel swap drops the WS while peer data channels stay up.
			if (tunnelEnabled) {
				setTimeout(removePeer, 30_000);
			} else {
				removePeer();
			}
		}
	});

	ws.onMessage((text) => {
		if (ws.isClosed()) return;
		let message: unknown;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof message !== "object" || message === null) return;
		const record = message as Record<string, unknown>;
		if (!authed) {
			if (
				record.type !== "auth" ||
				typeof record.token !== "string"
			) {
				ws.close(4401);
				return;
			}
			const session = table.verifySession(record.token);
			const view = tableViewFor(record.token);
			if (!session || !view) {
				ws.close(4401);
				return;
			}
			rememberParticipant(session);
			if (ws.isClosed()) return;
			clearTimeout(authTimer);
			authed = true;
			authedSeatId = session.seatId;
			const socketCount = (socketCounts.get(session.seatId) ?? 0) + 1;
			socketCounts.set(session.seatId, socketCount);
			if (socketCount === 1) {
				table.setParticipantConnected(session.seatId, true);
			}
			client = { token: record.token, ws };
			clients.add(client);
			const tunnels = tunnelAddresses();
			ws.send(
				JSON.stringify({
					type: "welcome",
					role: session.role,
					tableId: table.tableId,
					gameId: table.gameId,
					seq,
					view,
					...(tunnels ? { tunnels } : {}),
				}),
			);
			peerId = signalingHub.addPeer((message) => {
				ws.send(JSON.stringify(message));
			});
			if (ws.isClosed()) {
				signalingHub.removePeer(peerId);
				peerId = null;
				return;
			}
			peerInfo.set(peerId, {
				peerId,
				name: session.name,
				role: session.role,
				room: "square",
				hearSquareQuietly: true,
				token: record.token,
			});
			registerBlockedPairs(peerId, session.name);
			applyCommsPolicy();
			broadcast(client);
			return;
		}
		if (record.type === "ping") {
			ws.send(JSON.stringify({ type: "pong", serverTime: Date.now() }));
			return;
		}
		if (record.type === "preferences" && peerId) {
			const info = peerInfo.get(peerId);
			if (info && typeof record.hearSquareQuietly === "boolean") {
				info.hearSquareQuietly = record.hearSquareQuietly;
				applyCommsPolicy();
			}
			return;
		}
		if (record.type === "command") {
			const clientMessageId =
				typeof record.clientMessageId === "string"
					? record.clientMessageId
					: undefined;
			const payload =
				typeof record.payload === "object" &&
				record.payload !== null &&
				!Array.isArray(record.payload)
					? (record.payload as Record<string, unknown>)
					: {};
			const result = table.command(client?.token ?? "", {
				type: typeof record.command === "string" ? record.command : "",
				payload,
				clientMessageId,
			});
			if (!result.ok) {
				ws.send(
					JSON.stringify({
						type: "reject",
						clientMessageId,
						code: result.code,
						message: result.message,
					}),
				);
				return;
			}
			if (result.token && client) {
				const oldToken = client.token;
				updateTokensForClaim(
					oldToken,
					result.token,
					result.participant?.role ?? "player",
				);
			}
			const ack: Record<string, unknown> = {
				type: "ack",
				clientMessageId,
				ok: true,
			};
			if (result.token !== undefined) ack.token = result.token;
			if (result.seatCount !== undefined) ack.seatCount = result.seatCount;
			if (result.participant) {
				const participant = result.participant;
				ack.participant = {
					name: participant.name,
					...(participant.pronouns ? { pronouns: participant.pronouns } : {}),
					role: participant.role,
					seatNumber: participant.seatNumber,
				};
			}
			ws.send(JSON.stringify(ack));
			if (result.participant) rememberParticipant(result.participant);
			if (
				record.command === "phase.set" &&
				payload.phase === "night"
			) {
				clearChatState();
				for (const info of peerInfo.values()) info.room = "square";
			}
			if (!result.replayed) {
				if (record.command === "game.new") {
					const frame = JSON.stringify({
						type: "new_game",
						gameId: table.gameId,
						packId: table.packId,
						manifestHash: table.manifestHash,
					});
					for (const connected of clients) connected.ws.send(frame);
				}
				if (record.command === "recall.gong") {
					const frame = JSON.stringify({ type: "recall" });
					for (const connected of clients) connected.ws.send(frame);
				}
				applyCommsPolicy();
				broadcast();
			}
			return;
		}
		if (record.type === "chat" && peerId && client) {
			const session = table.verifySession(client.token);
			if (session) {
				rememberParticipant(session);
				if (handleChatMessage(session.seatId, record)) {
					applyCommsPolicy();
					broadcast();
				}
			}
			return;
		}
		if (record.type === "text" && peerId && client) {
			const session = table.verifySession(client.token);
			if (session) {
				rememberParticipant(session);
				const result = table.sendText(client.token, {
					channel:
						typeof record.channel === "string" ? record.channel : undefined,
					to: typeof record.to === "string" ? record.to : undefined,
					text: typeof record.text === "string" ? record.text : "",
				});
				if (!result.ok) {
					ws.send(
						JSON.stringify({
							type: "reject",
							code: result.code,
							message: result.message,
						}),
					);
					return;
				}
				if (result.envelope) {
					const frame = JSON.stringify({
						type: "envelope",
						from: result.envelope.from,
						to: result.envelope.to,
						size: result.envelope.size,
					});
					for (const recipient of clients) {
						const recipientSession = table.verifySession(recipient.token);
						if (!recipientSession) continue;
						if (
							recipientSession.seatId === result.envelope.senderSeatId ||
							recipientSession.seatId === result.envelope.recipientSeatId
						) {
							continue;
						}
						recipient.ws.send(frame);
					}
				}
				broadcast();
			}
			return;
		}
		if (record.type === "set_room" && peerId) {
			const info = peerInfo.get(peerId);
			if (
				info &&
				typeof record.room === "string" &&
				ALLOWED_ROOMS.has(record.room)
			) {
				info.room = record.room;
				applyCommsPolicy();
				broadcast();
			}
			return;
		}
		if (
			record.type === "comms_signal" &&
			peerId &&
			typeof record.to === "string"
		) {
			signalingHub.relaySignal(peerId, record.to, record.signal);
		}
		if (
			record.type === "comms_audio" &&
			peerId &&
			typeof record.to === "string"
		) {
			signalingHub.relayAudio(peerId, record.to, {
				codec: record.codec,
				sampleRate: record.sampleRate,
				data: record.data,
			});
		}
	});
});

if (scenarioFilePath) startScenarioWatching(scenarioFilePath);

const tunnelAbort = new AbortController();
const SINGLE_REPLACEMENT_DELAY_MS = 10_000;
const REPLACEMENT_RETRY_DELAYS_MS = [500, 1_000, 2_000];

function delay(ms: number): Promise<void> {
	return new Promise((resolveDelay) => {
		setTimeout(resolveDelay, ms);
	});
}

function cancelSingleReplacement(): void {
	if (singleReplaceTimer !== null) {
		clearTimeout(singleReplaceTimer);
		singleReplaceTimer = null;
	}
	singleReplaceSlot = null;
}

function warnBackupTunnel(error: unknown): void {
	if (stopping) return;
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(
		`Warning: localhost.run backup tunnel is unavailable: ${message}\n`,
	);
}

async function startPrimaryTunnel(base: string): Promise<TunnelHandle> {
	return startQuickTunnel({
		targetUrl: base,
		command: tunnelBin,
		signal: tunnelAbort.signal,
	});
}

async function startBackupTunnel(base: string): Promise<TunnelHandle | null> {
	try {
		return await startLocalhostRunTunnel({
			targetUrl: base,
			command: localhostRunBin,
			signal: tunnelAbort.signal,
		});
	} catch (error) {
		warnBackupTunnel(error);
		return null;
	}
}

async function startPrimaryWithRetry(base: string): Promise<TunnelHandle | null> {
	for (let attempt = 0; ; attempt += 1) {
		if (stopping) return null;
		try {
			return await startPrimaryTunnel(base);
		} catch (error) {
			if (stopping) return null;
			process.stderr.write(
				`${error instanceof Error ? error.message : String(error)}\n`,
			);
			const retryDelay = REPLACEMENT_RETRY_DELAYS_MS[attempt];
			if (retryDelay === undefined) return null;
			await delay(retryDelay);
		}
	}
}

function publishTunnels(): void {
	const primaryUrl = activeTunnel?.url;
	const backupUrl = backupTunnel?.url;
	if (primaryUrl) {
		joinUrl = `${primaryUrl}/t/${table.tableId}`;
	} else if (backupUrl) {
		joinUrl = `${backupUrl}/t/${table.tableId}`;
	}
	const lines: string[] = [];
	if (primaryUrl) lines.push(`Tunnel: ${primaryUrl}`);
	if (backupUrl) lines.push(`Backup tunnel: ${backupUrl}`);
	if (joinUrl) lines.push(`Join link: ${joinUrl}`);
	if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
	const tunnels = tunnelAddresses();
	if (tunnels) notifyTunnelUpdate(tunnels);
	table.setTunnelsUp(true);
}

let replenishChain: Promise<void> = Promise.resolve();

async function replenishTunnels(): Promise<void> {
	if (stopping) return;
	const needPrimary = !activeTunnel;
	const needBackup = !backupTunnel;
	if (!needPrimary && !needBackup) return;
	let startedPrimary: TunnelHandle | null = null;
	let startedBackup: TunnelHandle | null = null;
	if (needPrimary) {
		startedPrimary = await startPrimaryWithRetry(localBase);
		if (!startedPrimary) return;
	}
	if (stopping) {
		if (startedPrimary) await startedPrimary.stop();
		return;
	}
	if (needBackup) {
		startedBackup = await startBackupTunnel(localBase);
	}
	if (stopping) {
		await Promise.allSettled([
			...(startedPrimary ? [startedPrimary.stop()] : []),
			...(startedBackup ? [startedBackup.stop()] : []),
		]);
		return;
	}
	if (startedPrimary) {
		activeTunnel = startedPrimary;
		attachTunnelExit("primary", startedPrimary);
	}
	if (startedBackup) {
		backupTunnel = startedBackup;
		attachTunnelExit("backup", startedBackup);
	}
	if (startedPrimary || startedBackup) publishTunnels();
}

function scheduleReplenish(): void {
	replenishChain = replenishChain.then(replenishTunnels, replenishTunnels);
}

function scheduleSingleReplacement(slot: "primary" | "backup"): void {
	cancelSingleReplacement();
	singleReplaceSlot = slot;
	singleReplaceTimer = setTimeout(() => {
		singleReplaceTimer = null;
		const target = singleReplaceSlot;
		singleReplaceSlot = null;
		if (stopping || !target) return;
		if (target === "primary" && !activeTunnel && backupTunnel) {
			scheduleReplenish();
		} else if (target === "backup" && !backupTunnel && activeTunnel) {
			scheduleReplenish();
		}
	}, SINGLE_REPLACEMENT_DELAY_MS);
}

function attachTunnelExit(
	slot: "primary" | "backup",
	handle: TunnelHandle,
): void {
	void handle.exited.then(() => {
		if (stopping) return;
		if (slot === "primary") {
			if (activeTunnel !== handle) return;
			activeTunnel = null;
		} else {
			if (backupTunnel !== handle) return;
			backupTunnel = null;
		}
		table.setTunnelsUp(false);
		if (!activeTunnel && !backupTunnel) {
			cancelSingleReplacement();
			scheduleReplenish();
		} else {
			scheduleSingleReplacement(slot);
		}
	});
}

server.listen(portFromArgs(), "127.0.0.1", () => {
	void (async () => {
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const base = `http://127.0.0.1:${port}`;
		localBase = base;
		const hostLink = `${base}/t/${table.tableId}?hostToken=${table.hostToken}`;
		if (!tunnelEnabled) {
			const links = `${base}\nJoin link: ${base}/t/${table.tableId}\nHost link: ${hostLink}\n`;
			process.stdout.write(
				scenarioDefinition ? `${links}Table view: ${base}/scenario\n` : links,
			);
			return;
		}
		let primary: TunnelHandle;
		try {
			primary = await startPrimaryTunnel(base);
		} catch (error) {
			if (stopping) return;
			process.stderr.write(
				`${error instanceof Error ? error.message : String(error)}\n`,
			);
			server.close();
			process.exit(1);
			return;
		}
		const backup = await startBackupTunnel(base);
		if (stopping) {
			await Promise.allSettled([
				primary.stop(),
				...(backup ? [backup.stop()] : []),
			]);
			return;
		}
		activeTunnel = primary;
		backupTunnel = backup;
		attachTunnelExit("primary", primary);
		if (backup) attachTunnelExit("backup", backup);
		table.setTunnelsUp(true);
		joinUrl = `${primary.url}/t/${table.tableId}`;
		const links = backup
			? `${base}\nTunnel: ${primary.url}\nBackup tunnel: ${backup.url}\nJoin link: ${joinUrl}\nHost link: ${hostLink}\n`
			: `${base}\nTunnel: ${primary.url}\nJoin link: ${joinUrl}\nHost link: ${hostLink}\n`;
		process.stdout.write(
			scenarioDefinition ? `${links}Table view: ${base}/scenario\n` : links,
		);
	})();
});

async function shutdown() {
	if (stopping) return;
	stopping = true;
	scenarioWatcher?.close();
	if (scenarioReloadTimer) clearTimeout(scenarioReloadTimer);
	for (const res of [...sseClients]) {
		try {
			res.end();
		} catch {
			// Already closed.
		}
	}
	sseClients.clear();
	for (const ws of [...sockets]) ws.close(1001);
	clients.clear();
	sockets.clear();
	cancelSingleReplacement();
	tunnelAbort.abort();
	const tunnels = new Set<TunnelHandle>();
	if (activeTunnel) tunnels.add(activeTunnel);
	if (backupTunnel) tunnels.add(backupTunnel);
	activeTunnel = null;
	backupTunnel = null;
	await Promise.allSettled([...tunnels].map((tunnel) => tunnel.stop()));
	server.close(() => {
		table.close();
		process.exit(0);
	});
	server.closeAllConnections();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
