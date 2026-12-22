import {
	readScript,
	type Script,
	type ScriptCharacter,
	type ScriptMeta,
} from "./script.js";

export type LibraryCharacter = {
	character: ScriptCharacter;
	imported: number;
	builtin: boolean;
};

export type LibraryScript = {
	id: string;
	meta: ScriptMeta | null;
	characterIds: string[];
};

export type ImportConflict = {
	id: string;
	existing: ScriptCharacter;
	incoming: ScriptCharacter;
};

export type ImportChoice = "replace" | "keep";

export type ImportFileSummary = {
	added: ScriptCharacter[];
	resolved: Array<{ entry: string; id: string }>;
	script: LibraryScript | null;
};

export type ImportResult =
	| { status: "invalid"; message: string }
	| { status: "unresolved"; ids: string[] }
	| { status: "conflicts"; conflicts: ImportConflict[] }
	| {
			status: "imported";
			added: ScriptCharacter[];
			resolved: Array<{ entry: string; id: string }>;
			script: LibraryScript | null;
			scripts?: LibraryScript[];
			replaced: Array<{ from: string; to: string }>;
			files: ImportFileSummary[];
	  };

export type ImportPlan =
	| { result: Exclude<ImportResult, { status: "imported" }> }
	| {
			result: Extract<ImportResult, { status: "imported" }>;
			removeCharacterIds: string[];
			addedCharacters: Array<{ character: ScriptCharacter; imported: number }>;
	  };

export type ImportLibrary = {
	builtins: ScriptCharacter[];
	characters: Array<{ character: ScriptCharacter; imported: number }>;
	scripts: LibraryScript[];
	nextScriptNumber: number;
};

