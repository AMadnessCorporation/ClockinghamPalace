import { state } from "./cli-state.js";
import { startLocalhostRunTunnel, startQuickTunnel, type TunnelHandle } from "./tunnel.js";

type TunnelAddresses = { cloudflare: string; localhostRun?: string };

export function tunnelAddresses(): TunnelAddresses | null {
	const primaryUrl = state.activeTunnel?.url;
	const backupUrl = state.backupTunnel?.url;
	if (!primaryUrl && !backupUrl) return null;
	const cloudflare = primaryUrl ?? backupUrl;
	if (!cloudflare) return null;
	return backupUrl && primaryUrl
		? { cloudflare, localhostRun: backupUrl }
		: { cloudflare };
}

function notifyTunnelUpdate(tunnels: TunnelAddresses): void {
	const frame = JSON.stringify({ type: "tunnel_update", tunnels });
	for (const client of state.clients) client.ws.send(frame);
}

const SINGLE_REPLACEMENT_DELAY_MS = 10_000;
const REPLACEMENT_RETRY_DELAYS_MS = [500, 1_000, 2_000];
let singleReplaceTimer: NodeJS.Timeout | null = null;
let singleReplaceSlot: "primary" | "backup" | null = null;

function delay(ms: number): Promise<void> {
	return new Promise((resolveDelay) => {
		setTimeout(resolveDelay, ms);
	});
}

export function cancelSingleReplacement(): void {
	if (singleReplaceTimer !== null) {
		clearTimeout(singleReplaceTimer);
		singleReplaceTimer = null;
	}
	singleReplaceSlot = null;
}

function warnBackupTunnel(error: unknown): void {
	if (state.stopping) return;
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(
		`Warning: localhost.run backup tunnel is unavailable: ${message}\n`,
	);
}

export async function startPrimaryTunnel(base: string): Promise<TunnelHandle> {
	return startQuickTunnel({
		targetUrl: base,
		command: state.tunnelBin,
		signal: state.tunnelAbort.signal,
	});
}

export async function startBackupTunnel(base: string): Promise<TunnelHandle | null> {
	try {
		return await startLocalhostRunTunnel({
			targetUrl: base,
			command: state.localhostRunBin,
			signal: state.tunnelAbort.signal,
		});
	} catch (error) {
		warnBackupTunnel(error);
		return null;
	}
}

async function startPrimaryWithRetry(base: string): Promise<TunnelHandle | null> {
	for (let attempt = 0; ; attempt += 1) {
		if (state.stopping) return null;
		try {
			return await startPrimaryTunnel(base);
		} catch (error) {
			if (state.stopping) return null;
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
	const primaryUrl = state.activeTunnel?.url;
	const backupUrl = state.backupTunnel?.url;
	if (primaryUrl) {
		state.joinUrl = `${primaryUrl}/t/${state.table.tableId}`;
	} else if (backupUrl) {
		state.joinUrl = `${backupUrl}/t/${state.table.tableId}`;
	}
	const lines: string[] = [];
	if (primaryUrl) lines.push(`Tunnel: ${primaryUrl}`);
	if (backupUrl) lines.push(`Backup tunnel: ${backupUrl}`);
	if (state.joinUrl) lines.push(`Join link: ${state.joinUrl}`);
	if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
	const tunnels = tunnelAddresses();
	if (tunnels) notifyTunnelUpdate(tunnels);
	state.table.setTunnelsUp(true);
}

let replenishChain: Promise<void> = Promise.resolve();

async function replenishTunnels(): Promise<void> {
	if (state.stopping) return;
	const needPrimary = !state.activeTunnel;
	const needBackup = !state.backupTunnel;
	if (!needPrimary && !needBackup) return;
	let startedPrimary: TunnelHandle | null = null;
	let startedBackup: TunnelHandle | null = null;
	if (needPrimary) {
		startedPrimary = await startPrimaryWithRetry(state.localBase);
		if (!startedPrimary) return;
	}
	if (state.stopping) {
		if (startedPrimary) await startedPrimary.stop();
		return;
	}
	if (needBackup) {
		startedBackup = await startBackupTunnel(state.localBase);
	}
	if (state.stopping) {
		await Promise.allSettled([
			...(startedPrimary ? [startedPrimary.stop()] : []),
			...(startedBackup ? [startedBackup.stop()] : []),
		]);
		return;
	}
	if (startedPrimary) {
		state.activeTunnel = startedPrimary;
		attachTunnelExit("primary", startedPrimary);
	}
	if (startedBackup) {
		state.backupTunnel = startedBackup;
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
		if (state.stopping || !target) return;
		if (target === "primary" && !state.activeTunnel && state.backupTunnel) {
			scheduleReplenish();
		} else if (target === "backup" && !state.backupTunnel && state.activeTunnel) {
			scheduleReplenish();
		}
	}, SINGLE_REPLACEMENT_DELAY_MS);
}

export function attachTunnelExit(
	slot: "primary" | "backup",
	handle: TunnelHandle,
): void {
	void handle.exited.then(() => {
		if (state.stopping) return;
		if (slot === "primary") {
			if (state.activeTunnel !== handle) return;
			state.activeTunnel = null;
		} else {
			if (state.backupTunnel !== handle) return;
			state.backupTunnel = null;
		}
		state.table.setTunnelsUp(false);
		if (!state.activeTunnel && !state.backupTunnel) {
			cancelSingleReplacement();
			scheduleReplenish();
		} else {
			scheduleSingleReplacement(slot);
		}
	});
}
