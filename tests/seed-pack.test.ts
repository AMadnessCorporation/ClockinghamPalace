import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const scriptPath = resolve(root, "scripts", "make-seed-pack.mjs");
const nameScanPath = resolve(root, "scripts", "name-scan.mjs");
const nameHashesPath = resolve(root, "scripts", "name-hashes.json");
const packDir = resolve(root, "packs", "issues-arising");

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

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
] as const;

const TYPE_DISPLAY = {
	innocent: "Innocent",
	stranger: "Stranger",
	henchman: "Henchman",
	"boss-monster": "Boss Monster",
	drifter: "Drifter",
} as const;

const TYPE_BY_OFFICIAL_HASH: Record<
	string,
	{ id: string; display: string; plural: string }
> = {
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

type OfficialRole = {
	id: string;
	name: string;
	team: string;
	ability: string;
	reminders?: string[];
	remindersGlobal?: string[];
	flavor?: string;
	firstNightReminder?: string;
	otherNightReminder?: string;
};

type PackMeta = {
	id: string;
	name: string;
	version: string;
	author: string;
	license: string;
	engine: string;
};

type PackCharacter = {
	id: string;
	name: string;
	team: string;
	ability: string;
	reminders: string[];
	globalReminders: string[];
	officialIdHash: string;
};

type PackRooms = {
	rooms: string[];
};

const EXPECTED_ROOMS = ["Tavern", "Orchard", "Mill", "Chapel"] as const;

function readPackRoomsAt(dir: string): string[] {
	const parsed = JSON.parse(
		readFileSync(join(dir, "theme", "rooms.json"), "utf8"),
	) as PackRooms;
	return parsed.rooms;
}

type SwapEntry = { from: string; to: string };

function findOfficialRolesUrl(): string | undefined {
	if (process.env.OFFICIAL_ROLES_URL?.trim()) return process.env.OFFICIAL_ROLES_URL;
	const envPath = resolve(root, ".env");
	if (existsSync(envPath)) {
		for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
			const match = line.match(/^\s*OFFICIAL_ROLES_URL\s*=\s*(.*?)\s*$/);
			if (match) return match[1].replace(/^["']|["']$/g, "");
		}
	}
	return undefined;
}

const officialRolesUrlValue = findOfficialRolesUrl();
if (!officialRolesUrlValue) {
	console.error(
		"Skipping seed-pack tests: OFFICIAL_ROLES_URL is not set in the environment or .env",
	);
}
const describeSeed = officialRolesUrlValue ? describe : describe.skip;

function officialRolesUrl(): string {
	if (officialRolesUrlValue) return officialRolesUrlValue;
	throw new Error("OFFICIAL_ROLES_URL is not set in the environment or .env");
}

async function downloadOfficialRoles(): Promise<OfficialRole[]> {
	const response = await fetch(officialRolesUrl());
	if (!response.ok) {
		throw new Error(`Failed to fetch official roles: ${response.status}`);
	}
	const payload = (await response.json()) as unknown;
	const roles = Array.isArray(payload)
		? payload
		: Object.values(payload as Record<string, unknown>).find(Array.isArray);
	if (!Array.isArray(roles)) {
		throw new Error("Official roles payload did not contain an array");
	}
	return roles as OfficialRole[];
}

let officialRolesPromise: Promise<OfficialRole[]> | undefined;

function officialRoles(): Promise<OfficialRole[]> {
	officialRolesPromise ??= downloadOfficialRoles();
	return officialRolesPromise;
}

function hashId(id: string): string {
	return sha256(id.toLowerCase());
}

function readPackAt(dir: string): {
	meta: PackMeta;
	files: string[];
	characters: PackCharacter[];
} {
	const meta = JSON.parse(
		readFileSync(join(dir, "pack.json"), "utf8"),
	) as PackMeta;
	const files = readdirSync(join(dir, "characters"))
		.filter((file) => file.endsWith(".json"))
		.sort();
	const characters = files.map(
		(file) =>
			JSON.parse(
				readFileSync(join(dir, "characters", file), "utf8"),
			) as PackCharacter,
	);
	return { meta, files, characters };
}

function readPack() {
	return readPackAt(packDir);
}

function applySwaps(text: string, swaps: SwapEntry[]): string {
	const entries = swaps
		.map((swap) => ({
			words: swap.from.toLowerCase().split(/\s+/),
			to: swap.to,
		}))
		.sort((a, b) => b.words.length - a.words.length);
	const tokens = text.split(/([A-Za-z]+)/);
	let result = "";
	let pos = 0;
	while (pos < tokens.length) {
		if (pos % 2 === 0) {
			result += tokens[pos];
			pos += 1;
			continue;
		}
		let matched = false;
		for (const entry of entries) {
			const end = pos + 2 * (entry.words.length - 1);
			if (end >= tokens.length) continue;
			let ok = true;
			for (let k = 0; k < entry.words.length; k += 1) {
				if (tokens[pos + 2 * k].toLowerCase() !== entry.words[k]) {
					ok = false;
					break;
				}
			}
			if (ok) {
				result += entry.to;
				pos += 2 * entry.words.length - 1;
				matched = true;
				break;
			}
		}
		if (!matched) {
			result += tokens[pos];
			pos += 1;
		}
	}
	return result;
}

function hasWordSequence(text: string, phrase: string): boolean {
	const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
	const target = phrase.toLowerCase().match(/[a-z0-9]+/g) ?? [];
	if (target.length === 0) return false;
	for (let i = 0; i + target.length <= words.length; i += 1) {
		if (target.every((word, j) => words[i + j] === word)) return true;
	}
	return false;
}

function displayTeamWord(team: string): string {
	const key = team.toLowerCase();
	return key.charAt(0).toUpperCase() + key.slice(1);
}

async function expectedPack() {
	const roles = await officialRoles();
	const byHash = new Map<string, OfficialRole>();
	for (const role of roles) byHash.set(hashId(role.id), role);

	const teamSwaps: SwapEntry[] = [];
	const seenTeams = new Set<string>();
	for (const role of roles) {
		const key = role.team.toLowerCase();
		if (seenTeams.has(key)) continue;
		seenTeams.add(key);
		const mapped = TYPE_BY_OFFICIAL_HASH[sha256(key)];
		if (!mapped) continue;
		const display = displayTeamWord(key);
		teamSwaps.push({ from: display, to: mapped.display });
		teamSwaps.push({ from: `${display}s`, to: mapped.plural });
	}

	const mapped = ROSTER.map((entry) => {
		const role = byHash.get(entry.officialHash);
		if (!role) {
			throw new Error(`No downloaded role matches ${entry.id} by hash`);
		}
		return { entry, role };
	});

	const swaps: SwapEntry[] = [
		...mapped.map(({ entry, role }) => ({ from: role.name, to: entry.name })),
		...teamSwaps,
	];
	return { mapped, swaps, roles };
}

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function runScript(env: NodeJS.ProcessEnv): Promise<{
	status: number | null;
	stdout: string;
	stderr: string;
}> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(process.execPath, [scriptPath], {
			cwd: root,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", rejectRun);
		child.on("close", (status) => {
			resolveRun({ status, stdout, stderr });
		});
	});
}

async function withMockRolesServer(
	payload: unknown,
	fn: (url: string) => Promise<void>,
) {
	const server = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(payload));
	});

	await new Promise<void>((resolveListen) => {
		server.listen(0, "127.0.0.1", () => resolveListen());
	});
	const { port } = server.address() as AddressInfo;
	const url = `http://127.0.0.1:${port}/roles.json`;

	try {
		await fn(url);
	} finally {
		await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
	}
}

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

