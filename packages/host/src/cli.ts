import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const distDir = fileURLToPath(new URL("../../client/dist", import.meta.url));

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

const server = createServer(async (req, res) => {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(405).end();
		return;
	}

	const rawPath = (req.url ?? "/").split("?")[0];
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

	const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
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
});

server.listen(portFromArgs(), "127.0.0.1", () => {
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	process.stdout.write(`http://127.0.0.1:${port}\n`);
});

let stopping = false;
function shutdown() {
	if (stopping) return;
	stopping = true;
	server.close(() => process.exit(0));
	server.closeAllConnections();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
