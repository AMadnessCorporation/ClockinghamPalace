import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	testMatch: "**/*.spec.ts",
	snapshotPathTemplate: "tests/baselines/{testFileName}/{arg}{ext}",
});
