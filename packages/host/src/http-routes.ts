import { readdirSync, readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	applyScenarioStep,
	broadcast,
	publicTableState,
	scenarioMeta,
	tableViewFor,
	updateTokensForClaim,
} from "./cli-runtime.js";
import { state } from "./cli-state.js";
import type { Table, TokenRole } from "./index.js";
import { tableViewHtml } from "./table-page.js";

const distDir = fileURLToPath(new URL("../../client/dist", import.meta.url));
const MAX_BODY_BYTES = 16 * 1024;

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
};

function bearerToken(req: IncomingMessage): string {
	const auth = req.headers.authorization ?? "";
	return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

// shortcut: seed pack is cached for the process lifetime, reload when packs become editable/imported
type PackCharacter = {
	id: string;
	name: string;
	type: string;
	ability: string;
	reminders: string[];
	globalReminders: string[];
	reminderEffects?: Record<string, Record<string, unknown>>;
	flags?: string[];
	setupModifier?: boolean;
	bagDisabled?: boolean;
	night?: { first?: number; other?: number };
	instructions?: { first?: string; other?: string };
};
let cachedPackCharacters: PackCharacter[] | null = null;

function packCharacters(): PackCharacter[] {
	if (cachedPackCharacters) return cachedPackCharacters;
	const dir = fileURLToPath(
		new URL("../../../packs/issues-arising/characters/", import.meta.url),
	);
	cachedPackCharacters = readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
				id: string;
				name: string;
				team: string;
				ability?: unknown;
				reminders?: unknown;
				globalReminders?: unknown;
				reminderEffects?: unknown;
				flags?: unknown;
				setupModifier?: unknown;
				bagDisabled?: unknown;
				night?: unknown;
				instructions?: unknown;
			};
			const night =
				typeof raw.night === "object" &&
				raw.night !== null &&
				!Array.isArray(raw.night)
					? (raw.night as { first?: number; other?: number })
					: undefined;
			const rawInstructions =
				typeof raw.instructions === "object" &&
				raw.instructions !== null &&
				!Array.isArray(raw.instructions)
					? (raw.instructions as { first?: unknown; other?: unknown })
					: undefined;
			const instructions =
				rawInstructions &&
				(typeof rawInstructions.first === "string" ||
					typeof rawInstructions.other === "string")
					? {
							...(typeof rawInstructions.first === "string"
								? { first: rawInstructions.first }
								: {}),
							...(typeof rawInstructions.other === "string"
								? { other: rawInstructions.other }
								: {}),
						}
					: undefined;
			return {
				id: raw.id,
				name: raw.name,
				type: raw.team,
				ability: typeof raw.ability === "string" ? raw.ability : "",
				reminders: Array.isArray(raw.reminders)
					? raw.reminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				globalReminders: Array.isArray(raw.globalReminders)
					? raw.globalReminders.filter(
							(item): item is string => typeof item === "string",
						)
					: [],
				...(typeof raw.reminderEffects === "object" &&
				raw.reminderEffects !== null &&
				!Array.isArray(raw.reminderEffects)
					? {
							reminderEffects: raw.reminderEffects as Record<
								string,
								Record<string, unknown>
							>,
						}
					: {}),
				...(Array.isArray(raw.flags)
					? {
							flags: raw.flags.filter(
								(item): item is string => typeof item === "string",
							),
						}
					: {}),
				...(raw.setupModifier === true ? { setupModifier: true } : {}),
				...(raw.bagDisabled === true ? { bagDisabled: true } : {}),
				...(night ? { night } : {}),
				...(instructions ? { instructions } : {}),
			};
		});
	return cachedPackCharacters;
}

function seatErrorStatus(code: string): number {
	if (code === "UNAUTHORIZED") return 401;
	if (code === "FORBIDDEN" || code === "KICKED") return 403;
	if (code === "SEAT_TAKEN" || code === "UNDO_CONFLICT") return 409;
	return 400;
}

