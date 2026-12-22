import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.ts",
	globalSetup: "./tests/global-setup.ts",
	snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}-{platform}{ext}",
	projects: [
		{ name: "e2e", testIgnore: "**/relay-latency.spec.ts" },
		{ name: "audio-timing", testMatch: "**/relay-latency.spec.ts", workers: 1 },
	],
});
