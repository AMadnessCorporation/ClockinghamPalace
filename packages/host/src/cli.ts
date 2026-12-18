import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createTable, MAX_SEATS, MIN_SEATS, type TokenRole } from "./index.js";

const distDir = fileURLToPath(new URL("../../client/dist", import.meta.url));
const MAX_BODY_BYTES = 16 * 1024;

const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
};

function portFromArgs(): number {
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

function nameFromArgs(): string | undefined {
	const index = process.argv.indexOf("--name");
	if (index >= 0) return process.argv[index + 1] || undefined;
	return undefined;
}

function seatsFromArgs(): number | undefined {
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

const table = createTable({
	name: nameFromArgs(),
	seatCount: seatsFromArgs(),
});

const listeners = new Set<ServerResponse>();

function broadcast(): void {
	const frame = `data: ${JSON.stringify(table.publicState())}\n\n`;
	for (const listener of listeners) {
		if (
			listener.writableEnded ||
			listener.destroyed ||
			listener.writableLength > 64 * 1024
		) {
			listeners.delete(listener);
			try {
				listener.destroy();
			} catch {
				// Already closed.
			}
			continue;
		}
		try {
			listener.write(frame);
		} catch {
			listeners.delete(listener);
			try {
				listener.destroy();
			} catch {
				// Already closed.
			}
		}
	}
}

function bearerToken(req: IncomingMessage): string {
	const auth = req.headers.authorization ?? "";
	return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

function seatErrorStatus(code: string): number {
	if (code === "UNAUTHORIZED") return 401;
	if (code === "FORBIDDEN") return 403;
	if (code === "SEAT_TAKEN") return 409;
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

async function handler(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	const rawPath = (req.url ?? "/").split("?")[0];
	const method = req.method ?? "GET";

	if (rawPath.startsWith("/api/")) {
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
			sendJson(res, 200, table.publicState());
			return;
		}

		if (segments[0] === "api" && segments[1] === "tables" && segments[2]) {
			const tableId = segments[2];
			if (tableId !== table.tableId) {
				sendJson(res, 404, { error: "Unknown table" });
				return;
			}
			if (method === "GET" && segments.length === 3) {
				sendJson(res, 200, table.publicState());
				return;
			}
			if (method === "POST" && segments.length === 4 && segments[3] === "join") {
				const body = await readJsonObject(req, res, false);
				if (body === undefined) return;
				const result = table.join({
					name: typeof body.name === "string" ? body.name : "",
					pronouns: typeof body.pronouns === "string" ? body.pronouns : undefined,
					role: body.role as TokenRole,
					hostToken:
						typeof body.hostToken === "string" ? body.hostToken : undefined,
				});
				if (!result.ok) {
					const status =
						result.code === "FORBIDDEN"
							? 403
							: result.code === "NAME_TAKEN"
								? 409
								: 400;
					sendJson(res, status, { error: result.code, message: result.message });
					return;
				}
				broadcast();
				sendJson(res, 200, {
					token: result.token,
					participant: result.participant,
					table: table.publicState(),
				});
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "session"
			) {
				const auth = req.headers.authorization ?? "";
				const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
				const session = token ? table.verifySession(token) : null;
				sendJson(res, 200, { session, table: table.publicState() });
				return;
			}
			if (
				method === "GET" &&
				segments.length === 4 &&
				segments[3] === "events"
			) {
				res.writeHead(200, {
					"Content-Type": "text/event-stream",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});
				listeners.add(res);
				res.write(`data: ${JSON.stringify(table.publicState())}\n\n`);
				const remove = () => listeners.delete(res);
				req.on("close", remove);
				res.on("close", remove);
				res.on("error", remove);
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
				const result = table.claimSeat(
					bearerToken(req),
					body.seatNumber as number,
				);
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				const p = result.participant;
				broadcast();
				sendJson(res, 200, {
					participant: {
						name: p?.name,
						...(p?.pronouns ? { pronouns: p.pronouns } : {}),
						role: p?.role,
						seatNumber: p?.seatNumber ?? null,
					},
					table: table.publicState(),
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
				const result = table.addSeat(bearerToken(req));
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, { table: table.publicState() });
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
				const result = table.removeSeat(
					bearerToken(req),
					body.seatNumber as number | undefined,
				);
				if (!result.ok) {
					sendJson(res, seatErrorStatus(result.code), {
						error: result.code,
						message: result.message,
					});
					return;
				}
				broadcast();
				sendJson(res, 200, { table: table.publicState() });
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
		if (tableRoute[1] !== table.tableId) {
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
		const body = await readFile(realPath);
		res.writeHead(200, {
			"Content-Type": types[extname(filePath)] ?? "application/octet-stream",
			"Content-Length": body.length,
		});
		res.end(req.method === "HEAD" ? undefined : body);
	} catch {
		res.writeHead(404).end();
	}
}

const server = createServer((req, res) => {
	handler(req, res).catch(() => {
		if (!res.headersSent) {
			res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
		}
		res.end();
	});
});

server.listen(portFromArgs(), "127.0.0.1", () => {
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	const base = `http://127.0.0.1:${port}`;
	process.stdout.write(
		`${base}\nJoin link: ${base}/t/${table.tableId}\nHost link: ${base}/t/${table.tableId}?hostToken=${table.hostToken}\n`,
	);
});

let stopping = false;
function shutdown() {
	if (stopping) return;
	stopping = true;
	for (const listener of listeners) listener.end();
	listeners.clear();
	server.close(() => process.exit(0));
	server.closeAllConnections();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
