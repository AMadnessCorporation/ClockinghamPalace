import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");
const workflowFile = resolve(root, ".github/workflows/release.yml");

interface WorkflowStep {
	name?: string;
	uses?: string;
	run?: string;
	if?: string;
	env?: Record<string, unknown>;
	with?: Record<string, unknown>;
}

interface WorkflowJob {
	name?: string;
	needs?: string | string[];
	if?: string;
	"runs-on"?: unknown;
	env?: Record<string, unknown>;
	strategy?: { matrix?: { include?: Array<Record<string, unknown>> } };
	steps?: WorkflowStep[];
}

interface Workflow {
	name?: string;
	on?: {
		push?: { tags?: string[]; branches?: string[] };
		pull_request?: { paths?: string[] } | null;
		workflow_dispatch?: unknown;
	};
	permissions?: Record<string, string>;
	jobs?: Record<string, WorkflowJob>;
}

const expectedTargets = {
	"macos-arm64": {
		target: "aarch64-apple-darwin",
		runner: /^(?:macos-15-intel|macos-26-intel)$/,
	},
	"macos-x64": {
		target: "x86_64-apple-darwin",
		runner: /^(?:macos-15-intel|macos-26-intel)$/,
	},
	"windows-x64": {
		target: "x86_64-pc-windows-msvc",
		runner: /^(?:windows-latest|windows-2025|windows-2022)$/,
	},
	"linux-x64": {
		target: "x86_64-unknown-linux-gnu",
		runner: /^(?:ubuntu-22\.04|ubuntu-24\.04|ubuntu-latest)$/,
	},
} as const;

function readWorkflowText(): string {
	expect(existsSync(workflowFile), "release workflow exists").toBe(true);
	return readFileSync(workflowFile, "utf8");
}

function loadWorkflow(): Workflow {
	return parse(readWorkflowText()) as Workflow;
}

function allJobs(wf: Workflow): Array<[string, WorkflowJob]> {
	return Object.entries(wf.jobs ?? {});
}

function allSteps(wf: Workflow): WorkflowStep[] {
	return allJobs(wf).flatMap(([, job]) => job.steps ?? []);
}

function matrixEntries(wf: Workflow): Array<Record<string, unknown>> {
	return allJobs(wf).flatMap(([, job]) => job.strategy?.matrix?.include ?? []);
}

function buildJob(wf: Workflow): WorkflowJob | undefined {
	return allJobs(wf).find(
		([, job]) => (job.strategy?.matrix?.include ?? []).length > 0,
	)?.[1];
}

function runsOf(steps: WorkflowStep[]): string {
	return steps.map((step) => step.run ?? "").join("\n");
}

function loadInstallers(): Record<string, string> {
	const file = resolve(root, "desktop/installers.json");
	expect(existsSync(file), "shared installer list exists").toBe(true);
	return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
}

