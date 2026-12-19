import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const fakeTunnel = resolve(root, "tests/helpers/fake-tunnel.mjs");

const TURN_ENV_KEYS = [
	"TURN_URL",
	"TURN_URLS",
	"TURN_USERNAME",
	"TURN_CREDENTIAL",
	"TURN_KEY_ID",
	"TURN_KEY_API_TOKEN",
	"STUN_URLS",
	"DATA_DIR",
	"PORT",
];

type IceServer = {
	urls: string | string[];
	username?: string;
	credential?: string;
};

const tempDirs: string[] = [];

beforeAll(() => {
	execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
});

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "c1b-env-turn-"));
	tempDirs.push(dir);
	return dir;
}

function tempRepoRoot(): string {
	const dir = tempDir();
	mkdirSync(join(dir, "packages", "host"), { recursive: true });
	cpSync(resolve(root, "packages/host/dist"), join(dir, "packages/host/dist"), {
		recursive: true,
	});
	cpSync(resolve(root, "packs"), join(dir, "packs"), { recursive: true });
	symlinkSync(resolve(root, "node_modules"), join(dir, "node_modules"), "dir");
	return dir;
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const key of TURN_ENV_KEYS) delete env[key];
	return { ...env, ...extra };
}

function writeEnvFile(dir: string, contents: string): string {
	const path = join(dir, ".env");
	writeFileSync(path, contents);
	return path;
}

function urlsOf(servers: IceServer[]): string[] {
	return servers.flatMap((server) =>
		Array.isArray(server.urls) ? server.urls : [server.urls],
	);
}

function turnServersOf(servers: IceServer[]): IceServer[] {
	return servers.filter((server) =>
		urlsOf([server]).some((url) => /^turns?:/i.test(url)),
	);
}

function settingsLines(output: string): string[] {
	return output
		.split(/\r?\n/)
		.filter((line) => /settings file/i.test(line));
}

type StartedHost = {
	url: string;
	joinUrl: string;
	tableId: string;
	output: () => string;
	stop: () => Promise<number | null>;
};

