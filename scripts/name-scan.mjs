import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function tokenizeWithLines(text) {
	const normalized = text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.toLowerCase();
	const tokens = [];
	let line = 1;
	let pos = 0;
	for (const match of normalized.matchAll(/[a-z0-9]+/g)) {
		for (let i = pos; i < match.index; i++) {
			if (normalized[i] === "\n") line++;
		}
		pos = match.index;
		tokens.push({ word: match[0], line });
	}
	return tokens;
}

export function tokenize(text) {
	return tokenizeWithLines(text).map((token) => token.word);
}

function hash(text) {
	return createHash("sha256").update(text).digest("hex");
}

const isMain =
	process.argv[1] && resolve(process.argv[1]) === import.meta.filename;

if (isMain) {
	const gitArgs = ["-c", "safe.directory=*"];
	const gitText = (args) =>
		execFileSync("git", [...gitArgs, ...args], {
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		});
	const gitBuffer = (args) =>
		execFileSync("git", [...gitArgs, ...args], {
			maxBuffer: 64 * 1024 * 1024,
		});

	const hashesPath =
		process.env.NAME_HASHES_PATH ??
		resolve(import.meta.dirname, "name-hashes.json");
	const { always = [], packOnly = [] } = JSON.parse(
		readFileSync(hashesPath, "utf8"),
	);
	const alwaysHashes = new Set(always);
	const packOnlyHashes = new Set(packOnly);

	const isPackPath = (file) =>
		/(^|\/)(packs|fixtures|strings|locales|i18n)\//i.test(file) ||
		/\.(strings|pack)\./i.test(file) ||
		/(^|\/)strings\.[^/]+$/i.test(file);

	function matchLines(text, hashes) {
		const tokens = tokenizeWithLines(text);
		const lines = new Set();
		for (let i = 0; i < tokens.length; i++) {
			for (let n = 1; n <= 4 && i + n <= tokens.length; n++) {
				const words = tokens
					.slice(i, i + n)
					.map((token) => token.word)
					.join(" ");
				if (hashes.has(hash(words))) lines.add(tokens[i].line);
			}
		}
		return lines;
	}

	let failed = false;
	const fail = (message) => {
		failed = true;
		console.error(message);
	};

	for (const file of gitText(["ls-files", "-z"]).split("\0").filter(Boolean)) {
		const packScope = isPackPath(file);
		const pathMatched =
			matchLines(file, alwaysHashes).size > 0 ||
			(packScope && matchLines(file, packOnlyHashes).size > 0);
		if (pathMatched) fail(`${file}: forbidden name in file path`);

		let buf;
		try {
			buf = gitBuffer(["show", `HEAD:${file}`]);
		} catch {
			continue;
		}
		if (buf.includes(0)) continue;
		const content = buf.toString("utf8");
		const lines = matchLines(content, alwaysHashes);
		if (packScope) {
			for (const line of matchLines(content, packOnlyHashes)) lines.add(line);
		}
		for (const line of [...lines].sort((a, b) => a - b)) {
			fail(`${file}:${line}: forbidden name match`);
		}
	}

	const explicitBase = process.env.NAME_SCAN_BASE;
	const base =
		explicitBase ??
		(process.env.GITHUB_BASE_REF
			? `origin/${process.env.GITHUB_BASE_REF}`
			: null);

	let commitMessages = "";
	try {
		commitMessages = gitText([
			"log",
			"--format=%B",
			base ? `${base}..HEAD` : "-n",
			...(base ? [] : ["1"]),
		]);
	} catch {
		try {
			commitMessages = gitText(["log", "-1", "--format=%B"]);
		} catch {
			commitMessages = "";
		}
	}
	for (const line of matchLines(commitMessages, alwaysHashes)) {
		fail(`commit message line ${line}: forbidden name match`);
	}

	let branchName = process.env.GITHUB_HEAD_REF ?? "";
	if (!branchName) {
		try {
			branchName = gitText(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
		} catch {
			branchName = "";
		}
	}
	if (
		branchName &&
		branchName !== "HEAD" &&
		matchLines(branchName, alwaysHashes).size > 0
	) {
		fail("branch name contains a forbidden name match");
	}

	if (failed) process.exit(1);
}
