import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import config from "../playwright.config.js";

const root = resolve(import.meta.dirname, "..");

type RootPackage = {
	workspaces?: string[];
	scripts?: Record<string, string>;
	engines?: { node?: string };
};

function readRootPackage(): RootPackage {
	return JSON.parse(
		readFileSync(resolve(root, "package.json"), "utf8"),
	) as RootPackage;
}

describe("repo workspaces and build", () => {
	const expectedWorkspaces = [
		"packages/engine",
		"packages/host",
		"packages/client",
	];

	it("declares engine, host, and client workspaces with build scripts", () => {
		const rootPkg = readRootPackage();

		expect(rootPkg.workspaces).toEqual(
			expect.arrayContaining(expectedWorkspaces),
		);

		for (const ws of expectedWorkspaces) {
			const pkgPath = resolve(root, ws, "package.json");
			expect(existsSync(pkgPath), `${ws}/package.json should exist`).toBe(true);
			const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
				scripts?: Record<string, string>;
			};
			expect(
				pkg.scripts?.build,
				`${ws} should define a build script`,
			).toBeTruthy();
		}
	});

	it("builds all workspaces with npm run build", () => {
		expect(() => {
			execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
		}).not.toThrow();
	});

	it("lists the 15 slowest spec files after a run", () => {
		expect(config.reportSlowTests).toEqual({ max: 15, threshold: 0 });
	});

	it("configures Playwright screenshot baselines under tests/baselines/", () => {
		const configPath = resolve(root, "playwright.config.ts");
		expect(existsSync(configPath)).toBe(true);
		const configText = readFileSync(configPath, "utf8");
		expect(configText).toContain(
			'snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}-{platform}{ext}"',
		);
	});

	it("runs the audio timing spec in its own project with one worker", () => {
		const projects = config.projects ?? [];
		const timing = projects.find((project) =>
			String(project.testMatch).includes("relay-latency"),
		);
		expect(timing?.workers).toBe(1);
		// A one-worker project still shares the run with other specs; the lock is what
		// keeps the timing test alone.
		const spec = readFileSync(
			resolve(root, "tests/relay-latency.spec.ts"),
			"utf8",
		);
		expect(spec).toContain('lock: "-exclusive-"');
		for (const project of projects) {
			if (project !== timing) {
				expect(String(project.testIgnore)).toContain("relay-latency");
			}
		}
	});

	const trackedBaselines = () =>
		execFileSync("git", ["-c", "safe.directory=*", "ls-files", "tests/baselines"], {
			cwd: root,
			encoding: "utf8",
		})
			.split("\n")
			.filter((file) => file.endsWith(".png"));

	it("keeps only the Linux picture set", () => {
		const files = trackedBaselines();
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) expect(file, file).toMatch(/-linux\.png$/);
	});

	for (const doc of ["docs/testing.md", "docs/ci.md", "README.md"]) {
		it(`${doc} describes pictures made and compared in one image`, () => {
			// Backticks and bold marks are layout, not wording.
			const text = readFileSync(resolve(root, doc), "utf8")
				.replaceAll(/[*`]/g, "")
				.replaceAll(/\s+/g, " ");
			expect(text).not.toMatch(/kept per platform|on its own platform/i);
			expect(text).toContain("npm run test:screens");
			expect(text).toMatch(/docker/i);
			expect(text).toContain("update-pictures");
			expect(text).toContain("--update-snapshots");
		});
	}

	it("skips picture comparisons outside the picture image and CI", async () => {
		const load = async (env: Record<string, string>) => {
			delete process.env.PICTURES;
			delete process.env.CI;
			Object.assign(process.env, env);
			vi.resetModules();
			const fresh = (await import("../playwright.config.js")).default;
			return fresh.ignoreSnapshots;
		};
		expect(await load({})).toBe(true);
		expect(await load({ PICTURES: "1" })).toBeFalsy();
		expect(await load({ CI: "true" })).toBeFalsy();
		delete process.env.PICTURES;
		delete process.env.CI;
		vi.resetModules();
	});

	it("test:screens runs every spec that takes a picture inside the Playwright image", () => {
		const scriptPath = resolve(root, "scripts/screens.mjs");
		expect(existsSync(scriptPath)).toBe(true);
		expect(readRootPackage().scripts?.["test:screens"]).toMatch(
			/scripts\/screens\.mjs/,
		);

		const listed = execFileSync(
			process.execPath,
			[scriptPath, "--list"],
			{ cwd: root, encoding: "utf8" },
		)
			.split("\n")
			.filter(Boolean);
		const expected = readdirSync(resolve(root, "tests"))
			.filter((file) => file.endsWith(".spec.ts"))
			.filter((file) =>
				readFileSync(resolve(root, "tests", file), "utf8").includes(
					"toHaveScreenshot(",
				),
			)
			.map((file) => `tests/${file}`);
		expect(listed.length).toBeGreaterThan(0);
		expect(listed).toEqual(expected);

		const script = readFileSync(scriptPath, "utf8");
		const image = script.match(/mcr\.microsoft\.com\/playwright:(\S+?)["'`]/)?.[1];
		const playwrightVersion = JSON.parse(
			readFileSync(
				resolve(root, "node_modules/@playwright/test/package.json"),
				"utf8",
			),
		).version;
		expect(image).toBe(`v${playwrightVersion}-noble`);
		expect(script).toMatch(/-v\s+\S+:[\w/]+node_modules/);
	});

	it("declares Node 22.5 or newer in root package.json engines", () => {
		expect(readRootPackage().engines?.node).toBe(">=22.5");
	});

	it("defines a root start script that runs the host with the tunnel on", () => {
		const start = readRootPackage().scripts?.start;
		expect(start).toBeTruthy();
		expect(start).toMatch(/packages\/host\/dist\/cli\.js/);
		expect(start).toMatch(/--tunnel/);
	});

	it("defines start with no TURN and start:turn with the tunnel and TURN", () => {
		const scripts = readRootPackage().scripts ?? {};
		expect(scripts.start).toBeTruthy();
		expect(scripts.start).toMatch(/packages\/host\/dist\/cli\.js/);
		expect(scripts.start).toMatch(/(^|\s)--tunnel(\s|$)/);
		expect(scripts.start).not.toMatch(/(^|\s)--turn(\s|$)/);
		expect(scripts["start:turn"]).toBeTruthy();
		expect(scripts["start:turn"]).toMatch(/packages\/host\/dist\/cli\.js/);
		expect(scripts["start:turn"]).toMatch(/(^|\s)--tunnel(\s|$)/);
		expect(scripts["start:turn"]).toMatch(/(^|\s)--turn(\s|$)/);
	});

	it("host prints a clear message and exits on an older Node instead of crashing on node:sqlite", () => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
		const dir = mkdtempSync(join(tmpdir(), "old-node-"));
		try {
			const preload = join(dir, "old-node.mjs");
			writeFileSync(
				preload,
				`import { registerHooks } from "node:module";
Object.defineProperty(process.versions, "node", { value: "22.4.0" });
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "node:sqlite") {
			throw new Error("Cannot find module 'node:sqlite'");
		}
		return nextResolve(specifier, context);
	},
});
`,
			);
			const res = spawnSync(
				process.execPath,
				[
					"--import",
					preload,
					resolve(root, "packages", "host", "dist", "cli.js"),
					"--port",
					"0",
				],
				{ cwd: root, encoding: "utf8", timeout: 15_000 },
			);
			expect(res.error).toBeUndefined();
			expect(res.signal).toBeNull();
			const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
			expect(res.status).not.toBe(0);
			expect(output).toMatch(/Node/i);
			expect(output).toMatch(/22\.5/);
			expect(output).not.toContain("Cannot find module 'node:sqlite'");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("testing rules", () => {
	const agents = readFileSync(resolve(root, "AGENTS.md"), "utf8");
	const testing = readFileSync(resolve(root, "docs/testing.md"), "utf8");
	const rules: Array<[string, RegExp]> = [
		["engine and host tests first", /engine and host changes:[^.]*tests first, [^.]*committed on their own, then code/i],
		["interface built then clicked", /interface changes: build first, then a real-click test/i],
		["lowest level", /lowest level that would catch the bug/i],
		["real clicks, never commands", /real clicks and typing \([^)]*\), never by sending commands/i],
		["no repeated tests", /don't repeat a test across sizes, seat counts or audio modes unless the code path differs/i],
		["no fixed waits", /no fixed waits/i],
		["no new screenshot", /no new screenshot unless the chunk names a key screen/i],
		["browser suite under 5 minutes", /stays under 5 minutes/i],
		["30 seconds of browser time", /more than 30 seconds of browser time removes as much, or says why it can't/i],
		["playtest bugs", /every playtest bug gets a regression test at the lowest level that reproduces it/i],
	];
	for (const [name, rule] of rules) {
		it(`AGENTS.md and docs/testing.md agree on: ${name}`, () => {
			expect(agents).toMatch(rule);
			expect(testing).toMatch(rule);
		});
	}

	it("tells agents to run their own spec files while working and the full suite before merging", () => {
		expect(testing).toMatch(/only the spec files for what they changed/i);
		expect(testing).toMatch(/full suite once before merging/i);
	});

	it("says the browser suite is kept small on purpose", () => {
		expect(testing).toMatch(/kept small on purpose/i);
	});
});

describe("README run instructions", () => {
	const readme = () => readFileSync(resolve(root, "README.md"), "utf8");

	it("explains the project and its requirements", () => {
		const text = readme();
		expect(text).toMatch(/Clockingham\s*Palace/i);
		expect(text).toMatch(/storyteller/i);
		expect(text).toMatch(/social deduction/i);
		expect(text).toMatch(/22\.5/);
		expect(text).toMatch(/cloudflared/i);
		expect(text).toMatch(/\bssh\b/i);
		expect(text).toMatch(/no account|without an account/i);
	});

	it("names the start script and the commands before it", () => {
		const text = readme();
		expect(text).toContain("npm ci");
		expect(text).toContain("npm run build");
		expect(text).toMatch(/npm (run )?start/);
	});

	it("documents the flags, TURN options, links and phone joining", () => {
		const text = readme();
		for (const flag of [
			"--port",
			"--data-dir",
			"--name",
			"--seats",
			"--stun",
			"--turn-url",
			"--turn-user",
			"--turn-pass",
		]) {
			expect(text, flag).toContain(flag);
		}
		for (const envName of [
			"TURN_URLS",
			"TURN_USERNAME",
			"TURN_CREDENTIAL",
			"TURN_KEY_ID",
			"TURN_KEY_API_TOKEN",
		]) {
			expect(text, envName).toContain(envName);
		}
		expect(text).toContain("Join link");
		expect(text).toContain("Host link");
		expect(text).toMatch(/phone/i);
	});

	it("shows a sample .env with the TURN options, says it is never committed, and explains both start scripts", () => {
		const text = readme();
		expect(text).toMatch(/\.env/);
		expect(text).toMatch(/never committed/i);
		expect(text).toMatch(/TURN_KEY_ID/);
		expect(text).toMatch(/TURN_KEY_API_TOKEN/);
		expect(text).toMatch(/TURN_URLS/);
		expect(text).toMatch(/TURN_USERNAME/);
		expect(text).toMatch(/TURN_CREDENTIAL/);
		expect(text).toMatch(/npm (run )?start/);
		expect(text).toMatch(/npm run start:turn/);
	});
});
