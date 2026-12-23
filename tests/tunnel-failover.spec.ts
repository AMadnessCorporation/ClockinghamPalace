import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { root } from "./helpers/host.js";
import { clickTopBarButton } from "./helpers/ui.js";

const hostCli = resolve(root, "packages/host/dist/cli.js");
const fakeTunnel = resolve(root, "tests/helpers/fake-tunnel.mjs");

type DualTunnelHost = {
	localUrl: string;
	tunnelUrl: string;
	backupTunnelUrl: string;
	joinUrl: string;
	hostUrl: string;
	tableId: string;
	hostToken: string;
	stdout: () => string;
	killTunnel: (url: string) => void;
	waitForReplacementTunnels: (
		oldTunnel: string,
		oldBackup: string,
		timeoutMs?: number,
	) => Promise<{ tunnelUrl: string; backupTunnelUrl: string }>;
	stop: () => Promise<number | null>;
};

const TUNNEL_LINE = /(?:^|\n)Tunnel:\s*(https?:\/\/[^\s]+)\r?\n/g;
const BACKUP_LINE = /(?:^|\n)Backup tunnel:\s*(https?:\/\/[^\s]+)\r?\n/g;

function wsBase(url: string): string {
	return `${url.replace(/^http/, "ws")}/`;
}

function allMatches(text: string, pattern: RegExp): string[] {
	return [...text.matchAll(pattern)].map((match) => match[1]);
}