async function readJsonObject(
	req: IncomingMessage,
	res: ServerResponse,
	allowEmpty: boolean,
): Promise<Record<string, unknown> | undefined> {
	const bodyResult = await readBody(req);
	if (!bodyResult.ok) {
		if (bodyResult.status === 413) {
			res.once("finish", () => req.destroy());
		}
		sendJson(res, bodyResult.status, {
			error: bodyResult.status === 413 ? "BODY_TOO_LARGE" : "INVALID_BODY",
			message: bodyResult.message,
		});
		return undefined;
	}
	if (!bodyResult.body.trim()) {
		if (allowEmpty) return {};
		sendJson(res, 400, {
			error: "INVALID_BODY",
			message: "Send a JSON body.",
		});
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(bodyResult.body);
	} catch {
		parsed = null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		sendJson(res, 400, {
			error: "INVALID_BODY",
			message: "Send a JSON body.",
		});
		return undefined;
	}
	return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const data = Buffer.from(JSON.stringify(body));
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": data.length,
	});
	res.end(data);
}

type BodyResult =
	| { ok: true; body: string }
	| { ok: false; status: 400 | 413; message: string };

function readBody(req: IncomingMessage): Promise<BodyResult> {
	return new Promise((resolveBody) => {
		let settled = false;
		let size = 0;
		const chunks: Buffer[] = [];
		const finish = (result: BodyResult) => {
			if (settled) return;
			settled = true;
			req.off("data", onData);
			req.off("end", onEnd);
			req.off("error", onAbort);
			req.off("aborted", onAbort);
			req.off("close", onClose);
			resolveBody(result);
		};
		const onData = (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				req.pause();
				finish({
					ok: false,
					status: 413,
					message: "Request body is too large.",
				});
				return;
			}
			chunks.push(chunk);
		};
		const onEnd = () => {
			finish({ ok: true, body: Buffer.concat(chunks).toString("utf8") });
		};
		const onAbort = () => {
			finish({
				ok: false,
				status: 400,
				message: "Request body could not be read.",
			});
		};
		const onClose = () => {
			if (!req.complete) onAbort();
		};
		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onAbort);
		req.on("aborted", onAbort);
		req.on("close", onClose);
	});
}

function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		(ch) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				ch
			] ?? ch,
	);
}

function injectTableMeta(html: string, record: Table): string {
	const name = escapeHtml(record.name);
	const script = escapeHtml(record.scriptName);
	const title = `${name} · Clockingham Palace`;
	const tags = `<title>${title}</title>
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${script} · Clockingham Palace" />`;
	return /<title>[\s\S]*?<\/title>/i.test(html)
		? html.replace(/<title>[\s\S]*?<\/title>/i, () => tags)
		: html.replace(/<\/head>/i, () => `${tags}\n</head>`);
}

