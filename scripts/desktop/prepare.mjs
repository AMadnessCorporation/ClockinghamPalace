import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cargoBin = join(homedir(), ".cargo", "bin");
const env = {
	...process.env,
	PATH: `${cargoBin}${delimiter}${process.env.PATH ?? ""}`,
};

function rustc(args) {
	const result = spawnSync("rustc", args, { env, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(
			`rustc ${args.join(" ")} failed: ${result.stderr || result.error?.message}`,
		);
	}
	return result.stdout.trim();
}

function hostTriple() {
	try {
		const tuple = rustc(["--print", "host-tuple"]).split(/\s+/)[0];
		if (tuple) return tuple;
	} catch {
		// Older rustc has no --print host-tuple.
	}
	const match = rustc(["-Vv"]).match(/^host:\s*(\S+)/m);
	if (!match?.[1]) throw new Error("Could not determine Rust host triple");
	return match[1];
}

const build = spawnSync("npm", ["run", "build"], {
	cwd: root,
	env,
	stdio: "inherit",
	shell: process.platform === "win32",
});
if (build.status !== 0) {
	throw new Error(
		`npm run build failed: ${build.error?.message ?? `exit code ${build.status}`}`,
	);
}

const args = process.argv.slice(2);
const targetIndex = args.indexOf("--target");
const targetArg = targetIndex >= 0 ? args[targetIndex + 1] : undefined;
if (targetIndex >= 0 && (!targetArg || targetArg.startsWith("--"))) {
	throw new Error("Missing triple after --target");
}
const triple = targetArg ?? hostTriple();
const arch =
	{ aarch64: "arm64", x86_64: "x64" }[triple.split("-")[0]] ??
	triple.split("-")[0];

execFileSync(
	process.execPath,
	[
		join(root, "scripts/desktop/build.mjs"),
		"--out",
		"dist/desktop",
		"--arch",
		arch,
	],
	{ cwd: root, env, stdio: "inherit" },
);

const suffix = process.platform === "win32" ? ".exe" : "";
const outDir = join(root, "dist/desktop");
const binDir = join(root, "desktop/src-tauri/binaries");
mkdirSync(binDir, { recursive: true });

for (const name of ["clockingham-palace", "cloudflared"]) {
	const source = join(outDir, `${name}${suffix}`);
	if (!existsSync(source)) {
		throw new Error(`Missing ${source}; run npm run desktop:build first`);
	}
	const dest = join(binDir, `${name}-${triple}${suffix}`);
	copyFileSync(source, dest);
	if (process.platform !== "win32") chmodSync(dest, 0o755);
}
