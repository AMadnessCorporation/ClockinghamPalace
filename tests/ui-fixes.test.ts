import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const testsDir = resolve(root, "tests");

describe("screenshot comparison allows at most 20 differing pixels", () => {
	it("sets maxDiffPixels 20 with no maxDiffPixelRatio for every screenshot assertion", () => {
		const specFiles = readdirSync(testsDir).filter((file) =>
			file.endsWith(".spec.ts"),
		);
		const violations: string[] = [];
		for (const file of specFiles) {
			const text = readFileSync(resolve(testsDir, file), "utf8");
			const calls = text.match(/toHaveScreenshot\(/g)?.length ?? 0;
			const pixelOptions = text.match(/maxDiffPixels\s*:/g)?.length ?? 0;
			const pixels = text.match(/maxDiffPixels:\s*20(?![\d.])/g)?.length ?? 0;
			const ratios = text.match(/maxDiffPixelRatio\s*:/g)?.length ?? 0;
			if (calls !== pixels || pixelOptions !== pixels || ratios > 0) {
				violations.push(
					`${file}: ${calls} screenshot calls, ${pixels} with maxDiffPixels: 20, ${pixelOptions} maxDiffPixels entries, ${ratios} maxDiffPixelRatio entries`,
				);
			}
		}
		expect(violations).toEqual([]);
	});
});
