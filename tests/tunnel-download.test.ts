import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

const expectedAssets: Record<string, string> = {
	"darwin-arm64": "cloudflared-darwin-arm64.tgz",
	"darwin-x64": "cloudflared-darwin-amd64.tgz",
	"linux-x64": "cloudflared-linux-amd64",
	"win32-x64": "cloudflared-windows-amd64.exe",
};

type TunnelManifest = {
	version: string;
	targets: Record<string, { asset: string; sha256: string }>;
};

type DownloadTunnel = (
	target: string,
	destDir: string,
	options: { manifest: TunnelManifest; baseUrl: string },
) => Promise<string>;

const servers: Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map(
			(server) =>
				new Promise<void>((resolveClose) => {
					server.close(() => resolveClose());
				}),
		),
	);
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "cp-tunnel-download-"));
	dirs.push(dir);
	return dir;
}

async function serveBytes(
	bytes: Buffer,
	expectedPath: string,
): Promise<string> {
	const server = createServer((req, res) => {
		if (req.url !== expectedPath) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			"Content-Type": "application/octet-stream",
			"Content-Length": bytes.length,
		});
		res.end(bytes);
	});
	servers.push(server);
	await new Promise<void>((resolveListen) => {
		server.listen(0, "127.0.0.1", () => resolveListen());
	});
	const address = server.address();
	if (typeof address !== "object" || address === null) {
		throw new Error("Expected a TCP address");
	}
	return `http://127.0.0.1:${address.port}`;
}

async function loadDownloader(): Promise<DownloadTunnel> {
	const moduleUrl = pathToFileURL(
		resolve(root, "scripts/desktop/tunnel.mjs"),
	).href;
	const mod = (await import(moduleUrl)) as { downloadTunnel: DownloadTunnel };
	return mod.downloadTunnel;
}

describe("pinned tunnel program manifest and licence", () => {
	it("pins one version and checksums for macOS arm64 and x64, Windows x64 and Linux x64", () => {
		const manifestPath = resolve(root, "desktop/tunnel.json");
		expect(existsSync(manifestPath)).toBe(true);
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
			version?: string;
			license?: string;
			targets?: Record<string, { asset?: string; sha256?: string }>;
		};
		expect(manifest.version).toMatch(/^\d{4}\.\d+\.\d+$/);
		expect(manifest.license).toBe("Apache-2.0");
		expect(Object.keys(manifest.targets ?? {}).sort()).toEqual(
			Object.keys(expectedAssets).sort(),
		);
		for (const [target, asset] of Object.entries(expectedAssets)) {
			const entry = manifest.targets?.[target];
			expect(entry?.asset, target).toBe(asset);
			expect(entry?.sha256, target).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	it("includes the tunnel program's Apache-2.0 licence", () => {
		const licensePath = resolve(root, "desktop/licenses/cloudflared-LICENSE");
		expect(existsSync(licensePath)).toBe(true);
		const text = readFileSync(licensePath, "utf8");
		expect(text).toContain("Apache License");
		expect(text).toContain("Version 2.0");
	});
});

describe("tunnel program download", () => {
	it("verifies the checksum and installs the executable when it matches", async () => {
		const fixture = Buffer.from("#!/bin/sh\necho fake cloudflared\n");
		const manifest: TunnelManifest = {
			version: "2099.1.2",
			targets: {
				"linux-x64": {
					asset: "cloudflared-linux-amd64",
					sha256: sha256(fixture),
				},
			},
		};
		const baseUrl = await serveBytes(
			fixture,
			"/2099.1.2/cloudflared-linux-amd64",
		);
		const dest = tempDir();
		const downloadTunnel = await loadDownloader();
		const output = await downloadTunnel("linux-x64", dest, {
			manifest,
			baseUrl,
		});
		expect(existsSync(output)).toBe(true);
		expect(readFileSync(output).equals(fixture)).toBe(true);
		expect(output.split(/[\\/]/).at(-1)).toMatch(/^cloudflared(\.exe)?$/);
		if (process.platform !== "win32") {
			expect(statSync(output).mode & 0o111).not.toBe(0);
		}
	});

	it("extracts the executable from the macOS archive", async () => {
		const sourceDir = tempDir();
		const fixture = "#!/bin/sh\necho fake darwin tunnel\n";
		writeFileSync(join(sourceDir, "cloudflared"), fixture);
		const archive = join(sourceDir, "cloudflared-darwin-arm64.tgz");
		execFileSync("tar", ["-czf", archive, "-C", sourceDir, "cloudflared"]);
		const archiveBytes = readFileSync(archive);
		const manifest: TunnelManifest = {
			version: "2099.1.2",
			targets: {
				"darwin-arm64": {
					asset: "cloudflared-darwin-arm64.tgz",
					sha256: sha256(archiveBytes),
				},
			},
		};
		const baseUrl = await serveBytes(
			archiveBytes,
			"/2099.1.2/cloudflared-darwin-arm64.tgz",
		);
		const dest = tempDir();
		const downloadTunnel = await loadDownloader();
		const output = await downloadTunnel("darwin-arm64", dest, {
			manifest,
			baseUrl,
		});
		expect(readFileSync(output, "utf8")).toBe(fixture);
		if (process.platform !== "win32") {
			expect(statSync(output).mode & 0o111).not.toBe(0);
		}
	});

	it("refuses a downloaded file whose checksum does not match", async () => {
		const fixture = Buffer.from("tampered tunnel program\n");
		const manifest: TunnelManifest = {
			version: "2099.1.2",
			targets: {
				"linux-x64": {
					asset: "cloudflared-linux-amd64",
					sha256: sha256(Buffer.from("the real tunnel program\n")),
				},
			},
		};
		const baseUrl = await serveBytes(
			fixture,
			"/2099.1.2/cloudflared-linux-amd64",
		);
		const dest = tempDir();
		const downloadTunnel = await loadDownloader();
		await expect(
			downloadTunnel("linux-x64", dest, { manifest, baseUrl }),
		).rejects.toThrow(/checksum|sha-?256/i);
		expect(readdirSync(dest)).toEqual([]);
	});
});
