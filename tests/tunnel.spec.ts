import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { root } from "./helpers/host.js";

const hostCli = resolve(root, "packages/host/dist/cli.js");
const fakeTunnel = resolve(root, "tests/helpers/fake-tunnel.mjs");

type TunneledHost = {
	localUrl: string;
	tunnelUrl: string;
	joinUrl: string;
	hostUrl: string;
	tableId: string;
	hostToken: string;
	stop: () => Promise<number | null>;
};

async function startTunneledHost(options: {
	name?: string;
	seats?: number;
	tunnelBin?: string;
}): Promise<TunneledHost> {
	const args = [
		hostCli,
		"--port",
		"0",
		"--tunnel",
		"--localhost-run-bin",
		fakeTunnel,
	];
	if (options.tunnelBin) args.push("--tunnel-bin", options.tunnelBin);
	if (options.name) args.push("--name", options.name);
	if (options.seats !== undefined) args.push("--seats", String(options.seats));

	const child: ChildProcess = spawn(process.execPath, args, {
		cwd: root,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const started = await new Promise<Omit<TunneledHost, "stop">>(
		(resolveStart, rejectStart) => {
			let stdout = "";
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				rejectStart(
					new Error(
						`Host CLI timed out waiting for tunnel links.\nstdout: ${stdout}\nstderr: ${stderr}`,
					),
				);
			}, 10_000);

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

			child.stdout?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				stdout += chunk;
				const localMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
				const tunnelMatch = stdout.match(
					/Tunnel:\s*(https?:\/\/[^\s]+)\r?\n/,
				);
				const joinMatch = stdout.match(
					/Join link:\s*(https?:\/\/[^\s]+\/t\/([A-Za-z0-9_-]+))\r?\n/,
				);
				const hostMatch = stdout.match(
					/Host link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+\?hostToken=([A-Za-z0-9_-]+))\r?\n/,
				);
				if (localMatch && tunnelMatch && joinMatch && hostMatch) {
					clearTimeout(timer);
					resolveStart({
						localUrl: localMatch[1],
						tunnelUrl: tunnelMatch[1],
						joinUrl: joinMatch[1],
						hostUrl: hostMatch[1],
						tableId: joinMatch[2],
						hostToken: hostMatch[2],
					});
				}
			});
		},
	);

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

	return { ...started, stop };
}

