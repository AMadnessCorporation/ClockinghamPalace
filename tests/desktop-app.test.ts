import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCommand, waitUntil } from "./helpers/desktop-host.js";

const root = resolve(import.meta.dirname, "..");
const enabled = process.env.DESKTOP_APP_TEST === "1";
const srcTauri = resolve(root, "desktop/src-tauri");
const uiDir = resolve(root, "desktop/ui");

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
const appBinary = join(srcTauri, "target", "debug", exe("clockingham-desktop"));

function cargoEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	const bin = join(homedir(), ".cargo", "bin");
	if (existsSync(bin)) {
		env.PATH = `${bin}${delimiter}${env.PATH ?? ""}`;
	}
	return env;
}

function cargo(): string {
	return process.env.CARGO ?? "cargo";
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

type LaunchInfo = {
	tableName: string;
	joinUrl: string | null;
	storytellerUrl: string | null;
	tunnel: { primary: string | null; backup: string | null };
};

type ProbeState = {
	hostPid: number;
	hostUrl: string;
	launch: LaunchInfo;
	closeAction: string;
};

type Probe = {
	child: ChildProcess;
	state: ProbeState;
	primaryPid: number;
	backupPid: number;
	nextJson: (timeoutMs?: number) => Promise<Record<string, unknown>>;
	output: () => string;
};

function delay(ms: number): Promise<void> {
	return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function readPid(path: string): Promise<number> {
	let value = Number.NaN;
	await waitUntil(
		() => {
			if (!existsSync(path)) return false;
			const parsed = Number(readFileSync(path, "utf8").trim());
			if (!Number.isInteger(parsed) || parsed <= 0) return false;
			value = parsed;
			return true;
		},
		5_000,
		`pid file ${path}`,
	);
	return value;
}

async function startProbe(base: string, name?: string): Promise<Probe> {
	const home = join(base, "home");
	const xdg = join(base, "xdg");
	const appdata = join(base, "appdata");
	const tunnelDir = join(base, "tunnels");
	for (const dir of [home, xdg, appdata, tunnelDir]) {
		mkdirSync(dir, { recursive: true });
	}
	const env = cargoEnv();
	for (const key of [
		"PORT",
		"DATA_DIR",
		"CLOUDFLARED_BIN",
		"LOCALHOST_RUN_BIN",
		"TURN_URLS",
		"TURN_USERNAME",
		"TURN_CREDENTIAL",
		"TURN_KEY_ID",
		"TURN_KEY_API_TOKEN",
		"CLOCKINGHAM_EXIT_ON_STDIN_CLOSE",
		"FAKE_TUNNEL_PID_DIR",
	]) {
		delete env[key];
	}
	env.HOME = home;
	env.USERPROFILE = home;
	env.XDG_DATA_HOME = xdg;
	env.APPDATA = appdata;
	env.LOCALAPPDATA = appdata;
	env.CLOUDFLARED_BIN = appBinary;
	env.LOCALHOST_RUN_BIN = appBinary;
	env.CLOCKINGHAM_FAKE_TUNNEL_DIR = tunnelDir;

	const child = spawn(
		appBinary,
		name === undefined ? ["--probe"] : ["--probe", "--probe-name", name],
		{
			cwd: base,
			env,
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	let out = "";
	let err = "";
	let pending = "";
	const queue: Array<Record<string, unknown>> = [];
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		out += chunk;
		pending += chunk;
		let index = pending.indexOf("\n");
		while (index >= 0) {
			const line = pending.slice(0, index).trim();
			pending = pending.slice(index + 1);
			if (line.startsWith("{")) {
				try {
					queue.push(JSON.parse(line) as Record<string, unknown>);
				} catch {
					// Not a protocol line.
				}
			}
			index = pending.indexOf("\n");
		}
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		err += chunk;
	});
	const nextJson = async (timeoutMs = 30_000) => {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const item = queue.shift();
			if (item) return item;
			if (child.exitCode !== null || child.signalCode !== null) {
				throw new Error(
					`Probe exited (${child.exitCode ?? child.signalCode}) before its next message.\nstdout:\n${out}\nstderr:\n${err}`,
				);
			}
			if (Date.now() > deadline) {
				throw new Error(
					`Timed out waiting for the probe.\nstdout:\n${out}\nstderr:\n${err}`,
				);
			}
			await delay(25);
		}
	};
	const state = (await nextJson(60_000)) as unknown as ProbeState;
	const primaryPid = await readPid(join(tunnelDir, "primary.pid"));
	const backupPid = await readPid(join(tunnelDir, "backup.pid"));
	return {
		child,
		state,
		primaryPid,
		backupPid,
		nextJson,
		output: () => `stdout:\n${out}\nstderr:\n${err}`,
	};
}

async function stopProbe(probe: Probe): Promise<{
	message: Record<string, unknown>;
	exitCode: number | null | "timeout";
}> {
	probe.child.stdin?.write("stop\n");
	const message = await probe.nextJson(15_000);
	const exitPromise = new Promise<number | null>((resolveExit) => {
		if (probe.child.exitCode !== null) {
			resolveExit(probe.child.exitCode);
			return;
		}
		probe.child.once("exit", (code) => resolveExit(code));
	});
	const exitCode = await Promise.race([
		exitPromise,
		delay(10_000).then(() => "timeout" as const),
	]);
	return { message, exitCode };
}

async function waitDead(pids: number[], timeoutMs = 8_000): Promise<void> {
	await waitUntil(
		() => pids.every((pid) => !alive(pid)),
		timeoutMs,
		`processes ${pids.join(", ")} to exit`,
	);
}

const workDirs: string[] = [];

afterAll(() => {
	for (const dir of workDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe.skipIf(!enabled)("desktop app sidecar and launch window", () => {
	beforeAll(async () => {
		await runCommand("npm run build", [], {
			cwd: root,
			env: cargoEnv(),
			shell: true,
		});
		await runCommand(
			process.execPath,
			[join(root, "scripts/desktop/prepare.mjs")],
			{ cwd: root, env: cargoEnv() },
		);
		await runCommand(
			cargo(),
			["build", "--manifest-path", join(srcTauri, "Cargo.toml")],
			{ cwd: srcTauri, env: cargoEnv() },
		);
		expect(existsSync(appBinary), `app binary at ${appBinary}`).toBe(true);
	}, 1_500_000);

	it("configures a Tauri 2 app whose launch window is plain local markup", () => {
		const cargoToml = readFileSync(join(srcTauri, "Cargo.toml"), "utf8");
		expect(cargoToml).toMatch(/tauri\s*=\s*\{\s*version\s*=\s*"2/);
		const config = JSON.parse(
			readFileSync(join(srcTauri, "tauri.conf.json"), "utf8"),
		) as {
			build?: { frontendDist?: string; devUrl?: string };
			app?: {
				withGlobalTauri?: boolean;
				windows?: Array<{ title?: string; width?: number; height?: number }>;
			};
			bundle?: { externalBin?: string[] };
		};
		expect(config.build?.devUrl).toBeUndefined();
		const frontendDist = resolve(
			srcTauri,
			config.build?.frontendDist ?? "missing",
		);
		expect(existsSync(join(frontendDist, "index.html"))).toBe(true);
		expect(config.app?.withGlobalTauri).toBe(true);
		expect(config.app?.windows?.length ?? 0).toBeGreaterThan(0);
		expect(config.app?.windows?.[0]?.title).toBeTruthy();
		expect(config.bundle?.externalBin).toEqual(
			expect.arrayContaining([
				"binaries/clockingham-palace",
				"binaries/cloudflared",
			]),
		);
		const html = readFileSync(join(uiDir, "index.html"), "utf8");
		expect(html).not.toMatch(/<img\b/i);
		expect(html).not.toMatch(/(?:src|href)=["']https?:\/\//i);
		const css = readFileSync(join(uiDir, "style.css"), "utf8");
		expect(css).not.toMatch(/url\s*\(/i);
	});

	it("closing the window while a table is running asks first, and quitting stops the sidecar", () => {
		const dir = join(srcTauri, "src");
		const rust = readdirSync(dir)
			.filter((name) => name.endsWith(".rs"))
			.map((name) => readFileSync(join(dir, name), "utf8"))
			.join("\n");
		expect(rust).toContain("WindowEvent::CloseRequested");
		expect(rust).toMatch(/prevent_close\s*\(/);
		expect(rust).toContain('"close-requested"');
		expect(rust).toContain("RunEvent::Exit");
		expect(rust).toContain("get_table_name");
		expect(rust).toContain("set_table_name");
	});

	it("starts a table, reads the window's information from the host over 127.0.0.1, and stops cleanly", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-desktop-app-stop-"));
		workDirs.push(dir);
		const probe = await startProbe(dir);
		try {
			const { state } = probe;
			expect(state.closeAction).toBe("ask");
			expect(state.hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
			const directResponse = await fetch(`${state.hostUrl}/api/launch`);
			expect(directResponse.status).toBe(200);
			const direct = (await directResponse.json()) as LaunchInfo;
			const table = (await (
				await fetch(`${state.hostUrl}/api/table`)
			).json()) as { name?: string; tableId?: string };

			expect(state.launch).toEqual(direct);
			expect(state.launch.tableName).toBe(table.name);
			expect(state.launch.tableName).toBeTruthy();
			const primary = state.launch.tunnel.primary;
			const backup = state.launch.tunnel.backup;
			expect(primary).toBeTruthy();
			expect(backup).toBeTruthy();
			expect(state.launch.joinUrl).toBe(`${primary}/t/${table.tableId}`);
			expect(state.launch.storytellerUrl).toMatch(
				new RegExp(`^${primary}/t/${table.tableId}\\?hostToken=.+`),
			);

			const storytellerUrl = new URL(state.launch.storytellerUrl ?? "");
			expect(storytellerUrl.searchParams.get("hostToken")).toBeTruthy();
			const joined = await fetch(
				`${state.hostUrl}/api/tables/${table.tableId}/join`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name: "Launch Storyteller",
						role: "storyteller",
						hostToken: storytellerUrl.searchParams.get("hostToken"),
					}),
				},
			);
			expect(joined.status).toBe(200);

			expect(alive(state.hostPid)).toBe(true);
			expect(alive(probe.primaryPid)).toBe(true);
			expect(alive(probe.backupPid)).toBe(true);

			const stopped = await stopProbe(probe);
			expect(stopped.message.stopped).toBe(true);
			expect(stopped.message.closeAction).toBe("allow");
			expect(stopped.exitCode, probe.output()).toBe(0);
			await waitDead([state.hostPid, probe.primaryPid, probe.backupPid]);
		} finally {
			if (probe.child.exitCode === null) probe.child.kill("SIGKILL");
		}
	}, 120_000);

	it("starts the host with the table name given to the window, and keeps the default name when none is given", async () => {
		const namedDir = mkdtempSync(join(tmpdir(), "cp-desktop-app-name-"));
		workDirs.push(namedDir);
		const named = await startProbe(namedDir, "Friday Table");
		try {
			expect(named.state.launch.tableName).toBe("Friday Table");
		} finally {
			await stopProbe(named);
			if (named.child.exitCode === null) named.child.kill("SIGKILL");
		}

		const plainDir = mkdtempSync(join(tmpdir(), "cp-desktop-app-default-"));
		workDirs.push(plainDir);
		const plain = await startProbe(plainDir);
		try {
			expect(plain.state.launch.tableName).toBe("Clockingham Palace");
		} finally {
			await stopProbe(plain);
			if (plain.child.exitCode === null) plain.child.kill("SIGKILL");
		}
	}, 120_000);

	it("imports script files through the launcher while the table runs, and the running host lists the script", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-desktop-app-scripts-"));
		workDirs.push(dir);
		// Invented characters: the script file holds ids only.
		const characters = [
			{ id: "reed_cutter", name: "Reed Cutter", team: "townsfolk", ability: "Each day, you learn a number." },
			{ id: "pond_diver", name: "Pond Diver", team: "outsider", ability: "You cannot be nominated until you have spoken." },
		].map((character) => ({
			...character,
			reminders: [],
			remindersGlobal: [],
			setup: false,
			special: [],
			jinxes: [],
		}));
		const paths = [
			join(dir, "script.json"),
			join(dir, "characters.json"),
		];
		writeFileSync(
			paths[0] ?? "",
			JSON.stringify([
				{ id: "_meta", name: "Still Water", author: "Mira Ostro" },
				"reed_cutter",
				"pond_diver",
			]),
		);
		writeFileSync(paths[1] ?? "", JSON.stringify(characters));

		const probe = await startProbe(dir);
		try {
			probe.child.stdin?.write(`${JSON.stringify({ ops: [{ op: "import", paths }] })}\n`);
			const answer = (await probe.nextJson(60_000)).library as {
				ok?: { status: string };
				error?: string;
			};
			expect(answer.error, probe.output()).toBeUndefined();
			expect(answer.ok, probe.output()).toMatchObject({ status: "imported" });
			// The import went to the running host, so its next script list has it.
			const list = (await (await fetch(`${probe.state.hostUrl}/api/library`)).json()) as {
				scripts: Array<{ name: string | null; builtin: boolean }>;
			};
			expect(list.scripts).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ name: "Still Water", builtin: false }),
				]),
			);
			const stopped = await stopProbe(probe);
			expect(stopped.exitCode, probe.output()).toBe(0);
			await waitDead([probe.state.hostPid, probe.primaryPid, probe.backupPid]);
		} finally {
			if (probe.child.exitCode === null) probe.child.kill("SIGKILL");
		}
	}, 120_000);

	it("leaves no host or tunnel process behind when the window process is killed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cp-desktop-app-kill-"));
		workDirs.push(dir);
		const probe = await startProbe(dir);
		try {
			const { state } = probe;
			expect(alive(state.hostPid)).toBe(true);
			expect(alive(probe.primaryPid)).toBe(true);
			expect(alive(probe.backupPid)).toBe(true);
			const exited = new Promise<void>((resolveExit) => {
				if (probe.child.exitCode !== null || probe.child.signalCode !== null) {
					resolveExit();
					return;
				}
				probe.child.once("exit", () => resolveExit());
			});
			if (process.platform === "win32") probe.child.kill();
			else probe.child.kill("SIGKILL");
			await Promise.race([
				exited,
				delay(10_000).then(() => {
					throw new Error("Probe did not exit after being killed");
				}),
			]);
			await waitDead([state.hostPid, probe.primaryPid, probe.backupPid]);
		} finally {
			if (probe.child.exitCode === null) probe.child.kill("SIGKILL");
		}
	}, 120_000);
});
