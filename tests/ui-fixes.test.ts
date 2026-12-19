import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const testsDir = resolve(root, "tests");

describe("M1i.1 UI fixes: screenshot tolerance", () => {
	it("uses maxDiffPixelRatio 0.01 for every screenshot assertion", () => {
		const specFiles = readdirSync(testsDir).filter((file) =>
			file.endsWith(".spec.ts"),
		);
		const violations: string[] = [];
		for (const file of specFiles) {
			const text = readFileSync(resolve(testsDir, file), "utf8");
			const calls = text.match(/toHaveScreenshot\(/g)?.length ?? 0;
			const strict = text.match(/maxDiffPixelRatio:\s*0\.01\b/g)?.length ?? 0;
			const loose = text.match(/maxDiffPixelRatio:\s*0\.06\b/g)?.length ?? 0;
			if (calls !== strict || loose > 0) {
				violations.push(
					`${file}: ${calls} screenshot calls, ${strict} at 0.01, ${loose} at 0.06`,
				);
			}
		}
		expect(violations).toEqual([]);
	});
});
