import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");
const pageUrl = "https://amadnesscorporation.github.io/ClockinghamPalace/";
const releaseAssetBase =
	"https://github.com/AMadnessCorporation/ClockinghamPalace/releases/latest/download";

const expectedInstallers = {
	"macos-arm64": "clockingham-palace_macos-arm64.dmg",
	"macos-x64": "clockingham-palace_macos-x64.dmg",
	"windows-x64": "clockingham-palace_windows-x64.exe",
	"linux-x64": "clockingham-palace_linux-x64.AppImage",
} as const;

const warningScreenshots = [
	"screenshots/macos-open-anyway.png",
	"screenshots/windows-smartscreen.png",
	"screenshots/linux-executable.png",
];

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

interface WorkflowStep {
	name?: string;
	uses?: string;
	run?: string;
	with?: Record<string, unknown>;
}

interface WorkflowJob {
	permissions?: Record<string, string>;
	steps?: WorkflowStep[];
}

interface Workflow {
	on?: {
		push?: { branches?: string[] };
		workflow_dispatch?: unknown;
	};
	permissions?: Record<string, string>;
	jobs?: Record<string, WorkflowJob>;
}

function loadPagesWorkflow(): Workflow {
	const raw = readFileSync(
		resolve(root, ".github", "workflows", "pages.yml"),
		"utf8",
	);
	return parse(raw) as Workflow;
}

describe("download page", () => {
	it("uses the shared installer asset names and links to the latest release", () => {
		const shared = JSON.parse(
			readFileSync(resolve(root, "desktop", "installers.json"), "utf8"),
		) as Record<string, string>;
		expect(shared).toEqual(expectedInstallers);

		const html = readFileSync(resolve(root, "site", "index.html"), "utf8");
		const linkedAssets = [
			...html.matchAll(
				/https:\/\/github\.com\/AMadnessCorporation\/ClockinghamPalace\/releases\/latest\/download\/([^"'<>\s]+)/g,
			),
		].map((match) => match[1]);
		expect(linkedAssets.sort()).toEqual(
			Object.values(expectedInstallers).sort(),
		);

		for (const [key, file] of Object.entries(expectedInstallers)) {
			expect(file).toContain(key);
			expect(file.startsWith("clockingham-palace_")).toBe(true);
			expect(html).toContain(`data-installer="${key}"`);
			expect(html).toContain(`${releaseAssetBase}/${file}`);
		}
	});

	it("has a download button, first-launch steps and empty warning screenshot places", () => {
		const html = readFileSync(resolve(root, "site", "index.html"), "utf8");
		expect(html).toMatch(/id="download-button"/);
		expect(html).toMatch(/<script[^>]+type="module"[^>]+src="(?:\.\/)?download\.js"/);

		for (const text of [
			"Applications",
			"Privacy & Security",
			"Open Anyway",
			"More info",
			"Run anyway",
			"AppImage",
		]) {
			expect(html).toContain(text);
		}
		expect(html).toMatch(/executable/i);

		for (const screenshot of warningScreenshots) {
			expect(html).toContain(`data-screenshot="${screenshot}"`);
		}
		expect((html.match(/data-screenshot="/g) ?? []).length).toBe(
			warningScreenshots.length,
		);
	});

	it("links to the page from the README install section", () => {
		const readme = readFileSync(resolve(root, "README.md"), "utf8");
		expect(readme).toMatch(/^## Install\s*$/m);
		expect(readme).toContain(pageUrl);
	});

	it("publishes the static site with only Pages permissions and a load check", () => {
		const wf = loadPagesWorkflow();
		expect(wf.on?.push?.branches).toContain("main");
		const jobs = Object.values(wf.jobs ?? {});
		const steps = jobs.flatMap((job) => job.steps ?? []);

		const deployJob = jobs.find((job) =>
			(job.steps ?? []).some((step) =>
				step.uses?.startsWith("actions/deploy-pages"),
			),
		);
		expect(deployJob).toBeDefined();
		const upload = steps.find((step) =>
			step.uses?.startsWith("actions/upload-pages-artifact"),
		);
		expect(upload?.with?.path).toBe("site");
		expect(steps.some((step) => /check-download-page/.test(step.run ?? ""))).toBe(
			true,
		);

		const deployPermissions = {
			...(wf.permissions ?? {}),
			...(deployJob?.permissions ?? {}),
		};
		expect(deployPermissions.pages).toBe("write");
		expect(deployPermissions["id-token"]).toBe("write");
		const writes = new Set(
			[wf.permissions, ...jobs.map((job) => job.permissions)]
				.filter((entry): entry is Record<string, string> => Boolean(entry))
				.flatMap((entry) =>
					Object.entries(entry)
						.filter(([, value]) => value === "write")
						.map(([key]) => key),
				),
		);
		expect(writes).toEqual(new Set(["pages", "id-token"]));
	});
});

describe("download page check script", () => {
	const script = resolve(root, "scripts", "check-download-page.mjs");

	function runCheck(siteDir?: string) {
		return spawnSync(process.execPath, [script], {
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				...(siteDir ? { SITE_DIR: siteDir } : {}),
			},
		});
	}

	it("passes against the repository site", () => {
		const res = runCheck();
		expect(res.status, res.stderr + res.stdout).toBe(0);
	});

	it("fails when the page has no download button", () => {
		const dir = mkdtempSync(join(tmpdir(), "download-page-"));
		tempDirs.push(dir);
		writeFileSync(
			join(dir, "index.html"),
			"<!doctype html><html><body><h1>No button</h1></body></html>",
		);
		const res = runCheck(dir);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toMatch(/download button/i);
	});

	it("fails when the page is missing", () => {
		const dir = mkdtempSync(join(tmpdir(), "download-page-"));
		tempDirs.push(dir);
		const res = runCheck(dir);
		expect(res.status).not.toBe(0);
	});
});
