import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type GameCharacter,
	type ImportChoice,
	type ImportResult,
	isGameCharacter,
	type LibraryScript,
	planImport,
	type ScriptCharacter,
	writeScript,
} from "@clockingham/palace-engine";
import { packCharacters, packScripts } from "./pack.js";
import type { FrozenScript } from "./types.js";

type StoredCharacter = {
	imported: number;
	character: ScriptCharacter;
};

export type Library = ReturnType<typeof openLibrary>;

export function builtinScript(id: string): FrozenScript | null {
	const script = packScripts().find((candidate) => candidate.id === id);
	if (!script) return null;
	return {
		id: script.id,
		name: script.meta?.name ?? script.id,
		meta: script.meta,
		characters: script.characters,
	};
}

export function defaultScript(): FrozenScript {
	const first = packScripts()[0];
	if (!first) {
		return {
			id: "issues-arising",
			name: "Issues Arising",
			meta: null,
			characters: [],
		};
	}
	return {
		id: first.id,
		name: first.meta?.name ?? first.id,
		meta: first.meta,
		characters: first.characters,
	};
}

export function openLibrary(options: { dataDir?: string } = {}) {
	const dataDir = options.dataDir;
	let loaded = false;
	let userCharacters: StoredCharacter[] = [];
	const scriptEntries: LibraryScript[] = [];
	let writeCounter = 0;

	const charactersDir = dataDir ? join(dataDir, "characters") : null;
	const scriptsDir = dataDir ? join(dataDir, "scripts") : null;
	const lastScriptPath = dataDir ? join(dataDir, "last-script.json") : null;

	const fileNameFor = (id: string) =>
		`${Buffer.from(id, "utf8").toString("hex")}.json`;

	const writeJson = (dir: string | null, name: string, value: unknown) => {
		if (!dir) return;
		mkdirSync(dir, { recursive: true });
		const target = join(dir, name);
		const temp = join(dir, `.tmp-${process.pid}-${writeCounter++}`);
		writeFileSync(temp, JSON.stringify(value));
		renameSync(temp, target);
	};

	const removeFile = (dir: string | null, name: string) => {
		if (!dir) return;
		rmSync(join(dir, name), { force: true });
	};

	const scriptNumber = (id: string) => {
		const match = /^script-(\d+)$/.exec(id);
		return match ? Number(match[1]) : 0;
	};

	const load = () => {
		if (loaded) return;
		loaded = true;
		if (charactersDir && existsSync(charactersDir)) {
			for (const name of readdirSync(charactersDir)) {
				if (!name.endsWith(".json") || name.startsWith(".")) continue;
				try {
					const raw = JSON.parse(
						readFileSync(join(charactersDir, name), "utf8"),
					) as StoredCharacter;
					if (typeof raw?.imported === "number" && raw.character) {
						userCharacters.push(raw);
					}
				} catch {
					// Skip unreadable character files.
				}
			}
			userCharacters.sort((a, b) => a.imported - b.imported);
		}
		if (scriptsDir && existsSync(scriptsDir)) {
			for (const name of readdirSync(scriptsDir)) {
				if (!name.endsWith(".json") || name.startsWith(".")) continue;
				try {
					const raw = JSON.parse(
						readFileSync(join(scriptsDir, name), "utf8"),
					) as LibraryScript;
					if (typeof raw?.id === "string" && Array.isArray(raw.characterIds)) {
						scriptEntries.push(raw);
					}
				} catch {
					// Skip unreadable script files.
				}
			}
			scriptEntries.sort((a, b) => scriptNumber(a.id) - scriptNumber(b.id));
		}
	};

	const nextScriptNumber = () => {
		let max = 0;
		for (const script of scriptEntries) {
			max = Math.max(max, scriptNumber(script.id));
		}
		return max + 1;
	};

	const characters = () => {
		load();
		return [
			...packCharacters().map((character) => ({
				character,
				imported: 0,
				builtin: true,
			})),
			...userCharacters.map((entry) => ({
				character: entry.character,
				imported: entry.imported,
				builtin: false,
			})),
		];
	};

	const listScripts = () => {
		load();
		return scriptEntries.map((script) => ({
			id: script.id,
			meta: script.meta,
			characterIds: [...script.characterIds],
		}));
	};

	const importFiles = (
		files: string[],
		choices: Record<string, ImportChoice> = {},
	): ImportResult => {
		load();
		const parsed: unknown[][] = [];
		for (const text of files) {
			if (Buffer.byteLength(text, "utf8") > 5 * 1024 * 1024) {
				return { status: "invalid", message: "Each file must be 5 MB or smaller." };
			}
			let value: unknown;
			try {
				value = JSON.parse(text);
			} catch {
				return { status: "invalid", message: "File is not valid JSON." };
			}
			if (!Array.isArray(value)) {
				return { status: "invalid", message: "A script must be an array." };
			}
			parsed.push(value);
		}
		const plan = planImport(
			parsed,
			{
				builtins: packCharacters(),
				characters: userCharacters.map((entry) => ({ ...entry })),
				scripts: scriptEntries.map((script) => ({
					...script,
					characterIds: [...script.characterIds],
				})),
				nextScriptNumber: nextScriptNumber(),
			},
			choices,
		);
		if (!("removeCharacterIds" in plan)) return plan.result;
		const result = plan.result;
		// Additions are written first and removals last, so a failed write never loses a character.
		for (const entry of plan.addedCharacters) {
			writeJson(charactersDir, fileNameFor(entry.character.id), {
				imported: entry.imported,
				character: entry.character,
			});
		}
		if (result.replaced.length > 0) {
			for (const script of scriptEntries) {
				let changed = false;
				const ids = script.characterIds.map((id) => {
					let next = id;
					for (const mapping of result.replaced) {
						if (next === mapping.from) next = mapping.to;
					}
					if (next !== id) changed = true;
					return next;
				});
				if (changed) {
					writeJson(scriptsDir, fileNameFor(script.id), {
						...script,
						characterIds: ids,
					});
					script.characterIds = ids;
				}
			}
		}
		userCharacters.sort((a, b) => a.imported - b.imported);
		const newScripts =
			result.scripts ?? (result.script ? [result.script] : []);
		for (const script of newScripts) {
			scriptEntries.push({
				id: script.id,
				meta: script.meta,
				characterIds: [...script.characterIds],
			});
			writeJson(scriptsDir, fileNameFor(script.id), script);
		}
		// A replaced id that is reused by its replacement is already overwritten on disk.
		const addedIds = new Set(
			plan.addedCharacters.map((entry) => entry.character.id),
		);
		for (const id of plan.removeCharacterIds) {
			userCharacters = userCharacters.filter(
				(entry) => entry.character.id !== id,
			);
			if (!addedIds.has(id)) removeFile(charactersDir, fileNameFor(id));
		}
		userCharacters.push(...plan.addedCharacters);
		return result;
	};

	const deleteScript = (id: string): boolean => {
		load();
		const index = scriptEntries.findIndex((script) => script.id === id);
		if (index < 0) return false;
		scriptEntries.splice(index, 1);
		removeFile(scriptsDir, fileNameFor(id));
		return true;
	};

	const deleteCharacter = (
		id: string,
	): "deleted" | "not found" | "builtin" | "in use" => {
		load();
		if (packCharacters().some((character) => character.id === id)) {
			return "builtin";
		}
		const index = userCharacters.findIndex(
			(entry) => entry.character.id === id,
		);
		if (index < 0) return "not found";
		if (scriptEntries.some((script) => script.characterIds.includes(id))) {
			return "in use";
		}
		userCharacters.splice(index, 1);
		removeFile(charactersDir, fileNameFor(id));
		return "deleted";
	};

	const exportScript = (id: string): Array<Record<string, unknown>> | null => {
		load();
		const builtin = packScripts().find((candidate) => candidate.id === id);
		if (builtin) {
			return writeScript({
				meta: builtin.meta,
				characters: builtin.characters,
			});
		}
		const script = scriptEntries.find((candidate) => candidate.id === id);
		if (!script) return null;
		const byId = new Map<string, ScriptCharacter>();
		for (const character of packCharacters()) byId.set(character.id, character);
		for (const entry of userCharacters) {
			byId.set(entry.character.id, entry.character);
		}
		const scriptCharacters: ScriptCharacter[] = [];
		for (const characterId of script.characterIds) {
			const character = byId.get(characterId);
			if (character) scriptCharacters.push(character);
		}
		return writeScript({ meta: script.meta, characters: scriptCharacters });
	};


	const resolveScript = (id: string): FrozenScript | null => {
		const builtin = builtinScript(id);
		if (builtin) return builtin;
		load();
		const script = scriptEntries.find((candidate) => candidate.id === id);
		if (!script) return null;
		const byId = new Map<string, ScriptCharacter>();
		for (const character of packCharacters()) byId.set(character.id, character);
		for (const entry of userCharacters) byId.set(entry.character.id, entry.character);
		const characters: GameCharacter[] = [];
		for (const characterId of script.characterIds) {
			const character = byId.get(characterId);
			if (character && isGameCharacter(character)) {
				characters.push({ ...character });
			}
		}
		return {
			id: script.id,
			name: script.meta?.name ?? script.id,
			meta: script.meta,
			characters,
		};
	};

	const lastScript = (): FrozenScript | null => {
		if (!lastScriptPath || !existsSync(lastScriptPath)) return null;
		try {
			const raw = JSON.parse(
				readFileSync(lastScriptPath, "utf8"),
			) as Partial<FrozenScript>;
			if (
				typeof raw.id === "string" &&
				typeof raw.name === "string" &&
				Array.isArray(raw.characters)
			) {
				return {
					id: raw.id,
					name: raw.name,
					meta: raw.meta ?? null,
					characters: raw.characters,
				};
			}
		} catch {
			// Ignore an unreadable remembered script.
		}
		return null;
	};

	const rememberScript = (script: FrozenScript): void => {
		if (!dataDir) return;
		writeJson(dataDir, "last-script.json", script);
	};

	return {
		characters,
		scripts: listScripts,
		importFiles,
		deleteScript,
		deleteCharacter,
		exportScript,
		resolveScript,
		lastScript,
		rememberScript,
	};
}

