import { defineConfig } from "@playwright/test";
import { launchArgs } from "./tests/helpers/launch.js";

const pictures = process.env.PICTURES === "1" || process.env.CI === "true";

export default defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.ts",
	globalSetup: "./tests/global-setup.ts",
	snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}-{platform}{ext}",
	ignoreSnapshots: !pictures,
	// The ten slowest spec files, so the next speed-up has a target.
	reportSlowTests: { max: 10, threshold: 0 },
	use: { launchOptions: { args: launchArgs } },
	expect: {
		toHaveScreenshot: {
			// Linux headless Chromium can leave stale tiles in the phone bottom bar
			// until the table view is put on its own compositor layer.
			stylePath: "./tests/screenshot-style.css",
		},
	},
	projects: [
		{ name: "e2e", testIgnore: "**/relay-latency.spec.ts" },
		{ name: "audio-timing", testMatch: "**/relay-latency.spec.ts", workers: 1 },
	],
});
