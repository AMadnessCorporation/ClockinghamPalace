import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cargoBin = join(homedir(), ".cargo", "bin");
const env = {
	...process.env,
	PATH: `${cargoBin}${delimiter}${process.env.PATH ?? ""}`,
};

const prepare = spawnSync(
	process.execPath,
	[join(root, "scripts/desktop/prepare.mjs")],
	{ cwd: root, env, stdio: "inherit" },
);
if (prepare.status !== 0) process.exit(prepare.status ?? 1);

const run = spawnSync(
	"cargo",
	["run", "--manifest-path", join(root, "desktop/src-tauri/Cargo.toml")],
	{ cwd: root, env, stdio: "inherit" },
);
if (run.error) {
	console.error(run.error.message);
	process.exit(1);
}
process.exit(run.status ?? 1);
