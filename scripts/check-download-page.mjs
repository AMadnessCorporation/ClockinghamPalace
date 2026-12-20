import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const siteDir = resolve(root, process.env.SITE_DIR || "site");

const types = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
};

const server = createServer(async (req, res) => {
	const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
	const relative = path === "/" ? "index.html" : path.replace(/^\/+/, "");
	const file = resolve(siteDir, relative);
	if (file !== siteDir && !file.startsWith(siteDir + sep)) {
		res.writeHead(403).end();
		return;
	}
	try {
		const body = await readFile(file);
		res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" });
		res.end(body);
	} catch {
		res.writeHead(404).end("not found");
	}
});

try {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	const { port } = server.address();
	const response = await fetch(`http://127.0.0.1:${port}/`);
	if (response.status !== 200) {
		throw new Error(`download page did not return 200 (got ${response.status})`);
	}
	const html = await response.text();
	if (!/id="download-button"/.test(html)) {
		throw new Error("download page is missing its download button");
	}
	console.log("Download page check passed.");
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
} finally {
	await new Promise((ok) => server.close(ok));
}