export function handleLibraryRequest(
	library: Library,
	method: string,
	path: string,
	body?: unknown,
): { status: number; body: unknown } {
	let segments: string[];
	try {
		segments = path
			.split("/")
			.filter(Boolean)
			.map((s) => decodeURIComponent(s));
	} catch {
		return { status: 400, body: { error: "Bad path" } };
	}
	if (!(segments[0] === "api" && segments[1] === "library")) {
		return { status: 404, body: { error: "Not found" } };
	}
	if (method === "POST" && segments.length === 3 && segments[2] === "import") {
		const record =
			typeof body === "object" && body !== null && !Array.isArray(body)
				? (body as Record<string, unknown>)
				: {};
		const files = record.files;
		if (
			!Array.isArray(files) ||
			!files.every((entry): entry is string => typeof entry === "string")
		) {
			return {
				status: 400,
				body: {
					error: "INVALID_BODY",
					message: "Send a files array of strings.",
				},
			};
		}
		const choices: Record<string, ImportChoice> = {};
		if (record.choices !== undefined) {
			if (
				typeof record.choices !== "object" ||
				record.choices === null ||
				Array.isArray(record.choices)
			) {
				return {
					status: 400,
					body: { error: "INVALID_BODY", message: "choices must be an object." },
				};
			}
			for (const [key, value] of Object.entries(
				record.choices as Record<string, unknown>,
			)) {
				if (value === "replace" || value === "keep") {
					choices[key] = value;
				}
			}
		}
		const result = library.importFiles(files, choices);
		return { status: result.status === "invalid" ? 400 : 200, body: result };
	}
	if (method === "GET" && segments.length === 2) {
		return {
			status: 200,
			body: {
				characters: library
					.characters()
					.map(({ character, builtin }) => ({ ...character, builtin })),
				scripts: [
					...packScripts().map((script) => ({
						id: script.id,
						name: script.meta?.name ?? null,
						author:
							typeof script.meta?.author === "string"
								? script.meta.author
								: null,
						meta: script.meta,
						characterIds: script.characters.map((character) => character.id),
						builtin: true,
					})),
					...library.scripts().map((script) => ({
						id: script.id,
						name: script.meta?.name ?? null,
						author:
							typeof script.meta?.author === "string"
								? script.meta.author
								: null,
						meta: script.meta,
						characterIds: script.characterIds,
						builtin: false,
					})),
				],
			},
		};
	}
	if (
		method === "GET" &&
		segments.length === 5 &&
		segments[2] === "scripts" &&
		segments[4] === "export"
	) {
		const exported = library.exportScript(segments[3] ?? "");
		if (exported === null) {
			return { status: 404, body: { error: "Not found" } };
		}
		return { status: 200, body: exported };
	}
	if (
		method === "DELETE" &&
		segments.length === 4 &&
		segments[2] === "scripts"
	) {
		const id = segments[3] ?? "";
		if (packScripts().some((script) => script.id === id)) {
			return { status: 403, body: { error: "BUILTIN" } };
		}
		if (!library.deleteScript(id)) {
			return { status: 404, body: { error: "NOT_FOUND" } };
		}
		return { status: 200, body: { ok: true } };
	}
	if (
		method === "DELETE" &&
		segments.length === 4 &&
		segments[2] === "characters"
	) {
		const outcome = library.deleteCharacter(segments[3] ?? "");
		if (outcome === "deleted") return { status: 200, body: { ok: true } };
		if (outcome === "builtin") return { status: 403, body: { error: "BUILTIN" } };
		if (outcome === "in use") {
			return { status: 409, body: { error: "IN_USE" } };
		}
		return { status: 404, body: { error: "NOT_FOUND" } };
	}
	return { status: 404, body: { error: "Not found" } };
}
