import { scenarioMode } from "./env.js";
import type { StoredSession } from "./types.js";

export function readHashToken(): string | null {
	const raw = window.location.hash.replace(/^#/, "");
	if (!raw) return null;
	const token = new URLSearchParams(raw).get("token");
	return token ? token : null;
}

export function storageKeyFor(tableId: string): string {
	return `clockingham:${tableId}`;
}

export function readStored(tableId: string): StoredSession | null {
	if (scenarioMode) return null;
	try {
		const raw = window.localStorage.getItem(storageKeyFor(tableId));
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const value = parsed as Record<string, unknown>;
		if (
			typeof value.tableId !== "string" ||
			typeof value.token !== "string"
		) {
			return null;
		}
		return {
			tableId: value.tableId,
			token: value.token,
			name: typeof value.name === "string" ? value.name : "",
			pronouns: typeof value.pronouns === "string" ? value.pronouns : "",
			mic: typeof value.mic === "boolean" ? value.mic : false,
		};
	} catch {
		return null;
	}
}

export function writeStored(tableId: string, value: StoredSession): void {
	if (scenarioMode) return;
	try {
		window.localStorage.setItem(storageKeyFor(tableId), JSON.stringify(value));
	} catch {
		// Storage may be unavailable; the session still works until refresh.
	}
}

export function stripHostToken(): void {
	const url = new URL(window.location.href);
	if (!url.searchParams.has("hostToken")) return;
	url.searchParams.delete("hostToken");
	window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function stripHashToken(): void {
	const url = new URL(window.location.href);
	if (!url.hash) return;
	window.history.replaceState(null, "", url.pathname + url.search);
}
