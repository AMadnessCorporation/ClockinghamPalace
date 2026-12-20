import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 2) {
		args[argv[i].replace(/^--/, "")] = argv[i + 1];
	}
	return args;
}

const updaterFiles = {
	"darwin-aarch64": "clockingham-palace_macos-arm64.app.tar.gz",
	"darwin-x86_64": "clockingham-palace_macos-x64.app.tar.gz",
	"windows-x86_64": "clockingham-palace_windows-x64-setup.nsis.zip",
	"linux-x86_64": "clockingham-palace_linux-x64.AppImage.tar.gz",
};

const args = parseArgs(process.argv.slice(2));
const dir = args.dir;
const version = args.version;
const tag = args.tag;
const repo = args.repo;
const notes = args.notes ?? "";
const out = args.out;
if (!dir || !version || !tag || !repo || !out) {
	console.error(
		"usage: latest-json.mjs --dir <dir> --version <v> --tag <tag> --repo <owner/repo> --notes <text> --out <file>",
	);
	process.exit(1);
}

const base = `https://github.com/${repo}/releases/download/${tag}`;
const platforms = {};
for (const [platform, file] of Object.entries(updaterFiles)) {
	const sigPath = join(dir, `${file}.sig`);
	if (!existsSync(join(dir, file)) || !existsSync(sigPath)) {
		console.error(
			`missing updater file or signature for ${platform}: ${file}`,
		);
		process.exit(1);
	}
	platforms[platform] = {
		signature: readFileSync(sigPath, "utf8").trim(),
		url: `${base}/${file}`,
	};
}

const manifest = {
	version,
	notes,
	pub_date: new Date().toISOString(),
	platforms,
};
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
