import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	extractTunnelUrl,
	startLocalhostRunTunnel,
} from "../packages/host/src/tunnel.js";

const fakeTunnel = resolve(import.meta.dirname, "helpers/fake-tunnel.mjs");

describe("M0.8b tunnel failover helpers", () => {
	it("extracts a localhost.run URL from ssh output while ignoring docs links", () => {
		const sshOutput = [
			"===============================================================================",
			"Welcome to localhost.run!",
			"Follow your favourite reverse tunnel at https://localhost.run/docs/.",
			"===============================================================================",
			"",
			"abc123.lhr.life tunneled with tls termination, https://abc123.lhr.life",
			"",
		].join("\n");

		expect(extractTunnelUrl(sshOutput)).toBe("https://abc123.lhr.life");
	});

	it("starts a localhost.run tunnel against a stand-in binary and stops it cleanly", async () => {
		const tunnel = await startLocalhostRunTunnel({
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

	it("fails with a plain-language error when the localhost.run component is missing", async () => {
		await expect(
			startLocalhostRunTunnel({
				targetUrl: "http://127.0.0.1:3999",
				command: "/nonexistent/localhost-run-m08b",
				timeoutMs: 5_000,
			}),
		).rejects.toThrow(/localhost\.run|ssh/i);
	});
});
