import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 2) {
		args[argv[i].replace(/^--/, "")] = argv[i + 1];
	}
	return args;
}

function findOne(dir, predicate, description) {
	if (!existsSync(dir)) {
		throw new Error(`missing ${description}: ${dir} does not exist`);
	}
	const entries = readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && predicate(entry.name))
		.map((entry) => entry.name);
	if (entries.length !== 1) {
		throw new Error(
			`expected one ${description} in ${dir}, found ${entries.length}`,
		);
	}
	return entries[0];
}

const args = parseArgs(process.argv.slice(2));
const platform = args.platform;
const bundleDir = args["bundle-dir"];
const outDir = args.out;
if (!platform || !bundleDir || !outDir) {
	console.error(
		"usage: collect-release.mjs --platform <p> --bundle-dir <dir> --out <dir>",
	);
	process.exit(1);
}

const installers = JSON.parse(
	readFileSync(resolve(root, "desktop/installers.json"), "utf8"),
);
const installerName = installers[platform];
if (!installerName) {
	throw new Error(`unknown platform: ${platform}`);
}

const isMac = platform.startsWith("macos-");
const specs = [
	{
		dir: isMac ? "dmg" : platform.startsWith("windows-") ? "nsis" : "appimage",
		match: isMac
			? (name) => name.endsWith(".dmg")
			: platform.startsWith("windows-")
				? (name) => /^.+_x64-setup\.exe$/.test(name)
				: (name) => name.endsWith(".AppImage"),
		out: installerName,
		kind: isMac
			? "installer dmg"
			: platform.startsWith("windows-")
				? "installer nsis"
				: "installer AppImage",
	},
];
if (isMac) {
	const base = `clockingham-palace_${platform}`;
	const dir = "macos";
	specs.push(
		{
			dir,
			match: (name) => name.endsWith(".app.tar.gz"),
			out: `${base}.app.tar.gz`,
			kind: "updater app bundle",
		},
		{
			dir,
			match: (name) => name.endsWith(".app.tar.gz.sig"),
			out: `${base}.app.tar.gz.sig`,
			kind: "updater app signature",
		},
	);
} else if (platform.startsWith("windows-")) {
	const base = `clockingham-palace_${platform}-setup.nsis.zip`;
	specs.push(
		{
			dir: "nsis",
			match: (name) => name.endsWith("-setup.nsis.zip"),
			out: base,
			kind: "updater nsis bundle",
		},
		{
			dir: "nsis",
			match: (name) => name.endsWith("-setup.nsis.zip.sig"),
			out: `${base}.sig`,
			kind: "updater nsis signature",
		},
	);
} else {
	const base = `clockingham-palace_${platform}.AppImage.tar.gz`;
	specs.push(
		{
			dir: "appimage",
			match: (name) => name.endsWith(".AppImage.tar.gz"),
			out: base,
			kind: "updater appimage bundle",
		},
		{
			dir: "appimage",
			match: (name) => name.endsWith(".AppImage.tar.gz.sig"),
			out: `${base}.sig`,
			kind: "updater appimage signature",
		},
	);
}

const copies = specs.map((spec) => ({
	from: join(
		bundleDir,
		spec.dir,
		findOne(join(bundleDir, spec.dir), spec.match, spec.kind),
	),
	to: join(outDir, spec.out),
}));

mkdirSync(outDir, { recursive: true });
for (const copy of copies) {
	copyFileSync(copy.from, copy.to);
}
