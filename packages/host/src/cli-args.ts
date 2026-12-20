import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSeaRuntime, readSeaAssetText } from "./assets.js";
import { type IceOptions, iceOptionsFromEnv } from "./comms.js";
import { MAX_SEATS, MIN_SEATS } from "./index.js";
import { resolveScenarioPath } from "./scenario.js";

export function portFromArgs(): number {
	const index = process.argv.indexOf("--port");
	const raw =
		index >= 0 ? (process.argv[index + 1] ?? "") : (process.env.PORT ?? "3000");
	if (!/^\d+$/.test(raw)) {
		throw new Error(`Invalid port: ${raw}`);
	}
	const port = Number(raw);
	if (port > 65535) {
		throw new Error(`Invalid port: ${raw}`);
	}
	return port;
}

export function nameFromArgs(): string | undefined {
	const index = process.argv.indexOf("--name");
	if (index >= 0) return process.argv[index + 1] || undefined;
	return undefined;
}

export function seatsFromArgs(): number | undefined {
	const index = process.argv.indexOf("--seats");
	if (index < 0) return undefined;
	const raw = process.argv[index + 1] ?? "";
	const seats = Number(raw);
	if (
		!/^\d+$/.test(raw) ||
		!Number.isInteger(seats) ||
		seats < MIN_SEATS ||
		seats > MAX_SEATS
	) {
		throw new Error(
			`Invalid seat count: ${raw} (must be ${MIN_SEATS} to ${MAX_SEATS})`,
		);
	}
	return seats;
}

export function scenarioFromArgs(): string | undefined {
	const index = process.argv.indexOf("--scenario");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --scenario");
	}
	return value;
}

export function tunnelBinFromArgs(): string | undefined {
	const index = process.argv.indexOf("--tunnel-bin");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --tunnel-bin");
	}
	return value;
}

export function localhostRunBinFromArgs(): string | undefined {
	const index = process.argv.indexOf("--localhost-run-bin");
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error("Missing path after --localhost-run-bin");
	}
	return value;
}

function argValue(flag: string): string | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0) return undefined;
	return process.argv[index + 1];
}

export function loadSettingsFile(): void {
	const index = process.argv.indexOf("--env-file");
	let file: string;
	if (index >= 0) {
		const value = process.argv[index + 1];
		if (!value || value.startsWith("--")) {
			throw new Error("Missing path after --env-file");
		}
		file =
			existsSync(value) && statSync(value).isDirectory()
				? join(value, ".env")
				: value;
	} else {
		file = fileURLToPath(new URL("../../../.env", import.meta.url));
	}
	if (existsSync(file)) {
		process.loadEnvFile(file);
		process.stdout.write(`Settings file: ${file}\n`);
	}
}

export function dataDirFromArgs(): string | undefined {
	const raw = argValue("--data-dir");
	if (raw !== undefined) {
		if (!raw || raw.startsWith("--")) {
			throw new Error("Missing path after --data-dir");
		}
		return raw;
	}
	const fromEnv = process.env.DATA_DIR?.trim();
	if (fromEnv) return fromEnv;
	if (isSeaRuntime()) return defaultAppDataDir();
	return undefined;
}

function defaultAppDataDir(): string {
	const app = "clockingham-palace";
	if (process.platform === "darwin") {
		return join(homedir(), "Library", "Application Support", app);
	}
	if (process.platform === "win32") {
		return join(
			process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"),
			app,
		);
	}
	const xdg = process.env.XDG_DATA_HOME?.trim();
	return join(xdg || join(homedir(), ".local", "share"), app);
}

export const PACK_ROOMS: string[] = (() => {
	const raw = isSeaRuntime()
		? readSeaAssetText("pack/theme/rooms.json")
		: readFileSync(
				fileURLToPath(
					new URL(
						"../../../packs/issues-arising/theme/rooms.json",
						import.meta.url,
					),
				),
				"utf8",
			);
	const parsed = JSON.parse(raw) as {
		rooms?: unknown;
	};
	return Array.isArray(parsed.rooms)
		? parsed.rooms.filter((room): room is string => typeof room === "string")
		: [];
})();
export const ALLOWED_ROOMS = new Set(["square", ...PACK_ROOMS]);

type FailPair = [string, string];

export function testMsFromArgs(flag: string): number | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0) return undefined;
	const raw = process.argv[index + 1] ?? "";
	if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
		throw new Error(`Invalid ${flag}: ${raw}`);
	}
	return Number(raw);
}

export function failPairsFromArgs(): FailPair[] {
	const pairs: FailPair[] = [];
	for (let i = 0; i < process.argv.length; i += 1) {
		if (process.argv[i] !== "--test-fail-pair") continue;
		const value = process.argv[i + 1];
		if (!value || value.startsWith("--")) {
			throw new Error("Missing pair after --test-fail-pair");
		}
		const parts = value.split(",").map((part) => part.trim());
		if (parts.length !== 2 || !parts[0] || !parts[1]) {
			throw new Error(
				`Invalid --test-fail-pair: ${value} (expected NameA,NameB)`,
			);
		}
		pairs.push([parts[0], parts[1]]);
	}
	return pairs;
}

export function iceOptionsFromArgs(turnEnabled: boolean): IceOptions {
	const fromEnv = iceOptionsFromEnv(process.env);
	const stunRaw = argValue("--stun");
	const stunUrls = stunRaw
		?.split(",")
		.map((url) => url.trim())
		.filter(Boolean);
	const stun = stunUrls && stunUrls.length > 0 ? stunUrls : fromEnv.stunUrls;
	if (!turnEnabled) return { stunUrls: stun };
	return {
		...fromEnv,
		stunUrls: stun,
		turnUrl: argValue("--turn-url") ?? process.env.TURN_URL,
		turnUsername: argValue("--turn-user") ?? fromEnv.turnUsername,
		turnCredential: argValue("--turn-pass") ?? fromEnv.turnCredential,
	};
}

export function resolveScenarioFile(arg: string): string {
	const direct = resolve(arg);
	try {
		readFileSync(direct);
		return direct;
	} catch {
		// Try a named scenario under scenarios/.
	}
	if (!arg.includes("/") && !arg.includes("\\")) {
		try {
			return resolveScenarioPath(arg, process.cwd());
		} catch {
			// Fall through to the direct path error.
		}
	}
	return direct;
}
