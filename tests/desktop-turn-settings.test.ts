import { type ChildProcess, spawn } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCommand } from "./helpers/desktop-host.js";

const root = resolve(import.meta.dirname, "..");
const srcTauri = resolve(root, "desktop/src-tauri");
const uiDir = resolve(root, "desktop/ui");
const enabled = process.env.DESKTOP_APP_TEST === "1";

const KEY_ID = "turn-key-id-part3-do-not-leak-7f3a9c";
const API_TOKEN = "turn-api-token-part3-do-not-leak-2b8e4d";
const TURN_ENV_KEYS = [
	"TURN_KEY_ID",
	"TURN_KEY_API_TOKEN",
	"TURN_URLS",
	"TURN_USERNAME",
	"TURN_CREDENTIAL",
	"TURN_URL",
];

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
const appBinary = join(srcTauri, "target", "debug", exe("clockingham-desktop"));
const hostBinary = join(srcTauri, "target", "debug", exe("clockingham-palace"));

function cargoEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	const bin = join(homedir(), ".cargo", "bin");
	if (existsSync(bin)) env.PATH = `${bin}${delimiter}${env.PATH ?? ""}`;
	return env;
}

function cargo(): string {
	return process.env.CARGO ?? "cargo";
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

function expectNoSecretInDirs(dirs: string[], secrets: string[]): string[] {
	const files = dirs.flatMap(walkFiles);
	for (const file of files) {
		const bytes = readFileSync(file);
		for (const secret of secrets) {
			expect(
				bytes.includes(Buffer.from(secret)),
				`secret found in plain text in ${file}`,
			).toBe(false);
		}
	}
	return files;
}

describe("desktop app TURN settings configuration", () => {
	it("registers a Tauri keyring plugin for the TURN settings commands", () => {
		const cargoToml = readFileSync(join(srcTauri, "Cargo.toml"), "utf8");
		expect(cargoToml).toMatch(/tauri-plugin-keyring/);
		const rust = walkFiles(join(srcTauri, "src"))
			.filter((file) => file.endsWith(".rs"))
			.map((file) => readFileSync(file, "utf8"))
			.join("\n");
		expect(rust).toMatch(/tauri_plugin_keyring/);
		expect(rust).toContain("get_turn_settings");
		expect(rust).toContain("save_turn_settings");
	});

	it("has the Use TURN switch and key fields without browser storage", () => {
		const html = readFileSync(join(uiDir, "index.html"), "utf8");
		expect(html).toContain("Use TURN");
		expect(html).toContain('data-testid="turn-key-id"');
		expect(html).toContain('data-testid="turn-api-token"');
		const uiFiles = walkFiles(uiDir);
		const ui = uiFiles
			.map((file) => readFileSync(file, "utf8"))
			.join("\n");
		expect(ui).toContain("get_turn_settings");
		expect(ui).toContain("save_turn_settings");
		expect(ui).not.toMatch(/localStorage|sessionStorage|indexedDB/);
	});
});

type TurnSettingsInput = {
	enabled: boolean;
	keyId: string;
	apiToken: string;
};

type HostRecord = {
	args: string[];
	env: Record<string, string | null>;
};

type TurnProbe = {
	base: string;
	dirs: { home: string; xdg: string; appdata: string };
	json: { log: string; exitCode: number | null; error?: string };
	output: string;
	host: () => HostRecord;
};

const tempDirs: string[] = [];

afterAll(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

async function runTurnProbe(options: {
	settings?: TurnSettingsInput;
	realHost?: boolean;
	extraEnv?: Record<string, string>;
	timeoutMs?: number;
	memory?: boolean;
	keyringService?: string;
}): Promise<TurnProbe> {
	const base = mkdtempSync(join(tmpdir(), "cp-turn-settings-"));
	tempDirs.push(base);
	const dirs = {
		home: join(base, "home"),
		xdg: join(base, "xdg"),
		appdata: join(base, "appdata"),
		tunnels: join(base, "tunnels"),
		bin: join(base, "bin"),
	};
	for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });

	const appCopy = join(dirs.bin, exe("clockingham-desktop"));
	copyFileSync(appBinary, appCopy);
	if (process.platform !== "win32") chmodSync(appCopy, 0o755);
	const hostCopy = join(dirs.bin, exe("clockingham-palace"));
	if (options.realHost) {
		const source = existsSync(hostBinary)
			? hostBinary
			: join(root, "dist", "desktop", exe("clockingham-palace"));
		copyFileSync(source, hostCopy);
	} else {
		copyFileSync(appBinary, hostCopy);
	}
	if (process.platform !== "win32") chmodSync(hostCopy, 0o755);

	const env = cargoEnv();
	for (const key of [
		"PORT",
		"DATA_DIR",
		"NODE_OPTIONS",
		"CLOUDFLARED_BIN",
		"LOCALHOST_RUN_BIN",
		"TURN_URL",
		"TURN_URLS",
		"TURN_USERNAME",
		"TURN_CREDENTIAL",
		"TURN_KEY_ID",
		"TURN_KEY_API_TOKEN",
		"CLOCKINGHAM_EXIT_ON_STDIN_CLOSE",
		"CLOCKINGHAM_FAKE_TUNNEL_DIR",
		"CLOCKINGHAM_FAKE_HOST_OUT",
		"CLOCKINGHAM_FAKE_HOST_EXIT",
		"CLOCKINGHAM_TURN_PROBE_SETTINGS",
		"CLOCKINGHAM_KEYRING_MEMORY",
		"CLOCKINGHAM_KEYRING_SERVICE",
	]) {
		delete env[key];
	}
	env.HOME = dirs.home;
	env.USERPROFILE = dirs.home;
	env.XDG_DATA_HOME = dirs.xdg;
	env.APPDATA = dirs.appdata;
	env.LOCALAPPDATA = dirs.appdata;
	if (options.memory === false) {
		expect(options.keyringService).toBeTruthy();
		env.CLOCKINGHAM_KEYRING_SERVICE = options.keyringService;
	} else {
		env.CLOCKINGHAM_KEYRING_MEMORY = "1";
	}
	const hostRecordPath = join(base, "host-env.json");
	if (options.realHost) {
		env.CLOUDFLARED_BIN = appCopy;
		env.LOCALHOST_RUN_BIN = appCopy;
		env.CLOCKINGHAM_FAKE_TUNNEL_DIR = dirs.tunnels;
	} else {
		env.CLOCKINGHAM_FAKE_HOST_OUT = hostRecordPath;
	}
	if (options.settings) {
		env.CLOCKINGHAM_TURN_PROBE_SETTINGS = JSON.stringify(options.settings);
	}
	Object.assign(env, options.extraEnv ?? {});

	const child: ChildProcess = spawn(appCopy, ["--turn-probe"], {
		cwd: base,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const exitCode = await new Promise<number | null>((resolveExit) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
		}, options.timeoutMs ?? 40_000);
		child.once("exit", (code) => {
			clearTimeout(timer);
			resolveExit(code);
		});
	});
	const output = `stdout:\n${stdout}\nstderr:\n${stderr}`;
	const line = stdout
		.split(/\r?\n/)
		.map((entry) => entry.trim())
		.filter((entry) => entry.startsWith("{"))
		.at(-1);
	expect(line, `turn probe produced no JSON. ${output}`).toBeDefined();
	const json = JSON.parse(line ?? "{}") as TurnProbe["json"];
	expect(exitCode, `turn probe exit code. ${output}`).toBe(0);
	const host = (): HostRecord => {
		expect(
			existsSync(hostRecordPath),
			`fake host did not record its environment. ${output}`,
		).toBe(true);
		return JSON.parse(readFileSync(hostRecordPath, "utf8")) as HostRecord;
	};
	return { base, dirs, json, output, host };
}

