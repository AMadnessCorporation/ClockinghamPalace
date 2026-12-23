import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { launchArgs, webkitLaunchOptions } from "./helpers/launch.js";

const root = resolve(import.meta.dirname, "..");

describe("test infrastructure build and isolation", () => {
	it("builds dist once before Playwright workers start", () => {
		const config = readFileSync(
			resolve(root, "playwright.config.ts"),
			"utf8",
		);
		const match = config.match(
			/globalSetup\s*:\s*["'`]([^"'`]+)["'`]/,
		);
		expect(match?.[1], "playwright.config.ts must set globalSetup").toBeTruthy();
		const setupPath = resolve(root, match?.[1] ?? "");
		expect(existsSync(setupPath), `${match?.[1]} should exist`).toBe(true);
		const setupText = readFileSync(setupPath, "utf8");
		expect(setupText).toMatch(
			/npm\s+run\s+build|["']run["'][\s\S]{0,40}["']build["']/,
		);

		const specDir = resolve(root, "tests");
		const specFiles = readdirSync(specDir).filter((file) =>
			file.endsWith(".spec.ts"),
		);
		const rebuilding = specFiles.filter((file) => {
			const text = readFileSync(resolve(specDir, file), "utf8");
			return (
				/["']npm["'][\s\S]{0,120}["']run["'][\s\S]{0,40}["']build["']/.test(
					text,
				) || /\bnpm\s+run\s+build\b/.test(text)
			);
		});
		expect(
			rebuilding,
			"spec files must not rebuild dist during Playwright runs",
		).toEqual([]);
	});

	it("runs unit test files one at a time so they cannot race on dist", () => {
		const config = readFileSync(resolve(root, "vitest.config.ts"), "utf8");
		expect(config).toMatch(/fileParallelism\s*:\s*false/);
	});

	it("mutes every browser so tests make no sound", () => {
		expect(launchArgs).toContain("--mute-audio");
		expect(webkitLaunchOptions.args).toEqual([]);

		const config = readFileSync(resolve(root, "playwright.config.ts"), "utf8");
		expect(config).toContain("launchArgs");

		const specDir = resolve(root, "tests");
		const specFiles = readdirSync(specDir).filter((file) =>
			file.endsWith(".spec.ts"),
		);
		const unshared = specFiles.filter((file) => {
			const text = readFileSync(resolve(specDir, file), "utf8");
			return (
				/launchOptions\s*:/.test(text) && !/helpers\/launch\.js/.test(text)
			);
		});
		expect(
			unshared,
			"a spec's launchOptions replaces the config's, so it must use launchArgs",
		).toEqual([]);	});

	it("the table driver acts only through real clicks and typing on the page", () => {
		const driverPath = resolve(root, "tests/helpers/table.ts");
		expect(existsSync(driverPath), "tests/helpers/table.ts should exist").toBe(
			true,
		);
		const driver = readFileSync(driverPath, "utf8");
		for (const direct of [
			/new WebSocket/,
			/\.send\(/,
			/\bfetch\(/,
			/\/api\//,
			/\.evaluate(All)?\(/,
		]) {
			expect(driver, `driver must not match ${direct}`).not.toMatch(direct);
		}
	});

	it("the specs rewritten onto the table driver send no commands or frames directly", () => {
		for (const file of [
			"dom-morphing.spec.ts",
			"shrouds-phase-menu.spec.ts",
			"ui-fixes.spec.ts",
		]) {
			const text = readFileSync(resolve(root, "tests", file), "utf8");
			expect(text, `${file} must use the driver`).toMatch(
				/helpers\/table\.js/,
			);
			for (const direct of [
				/\/seats\/claim/,
				/\/seats\/character/,
				/assignCharacterOnBoard/,
			]) {
				expect(text, `${file} must not match ${direct}`).not.toMatch(direct);
			}
			// The page's Kill publishes a shroud at once, so the one direct
			// command left is the night shroud that stays untold until dawn.
			const probes = [...text.matchAll(/await wsCommand\(/g)];
			expect(probes, `${file} sends at most one command directly`).toHaveLength(
				file === "shrouds-phase-menu.spec.ts" ? 1 : 0,
			);
			if (probes[0]) {
				expect(text.slice(probes[0].index)).toMatch(/"shroud\.set"/);
			}
		}
	});

	it("docs/testing.md names the table driver as the way to write a test with more than one person", () => {
		const doc = readFileSync(resolve(root, "docs/testing.md"), "utf8");
		expect(doc).toMatch(/tests\/helpers\/table\.ts/);
		expect(doc).toMatch(/startTable/);
	});
});
