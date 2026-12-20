import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	fakeTunnel,
	freePort,
	posixOnly,
	rawGet,
	root,
	runCommand,
	startHostProcess,
	waitUntil,
} from "./helpers/desktop-host.js";

const tempDirs: string[] = [];

afterAll(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function baseUrlFrom(text: string): string {
	const match = text.match(
		/(?:^|\r?\n)(http:\/\/127\.0\.0\.1:\d+)\r?(?:\n|$)/,
	);
	if (!match?.[1]) throw new Error(`No local base URL in output:\n${text}`);
	return match[1];
}

describe.skipIf(!posixOnly)("launch window information from the host", () => {
	beforeAll(async () => {
		await runCommand("npm run build", [], { cwd: root, shell: true });
	}, 200_000);

	it("serves the table name, both links and both tunnels over 127.0.0.1", async () => {
		const host = await startHostProcess([
			"--port",
			"0",
			"--name",
			"Launch Table",
			"--tunnel",
			"--tunnel-bin",
			fakeTunnel,
			"--localhost-run-bin",
			fakeTunnel,
		]);
		try {
			await host.waitFor(/Backup tunnel: /);
			await host.waitFor(/Host link: /);
			const text = host.output();
			const base = baseUrlFrom(text);
			const primary = text.match(/Tunnel: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
			const backup = text.match(
				/Backup tunnel: (http:\/\/127\.0\.0\.1:\d+)/,
			)?.[1];
			const tableId = text.match(/Join link: \S+\/t\/([^\s]+)/)?.[1];
			const hostToken = text.match(/Host link: \S+hostToken=([^\s]+)/)?.[1];
			expect(primary).toBeTruthy();
			expect(backup).toBeTruthy();
			expect(tableId).toBeTruthy();
			expect(hostToken).toBeTruthy();

			const response = await fetch(`${base}/api/launch`);
			expect(response.status).toBe(200);
			const launch = await response.json();
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: `${primary}/t/${tableId}`,
				storytellerUrl: `${primary}/t/${tableId}?hostToken=${hostToken}`,
				tunnel: { primary, backup },
			});

			const table = (await (await fetch(`${base}/api/table`)).json()) as {
				name?: string;
			};
			expect(table.name).toBe(launch.tableName);

			// The public tunnel still serves the table but never the storyteller link.
			expect((await fetch(`${primary}/api/table`)).status).toBe(200);
			expect((await fetch(`${primary}/api/launch`)).status).toBe(404);

			// A request carrying a public host name never receives the local-only route.
			const spoofed = await rawGet(`${base}/api/launch`, {
				Host: "someone.trycloudflare.com",
				"cf-connecting-ip": "203.0.113.7",
			});
			expect(spoofed.status).toBe(404);
			const forwarded = await rawGet(`${base}/api/launch`, {
				Host: new URL(base).host,
				"x-forwarded-host": "someone.trycloudflare.com",
			});
			expect(forwarded.status).toBe(404);
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("starts and reports the backup tunnel when localhost.run prints a multi-label address", async () => {
		const backupUrl = "https://bb297afce5dbfe.app.lhr.life";
		const host = await startHostProcess(
			[
				"--port",
				"0",
				"--name",
				"Launch Table",
				"--tunnel",
				"--tunnel-bin",
				fakeTunnel,
				"--localhost-run-bin",
				fakeTunnel,
			],
			{ env: { FAKE_TUNNEL_SSH_URL: backupUrl } },
		);
		try {
			await host.waitFor(/Backup tunnel: /, 45_000);
			const text = host.output();
			const base = baseUrlFrom(text);
			const primary = text.match(/Tunnel: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
			const backup = text.match(/Backup tunnel: (\S+)/)?.[1];
			const tableId = text.match(/Join link: \S+\/t\/([^\s]+)/)?.[1];
			const hostToken = text.match(/Host link: \S+hostToken=([^\s]+)/)?.[1];
			expect(primary).toBeTruthy();
			expect(backup).toBe(backupUrl);
			expect(tableId).toBeTruthy();
			expect(hostToken).toBeTruthy();

			const launch = await (await fetch(`${base}/api/launch`)).json();
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: `${primary}/t/${tableId}`,
				storytellerUrl: `${primary}/t/${tableId}?hostToken=${hostToken}`,
				tunnel: { primary, backup: backupUrl },
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("reports the backup tunnel as missing when it cannot start", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-launch-host-"));
		tempDirs.push(dir);
		const failingBackup = join(dir, "fail-backup");
		writeFileSync(failingBackup, "#!/bin/sh\nexit 1\n");
		chmodSync(failingBackup, 0o755);
		const host = await startHostProcess([
			"--port",
			"0",
			"--name",
			"Launch Table",
			"--tunnel",
			"--tunnel-bin",
			fakeTunnel,
			"--localhost-run-bin",
			failingBackup,
		]);
		try {
			await host.waitFor(/Host link: /);
			const text = host.output();
			const base = baseUrlFrom(text);
			const primary = text.match(/Tunnel: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
			const tableId = text.match(/Join link: \S+\/t\/([^\s]+)/)?.[1];
			const hostToken = text.match(/Host link: \S+hostToken=([^\s]+)/)?.[1];
			expect(primary).toBeTruthy();
			expect(text).not.toMatch(/Backup tunnel: /);

			const launch = await (await fetch(`${base}/api/launch`)).json();
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: `${primary}/t/${tableId}`,
				storytellerUrl: `${primary}/t/${tableId}?hostToken=${hostToken}`,
				tunnel: { primary, backup: null },
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("uses the local address when the tunnel is off", async () => {
		const host = await startHostProcess([
			"--port",
			"0",
			"--name",
			"Launch Table",
		]);
		try {
			await host.waitFor(/Host link: /);
			const text = host.output();
			const base = baseUrlFrom(text);
			const tableId = text.match(/Join link: \S+\/t\/([^\s]+)/)?.[1];
			const hostToken = text.match(/Host link: \S+hostToken=([^\s]+)/)?.[1];

			const launch = await (await fetch(`${base}/api/launch`)).json();
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: `${base}/t/${tableId}`,
				storytellerUrl: `${base}/t/${tableId}?hostToken=${hostToken}`,
				tunnel: { primary: null, backup: null },
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("serves both links as soon as the primary tunnel is up, before the backup tunnel finishes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-launch-host-"));
		tempDirs.push(dir);
		const hangingBackup = join(dir, "hang-backup");
		writeFileSync(hangingBackup, "#!/bin/sh\nexec sleep 30\n");
		chmodSync(hangingBackup, 0o755);
		const host = await startHostProcess([
			"--port",
			"0",
			"--name",
			"Launch Table",
			"--tunnel",
			"--tunnel-bin",
			fakeTunnel,
			"--localhost-run-bin",
			hangingBackup,
		]);
		try {
			await host.waitFor(/Host link: /, 5_000);
			const text = host.output();
			const base = baseUrlFrom(text);
			const primary = text.match(/Tunnel: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
			const tableId = text.match(/Join link: \S+\/t\/([^\s]+)/)?.[1];
			const hostToken = text.match(/Host link: \S+hostToken=([^\s]+)/)?.[1];
			expect(primary).toBeTruthy();
			expect(tableId).toBeTruthy();
			expect(hostToken).toBeTruthy();
			expect(text).not.toMatch(/Backup tunnel: /);

			const launch = await (await fetch(`${base}/api/launch`)).json();
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: `${primary}/t/${tableId}`,
				storytellerUrl: `${primary}/t/${tableId}?hostToken=${hostToken}`,
				tunnel: { primary, backup: null },
			});
		} finally {
			await host.stop();
		}
	}, 60_000);

	it("reports no links while the tunnels are still connecting", async () => {
		const port = await freePort();
		const host = await startHostProcess(
			[
				"--port",
				String(port),
				"--name",
				"Launch Table",
				"--tunnel",
				"--tunnel-bin",
				fakeTunnel,
				"--localhost-run-bin",
				fakeTunnel,
			],
			{ env: { FAKE_TUNNEL_HANG: "1" } },
		);
		try {
			let launch: unknown = null;
			await waitUntil(
				async () => {
					try {
						const response = await fetch(
							`http://127.0.0.1:${port}/api/launch`,
						);
						if (!response.ok) return false;
						launch = await response.json();
						return true;
					} catch {
						return false;
					}
				},
				10_000,
				"/api/launch while tunnels connect",
			);
			expect(launch).toEqual({
				tableName: "Launch Table",
				joinUrl: null,
				storytellerUrl: null,
				tunnel: { primary: null, backup: null },
			});
		} finally {
			await host.stop();
		}
	}, 60_000);
});
