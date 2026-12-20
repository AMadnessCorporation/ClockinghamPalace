import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const collectScript = resolve(root, "scripts/desktop/collect-release.mjs");
const latestScript = resolve(root, "scripts/desktop/latest-json.mjs");

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "cp-release-"));
	tempDirs.push(dir);
	return dir;
}

function write(file: string, content: string): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function runNode(args: string[]): ReturnType<typeof spawnSync> {
	return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
}

function loadInstallers(): Record<string, string> {
	const file = resolve(root, "desktop/installers.json");
	expect(existsSync(file), "shared installer list exists").toBe(true);
	return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
}

describe("collect-release script", () => {
	const cases = (installers: Record<string, string>) => [
		{
			platform: "macos-arm64",
			files: {
				"dmg/Clockingham Palace_1.2.3_aarch64.dmg": "dmg-arm64",
				"macos/Clockingham Palace.app.tar.gz": "app-arm64",
				"macos/Clockingham Palace.app.tar.gz.sig": "sig-app-arm64",
			},
			outputs: {
				[installers["macos-arm64"]]: "dmg-arm64",
				"clockingham-palace_macos-arm64.app.tar.gz": "app-arm64",
				"clockingham-palace_macos-arm64.app.tar.gz.sig": "sig-app-arm64",
			},
		},
		{
			platform: "macos-x64",
			files: {
				"dmg/Clockingham Palace_1.2.3_x64.dmg": "dmg-x64",
				"macos/Clockingham Palace.app.tar.gz": "app-x64",
				"macos/Clockingham Palace.app.tar.gz.sig": "sig-app-x64",
			},
			outputs: {
				[installers["macos-x64"]]: "dmg-x64",
				"clockingham-palace_macos-x64.app.tar.gz": "app-x64",
				"clockingham-palace_macos-x64.app.tar.gz.sig": "sig-app-x64",
			},
		},
		{
			platform: "windows-x64",
			files: {
				"nsis/Clockingham Palace_1.2.3_x64-setup.exe": "setup-exe",
				"nsis/Clockingham Palace_1.2.3_x64-setup.nsis.zip": "nsis-zip",
				"nsis/Clockingham Palace_1.2.3_x64-setup.nsis.zip.sig":
					"sig-nsis-zip",
			},
			outputs: {
				[installers["windows-x64"]]: "setup-exe",
				"clockingham-palace_windows-x64-setup.nsis.zip": "nsis-zip",
				"clockingham-palace_windows-x64-setup.nsis.zip.sig": "sig-nsis-zip",
			},
		},
		{
			platform: "linux-x64",
			files: {
				"appimage/clockingham-palace_1.2.3_amd64.AppImage": "appimage",
				"appimage/clockingham-palace_1.2.3_amd64.AppImage.tar.gz":
					"appimage-tar",
				"appimage/clockingham-palace_1.2.3_amd64.AppImage.tar.gz.sig":
					"sig-appimage-tar",
			},
			outputs: {
				[installers["linux-x64"]]: "appimage",
				"clockingham-palace_linux-x64.AppImage.tar.gz": "appimage-tar",
				"clockingham-palace_linux-x64.AppImage.tar.gz.sig":
					"sig-appimage-tar",
			},
		},
	];

	it("copies each platform's installer and updater bundles to the shared release names", () => {
		const installers = loadInstallers();
		for (const testCase of cases(installers)) {
			const dir = tempDir();
			const bundleDir = join(dir, "bundle");
			const outDir = join(dir, "release");
			for (const [path, content] of Object.entries(testCase.files)) {
				write(join(bundleDir, path), content);
			}
			const result = runNode([
				collectScript,
				"--platform",
				testCase.platform,
				"--bundle-dir",
				bundleDir,
				"--out",
				outDir,
			]);
			expect(result.status, String(result.stderr)).toBe(0);
			expect(readdirSync(outDir).sort(), testCase.platform).toEqual(
				Object.keys(testCase.outputs).sort(),
			);
			for (const [name, content] of Object.entries(testCase.outputs)) {
				expect(readFileSync(join(outDir, name), "utf8"), name).toBe(content);
			}
		}
	});

	it("fails when a platform's installer is missing", () => {
		const dir = tempDir();
		const bundleDir = join(dir, "bundle");
		const outDir = join(dir, "release");
		write(join(bundleDir, "macos/Clockingham Palace.app.tar.gz"), "app");
		write(
			join(bundleDir, "macos/Clockingham Palace.app.tar.gz.sig"),
			"sig",
		);
		const result = runNode([
			collectScript,
			"--platform",
			"macos-arm64",
			"--bundle-dir",
			bundleDir,
			"--out",
			outDir,
		]);
		expect(result.status).not.toBe(0);
		expect(String(result.stderr)).toMatch(/installer|dmg/i);
	});
});

