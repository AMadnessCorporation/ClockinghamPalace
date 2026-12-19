import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import http from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const hostCli = resolve(root, "packages/host/dist/cli.js");

type RunningHost = {
	url: string;
	stop: () => Promise<number | null>;
};

async function startHost(): Promise<RunningHost> {
	const child: ChildProcess = spawn(process.execPath, [hostCli, "--port", "0"], {
		cwd: root,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const url = await new Promise<string>((resolveUrl, rejectUrl) => {
		let stdout = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectUrl(
				new Error(`Host CLI timed out waiting for URL.\nstdout: ${stdout}\nstderr: ${stderr}`),
			);
		}, 10_000);

		child.on("error", (err) => {
			clearTimeout(timer);
			rejectUrl(err);
		});

		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectUrl(
				new Error(`Host CLI exited before printing URL (code ${code}).\nstderr: ${stderr}`),
			);
		});

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const match = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			if (match) {
				clearTimeout(timer);
				resolveUrl(match[1]);
			}
		});
	});

	const stop = () =>
		new Promise<number | null>((resolveStop) => {
			if (child.exitCode !== null) {
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
			}, 5_000);
			child.once("exit", (code) => {
				clearTimeout(timer);
				resolveStop(code);
			});
			child.kill("SIGTERM");
		});

	return { url, stop };
}

function rawGet(baseUrl: string, rawPath: string): Promise<{ status: number; body: string }> {
	const parsed = new URL(baseUrl);
	return new Promise((resolveReq, rejectReq) => {
		const req = http.request(
			{
				hostname: parsed.hostname,
				port: Number(parsed.port),
				path: rawPath,
				method: "GET",
			},
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					body += chunk;
				});
				res.on("end", () => {
					resolveReq({ status: res.statusCode ?? 0, body });
				});
			},
		);
		req.on("error", rejectReq);
		req.end();
	});
}

test.describe("M0.2 host serves client", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("host CLI starts, serves the client bundle, and renders an empty table", async ({
		page,
	}) => {
		const host = await startHost();
		try {
			const pageErrors: Error[] = [];
			const consoleErrors: string[] = [];
			const jsResponses: number[] = [];

			page.on("pageerror", (err) => pageErrors.push(err));
			page.on("console", (msg) => {
				if (msg.type() === "error") consoleErrors.push(msg.text());
			});
			page.on("response", (res) => {
				if (res.url().endsWith(".js")) jsResponses.push(res.status());
			});

			const response = await page.goto(host.url);
			expect(response?.status()).toBe(200);

			const table = page.getByTestId("table");
			await expect(table).toBeVisible();
			await expect(table).toContainText(/empty table|no seats/i);
			await expect(table.getByTestId("seat")).toHaveCount(0);

			expect(jsResponses.length).toBeGreaterThan(0);
			expect(jsResponses.every((status) => status === 200)).toBe(true);
			expect(pageErrors).toEqual([]);
			expect(consoleErrors).toEqual([]);

			const exitCode = await host.stop();
			expect(exitCode).toBe(0);
		} finally {
			await host.stop();
		}
	});

	test("blocks path traversal outside the client bundle", async () => {
		const host = await startHost();
		try {
			for (const badPath of ["/../package.json", "/%2e%2e/package.json"]) {
				const res = await rawGet(host.url, badPath);
				expect(res.status).not.toBe(200);
				expect(res.body).not.toContain("@clockingham/palace");
			}
		} finally {
			await host.stop();
		}
	});

	test("serves bundled local Inter and Space Grotesk fonts with font/woff2", async () => {
		const host = await startHost();
		try {
			for (const fontPath of [
				"/fonts/inter-latin-wght-normal.woff2",
				"/fonts/space-grotesk-latin-wght-normal.woff2",
			]) {
				const res = await fetch(`${host.url}${fontPath}`);
				expect(res.status).toBe(200);
				expect(res.headers.get("content-type")).toBe("font/woff2");
				const buf = await res.arrayBuffer();
				expect(buf.byteLength).toBeGreaterThan(10_000);
			}
		} finally {
			await host.stop();
		}
	});

	test("returns 404 for missing client assets", async () => {
		const host = await startHost();
		try {
			const res = await rawGet(host.url, "/does-not-exist.js");
			expect(res.status).toBe(404);
		} finally {
			await host.stop();
		}
	});
});