async function startHostProcess(options: {
	args?: string[];
	nodeArgs?: string[];
	env?: NodeJS.ProcessEnv;
	cwd?: string;
	repoRoot?: string;
} = {}): Promise<StartedHost> {
	const cli = join(
		options.repoRoot ?? root,
		"packages/host/dist/cli.js",
	);
	const child: ChildProcess = spawn(
		process.execPath,
		[
			...(options.nodeArgs ?? []),
			cli,
			"--port",
			"0",
			...(options.args ?? []),
		],
		{
			cwd: options.cwd ?? root,
			env: options.env ?? cleanEnv(),
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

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

	const started = await new Promise<{
		url: string;
		joinUrl: string;
		tableId: string;
	}>((resolveStart, rejectStart) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectStart(
				new Error(
					`Host CLI timed out waiting for table links.\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		}, 10_000);

		child.on("error", (error) => {
			clearTimeout(timer);
			rejectStart(error);
		});

		const onExit = (code: number | null) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Host CLI exited before printing table links (code ${code}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		};
		child.on("exit", onExit);

		child.stdout?.on("data", () => {
			const baseMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const joinMatch = stdout.match(
				/Join link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			if (baseMatch && joinMatch) {
				clearTimeout(timer);
				child.off("exit", onExit);
				resolveStart({
					url: baseMatch[1],
					joinUrl: joinMatch[1],
					tableId: joinMatch[2],
				});
			}
		});
	});

	const stop = () =>
		new Promise<number | null>((resolveStop) => {
			if (child.exitCode !== null) {
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
			child.once("exit", (code) => {
				clearTimeout(timer);
				resolveStop(code);
			});
			child.kill("SIGTERM");
		});

	return {
		...started,
		output: () => `${stdout}${stderr}`,
		stop,
	};
}

function runHostToExit(
	args: string[],
	options: {
		env?: NodeJS.ProcessEnv;
		cwd?: string;
		timeoutMs?: number;
		repoRoot?: string;
	} = {},
): Promise<{ code: number | null; output: string }> {
	const timeoutMs = options.timeoutMs ?? 3_500;
	const cli = join(
		options.repoRoot ?? root,
		"packages/host/dist/cli.js",
	);
	return new Promise((resolveRun, rejectRun) => {
		const child: ChildProcess = spawn(process.execPath, [cli, ...args], {
			cwd: options.cwd ?? root,
			env: options.env ?? cleanEnv(),
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			output += chunk;
		});
		child.stderr?.on("data", (chunk: string) => {
			output += chunk;
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			rejectRun(error);
		});
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectRun(
				new Error(
					`Host did not exit within ${timeoutMs} ms.\noutput: ${output}`,
				),
			);
		}, timeoutMs);
		child.on("exit", (code) => {
			clearTimeout(timer);
			resolveRun({ code, output });
		});
	});
}

async function joinAndReadClientMessages(host: {
	url: string;
	tableId: string;
}): Promise<{
	messages: Record<string, unknown>[];
	commsWelcome: { iceServers?: IceServer[] };
}> {
	const response = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: "Turn Tester", role: "player" }),
	});
	if (!response.ok) {
		throw new Error(`Join failed with HTTP ${response.status}`);
	}
	const { token } = (await response.json()) as { token?: string };
	if (!token) throw new Error("Join response had no token");

	const messages: Record<string, unknown>[] = [];
	const ws = new WebSocket(
		`${host.url.replace(/^http/, "ws")}/api/tables/${encodeURIComponent(host.tableId)}/ws`,
	);
	await new Promise<void>((resolveReady, rejectReady) => {
		const timer = setTimeout(() => {
			ws.close();
			rejectReady(new Error("Timed out waiting for comms_welcome"));
		}, 5_000);
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ type: "auth", token }));
		});
		ws.addEventListener("message", (event) => {
			const raw = event.data;
			const text =
				typeof raw === "string"
					? raw
					: Buffer.from(raw as ArrayBuffer).toString("utf8");
			const message = JSON.parse(text) as Record<string, unknown>;
			messages.push(message);
			if (message.type === "comms_welcome") {
				clearTimeout(timer);
				resolveReady();
			}
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			rejectReady(new Error("WebSocket error while waiting for comms_welcome"));
		});
	});
	ws.close();
	const commsWelcome = messages.find(
		(message) => message.type === "comms_welcome",
	) as { iceServers?: IceServer[] };
	return { messages, commsWelcome };
}

function cloudflareMockPreload(options: {
	keyId: string;
	apiToken: string;
	username?: string;
	credential?: string;
}): string {
	const dir = tempDir();
	const preloadPath = join(dir, "mock-cloudflare.mjs");
	const username = options.username ?? "minted-user-1";
	const credential = options.credential ?? "minted-credential-1";
	writeFileSync(
		preloadPath,
		`const expectedKey = ${JSON.stringify(options.keyId)};
const expectedToken = ${JSON.stringify(options.apiToken)};
globalThis.fetch = async (input, init) => {
	const url =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.toString()
				: input.url;
	if (!url.includes("/turn/keys/" + expectedKey + "/credentials/generate")) {
		throw new Error("Unexpected fetch: " + url);
	}
	const headers = new Headers(init?.headers);
	if (headers.get("authorization") !== "Bearer " + expectedToken) {
		return new Response(JSON.stringify({ error: "bad auth" }), { status: 401 });
	}
	return new Response(
		JSON.stringify({
			iceServers: {
				urls: [
					"stun:stun.cloudflare.test:3478",
					"turn:turn.cloudflare.test:3478?transport=udp",
				],
				username: ${JSON.stringify(username)},
				credential: ${JSON.stringify(credential)},
			},
		}),
		{ status: 200, headers: { "content-type": "application/json" } },
	);
};
`,
	);
	return preloadPath;
}

describe("C1b .env loading", () => {
	it("loads .env from the repo root when present and prints which settings file it loaded without values", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const envPath = writeEnvFile(
			repo,
			[
				"TURN_URLS=turn:turn.file.example.test:3478",
				"TURN_USERNAME=file-turn-user",
				"TURN_CREDENTIAL=file-turn-pass-secret",
				"",
			].join("\n"),
		);
		const host = await startHostProcess({
			args: ["--turn"],
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toEqual(["turn:turn.file.example.test:3478"]);
			expect(turns[0]?.username).toBe("file-turn-user");
			expect(turns[0]?.credential).toBe("file-turn-pass-secret");
		} finally {
			await host.stop();
		}
		const output = host.output();
		const lines = settingsLines(output);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(envPath);
		expect(output).toMatch(/^TURN: own server$/m);
		expect(output).not.toContain("file-turn-pass-secret");
		expect(output).not.toContain("file-turn-user");
		expect(output).not.toContain("turn:turn.file.example.test");
	});

	it("loads the file given by --env-file when present", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const envDir = tempDir();
		const envPath = writeEnvFile(
			envDir,
			[
				"TURN_URLS=turn:turn.flagfile.example.test:3478",
				"TURN_USERNAME=flagfile-user",
				"TURN_CREDENTIAL=flagfile-pass",
				"",
			].join("\n"),
		);
		const host = await startHostProcess({
			args: ["--turn", "--env-file", envPath],
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toEqual(["turn:turn.flagfile.example.test:3478"]);
		} finally {
			await host.stop();
		}
		const lines = settingsLines(host.output());
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(envPath);
	});

	it("loads .env from the directory given by --env-file", async () => {
		const repo = tempRepoRoot();
		writeEnvFile(
			repo,
			[
				"TURN_URLS=turn:turn.repo.example.test:3478",
				"TURN_USERNAME=repo-user",
				"TURN_CREDENTIAL=repo-pass",
				"",
			].join("\n"),
		);
		const cwd = tempDir();
		const envDir = tempDir();
		const envPath = writeEnvFile(
			envDir,
			[
				"TURN_URLS=turn:turn.dirfile.example.test:3478",
				"TURN_USERNAME=dirfile-user",
				"TURN_CREDENTIAL=dirfile-pass",
				"",
			].join("\n"),
		);
		const host = await startHostProcess({
			// `--` stops Node's own --env-file option from intercepting the flag.
			args: ["--turn", "--", "--env-file", envDir],
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toEqual([
				"turn:turn.dirfile.example.test:3478",
			]);
			expect(turns[0]?.username).toBe("dirfile-user");
		} finally {
			await host.stop();
		}
		const lines = settingsLines(host.output());
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(envPath);
	});

	it("skips the settings file when it is absent and starts with TURN off", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const host = await startHostProcess({
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const servers = commsWelcome.iceServers ?? [];
			expect(urlsOf(servers).some((url) => /^stuns?:/i.test(url))).toBe(true);
			expect(turnServersOf(servers)).toHaveLength(0);
			expect(
				servers.every(
					(server) =>
						server.username === undefined && server.credential === undefined,
				),
			).toBe(true);
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(settingsLines(output)).toHaveLength(0);
		expect(output).toMatch(/^TURN: off$/m);
	});

	it("skips a missing --env-file path instead of loading the repo-root .env", async () => {
		const repo = tempRepoRoot();
		writeEnvFile(
			repo,
			[
				"TURN_URLS=turn:turn.repo.example.test:3478",
				"TURN_USERNAME=repo-user",
				"TURN_CREDENTIAL=repo-pass",
				"",
			].join("\n"),
		);
		const missing = join(tempDir(), "missing.env");
		const result = await runHostToExit(
			["--port", "0", "--turn", "--", "--env-file", missing],
			{ repoRoot: repo, env: cleanEnv() },
		);
		expect(result.code).not.toBe(0);
		expect(result.output).toMatch(/TURN_KEY_ID/);
		expect(result.output).not.toContain("turn:turn.repo.example.test");
	});

	it("lets shell variables win over values in the settings file", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		writeEnvFile(
			repo,
			[
				"TURN_URLS=turn:turn.file.example.test:3478",
				"TURN_USERNAME=file-turn-user",
				"TURN_CREDENTIAL=file-turn-pass-secret",
				"",
			].join("\n"),
		);
		const host = await startHostProcess({
			args: ["--turn"],
			cwd,
			repoRoot: repo,
			env: cleanEnv({
				TURN_URLS: "turn:turn.shell.example.test:3478",
				TURN_USERNAME: "shell-turn-user",
				TURN_CREDENTIAL: "shell-turn-pass-secret",
			}),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			const turnUrls = urlsOf(turns);
			expect(turnUrls).toContain("turn:turn.shell.example.test:3478");
			expect(turnUrls).not.toContain("turn:turn.file.example.test:3478");
			expect(turns[0]?.username).toBe("shell-turn-user");
			expect(turns[0]?.credential).toBe("shell-turn-pass-secret");
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(settingsLines(output)).toHaveLength(1);
		expect(output).toMatch(/^TURN: own server$/m);
		expect(output).not.toContain("file-turn-pass-secret");
		expect(output).not.toContain("shell-turn-pass-secret");
		expect(output).not.toContain("shell-turn-user");
		expect(output).not.toContain("turn:turn.shell.example.test");
	});
});

describe("C1b TURN opt-in", () => {
	it("gives clients STUN only when TURN keys are in .env but --turn is not passed", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const keyId = "cf-file-key-id";
		const apiToken = "cf-file-api-token-secret";
		writeEnvFile(
			repo,
			[
				`TURN_KEY_ID=${keyId}`,
				`TURN_KEY_API_TOKEN=${apiToken}`,
				"",
			].join("\n"),
		);
		const preload = cloudflareMockPreload({ keyId, apiToken });
		const host = await startHostProcess({
			cwd,
			repoRoot: repo,
			nodeArgs: ["--import", preload],
			env: cleanEnv(),
		});
		try {
			const { commsWelcome, messages } = await joinAndReadClientMessages(host);
			const servers = commsWelcome.iceServers ?? [];
			expect(urlsOf(servers).some((url) => /^stuns?:/i.test(url))).toBe(true);
			expect(turnServersOf(servers)).toHaveLength(0);
			expect(
				servers.every(
					(server) =>
						server.username === undefined && server.credential === undefined,
				),
			).toBe(true);
			const sent = JSON.stringify(messages);
			expect(sent).not.toContain(keyId);
			expect(sent).not.toContain(apiToken);
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(settingsLines(output)).toHaveLength(1);
		expect(output).toMatch(/^TURN: off$/m);
		expect(output).not.toContain(keyId);
		expect(output).not.toContain(apiToken);
	});

	it("exits with a message naming the variables to add when --turn has no settings", async () => {
		const repo = tempRepoRoot();
		const result = await runHostToExit(["--port", "0", "--turn"], {
			repoRoot: repo,
			env: cleanEnv(),
		});
		expect(result.code).not.toBe(0);
		expect(result.output).toMatch(/TURN_KEY_ID/);
		expect(result.output).toMatch(/TURN_KEY_API_TOKEN/);
		expect(result.output).toMatch(/TURN_URLS/);
		expect(result.output).toMatch(/TURN_USERNAME/);
		expect(result.output).toMatch(/TURN_CREDENTIAL/);
	});

	it("gives clients TURN servers with --turn and static settings, printing TURN: own server without values", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const host = await startHostProcess({
			args: ["--turn"],
			cwd,
			repoRoot: repo,
			env: cleanEnv({
				TURN_URLS: "turn:turn.example.test:3478?transport=udp",
				TURN_USERNAME: "turn-user-value",
				TURN_CREDENTIAL: "turn-pass-value",
			}),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toEqual([
				"turn:turn.example.test:3478?transport=udp",
			]);
			expect(turns[0]?.username).toBe("turn-user-value");
			expect(turns[0]?.credential).toBe("turn-pass-value");
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(output).toMatch(/^TURN: own server$/m);
		expect(output).not.toContain("turn-pass-value");
		expect(output).not.toContain("turn-user-value");
		expect(output).not.toContain("turn:turn.example.test");
	});

	it("treats --turn-url, --turn-user and --turn-pass as --turn", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const host = await startHostProcess({
			args: [
				"--turn-url",
				"turn:turn.flag.example.test:3478",
				"--turn-user",
				"flag-turn-user",
				"--turn-pass",
				"flag-turn-pass-value",
			],
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toEqual(["turn:turn.flag.example.test:3478"]);
			expect(turns[0]?.username).toBe("flag-turn-user");
			expect(turns[0]?.credential).toBe("flag-turn-pass-value");
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(output).toMatch(/^TURN: own server$/m);
		expect(output).not.toContain("flag-turn-pass-value");
		expect(output).not.toContain("flag-turn-user");
	});

	it("gives clients minted TURN servers with --turn and a Cloudflare key, without exposing the key or token", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		const keyId = "cf-cli-key-id";
		const apiToken = "cf-cli-api-token-secret";
		const preload = cloudflareMockPreload({ keyId, apiToken });
		const host = await startHostProcess({
			args: ["--turn"],
			cwd,
			repoRoot: repo,
			nodeArgs: ["--import", preload],
			env: cleanEnv({
				TURN_KEY_ID: keyId,
				TURN_KEY_API_TOKEN: apiToken,
			}),
		});
		try {
			const { commsWelcome, messages } = await joinAndReadClientMessages(host);
			const turns = turnServersOf(commsWelcome.iceServers ?? []);
			expect(urlsOf(turns)).toContain(
				"turn:turn.cloudflare.test:3478?transport=udp",
			);
			expect(turns[0]?.username).toBe("minted-user-1");
			expect(turns[0]?.credential).toBe("minted-credential-1");
			const sent = JSON.stringify(messages);
			expect(sent).not.toContain(keyId);
			expect(sent).not.toContain(apiToken);
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(output).toMatch(/^TURN: Cloudflare key$/m);
		expect(output).not.toContain(keyId);
		expect(output).not.toContain(apiToken);
		expect(output).not.toContain("minted-credential-1");
	});

	it("keeps TURN off with --tunnel when --turn is not passed, even with TURN settings present", async () => {
		const repo = tempRepoRoot();
		const cwd = tempDir();
		writeEnvFile(
			repo,
			[
				"TURN_URLS=turn:turn.tunnel.example.test:3478",
				"TURN_USERNAME=tunnel-turn-user",
				"TURN_CREDENTIAL=tunnel-turn-pass-secret",
				"",
			].join("\n"),
		);
		const host = await startHostProcess({
			args: [
				"--tunnel",
				"--tunnel-bin",
				fakeTunnel,
				"--localhost-run-bin",
				fakeTunnel,
			],
			cwd,
			repoRoot: repo,
			env: cleanEnv(),
		});
		try {
			const { commsWelcome } = await joinAndReadClientMessages(host);
			const servers = commsWelcome.iceServers ?? [];
			expect(turnServersOf(servers)).toHaveLength(0);
			expect(
				servers.every(
					(server) =>
						server.username === undefined && server.credential === undefined,
				),
			).toBe(true);
		} finally {
			await host.stop();
		}
		const output = host.output();
		expect(output).toMatch(/^TURN: off$/m);
		expect(output).not.toContain("tunnel-turn-pass-secret");
	});
});
