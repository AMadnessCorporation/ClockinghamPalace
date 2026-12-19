import { spawn } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const vitestBin = resolve(root, "node_modules", "vitest", "vitest.mjs");
const seedTest = resolve(root, "tests", "seed-pack.test.ts");

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

type JsonReport = {
	numTotalTests: number;
	numFailedTests: number;
	numPendingTests: number;
};

type RunResult = {
	status: number | null;
	output: string;
	report: JsonReport;
};

function runVitest(
	args: string[],
	env: NodeJS.ProcessEnv,
): Promise<RunResult> {
	return new Promise((resolveRun, rejectRun) => {
		const dir = mkdtempSync(join(tmpdir(), "seed-pack-vitest-"));
		tempDirs.push(dir);
		const outFile = join(dir, "report.json");
		const child = spawn(
			process.execPath,
			[
				vitestBin,
				"run",
				"--reporter=default",
				"--reporter=json",
				`--outputFile=${outFile}`,
				...args,
			],
			{ cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
		);
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
		}, 90_000);
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			rejectRun(error);
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			const output = `${stdout}\n${stderr}`;
			try {
				const report = JSON.parse(
					readFileSync(outFile, "utf8"),
				) as JsonReport;
				resolveRun({ status, output, report });
			} catch (error) {
				rejectRun(
					new Error(
						`Vitest did not write a report: ${error instanceof Error ? error.message : String(error)}\n${output}`,
					),
				);
			}
		});
	});
}

const rolesAvailable =
	Boolean(process.env.OFFICIAL_ROLES_URL) ||
	existsSync(resolve(root, ".env"));

describe("seed-pack test skip", () => {
	it("skips the seed tests with a clear reason when OFFICIAL_ROLES_URL is not set", async () => {
		const dir = mkdtempSync(join(tmpdir(), "seed-pack-skip-"));
		tempDirs.push(dir);
		mkdirSync(join(dir, "tests"));
		copyFileSync(seedTest, join(dir, "tests", "seed-pack.test.ts"));
		const env = { ...process.env };
		delete env.OFFICIAL_ROLES_URL;

		const { status, output, report } = await runVitest(
			["--root", dir, join(dir, "tests", "seed-pack.test.ts")],
			env,
		);

		expect(status).toBe(0);
		expect(output).toMatch(/OFFICIAL_ROLES_URL/);
		expect(output).toMatch(/skip/i);
		expect(output).toMatch(/not set/i);
		expect(report.numTotalTests).toBeGreaterThan(0);
		expect(report.numFailedTests).toBe(0);
		expect(report.numPendingTests).toBe(report.numTotalTests);
	});

	it.skipIf(!rolesAvailable)(
		"runs and passes the seed tests when OFFICIAL_ROLES_URL is set",
		async () => {
			const { status, report } = await runVitest([seedTest], {
				...process.env,
			});

			expect(status).toBe(0);
			expect(report.numTotalTests).toBeGreaterThan(0);
			expect(report.numFailedTests).toBe(0);
			expect(report.numPendingTests).toBe(0);
		},
	);
});