function listFilesRecursive(dir: string, prefix = ""): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(join(dir, prefix), {
		withFileTypes: true,
	})) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			files.push(...listFilesRecursive(dir, rel));
		} else {
			files.push(rel);
		}
	}
	return files.sort();
}

describeSeed("M1a.0 seed pack: generator script", () => {
	it("fails with a clear error when OFFICIAL_ROLES_URL is missing", async () => {
		const outDir = makeTempDir("seed-pack-missing-");
		const env: NodeJS.ProcessEnv = {
			...process.env,
			OUTPUT_DIR: outDir,
		};
		delete env.OFFICIAL_ROLES_URL;

		const res = await runScript(env);

		expect(res.status).not.toBe(0);
		expect(res.stderr + res.stdout).toMatch(/OFFICIAL_ROLES_URL/);
	});

	it("writes the committed pack from OFFICIAL_ROLES_URL", async () => {
		const outDir = makeTempDir("seed-pack-real-");
		const res = await runScript({
			...process.env,
			OFFICIAL_ROLES_URL: officialRolesUrl(),
			OUTPUT_DIR: outDir,
		});

		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);

		const generatedFiles = listFilesRecursive(outDir);
		const committedFiles = listFilesRecursive(packDir);
		expect(generatedFiles).toEqual(committedFiles);
		expect(
			generatedFiles.every(
				(file) =>
					file === "pack.json" ||
					file === "theme/rooms.json" ||
					/^characters\/[a-z0-9-]+\.json$/.test(file),
			),
		).toBe(true);

		for (const file of committedFiles) {
			const committed = JSON.parse(
				readFileSync(join(packDir, file), "utf8"),
			) as unknown;
			const generated = JSON.parse(
				readFileSync(join(outDir, file), "utf8"),
			) as unknown;
			expect(generated, file).toEqual(committed);
		}
	});

	it("matches roles by hash and swaps fetched official names and type words", async () => {
		const roles = await officialRoles();
		const byHash = new Map<string, OfficialRole>();
		for (const role of roles) byHash.set(hashId(role.id), role);

		const officialTeamKeys = [
			...new Set(roles.map((role) => role.team.toLowerCase())),
		].filter((team) => TYPE_BY_OFFICIAL_HASH[sha256(team)]);
		expect(officialTeamKeys).toHaveLength(5);
		const officialTeamDisplays = officialTeamKeys.map(displayTeamWord);

		const syntheticNames = ROSTER.map(
			(_, index) =>
				`Mockname${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`,
		);

		const mockPayload = ROSTER.map((entry, index) => {
			const role = byHash.get(entry.officialHash);
			if (!role) throw new Error(`No downloaded role matches ${entry.id}`);
			const self = syntheticNames[index];
			const other = syntheticNames[(index + 1) % syntheticNames.length];
			return {
				id: role.id,
				name: self,
				team: role.team,
				ability: `${self} watches ${other} near ${officialTeamDisplays.join(" and ")} plus ${officialTeamDisplays.map((word) => `${word}s`).join(" and ")}.`,
				reminders: [
					self,
					officialTeamDisplays[index % officialTeamDisplays.length],
				],
				remindersGlobal: [`Is The ${self}`],
			};
		});
		mockPayload.push({
			id: "mockdecoyone",
			name: "Decoy One",
			team: roles[0].team,
			ability: "Decoy ability",
			reminders: [],
			remindersGlobal: [],
		});

		const nameSwaps: SwapEntry[] = ROSTER.map((entry, index) => ({
			from: syntheticNames[index],
			to: entry.name,
		}));
		const teamSwaps: SwapEntry[] = officialTeamKeys.flatMap((key) => {
			const display = displayTeamWord(key);
			const mapped = TYPE_BY_OFFICIAL_HASH[sha256(key)];
			return [
				{ from: display, to: mapped.display },
				{ from: `${display}s`, to: mapped.plural },
			];
		});
		const swaps = [...nameSwaps, ...teamSwaps];

		const outDir = makeTempDir("seed-pack-mock-");
		await withMockRolesServer(mockPayload, async (url) => {
			const res = await runScript({
				...process.env,
				OFFICIAL_ROLES_URL: url,
				OUTPUT_DIR: outDir,
			});
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
		});

		expect(readPackRoomsAt(outDir)).toEqual([...EXPECTED_ROOMS]);
		const { characters } = readPackAt(outDir);
		expect(characters).toHaveLength(ROSTER.length);
		for (const [index, entry] of ROSTER.entries()) {
			const character = characters.find((c) => c.id === entry.id);
			expect(character, entry.id).toBeDefined();
			if (!character) continue;
			const self = syntheticNames[index];
			const other = syntheticNames[(index + 1) % syntheticNames.length];
			const expectedAbility = applySwaps(
				`${self} watches ${other} near ${officialTeamDisplays.join(" and ")} plus ${officialTeamDisplays.map((word) => `${word}s`).join(" and ")}.`,
				swaps,
			);
			const expectedReminders = [
				entry.name,
				TYPE_BY_OFFICIAL_HASH[
					sha256(officialTeamKeys[index % officialTeamKeys.length])
				].display,
			].map((text) => applySwaps(text, swaps));
			expect(character.name).toBe(entry.name);
			expect(character.team).toBe(entry.team);
			expect(character.officialIdHash).toBe(entry.officialHash);
			expect(character.ability).toBe(expectedAbility);
			expect(character.reminders).toEqual(expectedReminders);
			expect(character.globalReminders).toEqual([
				applySwaps(`Is The ${self}`, nameSwaps),
			]);
		}
		const serialized = JSON.stringify(characters);
		for (const synthetic of syntheticNames) {
			expect(serialized).not.toContain(synthetic);
		}
		expect(serialized).not.toContain("mockdecoyone");
		for (const display of officialTeamDisplays) {
			for (const word of [display, `${display}s`]) {
				expect(hasWordSequence(serialized, word)).toBe(false);
			}
		}
	});
});

