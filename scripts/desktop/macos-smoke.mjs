import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const srcTauri = join(root, "desktop/src-tauri");
const releaseMacOS =
	JSON.parse(
		readFileSync(join(root, "desktop/tauri.release.conf.json"), "utf8"),
	).bundle?.macOS ?? {};
const cargoBin = join(homedir(), ".cargo", "bin");
const baseEnv = {
	...process.env,
	PATH: `${cargoBin}${delimiter}${process.env.PATH ?? ""}`,
};
const TRANSLOCATION_MESSAGE =
	"Move Clockingham Palace to Applications before updates can install.";
const MANIFEST_URL =
	"https://github.com/AMadnessCorporation/ClockinghamPalace/releases/latest/download/latest.json";

function run(command, args, options = {}) {
	const result = spawnSync(command, args, {
		cwd: root,
		env: baseEnv,
		stdio: "inherit",
		...options,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(" ")} exited ${result.status}`);
	}
	return result;
}

function capture(command, args, options = {}) {
	const result = spawnSync(command, args, {
		cwd: root,
		env: baseEnv,
		encoding: "utf8",
		...options,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.join(" ")} exited ${result.status}: ${result.stderr ?? ""}`,
		);
	}
	return result;
}

function tauri(args, env = baseEnv) {
	run("npx", ["--yes", "@tauri-apps/cli@2", ...args], { env });
}

function walkFiles(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(path, out);
		else if (entry.isFile()) out.push(path);
	}
	return out;
}

function delay(ms) {
	return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitUntil(predicate, timeoutMs, label) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (predicate()) return;
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await delay(100);
	}
}

function findApp(dir) {
	const matches = [];
	for (const entry of readdirSync(dir)) {
		if (entry.endsWith(".app")) matches.push(join(dir, entry));
	}
	if (!matches[0]) throw new Error(`No .app bundle found in ${dir}`);
	return matches[0];
}

function appExecutable(appPath) {
	const plist = join(appPath, "Contents", "Info.plist");
	const result = spawnSync(
		"plutil",
		["-extract", "CFBundleExecutable", "raw", "-o", "-", plist],
		{ encoding: "utf8" },
	);
	const name = result.status === 0 ? result.stdout.trim() : "";
	if (name) return join(appPath, "Contents", "MacOS", name);
	const dir = join(appPath, "Contents", "MacOS");
	const first = readdirSync(dir).find((entry) =>
		statSync(join(dir, entry)).isFile(),
	);
	if (!first) throw new Error(`No executable inside ${appPath}`);
	return join(dir, first);
}

function setupSigning(tempDir) {
	const envKey = process.env.TAURI_SIGNING_PRIVATE_KEY;
	if (envKey && envKey.trim()) {
		const isPath =
			envKey.length < 260 && !envKey.includes("\n") && existsSync(envKey);
		const privateKey = isPath
			? readFileSync(envKey, "utf8").trim()
			: envKey.trim();
		const keyFilePath = join(tempDir, "signing.key");
		writeFileSync(keyFilePath, privateKey, { mode: 0o600 });
		chmodSync(keyFilePath, 0o600);
		return {
			buildEnv: {
				...baseEnv,
				TAURI_SIGNING_PRIVATE_KEY: envKey,
				TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
					process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
			},
			keyFilePath,
			pubkey: null,
		};
	}
	const keyPath = join(tempDir, "smoke-signing.key");
	const password = "cp-macos-smoke-local";
	run("npx", [
		"--yes",
		"@tauri-apps/cli@2",
		"signer",
		"generate",
		"-w",
		keyPath,
		"-p",
		password,
		"--ci",
	]);
	const pubkey = readFileSync(`${keyPath}.pub`, "utf8").trim();
	chmodSync(keyPath, 0o600);
	return {
		buildEnv: {
			...baseEnv,
			TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, "utf8").trim(),
			TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
		},
		keyFilePath: keyPath,
		pubkey,
	};
}

