import { defineConfig } from "@playwright/test";

const pictures = process.env.PICTURES === "1" || process.env.CI === "true";

export default defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.ts",
	globalSetup: "./tests/global-setup.ts",
	snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}-{platform}{ext}",
	ignoreSnapshots: !pictures,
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
