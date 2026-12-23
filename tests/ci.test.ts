import { execFileSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");

interface WorkflowStep {
	name?: string;
	if?: string;
	"continue-on-error"?: boolean;
	run?: string;
	uses?: string;
	env?: Record<string, string>;
	with?: Record<string, string>;
}

interface WorkflowJob {
	"runs-on"?: string;
	"timeout-minutes"?: number;
	if?: string;
	container?: string | { image?: string };
	strategy?: { matrix?: { os?: string[]; shard?: number[] } };
	needs?: string[];
	env?: Record<string, string>;
	steps?: WorkflowStep[];
}

interface Workflow {
	on?: {
		pull_request?: unknown;
		push?: { branches?: string[]; tags?: string[] };
		workflow_dispatch?: unknown;
	};
	jobs?: Record<string, WorkflowJob>;
}

function loadWorkflow(file: string): Workflow {
	const raw = readFileSync(resolve(root, ".github/workflows", file), "utf8");
	return parse(raw) as Workflow;
}

describe("CI workflow", () => {
	it("triggers on pull requests and pushes to main", () => {
		const wf = loadWorkflow("ci.yml");
		expect(wf.on).toBeDefined();
		expect(wf.on).toHaveProperty("pull_request");
		expect(wf.on?.push?.branches).toContain("main");
	});

	it("defines a Linux test job in Playwright's official container with all checks", () => {
		const wf = loadWorkflow("ci.yml");
		const job = wf.jobs?.test;
		expect(job).toBeDefined();
		expect(job?.["runs-on"]).toBe("ubuntu-24.04-arm");

		const image =
			typeof job?.container === "string"
				? job.container
				: job?.container?.image;
		expect(image).toMatch(/^mcr\.microsoft\.com\/playwright:/);

		const runs = (job?.steps ?? [])
			.map((s) => s.run ?? "")
			.join("\n");

		expect(runs).toMatch(/\bnpm\s+(ci|install)\b/);
		expect(runs).toMatch(/typecheck|tsc/);
		expect(runs).toMatch(/lint|biome/);
		expect(runs).toMatch(/vitest|test:unit/);
		expect(runs).toMatch(/playwright|test:e2e/);
		expect(runs).toContain("check-tests-changed");
		expect(runs).toContain("name-scan");
	});

	it("runs the browser tests in four parallel shards and merges their reports", () => {
		const wf = loadWorkflow("ci.yml");
		const shards = wf.jobs?.test?.strategy?.matrix?.shard;
		expect(shards).toEqual([1, 2, 3, 4]);

		const e2e = (wf.jobs?.test?.steps ?? []).find((step) =>
			/--shard=/.test(step.run ?? ""),
		);
		expect(e2e?.run).toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/4/);
		// One report per shard, merged into one once every shard has finished.
		expect(e2e?.run).toMatch(/--reporter=dot,blob,json/);
		const uploads = (wf.jobs?.test?.steps ?? []).filter((step) =>
			/upload-artifact/.test(step.uses ?? ""),
		);
		const blob = uploads.find((step) => step.with?.path === "blob-report");
		expect(blob?.["if"]).toContain("!cancelled()");
		// Each shard also keeps its JSON results for the slowest-tests summary.
		const json = uploads.find((step) =>
			/\.json$/.test(step.with?.path ?? ""),
		);
		expect(json?.["if"]).toContain("!cancelled()");
		expect(e2e?.env?.PLAYWRIGHT_JSON_OUTPUT_NAME).toBe(json?.with?.path);

		const merge = wf.jobs?.["merge-reports"];
		expect(merge?.needs).toEqual(["changes", "test"]);
		expect(merge?.if).toBe(wf.jobs?.test?.if);
		const mergeRuns = (merge?.steps ?? [])
			.map((s) => s.run ?? "")
			.join("\n");
		expect(mergeRuns).toMatch(/playwright(@[\d.]+)? merge-reports/);
	});

	it("skips @slow tests on pull requests and runs everything on main, tags and by hand", () => {
		const wf = loadWorkflow("ci.yml");
		const e2e = (wf.jobs?.test?.steps ?? []).find((step) =>
			/--shard=/.test(step.run ?? ""),
		);
		expect(e2e?.run).toMatch(
			/github\.event_name == 'pull_request' && '--grep-invert=@slow'/,
		);
	});

	it("writes the 15 slowest tests and files to the job summary on every run", () => {
		const wf = loadWorkflow("ci.yml");
		const job = wf.jobs?.["merge-reports"];
		const runs = (job?.steps ?? []).map((s) => s.run ?? "").join("\n");
		const downloads = (job?.steps ?? [])
			.filter((step) => /download-artifact/.test(step.uses ?? ""))
			.map((step) => step.with?.pattern)
			.join(" ");
		expect(downloads).toMatch(/results-json-\*/);
		expect(runs).toMatch(/scripts\/slow-tests-summary\.mjs .*>> *"?\$GITHUB_STEP_SUMMARY/);
		// The script only reads the JSON files, so it needs the checkout and nothing else.
		expect(job?.steps?.some((step) => /checkout/.test(step.uses ?? ""))).toBe(
			true,
		);
		expect(job?.steps?.some((step) => /npm (ci|install)/.test(step.run ?? ""))).toBe(
			false,
		);
	});

	it("times the audio project only on tags and by hand", () => {
		const wf = loadWorkflow("ci.yml");
		expect(wf.on?.push?.tags).toEqual(["v*"]);
		expect(wf.on).toHaveProperty("workflow_dispatch");

		const e2e = (wf.jobs?.test?.steps ?? []).find((step) =>
			/--shard=/.test(step.run ?? ""),
		);
		expect(e2e?.run).toMatch(/--project=e2e /);
		expect(e2e?.run).toMatch(
			/github\.event_name == 'workflow_dispatch' \|\| startsWith\(github\.ref, 'refs\/tags\/'\)\) && '--project=audio-timing'/,
		);
	});

	it("uploads the merged HTML report with the expected, actual and diff pictures even when a shard fails", () => {
		const wf = loadWorkflow("ci.yml");
		const job = wf.jobs?.["merge-reports"];
		expect(job?.if).toContain("!cancelled()");
		const upload = (job?.steps ?? []).find((step) =>
			/upload-artifact/.test(step.uses ?? ""),
		);
		expect(upload?.with?.path).toBe("playwright-report");
	});

	it("defines a macOS and Windows smoke job on version tags that only builds", () => {
		const wf = loadWorkflow("ci.yml");
		const job = wf.jobs?.smoke;
		expect(job).toBeDefined();
		expect(job?.if).toContain("push");
		expect(job?.if).toContain("refs/tags/");
		expect(job?.if).not.toContain("refs/heads/main");
		expect(job?.["timeout-minutes"]).toBe(20);
		expect(job?.strategy?.matrix?.os).toEqual(
			expect.arrayContaining(["macos-latest", "windows-latest"]),
		);

		const runs = (job?.steps ?? [])
			.map((s) => s.run ?? "")
			.join("\n");

		expect(runs).toMatch(/\bnpm\s+(ci|install)\b/);
		expect(runs).toMatch(/\bnpm\s+run\s+build\b/);
		expect(runs).not.toMatch(/vitest|playwright|biome/);
	});

	it("updates the pictures on a PR given the update-pictures label and commits them", () => {
		const wf = loadWorkflow("baselines.yml");
		const labels = (wf.on?.pull_request as { types?: string[] })?.types;
		expect(labels).toContain("labeled");
		const job = wf.jobs?.baselines;
		expect(job?.if).toContain("update-pictures");
		const image =
			typeof job?.container === "string"
				? job.container
				: job?.container?.image;
		expect(image).toMatch(/^mcr\.microsoft\.com\/playwright:/);

		const runs = (job?.steps ?? [])
			.map((s) => s.run ?? "")
			.join("\n");
		// Only the specs that take pictures, and a failing spec still lets the
		// pictures it did take get committed.
		const pictures = (job?.steps ?? []).find((step) =>
			/--update-snapshots(\s|$)/.test(step.run ?? ""),
		);
		expect(pictures?.run).toMatch(/scripts\/screens\.mjs --list/);
		expect(pictures?.["continue-on-error"]).toBe(true);
		expect(runs).toMatch(/git push/);
		expect(runs).toMatch(/remove-label/);
		// The branch name is data, not script.
		expect(runs).not.toContain("${{");
		expect(runs).not.toMatch(/snapshot-path|snapshotDir/);

		const permissions = (
			wf as unknown as {
				permissions?: Record<string, string>;
			}
		).permissions;
		expect(permissions?.contents).toBe("write");
	});
});

