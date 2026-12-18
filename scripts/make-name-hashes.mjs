import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tokenize } from "./name-scan.mjs";

const url = process.env.OFFICIAL_ROLES_URL;
if (!url) {
	console.error("OFFICIAL_ROLES_URL is not set.");
	process.exit(1);
}

function normalize(term) {
	return tokenize(term).join(" ");
}

function hash(term) {
	return createHash("sha256").update(term).digest("hex");
}

function addTerm(set, term) {
	const normalized = normalize(term);
	if (normalized) set.add(hash(normalized));
}

let dictionary = new Set();
try {
	dictionary = new Set(
		readFileSync("/usr/share/dict/words", "utf8")
			.split(/\r?\n/)
			.map((word) => word.toLowerCase()),
	);
} catch {
	// Dictionary not available on this OS; skip single-word classification.
}

async function readStdin() {
	if (process.stdin.isTTY) return "";
	let data = "";
	process.stdin.setEncoding("utf8");
	for await (const chunk of process.stdin) data += chunk;
	return data;
}

const response = await fetch(url);
if (!response.ok) {
	console.error(`Failed to fetch official roles: ${response.status}`);
	process.exit(1);
}
const payload = await response.json();
const roles = Array.isArray(payload)
	? payload
	: (Object.values(payload ?? {}).find(Array.isArray) ?? []);

const extraRaw = (await readStdin()).trim();
const extra = extraRaw ? JSON.parse(extraRaw) : {};

const packOnlyHashes = new Set();
const alwaysHashes = new Set();

for (const role of roles) {
	const rawName = typeof role === "string" ? role : role?.name;
	const rawId = typeof role === "object" && role ? role.id : undefined;
	const normalizedName =
		typeof rawName === "string" ? normalize(rawName) : "";
	const normalizedId = typeof rawId === "string" ? normalize(rawId) : "";
	const packOnly =
		normalizedName &&
		!normalizedName.includes(" ") &&
		dictionary.has(normalizedName);

	if (packOnly) {
		if (normalizedName) packOnlyHashes.add(hash(normalizedName));
		if (normalizedId) packOnlyHashes.add(hash(normalizedId));
	} else {
		if (normalizedName) alwaysHashes.add(hash(normalizedName));
		if (normalizedId) alwaysHashes.add(hash(normalizedId));
	}
}

for (const term of extra.always ?? []) addTerm(alwaysHashes, term);
for (const term of extra.packOnly ?? []) {
	const normalized = normalize(term);
	if (!normalized) continue;
	const h = hash(normalized);
	packOnlyHashes.add(h);
	alwaysHashes.delete(h);
}

const output = {
	always: [...alwaysHashes].sort(),
	packOnly: [...packOnlyHashes].sort(),
};
const outputPath =
	process.env.OUTPUT_PATH ??
	resolve(import.meta.dirname, "name-hashes.json");
writeFileSync(outputPath, `${JSON.stringify(output, null, "\t")}\n`);