async function startDualTunnelHost(
	options: { name?: string; seats?: number } = {},
): Promise<DualTunnelHost> {
	const pidDir = mkdtempSync(join(tmpdir(), "clockingham-tunnels-"));
	const args = [
		hostCli,
		"--port",
		"0",
		"--tunnel",
		"--tunnel-bin",
		fakeTunnel,
		"--localhost-run-bin",
		fakeTunnel,
	];
	if (options.name) args.push("--name", options.name);
	if (options.seats !== undefined) args.push("--seats", String(options.seats));

	const child: ChildProcess = spawn(process.execPath, args, {
		cwd: root,
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, FAKE_TUNNEL_PID_DIR: pidDir },
	});

	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const started = await new Promise<
		Omit<
			DualTunnelHost,
			"stdout" | "killTunnel" | "waitForReplacementTunnels" | "stop"
		>
	>((resolveStart, rejectStart) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectStart(
				new Error(
					`Host CLI timed out waiting for both tunnel links.\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		}, 12_000);

		child.on("error", (err) => {
			clearTimeout(timer);
			rejectStart(err);
		});

		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Host CLI exited before printing tunnel links (code ${code}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		});

		child.stdout?.on("data", () => {
			const localMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const tunnelMatch = stdout.match(
				/(?:^|\n)Tunnel:\s*(https?:\/\/[^\s]+)\r?\n/,
			);
			const backupMatch = stdout.match(
				/(?:^|\n)Backup tunnel:\s*(https?:\/\/[^\s]+)\r?\n/,
			);
			const joinMatch = stdout.match(
				/(?:^|\n)Join link:\s*(https?:\/\/[^\s]+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			const hostMatch = stdout.match(
				/(?:^|\n)Host link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+\?hostToken=([A-Za-z0-9_-]+))\r?\n/,
			);
			if (
				localMatch &&
				tunnelMatch &&
				backupMatch &&
				joinMatch &&
				hostMatch
			) {
				clearTimeout(timer);
				resolveStart({
					localUrl: localMatch[1],
					tunnelUrl: tunnelMatch[1],
					backupTunnelUrl: backupMatch[1],
					joinUrl: joinMatch[1],
					hostUrl: hostMatch[1],
					tableId: joinMatch[2],
					hostToken: hostMatch[2],
				});
			}
		});
	});

	const killTunnel = (url: string): void => {
		const port = new URL(url).port;
		const pid = Number(
			readFileSync(join(pidDir, `${port}.pid`), "utf8").trim(),
		);
		if (!Number.isInteger(pid) || pid <= 0) {
			throw new Error(`Invalid tunnel pid for ${url}`);
		}
		process.kill(pid, "SIGKILL");
	};

	const waitForReplacementTunnels = async (
		oldTunnel: string,
		oldBackup: string,
		timeoutMs = 20_000,
	): Promise<{ tunnelUrl: string; backupTunnelUrl: string }> => {
		let found = { tunnelUrl: "", backupTunnelUrl: "" };
		await expect
			.poll(
				() => {
					const tunnel = allMatches(stdout, TUNNEL_LINE).find(
						(url) => url !== oldTunnel,
					);
					const backup = allMatches(stdout, BACKUP_LINE).find(
						(url) => url !== oldBackup,
					);
					if (tunnel && backup) {
						found = { tunnelUrl: tunnel, backupTunnelUrl: backup };
						return true;
					}
					return false;
				},
				{ timeout: timeoutMs },
			)
			.toBe(true);
		return found;
	};

	const stop = () =>
		new Promise<number | null>((resolveStop) => {
			if (child.exitCode !== null) {
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
			}, 5_000);
			child.once("exit", (code) => {
				clearTimeout(timer);
				resolveStop(code);
			});
			child.kill("SIGTERM");
		});

	return {
		...started,
		stdout: () => stdout,
		killTunnel,
		waitForReplacementTunnels,
		stop,
	};
}

async function joinWithoutMic(
	page: Page,
	url: string,
	name: string,
): Promise<void> {
	await page.goto(url);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function joinStoryteller(
	page: Page,
	url: string,
	name: string,
): Promise<void> {
	await page.goto(url);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /join as storyteller/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function connectedPeerCount(page: Page): Promise<number> {
	return page.evaluate(async () => {
		const comms = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<{
						peers: Array<{ connectionState: string }>;
					}>;
				};
			}
		).__clockinghamComms;
		if (!comms) return 0;
		const diagnostics = await comms.getDiagnostics();
		return diagnostics.peers.filter(
			(peer) => peer.connectionState === "connected",
		).length;
	});
}

async function tunnelHealthy(url: string): Promise<boolean> {
	try {
		const res = await fetch(`${url}/health`);
		return res.ok;
	} catch {
		return false;
	}
}

test.describe("M0.8b tunnel failover", () => {
	test("killing the first tunnel stand-in moves clients to the second without losing seats", async ({
		browser,
	}) => {
		const host = await startDualTunnelHost({
			name: "Lantern & Bell",
			seats: 6,
		});
		const hostContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const remoteContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			expect(host.tunnelUrl).not.toBe(host.backupTunnelUrl);
			expect(host.joinUrl).toBe(`${host.tunnelUrl}/t/${host.tableId}`);

			const hostPage = await hostContext.newPage();
			await joinStoryteller(hostPage, host.hostUrl, "Rae");

			const remotePage = await remoteContext.newPage();
			const remoteSockets: string[] = [];
			const welcomeMessages: Array<Record<string, unknown>> = [];
			remotePage.on("websocket", (ws) => {
				remoteSockets.push(ws.url());
				ws.on("framereceived", (event) => {
					try {
						const parsed = JSON.parse(String(event.payload)) as Record<
							string,
							unknown
						>;
						if (parsed.type === "welcome") welcomeMessages.push(parsed);
					} catch {
						// Ignore binary or malformed frames.
					}
				});
			});

			await joinWithoutMic(remotePage, host.joinUrl, "Ines");
			await expect
				.poll(() => welcomeMessages[0]?.tunnels ?? null)
				.toEqual({
					cloudflare: host.tunnelUrl,
					localhostRun: host.backupTunnelUrl,
				});

			const seat2Remote = remotePage.locator(
				'[data-testid="seat"][data-seat="2"]',
			);
			const seat2Host = hostPage.locator('[data-testid="seat"][data-seat="2"]');
			await seat2Remote.getByRole("button").click();
			await expect(seat2Remote).toHaveAttribute("data-occupied", "true");
			await expect(seat2Host).toHaveAttribute("data-occupied", "true");
			await expect(seat2Host).toContainText("Ines");

			expect(
				remoteSockets.some((url) =>
					url.startsWith(wsBase(host.tunnelUrl)),
				),
			).toBe(true);

			host.killTunnel(host.tunnelUrl);
			await expect
				.poll(() => tunnelHealthy(host.tunnelUrl))
				.toBe(false);

			await expect
				.poll(
					() =>
						remoteSockets.some((url) =>
							url.startsWith(wsBase(host.backupTunnelUrl)),
						),
					{ timeout: 15_000 },
				)
				.toBe(true);

			// The seat survives the tunnel failover and live updates flow via the backup.
			await expect(seat2Remote).toHaveAttribute("data-occupied", "true");
			await expect(seat2Remote).toContainText("Ines");
			await clickTopBarButton(hostPage, '[data-action="add-seat"]');
			await expect(remotePage.getByTestId("seat")).toHaveCount(7);
		} finally {
			await hostContext.close();
			await remoteContext.close();
			await host.stop();
		}
	});

	test("a replacement address sent over the data channels reconnects clients", async ({
		browser,
	}) => {
		const host = await startDualTunnelHost({
			name: "Maple & Crow",
			seats: 6,
		});
		const hostContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const remoteContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			const hostPage = await hostContext.newPage();
			await joinStoryteller(hostPage, host.hostUrl, "Rae");

			const remotePage = await remoteContext.newPage();
			const remoteSockets: string[] = [];
			remotePage.on("websocket", (ws) => {
				remoteSockets.push(ws.url());
			});
			await joinWithoutMic(remotePage, host.joinUrl, "Ines");
			const seat2Remote = remotePage.locator(
				'[data-testid="seat"][data-seat="2"]',
			);
			await seat2Remote.getByRole("button").click();
			await expect(seat2Remote).toHaveAttribute("data-occupied", "true");

			// Wait for the direct peer connection (and its data channel) to establish.
			await expect
				.poll(() => connectedPeerCount(hostPage), { timeout: 15_000 })
				.toBeGreaterThan(0);
			await expect
				.poll(() => connectedPeerCount(remotePage), { timeout: 15_000 })
				.toBeGreaterThan(0);

			// Kill both tunnels so the remote client's WebSocket is gone.
			host.killTunnel(host.tunnelUrl);
			host.killTunnel(host.backupTunnelUrl);
			await expect
				.poll(async () => {
					const [primary, backup] = await Promise.all([
						tunnelHealthy(host.tunnelUrl),
						tunnelHealthy(host.backupTunnelUrl),
					]);
					return primary || backup;
				})
				.toBe(false);

			// The host opens replacement tunnels and pushes their addresses to the
			// local host page, which relays them over the WebRTC data channel.
			const replacement = await host.waitForReplacementTunnels(
				host.tunnelUrl,
				host.backupTunnelUrl,
			);
			expect(replacement.tunnelUrl).not.toBe(host.tunnelUrl);
			expect(replacement.backupTunnelUrl).not.toBe(host.backupTunnelUrl);

			await expect
				.poll(
					() =>
						remoteSockets.some(
							(url) =>
								url.startsWith(wsBase(replacement.tunnelUrl)) ||
								url.startsWith(wsBase(replacement.backupTunnelUrl)),
						),
					{ timeout: 20_000 },
				)
				.toBe(true);

			await expect(seat2Remote).toHaveAttribute("data-occupied", "true");
			await expect(seat2Remote).toContainText("Ines");
			await clickTopBarButton(hostPage, '[data-action="add-seat"]');
			await expect(remotePage.getByTestId("seat")).toHaveCount(7);
		} finally {
			await hostContext.close();
			await remoteContext.close();
			await host.stop();
		}
	});

	test("seat tokens are keyed by table ID, so a refresh at a new tunnel address keeps the seat", async ({
		browser,
	}) => {
		const host = await startDualTunnelHost({
			name: "Maple & Crow",
			seats: 6,
		});
		const hostContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const remoteContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			const hostPage = await hostContext.newPage();
			await joinStoryteller(hostPage, host.hostUrl, "Rae");

			const remotePage = await remoteContext.newPage();
			await joinWithoutMic(remotePage, host.joinUrl, "Ines");
			const seat3 = remotePage.locator(
				'[data-testid="seat"][data-seat="3"]',
			);
			await seat3.getByRole("button").click();
			await expect(seat3).toHaveAttribute("data-occupied", "true");

			// Wait for the direct data channel before taking both tunnels down.
			await expect
				.poll(() => connectedPeerCount(hostPage), { timeout: 15_000 })
				.toBeGreaterThan(0);
			await expect
				.poll(() => connectedPeerCount(remotePage), { timeout: 15_000 })
				.toBeGreaterThan(0);

			host.killTunnel(host.tunnelUrl);
			host.killTunnel(host.backupTunnelUrl);
			const replacement = await host.waitForReplacementTunnels(
				host.tunnelUrl,
				host.backupTunnelUrl,
			);
			const newOrigins = [
				replacement.tunnelUrl,
				replacement.backupTunnelUrl,
			];
			await expect
				.poll(
					() => newOrigins.some((origin) => remotePage.url().startsWith(`${origin}/`)),
					{ timeout: 20_000 },
				)
				.toBe(true);

			// The client relocated to the new address and stored its token by table ID.
			let sessionEntry: [string, string] | undefined;
			await expect
				.poll(
					async () => {
						try {
							const entries = await remotePage.evaluate(() =>
								Object.entries(window.localStorage),
							);
							sessionEntry = entries.find(([, raw]) => {
								try {
									const parsed = JSON.parse(raw) as { token?: unknown };
									return (
										typeof parsed.token === "string" &&
										parsed.token.length > 0
									);
								} catch {
									return false;
								}
							});
							return Boolean(sessionEntry);
						} catch {
							return false;
						}
					},
					{ timeout: 15_000 },
				)
				.toBe(true);
			expect(sessionEntry).toBeTruthy();
			expect(sessionEntry?.[0]).toContain(host.tableId);
			expect(sessionEntry?.[0]).not.toContain("http");
			expect(sessionEntry?.[0]).not.toContain("127.0.0.1");

			// A normal browser refresh at the new address keeps the seat.
			await remotePage.reload();
			await expect(remotePage.getByTestId("join-screen")).toBeHidden();
			const seat3New = remotePage.locator(
				'[data-testid="seat"][data-seat="3"]',
			);
			await expect(seat3New).toHaveAttribute("data-occupied", "true");
			await expect(seat3New).toContainText("Ines");
		} finally {
			await hostContext.close();
			await remoteContext.close();
			await host.stop();
		}
	});
});