describe.skipIf(!enabled)("desktop app TURN settings", () => {
	beforeAll(async () => {
		if (!enabled) return;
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

	it("passes the TURN environment to the host when the switch is on and keeps logs and data clean", async () => {
		const probe = await runTurnProbe({
			settings: { enabled: true, keyId: KEY_ID, apiToken: API_TOKEN },
			extraEnv: {
				TURN_URLS: "turn:parent-env.example.test:3478",
				TURN_USERNAME: "parent-user",
				TURN_CREDENTIAL: "parent-pass",
			},
		});
		expect(probe.json.error).toBeUndefined();
		const host = probe.host();
		expect(host.args).toContain("--turn");
		expect(host.env.TURN_KEY_ID).toBe(KEY_ID);
		expect(host.env.TURN_KEY_API_TOKEN).toBe(API_TOKEN);
		for (const key of [
			"TURN_URLS",
			"TURN_USERNAME",
			"TURN_CREDENTIAL",
			"TURN_URL",
		]) {
			expect(host.env[key], `${key} should be cleared`).toBeNull();
		}
		expect(probe.json.log).toContain("TURN: Cloudflare key");
		expect(probe.json.log).toContain("leak TURN_KEY_ID=");
		expect(probe.json.log).not.toContain(KEY_ID);
		expect(probe.json.log).not.toContain(API_TOKEN);
		expect(probe.output).not.toContain(KEY_ID);
		expect(probe.output).not.toContain(API_TOKEN);
		expectNoSecretInDirs(
			[probe.dirs.home, probe.dirs.xdg, probe.dirs.appdata],
			[KEY_ID, API_TOKEN],
		);
	}, 90_000);

	it("passes no TURN variables or flag when the switch is off", async () => {
		const probe = await runTurnProbe({
			settings: { enabled: false, keyId: KEY_ID, apiToken: API_TOKEN },
			extraEnv: {
				TURN_KEY_ID: KEY_ID,
				TURN_KEY_API_TOKEN: API_TOKEN,
				TURN_URLS: "turn:parent-env.example.test:3478",
				TURN_USERNAME: "parent-user",
				TURN_CREDENTIAL: "parent-pass",
			},
		});
		expect(probe.json.error).toBeUndefined();
		const host = probe.host();
		expect(host.args).not.toContain("--turn");
		for (const key of TURN_ENV_KEYS) {
			expect(host.env[key], `${key} must not be passed`).toBeNull();
		}
		expect(probe.json.log).toContain("TURN: off");
		expect(probe.json.log).not.toContain(KEY_ID);
		expect(probe.json.log).not.toContain(API_TOKEN);
		expect(probe.output).not.toContain(KEY_ID);
		expect(probe.output).not.toContain(API_TOKEN);
		expectNoSecretInDirs(
			[probe.dirs.home, probe.dirs.xdg, probe.dirs.appdata],
			[KEY_ID, API_TOKEN],
		);
	}, 90_000);

	it("starts a real host with TURN on and writes no plaintext TURN settings in its data folder or log", async () => {
		const probe = await runTurnProbe({
			realHost: true,
			settings: { enabled: true, keyId: KEY_ID, apiToken: API_TOKEN },
		});
		expect(probe.json.error).toBeUndefined();
		expect(probe.json.exitCode).toBe(0);
		expect(probe.json.log).toContain("TURN: Cloudflare key");
		expect(probe.json.log).toContain("Join link:");
		expect(probe.json.log).not.toContain(KEY_ID);
		expect(probe.json.log).not.toContain(API_TOKEN);
		expect(probe.output).not.toContain(KEY_ID);
		expect(probe.output).not.toContain(API_TOKEN);
		const files = expectNoSecretInDirs(
			[probe.dirs.home, probe.dirs.xdg, probe.dirs.appdata],
			[KEY_ID, API_TOKEN],
		);
		expect(
			files.some((file) => file.endsWith("table.sqlite")),
			"host should have written table.sqlite in the app data folder",
		).toBe(true);
	}, 90_000);

	it.skipIf(process.platform === "linux")(
		"saves TURN settings in the OS keychain and deletes the test entries afterwards",
		async () => {
			const rust = walkFiles(join(srcTauri, "src"))
				.filter((file) => file.endsWith(".rs"))
				.map((file) => readFileSync(file, "utf8"))
				.join("\n");
			expect(rust).toContain("CLOCKINGHAM_KEYRING_SERVICE");
			const service = `com.clockingham.palace.test.${process.pid}.${Date.now()}`;
			const probe = await runTurnProbe({
				settings: { enabled: true, keyId: KEY_ID, apiToken: API_TOKEN },
				memory: false,
				keyringService: service,
			});
			expect(probe.json.error).toBeUndefined();
			const host = probe.host();
			expect(host.args).toContain("--turn");
			expect(host.env.TURN_KEY_ID).toBe(KEY_ID);
			expect(host.env.TURN_KEY_API_TOKEN).toBe(API_TOKEN);
			expect(probe.json.log).toContain("TURN: Cloudflare key");
			expect(probe.json.log).not.toContain(KEY_ID);
			expect(probe.json.log).not.toContain(API_TOKEN);
			expect(probe.output).not.toContain(KEY_ID);
			expect(probe.output).not.toContain(API_TOKEN);
			expectNoSecretInDirs(
				[probe.dirs.home, probe.dirs.xdg, probe.dirs.appdata],
				[KEY_ID, API_TOKEN],
			);

			const second = await runTurnProbe({
				memory: false,
				keyringService: service,
			});
			expect(second.json.error).toBeUndefined();
			const secondHost = second.host();
			expect(secondHost.args).not.toContain("--turn");
			for (const key of TURN_ENV_KEYS) {
				expect(secondHost.env[key], `${key} must be cleared`).toBeNull();
			}
			expect(second.json.log).toContain("TURN: off");
		},
		90_000,
	);

	it("starts a real host with the switch off and no key at all", async () => {
		const probe = await runTurnProbe({ realHost: true });
		expect(probe.json.error).toBeUndefined();
		expect(probe.json.exitCode).toBe(0);
		expect(probe.json.log).toContain("TURN: off");
		expect(probe.json.log).toContain("Join link:");
		expect(probe.json.log).not.toContain(KEY_ID);
		expect(probe.json.log).not.toContain(API_TOKEN);
		expect(probe.output).not.toContain(KEY_ID);
		expect(probe.output).not.toContain(API_TOKEN);
		const files = expectNoSecretInDirs(
			[probe.dirs.home, probe.dirs.xdg, probe.dirs.appdata],
			[KEY_ID, API_TOKEN],
		);
		expect(files.some((file) => file.endsWith("table.sqlite"))).toBe(true);
	}, 90_000);

	it("logs the host exit code in the host log when the host exits before the table starts", async () => {
		const probe = await runTurnProbe({
			extraEnv: { CLOCKINGHAM_FAKE_HOST_EXIT: "42" },
		});
		expect(probe.json.log).toMatch(/Host exited \(code 42\)/);
	}, 90_000);

	it.skipIf(process.platform === "win32")(
		"logs the host signal in the host log when a signal stops the host before the table starts",
		async () => {
			const probe = await runTurnProbe({
				extraEnv: { CLOCKINGHAM_FAKE_HOST_EXIT: "signal:5" },
			});
			expect(probe.json.log).toMatch(/Host exited \(signal 5\)/);
		},
		90_000,
	);
});
