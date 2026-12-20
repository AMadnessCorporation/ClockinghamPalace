import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");

type WorkflowStep = {
	name?: string;
	run?: string;
	uses?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
};

type WorkflowJob = {
	"runs-on"?: string;
	env?: Record<string, string>;
	strategy?: { matrix?: { os?: string[] } };
	steps?: WorkflowStep[];
};

type Workflow = {
	on?: {
		pull_request?: { paths?: string[] } | null;
		workflow_dispatch?: unknown;
	};
	jobs?: Record<string, WorkflowJob>;
};

function loadDesktopWorkflow(): Workflow {
	const file = resolve(root, ".github/workflows/desktop.yml");
	expect(existsSync(file), "desktop workflow exists").toBe(true);
	return parse(readFileSync(file, "utf8")) as Workflow;
}

function readRootPackage(): { scripts?: Record<string, string> } {
	return JSON.parse(
		readFileSync(resolve(root, "package.json"), "utf8"),
	) as { scripts?: Record<string, string> };
}

describe("desktop packaging workflow", () => {
	it("runs on pull requests touching desktop packaging files and manually", () => {
		const wf = loadDesktopWorkflow();
		expect(wf.on?.workflow_dispatch).not.toBeUndefined();
		const pr = wf.on?.pull_request;
		expect(pr).toBeDefined();
		const paths = pr && typeof pr === "object" ? pr.paths : undefined;
		expect(Array.isArray(paths)).toBe(true);
		for (const pattern of [
			"desktop/**",
			"scripts/desktop/**",
			"packages/host/**",
			"packages/client/**",
			"packs/**",
			".github/workflows/desktop.yml",
			"package.json",
			"package-lock.json",
		]) {
			expect(paths, pattern).toContain(pattern);
		}
	});

	it("runs the single-executable and bind tests on a clean runner with Node 22", () => {
		const wf = loadDesktopWorkflow();
		const jobs = Object.values(wf.jobs ?? {});
		expect(jobs.length).toBeGreaterThan(0);
		const steps = jobs.flatMap((job) => job.steps ?? []);
		const env = Object.assign(
			{},
			...jobs.map((job) => job.env ?? {}),
			...steps.map((step) => step.env ?? {}),
		);

		expect(jobs.some((job) => job["runs-on"] === "ubuntu-latest")).toBe(true);

		const setupNode = steps.find((step) =>
			(step.uses ?? "").startsWith("actions/setup-node"),
		);
		expect(setupNode?.with?.["node-version"]?.toString()).toBe("22");

		const runs = steps.map((step) => step.run ?? "").join("\n");
		expect(runs).toMatch(/\bnpm\s+ci\b/);
		expect(runs).toContain("npm run test:desktop");
		expect(env.DESKTOP_SEA_TEST).toBe("1");
	});

	it("exposes the desktop build and desktop tests as root scripts", () => {
		const scripts = readRootPackage().scripts ?? {};
		expect(scripts["desktop:build"]).toMatch(/scripts\/desktop\/build\.mjs/);
		const desktopTests = scripts["test:desktop"] ?? "";
		expect(desktopTests).toContain("tests/desktop-sea.test.ts");
		expect(desktopTests).toContain("tests/host-bind.test.ts");
	});

	it("documents the single-executable build, app data folder and no Node install in README", () => {
		const readme = readFileSync(resolve(root, "README.md"), "utf8");
		expect(readme).toContain("npm run desktop:build");
		expect(readme).toMatch(/app data/i);
		expect(readme).toMatch(/without Node|no Node/i);
	});

	it("runs the desktop app process cleanup tests on Linux, macOS and Windows", () => {
		const wf = loadDesktopWorkflow();
		const jobs = Object.values(wf.jobs ?? {});
		const matrixJob = jobs.find((job) => {
			const os = job.strategy?.matrix?.os;
			return (
				Array.isArray(os) &&
				os.includes("ubuntu-latest") &&
				os.includes("windows-latest") &&
				os.includes("macos-latest")
			);
		});
		expect(
			matrixJob,
			"a desktop workflow job runs on Linux, macOS and Windows",
		).toBeDefined();
		if (!matrixJob) return;
		const steps = matrixJob.steps ?? [];
		const runs = steps.map((step) => step.run ?? "").join("\n");
		const uses = steps.map((step) => step.uses ?? "").join("\n");
		expect(runs).toMatch(/\bnpm\s+ci\b/);
		expect(runs).toContain("npm run test:desktop-process");
		expect(runs).toContain("libwebkit2gtk-4.1-dev");
		expect(uses).toMatch(/rust-toolchain|setup-rust/);
		const env = Object.assign(
			{},
			matrixJob.env ?? {},
			...steps.map((step) => step.env ?? {}),
		);
		expect(env.DESKTOP_APP_TEST).toBe("1");
	});

	it("exposes the desktop app build, run and process cleanup test scripts", () => {
		const scripts = readRootPackage().scripts ?? {};
		expect(scripts["desktop:app"]).toBeTruthy();
		expect(scripts["desktop:app"]).toMatch(/scripts\/desktop\//);
		expect(scripts["test:desktop-process"]).toContain(
			"tests/desktop-app.test.ts",
		);
		const desktopTests = scripts["test:desktop"] ?? "";
		expect(desktopTests).toContain("tests/desktop-app.test.ts");
		expect(desktopTests).toContain("tests/desktop-launch-host.test.ts");
		expect(desktopTests).toContain("tests/desktop-host-lifecycle.test.ts");
	});

	it("documents the desktop launch window, its app command and the cross-platform workflow", () => {
		const readme = readFileSync(resolve(root, "README.md"), "utf8");
		expect(readme).toContain("npm run desktop:app");
		const ci = readFileSync(resolve(root, "docs/ci.md"), "utf8");
		expect(ci).toMatch(/launch window|desktop app/i);
		expect(ci).toMatch(/Windows/);
		expect(ci).toMatch(/macOS/);
	});
});