describeSeed("M1a.0 seed pack: pack content", () => {
	it("has 22 characters and 5 Drifters with our names and type names", () => {
		const { meta, files, characters } = readPack();

		expect(meta.id).toBe("issues-arising");
		expect(meta.name).toBe("Issues Arising");
		for (const key of ["version", "author", "license", "engine"] as const) {
			expect(typeof meta[key]).toBe("string");
			expect(meta[key].trim().length).toBeGreaterThan(0);
		}

		expect(files).toHaveLength(27);
		expect(characters).toHaveLength(27);
		expect(characters.filter((c) => c.team === "drifter")).toHaveLength(5);
		expect(characters.filter((c) => c.team !== "drifter")).toHaveLength(22);

		for (const entry of ROSTER) {
			const character = characters.find((c) => c.id === entry.id);
			expect(character, entry.id).toBeDefined();
			if (!character) continue;
			expect(files).toContain(`${entry.id}.json`);
			expect(character.name).toBe(entry.name);
			expect(character.team).toBe(entry.team);
		}

		const byTeam = new Map<string, number>();
		for (const character of characters) {
			expect(Object.keys(TYPE_DISPLAY)).toContain(character.team);
			byTeam.set(character.team, (byTeam.get(character.team) ?? 0) + 1);
		}
		expect(byTeam.get("innocent")).toBe(13);
		expect(byTeam.get("stranger")).toBe(4);
		expect(byTeam.get("henchman")).toBe(4);
		expect(byTeam.get("boss-monster")).toBe(1);
		expect(byTeam.get("drifter")).toBe(5);
		expect(new Set(characters.map((c) => c.id)).size).toBe(27);
		expect(new Set(characters.map((c) => c.name)).size).toBe(27);
	});

	it("names the character Clairvoyant with id clairvoyant", () => {
		const oldWord = ["s", "eer"].join("");
		const { files, characters } = readPack();
		const character = characters.find((c) => c.id === "clairvoyant");

		expect(files).toContain("clairvoyant.json");
		expect(files).not.toContain(`${oldWord}.json`);
		expect(character).toBeDefined();
		expect(character?.name).toBe("Clairvoyant");
		expect(character?.team).toBe("innocent");
		expect(
			characters.some(
				(c) => hasWordSequence(c.id, oldWord) || hasWordSequence(c.name, oldWord),
			),
		).toBe(false);
	});

	it("includes reminders and globalReminders with our names and types", async () => {
		const { mapped, swaps } = await expectedPack();
		const { characters } = readPack();
		const byId = new Map(characters.map((c) => [c.id, c]));

		for (const { entry, role } of mapped) {
			const character = byId.get(entry.id);
			expect(character, entry.id).toBeDefined();
			if (!character) continue;
			expect(Array.isArray(character.reminders)).toBe(true);
			expect(Array.isArray(character.globalReminders)).toBe(true);
			expect(character.reminders).toEqual(
				(role.reminders ?? []).map((text) => applySwaps(text, swaps)),
			);
			expect(character.globalReminders).toEqual(
				(role.remindersGlobal ?? []).map((text) => applySwaps(text, swaps)),
			);
		}

		expect(characters.some((c) => c.reminders.length > 0)).toBe(true);
		expect(characters.some((c) => c.globalReminders.length > 0)).toBe(true);
		expect(byId.get("alcoholic")?.globalReminders).toContain(
			"Is The Alcoholic",
		);
		expect(byId.get("laundry-attendant")?.reminders).toContain("Innocent");
		expect(byId.get("detective")?.reminders).toContain("Henchman");
		expect(byId.get("adulterer")?.reminders).toContain("Is The Boss Monster");
	});

	it("swaps every official name in ability text for ours", async () => {
		const { mapped, swaps, roles } = await expectedPack();
		const { characters } = readPack();
		const byId = new Map(characters.map((c) => [c.id, c]));

		const officialTerms = new Set<string>();
		for (const role of roles) {
			officialTerms.add(role.name);
			officialTerms.add(role.id);
		}
		for (const team of new Set(roles.map((role) => role.team))) {
			const key = team.toLowerCase();
			const display = displayTeamWord(team);
			officialTerms.add(key);
			officialTerms.add(`${key}s`);
			officialTerms.add(display);
			officialTerms.add(`${display}s`);
		}

		for (const { entry, role } of mapped) {
			const character = byId.get(entry.id);
			expect(character, entry.id).toBeDefined();
			if (!character) continue;
			expect(character.ability).toBe(applySwaps(role.ability, swaps));

			const text = [
				character.name,
				character.ability,
				...character.reminders,
				...character.globalReminders,
			].join("\n");
			for (const term of officialTerms) {
				expect(
					hasWordSequence(text, term),
					`${entry.id} still contains an official name or type`,
				).toBe(false);
			}
		}

		expect(byId.get("aristocrat")?.ability).toContain("Strangers");
		expect(byId.get("adulterer")?.ability).toContain("Drifters");
	});

	it("passes the import checks", async () => {
		const { meta, files, characters } = readPack();

		expect(meta.id).toBe("issues-arising");
		expect(meta.name).toBe("Issues Arising");
		for (const key of ["version", "author", "license", "engine"] as const) {
			expect(typeof meta[key]).toBe("string");
			expect(meta[key].trim().length).toBeGreaterThan(0);
		}

		for (const character of characters) {
			expect(character.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
			expect(files).toContain(`${character.id}.json`);
			expect(typeof character.name).toBe("string");
			expect(character.name.trim().length).toBeGreaterThan(0);
			expect(Object.keys(TYPE_DISPLAY)).toContain(character.team);
			expect(typeof character.ability).toBe("string");
			expect(character.ability.trim().length).toBeGreaterThan(0);
			expect(Array.isArray(character.reminders)).toBe(true);
			expect(Array.isArray(character.globalReminders)).toBe(true);
			for (const reminder of [
				...character.reminders,
				...character.globalReminders,
			]) {
				expect(typeof reminder).toBe("string");
				expect(reminder.trim().length).toBeGreaterThan(0);
			}
			expect(character.officialIdHash).toMatch(/^[0-9a-f]{64}$/);
		}

		const packByHash = new Map(
			characters.map((character) => [character.officialIdHash, character]),
		);
		expect(packByHash.size).toBe(27);

		const roles = await officialRoles();
		const expectedByHash = new Map<
			string,
			(typeof ROSTER)[number]
		>(ROSTER.map((entry) => [entry.officialHash, entry]));

		const resolveImportedId = (normalizedId: string) => {
			const direct = characters.find(
				(character) =>
					character.id.replace(/[^a-z0-9]/g, "") ===
					normalizedId.replace(/[^a-z0-9]/g, ""),
			);
			if (direct) return direct;
			return packByHash.get(sha256(normalizedId));
		};

		let resolved = 0;
		for (const role of roles) {
			const expected = expectedByHash.get(hashId(role.id));
			if (!expected) continue;
			resolved += 1;
			const character = resolveImportedId(role.id.toLowerCase());
			expect(character, role.id).toBeDefined();
			expect(character?.id).toBe(expected.id);
			expect(character?.name).toBe(expected.name);
			expect(character?.team).toBe(expected.team);
		}
		expect(resolved).toBe(27);

		const roleHashes = new Map(roles.map((role) => [hashId(role.id), role]));
		for (const character of characters) {
			expect(roleHashes.get(character.officialIdHash)).toBeDefined();
		}
	});
});

describeSeed("M1f.2 seed pack: rooms", () => {
	it("ships the Issues Arising rooms in theme/rooms.json", () => {
		expect(readPackRoomsAt(packDir)).toEqual([...EXPECTED_ROOMS]);
		const raw = readFileSync(
			join(packDir, "theme", "rooms.json"),
			"utf8",
		);
		expect(raw).not.toContain("http");
		for (const room of EXPECTED_ROOMS) {
			expect(hasWordSequence(raw, room)).toBe(true);
		}
	});

	it("generates the rooms as our own pack data, not from downloaded roles", async () => {
		const roles = await officialRoles();
		const raw = readFileSync(
			join(packDir, "theme", "rooms.json"),
			"utf8",
		);
		for (const role of roles) {
			expect(hasWordSequence(raw, role.name), role.name).toBe(false);
			expect(raw.includes(role.id), role.id).toBe(false);
		}

		const outDir = makeTempDir("seed-pack-generated-rooms-");
		const res = await runScript({
			...process.env,
			OFFICIAL_ROLES_URL: officialRolesUrl(),
			OUTPUT_DIR: outDir,
		});
		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);
		expect(readPackRoomsAt(outDir)).toEqual([...EXPECTED_ROOMS]);
		expect(readFileSync(join(outDir, "theme", "rooms.json"), "utf8")).toBe(
			raw,
		);
	});

	it("keeps the pack at 22 characters and 5 Drifters with the rooms alongside them", () => {
		const { characters } = readPackAt(packDir);
		expect(characters).toHaveLength(27);
		expect(characters.filter((c) => c.team !== "drifter")).toHaveLength(22);
		expect(characters.filter((c) => c.team === "drifter")).toHaveLength(5);
		expect(readPackRoomsAt(packDir)).toEqual([...EXPECTED_ROOMS]);
	});
});