describe("release workflow", () => {
	it("runs on version tags, release pull requests and by hand, and never creates tags itself", () => {
		const wf = loadWorkflow();
		expect(wf.on?.push?.tags ?? []).toContain("v*");
		expect(wf.on?.workflow_dispatch).not.toBeUndefined();
		expect(wf.on?.pull_request).toBeDefined();
		expect(wf.on?.pull_request?.paths ?? []).toContain(
			".github/workflows/release.yml",
		);
		const text = readWorkflowText();
		expect(text).not.toMatch(/git\s+tag\b/);
		expect(text).not.toMatch(/git\s+push\b[^\n]*--tags/);
	});

	it("builds all four targets on free standard GitHub-hosted runners", () => {
		const wf = loadWorkflow();
		const entries = matrixEntries(wf);
		expect(entries).toHaveLength(4);
		const job = buildJob(wf);
		expect(job).toBeDefined();
		expect(job?.["runs-on"]).toBe(`\${{ matrix.os }}`);
		for (const [platform, expected] of Object.entries(expectedTargets)) {
			const entry = entries.find((item) => item.platform === platform);
			expect(entry, platform).toBeDefined();
			expect(entry?.target, platform).toBe(expected.target);
			const os = String(entry?.os ?? "");
			expect(os, platform).toMatch(expected.runner);
			expect(os, platform).not.toMatch(/large|self-hosted|xlarge/i);
		}
		const steps = allSteps(wf);
		const runs = runsOf(steps);
		expect(runs).toMatch(/\bnpm\s+ci\b/);
		expect(runs).toMatch(/tauri\s+build|desktop:app|desktop:bundle|tauri:build/);
		expect(runs).toContain(`\${{ matrix.target }}`);
		expect(runs).toContain("tauri.release.conf.json");
		expect(runs).toContain("scripts/desktop/prepare.mjs --target ${{ matrix.target }}");
		expect(runs).toContain("scripts/desktop/release-config.mjs");
		expect(runs).toMatch(/@tauri-apps\/cli|tauri-cli/);
		expect(
			steps.some((step) =>
				(step.uses ?? "").startsWith("actions/setup-node"),
			),
		).toBe(true);
		expect(
			steps.some(
				(step) =>
					/rust/i.test(step.uses ?? "") ||
					/rustup|rust-toolchain/.test(step.run ?? ""),
			),
		).toBe(true);
	});

	it("publishes installer asset names that agree with the shared installer list", () => {
		const installers = loadInstallers();
		expect(Object.keys(installers).sort()).toEqual(
			Object.keys(expectedTargets).sort(),
		);
		for (const [platform, asset] of Object.entries(installers)) {
			expect(asset, platform).toMatch(/^clockingham-palace_/);
		}
		const wf = loadWorkflow();
		const entries = matrixEntries(wf);
		for (const [platform, asset] of Object.entries(installers)) {
			const entry = entries.find((item) => item.platform === platform);
			expect(entry?.asset, platform).toBe(asset);
		}
		expect(entries.map((entry) => entry.asset).sort()).toEqual(
			Object.values(installers).sort(),
		);
		const runs = runsOf(allSteps(wf));
		expect(runs).toContain("scripts/desktop/collect-release.mjs");
		expect(runs).toContain("scripts/desktop/latest-json.mjs");
	});

	it("ad-hoc signs the host executable, tunnel program and app bundle on macOS", () => {
		const wf = loadWorkflow();
		const steps = allSteps(wf);
		const signing = steps.filter((step) => /codesign\b/.test(step.run ?? ""));
		expect(signing.length).toBeGreaterThan(0);
		for (const step of signing) {
			expect(step.if ?? "").toMatch(/macOS/);
		}
		const signingText = signing.map((step) => step.run ?? "").join("\n");
		expect(signingText).toMatch(
			/codesign[^\n]*--sign\s+-[^\n]*desktop\/src-tauri\/binaries\/clockingham-palace/,
		);
		expect(signingText).toMatch(
			/codesign[^\n]*--sign\s+-[^\n]*desktop\/src-tauri\/binaries\/cloudflared/,
		);
		expect(signingText).toMatch(/\.app/);

		const job = buildJob(wf);
		const jobSteps = job?.steps ?? [];
		const hostBuildIndex = jobSteps.findIndex((step) =>
			/desktop:build|prepare\.mjs/.test(step.run ?? ""),
		);
		const hostSignIndex = jobSteps.findIndex((step) =>
			/codesign[^\n]*--sign\s+-[^\n]*desktop\/src-tauri\/binaries\/clockingham-palace/.test(
				step.run ?? "",
			),
		);
		const appBuildIndex = jobSteps.findIndex((step) =>
			/tauri\s+build|desktop:app|desktop:bundle|tauri:build/.test(
				step.run ?? "",
			),
		);
		const appSignIndex = jobSteps.findIndex(
			(step) =>
				/codesign/.test(step.run ?? "") && /\.app/.test(step.run ?? ""),
		);
		expect(hostBuildIndex).toBeGreaterThanOrEqual(0);
		expect(hostSignIndex).toBeGreaterThan(hostBuildIndex);
		expect(appBuildIndex).toBeGreaterThanOrEqual(0);
		expect(appSignIndex).toBeGreaterThan(appBuildIndex);
	});

	it("signs the macOS app and its sidecars with the JIT entitlement the bundled host needs", () => {
		const releaseConfig = resolve(root, "desktop/tauri.release.conf.json");
		const config = JSON.parse(readFileSync(releaseConfig, "utf8")) as {
			bundle?: { macOS?: { entitlements?: unknown } };
		};
		const entitlements = config.bundle?.macOS?.entitlements;
		expect(typeof entitlements).toBe("string");
		const entitlementsFile = resolve(
			root,
			"desktop/src-tauri",
			String(entitlements ?? ""),
		);
		expect(
			existsSync(entitlementsFile),
			`entitlements file at ${entitlementsFile}`,
		).toBe(true);
		const plist = readFileSync(entitlementsFile, "utf8");
		expect(plist).toMatch(
			/<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\s*\/>/,
		);
		expect(plist).toMatch(
			/<key>com\.apple\.security\.cs\.allow-unsigned-executable-memory<\/key>\s*<true\s*\/>/,
		);
		expect(plist).toMatch(
			/<key>com\.apple\.security\.cs\.disable-library-validation<\/key>\s*<true\s*\/>/,
		);
		const signing = allSteps(loadWorkflow())
			.filter(
				(step) =>
					/codesign\b/.test(step.run ?? "") && /\.app/.test(step.run ?? ""),
			)
			.map((step) => step.run ?? "")
			.join("\n");
		expect(signing).toMatch(/--options\s+runtime/);
		expect(signing).toMatch(/--entitlements[^\n]*entitlements\.plist/);
	});

	it("signs updater artifacts with the key secrets referenced by name only", () => {
		const raw = readWorkflowText();
		const refs = [...raw.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map(
			(match) => match[1],
		);
		expect(new Set(refs)).toEqual(
			new Set(["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]),
		);
		const wf = loadWorkflow();
		const envEntries = [
			...allJobs(wf).flatMap(([, job]) => Object.entries(job.env ?? {})),
			...allSteps(wf).flatMap((step) => Object.entries(step.env ?? {})),
		];
		expect(envEntries).toEqual(
			expect.arrayContaining([
				["TAURI_SIGNING_PRIVATE_KEY", `\${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}`],
				[
					"TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
					`\${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}`,
				],
			]),
		);
		expect(raw).not.toMatch(
			/(?:echo|printf|printenv|cat)[^\n]*TAURI_SIGNING_PRIVATE_KEY/,
		);
		expect(raw).not.toMatch(/notarytool|APPLE_CERTIFICATE|APPLE_PASSWORD|APPLE_ID/i);

		const releaseConfig = resolve(root, "desktop/tauri.release.conf.json");
		expect(existsSync(releaseConfig), "release Tauri config exists").toBe(true);
		const config = JSON.parse(readFileSync(releaseConfig, "utf8")) as {
			bundle?: {
				active?: unknown;
				createUpdaterArtifacts?: unknown;
				icon?: unknown;
				macOS?: { signingIdentity?: string };
			};
		};
		expect(config.bundle?.active).toBe(true);
		expect(config.bundle?.createUpdaterArtifacts).toBe(true);
		expect(config.bundle?.icon).toEqual(["icons/icon.png"]);
		expect(config.bundle?.macOS?.signingIdentity).toBe("-");
	});


	it("uploads the updater manifest with all platforms and publishes only on tags", () => {
		const wf = loadWorkflow();
		const steps = allSteps(wf);
		const manifestStep = steps.find((step) =>
			(step.run ?? "").includes("scripts/desktop/latest-json.mjs"),
		);
		expect(manifestStep, "manifest step").toBeDefined();
		const uploads = steps.filter((step) =>
			(step.uses ?? "").startsWith("actions/upload-artifact"),
		);
		const manifestUpload = uploads.find((step) =>
			String(step.with?.path ?? "").includes("latest.json"),
		);
		expect(manifestUpload, "uploads latest.json artifact").toBeDefined();
		expect(manifestUpload?.if ?? "").not.toMatch(
			/github\.event_name\s*==\s*'push'/,
		);
		const manifestJob = allJobs(wf).find(([, job]) =>
			(job.steps ?? []).includes(manifestStep as WorkflowStep),
		)?.[1];
		expect(manifestJob?.if ?? "").not.toMatch(
			/github\.event_name\s*==\s*'push'/,
		);
		expect(
			uploads.some((step) =>
				/release/.test(String(step.with?.path ?? "")),
			),
			"uploads per-platform release artifacts",
		).toBe(true);

		const publishSteps = steps.filter((step) =>
			/\bgh\s+release\s+create\b/.test(step.run ?? ""),
		);
		expect(publishSteps.length).toBeGreaterThan(0);
		for (const step of publishSteps) {
			expect(step.if ?? "").toMatch(
				/github\.event_name\s*==\s*'push'|startsWith\(github\.ref,\s*'refs\/tags\/v'\)/,
			);
			expect(step.run ?? "").toMatch(/release\/\*|latest\.json/);
		}
	});
});
