import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { root, startHost } from "./helpers/host.js";

type ScenarioSeatSpec = {
	seatNumber: number;
	player?: { name: string; pronouns?: string };
	character?: { id: string; name: string; type: string };
	shownCharacter?: { id: string; name: string; type: string };
};

type ScenarioFile = {
	name: string;
	scriptName?: string;
	seed?: string | number;
	seatCount: number;
	storyteller: { name: string; pronouns?: string };
	seats: ScenarioSeatSpec[];
	steps?: Array<{
		label: string;
		seatCount?: number;
		seats?: ScenarioSeatSpec[];
	}>;
};

type RunningScenario = {
	baseUrl: string;
	tableViewUrl: string;
	stop: () => Promise<void>;
};

async function startScenarioRunner(
	scenarioArg: string,
): Promise<RunningScenario> {
	const child: ChildProcess = spawn(
		"npm",
		["run", "scenario", "--", scenarioArg, "--port", "0", "--no-open"],
		{
			cwd: root,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, CI: "true" },
		},
	);

	let stdout = "";
	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const started = await new Promise<{
		baseUrl: string;
		tableViewUrl: string;
	}>((resolveStart, rejectStart) => {
		const timer = setTimeout(() => {
			if (child.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					// Already exited.
				}
			}
			rejectStart(
				new Error(
					`Scenario runner timed out waiting for Table view URL.\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		}, 15_000);

		child.on("error", (err) => {
			clearTimeout(timer);
			rejectStart(err);
		});

		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Scenario runner exited early (code ${code}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		});

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const match = stdout.match(
				/Table view:\s*(http:\/\/127\.0\.0\.1:(\d+)\/scenario)\r?\n/,
			);
			if (match) {
				clearTimeout(timer);
				resolveStart({
					tableViewUrl: match[1],
					baseUrl: `http://127.0.0.1:${match[2]}`,
				});
			}
		});
	});

	const stop = async () => {
		if (child.exitCode !== null) return;
		await new Promise<void>((resolveStop) => {
			const timer = setTimeout(() => {
				if (child.pid) {
					try {
						process.kill(-child.pid, "SIGKILL");
					} catch {
						// Already exited.
					}
				}
				resolveStop();
			}, 5_000);
			child.once("exit", () => {
				clearTimeout(timer);
				resolveStop();
			});
			if (child.pid) {
				try {
					process.kill(-child.pid, "SIGTERM");
				} catch {
					clearTimeout(timer);
					resolveStop();
				}
			} else {
				clearTimeout(timer);
				resolveStop();
			}
		});
	};

	return { ...started, stop };
}

function paneFrame(page: Page, selector: string): FrameLocator {
	return page.locator(selector).frameLocator("iframe");
}

async function collectTableViewSnapshot(page: Page, seatCount: number) {
	const stFrame = paneFrame(
		page,
		'[data-testid="scenario-pane"][data-role="storyteller"]',
	);
	await expect(stFrame.getByTestId("join-screen")).toBeHidden();
	await expect(stFrame.getByTestId("board")).toBeVisible();

	const stSeats: string[] = [];
	for (let n = 1; n <= seatCount; n += 1) {
		const seat = stFrame.locator(`[data-testid="seat"][data-seat="${n}"]`);
		await expect(seat).toBeVisible();
		stSeats.push((await seat.innerText()).trim());
	}

	const playerViews: Record<number, string[]> = {};
	for (let seatNumber = 1; seatNumber <= seatCount; seatNumber += 1) {
		const frame = paneFrame(
			page,
			`[data-testid="scenario-pane"][data-role="player"][data-seat="${seatNumber}"]`,
		);
		await expect(frame.getByTestId("join-screen")).toBeHidden();
		await expect(frame.getByTestId("board")).toBeVisible();

		const seats: string[] = [];
		for (let n = 1; n <= seatCount; n += 1) {
			const seat = frame.locator(`[data-testid="seat"][data-seat="${n}"]`);
			await expect(seat).toBeVisible();
			seats.push((await seat.innerText()).trim());
		}
		playerViews[seatNumber] = seats;
	}

	return { stSeats, playerViews };
}

