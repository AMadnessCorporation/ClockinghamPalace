import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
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

	it.skipIf(process.platform === "win32")(
		"builds the host and client from current source before packaging the desktop sidecar",
		() => {
			const tempRoot = mkdtempSync(join(tmpdir(), "cp-prepare-test-"));
			try {
				mkdirSync(join(tempRoot, "scripts/desktop"), { recursive: true });
				mkdirSync(join(tempRoot, "dist/desktop"), { recursive: true });
				const fakeBin = join(tempRoot, "bin");
				const fakeHome = join(tempRoot, "home");
				mkdirSync(fakeBin);
				mkdirSync(fakeHome);
				const rustc = join(fakeBin, "rustc");
				writeFileSync(rustc, "#!/bin/sh\necho aarch64-apple-darwin\n");
				chmodSync(rustc, 0o755);
				copyFileSync(
					resolve(root, "scripts/desktop/prepare.mjs"),
					join(tempRoot, "scripts/desktop/prepare.mjs"),
				);
				const buildMarker = join(tempRoot, "build-ran.txt");
				const buildMjsMarker = join(tempRoot, "build-mjs.txt");
				writeFileSync(
					join(tempRoot, "package.json"),
					JSON.stringify({
						name: "stub",
						private: true,
						scripts: { build: "node build-ran.mjs" },
					}),
				);
				writeFileSync(
					join(tempRoot, "build-ran.mjs"),
					`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(buildMarker)}, "built");\n`,
				);
				writeFileSync(
					join(tempRoot, "scripts/desktop/build.mjs"),
					`import { existsSync, writeFileSync } from "node:fs";\nconst ran = existsSync(${JSON.stringify(buildMarker)});\nwriteFileSync(${JSON.stringify(buildMjsMarker)}, ran ? "after-build" : "without-build");\n`,
				);
				for (const name of ["clockingham-palace", "cloudflared"]) {
					writeFileSync(join(tempRoot, `dist/desktop/${name}`), "");
				}
				execFileSync(
					process.execPath,
					[join(tempRoot, "scripts/desktop/prepare.mjs")],
					{
						cwd: tempRoot,
						env: {
							...process.env,
							HOME: fakeHome,
							PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`,
						},
						stdio: "pipe",
					},
				);
				expect(readFileSync(buildMjsMarker, "utf8")).toBe("after-build");
			} finally {
				rmSync(tempRoot, { recursive: true, force: true });
			}
		},
	);

	it.skipIf(process.platform === "win32")(
		"passes --arch to build.mjs and names binaries for --target when cross-compiling",
		() => {
			const tempRoot = mkdtempSync(join(tmpdir(), "cp-prepare-target-"));
			try {
				mkdirSync(join(tempRoot, "scripts/desktop"), { recursive: true });
				mkdirSync(join(tempRoot, "dist/desktop"), { recursive: true });
				const fakeBin = join(tempRoot, "bin");
				const fakeHome = join(tempRoot, "home");
				mkdirSync(fakeBin);
				mkdirSync(fakeHome);
				const rustc = join(fakeBin, "rustc");
				writeFileSync(rustc, "#!/bin/sh\necho x86_64-apple-darwin\n");
				chmodSync(rustc, 0o755);
				copyFileSync(
					resolve(root, "scripts/desktop/prepare.mjs"),
					join(tempRoot, "scripts/desktop/prepare.mjs"),
				);
				const argsFile = join(tempRoot, "build-args.json");
				writeFileSync(
					join(tempRoot, "package.json"),
					JSON.stringify({
						name: "stub",
						private: true,
						scripts: { build: "node -e ''" },
					}),
				);
				writeFileSync(
					join(tempRoot, "scripts/desktop/build.mjs"),
					`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\n`,
				);
				for (const name of ["clockingham-palace", "cloudflared"]) {
					writeFileSync(join(tempRoot, `dist/desktop/${name}`), "");
				}
				execFileSync(
					process.execPath,
					[
						join(tempRoot, "scripts/desktop/prepare.mjs"),
						"--target",
						"aarch64-apple-darwin",
					],
					{
						cwd: tempRoot,
						env: {
							...process.env,
							HOME: fakeHome,
							PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`,
						},
						stdio: "pipe",
					},
				);
				const buildArgs = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
				expect(buildArgs).toContain("--arch");
				expect(buildArgs[buildArgs.indexOf("--arch") + 1]).toBe("arm64");
				expect(
					existsSync(
						join(
							tempRoot,
							"desktop/src-tauri/binaries/clockingham-palace-aarch64-apple-darwin",
						),
					),
				).toBe(true);
				expect(
					existsSync(
						join(
							tempRoot,
							"desktop/src-tauri/binaries/cloudflared-aarch64-apple-darwin",
						),
					),
				).toBe(true);
			} finally {
				rmSync(tempRoot, { recursive: true, force: true });
			}
		},
	);

	it("runs the workspace build before packaging in the desktop build and app scripts", () => {
		const scripts = readRootPackage().scripts ?? {};
		const desktopBuild = scripts["desktop:build"] ?? "";
		const buildAt = desktopBuild.search(/\bnpm run build(?:\s|$)/);
		const packageAt = desktopBuild.indexOf("scripts/desktop/build.mjs");
		expect(buildAt).toBeGreaterThanOrEqual(0);
		expect(packageAt).toBeGreaterThan(buildAt);

		expect(scripts["desktop:app"] ?? "").toContain("scripts/desktop/run.mjs");
		const run = readFileSync(resolve(root, "scripts/desktop/run.mjs"), "utf8");
		expect(run).toContain("scripts/desktop/prepare.mjs");
		const prepare = readFileSync(
			resolve(root, "scripts/desktop/prepare.mjs"),
			"utf8",
		);
		const prepareBuildAt = prepare.search(/\bnpm run build(?:\s|$)/);
		const preparePackageAt = prepare.indexOf("scripts/desktop/build.mjs");
		expect(prepareBuildAt).toBeGreaterThanOrEqual(0);
		expect(preparePackageAt).toBeGreaterThan(prepareBuildAt);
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
