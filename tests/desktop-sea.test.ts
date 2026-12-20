import {
	type ChildProcess,
	execFileSync,
	spawn,
	spawnSync,
} from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const enabled = process.env.DESKTOP_SEA_TEST === "1";

let workDir = "";
let outDir = "";
let hostExe = "";

function exeName(base: string): string {
	return process.platform === "win32" ? `${base}.exe` : base;
}

function walkFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...walkFiles(full));
		else if (entry.isFile()) files.push(full);
	}
	return files;
}

function findFilesNamed(dir: string, name: string): string[] {
	return walkFiles(dir).filter((file) => file.endsWith(`/${name}`) || file.endsWith(`\\${name}`));
}

type CleanDirs = {
	env: NodeJS.ProcessEnv;
	home: string;
	xdgData: string;
	appData: string;
	cwd: string;
	bin: string;
	tmp: string;
	root: string;
};

function cleanDirs(base: string): CleanDirs {
	const home = join(base, "home");
	const xdgData = join(base, "xdg-data");
	const appData = join(base, "appdata");
	const cwd = join(base, "cwd");
	const bin = join(base, "empty-bin");
	const temp = join(base, "tmp");
	for (const dir of [home, xdgData, appData, cwd, bin, temp]) {
		mkdirSync(dir, { recursive: true });
	}
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of [
		"PORT",
		"DATA_DIR",
		"NODE_OPTIONS",
		"CLOUDFLARED_BIN",
		"LOCALHOST_RUN_BIN",
		"TURN_URLS",
		"TURN_USERNAME",
		"TURN_CREDENTIAL",
		"TURN_KEY_ID",
		"TURN_KEY_API_TOKEN",
		"NODE_ENV",
		"CLOCKINGHAM_RELEASE",
	]) {
		delete env[key];
	}
	env.PATH = bin;
	env.HOME = home;
	env.USERPROFILE = home;
	env.XDG_DATA_HOME = xdgData;
	env.APPDATA = appData;
	env.LOCALAPPDATA = appData;
	env.TMPDIR = temp;
	env.TMP = temp;
	env.TEMP = temp;
	return { env, home, xdgData, appData, cwd, bin, tmp: temp, root: base };
}

function appDataRoot(dirs: CleanDirs): string {
	if (process.platform === "darwin") {
		return join(dirs.home, "Library", "Application Support");
	}
	if (process.platform === "win32") return dirs.appData;
	return dirs.xdgData;
}

function watch(child: ChildProcess) {
	let text = "";
	child.stdout?.on("data", (chunk: Buffer) => {
		text += chunk.toString("utf8");
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		text += chunk.toString("utf8");
	});
	return {
		get text() {
			return text;
		},
		async waitFor(pattern: RegExp, timeoutMs = 20_000): Promise<RegExpMatchArray> {
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const match = text.match(pattern);
				if (match) return match;
				if (child.exitCode !== null || child.signalCode !== null) {
					throw new Error(
						`Process exited early (${child.exitCode ?? child.signalCode}). Output:\n${text}`,
					);
				}
				if (Date.now() > deadline) {
					throw new Error(`Timed out waiting for ${pattern}. Output:\n${text}`);
				}
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
			}
		},
	};
}

async function stop(child: ChildProcess): Promise<number | null> {
	if (child.exitCode !== null) return child.exitCode;
	const exited = new Promise<void>((resolveExit) => {
		child.once("exit", () => resolveExit());
	});
	child.kill("SIGTERM");
	await Promise.race([
		exited,
		new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5000)),
	]);
	if (child.exitCode === null) {
		child.kill("SIGKILL");
		await exited;
	}
	return child.exitCode;
}

async function waitForFile(paths: () => string[], timeoutMs = 5000): Promise<string[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const found = paths();
		if (found.length > 0) return found;
		if (Date.now() > deadline) return found;
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
	}
}

