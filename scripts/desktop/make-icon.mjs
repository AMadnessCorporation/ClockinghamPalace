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
const pngPath = args.png;
const outPath = args.out;
if (!pngPath || !outPath) {
	console.error("usage: make-icon.mjs --png <file> --out <file>");
	process.exit(1);
}

const png = readFileSync(pngPath);
const width = png.readUInt32BE(16);
const height = png.readUInt32BE(20);

const ico = Buffer.alloc(22 + png.length);
ico.writeUInt16LE(0, 0);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
ico[6] = width & 0xff;
ico[7] = height & 0xff;
ico[8] = 0;
ico[9] = 0;
ico.writeUInt16LE(1, 10);
ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);
png.copy(ico, 22);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, ico);
