import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import postject from "postject";
import { downloadTunnel } from "./tunnel.mjs";

const { inject } = postject;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outArg = outIndex >= 0 ? args[outIndex + 1] : undefined;
if (outIndex >= 0 && (!outArg || outArg.startsWith("--"))) {
	throw new Error("Missing path after --out");
}
const outDir = resolve(process.cwd(), outArg ?? "dist/desktop");
const archIndex = args.indexOf("--arch");
const archArg = archIndex >= 0 ? args[archIndex + 1] : undefined;
if (archIndex >= 0 && (!archArg || archArg.startsWith("--"))) {
	throw new Error("Missing arch after --arch");
}
const arch = archArg ?? process.arch;

function walk(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	)) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...walk(full));
		else if (entry.isFile()) files.push(full);
	}
	return files;
}

function toPosix(path) {
	return path.split(sep).join("/");
}

const clientDist = join(root, "packages/client/dist");
const packDir = join(root, "packs/issues-arising");
const hostEntry = join(root, "packages/host/dist/cli.js");
for (const [label, path] of [
	["client build", join(clientDist, "index.html")],
	["host build", hostEntry],
	["seed pack", join(packDir, "pack.json")],
]) {
	if (!existsSync(path)) {
		throw new Error(`Missing ${label} at ${path}; run npm run build first`);
	}
}

mkdirSync(outDir, { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), "cp-desktop-build-"));
try {
	const assets = {};
	const clientFiles = walk(clientDist).map((file) =>
		toPosix(relative(clientDist, file)),
	);
	for (const rel of clientFiles) {
		assets[`client/${rel}`] = join(clientDist, rel);
	}
	const packFiles = walk(packDir).map((file) => toPosix(relative(packDir, file)));
	for (const rel of packFiles) {
		assets[`pack/${rel}`] = join(packDir, rel);
	}
	const indexFile = join(workDir, "asset-index.json");
	writeFileSync(indexFile, JSON.stringify({ client: clientFiles, pack: packFiles }));
	assets["asset-index.json"] = indexFile;

	const bundlePath = join(workDir, "host.cjs");
	await build({
		entryPoints: [hostEntry],
		bundle: true,
		platform: "node",
		format: "cjs",
		target: "node22",
		outfile: bundlePath,
		define: {
			"import.meta.url": JSON.stringify(pathToFileURL(hostEntry).href),
		},
		logLevel: "silent",
	});

	const blobPath = join(workDir, "sea-prep.blob");
	const seaConfigPath = join(workDir, "sea-config.json");
	writeFileSync(
		seaConfigPath,
		JSON.stringify({
			main: bundlePath,
			output: blobPath,
			disableExperimentalSEAWarning: true,
			useSnapshot: false,
			useCodeCache: false,
			assets,
		}),
	);
	execFileSync(
		process.execPath,
		["--experimental-sea-config", seaConfigPath],
		{ cwd: root, stdio: "pipe" },
	);

	const hostName =
		process.platform === "win32" ? "clockingham-palace.exe" : "clockingham-palace";
	const hostExe = join(outDir, hostName);
	if (arch === process.arch) {
		copyFileSync(process.execPath, hostExe);
	} else {
		const base = `node-${process.version}-${process.platform}-${arch}`;
		const tarball = join(workDir, `${base}.tar.gz`);
		const url = `https://nodejs.org/dist/${process.version}/${base}.tar.gz`;
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to download ${url}: ${response.status}`);
		}
		writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
		const extractDir = join(workDir, "node");
		mkdirSync(extractDir, { recursive: true });
		execFileSync(
			"tar",
			[
				"-xzf",
				tarball,
				"-C",
				extractDir,
				"--strip-components=1",
				`${base}/bin/node`,
			],
			{ stdio: "pipe" },
		);
		copyFileSync(join(extractDir, "bin/node"), hostExe);
	}
	if (process.platform !== "win32") chmodSync(hostExe, 0o755);
	if (process.platform === "darwin") {
		try {
			execFileSync("codesign", ["--remove-signature", hostExe], {
				stdio: "pipe",
			});
		} catch {
			// The copied Node binary may already be unsigned.
		}
	}
	await inject(hostExe, "NODE_SEA_BLOB", readFileSync(blobPath), {
		sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
		machoSegmentName: "NODE_SEA",
	});
	if (process.platform === "darwin") {
		execFileSync("codesign", ["--sign", "-", hostExe], { stdio: "pipe" });
	}

	const manifest = JSON.parse(
		readFileSync(join(root, "desktop/tunnel.json"), "utf8"),
	);
	const target = `${process.platform}-${arch}`;
	await downloadTunnel(target, outDir, {
		manifest,
		baseUrl: "https://github.com/cloudflare/cloudflared/releases/download",
	});
	mkdirSync(join(outDir, "licenses"), { recursive: true });
	copyFileSync(
		join(root, "desktop/licenses/cloudflared-LICENSE"),
		join(outDir, "licenses/cloudflared-LICENSE"),
	);
} finally {
	rmSync(workDir, { recursive: true, force: true });
}
