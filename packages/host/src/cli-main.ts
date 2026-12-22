import { readFileSync, writeSync } from "node:fs";
import {
	dataDirFromArgs,
	failPairsFromArgs,
	iceOptionsFromArgs,
	loadSettingsFile,
	localhostRunBinFromArgs,
	nameFromArgs,
	portFromArgs,
	resolveScenarioFile,
	scenarioFromArgs,
	seatsFromArgs,
	testMsFromArgs,
	tunnelBinFromArgs,
} from "./cli-args.js";
import {
	broadcast,
	startScenarioWatching,
	wireTableChangeListener,
} from "./cli-runtime.js";
import { state } from "./cli-state.js";
import {
	attachTunnelExit,
	cancelSingleReplacement,
	startBackupTunnel,
	startPrimaryTunnel,
} from "./cli-tunnels.js";
import {
	buildIceServers,
	createIceServerSource,
	createSignalingHub,
} from "./comms.js";
import { createConversations } from "./conversations.js";
import { createTable } from "./index.js";
import { handleLibraryRequest, openLibrary } from "./library.js";
import { parseScenario, seedTableFromScenario } from "./scenario.js";
import type { TunnelHandle } from "./tunnel.js";
import { createHostServer } from "./ws-server.js";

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

if (process.argv.includes("--library-request")) {
	const dataDir = dataDirFromArgs();
	const request = JSON.parse(readFileSync(0, "utf8")) as {
		method?: unknown;
		path?: unknown;
		body?: unknown;
	};
	const answer = handleLibraryRequest(
		openLibrary(dataDir ? { dataDir } : {}),
		typeof request.method === "string" ? request.method : "",
		typeof request.path === "string" ? request.path : "",
		request.body,
	);
	const data = Buffer.from(`${JSON.stringify(answer)}\n`);
	let offset = 0;
	while (offset < data.length) {
		try {
			offset += writeSync(1, data, offset, data.length - offset);
		} catch (error) {
			if (
				error &&
				typeof error === "object" &&
				"code" in error &&
				error.code === "EAGAIN"
			) {
				continue;
			}
			throw error;
		}
	}
	process.exit(0);
}

const scenarioArg = scenarioFromArgs();
const failPairFlag = process.argv.includes("--test-fail-pair");
const disconnectGraceFlag = process.argv.includes("--test-disconnect-grace-ms");
const disconnectRemoveFlag = process.argv.includes("--test-disconnect-remove-ms");
state.tunnelEnabled = process.argv.includes("--tunnel");
state.tunnelBin = tunnelBinFromArgs();
state.localhostRunBin = localhostRunBinFromArgs();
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

