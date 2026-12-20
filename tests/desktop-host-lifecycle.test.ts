import { execSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	fakeTunnel,
	posixOnly,
	root,
	startHostProcess,
	waitUntil,
} from "./helpers/desktop-host.js";

const tempDirs: string[] = [];

afterAll(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function tunnelPids(pidDir: string): number[] {
	return readdirSync(pidDir)
		.filter((name) => name.endsWith(".pid"))
		.map((name) => Number(readFileSync(join(pidDir, name), "utf8").trim()))
		.filter((pid) => Number.isInteger(pid) && pid > 0);
}

describe.skipIf(!posixOnly)("host sidecar lifecycle", () => {
	beforeAll(() => {
		execSync("npm run build", {
			cwd: root,
			stdio: "pipe",
			timeout: 180_000,
		});
	}, 200_000);

	async function startTable(
		env: Record<string, string>,
		pidDir: string,
	) {
		const host = await startHostProcess(
			[
				"--port",
				"0",
				"--tunnel",
				"--tunnel-bin",
				fakeTunnel,
				"--localhost-run-bin",
				fakeTunnel,
			],
			{ env: { ...env, FAKE_TUNNEL_PID_DIR: pidDir }, stdin: "pipe" },
		);
		await host.waitFor(/Backup tunnel: /);
		await waitUntil(() => tunnelPids(pidDir).length >= 2, 5_000, "tunnel pid files");
		return { host, pids: tunnelPids(pidDir) };
	}

	it("shuts down the host and its tunnels when its parent closes standard input", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-host-lifecycle-"));
		tempDirs.push(dir);
		const pidDir = join(dir, "pids");
		mkdirSync(pidDir, { recursive: true });
		const { host, pids } = await startTable(
			{ CLOCKINGHAM_EXIT_ON_STDIN_CLOSE: "1" },
			pidDir,
		);
		try {
			expect(pids.length).toBe(2);
			expect(pids.every(alive)).toBe(true);
			host.child.stdin?.end();
			const code = await Promise.race([
				host.exited,
				new Promise<"timeout">((resolveTimeout) => {
					setTimeout(() => resolveTimeout("timeout"), 6_000);
				}),
			]);
			expect(code).toBe(0);
			await waitUntil(() => pids.every((pid) => !alive(pid)), 6_000, "tunnels to exit");
		} finally {
			await host.stop();
		}
	}, 30_000);

	it("keeps running when standard input closes without the sidecar switch", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-host-lifecycle-"));
		tempDirs.push(dir);
		const pidDir = join(dir, "pids");
		mkdirSync(pidDir, { recursive: true });
		const { host } = await startTable({}, pidDir);
		try {
			host.child.stdin?.end();
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
			expect(host.child.exitCode).toBeNull();
			expect(host.child.signalCode).toBeNull();
		} finally {
			expect(await host.stop()).toBe(0);
		}
	}, 30_000);
});
