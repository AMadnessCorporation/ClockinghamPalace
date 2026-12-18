import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

describe("repo workspaces and build", () => {
	const expectedWorkspaces = [
		"packages/engine",
		"packages/host",
		"packages/client",
	];

	it("declares engine, host, and client workspaces with build scripts", () => {
		const rootPkg = JSON.parse(
			readFileSync(resolve(root, "package.json"), "utf8"),
		) as { workspaces?: string[] };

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

	it("configures Playwright screenshot baselines under tests/baselines/", () => {
		const configPath = resolve(root, "playwright.config.ts");
		expect(existsSync(configPath)).toBe(true);
		const configText = readFileSync(configPath, "utf8");
		expect(configText).toContain("tests/baselines");
	});
});