describe.skipIf(!enabled)("desktop single executable", () => {
	beforeAll(() => {
		workDir = mkdtempSync(join(tmpdir(), "cp-desktop-sea-"));
		outDir = join(workDir, "app");
		hostExe = join(outDir, exeName("clockingham-palace"));
		execFileSync("npm", ["run", "build"], {
			cwd: root,
			stdio: "pipe",
			timeout: 240_000,
		});
		execFileSync(
			process.execPath,
			[resolve(root, "scripts/desktop/build.mjs"), "--out", outDir],
			{ cwd: root, stdio: "pipe", timeout: 420_000 },
		);
	}, 600_000);

	afterAll(() => {
		if (workDir) rmSync(workDir, { recursive: true, force: true });
	});

	it("The desktop build bundles the tunnel program and its Apache-2.0 licence", () => {
		expect(existsSync(hostExe)).toBe(true);
		expect(statSync(hostExe).size).toBeGreaterThan(5_000_000);
		const tunnelExe = join(outDir, exeName("cloudflared"));
		expect(existsSync(tunnelExe)).toBe(true);
		expect(statSync(tunnelExe).size).toBeGreaterThan(1_000_000);
		const licenses = walkFiles(outDir).filter((file) => {
			if (statSync(file).size > 2_000_000) return false;
			const text = readFileSync(file, "utf8");
			return text.includes("Apache License") && text.includes("Version 2.0");
		});
		expect(licenses.some((file) => /licen[cs]e/i.test(file))).toBe(true);
	});

	it("The single executable starts a table on a clean CI runner with no Node installed", async () => {
		const dirs = cleanDirs(join(workDir, "start-table"));
		for (const command of ["node", "npm", "git"]) {
			const probe = spawnSync(command, ["--version"], {
				env: dirs.env,
				cwd: dirs.cwd,
				encoding: "utf8",
			});
			expect(probe.error, `${command} must not be reachable`).toBeDefined();
		}
		const child = spawn(
			hostExe,
			["--port", "0", "--name", "Clean Runner Table"],
			{ cwd: dirs.cwd, env: dirs.env, stdio: ["ignore", "pipe", "pipe"] },
		);
		const log = watch(child);
		let exitCode: number | null = null;
		try {
			const join = await log.waitFor(
				/Join link: (http:\/\/127\.0\.0\.1:(\d+))\/t\/([^\s]+)/,
			);
			const hostLink = await log.waitFor(
				/Host link: http:\/\/127\.0\.0\.1:\d+\/t\/[^?\s]+\?hostToken=([^\s]+)/,
			);
			const port = join[2];
			const tableId = join[3];
			const origin = `http://127.0.0.1:${port}`;
			const hostToken = hostLink[1];

			const page = await fetch(`${origin}/t/${tableId}`);
			expect(page.status).toBe(200);
			const html = await page.text();
			expect(html).toContain("Clean Runner Table");
			expect(html).toContain("/index.js");
			const clientJs = await fetch(`${origin}/index.js`);
			expect(clientJs.status).toBe(200);
			expect(clientJs.headers.get("content-type") ?? "").toMatch(/javascript/);
			const font = await fetch(`${origin}/fonts/inter-latin-wght-normal.woff2`);
			expect(font.status).toBe(200);
			const traversal = await fetch(`${origin}/..%2fpackage.json`);
			expect(traversal.status).toBe(403);
			const missing = await fetch(`${origin}/not-a-client-file.js`);
			expect(missing.status).toBe(404);

			const table = (await (await fetch(`${origin}/api/table`)).json()) as {
				name?: string;
				rooms?: string[];
			};
			expect(table.name).toBe("Clean Runner Table");
			expect(table.rooms).toContain("Tavern");

			const joined = await fetch(`${origin}/api/tables/${tableId}/join`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Runner Host",
					role: "storyteller",
					hostToken,
				}),
			});
			expect(joined.status).toBe(200);
			const session = (await joined.json()) as { token?: string };
			expect(typeof session.token).toBe("string");
			const charactersRes = await fetch(
				`${origin}/api/tables/${tableId}/characters`,
				{ headers: { Authorization: `Bearer ${session.token}` } },
			);
			expect(charactersRes.status).toBe(200);
			const { characters } = (await charactersRes.json()) as {
				characters?: Array<{ id?: string }>;
			};
			expect((characters ?? []).length).toBeGreaterThan(20);
			expect((characters ?? []).some((c) => c.id === "clairvoyant")).toBe(true);

			const dataRoot = appDataRoot(dirs);
			const sqlite = await waitForFile(() =>
				findFilesNamed(dataRoot, "table.sqlite"),
			);
			expect(sqlite.length).toBeGreaterThan(0);
			expect(findFilesNamed(dirs.cwd, "table.sqlite")).toEqual([]);
		} finally {
			exitCode = await stop(child);
		}
		expect(exitCode, `Host exit code. Output:\n${log.text}`).toBe(0);
	}, 60_000);

	it("The single executable stores table data in the platform app data folder", async () => {
		const dirs = cleanDirs(join(workDir, "app-data-folder"));
		const child = spawn(hostExe, ["--port", "0"], {
			cwd: dirs.cwd,
			env: dirs.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const log = watch(child);
		try {
			await log.waitFor(/Join link: http:\/\/127\.0\.0\.1:\d+\//);
			const sqlite = await waitForFile(() =>
				findFilesNamed(appDataRoot(dirs), "table.sqlite"),
			);
			expect(sqlite.length).toBeGreaterThan(0);
			expect(findFilesNamed(dirs.cwd, "table.sqlite")).toEqual([]);
		} finally {
			expect(await stop(child)).toBe(0);
		}
	}, 60_000);

	it.skipIf(process.platform === "win32")(
		"The single executable runs its bundled tunnel program",
		async () => {
			const dirs = cleanDirs(join(workDir, "bundled-tunnel"));
			const tunnelExe = join(outDir, "cloudflared");
			const downloaded = `${tunnelExe}.downloaded`;
			if (existsSync(tunnelExe) && !existsSync(downloaded)) {
				renameSync(tunnelExe, downloaded);
			}
			const marker = join(dirs.root, "cloudflared-args.txt");
			writeFileSync(
				tunnelExe,
				`#!/bin/sh
printf '%s\\n' "$@" > '${marker}'
printf 'INF |  https://fake-primary.trycloudflare.com  |\\n'
trap 'exit 0' TERM INT
while :; do /bin/sleep 1; done
`,
			);
			chmodSync(tunnelExe, 0o755);
			const fakeSsh = join(dirs.root, "fake-ssh");
			writeFileSync(
				fakeSsh,
				`#!/bin/sh
printf 'INF |  https://fake-backup.lhr.life  |\\n'
trap 'exit 0' TERM INT
while :; do /bin/sleep 1; done
`,
			);
			chmodSync(fakeSsh, 0o755);
			const child = spawn(
				hostExe,
				[
					"--port",
					"0",
					"--tunnel",
					"--localhost-run-bin",
					fakeSsh,
				],
				{ cwd: dirs.cwd, env: dirs.env, stdio: ["ignore", "pipe", "pipe"] },
			);
			const log = watch(child);
			try {
				await log.waitFor(/Tunnel: https:\/\/fake-primary\.trycloudflare\.com/);
				await log.waitFor(/Backup tunnel: https:\/\/fake-backup\.lhr\.life/);
				expect(existsSync(marker)).toBe(true);
				const args = readFileSync(marker, "utf8");
				expect(args).toContain("--url");
				expect(args).toMatch(/http:\/\/127\.0\.0\.1:\d+/);
			} finally {
				expect(await stop(child)).toBe(0);
			}
		},
		60_000,
	);
});