if (failPairFlag) {
	try {
		state.testFailPairs = failPairsFromArgs();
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

let dataDir: string | undefined;
if (scenarioArg !== undefined) {
	state.scenarioFilePath = resolveScenarioFile(scenarioArg);
	try {
		const raw = JSON.parse(
			readFileSync(state.scenarioFilePath, "utf8"),
		) as unknown;
		state.scenarioDefinition = parseScenario(raw);
		state.seededScenario = seedTableFromScenario(state.scenarioDefinition, 0);
		state.table = state.seededScenario.table;
	} catch (error) {
		process.stderr.write(
			`Could not load scenario: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	}
} else {
	dataDir = dataDirFromArgs();
	const library = openLibrary(dataDir ? { dataDir } : {});
	state.library = library;
	state.table = createTable({
		name: nameFromArgs(),
		seatCount: seatsFromArgs(),
		...(dataDir ? { dataDir } : {}),
		library,
		...(testDisconnectGraceMs !== undefined
			? { disconnectGraceMs: testDisconnectGraceMs }
			: {}),
		...(testDisconnectRemoveMs !== undefined
			? { disconnectRemoveMs: testDisconnectRemoveMs }
			: {}),
	});
}
if (!state.library) state.library = openLibrary(dataDir ? { dataDir } : {});
if (state.tunnelEnabled) state.table.setTunnelsUp(false);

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
state.signalingHub = createSignalingHub({ iceServers: iceServerSource });

state.conversations = createConversations({
	getTable: () => state.table,
	peerInfo: state.peerInfo,
	signalingHub: state.signalingHub,
	broadcast: () => broadcast(),
});
state.conversations.applyCommsPolicy();
wireTableChangeListener(state.table);

const server = createHostServer();

if (state.scenarioFilePath) startScenarioWatching(state.scenarioFilePath);

server.listen(portFromArgs(), "127.0.0.1", () => {
	void (async () => {
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const base = `http://127.0.0.1:${port}`;
		state.localBase = base;
		const hostLink = `${base}/t/${state.table.tableId}?hostToken=${state.table.hostToken}`;
		if (!state.tunnelEnabled) {
			const links = `${base}\nJoin link: ${base}/t/${state.table.tableId}\nHost link: ${hostLink}\n`;
			process.stdout.write(
				state.scenarioDefinition
					? `${links}Table view: ${base}/scenario\n`
					: links,
			);
			return;
		}
		let primary: TunnelHandle;
		try {
			primary = await startPrimaryTunnel(base);
		} catch (error) {
			if (state.stopping) return;
			process.stderr.write(
				`${error instanceof Error ? error.message : String(error)}\n`,
			);
			server.close();
			process.exit(1);
			return;
		}
		state.activeTunnel = primary;
		attachTunnelExit("primary", primary);
		state.table.setTunnelsUp(true);
		state.joinUrl = `${primary.url}/t/${state.table.tableId}`;
		// Publish the primary link before waiting on the backup tunnel, which can be slow or fail.
		const links = `${base}\nTunnel: ${primary.url}\nJoin link: ${state.joinUrl}\nHost link: ${hostLink}\n`;
		process.stdout.write(
			state.scenarioDefinition
				? `${links}Table view: ${base}/scenario\n`
				: links,
		);
		const backup = await startBackupTunnel(base);
		// If the primary died meanwhile, tunnel replenishing owns both slots, including the backup.
		if (state.stopping || state.activeTunnel !== primary) {
			await Promise.allSettled([
				primary.stop(),
				...(backup ? [backup.stop()] : []),
			]);
			return;
		}
		state.backupTunnel = backup;
		if (backup) {
			attachTunnelExit("backup", backup);
			process.stdout.write(`Backup tunnel: ${backup.url}\n`);
		}
	})();
});

async function shutdown() {
	if (state.stopping) return;
	state.stopping = true;
	state.scenarioWatcher?.close();
	if (state.scenarioReloadTimer) clearTimeout(state.scenarioReloadTimer);
	for (const res of [...state.sseClients]) {
		try {
			res.end();
		} catch {
			// Already closed.
		}
	}
	state.sseClients.clear();
	for (const ws of [...state.sockets]) ws.close(1001);
	state.clients.clear();
	state.sockets.clear();
	cancelSingleReplacement();
	state.tunnelAbort.abort();
	const tunnels = new Set<TunnelHandle>();
	if (state.activeTunnel) tunnels.add(state.activeTunnel);
	if (state.backupTunnel) tunnels.add(state.backupTunnel);
	state.activeTunnel = null;
	state.backupTunnel = null;
	await Promise.allSettled([...tunnels].map((tunnel) => tunnel.stop()));
	server.close(() => {
		state.table.close();
		process.exit(0);
	});
	server.closeAllConnections();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
if (process.env.CLOCKINGHAM_EXIT_ON_STDIN_CLOSE === "1") {
	const stopAndShutdown = () => {
		if (state.stopping) return;
		state.table.stop();
		void shutdown();
	};
	process.stdin.resume();
	process.stdin.on("end", stopAndShutdown);
	process.stdin.on("close", stopAndShutdown);
	process.stdin.on("error", stopAndShutdown);
}
