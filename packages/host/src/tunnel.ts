import { spawn } from "node:child_process";

const MAX_OUTPUT_CHARS = 16 * 1024;
const TRYCLOUDFLARE_URL =
	/https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?(?![a-z0-9.-])/i;
const LOCAL_BOXED_URL =
	/\|\s*(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?\s*\|/i;
const LOCAL_TUNNEL_URL =
	/Tunnel URL:\s*(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?(?=\s|$)/i;

export function extractTunnelUrl(output: string): string | null {
	const cloudflare = output.match(TRYCLOUDFLARE_URL);
	if (cloudflare) return cloudflare[0].replace(/\/$/, "");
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

export function startQuickTunnel(
	options: QuickTunnelOptions,
): Promise<{ url: string; stop: () => Promise<void> }> {
	if (options.signal?.aborted) {
		return Promise.reject(new Error("Tunnel startup was canceled."));
	}
	const command =
		options.command ?? (process.env.CLOUDFLARED_BIN || "cloudflared");
	const args = options.args ?? [
		"tunnel",
		"--no-autoupdate",
		"--url",
		options.targetUrl,
	];
	const timeoutMs = options.timeoutMs ?? 30_000;
	const child = spawn(command, args, {
		env: options.env ?? process.env,
		stdio: ["ignore", "pipe", "pipe"],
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
					resolve({ url, stop });
				});
			}
		};

		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);

		child.on("error", (error: NodeJS.ErrnoException) => {
			const missing = error.code === "ENOENT";
			finish(() =>
				reject(
					new Error(
						missing
							? "Could not find cloudflared. Install it or set CLOUDFLARED_BIN to its path. It needs no account or API key."
							: `Could not start cloudflared: ${error.message}`,
					),
				),
			);
		});

		child.on("exit", (code, signal) => {
			detachAbort();
			if (!settled) {
				finish(() =>
					reject(
						new Error(
							`Tunnel process exited before printing a URL (${code ?? signal}). Check that cloudflared can reach the internet.`,
						),
					),
				);
				return;
			}
			if (started && !stoppingProcess) {
				process.stderr.write(
					`Tunnel process exited unexpectedly (${code ?? signal}).\n`,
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
			finish(() =>
				reject(
					new Error(
						"Tunnel timed out waiting for a URL. Check your connection and that cloudflared can start.",
					),
				),
			);
		}, timeoutMs);
	});
}
