#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect as tcpConnect } from "node:net";
import { join } from "node:path";

const argv = process.argv.slice(2);
const urlIndex = argv.indexOf("--url");
const forwardIndex = argv.indexOf("-R");
let targetRaw = urlIndex >= 0 ? argv[urlIndex + 1] : undefined;
let sshMode = false;

if (!targetRaw && forwardIndex >= 0) {
	sshMode = true;
	const forward = argv[forwardIndex + 1] ?? "";
	const direct = forward.split(":");
	const host = direct.length === 3 ? direct[1] : direct[0];
	const port = direct.length === 3 ? direct[2] : direct[1];
	if (host && port) targetRaw = `http://${host}:${port}`;
}

if (process.env.FAKE_TUNNEL_ARGS_LOG) {
	process.stdout.write(`ARGS:${JSON.stringify(argv)}\n`);
}

if (process.env.FAKE_TUNNEL_FAIL === "1") {
	process.stderr.write("ERR failed to connect to edge\n");
	process.exit(1);
}

if (process.env.FAKE_TUNNEL_HANG === "1") {
	process.stderr.write("INF starting quick tunnel...\n");
	setInterval(() => {}, 10_000);
} else {
	if (!targetRaw) {
		process.stderr.write("ERR missing --url argument\n");
		process.exit(2);
	}
	const target = new URL(targetRaw);
	const targetPort = Number(target.port || 80);
	const targetHost = target.hostname;
	const sockets = new Set();

	const server = createServer((req, res) => {
		const headers = {
			...req.headers,
			host: target.host,
			"x-forwarded-host": req.headers.host ?? "",
			"x-forwarded-proto": "https",
		};
		const upstream = httpRequest(
			{
				hostname: targetHost,
				port: targetPort,
				path: req.url,
				method: req.method,
				headers,
			},
			(upstreamRes) => {
				res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
				upstreamRes.pipe(res);
			},
		);
		upstream.on("error", () => {
			if (!res.headersSent) res.writeHead(502);
			res.end("Bad gateway");
		});
		req.pipe(upstream);
	});

	server.on("upgrade", (req, clientSocket, head) => {
		sockets.add(clientSocket);
		const upstream = tcpConnect(targetPort, targetHost, () => {
			const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const name = req.rawHeaders[i];
				const value = req.rawHeaders[i + 1];
				if (name.toLowerCase() === "host") {
					headerLines.push(`Host: ${target.host}`);
				} else {
					headerLines.push(`${name}: ${value}`);
				}
			}
			headerLines.push(`X-Forwarded-Host: ${req.headers.host ?? ""}`);
			headerLines.push("X-Forwarded-Proto: https");
			upstream.write(`${headerLines.join("\r\n")}\r\n\r\n`);
			if (head.length > 0) upstream.write(head);
			upstream.pipe(clientSocket);
			clientSocket.pipe(upstream);
		});
		sockets.add(upstream);
		const cleanup = () => {
			sockets.delete(clientSocket);
			sockets.delete(upstream);
			clientSocket.destroy();
			upstream.destroy();
		};
		upstream.on("error", cleanup);
		clientSocket.on("error", cleanup);
		upstream.on("close", cleanup);
		clientSocket.on("close", cleanup);
	});

	server.listen(0, "127.0.0.1", () => {
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const tunnelUrl = `http://127.0.0.1:${port}`;
		const pidDir = process.env.FAKE_TUNNEL_PID_DIR;
		if (pidDir) {
			mkdirSync(pidDir, { recursive: true });
			writeFileSync(join(pidDir, `${port}.pid`), String(process.pid));
		}
		if (sshMode) {
			const override = process.env.FAKE_TUNNEL_SSH_URL;
			process.stderr.write(`Tunnel URL: ${override ?? tunnelUrl}\n`);
		} else {
			// Emit realistic cloudflared preamble with doc URLs before the tunnel URL.
			process.stderr.write(
				[
					"2026-12-18T00:00:00Z INF Thank you for trying Cloudflare Tunnel (https://www.cloudflare.com/website-terms/).",
					"2026-12-18T00:00:00Z INF Docs: https://developers.cloudflare.com/cloudflare-one/connections/connect-apps",
					"2026-12-18T00:00:00Z INF +-------------------------------------------------------------------+",
					"2026-12-18T00:00:00Z INF |  Your quick Tunnel has been created! Visit it at:                 |",
					`2026-12-18T00:00:00Z INF |  ${tunnelUrl}                                           |`,
					"2026-12-18T00:00:00Z INF +-------------------------------------------------------------------+",
					"",
				].join("\n"),
			);
		}
	});

	const shutdown = () => {
		for (const socket of sockets) socket.destroy();
		sockets.clear();
		server.close(() => process.exit(0));
		server.closeAllConnections();
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
}