describeSeed("M1a.0 seed pack: documentation names", () => {
	it("lists Clairvoyant on the roster in docs/packs-and-import.md", () => {
		const oldWord = ["s", "eer"].join("");
		const doc = readFileSync(
			resolve(root, "docs", "packs-and-import.md"),
			"utf8",
		);

		expect(doc).toContain("Altruist, Clairvoyant, Gravedigger");
		for (const [index, line] of doc.split("\n").entries()) {
			expect(
				hasWordSequence(line, oldWord),
				`line ${index + 1} still uses the old name`,
			).toBe(false);
		}
	});

	it("uses Clairvoyant throughout docs/walkthrough.md", () => {
		const oldWord = ["s", "eer"].join("");
		const doc = readFileSync(resolve(root, "docs", "walkthrough.md"), "utf8");

		expect(doc).toContain("| 1 | Ana | Clairvoyant | |");
		expect(doc).toContain(
			"The bag holds Clairvoyant, Devil, Altruist, Aristocrat, Introvert, Cook and Friar.",
		);
		expect(doc).toContain(
			"Place the Clairvoyant's `Red Herring` reminder on Gus",
		);
		expect(doc).toContain("Rae wakes Ana (seat 1, Clairvoyant).");
		expect(doc).toContain("Ana (Clairvoyant) picks Ben and Dev");
		for (const [index, line] of doc.split("\n").entries()) {
			expect(
				hasWordSequence(line, oldWord),
				`line ${index + 1} still uses the old name`,
			).toBe(false);
		}
	});
});

