import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const hostCli = resolve(root, "packages/host/dist/cli.js");

type RunningHost = {
	url: string;
	joinUrl: string;
	hostUrl: string;
	tableId: string;
	hostToken: string;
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

	const started = await new Promise<{
		url: string;
		joinUrl: string;
		hostUrl: string;
		tableId: string;
		hostToken: string;
	}>((resolveStart, rejectStart) => {
		let stdout = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectStart(
				new Error(
					`Host CLI timed out waiting for table links.\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		}, 10_000);

		child.on("error", (err) => {
			clearTimeout(timer);
			rejectStart(err);
		});

		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Host CLI exited before printing table links (code ${code}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		});

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const baseMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const joinMatch = stdout.match(
				/Join link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			const hostMatch = stdout.match(
				/Host link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+\?hostToken=([A-Za-z0-9_-]+))\r?\n/,
			);
			if (baseMatch && joinMatch && hostMatch) {
				clearTimeout(timer);
				resolveStart({
					url: baseMatch[1],
					joinUrl: joinMatch[1],
					hostUrl: hostMatch[1],
					tableId: joinMatch[2],
					hostToken: hostMatch[2],
				});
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

	return { ...started, stop };
}

async function readStoredToken(page: Page): Promise<string | null> {
	return page.evaluate(() => {
		for (let i = 0; i < window.localStorage.length; i += 1) {
			const key = window.localStorage.key(i);
			if (!key?.startsWith("clockingham:")) continue;
			const raw = window.localStorage.getItem(key);
			if (!raw) continue;
			try {
				const parsed = JSON.parse(raw) as { token?: unknown };
				if (typeof parsed.token === "string" && parsed.token.length > 0) {
					return parsed.token;
				}
			} catch {
				// Ignore non-JSON values
			}
		}
		return null;
	});
}

test.describe("M0.3 tables and tokens", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("player joins with a unique name, stores a seat token, and stays seated after refresh", async ({
		page,
	}) => {
		const host = await startHost();
		try {
			const pageErrors: Error[] = [];
			const consoleErrors: string[] = [];
			page.on("pageerror", (err) => pageErrors.push(err));
			page.on("console", (msg) => {
				if (msg.type() === "error") consoleErrors.push(msg.text());
			});

			await page.goto(host.joinUrl);

			const joinScreen = page.getByTestId("join-screen");
			await expect(joinScreen).toBeVisible();
			await expect(
				joinScreen.getByRole("button", { name: /^join$/i }),
			).toBeVisible();
			await expect(
				joinScreen.getByRole("button", { name: /join without microphone/i }),
			).toBeVisible();
			await expect(
				joinScreen.getByRole("button", { name: /watch as spectator/i }),
			).toBeVisible();

			await joinScreen.getByLabel(/display name/i).fill("Ada");
			await joinScreen.getByLabel(/pronouns/i).fill("she/her");
			await joinScreen.getByRole("button", { name: /^join$/i }).click();

			await expect(joinScreen).toBeHidden();
			const table = page.getByTestId("table");
			await expect(table).toBeVisible();
			const seat1 = table.locator('[data-testid="seat"][data-seat="1"]');
			await seat1.getByRole("button").click();
			await expect(seat1).toHaveAttribute("data-occupied", "true");
			await expect(seat1).toContainText("Ada");

			const storedToken = await readStoredToken(page);
			expect(storedToken).toBeTruthy();

			await page.reload();

			await expect(page.getByTestId("join-screen")).toBeHidden();
			await expect(seat1).toHaveAttribute("data-occupied", "true");
			await expect(seat1).toContainText("Ada");
			expect(await readStoredToken(page)).toBe(storedToken);

			expect(pageErrors).toEqual([]);
			expect(consoleErrors).toEqual([]);
		} finally {
			await host.stop();
		}
	});

	test("enforces case-insensitive unique names with an inline error and never exposes seat ids or tokens", async ({
		browser,
	}) => {
		const host = await startHost();
		const contextA = await browser.newContext();
		const contextB = await browser.newContext();
		try {
			const pageA = await contextA.newPage();
			await pageA.goto(host.joinUrl);
			await pageA.getByLabel(/display name/i).fill("Kit");
			await pageA.getByRole("button", { name: /^join$/i }).click();
			await expect(pageA.getByTestId("join-screen")).toBeHidden();

			const kitToken = await readStoredToken(pageA);
			expect(kitToken).toBeTruthy();

			const pageB = await contextB.newPage();
			await pageB.goto(host.joinUrl);
			const joinScreenB = pageB.getByTestId("join-screen");

			// Empty name shows inline error
			await joinScreenB.getByRole("button", { name: /^join$/i }).click();
			await expect(joinScreenB.getByRole("alert")).toBeVisible();
			await expect(joinScreenB).toBeVisible();

			// Case-insensitive duplicate shows inline error and no automatic suffix
			await joinScreenB.getByLabel(/display name/i).fill("kit");
			await joinScreenB.getByRole("button", { name: /^join$/i }).click();
			await expect(joinScreenB.getByRole("alert")).toContainText(
				/already|taken/i,
			);
			await expect(joinScreenB).toBeVisible();
			expect(await readStoredToken(pageB)).toBeNull();

			// Unique name succeeds via "Join without microphone"
			await joinScreenB.getByLabel(/display name/i).fill("Bram");
			await joinScreenB
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(joinScreenB).toBeHidden();
			await expect(pageB.getByTestId("seat")).toHaveCount(12);
			await expect(pageB.getByTestId("table")).toContainText(/pick a seat/i);
			await expect(pageB.getByTestId("voice-panel")).not.toContainText("Bram");
			await expect(pageB.getByTestId("voice-panel")).not.toContainText("Kit");

			// Public table state must never expose tokens, seatIds, or hostToken
			const res = await fetch(`${host.url}/api/tables/${host.tableId}`);
			expect(res.status).toBe(200);
			const rawBody = await res.text();
			expect(rawBody).not.toContain(kitToken as string);
			expect(rawBody).not.toContain(host.hostToken);
			const state = JSON.parse(rawBody) as {
				participants: Array<Record<string, unknown>>;
			};
			expect(state.participants.length).toBe(2);
			for (const participant of state.participants) {
				expect("seatId" in participant).toBe(false);
				expect("token" in participant).toBe(false);
			}

			// Refresh keeps Bram joined, still unseated, and the left panel lists nobody
			await pageB.reload();
			await expect(pageB.getByTestId("join-screen")).toBeHidden();
			await expect(pageB.getByTestId("table")).toContainText(/pick a seat/i);
			await expect(pageB.getByTestId("voice-panel")).not.toContainText("Bram");
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("host joins as storyteller with host link, gets a storyteller token surviving refresh, and blocks unauthorized storyteller joins", async ({
		page,
	}) => {
		const host = await startHost();
		try {
			const pageErrors: Error[] = [];
			const consoleErrors: string[] = [];
			page.on("pageerror", (err) => pageErrors.push(err));
			page.on("console", (msg) => {
				if (msg.type() === "error") consoleErrors.push(msg.text());
			});

			// Unauthorized storyteller join via API must be rejected
			const badRes = await fetch(
				`${host.url}/api/tables/${host.tableId}/join`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: "Intruder", role: "storyteller" }),
				},
			);
			expect(badRes.status).toBe(403);

			await page.goto(host.hostUrl);
			const joinScreen = page.getByTestId("join-screen");
			await expect(joinScreen).toBeVisible();

			await joinScreen.getByLabel(/display name/i).fill("Rae");
			await joinScreen
				.getByRole("button", { name: /join as storyteller/i })
				.click();

			await expect(joinScreen).toBeHidden();
			const table = page.getByTestId("table");
			await expect(table).toContainText(/storyteller/i);
			await expect(table).toContainText("Rae");
			await expect(
				table.getByRole("button", { name: /copy join link/i }),
			).toBeVisible();
			expect(page.url()).not.toContain("hostToken");

			const stToken = await readStoredToken(page);
			expect(stToken).toBeTruthy();

			await page.reload();
			await expect(page.getByTestId("join-screen")).toBeHidden();
			await expect(table).toContainText(/storyteller/i);
			await expect(table).toContainText("Rae");

			expect(pageErrors).toEqual([]);
			expect(consoleErrors).toEqual([]);
		} finally {
			await host.stop();
		}
	});

	test("spectator joins via Watch as spectator, survives refresh, and does not appear as a seat", async ({
		page,
	}) => {
		const host = await startHost();
		try {
			await page.goto(host.joinUrl);
			const joinScreen = page.getByTestId("join-screen");

			await joinScreen.getByLabel(/display name/i).fill("Sora");
			await joinScreen
				.getByRole("button", { name: /watch as spectator/i })
				.click();

			await expect(joinScreen).toBeHidden();
			const table = page.getByTestId("table");
			await expect(table).toContainText(/watching/i);
			await expect(table).not.toContainText("Sora");
			await expect(
				table.locator('[data-testid="seat"][data-occupied="true"]'),
			).toHaveCount(0);

			await page.reload();
			await expect(page.getByTestId("join-screen")).toBeHidden();
			await expect(table).toContainText(/watching/i);
			await expect(table).not.toContainText("Sora");
			await expect(
				table.locator('[data-testid="seat"][data-occupied="true"]'),
			).toHaveCount(0);
		} finally {
			await host.stop();
		}
	});
});