export async function handler(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	const rawPath = (req.url ?? "/").split("?")[0];
	const method = req.method ?? "GET";

	if (rawPath === "/health") {
		if (method !== "GET" && method !== "HEAD") {
			res.writeHead(405).end();
			return;
		}
		const data = Buffer.from(JSON.stringify({ ok: true }));
		res.writeHead(200, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": data.length,
		});
		res.end(method === "HEAD" ? undefined : data);
		return;
	}

	if (rawPath === "/scenario" || rawPath === "/scenario/") {
		if (!state.scenarioDefinition) {
			res.writeHead(404).end();
			return;
		}
		if (method !== "GET" && method !== "HEAD") {
			res.writeHead(405).end();
			return;
		}
		const body = tableViewHtml();
		res.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Length": Buffer.byteLength(body),
		});
		res.end(method === "HEAD" ? undefined : body);
		return;
	}

	if (rawPath.startsWith("/api/")) {
		if (rawPath.startsWith("/api/dev/")) {
			if (!state.scenarioDefinition) {
				sendJson(res, 404, { error: "Not found" });
				return;
			}
			if (method === "GET" && rawPath === "/api/dev/scenario") {
				sendJson(res, 200, scenarioMeta());
				return;
			}
			if (method === "GET" && rawPath === "/api/dev/scenario/events") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});
				res.write(`data: ${JSON.stringify(scenarioMeta())}\n\n`);
				state.sseClients.add(res);
				const cleanup = () => {
					state.sseClients.delete(res);
				};
				req.on("close", cleanup);
				req.on("aborted", cleanup);
				return;
			}
			if (method === "POST" && rawPath === "/api/dev/scenario/reset") {
				applyScenarioStep(0);
				sendJson(res, 200, scenarioMeta());
				return;
			}
			if (method === "POST" && rawPath === "/api/dev/scenario/step") {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const current = state.seededScenario?.stepIndex ?? 0;
				const count = state.seededScenario?.stepCount ?? 1;
				let target: number;
				if (typeof body.stepIndex === "number") {
					target = body.stepIndex;
				} else if (typeof body.delta === "number") {
					target = current + body.delta;
				} else {
					target = current + 1;
				}
				if (
					!Number.isInteger(target) ||
					target < 0 ||
					target >= count
				) {
					sendJson(res, 400, {
						error: "INVALID_STEP",
						message: "Step is out of range.",
					});
					return;
				}
				applyScenarioStep(target);
				sendJson(res, 200, scenarioMeta());
				return;
			}
			sendJson(res, 404, { error: "Not found" });
			return;
		}

		let segments: string[];
		try {
			segments = rawPath
				.split("/")
				.filter(Boolean)
				.map((s) => decodeURIComponent(s));
		} catch {
			sendJson(res, 400, { error: "Bad path" });
			return;
		}

		if (method === "GET" && rawPath === "/api/table") {
			sendJson(res, 200, publicTableState());
			return;
		}

		if (segments[0] === "api" && segments[1] === "tables" && segments[2]) {
			const tableId = segments[2];
			if (tableId !== state.table.tableId) {
				sendJson(res, 404, { error: "Unknown table" });
				return;
			}
			if (method === "GET" && segments.length === 3) {
				sendJson(res, 200, publicTableState());
				return;
			}
			if (method === "POST" && segments.length === 4 && segments[3] === "join") {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const result = state.table.join({
					name: typeof body.name === "string" ? body.name : "",
					pronouns: typeof body.pronouns === "string" ? body.pronouns : undefined,
					role: body.role as TokenRole,
					hostToken:
						typeof body.hostToken === "string" ? body.hostToken : undefined,
				});
				if (!result.ok) {
					const status =
						result.code === "FORBIDDEN" || result.code === "KICKED"
							? 403
							: result.code === "NAME_TAKEN"
								? 409
								: 400;
					sendJson(res, status, { error: result.code, message: result.message });
					return;
				}
				state.conversations.rememberParticipant(result.participant);
				broadcast();
				sendJson(res, 200, {
					token: result.token,
					participant: result.participant,
					table: tableViewFor(result.token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "reference"
			) {
				const token = bearerToken(req);
				const session = token ? state.table.verifySession(token) : null;
				if (!session) {
					sendJson(res, 401, { error: "UNAUTHORIZED" });
					return;
				}
				sendJson(res, 200, {
					characters: packCharacters().map(
						({ id, name, type, ability, night, instructions }) => ({
							id,
							name,
							type,
							ability,
							...(night ? { night } : {}),
							...(session.role === "storyteller" && instructions
								? { instructions }
								: {}),
						}),
					),
				});
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "characters"
			) {
				const token = bearerToken(req);
				const session = token ? state.table.verifySession(token) : null;
				if (!session) {
					sendJson(res, 401, { error: "UNAUTHORIZED" });
					return;
				}
				if (session.role !== "storyteller") {
					sendJson(res, 403, { error: "FORBIDDEN" });
					return;
				}
				sendJson(res, 200, { characters: packCharacters() });
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "session"
			) {
				const token = bearerToken(req);
				const session = token ? state.table.verifySession(token) : null;
				const view = session ? tableViewFor(token) : null;
				sendJson(res, 200, {
					session,
					table: view ?? publicTableState(),
				});
				return;
			}
			if (method === "GET" && segments.length === 4 && segments[3] === "undo") {
				const token = bearerToken(req);
				const result = state.table.pendingUndo(token);
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				sendJson(res, 200, { action: result.action });
				return;
			}
			if (
				method === "POST" &&
				segments.length === 4 &&
				segments[3] === "undo"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = state.table.command(token, {
					type: "undo",
					payload: { seq: body.seq },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "claim"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = state.table.command(token, {
					type: "seat.claim",
					payload: { seatNumber: body.seatNumber },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				const p = result.participant;
				if (result.token) {
					updateTokensForClaim(token, result.token, p?.role ?? "player");
				}
				if (p) state.conversations.rememberParticipant(p);
				state.conversations.applyCommsPolicy();
				broadcast();
				const responseToken = result.token ?? token;
				sendJson(res, 200, {
					...(result.token ? { token: result.token } : {}),
					participant: {
						name: p?.name,
						...(p?.pronouns ? { pronouns: p.pronouns } : {}),
						role: p?.role,
						seatNumber: p?.seatNumber ?? null,
					},
					table: tableViewFor(responseToken) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "add"
			) {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = state.table.command(token, {
					type: "seat.add",
					payload: {},
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "remove"
			) {
				const body = await readJsonObject(req, res, true);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = state.table.command(token, {
					type: "seat.remove",
					payload: { seatNumber: body.seatNumber },
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				state.conversations.applyCommsPolicy();
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
			if (
				method === "POST" &&
				segments.length === 5 &&
				segments[3] === "seats" &&
				segments[4] === "character"
			) {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const token = bearerToken(req);
				const result = state.table.command(token, {
					type: "character.assign",
					payload: {
						seatNumber: body.seatNumber,
						character: body.character,
					},
				});
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, {
					table: tableViewFor(token) ?? publicTableState(),
				});
				return;
			}
		}

		sendJson(res, 404, { error: "Not found" });
		return;
	}

	if (method !== "GET" && method !== "HEAD") {
		res.writeHead(405).end();
		return;
	}

	let decoded: string;
	try {
		decoded = decodeURIComponent(rawPath);
	} catch {
		res.writeHead(400).end();
		return;
	}
	if (decoded.includes("\0")) {
		res.writeHead(400).end();
		return;
	}

	const tableRoute = decoded.match(/^\/t\/([^/]+)\/?$/);
	let relative: string;
	if (decoded === "/") {
		relative = "index.html";
	} else if (tableRoute) {
		if (tableRoute[1] !== state.table.tableId) {
			res.writeHead(404).end();
			return;
		}
		relative = "index.html";
	} else {
		relative = decoded.replace(/^\/+/, "");
	}

	const filePath = resolve(distDir, relative);
	if (filePath !== distDir && !filePath.startsWith(`${distDir}${sep}`)) {
		res.writeHead(403).end();
		return;
	}

	try {
		const realRoot = await realpath(distDir);
		const realPath = await realpath(filePath);
		if (realPath !== realRoot && !realPath.startsWith(`${realRoot}${sep}`)) {
			res.writeHead(403).end();
			return;
		}
		const info = await stat(realPath);
		if (!info.isFile()) {
			res.writeHead(404).end();
			return;
		}
		let body = await readFile(realPath);
		if (tableRoute && relative === "index.html") {
			body = Buffer.from(injectTableMeta(body.toString("utf8"), state.table));
		}
		res.writeHead(200, {
			"Content-Type": types[extname(filePath)] ?? "application/octet-stream",
			"Content-Length": body.length,
		});
		res.end(req.method === "HEAD" ? undefined : body);
	} catch {
		res.writeHead(404).end();
	}
}
