import { type ChildProcess, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");
export const hostCli = resolve(root, "packages/host/dist/cli.js");
export const fakeTunnel = resolve(root, "tests/helpers/fake-tunnel.mjs");
export const posixOnly = process.platform !== "win32";

export type HostRun = {
	child: ChildProcess;
	output: () => string;
	waitFor: (pattern: RegExp, timeoutMs?: number) => Promise<RegExpMatchArray>;
	stop: () => Promise<number | null>;
	exited: Promise<number | null>;
};

export async function startHostProcess(
	args: string[],
	options: {
		env?: Record<string, string>;
		stdin?: "ignore" | "pipe";
	} = {},
): Promise<HostRun> {
	const child = spawn(process.execPath, [hostCli, ...args], {
		cwd: root,
		env: { ...process.env, ...options.env },
		stdio: [options.stdin ?? "ignore", "pipe", "pipe"],
	});
	let text = "";
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		text += chunk;
	});
	child.stderr?.on("data", (chunk: string) => {
		text += chunk;
	});
	const exited = new Promise<number | null>((resolveExit) => {
		child.once("exit", (code) => resolveExit(code));
	});
	const waitFor = async (
		pattern: RegExp,
		timeoutMs = 20_000,
	): Promise<RegExpMatchArray> => {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const match = text.match(pattern);
			if (match) return match;
			if (child.exitCode !== null || child.signalCode !== null) {
				throw new Error(
					`Host exited before matching ${pattern} (${child.exitCode ?? child.signalCode}). Output:\n${text}`,
				);
			}
			if (Date.now() > deadline) {
				throw new Error(`Timed out waiting for ${pattern}. Output:\n${text}`);
			}
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
		}
	};
	const stop = async (): Promise<number | null> => {
		if (child.exitCode !== null || child.signalCode !== null) {
			return child.exitCode;
		}
		child.kill("SIGTERM");
		await Promise.race([
			exited,
			new Promise<void>((resolveTimeout) => {
				setTimeout(resolveTimeout, 5_000);
			}),
		]);
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await exited;
		}
		return child.exitCode;
	};
	return { child, output: () => text, waitFor, stop, exited };
}

export function runCommand(
	command: string,
	args: string[],
	options: {
		cwd: string;
		env?: NodeJS.ProcessEnv;
		shell?: boolean;
		timeoutMs?: number;
	},
): Promise<void> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			shell: options.shell ?? false,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			output = (output + chunk).slice(-8000);
		});
		child.stderr?.on("data", (chunk: string) => {
			output = (output + chunk).slice(-8000);
		});
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectRun(
				new Error(
					`${command} ${args.join(" ")} timed out\n${output}`,
				),
			);
		}, options.timeoutMs ?? 900_000);
		child.on("error", (error) => {
			clearTimeout(timer);
			rejectRun(error);
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			if (code === 0) resolveRun();
			else {
				rejectRun(
					new Error(
						`${command} ${args.join(" ")} exited with ${code}\n${output}`,
					),
				);
			}
		});
	});
}

export function freePort(): Promise<number> {
	return new Promise((resolvePort, rejectPort) => {
		const server = createNetServer();
		server.once("error", rejectPort);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port =
				typeof address === "object" && address ? address.port : 0;
			server.close(() => resolvePort(port));
		});
	});
}

export function rawGet(
	url: string,
	headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
	return new Promise((resolveGet, rejectGet) => {
		const req = httpRequest(url, { headers }, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				body += chunk;
			});
			res.on("end", () => {
				resolveGet({ status: res.statusCode ?? 0, body });
			});
		});
		req.on("error", rejectGet);
		req.end();
	});
}

export function waitUntil(
	check: () => Promise<boolean> | boolean,
	timeoutMs = 10_000,
	label = "condition",
): Promise<void> {
	return new Promise((resolveWait, rejectWait) => {
		const deadline = Date.now() + timeoutMs;
		const tick = async () => {
			try {
				if (await check()) {
					resolveWait();
					return;
				}
			} catch {
				// Keep polling until the deadline.
			}
			if (Date.now() > deadline) {
				rejectWait(new Error(`Timed out waiting for ${label}`));
				return;
			}
			setTimeout(tick, 50);
		};
		void tick();
	});
}
