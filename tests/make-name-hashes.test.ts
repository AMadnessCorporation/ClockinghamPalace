import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const scriptPath = resolve(root, "scripts", "make-name-hashes.mjs");

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function runMakeHashes(options: {
	env: NodeJS.ProcessEnv;
	input?: string;
}): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(process.execPath, [scriptPath], {
			cwd: root,
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", rejectRun);
		child.on("close", (status) => {
			resolveRun({ status, stdout, stderr });
		});
		if (options.input !== undefined) {
			child.stdin.write(options.input);
		}
		child.stdin.end();
	});
}

async function withMockRolesServer(
	payload: unknown,
	fn: (url: string) => Promise<void>,
) {
	const server = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(payload));
	});

	await new Promise<void>((resolveListen) => {
		server.listen(0, "127.0.0.1", () => resolveListen());
	});

	const { port } = server.address() as AddressInfo;
	const url = `http://127.0.0.1:${port}/roles.json`;

	try {
		await fn(url);
	} finally {
		await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
	}
}

describe("make-name-hashes script", () => {
	it("fetches OFFICIAL_ROLES_URL, combines with extra terms from stdin, and writes only SHA-256 hashes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "make-hashes-"));
		tempDirs.push(dir);
		const outPath = join(dir, "name-hashes.json");

		const roles = [
			{ id: "zorblax", name: "Zorblax", edition: "glim_edition" },
			{ id: "kettle", name: "Kettle", edition: "glim_edition" },
			{ id: "quuxflorb", name: "Quux Florb", edition: "glim_edition" },
		];

		await withMockRolesServer(roles, async (url) => {
			const extra = JSON.stringify({
				always: ["Extra Term", "   ", ""],
				packOnly: ["Kettle", "Lantern"],
			});

			const res = await runMakeHashes({
				input: extra,
				env: {
					...process.env,
					OFFICIAL_ROLES_URL: url,
					OUTPUT_PATH: outPath,
				},
			});

			expect(res.status).toBe(0);

			const raw = readFileSync(outPath, "utf8");
			expect(raw).not.toContain("Zorblax");
			expect(raw).not.toContain("zorblax");
			expect(raw).not.toContain("Kettle");
			expect(raw).not.toContain("kettle");
			expect(raw).not.toContain("Extra Term");
			expect(raw).not.toContain("Lantern");
			expect(raw).not.toContain(url);

			const parsed = JSON.parse(raw) as {
				always: string[];
				packOnly: string[];
			};
			expect(parsed.always).toContain(sha256("zorblax"));
			expect(parsed.always).toContain(sha256("quux florb"));
			expect(parsed.always).toContain(sha256("quuxflorb"));
			expect(parsed.always).toContain(sha256("extra term"));
			expect(parsed.always).not.toContain(sha256(""));
			expect(parsed.always).not.toContain(sha256("kettle"));
			expect(parsed.packOnly).toContain(sha256("kettle"));
			expect(parsed.packOnly).toContain(sha256("lantern"));

			for (const hash of [...parsed.always, ...parsed.packOnly]) {
				expect(hash).toMatch(/^[0-9a-f]{64}$/);
			}
		});
	});

	it("fails with a clear error when OFFICIAL_ROLES_URL is missing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "make-hashes-"));
		tempDirs.push(dir);
		const outPath = join(dir, "name-hashes.json");

		const env: NodeJS.ProcessEnv = { ...process.env, OUTPUT_PATH: outPath };
		delete env.OFFICIAL_ROLES_URL;

		const res = await runMakeHashes({ env });

		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toMatch(/OFFICIAL_ROLES_URL/);
	});
});
