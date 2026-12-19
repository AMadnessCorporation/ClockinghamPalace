import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const url = process.env.OFFICIAL_ROLES_URL;
if (!url) {
	console.error("OFFICIAL_ROLES_URL is not set.");
	process.exit(1);
}

const outputDir =
	process.env.OUTPUT_DIR ??
	resolve(import.meta.dirname, "..", "packs", "issues-arising");

// shortcut: roster is fixed to the M1a.0 seed pack, update if the roster changes
const ROSTER = [
	{
		id: "laundry-attendant",
		name: "Laundry Attendant",
		team: "innocent",
		officialHash:
			"ca77c61f2ce0b1628f689dc280b2d0132ef933045338e744c8a5366feaa48407",
	},
	{
		id: "bookkeeper",
		name: "Bookkeeper",
		team: "innocent",
		officialHash:
			"2c445e1c04df4e247c2089245b68fc811f728f7d30ff14a6d64a4faac58e6270",
	},
	{
		id: "detective",
		name: "Detective",
		team: "innocent",
		officialHash:
			"ea077ff913f0f89b0fb8c4f9616935ded44aaba80246d5baf57982bab74f50bf",
	},
	{
		id: "cook",
		name: "Cook",
		team: "innocent",
		officialHash:
			"f59ac0828b9a32293b348e398a0efd342b1e4377a687f3a9055ee2871dff35e4",
	},
	{
		id: "altruist",
		name: "Altruist",
		team: "innocent",
		officialHash:
			"85697bf1d578e72240d7f6ed0118893cd0d2b60bc58297376c6e0dff364bdc5e",
	},
	{
		id: "clairvoyant",
		name: "Clairvoyant",
		team: "innocent",
		officialHash:
			"632544cda191a6215794ad9978120443e708a7f08a696fd9533b5df59eb0e7a9",
	},
	{
		id: "gravedigger",
		name: "Gravedigger",
		team: "innocent",
		officialHash:
			"fd3aaa3b66ef9ee1013c6a368843653b322b8257c43149d979e44b82acd09810",
	},
	{
		id: "friar",
		name: "Friar",
		team: "innocent",
		officialHash:
			"9b550d15e298bd082ff0378694e05688e79f6a710a600ec00b834e8b15d6f6e4",
	},
	{
		id: "troubled-soul",
		name: "Troubled Soul",
		team: "innocent",
		officialHash:
			"af7ff8014afd638766fc2d0102715f68c7563c418a4aa71a95d1fb26b1aa455c",
	},
	{
		id: "pure-maiden",
		name: "Pure Maiden",
		team: "innocent",
		officialHash:
			"4098e1a88ff7d1811c0b9043066c8a5df457cfac8b810cbf1d7c5105d9ed0a0b",
	},
	{
		id: "hero",
		name: "Hero",
		team: "innocent",
		officialHash:
			"6061913f881d4dca9a230e3e86a75a412cf26487501a9e6a25873dcfde6d5dcc",
	},
	{
		id: "swordsman",
		name: "Swordsman",
		team: "innocent",
		officialHash:
			"e0c08c2b1f538cd00a812dee98b85fb52a7473b19c019da09ce539b3719a6805",
	},
	{
		id: "councilmember",
		name: "Councilmember",
		team: "innocent",
		officialHash:
			"dd51a825d06aae5299fc74d5ff1dc90aaa44128faa72167cdf1618db84b7c543",
	},
	{
		id: "majordomo",
		name: "Majordomo",
		team: "stranger",
		officialHash:
			"accb7fc4d0144dcaa760e485a8100fc977f3404d3bfdc8e589384f66ca934330",
	},
	{
		id: "alcoholic",
		name: "Alcoholic",
		team: "stranger",
		officialHash:
			"05b8b79eea5088487f0312ab244e3f542eb61d9545791b1a9992975767d6d227",
	},
	{
		id: "introvert",
		name: "Introvert",
		team: "stranger",
		officialHash:
			"012733acfd21d4cb8dd220bd931df5979e35653443a0861b8e9910449648949b",
	},
	{
		id: "martyr",
		name: "Martyr",
		team: "stranger",
		officialHash:
			"8b49bda2606fd82b02065c7a4a6215fd76159579f0a46afb19af9c29139ebf1b",
	},
	{
		id: "toxin-mixer",
		name: "Toxin Mixer",
		team: "henchman",
		officialHash:
			"2582130b83a5440f5afa5a4698c998f1cf52fb0b14413413dd065df5d93257ec",
	},
	{
		id: "spook",
		name: "Spook",
		team: "henchman",
		officialHash:
			"57d4aa377250296d19d9f55f132db4bc2725c657672b0c3e54467839e6c05356",
	},
	{
		id: "adulterer",
		name: "Adulterer",
		team: "henchman",
		officialHash:
			"c2c4b4bc87d9d214a72b6c666714df378c9d2626132e8f946e6dcd88373b11ed",
	},
	{
		id: "aristocrat",
		name: "Aristocrat",
		team: "henchman",
		officialHash:
			"99c2bb3e7c93dd54a206c77388ee09708e39db1a6f544ff6887612495bce3920",
	},
	{
		id: "devil",
		name: "Devil",
		team: "boss-monster",
		officialHash:
			"9bd65b64aa13ed0aee217b1954e908f7279782863f8576c6751a89275148ff3f",
	},
	{
		id: "paper-pusher",
		name: "Paper Pusher",
		team: "drifter",
		officialHash:
			"3eb21a1f99f3e85687d499ab6f383951cab7243113e129de917b9a2c647decb9",
	},
	{
		id: "bandit",
		name: "Bandit",
		team: "drifter",
		officialHash:
			"8dd29add9992f7006f4d0f57bd9e468d6cd32012be2d820da3b6f369952e1521",
	},
	{
		id: "cowboy",
		name: "Cowboy",
		team: "drifter",
		officialHash:
			"95fb0dbb70f8505b1dedf0aa1bca75cdd192c3975a04f30de90c26a1156becc5",
	},
	{
		id: "escape-hatch",
		name: "Escape Hatch",
		team: "drifter",
		officialHash:
			"0d5afdf3c070bed1b01f73b8b9ee8b840ea7071feb38bce431b4d8dd6447dd78",
	},
	{
		id: "poboy",
		name: "Poboy",
		team: "drifter",
		officialHash:
			"c576c6ee6eebf884515823f2202ede5799821db5cfae148d9fa3159445fcb2e4",
	},
];

