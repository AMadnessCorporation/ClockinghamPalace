import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");
const hostCli = resolve(root, "packages/host/dist/cli.js");

export type RunningHost = {
	url: string;
	joinUrl: string;
	hostUrl: string;
	tableId: string;
	hostToken: string;
	stop: () => Promise<number | null>;
};

export type StartHostOptions = {
	name?: string;
	seats?: number;
	extraArgs?: string[];
};

export async function startHost(
	options: StartHostOptions = {},
): Promise<RunningHost> {
	const args = [hostCli, "--port", "0"];
	if (options.name) args.push("--name", options.name);
	if (options.seats !== undefined) args.push("--seats", String(options.seats));
	if (options.extraArgs) args.push(...options.extraArgs);

	const child: ChildProcess = spawn(process.execPath, args, {
		cwd: root,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	let stdout = "";
	const started = await new Promise<{
		url: string;
		joinUrl: string;
		hostUrl: string;
		tableId: string;
		hostToken: string;
	}>((resolveStart, rejectStart) => {
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.off("error", onError);
			child.off("exit", onExit);
			fn();
		};
		const onError = (err: Error) => {
			finish(() => rejectStart(err));
		};
		const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
			finish(() =>
				rejectStart(
					new Error(
						`Host CLI exited before printing table links (code ${code}, signal ${signal}).\nstdout: ${stdout}\nstderr: ${stderr}`,
					),
				),
			);
		};
		const timer = setTimeout(() => {
			finish(() => {
				child.kill("SIGKILL");
				rejectStart(
					new Error(
						`Host CLI timed out waiting for table links.\nstdout: ${stdout}\nstderr: ${stderr}`,
					),
				);
			});
		}, 30_000);

		child.on("error", onError);
		child.on("exit", onExit);

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const baseMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const joinMatch = stdout.match(
				/Join link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			const hostMatch = stdout.match(
				/Host link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+\?hostToken=([A-Za-z0-9_-]+))\r?\n/,
			);
			if (baseMatch && joinMatch && hostMatch) {
				finish(() =>
					resolveStart({
						url: baseMatch[1] ?? "",
						joinUrl: joinMatch[1] ?? "",
						hostUrl: hostMatch[1] ?? "",
						tableId: joinMatch[2] ?? "",
						hostToken: hostMatch[2] ?? "",
					}),
				);
			}
		});
	});

	const stop = () =>
		new Promise<number | null>((resolveStop) => {
			if (child.exitCode !== null || child.signalCode !== null) {
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
			}, 5_000);
			const onExit = (code: number | null) => {
				clearTimeout(timer);
				resolveStop(code);
			};
			child.once("exit", onExit);
			child.kill("SIGTERM");
		});

	return { ...started, stop };
}