function writeConfig(tempDir, name, version, artifacts, pubkey) {
	const macOS = { ...releaseMacOS, signingIdentity: "-" };
	if (typeof macOS.entitlements === "string" && !isAbsolute(macOS.entitlements)) {
		macOS.entitlements = join(srcTauri, macOS.entitlements);
	}
	const config = {
		version,
		bundle: {
			active: true,
			targets: ["app"],
			createUpdaterArtifacts: artifacts,
			icon: [],
			externalBin: ["binaries/clockingham-palace", "binaries/cloudflared"],
			macOS,
		},
	};
	if (pubkey) {
		config.plugins = {
			updater: { pubkey, endpoints: [MANIFEST_URL] },
		};
	}
	const path = join(tempDir, name);
	writeFileSync(path, JSON.stringify(config));
	return path;
}

function buildApp(tempDir, signing, version, artifacts) {
	const bundleDir = join(srcTauri, "target/debug/bundle/macos");
	rmSync(bundleDir, { recursive: true, force: true });
	const config = writeConfig(
		tempDir,
		`tauri-${version}.json`,
		version,
		artifacts,
		signing.pubkey,
	);
	const env = { ...signing.buildEnv, CI: "1" };
	tauri(
		[
			"build",
			"--debug",
			"--ci",
			"--bundles",
			"app",
			"--config",
			config,
		],
		env,
	);
	const app = findApp(join(srcTauri, "target/debug/bundle/macos"));
	return app;
}

async function checkBundledHostStarts(appPath, tempDir, label) {
	const hostExe = join(appPath, "Contents", "MacOS", "clockingham-palace");
	if (!existsSync(hostExe)) {
		throw new Error(`${label}: bundled host missing at ${hostExe}`);
	}
	const home = join(tempDir, `host-home-${label}`);
	const xdg = join(tempDir, `host-xdg-${label}`);
	mkdirSync(home, { recursive: true });
	mkdirSync(xdg, { recursive: true });
	const env = { ...baseEnv, HOME: home, USERPROFILE: home, XDG_DATA_HOME: xdg };
	for (const key of [
		"PORT",
		"DATA_DIR",
		"NODE_OPTIONS",
		"CLOUDFLARED_BIN",
		"LOCALHOST_RUN_BIN",
		"TURN_URL",
		"TURN_URLS",
		"TURN_USERNAME",
		"TURN_CREDENTIAL",
		"TURN_KEY_ID",
		"TURN_KEY_API_TOKEN",
		"CLOCKINGHAM_EXIT_ON_STDIN_CLOSE",
		"CLOCKINGHAM_FAKE_HOST_EXIT",
	]) {
		delete env[key];
	}
	const tableName = `Smoke ${label}`;
	const child = spawn(hostExe, ["--port", "0", "--name", tableName], {
		cwd: home,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let log = "";
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk) => {
		log += chunk;
	});
	child.stderr?.on("data", (chunk) => {
		log += chunk;
	});
	try {
		const deadline = Date.now() + 20_000;
		while (
			!/Join link: /.test(log) &&
			child.exitCode === null &&
			child.signalCode === null &&
			Date.now() < deadline
		) {
			await delay(100);
		}
		if (child.exitCode !== null || child.signalCode !== null) {
			throw new Error(
				`${label}: bundled host exited before starting a table (code ${child.exitCode}, signal ${child.signalCode}).\nOutput:\n${log}`,
			);
		}
		const join = log.match(
			/Join link: (http:\/\/127\.0\.0\.1:\d+)\/t\/(\S+)/,
		);
		if (!join) {
			throw new Error(
				`${label}: bundled host did not print a join link.\nOutput:\n${log}`,
			);
		}
		const response = await fetch(`${join[1]}/api/launch`);
		if (response.status !== 200) {
			throw new Error(
				`${label}: bundled host /api/launch returned ${response.status}`,
			);
		}
		const launch = (await response.json());
		if (launch.tableName !== tableName) {
			throw new Error(
				`${label}: bundled host reported table name ${launch.tableName}`,
			);
		}
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			const exited = new Promise((resolveExit) => {
				child.once("exit", () => resolveExit());
			});
			child.kill("SIGTERM");
			await Promise.race([
				exited,
				delay(5_000).then(() => {
					child.kill("SIGKILL");
					return exited;
				}),
			]);
		}
	}
}