describe("slowest-tests summary", () => {
	interface Result {
		status: string;
		duration: number;
	}
	interface Spec {
		title: string;
		tests: Array<{ projectName: string; results: Result[] }>;
	}
	interface Suite {
		title: string;
		file: string;
		suites?: Suite[];
		specs?: Spec[];
	}
	const report = (file: string, specs: Spec[]): Suite => ({
		title: file,
		file,
		specs,
	});
	const spec = (title: string, duration: number, status = "passed"): Spec => ({
		title,
		tests: [{ projectName: "e2e", results: [{ status, duration }] }],
	});
	const dir = mkdtempSync(join(tmpdir(), "slow-summary-"));

	it("lists the slowest tests and files across every report with their times", () => {
		const a = join(dir, "a.json");
		const b = join(dir, "b.json");
		writeFileSync(
			a,
			JSON.stringify({
				suites: [
					report("tests/vote.spec.ts", [
						spec("fast", 1000),
						spec("slow", 9000),
					]),
					report("tests/text.spec.ts", [spec("mid", 4000)]),
				],
			}),
		);
		writeFileSync(
			b,
			JSON.stringify({
				suites: [report("tests/text.spec.ts", [spec("slowest", 12_000)])],
			}),
		);
		const out = execFileSync(
			process.execPath,
			[resolve(root, "scripts/slow-tests-summary.mjs"), a, b],
			{ encoding: "utf8" },
		);
		// Tests are ranked across reports.
		const tests = out
			.split("\n")
			.filter((line) => /^\| (?!Test \||File \||---)/.test(line))
			.map((line) => line.split("|")[1].trim());
		expect(tests.slice(0, 4)).toEqual([
			"tests/text.spec.ts: slowest",
			"tests/vote.spec.ts: slow",
			"tests/text.spec.ts: mid",
			"tests/vote.spec.ts: fast",
		]);
		expect(out).toContain("12.0 s");
		// A file's time is the sum of its tests in every report.
		const text = out.split("\n").find((line) => line.startsWith("| tests/text.spec.ts |"));
		expect(text).toContain("16.0 s");
		expect(out).toContain("26.0 s");
		// The same title in two files stays apart, and a failing test is marked.
		writeFileSync(
			b,
			JSON.stringify({
				suites: [report("tests/other.spec.ts", [spec("mid", 500, "failed")])],
			}),
		);
		const again = execFileSync(
			process.execPath,
			[resolve(root, "scripts/slow-tests-summary.mjs"), a, b],
			{ encoding: "utf8" },
		);
		expect(again).toContain("tests/other.spec.ts: mid");
		expect(again).toContain("tests/text.spec.ts: mid");
		expect(again).toMatch(/\(failed\)/);
	});
});
