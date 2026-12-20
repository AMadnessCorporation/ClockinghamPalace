import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 2) {
		args[argv[i].replace(/^--/, "")] = argv[i + 1];
	}
	return args;
}

const args = parseArgs(process.argv.slice(2));
const basePath = args.base;
const releasePath = args.release;
const outPath = args.out;
if (!basePath || !releasePath || !outPath) {
	console.error(
		"usage: release-config.mjs --base <file> --release <file> --out <file>",
	);
	process.exit(1);
}

const base = JSON.parse(readFileSync(basePath, "utf8"));
const release = JSON.parse(readFileSync(releasePath, "utf8"));
const basePubkey = base.plugins?.updater?.pubkey;

let config = release;
if (typeof basePubkey !== "string" || basePubkey.length === 0) {
	// The bundler needs a pubkey to sign artifacts; part 4 embeds the real key in the app config.
	config = {
		...release,
		plugins: {
			...(release.plugins ?? {}),
			updater: {
				...(base.plugins?.updater ?? {}),
				...(release.plugins?.updater ?? {}),
				pubkey:
					release.plugins?.updater?.pubkey ??
					"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDAxMDIwMzA0MDUwNjA3MDgKUldRQkFnTUVCUVlIQ0FBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUEK",
			},
		},
	};
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(config, null, 2)}\n`);