async function checkTranslocation(tempDir, app010) {
	const relocatedDir = join(
		tempDir,
		"AppTranslocation",
		randomUUID(),
		"d",
	);
	mkdirSync(relocatedDir, { recursive: true });
	const relocated = join(relocatedDir, "Clockingham Palace.app");
	cpSync(app010, relocated, { recursive: true, verbatimSymlinks: true });
	// The copy is marked quarantined and placed at the read-only-style AppTranslocation
	// path macOS uses for a quarantined app launched outside Applications.
	const stamp = Math.floor(Date.now() / 1000).toString(16);
	const quarantine = `0081;${stamp};ClockinghamPalaceSmoke;`;
	capture("xattr", [
		"-w",
		"-r",
		"com.apple.quarantine",
		quarantine,
		relocated,
	]);
	const stored = capture("xattr", [
		"-p",
		"com.apple.quarantine",
		relocated,
	]).stdout.trim();
	if (!stored.includes(quarantine)) {
		throw new Error(
			`Expected quarantine attribute ${quarantine} on the copy, got ${stored}`,
		);
	}
	// Gatekeeper blocks direct execution of a quarantined bundle without interactive
	// approval, so after verifying the attribute clear it from the bundle root and
	// executable before launching directly; the rest of the copy stays quarantined.
	const relocatedExe = appExecutable(relocated);
	capture("xattr", ["-d", "com.apple.quarantine", relocated]);
	capture("xattr", ["-d", "com.apple.quarantine", relocatedExe]);
	const relocatedRun = spawnSync(relocatedExe, ["--smoke-translocation"], {
		encoding: "utf8",
		timeout: 30_000,
	});
	if (
		relocatedRun.status !== 0 ||
		!relocatedRun.stdout.includes(TRANSLOCATION_MESSAGE)
	) {
		throw new Error(
			`Copy under AppTranslocation did not report the translocation message.\nstatus: ${relocatedRun.status} error: ${relocatedRun.error?.message ?? ""}\nstdout: ${relocatedRun.stdout}\nstderr: ${relocatedRun.stderr}`,
		);
	}
	const normalRun = spawnSync(
		appExecutable(app010),
		["--smoke-translocation"],
		{ encoding: "utf8", timeout: 30_000 },
	);
	if (normalRun.status !== 0 || !normalRun.stdout.includes("not translocated")) {
		throw new Error(
			`Installed app did not report not translocated.\nstdout: ${normalRun.stdout}\nstderr: ${normalRun.stderr}`,
		);
	}
}

