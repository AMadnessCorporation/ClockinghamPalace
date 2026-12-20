import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");
const manifestUrl =
	"https://github.com/AMadnessCorporation/ClockinghamPalace/releases/latest/download/latest.json";
// Public half of the Tauri updater key. The private half lives only in GitHub Actions secrets.
const updaterPublicKey =
	"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMwMUI5Q0RGMzY4OTRFM0IKUldRN1RvazIzNXdid0lNb3FHMzIvR09xNitQd3VTQnAxK1VkOFJ0TFJuci8wNE1CS09DeTdCYWIK";

type WorkflowStep = {
	name?: string;
	uses?: string;
	run?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
};

type WorkflowJob = {
	"runs-on"?: string;
	env?: Record<string, string>;
	steps?: WorkflowStep[];
};

type Workflow = {
	on?: {
		pull_request?: { paths?: string[] } | null;
		workflow_dispatch?: unknown;
	};
	jobs?: Record<string, WorkflowJob>;
};

function loadDesktopWorkflow(): Workflow {
	return parse(
		readFileSync(resolve(root, ".github", "workflows", "desktop.yml"), "utf8"),
	) as Workflow;
}

function readRootPackage(): { scripts?: Record<string, string> } {
	return JSON.parse(
		readFileSync(resolve(root, "package.json"), "utf8"),
	) as { scripts?: Record<string, string> };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
	const full = resolve(root, dir);
	if (!existsSync(full)) return out;
	for (const entry of readdirSync(full, { withFileTypes: true })) {
		if (
			["target", "node_modules", "gen", "icons", "dist", ".git", "tests"].includes(
				entry.name,
			)
		) {
			continue;
		}
		const path = join(full, entry.name);
		if (entry.isDirectory()) {
			sourceFiles(relative(root, path), out);
		} else if (
			statSync(path).size < 512_000 &&
			!/\.(test|spec)\./.test(entry.name) &&
			/\.(rs|ts|tsx|js|jsx|mjs|html|css|json|toml)$/.test(entry.name)
		) {
			out.push(path);
		}
	}
	return out;
}

function desktopSourceText(): string {
	return sourceFiles("desktop")
		.map((file) => readFileSync(file, "utf8"))
		.join("\n");
}

describe("desktop updater configuration", () => {
	it("uses the updater public key and latest.json on the latest GitHub Release", () => {
		const confPath = resolve(root, "desktop", "src-tauri", "tauri.conf.json");
		expect(
			existsSync(confPath),
			"desktop/src-tauri/tauri.conf.json exists",
		).toBe(true);
		const conf = JSON.parse(readFileSync(confPath, "utf8")) as {
			bundle?: { createUpdaterArtifacts?: boolean };
			plugins?: {
				updater?: { pubkey?: string; endpoints?: string[] };
			};
		};
		const updater = conf.plugins?.updater;
		expect(updater, "updater plugin configuration").toBeDefined();
		expect(updater?.pubkey).toBe(updaterPublicKey);
		expect(updater?.endpoints).toEqual([manifestUrl]);
		expect(new URL(manifestUrl).pathname.endsWith("/latest.json")).toBe(true);
		expect(conf.bundle?.createUpdaterArtifacts).toBe(true);
	});

	it("registers the Tauri updater plugin and can restart the app", () => {
		const cargoPath = resolve(root, "desktop", "src-tauri", "Cargo.toml");
		expect(existsSync(cargoPath), "desktop/src-tauri/Cargo.toml exists").toBe(
			true,
		);
		const cargo = readFileSync(cargoPath, "utf8");
		expect(cargo).toMatch(/tauri-plugin-updater\s*=/);
		const source = desktopSourceText();
		expect(source).toMatch(/tauri_plugin_updater/);
		expect(source).toMatch(/restart\s*\(\)|relaunch\s*\(\)/);
	});
});

describe("desktop macOS updater and translocation checks", () => {
	it("runs on a macOS runner in the desktop workflow with the signing secrets", () => {
		const wf = loadDesktopWorkflow();
		const jobs = Object.entries(wf.jobs ?? {});
		const mac = jobs.find(([, job]) =>
			/^macos-/.test(job["runs-on"] ?? ""),
		);
		expect(mac, "macOS job in desktop workflow").toBeDefined();
		const [, job] = mac as [string, WorkflowJob];
		const steps = job.steps ?? [];
		const runs = steps.map((step) => step.run ?? "").join("\n");
		expect(runs).toContain("npm run test:desktop-macos");

		const env: Record<string, string> = {
			...(job.env ?? {}),
			...Object.assign({}, ...steps.map((step) => step.env ?? {})),
		};
		const all = JSON.stringify(env);
		expect(all).toContain("TAURI_SIGNING_PRIVATE_KEY");
		expect(all).toContain("TAURI_SIGNING_PRIVATE_KEY_PASSWORD");
	});

	it("exposes the macOS smoke script that tests the updater and a quarantined copy", () => {
		const scripts = readRootPackage().scripts ?? {};
		expect(scripts["test:desktop-macos"]).toMatch(
			/scripts\/desktop\/macos-smoke\.mjs/,
		);
		const script = resolve(root, "scripts", "desktop", "macos-smoke.mjs");
		expect(existsSync(script), "macos smoke script exists").toBe(true);
		const text = readFileSync(script, "utf8");
		expect(text).toContain("latest.json");
		expect(text).toMatch(/com\.apple\.quarantine/);
		expect(text).toMatch(/xattr/);
		expect(text).toMatch(/AppTranslocation/);
	});
});
