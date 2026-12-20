import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export default function globalSetup(): void {
	execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
}
