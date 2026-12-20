import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const hostSrc = resolve(root, "packages/host/src");

function sourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...sourceFiles(full));
		else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(full);
	}
	return files;
}

function ipv4FromProc(hex: string): string {
	const bytes = hex.match(/../g);
	if (bytes?.length !== 4) return hex;
	return bytes
		.reverse()
		.map((part) => Number.parseInt(part, 16))
		.join(".");
}

function listenAddressesFromProc(pid: number): string[] {
	const inodes = new Set<string>();
	for (const fd of readdirSync(`/proc/${pid}/fd`)) {
		try {
			const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
			const match = target.match(/^socket:\[(\d+)\]$/);
			if (match) inodes.add(match[1]);
		} catch {
			// File descriptor closed while scanning.
		}
	}
	const addresses: string[] = [];
	for (const [file, family] of [
		["tcp", 4],
		["tcp6", 6],
	] as const) {
		const path = `/proc/${pid}/net/${file}`;
		if (!existsSync(path)) continue;
		for (const line of readFileSync(path, "utf8").split("\n").slice(1)) {
			const parts = line.trim().split(/\s+/);
			if (parts.length < 10) continue;
			if (parts[3] !== "0A" || !inodes.has(parts[9])) continue;
			const [hostHex] = parts[1].split(":");
			if (family === 4) addresses.push(ipv4FromProc(hostHex));
			else addresses.push(`[${hostHex}]`);
		}
	}
	return addresses;
}

function listenAddressesFromLsof(pid: number): string[] {
	const result = spawnSync(
		"lsof",
		["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
		{ encoding: "utf8" },
	);
	if (result.error) throw result.error;
	const addresses: string[] = [];
	for (const line of (result.stdout ?? "").split("\n")) {
		if (!line.startsWith("n")) continue;
		const address = line.slice(1);
		if (address.startsWith("[")) {
			addresses.push(address.slice(0, address.indexOf("]") + 1));
			continue;
		}
		addresses.push(address.slice(0, address.lastIndexOf(":")));
	}
	return addresses;
}

function listenAddressesFromNetstat(pid: number): string[] {
	const addresses: string[] = [];
	for (const proto of ["TCP", "TCPv6"]) {
		const result = spawnSync("netstat", ["-ano", "-p", proto], {
			encoding: "utf8",
		});
		if (result.error) throw result.error;
		for (const line of (result.stdout ?? "").split("\n")) {
			const parts = line.trim().split(/\s+/);
			if (parts.length < 5 || parts[0] !== "TCP") continue;
			if (parts[3] !== "LISTENING" || Number(parts[4]) !== pid) continue;
			const local = parts[1];
			if (local.startsWith("[")) {
				addresses.push(local.slice(0, local.indexOf("]") + 1));
				continue;
			}
			addresses.push(local.slice(0, local.lastIndexOf(":")));
		}
	}
	return addresses;
}

function listeningAddresses(pid: number): string[] {
	if (process.platform === "linux") return listenAddressesFromProc(pid);
	if (process.platform === "darwin") return listenAddressesFromLsof(pid);
	if (process.platform === "win32") return listenAddressesFromNetstat(pid);
	throw new Error(`Unsupported platform: ${process.platform}`);
}

async function waitForOutput(
	child: ChildProcess,
	pattern: RegExp,
	timeoutMs = 20_000,
): Promise<RegExpMatchArray> {
	let output = "";
	const deadline = Date.now() + timeoutMs;
	child.stdout?.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	while (Date.now() < deadline) {
		const match = output.match(pattern);
		if (match) return match;
		if (child.exitCode !== null || child.signalCode !== null) {
			throw new Error(
				`Host exited before printing its link (${child.exitCode ?? child.signalCode}). Output:\n${output}`,
			);
		}
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
	}
	throw new Error(`Timed out waiting for ${pattern}. Output:\n${output}`);
}

async function stopHost(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null) return;
	const exited = new Promise<void>((resolveExit) => {
		child.once("exit", () => resolveExit());
	});
	child.kill("SIGTERM");
	await Promise.race([
		exited,
		new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5000)),
	]);
	if (child.exitCode === null) child.kill("SIGKILL");
}

describe("host listen address", () => {
	beforeAll(() => {
		execFileSync("npm", ["run", "build"], {
			cwd: root,
			stdio: "pipe",
			timeout: 180_000,
		});
	}, 200_000);

	it("never calls listen on an address other than 127.0.0.1", () => {
		const files = sourceFiles(hostSrc);
		expect(files.length).toBeGreaterThan(0);
		let listens = 0;
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			expect(text, file).not.toContain("0.0.0.0");
			expect(text, file).not.toMatch(
				/from\s+["']node:(?:net|dgram)["']|require\(["']node:(?:net|dgram)["']\)/,
			);
			expect(text, file).not.toMatch(/new\s+WebSocketServer\b|Bun\.serve\b/);
			for (const match of text.matchAll(/\.listen\s*\(/g)) {
				listens += 1;
				const start = match.index ?? 0;
				const call = text.slice(start, start + 240);
				expect(call, file).toContain("127.0.0.1");
			}
		}
		expect(listens).toBeGreaterThan(0);
	});

	it("The host never binds to an address other than 127.0.0.1", async () => {
		const child = spawn(
			process.execPath,
			[resolve(root, "packages/host/dist/cli.js"), "--port", "0"],
			{ cwd: root, stdio: ["ignore", "pipe", "pipe"] },
		);
		try {
			const match = await waitForOutput(
				child,
				/Join link: http:\/\/127\.0\.0\.1:(\d+)\//,
			);
			const port = match[1];
			const response = await fetch(`http://127.0.0.1:${port}/health`);
			expect(response.ok).toBe(true);
			const pid = child.pid;
			if (pid === undefined) throw new Error("Host has no process id");
			const addresses = listeningAddresses(pid);
			expect(addresses.length).toBeGreaterThan(0);
			expect([...new Set(addresses)]).toEqual(["127.0.0.1"]);
		} finally {
			await stopHost(child);
		}
	});
});