test.describe("M0.7 quick tunnel", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("host opens a quick tunnel, displays the tunnel join link, and a remote player joins and plays live over it", async ({
		browser,
	}) => {
		const host = await startTunneledHost({
			name: "Lantern & Bell",
			seats: 6,
			tunnelBin: fakeTunnel,
		});

		const hostContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			permissions: ["clipboard-read", "clipboard-write"],
		});
		const remoteContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});

		let exitCode: number | null = null;
		try {
			// Tunnel origin is distinct from the local host address, and Join link uses the tunnel.
			expect(host.tunnelUrl).not.toBe(host.localUrl);
			expect(host.joinUrl).toBe(`${host.tunnelUrl}/t/${host.tableId}`);
			expect(host.hostUrl.startsWith(`${host.localUrl}/t/${host.tableId}`)).toBe(
				true,
			);

			// /health succeeds over the tunnel.
			const healthRes = await fetch(`${host.tunnelUrl}/health`);
			expect(healthRes.status).toBe(200);
			expect(await healthRes.json()).toEqual({ ok: true });

			// Fetching the join link directly includes link preview metadata with title and escaped table name.
			const previewRes = await fetch(host.joinUrl);
			expect(previewRes.status).toBe(200);
			const previewHtml = await previewRes.text();
			expect(previewHtml).toContain("Clockingham Palace");
			expect(previewHtml).toContain("Lantern &amp; Bell");
			expect(previewHtml).toMatch(/<meta[^>]+property="og:title"[^>]+>/i);
			expect(previewHtml).toMatch(
				/<meta[^>]+property="og:description"[^>]+>/i,
			);

			const hostPage = await hostContext.newPage();
			const remotePage = await remoteContext.newPage();
			const errors: string[] = [];
			for (const p of [hostPage, remotePage]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			// Host opens the local host link, joins as Storyteller, and sees + copies the tunnel join link.
			await hostPage.goto(host.hostUrl);
			await hostPage.getByLabel(/display name/i).fill("Rae");
			await hostPage
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(hostPage.getByTestId("join-screen")).toBeHidden();

			const joinLinkDisplay = hostPage.getByTestId("join-link");
			await expect(joinLinkDisplay).toBeVisible();
			await expect(joinLinkDisplay).toContainText(host.joinUrl);

			const copyButton = hostPage.getByRole("button", {
				name: /copy join link/i,
			});
			await expect(copyButton).toHaveAttribute("data-join-url", host.joinUrl);
			await copyButton.click();
			const copied = await hostPage.evaluate(() =>
				navigator.clipboard.readText(),
			);
			expect(copied).toBe(host.joinUrl);

			// Remote player opens ONLY the tunnel join link (no password, no hostToken).
			await remotePage.goto(host.joinUrl);
			await expect(remotePage.getByTestId("join-screen")).toBeVisible();
			await expect(remotePage.getByTestId("join-screen")).toContainText(
				"Lantern & Bell",
			);
			await expect(remotePage.getByTestId("join-screen")).toContainText("Rae");

			await remotePage.getByLabel(/display name/i).fill("Ines");
			await remotePage.getByRole("button", { name: /^join$/i }).click();
			await expect(remotePage.getByTestId("join-screen")).toBeHidden();
			await expect(remotePage.getByTestId("seat")).toHaveCount(6);

			// Remote player claims Seat 3; local storyteller sees it live over WebSocket without reload.
			const seat3Remote = remotePage.locator(
				'[data-testid="seat"][data-seat="3"]',
			);
			const seat3Host = hostPage.locator('[data-testid="seat"][data-seat="3"]');
			await seat3Remote.getByRole("button").click();
			await expect(seat3Remote).toHaveAttribute("data-occupied", "true");
			await expect(seat3Host).toHaveAttribute("data-occupied", "true");
			await expect(seat3Host).toContainText("Ines");

			// Storyteller adds a seat locally; remote player sees 7 seats live over the tunnel WebSocket.
			await hostPage.getByRole("button", { name: /add seat/i }).click();
			await expect(remotePage.getByTestId("seat")).toHaveCount(7);

			// Remote player refreshes over the tunnel and stays seated.
			await remotePage.reload();
			await expect(remotePage.getByTestId("join-screen")).toBeHidden();
			await expect(seat3Remote).toHaveAttribute("data-occupied", "true");
			await expect(seat3Remote).toContainText("Ines");

			expect(errors).toEqual([]);
		} finally {
			await hostContext.close();
			await remoteContext.close();
			exitCode = await host.stop();
		}

		expect(exitCode).toBe(0);

		// After host shuts down, the tunnel process is also stopped.
		await expect(fetch(`${host.tunnelUrl}/health`)).rejects.toThrow();
	});

	test("host exits cleanly with a plain-language error when tunnel binary is missing", async () => {
		const child = spawn(
			process.execPath,
			[
				hostCli,
				"--port",
				"0",
				"--tunnel",
				"--tunnel-bin",
				"/nonexistent/cloudflared-m07",
			],
			{ cwd: root, stdio: ["ignore", "pipe", "pipe"] },
		);

		let stderr = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});

		const exitCode = await new Promise<number | null>((resolveExit, reject) => {
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(new Error("Host did not exit when tunnel binary was missing."));
			}, 5_000);
			child.on("exit", (code) => {
				clearTimeout(timer);
				resolveExit(code);
			});
		});

		expect(exitCode).not.toBe(0);
		expect(stderr).toMatch(/cloudflared/i);
	});
});
