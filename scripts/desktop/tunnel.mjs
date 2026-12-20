import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function findFile(dir, name) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			const found = findFile(full, name);
			if (found) return found;
		} else if (entry.name === name) {
			return full;
		}
	}
	return null;
}

export async function downloadTunnel(target, destDir, { manifest, baseUrl }) {
	const entry = manifest?.targets?.[target];
	if (!entry) {
		throw new Error(`Unsupported tunnel target: ${target}`);
	}
	const url = `${baseUrl.replace(/\/+$/, "")}/${manifest.version}/${entry.asset}`;
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(
			`Could not download ${entry.asset}: HTTP ${response.status}`,
		);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	const actual = createHash("sha256").update(bytes).digest("hex");
	if (actual !== entry.sha256) {
		throw new Error(
			`Checksum mismatch (sha256) for ${entry.asset}: expected ${entry.sha256}, got ${actual}`,
		);
	}
	mkdirSync(destDir, { recursive: true });
	const outName = target.startsWith("win32")
		? "cloudflared.exe"
		: "cloudflared";
	const finalPath = join(destDir, outName);
	const tempPath = join(destDir, `.${outName}.tmp`);
	let extractDir = null;
	try {
		let binary = bytes;
		if (entry.asset.endsWith(".tgz")) {
			extractDir = mkdtempSync(join(tmpdir(), "cp-tunnel-"));
			const archive = join(extractDir, entry.asset);
			writeFileSync(archive, bytes);
			execFileSync("tar", ["-xzf", archive, "-C", extractDir], {
				stdio: "pipe",
			});
			const rootBinary = join(extractDir, "cloudflared");
			const extracted = existsSync(rootBinary)
				? rootBinary
				: findFile(extractDir, "cloudflared");
			if (!extracted) {
				throw new Error(`Could not find cloudflared in ${entry.asset}`);
			}
			binary = readFileSync(extracted);
		}
		writeFileSync(tempPath, binary);
		if (process.platform !== "win32") chmodSync(tempPath, 0o755);
		renameSync(tempPath, finalPath);
		return finalPath;
	} catch (error) {
		rmSync(tempPath, { force: true });
		throw error;
	} finally {
		if (extractDir) rmSync(extractDir, { recursive: true, force: true });
	}
}