test.describe("M0.6 scenario runner and table view", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("seeded 5-seat game opens in table view with all seats side by side and in the exact same state every time", async ({
		browser,
	}) => {
		const scenarioPath = resolve(root, "scenarios/five-seat-game.json");
		const scenario = JSON.parse(
			readFileSync(scenarioPath, "utf8"),
		) as ScenarioFile;
		expect(scenario.seatCount).toBe(5);

		const runOnce = async () => {
			const runner = await startScenarioRunner("five-seat-game");
			const context = await browser.newContext({
				viewport: { width: 1440, height: 900 },
			});
			try {
				const page = await context.newPage();
				const errors: string[] = [];
				page.on("pageerror", (err) => errors.push(err.message));
				page.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});

				// Capture every WebSocket opened by any iframe for wire-level leak checks
				const socketFrames: string[][] = [];
				page.on("websocket", (ws) => {
					const frames: string[] = [];
					socketFrames.push(frames);
					ws.on("framereceived", (frame) => {
						frames.push(String(frame.payload));
					});
				});

				await page.goto(runner.tableViewUrl);

				// Toolbar and grid render
				const toolbar = page.getByTestId("scenario-toolbar");
				await expect(toolbar).toBeVisible();
				await expect(toolbar).toContainText(scenario.name);
				await expect(
					toolbar.locator('[data-action="prev-step"]'),
				).toBeVisible();
				await expect(
					toolbar.locator('[data-action="next-step"]'),
				).toBeVisible();
				await expect(
					toolbar.locator('[data-action="jump-step"]'),
				).toBeVisible();
				await expect(
					toolbar.locator('[data-action="reset-scenario"]'),
				).toBeVisible();

				// Storyteller + 5 seats side by side
				const panes = page.getByTestId("scenario-pane");
				await expect(panes).toHaveCount(6);

				const boxes = await panes.evaluateAll((nodes) =>
					nodes.map((node) => {
						const rect = node.getBoundingClientRect();
						return {
							x: Math.round(rect.x),
							y: Math.round(rect.y),
							width: Math.round(rect.width),
							height: Math.round(rect.height),
						};
					}),
				);
				const distinctColumns = new Set(boxes.map((b) => b.x));
				expect(distinctColumns.size).toBeGreaterThanOrEqual(2);
				for (const box of boxes) {
					expect(box.width).toBeGreaterThan(200);
					expect(box.height).toBeGreaterThan(150);
				}

				const snapshot = await collectTableViewSnapshot(page, 5);

				// Storyteller sees all 5 characters
				for (const seat of scenario.seats) {
					if (!seat.player || !seat.character) {
						throw new Error(`Seat ${seat.seatNumber} missing player/character`);
					}
					const text = snapshot.stSeats[seat.seatNumber - 1];
					expect(text).toContain(seat.player.name);
					expect(text).toContain(seat.character.name);
				}

				// Each seat pane sees no character tokens yet
				for (const seat of scenario.seats) {
					if (!seat.character) {
						throw new Error(`Seat ${seat.seatNumber} missing character`);
					}
					const rendered = snapshot.playerViews[seat.seatNumber];
					const combined = rendered.join("\n");
					for (const other of scenario.seats) {
						if (!other.character) continue;
						expect(combined).not.toContain(other.character.name);
						expect(combined).not.toContain(other.character.id);
					}
				}

				// Wire-level leak check across all iframe WebSockets
				await expect.poll(() => socketFrames.length).toBeGreaterThanOrEqual(6);
				const playerSockets = socketFrames.filter((frames) =>
					frames.some((f) => {
						try {
							const msg = JSON.parse(f) as { type?: string; role?: string };
							return msg.type === "welcome" && msg.role === "player";
						} catch {
							return false;
						}
					}),
				);
				expect(playerSockets).toHaveLength(5);

				for (const frames of playerSockets) {
					const wire = frames.join("\n");
					for (const seat of scenario.seats) {
						if (!seat.character) continue;
						expect(wire).not.toContain(seat.character.name);
						expect(wire).not.toContain(seat.character.id);
					}
					expect(wire).not.toContain('"character"');
					expect(wire).not.toContain("officialToken");
					expect(wire).not.toContain("shownCharacter");
				}

				// Deterministic API metadata
				const metaRes = await fetch(`${runner.baseUrl}/api/dev/scenario`);
				expect(metaRes.status).toBe(200);
				const meta = (await metaRes.json()) as {
					tableId: string;
					gameId: string;
					stepIndex: number;
					stepCount: number;
				};

				expect(errors).toEqual([]);
				return { snapshot, meta };
			} finally {
				await context.close();
				await runner.stop();
			}
		};

		const first = await runOnce();
		const second = await runOnce();

		expect(second.meta.tableId).toBe(first.meta.tableId);
		expect(second.meta.gameId).toBe(first.meta.gameId);
		expect(second.snapshot).toEqual(first.snapshot);
	});

	test("step controls (next, previous, jump) and reset restore deterministic seeded state", async ({
		browser,
	}) => {
		const dir = mkdtempSync(join(tmpdir(), "clockingham-scenario-"));
		const file = join(dir, "stepped.json");
		const scenario: ScenarioFile = {
			name: "Stepped Table",
			scriptName: "Issues Arising",
			seed: "stepped-test-v1",
			seatCount: 5,
			storyteller: { name: "Rae" },
			seats: [
				{
					seatNumber: 1,
					player: { name: "Ines" },
					character: {
						id: "laundry-attendant",
						name: "Laundry Attendant",
						type: "innocent",
					},
				},
				{
					seatNumber: 2,
					player: { name: "Teo" },
					character: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
				},
				{
					seatNumber: 3,
					player: { name: "Juno" },
					character: { id: "detective", name: "Detective", type: "innocent" },
				},
				{
					seatNumber: 4,
					player: { name: "Bram" },
					character: {
						id: "toxin-mixer",
						name: "Toxin Mixer",
						type: "henchman",
					},
				},
				{
					seatNumber: 5,
					player: { name: "Odile" },
					character: { id: "devil", name: "Devil", type: "boss-monster" },
				},
			],
			steps: [
				{
					label: "Disguise seat 1",
					seats: [
						{
							seatNumber: 1,
							character: {
								id: "alcoholic",
								name: "Alcoholic",
								type: "stranger",
							},
							shownCharacter: {
								id: "altruist",
								name: "Altruist",
								type: "innocent",
							},
						},
					],
				},
			],
		};
		writeFileSync(file, JSON.stringify(scenario, null, 2));

		const runner = await startScenarioRunner(file);
		const context = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		try {
			const page = await context.newPage();
			await page.goto(runner.tableViewUrl);

			const prevBtn = page.locator('[data-action="prev-step"]');
			const nextBtn = page.locator('[data-action="next-step"]');
			const jumpSelect = page.locator('[data-action="jump-step"]');
			const resetBtn = page.locator('[data-action="reset-scenario"]');

			const stFrame = paneFrame(
				page,
				'[data-testid="scenario-pane"][data-role="storyteller"]',
			);
			const p1Frame = paneFrame(
				page,
				'[data-testid="scenario-pane"][data-role="player"][data-seat="1"]',
			);

			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Laundry Attendant");
			await expect(
				p1Frame.locator('[data-testid="seat"][data-seat="1"]'),
			).not.toContainText("Laundry Attendant");
			await expect(prevBtn).toBeDisabled();
			await expect(nextBtn).toBeEnabled();

			// Next step: seat 1 becomes Alcoholic (shown as Altruist)
			await nextBtn.click();
			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Alcoholic");
			await expect(
				p1Frame.locator('[data-testid="seat"][data-seat="1"]'),
			).not.toContainText("Altruist");
			const p1Text = await p1Frame.getByTestId("board").innerText();
			expect(p1Text).not.toContain("Alcoholic");
			expect(p1Text).not.toContain("Altruist");
			await expect(nextBtn).toBeDisabled();
			await expect(prevBtn).toBeEnabled();

			// Previous returns to step 0
			await prevBtn.click();
			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Laundry Attendant");

			// Jump directly to step 1
			await jumpSelect.selectOption("1");
			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Alcoholic");

			// Mutate live state via storyteller Add seat, then Reset back to initial 5 seats
			await stFrame.getByTestId("toolbar-more").click();
			await stFrame
				.getByTestId("toolbar-more-menu")
				.locator('[data-action="add-seat"]')
				.click();
			await expect(stFrame.getByTestId("seat")).toHaveCount(6);

			await resetBtn.click();
			await expect(stFrame.getByTestId("seat")).toHaveCount(5);
			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Laundry Attendant");
		} finally {
			await context.close();
			await runner.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("hot reload updates table view when the scenario file changes on disk", async ({
		browser,
	}) => {
		const dir = mkdtempSync(join(tmpdir(), "clockingham-hot-"));
		const file = join(dir, "live.json");
		const scenario: ScenarioFile = {
			name: "Hot Reload Table",
			scriptName: "Issues Arising",
			seed: "hot-reload-v1",
			seatCount: 5,
			storyteller: { name: "Rae" },
			seats: [
				{
					seatNumber: 1,
					player: { name: "Ines" },
					character: {
						id: "laundry-attendant",
						name: "Laundry Attendant",
						type: "innocent",
					},
				},
				{
					seatNumber: 2,
					player: { name: "Teo" },
					character: { id: "bookkeeper", name: "Bookkeeper", type: "innocent" },
				},
				{
					seatNumber: 3,
					player: { name: "Juno" },
					character: { id: "detective", name: "Detective", type: "innocent" },
				},
				{
					seatNumber: 4,
					player: { name: "Bram" },
					character: {
						id: "toxin-mixer",
						name: "Toxin Mixer",
						type: "henchman",
					},
				},
				{
					seatNumber: 5,
					player: { name: "Odile" },
					character: { id: "devil", name: "Devil", type: "boss-monster" },
				},
			],
		};
		writeFileSync(file, JSON.stringify(scenario, null, 2));

		const runner = await startScenarioRunner(file);
		const context = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		try {
			const page = await context.newPage();
			await page.goto(runner.tableViewUrl);

			const stFrame = paneFrame(
				page,
				'[data-testid="scenario-pane"][data-role="storyteller"]',
			);
			const p1Frame = paneFrame(
				page,
				'[data-testid="scenario-pane"][data-role="player"][data-seat="1"]',
			);

			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Laundry Attendant");
			await expect(
				p1Frame.locator('[data-testid="seat"][data-seat="1"]'),
			).not.toContainText("Laundry Attendant");

			// Edit the scenario file on disk without refreshing the browser
			const updated: ScenarioFile = {
				...scenario,
				seats: scenario.seats.map((seat) =>
					seat.seatNumber === 1
						? {
								...seat,
								character: {
									id: "altruist",
									name: "Altruist",
									type: "innocent",
								},
							}
						: seat,
				),
			};
			writeFileSync(file, JSON.stringify(updated, null, 2));

			await expect(
				stFrame.locator('[data-testid="seat"][data-seat="1"]'),
			).toContainText("Altruist", { timeout: 10_000 });
			await expect(
				p1Frame.locator('[data-testid="seat"][data-seat="1"]'),
			).not.toContainText("Altruist", { timeout: 10_000 });
		} finally {
			await context.close();
			await runner.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("normal and release hosts expose no scenario or seed endpoints", async () => {
		const host = await startHost({ name: "Release Check", seats: 5 });
		try {
			const viewRes = await fetch(`${host.url}/scenario`);
			expect(viewRes.status).toBe(404);

			const metaRes = await fetch(`${host.url}/api/dev/scenario`);
			expect(metaRes.status).toBe(404);

			const resetRes = await fetch(`${host.url}/api/dev/scenario/reset`, {
				method: "POST",
			});
			expect(resetRes.status).toBe(404);
		} finally {
			await host.stop();
		}

		const hostCli = resolve(root, "packages/host/dist/cli.js");
		const scenarioFile = resolve(root, "scenarios/five-seat-game.json");
		const exitCode = await new Promise<number | null>((resolveCode, reject) => {
			const child = spawn(
				process.execPath,
				[hostCli, "--port", "0", "--scenario", scenarioFile],
				{
					cwd: root,
					stdio: "ignore",
					env: { ...process.env, NODE_ENV: "production" },
				},
			);
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(
					new Error(
						"Production host did not refuse --scenario and stayed running",
					),
				);
			}, 5_000);
			child.on("exit", (code) => {
				clearTimeout(timer);
				resolveCode(code);
			});
		});
		expect(exitCode).not.toBe(0);
	});
});