const updaterFiles: Record<string, string> = {
	"darwin-aarch64": "clockingham-palace_macos-arm64.app.tar.gz",
	"darwin-x86_64": "clockingham-palace_macos-x64.app.tar.gz",
	"windows-x86_64": "clockingham-palace_windows-x64-setup.nsis.zip",
	"linux-x86_64": "clockingham-palace_linux-x64.AppImage.tar.gz",
};

describe("latest-json script", () => {
	it("writes the Tauri updater manifest with all four platforms", () => {
		const dir = tempDir();
		const signatures: Record<string, string> = {
			"darwin-aarch64": "sig-darwin-arm\n",
			"darwin-x86_64": "sig-darwin-x64\n",
			"windows-x86_64": "sig-windows\n",
			"linux-x86_64": "sig-linux\n",
		};
		for (const [platform, file] of Object.entries(updaterFiles)) {
			write(join(dir, file), "bundle");
			write(join(dir, `${file}.sig`), signatures[platform]);
		}
		const out = join(dir, "latest.json");
		const result = runNode([
			latestScript,
			"--dir",
			dir,
			"--version",
			"1.2.3",
			"--tag",
			"v1.2.3",
			"--repo",
			"AMadnessCorporation/ClockinghamPalace",
			"--notes",
			"Fixes and updates",
			"--out",
			out,
		]);
		expect(result.status, String(result.stderr)).toBe(0);
		const manifest = JSON.parse(readFileSync(out, "utf8")) as {
			version: string;
			notes: string;
			pub_date: string;
			platforms: Record<string, { signature: string; url: string }>;
		};
		expect(manifest.version).toBe("1.2.3");
		expect(manifest.notes).toBe("Fixes and updates");
		expect(manifest.pub_date).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/,
		);
		const base =
			"https://github.com/AMadnessCorporation/ClockinghamPalace/releases/download/v1.2.3";
		expect(manifest.platforms).toEqual({
			"darwin-aarch64": {
				signature: "sig-darwin-arm",
				url: `${base}/clockingham-palace_macos-arm64.app.tar.gz`,
			},
			"darwin-x86_64": {
				signature: "sig-darwin-x64",
				url: `${base}/clockingham-palace_macos-x64.app.tar.gz`,
			},
			"windows-x86_64": {
				signature: "sig-windows",
				url: `${base}/clockingham-palace_windows-x64-setup.nsis.zip`,
			},
			"linux-x86_64": {
				signature: "sig-linux",
				url: `${base}/clockingham-palace_linux-x64.AppImage.tar.gz`,
			},
		});
	});

	it("fails without writing a manifest when a signature is missing", () => {
		const dir = tempDir();
		for (const [platform, file] of Object.entries(updaterFiles)) {
			if (platform === "linux-x86_64") continue;
			write(join(dir, file), "bundle");
			write(join(dir, `${file}.sig`), `sig-${platform}\n`);
		}
		const out = join(dir, "latest.json");
		const result = runNode([
			latestScript,
			"--dir",
			dir,
			"--version",
			"1.2.3",
			"--tag",
			"v1.2.3",
			"--repo",
			"AMadnessCorporation/ClockinghamPalace",
			"--notes",
			"",
			"--out",
			out,
		]);
		expect(result.status).not.toBe(0);
		expect(existsSync(out)).toBe(false);
		expect(String(result.stderr)).toMatch(/missing|signature|linux/i);
	});
});
