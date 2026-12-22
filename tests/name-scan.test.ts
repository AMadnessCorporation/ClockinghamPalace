import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const scriptPath = resolve(root, "scripts", "name-scan.mjs");

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function git(cwd: string, args: string[]) {
	execFileSync("git", args, {
		cwd,
		stdio: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
		},
	});
}

function makeRepo(options: {
	branch?: string;
	files?: Record<string, string>;
	commitMessage?: string;
	hashes: { always: string[]; packOnly: string[] };
}) {
	const dir = mkdtempSync(join(tmpdir(), "name-scan-"));
	tempDirs.push(dir);

	git(dir, ["init", "-b", "main"]);
	writeFileSync(join(dir, "README.md"), "clean initial commit\n");
	git(dir, ["add", "README.md"]);
	git(dir, ["commit", "-m", "chore: init"]);

	if (options.branch && options.branch !== "main") {
		git(dir, ["checkout", "-b", options.branch]);
	}

	const hashesPath = join(dir, "hashes.json");
	writeFileSync(hashesPath, JSON.stringify(options.hashes, null, "\t"));

	if (options.files) {
		for (const [relPath, content] of Object.entries(options.files)) {
			const full = join(dir, relPath);
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, content);
			git(dir, ["add", relPath]);
		}
		git(dir, [
			"commit",
			"--allow-empty",
			"-m",
			options.commitMessage ?? "feat: add files",
		]);
	} else if (options.commitMessage) {
		git(dir, ["commit", "--allow-empty", "-m", options.commitMessage]);
	}

	return { dir, hashesPath };
}

function runScan(cwd: string, hashesPath: string, base = "main") {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		NAME_HASHES_PATH: hashesPath,
		NAME_SCAN_BASE: base,
	};
	delete env.GITHUB_HEAD_REF;
	delete env.GITHUB_BASE_REF;
	return spawnSync(process.execPath, [scriptPath], {
		cwd,
		env,
		encoding: "utf8",
	});
}

describe("name-scan script", () => {
	it("fails naming file and line on a 1-word always match in a committed file", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"src/example.ts": "const ok = 1;\nconst bad = 'Zorblax';\n",
			},
			hashes: { always: [sha256("zorblax")], packOnly: [] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toContain("src/example.ts:2");
	});

	it("matches multi-word runs up to 4 words across punctuation and camelCase", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"src/camel.ts": "const a = 1;\nconst myGlimBloxQuuxFlorb = true;\n",
			},
			hashes: {
				always: [sha256("glim blox quux florb")],
				packOnly: [],
			},
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toContain("src/camel.ts:2");
	});

	it("matches multi-word runs wrapped across line breaks and reports starting line", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"src/wrap.ts": "const a = 1;\n// glim blox\n// quux florb\n",
			},
			hashes: {
				always: [sha256("glim blox quux florb")],
				packOnly: [],
			},
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toContain("src/wrap.ts:2");
	});

	it("fails when a committed file name matches an always hash", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"src/zorblax.ts": "export const ok = true;\n",
			},
			hashes: { always: [sha256("zorblax")], packOnly: [] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toContain("src/zorblax.ts");
	});

	it("fails when a PR commit message matches an always hash", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			commitMessage: "feat: mention glim-blox in commit",
			hashes: { always: [sha256("glim blox")], packOnly: [] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toMatch(/commit/i);
	});

	it("fails when the branch name matches an always hash", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "feat/zorblax-support",
			commitMessage: "feat: clean message",
			hashes: { always: [sha256("zorblax")], packOnly: [] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toMatch(/branch/i);
	});

	it("ignores packOnly matches in ordinary code and docs", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"src/code.ts": "export const kettle = 'warm';\n",
				"notes.md": "Put the kettle on.\n",
			},
			hashes: { always: [], packOnly: [sha256("kettle")] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).toBe(0);
	});

	it("fails naming file and line on packOnly matches in pack data, fixtures, or interface strings", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/test",
			files: {
				"packs/sample.json": '{\n\t"name": "Kettle"\n}\n',
				"tests/fixtures/roles.json": '["kettle"]\n',
				"packages/client/src/strings/en.json": '{\n\t"title": "Kettle"\n}\n',
			},
			hashes: { always: [], packOnly: [sha256("kettle")] },
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).not.toBe(0);
		const out = res.stderr + res.stdout;
		expect(out).toContain("packs/sample.json:2");
		expect(out).toContain("tests/fixtures/roles.json:1");
		expect(out).toContain("packages/client/src/strings/en.json:2");
	});

	it("passes when committed files, commit messages, and branch name have no matches", () => {
		const { dir, hashesPath } = makeRepo({
			branch: "chunk/clean",
			files: {
				"src/index.ts": "export const greeting = 'hello world';\n",
			},
			commitMessage: "feat: clean change",
			hashes: {
				always: [sha256("zorblax"), sha256("glim blox")],
				packOnly: [sha256("kettle")],
			},
		});

		const res = runScan(dir, hashesPath);
		expect(res.status).toBe(0);
	});

	it("no longer forbids the two storyteller-only type words and keeps the rest of the list", () => {
		const hashes = JSON.parse(
			readFileSync(resolve(root, "scripts", "name-hashes.json"), "utf8"),
		) as { always: string[]; packOnly: string[] };
		const all = [...hashes.always, ...hashes.packOnly];
		for (const word of ["fabled", "loric"]) {
			expect(all, word).not.toContain(sha256(word));
		}
		// Every other entry stays: one of them, as its hash.
		expect(hashes.always).toContain("cd50fc998e7e535b8908c8efc8233cfc25ffa79ed9067abf1ebd32c52ffc87df");
	});

	it(
		"passes on this repository against scripts/name-hashes.json",
		() => {
			const res = spawnSync(process.execPath, [scriptPath], {
				cwd: root,
				encoding: "utf8",
			});
			expect(res.status).toBe(0);
		},
		20_000,
	);
});
