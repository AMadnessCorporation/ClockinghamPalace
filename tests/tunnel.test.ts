import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	extractTunnelUrl,
	startQuickTunnel,
} from "../packages/host/src/tunnel.js";

const fakeTunnel = resolve(import.meta.dirname, "helpers/fake-tunnel.mjs");

describe("M0.7 tunnel helpers", () => {
	it("extracts trycloudflare.com URL while ignoring Cloudflare docs and terms links", () => {
		const cloudflaredOutput = [
			"2026-12-18T00:00:00Z INF Thank you for trying Cloudflare Tunnel. Terms: https://www.cloudflare.com/website-terms/",
			"2026-12-18T00:00:00Z INF Guide: https://developers.cloudflare.com/cloudflare-one/connections/connect-apps",
			"2026-12-18T00:00:00Z INF +--------------------------------------------------------------------------------------------+",
			"2026-12-18T00:00:00Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |",
			"2026-12-18T00:00:00Z INF |  https://quiet-moss-91.trycloudflare.com/                                                  |",
			"2026-12-18T00:00:00Z INF +--------------------------------------------------------------------------------------------+",
		].join("\n");

		expect(extractTunnelUrl(cloudflaredOutput)).toBe(
			"https://quiet-moss-91.trycloudflare.com",
		);
	});

	it("extracts local tunnel stand-in URLs from boxed output or explicit Tunnel URL lines", () => {
		expect(
			extractTunnelUrl(
				"INF |  http://127.0.0.1:54321/  |\n",
			),
		).toBe("http://127.0.0.1:54321");

		expect(
			extractTunnelUrl("Tunnel URL: http://localhost:43210/\n"),
		).toBe("http://localhost:43210");
	});

	it("returns null when output contains no tunnel URL", () => {
		expect(
			extractTunnelUrl(
				"INF Terms: https://www.cloudflare.com/website-terms/\nINF connecting...\n",
			),
		).toBeNull();
	});

	it("starts a quick tunnel against a stand-in binary and stops it cleanly", async () => {
		const tunnel = await startQuickTunnel({
			targetUrl: "http://127.0.0.1:3999",
			command: fakeTunnel,
			timeoutMs: 5_000,
		});
		try {
			expect(tunnel.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
			expect(tunnel.url).not.toBe("http://127.0.0.1:3999");
		} finally {
			await tunnel.stop();
		}
		await expect(fetch(`${tunnel.url}/health`)).rejects.toThrow();
	});

	it("fails with a plain-language error when the tunnel binary is missing", async () => {
		await expect(
			startQuickTunnel({
				targetUrl: "http://127.0.0.1:3999",
				command: "/nonexistent/cloudflared-binary-m07",
				timeoutMs: 5_000,
			}),
		).rejects.toThrow(/cloudflared/i);
	});

	it("fails when the tunnel process exits before printing a URL", async () => {
		await expect(
			startQuickTunnel({
				targetUrl: "http://127.0.0.1:3999",
				command: fakeTunnel,
				env: { ...process.env, FAKE_TUNNEL_FAIL: "1" },
				timeoutMs: 5_000,
			}),
		).rejects.toThrow(/exited|tunnel/i);
	});

	it("times out and kills the tunnel process when no URL arrives", async () => {
		await expect(
			startQuickTunnel({
				targetUrl: "http://127.0.0.1:3999",
				command: fakeTunnel,
				env: { ...process.env, FAKE_TUNNEL_HANG: "1" },
				timeoutMs: 400,
			}),
		).rejects.toThrow(/timed out/i);
	});
});
