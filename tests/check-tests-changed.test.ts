import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = resolve(
	import.meta.dirname,
	"..",
	"scripts",
	"check-tests-changed.mjs",
);

function runGuard(changedFiles: string[], prLabels: string[] = []) {
	return spawnSync(process.execPath, [scriptPath], {
		env: {
			...process.env,
			CHANGED_FILES: changedFiles.join("\n"),
			PR_LABELS: prLabels.join(","),
		},
		encoding: "utf8",
	});
}

describe("check-tests-changed script", () => {
	it("fails when source files change without test files and no no-test label", () => {
		const res = runGuard(["packages/engine/src/index.ts"]);
		expect(res.status).not.toBe(0);
	});

	it("passes when source files and test files both change", () => {
		const res = runGuard([
			"packages/engine/src/index.ts",
			"tests/repo.test.ts",
		]);
		expect(res.status).toBe(0);
	});

	it("passes when source files change without tests if the no-test label is present", () => {
		const res = runGuard(["packages/engine/src/index.ts"], ["no-test"]);
		expect(res.status).toBe(0);
	});

	it("passes when only non-source files change", () => {
		const res = runGuard(["README.md", "package.json"]);
		expect(res.status).toBe(0);
	});
});
