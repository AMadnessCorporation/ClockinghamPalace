import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@clockingham/palace-engine": resolve(
				import.meta.dirname,
				"packages/engine/src/index.ts",
			),
		},
	},
	test: {
		include: ["tests/**/*.test.ts"],
		fileParallelism: false,
	},
});
