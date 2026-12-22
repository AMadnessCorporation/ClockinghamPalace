import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.ts",
	globalSetup: "./tests/global-setup.ts",
	snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}-{platform}{ext}",
});
