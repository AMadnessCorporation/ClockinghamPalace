import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");

interface WorkflowStep {
	name?: string;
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
	};
	jobs?: Record<string, WorkflowJob>;
}

function loadWorkflow(): Workflow {
	const raw = readFileSync(
		resolve(root, ".github/workflows/ci.yml"),
		"utf8",
	);
	return parse(raw) as Workflow;
}

describe("CI workflow", () => {
	it("triggers on pull requests and pushes to main", () => {
		const wf = loadWorkflow();
		expect(wf.on).toBeDefined();
		expect(wf.on).toHaveProperty("pull_request");
		expect(wf.on?.push?.branches).toContain("main");
	});

	it("defines a Linux test job in Playwright's official container with all checks", () => {
		const wf = loadWorkflow();
		const job = wf.jobs?.test;
		expect(job).toBeDefined();
		expect(job?.["runs-on"]).toBe("ubuntu-latest");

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

	it("passes OFFICIAL_ROLES_URL to the test job from repository configuration", () => {
		const wf = loadWorkflow();
		const job = wf.jobs?.test;
		const envs = [job?.env, ...(job?.steps ?? []).map((s) => s.env)];
		const value = envs
			.filter(
				(env): env is Record<string, string> =>
					Boolean(env && "OFFICIAL_ROLES_URL" in env),
			)
			.map((env) => env.OFFICIAL_ROLES_URL)[0];

		expect(value).toBeDefined();
		expect(value).toMatch(
			/\$\{\{\s*(vars|secrets)\.OFFICIAL_ROLES_URL\s*\}\}/,
		);
	});

	it("defines a macOS and Windows smoke job on pushes to main that only builds", () => {
		const wf = loadWorkflow();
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
});