const NIGHT_ORDER = {
	poboy: { first: 11, other: 7 },
	bandit: { first: 12, other: 8 },
	"toxin-mixer": { first: 17, other: 7 },
	"laundry-attendant": { first: 26 },
	bookkeeper: { first: 27 },
	detective: { first: 28 },
	cook: { first: 29 },
	altruist: { first: 30, other: 52 },
	clairvoyant: { first: 31, other: 53 },
	majordomo: { first: 32, other: 56 },
	spook: { first: 48, other: 68 },
	friar: { other: 11 },
	adulterer: { other: 19 },
	devil: { other: 22 },
	gravedigger: { other: 54 },
	"troubled-soul": { other: 55 },
};

// Our own pack data; never taken from the downloaded official payload.
const ROOMS = ["Tavern", "Orchard", "Mill", "Chapel"];
const FLAGS = { spook: ["grimoire"], hero: ["pointing"] };
const REMINDER_EFFECTS = {
	poboy: { "3 Votes": { voteMultiplier: 3 } },
	bandit: { "Negative Vote": { voteMultiplier: -1 } },
};

const TYPES_BY_HASH = {
	"9b206f30a66610e7a20afe9459743d2947f9c15772ace1dd7ac836af76fca086": {
		id: "innocent",
		display: "Innocent",
		plural: "Innocents",
	},
	"8977913fcc5dcbc16c9d59dbc2917137ce3ea02d0505e569777b3bd65ff39583": {
		id: "stranger",
		display: "Stranger",
		plural: "Strangers",
	},
	"bbebec50e47b8dc6d083a13c6cb73bbff9822283e2557211439c38c010ac2eda": {
		id: "henchman",
		display: "Henchman",
		plural: "Henchmen",
	},
	"bf141eb335060ee2aaf05c8cdeeb4a234a37418cfa086b8d414c60cbf9104f2f": {
		id: "boss-monster",
		display: "Boss Monster",
		plural: "Boss Monsters",
	},
	"2d5a3ad551501170f7a1ddf141b99a6c8e428a96e9cfedb59c97a1f0808a0909": {
		id: "drifter",
		display: "Drifter",
		plural: "Drifters",
	},
};