export function normaliseId(value: string): string {
	return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function nightOrder(script: Script, night: "first" | "other"): string[] {
	const key = night === "first" ? "firstNight" : "otherNight";
	const override = script.meta ? script.meta[key] : undefined;
	if (Array.isArray(override)) {
		const ids = new Set(script.characters.map((character) => character.id));
		return override.filter(
			(id): id is string => typeof id === "string" && ids.has(id),
		);
	}
	return script.characters
		.filter((character) => {
			const value = character[key];
			return typeof value === "number" && value > 0;
		})
		.sort((a, b) => {
			const diff = (a[key] as number) - (b[key] as number);
			return diff !== 0 ? diff : a.id.localeCompare(b.id);
		})
		.map((character) => character.id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ParsedEntry =
	| { kind: "full"; character: ScriptCharacter; resolvedId?: string }
	| { kind: "idOnly"; entry: string; resolvedId?: string };

type ParsedFile = {
	meta: ScriptMeta | null;
	entries: ParsedEntry[];
	hasMeta: boolean;
	hasIdOnly: boolean;
};

function invalid(message: string): ImportPlan {
	return { result: { status: "invalid", message } };
}

export function planImport(
	files: unknown[][],
	library: ImportLibrary,
	choices: Record<string, ImportChoice> = {},
): ImportPlan {
	const parsedFiles: ParsedFile[] = [];
	for (const rawFile of files) {
		if (!Array.isArray(rawFile)) {
			return invalid("A script must be an array.");
		}
		let meta: ScriptMeta | null = null;
		let hasMeta = false;
		let hasIdOnly = false;
		let count = 0;
		const entries: ParsedEntry[] = [];
		for (let index = 0; index < rawFile.length; index += 1) {
			const raw = rawFile[index];
			if (isRecord(raw) && raw.id === "_meta") {
				try {
					meta = readScript([raw]).meta;
				} catch (error) {
					return invalid(
						error instanceof Error ? error.message : "Invalid _meta entry.",
					);
				}
				hasMeta = true;
				continue;
			}
			count += 1;
			if (count > 300) {
				return invalid("A file may have at most 300 character entries.");
			}
			if (typeof raw === "string") {
				if (raw.length === 0) {
					return invalid(`Script entry ${index} needs a string id.`);
				}
				entries.push({ kind: "idOnly", entry: raw });
				hasIdOnly = true;
				continue;
			}
			if (!isRecord(raw)) {
				return invalid(`Script entry ${index} needs a string id.`);
			}
			const keys = Object.keys(raw);
			if (keys.length === 1 && keys[0] === "id") {
				if (typeof raw.id !== "string" || raw.id.length === 0) {
					return invalid(`Script entry ${index} needs a string id.`);
				}
				entries.push({ kind: "idOnly", entry: raw.id });
				hasIdOnly = true;
				continue;
			}
			if (typeof raw.id !== "string" || raw.id.length === 0) {
				return invalid(`Script entry ${index} needs a string id.`);
			}
			try {
				const character = readScript([raw]).characters[0];
				entries.push({ kind: "full", character });
			} catch (error) {
				return invalid(
					error instanceof Error ? error.message : "Invalid character entry.",
				);
			}
		}
		parsedFiles.push({ meta, entries, hasMeta, hasIdOnly });
	}

	type WorkingCharacter = {
		character: ScriptCharacter;
		imported: number;
		builtin: boolean;
		batch: boolean;
		alive: boolean;
		fileIndex: number;
	};
	let importedCounter = library.characters.reduce(
		(max, entry) => Math.max(max, entry.imported),
		0,
	);
	const working: WorkingCharacter[] = [
		...library.builtins.map((character) => ({
			character,
			imported: 0,
			builtin: true,
			batch: false,
			alive: true,
			fileIndex: -1,
		})),
		...library.characters.map((entry) => ({
			character: entry.character,
			imported: entry.imported,
			builtin: false,
			batch: false,
			alive: true,
			fileIndex: -1,
		})),
	];
	const workingScripts = library.scripts.map((script) => ({
		...script,
		characterIds: [...script.characterIds],
	}));
	const conflicts: ImportConflict[] = [];
	let hasMissingChoice = false;
	const removedIds = new Set<string>();
	const replaced: Array<{ from: string; to: string }> = [];
	const idTaken = (id: string) =>
		working.some((entry) => entry.alive && entry.character.id === id);
	const suffixId = (base: string) => {
		let suffix = 2;
		while (idTaken(`${base}-${suffix}`)) suffix += 1;
		return `${base}-${suffix}`;
	};
	const rewriteScriptIds = (from: string, to: string) => {
		if (from === to) return;
		for (const script of workingScripts) {
			script.characterIds = script.characterIds.map((id) =>
				id === from ? to : id,
			);
		}
		replaced.push({ from, to });
	};
	const addCharacter = (character: ScriptCharacter, fileIndex: number) => {
		importedCounter += 1;
		working.push({
			character,
			imported: importedCounter,
			builtin: false,
			batch: true,
			alive: true,
			fileIndex,
		});
	};
	const resolved: Array<{ entry: string; id: string }> = [];
	const fileResolved: Array<Array<{ entry: string; id: string }>> =
		parsedFiles.map(() => []);
	const recordResolved = (
		fileIndex: number,
		entry: string,
		id: string,
	) => {
		const item = { entry, id };
		resolved.push(item);
		fileResolved[fileIndex].push(item);
	};

	for (let fileIndex = 0; fileIndex < parsedFiles.length; fileIndex += 1) {
		const file = parsedFiles[fileIndex];
		for (const entry of file.entries) {
			if (entry.kind !== "full") continue;
			const incoming = entry.character;
			const normName = normaliseId(incoming.name);
			const ability = incoming.ability.trim();
			let reused: WorkingCharacter | undefined;
			for (let index = working.length - 1; index >= 0; index -= 1) {
				const candidate = working[index];
				if (!candidate.alive) continue;
				if (
					normaliseId(candidate.character.name) === normName &&
					candidate.character.ability.trim() === ability
				) {
					reused = candidate;
					break;
				}
			}
			if (reused) {
				entry.resolvedId = reused.character.id;
				if (reused.character.id !== incoming.id) {
					recordResolved(fileIndex, incoming.id, reused.character.id);
				}
				continue;
			}
			const matching = working.filter(
				(candidate) =>
					candidate.alive &&
					!candidate.builtin &&
					!candidate.batch &&
					(candidate.character.id === incoming.id ||
						normaliseId(candidate.character.name) === normName),
			);
			if (matching.length > 0) {
				for (const candidate of matching) {
					conflicts.push({
						id: candidate.character.id,
						existing: candidate.character,
						incoming,
					});
				}
				const missing = matching.some(
					(candidate) => choices[candidate.character.id] === undefined,
				);
				if (missing) {
					hasMissingChoice = true;
					entry.resolvedId = incoming.id;
					continue;
				}
				const toReplace = matching.filter(
					(candidate) => choices[candidate.character.id] === "replace",
				);
				for (const candidate of toReplace) {
					candidate.alive = false;
					removedIds.add(candidate.character.id);
				}
				let finalId = incoming.id;
				if (idTaken(finalId)) finalId = suffixId(finalId);
				for (const candidate of toReplace) {
					rewriteScriptIds(candidate.character.id, finalId);
				}
				const saved: ScriptCharacter = { ...incoming, id: finalId };
				addCharacter(saved, fileIndex);
				entry.resolvedId = finalId;
				if (finalId !== incoming.id) {
					recordResolved(fileIndex, incoming.id, finalId);
				}
				continue;
			}
			let finalId = incoming.id;
			const builtinSameId = working.some(
				(candidate) =>
					candidate.alive &&
					candidate.builtin &&
					candidate.character.id === incoming.id,
			);
			if (builtinSameId || idTaken(finalId)) finalId = suffixId(finalId);
			const saved: ScriptCharacter = { ...incoming, id: finalId };
			addCharacter(saved, fileIndex);
			entry.resolvedId = finalId;
			if (finalId !== incoming.id) {
				recordResolved(fileIndex, incoming.id, finalId);
			}
		}
	}

	const unresolved: string[] = [];
	const unresolvedSet = new Set<string>();
	for (let fileIndex = 0; fileIndex < parsedFiles.length; fileIndex += 1) {
		const file = parsedFiles[fileIndex];
		for (const entry of file.entries) {
			if (entry.kind !== "idOnly") continue;
			const wanted = entry.entry;
			let found: WorkingCharacter | undefined;
			for (const candidate of working) {
				if (candidate.alive && candidate.character.id === wanted) {
					found = candidate;
					break;
				}
			}
			if (!found) {
				const wantedName = normaliseId(wanted);
				for (const candidate of working) {
					if (!candidate.alive) continue;
					const candidateName = normaliseId(candidate.character.name);
					if (candidateName !== wantedName) continue;
					if (
						!found ||
						candidate.imported > found.imported ||
						(candidate.imported === found.imported &&
							working.indexOf(candidate) > working.indexOf(found))
					) {
						found = candidate;
					}
				}
			}
			if (!found) {
				if (!unresolvedSet.has(wanted)) {
					unresolvedSet.add(wanted);
					unresolved.push(wanted);
				}
				continue;
			}
			entry.resolvedId = found.character.id;
			recordResolved(fileIndex, wanted, found.character.id);
		}
	}
	if (unresolved.length > 0) {
		return { result: { status: "unresolved", ids: unresolved } };
	}
	if (hasMissingChoice) {
		return { result: { status: "conflicts", conflicts } };
	}

	let nextScriptNumber = library.nextScriptNumber;
	const newScripts: LibraryScript[] = [];
	const fileScripts: Array<LibraryScript | null> = parsedFiles.map(() => null);
	for (let fileIndex = 0; fileIndex < parsedFiles.length; fileIndex += 1) {
		const file = parsedFiles[fileIndex];
		if (!file.hasMeta && !file.hasIdOnly) continue;
		const characterIds = file.entries.map((entry) => entry.resolvedId ?? "");
		const savedScript = {
			id: `script-${nextScriptNumber}`,
			meta: file.meta,
			characterIds,
		};
		newScripts.push(savedScript);
		fileScripts[fileIndex] = savedScript;
		nextScriptNumber += 1;
	}
	const addedEntries = working.filter((entry) => entry.batch && entry.alive);
	const script = newScripts[0] ?? null;
	return {
		result: {
			status: "imported",
			added: addedEntries.map((entry) => entry.character),
			resolved,
			script,
			...(newScripts.length > 1 ? { scripts: newScripts } : {}),
			replaced,
			files: parsedFiles.map((_, fileIndex) => ({
				added: addedEntries
					.filter((entry) => entry.fileIndex === fileIndex)
					.map((entry) => entry.character),
				resolved: fileResolved[fileIndex] ?? [],
				script: fileScripts[fileIndex] ?? null,
			})),
		},
		removeCharacterIds: [...removedIds],
		addedCharacters: addedEntries.map((entry) => ({
			character: entry.character,
			imported: entry.imported,
		})),
	};
}