describeSeed("M1a.0 seed pack: repository checks", () => {
	it("never uses the old character name anywhere in the repo", () => {
		const oldWord = ["s", "eer"].join("");
		const files = execFileSync(
			"git",
			["-c", "safe.directory=*", "ls-files", "-z"],
			{ cwd: root, encoding: "utf8" },
		)
			.split("\0")
			.filter(Boolean);

		for (const file of files) {
			expect(
				hasWordSequence(file, oldWord),
				`${file} path still uses the old name`,
			).toBe(false);
			let buffer: Buffer;
			try {
				buffer = readFileSync(join(root, file));
			} catch {
				continue;
			}
			if (buffer.includes(0)) continue;
			for (const [index, line] of buffer
				.toString("utf8")
				.split("\n")
				.entries()) {
				expect(
					hasWordSequence(line, oldWord),
					`${file}:${index + 1} still uses the old name`,
				).toBe(false);
			}
		}
	});

	it("commits nothing downloaded from OFFICIAL_ROLES_URL", async () => {
		const roles = await officialRoles();
		const url = officialRolesUrl();
		const files = execFileSync(
			"git",
			["-c", "safe.directory=*", "ls-files", "-z"],
			{
				cwd: root,
				encoding: "utf8",
			},
		)
			.split("\0")
			.filter(Boolean);

		expect(files.some((file) => file.startsWith(".downloads/"))).toBe(false);

		const rawStrings = new Set<string>();
		for (const role of roles) {
			for (const value of [
				role.flavor,
				role.firstNightReminder,
				role.otherNightReminder,
			]) {
				if (typeof value === "string" && value.trim().length > 10) {
					rawStrings.add(value);
				}
			}
		}

		for (const file of files) {
			let buffer: Buffer;
			try {
				buffer = readFileSync(join(root, file));
			} catch {
				continue;
			}
			if (buffer.includes(0)) continue;
			const content = buffer.toString("utf8");
			expect(content.includes(url), `${file} contains the roles URL`).toBe(
				false,
			);
			for (const raw of rawStrings) {
				if (content.includes(raw)) {
					expect.fail(`${file} contains raw downloaded text`);
				}
			}
		}
	});

	it("passes the name scan over the generated pack", () => {
		const dir = makeTempDir("seed-pack-scan-");
		git(dir, ["init", "-b", "main"]);
		writeFileSync(join(dir, "README.md"), "clean initial commit\n");
		git(dir, ["add", "README.md"]);
		git(dir, ["commit", "-m", "chore: init"]);
		git(dir, ["checkout", "-b", "chunk/m1a.0"]);
		mkdirSync(join(dir, "packs"), { recursive: true });
		cpSync(packDir, join(dir, "packs", "issues-arising"), {
			recursive: true,
		});
		git(dir, ["add", "packs"]);
		git(dir, ["commit", "-m", "feat: M1a.0 seed pack"]);

		const env: NodeJS.ProcessEnv = {
			...process.env,
			NAME_HASHES_PATH: nameHashesPath,
			NAME_SCAN_BASE: "main",
		};
		delete env.GITHUB_HEAD_REF;
		delete env.GITHUB_BASE_REF;
		const res = spawnSync(process.execPath, [nameScanPath], {
			cwd: dir,
			env,
			encoding: "utf8",
		});
		expect(res.stderr + res.stdout).toBe("");
		expect(res.status).toBe(0);
	});
});
