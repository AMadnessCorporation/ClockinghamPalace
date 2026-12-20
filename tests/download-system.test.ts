import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

type InstallerKey = "macos-arm64" | "macos-x64" | "windows-x64" | "linux-x64";

type BrowserSignals = {
	platform?: string;
	userAgent?: string;
	architecture?: string;
};

const installerModule = (await import(
	pathToFileURL(resolve(root, "site", "installer.js")).href
)) as {
	chooseInstaller: (signals: BrowserSignals) => InstallerKey | null;
};

const { chooseInstaller } = installerModule;

describe("download page system detection", () => {
	it("picks the Apple Silicon installer on an arm Mac", () => {
		expect(
			chooseInstaller({
				platform: "MacIntel",
				userAgent:
					"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
				architecture: "arm",
			}),
		).toBe("macos-arm64");
	});

	it("picks the Intel installer on an x86 Mac", () => {
		expect(
			chooseInstaller({
				platform: "MacIntel",
				userAgent:
					"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
				architecture: "x86",
			}),
		).toBe("macos-x64");
	});

	it("picks the Windows installer on Windows", () => {
		expect(
			chooseInstaller({
				platform: "Win32",
				userAgent:
					"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
			}),
		).toBe("windows-x64");
	});

	it("picks the Linux installer on Linux", () => {
		expect(
			chooseInstaller({
				platform: "Linux x86_64",
				userAgent:
					"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
			}),
		).toBe("linux-x64");
	});

	it("uses the userAgentData platform names too", () => {
		expect(chooseInstaller({ platform: "macOS", architecture: "arm" })).toBe(
			"macos-arm64",
		);
		expect(chooseInstaller({ platform: "Windows" })).toBe("windows-x64");
		expect(chooseInstaller({ platform: "Linux" })).toBe("linux-x64");
	});

	it("returns null when the system cannot be told", () => {
		expect(chooseInstaller({})).toBeNull();
		expect(
			chooseInstaller({
				platform: "MacIntel",
				userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
			}),
		).toBeNull();
		expect(
			chooseInstaller({
				platform: "iPhone",
				userAgent:
					"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
				architecture: "arm",
			}),
		).toBeNull();
		expect(
			chooseInstaller({
				platform: "Linux armv8l",
				userAgent:
					"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36",
				architecture: "arm",
			}),
		).toBeNull();
		expect(
			chooseInstaller({
				platform: "Chrome OS",
				userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)",
				architecture: "x86",
			}),
		).toBeNull();
	});
});
