import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_OUTPUT_CHARS = 16 * 1024;
const TRYCLOUDFLARE_URL =
	/https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?(?![a-z0-9.-])/i;
const LOCALHOST_RUN_URL =
	/https:\/\/(?:[a-z0-9-]+\.)+lhr\.life\/?(?![a-z0-9.-])/i;
const LOCAL_BOXED_URL =
	/\|\s*(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?\s*\|/i;
const LOCAL_TUNNEL_URL =
	/Tunnel URL:\s*(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?(?=\s|$)/i;

export function extractTunnelUrl(output: string): string | null {
	const cloudflare = output.match(TRYCLOUDFLARE_URL);
	if (cloudflare) return cloudflare[0].replace(/\/$/, "");
	const localhostRun = output.match(LOCALHOST_RUN_URL);
	if (localhostRun) return localhostRun[0].replace(/\/$/, "");
	const boxed = output.match(LOCAL_BOXED_URL);
	if (boxed) return boxed[1];
	const line = output.match(LOCAL_TUNNEL_URL);
	if (line) return line[1];
	return null;
}

export type QuickTunnelOptions = {
	targetUrl: string;
	command?: string;
	args?: string[];
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	signal?: AbortSignal;
};

export type TunnelHandle = {
	url: string;
	stop: () => Promise<void>;
	exited: Promise<void>;
};

type TunnelConfig = {
	command: string;
	args: string[];
	missing: string;
	startError: (message: string) => string;
	exited: (detail: string | number) => string;
	timedOut: string;
	unexpectedStderr: string;
};

function startTunnel(
	options: QuickTunnelOptions,
	config: TunnelConfig,
): Promise<TunnelHandle> {
	if (options.signal?.aborted) {
		return Promise.reject(new Error("Tunnel startup was canceled."));
	}
	const timeoutMs = options.timeoutMs ?? 30_000;
	const child = spawn(config.command, config.args, {
		env: options.env ?? process.env,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let resolveExited!: () => void;
	const exited = new Promise<void>((resolve) => {
		resolveExited = resolve;
	});

	let stopPromise: Promise<void> | null = null;
	let stoppingProcess = false;
	const stop = (): Promise<void> => {
		if (stopPromise) return stopPromise;
		stoppingProcess = true;
		stopPromise = new Promise((resolveStop) => {
			if (child.exitCode !== null || child.signalCode !== null) {
				resolveStop();
				return;
			}
			const killTimer = setTimeout(() => {
				child.kill("SIGKILL");
			}, 2_000);
			child.once("exit", () => {
				clearTimeout(killTimer);
				resolveStop();
			});
			child.kill("SIGTERM");
		});
		return stopPromise;
	};

	return new Promise((resolve, reject) => {
		let settled = false;
		let started = false;
		let output = "";
		let timer: NodeJS.Timeout | undefined;
		let abortListener: (() => void) | null = null;
		const detachAbort = (): void => {
			if (abortListener) {
				options.signal?.removeEventListener("abort", abortListener);
				abortListener = null;
			}
		};
		const finish = (action: () => void): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			child.stdout?.off("data", onData);
			child.stderr?.off("data", onData);
			child.stdout?.resume();
			child.stderr?.resume();
			output = "";
			action();
		};
		const onData = (chunk: string): void => {
			output = (output + chunk).slice(-MAX_OUTPUT_CHARS);
			const url = extractTunnelUrl(output);
			if (url) {
				finish(() => {
					started = true;
					resolve({ url, stop, exited });
				});
			}
		};

		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);

		child.on("error", (error: NodeJS.ErrnoException) => {
			const missing = error.code === "ENOENT";
			resolveExited();
			finish(() =>
				reject(
					new Error(
						missing ? config.missing : config.startError(error.message),
					),
				),
			);
		});

		child.on("exit", (code, signal) => {
			detachAbort();
			resolveExited();
			if (!settled) {
				finish(() =>
					reject(new Error(config.exited(code ?? signal ?? "unknown"))),
				);
				return;
			}
			if (started && !stoppingProcess) {
				process.stderr.write(
					`${config.unexpectedStderr} (${code ?? signal}).\n`,
				);
			}
		});

		abortListener = () => {
			if (!settled) {
				stoppingProcess = true;
				child.kill("SIGKILL");
				finish(() => reject(new Error("Tunnel startup was canceled.")));
				return;
			}
			void stop();
		};
		options.signal?.addEventListener("abort", abortListener, { once: true });

		timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(() => reject(new Error(config.timedOut)));
		}, timeoutMs);
	});
}

export function startQuickTunnel(
	options: QuickTunnelOptions,
): Promise<TunnelHandle> {
	const sibling = join(
		dirname(process.execPath),
		process.platform === "win32" ? "cloudflared.exe" : "cloudflared",
	);
	const command =
		options.command ??
		(process.env.CLOUDFLARED_BIN ||
			(existsSync(sibling) ? sibling : "cloudflared"));
	const args = options.args ?? [
		"tunnel",
		"--no-autoupdate",
		"--url",
		options.targetUrl,
	];
	return startTunnel(options, {
		command,
		args,
		missing:
			"Could not find cloudflared. Install it or set CLOUDFLARED_BIN to its path. It needs no account or API key.",
		startError: (message) => `Could not start cloudflared: ${message}`,
		exited: (detail) =>
			`Tunnel process exited before printing a URL (${detail}). Check that cloudflared can reach the internet.`,
		timedOut:
			"Tunnel timed out waiting for a URL. Check your connection and that cloudflared can start.",
		unexpectedStderr: "Tunnel process exited unexpectedly",
	});
}

export function startLocalhostRunTunnel(
	options: QuickTunnelOptions,
): Promise<TunnelHandle> {
	const command = options.command ?? (process.env.LOCALHOST_RUN_BIN || "ssh");
	let args = options.args;
	if (!args) {
		const target = new URL(options.targetUrl);
		const port =
			target.port || (target.protocol === "https:" ? "443" : "80");
		args = [
			"-o",
			"StrictHostKeyChecking=accept-new",
			"-R",
			`80:${target.hostname}:${port}`,
			"nokey@localhost.run",
		];
	}
	return startTunnel(options, {
		command,
		args,
		missing:
			"Could not find ssh for localhost.run. Install OpenSSH or set LOCALHOST_RUN_BIN to its path. It needs no account or API key.",
		startError: (message) => `Could not start localhost.run (ssh): ${message}`,
		exited: (detail) =>
			`localhost.run tunnel process exited before printing a URL (${detail}). Check that ssh can reach localhost.run.`,
		timedOut:
			"localhost.run tunnel timed out waiting for a URL. Check your connection and that ssh can start.",
		unexpectedStderr: "localhost.run tunnel process exited unexpectedly",
	});
}
