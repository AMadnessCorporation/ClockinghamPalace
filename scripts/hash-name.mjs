import { createHash } from "node:crypto";
import { tokenize } from "./name-scan.mjs";

const input = process.argv.slice(2).join(" ");
const words = tokenize(input);

if (words.length === 0) {
	console.error("Usage: node scripts/hash-name.mjs <word or phrase>");
	process.exit(1);
}

console.log(
	createHash("sha256").update(words.join(" ")).digest("hex"),
);