function sha256(text) {
	return createHash("sha256").update(text).digest("hex");
}

function applySwaps(text, swaps) {
	let result = text;
	const sorted = [...swaps].sort((a, b) => b.from.length - a.from.length);
	for (const { from, to } of sorted) {
		const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		result = result.replace(
			new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "gi"),
			() => to,
		);
	}
	return result;
}

function displayTeamWord(team) {
	const key = team.toLowerCase();
	return key.charAt(0).toUpperCase() + key.slice(1);
}

function writeJson(path, value) {
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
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

const byHash = new Map();
for (const role of roles) {
	if (typeof role?.id === "string") {
		byHash.set(sha256(role.id.toLowerCase()), role);
	}
}

const teamSwaps = [];
const seenTeams = new Set();
for (const role of roles) {
	if (typeof role?.team !== "string") continue;
	const key = role.team.toLowerCase();
	if (seenTeams.has(key)) continue;
	seenTeams.add(key);
	const mapped = TYPES_BY_HASH[sha256(key)];
	if (!mapped) continue;
	const display = displayTeamWord(key);
	teamSwaps.push({ from: display, to: mapped.display });
	teamSwaps.push({ from: `${display}s`, to: mapped.plural });
}

const mapped = ROSTER.map((entry) => {
	const role = byHash.get(entry.officialHash);
	if (!role) {
		console.error(`No downloaded role matches ${entry.id} by hash.`);
		process.exit(1);
	}
	return { entry, role };
});

const swaps = [
	...mapped.map(({ entry, role }) => ({ from: role.name, to: entry.name })),
	...teamSwaps,
];

const swap = (text) => applySwaps(text, swaps);

mkdirSync(join(outputDir, "characters"), { recursive: true });
mkdirSync(join(outputDir, "theme"), { recursive: true });
writeJson(join(outputDir, "pack.json"), {
	id: "issues-arising",
	name: "Issues Arising",
	version: "1.0.0",
	author: "ClockinghamPalace",
	license: "MIT",
	engine: ">=1.0.0",
});
writeJson(join(outputDir, "theme", "rooms.json"), { rooms: ROOMS });

for (const { entry, role } of mapped) {
	const bagDisabled =
		Array.isArray(role.special) &&
		role.special.some((item) => item?.name === "bag-disabled");
	writeJson(join(outputDir, "characters", `${entry.id}.json`), {
		id: entry.id,
		name: entry.name,
		team: entry.team,
		ability: swap(role.ability),
		reminders: (role.reminders ?? []).map(swap),
		globalReminders: (role.remindersGlobal ?? []).map(swap),
		...(REMINDER_EFFECTS[entry.id]
			? { reminderEffects: REMINDER_EFFECTS[entry.id] }
			: {}),
		...(FLAGS[entry.id] ? { flags: FLAGS[entry.id] } : {}),
		...(role.setup === true ? { setupModifier: true } : {}),
		...(bagDisabled ? { bagDisabled: true } : {}),
		...(NIGHT_ORDER[entry.id] ? { night: NIGHT_ORDER[entry.id] } : {}),
		officialIdHash: entry.officialHash,
	});
}
