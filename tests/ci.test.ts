import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");

interface WorkflowStep {
	name?: string;
	"continue-on-error"?: boolean;
	run?: string;
	uses?: string;
	env?: Record<string, string>;
}

interface WorkflowJob {
	"runs-on"?: string;
	if?: string;
	container?: string | { image?: string };
	strategy?: { matrix?: { os?: string[] } };
	env?: Record<string, string>;
	steps?: WorkflowStep[];
}

interface Workflow {
	on?: {
		pull_request?: unknown;
		push?: { branches?: string[] };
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

	it("defines a macOS and Windows smoke job on pushes to main that only builds", () => {
		const wf = loadWorkflow("ci.yml");
		const job = wf.jobs?.smoke;
		expect(job).toBeDefined();
		expect(job?.if).toContain("push");
		expect(job?.if).toContain("refs/heads/main");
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
