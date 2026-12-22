import type { FSWatcher } from "node:fs";
import type { ServerResponse } from "node:http";
import type { createSignalingHub } from "./comms.js";
import type { ConnectedPeerInfo, createConversations } from "./conversations.js";
import type { Table } from "./index.js";
import type { Library } from "./library.js";
import type { ScenarioDefinition, SeededScenario } from "./scenario.js";
import type { TunnelHandle } from "./tunnel.js";
import type { WebSocketConnection } from "./ws.js";

export type SocketClient = { token: string; ws: WebSocketConnection };

export const state = {
	table: undefined as unknown as Table,
	library: undefined as unknown as Library,
	scenarioDefinition: null as ScenarioDefinition | null,
	scenarioFilePath: null as string | null,
	seededScenario: null as SeededScenario | null,
	scenarioWatcher: null as FSWatcher | null,
	scenarioReloadTimer: null as NodeJS.Timeout | null,
	testFailPairs: [] as [string, string][],
	tunnelEnabled: false,
	tunnelBin: undefined as string | undefined,
	localhostRunBin: undefined as string | undefined,
	peerInfo: new Map<string, ConnectedPeerInfo>(),
	signalingHub: undefined as unknown as ReturnType<typeof createSignalingHub>,
	conversations: undefined as unknown as ReturnType<typeof createConversations>,
	clients: new Set<SocketClient>(),
	sockets: new Set<WebSocketConnection>(),
	sseClients: new Set<ServerResponse>(),
	seq: 0,
	joinUrl: undefined as string | undefined,
	activeTunnel: null as TunnelHandle | null,
	backupTunnel: null as TunnelHandle | null,
	localBase: "",
	stopping: false,
	tunnelAbort: new AbortController(),
};
