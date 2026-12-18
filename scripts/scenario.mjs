#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
let scenarioArg = null;
let port = null;
let noOpen = false;

for (let i = 0; i < argv.length; i += 1) {
	const arg = argv[i];
	if (arg === "--no-open") {
		noOpen = true;
		continue;
	}
	if (arg === "--port") {
		port = argv[i + 1];
		i += 1;
		if (!port) {
			console.error("Missing value after --port");
			process.exit(1);
		}
		continue;
	}
	if (arg.startsWith("--port=")) {
		port = arg.slice("--port=".length);
		continue;
	}
	if (arg === "--") continue;
	if (arg.startsWith("--")) {
		console.error(`Unknown option: ${arg}`);
		process.exit(1);
	}
	if (scenarioArg === null) scenarioArg = arg;
}

if (!scenarioArg) {
	console.error(
		"Usage: npm run scenario <name-or-file> [--port <port>] [--no-open]",
	);
	process.exit(1);
}

function isFile(path) {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function resolveScenario(arg) {
	const direct = resolve(process.cwd(), arg);
	if (isFile(direct)) return direct;
	if (!arg.includes("/") && !arg.includes("\\")) {
		const named = resolve(
			root,
			"scenarios",
			arg.endsWith(".json") ? arg : `${arg}.json`,
		);
		if (isFile(named)) return named;
	}
	return null;
}

const scenarioPath = resolveScenario(scenarioArg);
if (!scenarioPath) {
	console.error(`Scenario not found: ${scenarioArg}`);
	process.exit(1);
}

const hostCli = resolve(root, "packages/host/dist/cli.js");
const engineBuilt = resolve(root, "packages/engine/dist/index.js");
const clientBuilt = resolve(root, "packages/client/dist/index.html");
if (
	!existsSync(hostCli) ||
	!existsSync(engineBuilt) ||
	!existsSync(clientBuilt)
) {
	execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
}

const hostArgs = [hostCli];
if (port !== null) hostArgs.push("--port", String(port));
hostArgs.push("--scenario", scenarioPath);

const child = spawn(process.execPath, hostArgs, {
	cwd: root,
	stdio: ["ignore", "pipe", "pipe"],
	env: process.env,
});

let stdoutBuffer = "";
let opened = false;

function openBrowser(url) {
	if (opened || noOpen || process.env.CI === "true") return;
	opened = true;
	let command = "xdg-open";
	let args = [url];
	if (process.platform === "darwin") {
		command = "open";
	} else if (process.platform === "win32") {
		command = "cmd";
		args = ["/c", "start", "", url];
	}
	try {
		const opener = spawn(command, args, { stdio: "ignore", detached: true });
		opener.on("error", () => {});
		opener.unref();
	} catch {
		// Opening a browser is best-effort.
	}
}

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
	process.stdout.write(chunk);
	stdoutBuffer += chunk;
	const match = stdoutBuffer.match(/(http:\/\/127\.0\.0\.1:\d+)/);
	if (match) openBrowser(`${match[1]}/scenario`);
});
child.stderr.pipe(process.stderr);

function forwardSignal(signal) {
	if (child.exitCode === null) {
		child.kill(signal);
	}
}
process.on("SIGTERM", () => forwardSignal("SIGTERM"));
process.on("SIGINT", () => forwardSignal("SIGINT"));

child.on("error", (error) => {
	console.error(error.message);
	process.exit(1);
});
child.on("exit", (code) => {
	process.exitCode = code ?? 0;
});