async function checkUpdater(tempDir, signing, app010) {
	const app020 = buildApp(tempDir, signing, "0.2.0", true);
	expectVersionInBundle(app020, "0.2.0");
	const bundleDir = join(srcTauri, "target/debug/bundle/macos");
	const files = walkFiles(bundleDir);
	const artifact = files.find((file) =>
		file.endsWith(".app.tar.gz"),
	);
	if (!artifact) {
		throw new Error(`Signed updater artifact not found in ${bundleDir}`);
	}
	const signaturePath = `${artifact}.sig`;
	rmSync(signaturePath, { force: true });
	const signEnv = { ...signing.buildEnv };
	delete signEnv.TAURI_SIGNING_PRIVATE_KEY;
	delete signEnv.TAURI_SIGNING_PRIVATE_KEY_PATH;
	tauri(
		[
			"signer",
			"sign",
			"--private-key-path",
			signing.keyFilePath,
			"--app-version",
			"0.2.0",
			artifact,
		],
		signEnv,
	);
	if (!existsSync(signaturePath)) {
		throw new Error(`Signature file missing after signing ${artifact}`);
	}
	const signature = readFileSync(signaturePath, "utf8").trim();
	const artifactBytes = readFileSync(artifact);

	const installDir = join(tempDir, "install");
	mkdirSync(installDir, { recursive: true });
	const installedApp = join(installDir, "Clockingham Palace.app");
	cpSync(app010, installedApp, {
		recursive: true,
		verbatimSymlinks: true,
	});
	const exe = appExecutable(installedApp);
	const outputPath = join(tempDir, "smoke-update.out");
	const rustArch =
		process.arch === "arm64"
			? "aarch64"
			: process.arch === "x64"
				? "x86_64"
				: process.arch;
	const artifactName = "clockingham-palace.app.tar.gz";
	let manifestBody = "";
	const server = createServer((req, res) => {
		const path = (req.url ?? "/").split("?")[0];
		if (path === "/latest.json") {
			res.writeHead(200, {
				"Content-Type": "application/json",
				Connection: "close",
			});
			res.end(manifestBody);
			return;
		}
		if (path === `/${artifactName}`) {
			res.writeHead(200, {
				"Content-Type": "application/octet-stream",
				"Content-Length": artifactBytes.length,
				Connection: "close",
			});
			res.end(artifactBytes);
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise((resolveListen) => {
		server.listen(0, "127.0.0.1", resolveListen);
	});
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	const entry = {
		signature,
		url: `http://127.0.0.1:${port}/${artifactName}`,
	};
	manifestBody = JSON.stringify({
		version: "0.2.0",
		notes: "Smoke update.",
		pub_date: new Date().toISOString(),
		platforms: {
			[`darwin-${rustArch}-app`]: entry,
			[`darwin-${rustArch}`]: entry,
		},
	});
	const endpoint = `http://127.0.0.1:${port}/latest.json`;
	let child;
	try {
		child = spawn(exe, [], {
			env: {
				...baseEnv,
				CLOCKINGHAM_UPDATE_ENDPOINT: endpoint,
				CLOCKINGHAM_SMOKE_UPDATE: "1",
				CLOCKINGHAM_SMOKE_OUTPUT: outputPath,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		await waitUntil(
			() =>
				existsSync(outputPath) &&
				readFileSync(outputPath, "utf8").trim() === "0.2.0",
			120_000,
			"updated app to report version 0.2.0",
		).catch((error) => {
			const reported = existsSync(outputPath)
				? readFileSync(outputPath, "utf8").trim()
				: "(no output)";
			throw new Error(
				`${error.message}; reported ${reported}\nstdout: ${stdout}\nstderr: ${stderr}`,
			);
		});
		await checkBundledHostStarts(installedApp, tempDir, "updated");
	} finally {
		child?.kill();
		server.close();
		server.closeAllConnections?.();
	}
}

function expectVersionInBundle(appPath, version) {
	const info = join(appPath, "Contents", "Info.plist");
	const result = spawnSync(
		"plutil",
		["-extract", "CFBundleShortVersionString", "raw", "-o", "-", info],
		{ encoding: "utf8" },
	);
	if (result.status !== 0 || result.stdout.trim() !== version) {
		throw new Error(
			`Expected bundle version ${version}, got ${result.stdout.trim() || result.stderr}`,
		);
	}
}

async function main() {
	run("npm", ["run", "build"]);
	run(process.execPath, [join(root, "scripts/desktop/prepare.mjs")]);
	run("cargo", [
		"test",
		"--manifest-path",
		join(srcTauri, "Cargo.toml"),
		"--test",
		"updater",
	]);
	if (process.platform !== "darwin") {
		console.log("macOS smoke skipped outside macOS");
		return;
	}
	const tempDir = mkdtempSync(
		join(realpathSync(tmpdir()), "cp-macos-smoke-"),
	);
	try {
		const signing = setupSigning(tempDir);
		const app010 = buildApp(tempDir, signing, "0.1.0", false);
		expectVersionInBundle(app010, "0.1.0");
		await checkBundledHostStarts(app010, tempDir, "app");
		await checkTranslocation(tempDir, app010);
		mkdirSync(join(tempDir, "v0.1.0"), { recursive: true });
		const saved010 = join(tempDir, "v0.1.0", "Clockingham Palace.app");
		cpSync(app010, saved010, { recursive: true, verbatimSymlinks: true });
		await checkUpdater(tempDir, signing, saved010);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

await main();
