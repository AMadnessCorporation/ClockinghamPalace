#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const specs = readdirSync(resolve(root, "tests"))
	.filter((file) => file.endsWith(".spec.ts"))
	.filter((file) =>
		readFileSync(resolve(root, "tests", file), "utf8").includes(
			"toHaveScreenshot(",
		),
	)
	.map((file) => `tests/${file}`);

if (process.argv.includes("--list")) {
	for (const spec of specs) console.log(spec);
	process.exit(0);
}

const extra = process.argv.slice(2);
const image = "mcr.microsoft.com/playwright:v1.66.1-noble";
const volume = "clockingham-playwright-node-modules";
const mounts = [`-v ${root}:/work`, `-v ${volume}:/work/node_modules`];

execFileSync(
	"docker",
	[
		"run",
		"--rm",
		"--init",
		...mounts.flatMap((mount) => mount.split(" ")),
		"-w",
		"/work",
		"-e",
		"PICTURES=1",
		image,
		"sh",
		"-c",
		"if [ ! node_modules/.package-lock.json -nt package-lock.json ]; then npm ci || exit 1; fi; exec npx playwright test \"$@\"",
		"sh",
		...specs,
		...extra,
	],
	{ stdio: "inherit" },
);
