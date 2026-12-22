import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const uiDir = resolve(import.meta.dirname, "../desktop/ui");

const contentTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
};

let server: Server;
let baseUrl = "";

test.beforeAll(async () => {
	server = createServer((req, res) => {
		const raw = (req.url ?? "/").split("?")[0] ?? "/";
		const relative = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
		if (relative.includes("..")) {
			res.writeHead(403).end();
			return;
		}
		try {
			const body = readFileSync(join(uiDir, relative));
			res.writeHead(200, {
				"Content-Type":
					contentTypes[extname(relative)] ?? "application/octet-stream",
			});
			res.end(body);
		} catch {
			res.writeHead(404).end();
		}
	});
	await new Promise<void>((resolveListen) => {
		server.listen(0, "127.0.0.1", () => resolveListen());
	});
	const address = server.address();
	baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(async () => {
	await new Promise<void>((resolveClose) => {
		server.close(() => resolveClose());
	});
});

type DesktopState = {
	running: boolean;
	info: {
		tableName: string;
		joinUrl: string | null;
		storytellerUrl: string | null;
		tunnel: { primary: string | null; backup: string | null };
	} | null;
	log: string;
	error: string | null;
};

const stoppedState: DesktopState = {
	running: false,
	info: null,
	log: "",
	error: null,
};

const runningState: DesktopState = {
	running: true,
	info: {
		tableName: "Friday Table",
		joinUrl: "https://quiet-moss-91.trycloudflare.com/t/table-1",
		storytellerUrl:
			"https://quiet-moss-91.trycloudflare.com/t/table-1?hostToken=secret-123",
		tunnel: {
			primary: "https://quiet-moss-91.trycloudflare.com",
			backup: "https://table-one.lhr.life",
		},
	},
	log: [
		"TURN: off",
		"Tunnel: https://quiet-moss-91.trycloudflare.com",
		"Backup tunnel: https://table-one.lhr.life",
		"Join link: https://quiet-moss-91.trycloudflare.com/t/table-1",
	].join("\n"),
	error: null,
};

async function openWindow(page: Page, initial: DesktopState): Promise<void> {
	await page.addInitScript((state: DesktopState) => {
		const mock = {
			state,
			calls: [] as Array<{ cmd: string; args: unknown }>,
			listeners: {} as Record<string, (event: unknown) => void>,
			emit(name: string) {
				const listener = mock.listeners[name];
				if (listener) listener({ event: name, id: 1, payload: null });
			},
		};
		(window as unknown as { __desktopMock: typeof mock }).__desktopMock = mock;
		(window as unknown as { __TAURI__: unknown }).__TAURI__ = {
			core: {
				invoke: async (cmd: string, args?: unknown) => {
					mock.calls.push({ cmd, args: args ?? null });
					if (cmd === "desktop_state") {
						return JSON.parse(JSON.stringify(mock.state));
					}
					if (cmd === "get_table_name") {
						return sessionStorage.getItem("cp-test-table-name") ?? "";
					}
					if (cmd === "set_table_name") {
						const name =
							(args as { name?: string } | null | undefined)?.name ?? "";
						sessionStorage.setItem("cp-test-table-name", name);
						return null;
					}
					return null;
				},
			},
			event: {
				listen: async (name: string, handler: (event: unknown) => void) => {
					mock.listeners[name] = handler;
					return () => {
						delete mock.listeners[name];
					};
				},
			},
		};
	}, initial);
	await page.goto(`${baseUrl}/index.html`);
}

async function setState(page: Page, state: DesktopState): Promise<void> {
	await page.evaluate((next: DesktopState) => {
		(window as unknown as { __desktopMock: { state: DesktopState } }).__desktopMock.state =
			next;
	}, state);
}

async function invoked(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		(
			window as unknown as {
				__desktopMock: { calls: Array<{ cmd: string }> };
			}
		).__desktopMock.calls.map((call) => call.cmd),
	);
}

async function startTableArgs(page: Page): Promise<unknown> {
	const args = await page.evaluate(
		() =>
			(
				window as unknown as {
					__desktopMock: {
						calls: Array<{ cmd: string; args: unknown }>;
					};
				}
			).__desktopMock.calls.find((call) => call.cmd === "start_table")?.args ??
			null,
	);
	return args;
}

async function closeRequested(page: Page): Promise<void> {
	await page.evaluate(() => {
		(
			window as unknown as {
				__desktopMock: { emit: (name: string) => void };
			}
		).__desktopMock.emit("close-requested");
	});
}

test("shows the table name, both links with Copy buttons, the tunnel status including the backup tunnel, and the log panel", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"], {
		origin: baseUrl,
	});
	await openWindow(page, runningState);
	const info = runningState.info;
	if (!info) throw new Error("Running fixture has info");

	await expect(page.getByTestId("table-name")).toHaveText("Friday Table");
	await expect(page.getByTestId("join-link")).toHaveText(
		"https://quiet-moss-91.trycloudflare.com/t/table-1",
	);
	await expect(page.getByTestId("storyteller-link")).toHaveText(
		"https://quiet-moss-91.trycloudflare.com/t/table-1?hostToken=secret-123",
	);

	await expect(page.getByTestId("copy-join")).toBeVisible();
	await expect(page.getByTestId("copy-storyteller")).toBeVisible();
	await page.getByTestId("copy-join").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(info.joinUrl);
	await page.getByTestId("copy-storyteller").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(info.storytellerUrl);

	const tunnel = page.getByTestId("tunnel-status");
	await expect(tunnel).toContainText("Primary tunnel: connected");
	await expect(tunnel).toContainText(info.tunnel.primary ?? "");
	await expect(tunnel).toContainText("Backup tunnel: connected");
	await expect(tunnel).toContainText(info.tunnel.backup ?? "");

	await expect(page.getByTestId("log-output")).toBeHidden();
	await page.getByTestId("log-panel").locator("summary").click();
	await expect(page.getByTestId("log-output")).toBeVisible();
	await expect(page.getByTestId("log-output")).toContainText(
		"Tunnel: https://quiet-moss-91.trycloudflare.com",
	);

	await expect(page.getByTestId("start-table")).toBeDisabled();
	await expect(page.getByTestId("stop-table")).toBeEnabled();
});

test("shows the backup tunnel as unavailable and shows no table when stopped", async ({
	page,
}) => {
	if (!runningState.info) throw new Error("Running fixture has info");
	const withoutBackup: DesktopState = {
		...runningState,
		info: {
			...runningState.info,
			tunnel: { primary: runningState.info.tunnel.primary, backup: null },
		},
	};
	await openWindow(page, withoutBackup);
	await expect(page.getByTestId("tunnel-status")).toContainText(
		"Backup tunnel: not available",
	);

	await setState(page, stoppedState);
	await expect(page.getByTestId("table-status")).toContainText(
		"No table running",
	);
	await expect(page.getByTestId("join-link")).toBeHidden();
	await expect(page.getByTestId("storyteller-link")).toBeHidden();
	await expect(page.getByTestId("start-table")).toBeEnabled();
	await expect(page.getByTestId("stop-table")).toBeDisabled();
});

test("Start table and Stop table call into the app", async ({ page }) => {
	await openWindow(page, stoppedState);
	await expect(page.getByTestId("start-table")).toBeEnabled();
	await expect(page.getByTestId("stop-table")).toBeDisabled();

	await page.getByTestId("start-table").click();
	await expect
		.poll(async () => (await invoked(page)).includes("start_table"))
		.toBe(true);

	await setState(page, runningState);
	await expect(page.getByTestId("stop-table")).toBeEnabled();
	await expect(page.getByTestId("start-table")).toBeDisabled();

	await page.getByTestId("stop-table").click();
	await expect
		.poll(async () => (await invoked(page)).includes("stop_table"))
		.toBe(true);

	await setState(page, stoppedState);
	await expect(page.getByTestId("start-table")).toBeEnabled();
});

test("passes the typed table name to Start table and shows it while running", async ({
	page,
}) => {
	await openWindow(page, stoppedState);
	const field = page.getByTestId("table-name-input");
	await expect(field).toBeVisible();
	await expect(field).toBeEditable();
	await expect(field).toHaveValue("");

	await field.fill("Friday Table");
	await page.getByTestId("start-table").click();
	await expect.poll(() => startTableArgs(page)).toEqual({
		name: "Friday Table",
	});

	await setState(page, runningState);
	await expect(page.getByTestId("table-name")).toHaveText("Friday Table");
	await expect(field).toHaveValue("Friday Table");
});

test("leaves the name out when the field is empty so the host uses its default name", async ({
	page,
}) => {
	await openWindow(page, stoppedState);
	await expect(page.getByTestId("table-name-input")).toHaveValue("");

	await page.getByTestId("start-table").click();
	await expect
		.poll(async () => (await invoked(page)).includes("start_table"))
		.toBe(true);
	const args = (await startTableArgs(page)) as { name?: string } | null;
	expect((args?.name ?? "").trim()).toBe("");
});

test("remembers the last table name typed for the next time the window opens", async ({
	page,
}) => {
	await openWindow(page, stoppedState);
	await page.getByTestId("table-name-input").fill("Friday Table");
	await expect
		.poll(() =>
			page.evaluate(() =>
				(
					window as unknown as {
						__desktopMock: { calls: Array<{ cmd: string; args: unknown }> };
					}
				).__desktopMock.calls.some(
					(call) =>
						call.cmd === "set_table_name" &&
						(call.args as { name?: string } | null)?.name === "Friday Table",
				),
			),
		)
		.toBe(true);

	await page.reload();
	await expect(page.getByTestId("table-name-input")).toHaveValue(
		"Friday Table",
	);
});

test("keeps the table name read-only while a table runs and editable again after Stop table", async ({
	page,
}) => {
	await openWindow(page, runningState);
	const field = page.getByTestId("table-name-input");
	await expect(field).toBeVisible();
	await expect(field).not.toBeEditable();

	await setState(page, stoppedState);
	await expect(field).toBeEditable();
	await field.fill("Saturday Table");
	await expect(field).toHaveValue("Saturday Table");
});

test("shows both links with their Copy buttons as soon as the host provides them after Start table", async ({
	page,
	context,
}) => {
	if (!runningState.info) throw new Error("Running fixture has info");
	await context.grantPermissions(["clipboard-read", "clipboard-write"], {
		origin: baseUrl,
	});
	await openWindow(page, stoppedState);
	await page.getByTestId("start-table").click();
	await setState(page, {
		...runningState,
		info: {
			...runningState.info,
			joinUrl: null,
			storytellerUrl: null,
			tunnel: { primary: null, backup: null },
		},
	});
	await expect(page.getByTestId("join-row")).toBeHidden();
	await expect(page.getByTestId("storyteller-row")).toBeHidden();

	await setState(page, runningState);
	await expect(page.getByTestId("join-row")).toBeVisible();
	await expect(page.getByTestId("storyteller-row")).toBeVisible();
	await expect(page.getByTestId("join-link")).toHaveText(
		runningState.info.joinUrl ?? "",
	);
	await expect(page.getByTestId("storyteller-link")).toHaveText(
		runningState.info.storytellerUrl ?? "",
	);
	await expect(page.getByTestId("copy-join")).toBeVisible();
	await expect(page.getByTestId("copy-storyteller")).toBeVisible();
	await expect(page.getByTestId("log-output")).toBeHidden();

	await page.getByTestId("copy-join").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(runningState.info.joinUrl);
	await page.getByTestId("copy-storyteller").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(runningState.info.storytellerUrl);

	await setState(page, { ...runningState, info: null });
	await page.waitForTimeout(400);
	await expect(page.getByTestId("storyteller-row")).toBeVisible();
	await expect(page.getByTestId("join-row")).toBeVisible();
});

test("closing the window while a table is running asks first", async ({
	page,
}) => {
	await openWindow(page, runningState);
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					typeof (
						window as unknown as {
							__desktopMock: { listeners: Record<string, unknown> };
						}
					).__desktopMock.listeners["close-requested"],
			),
		)
		.toBe("function");

	await closeRequested(page);
	const dialog = page.getByRole("dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText(/table is running/i);
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	expect((await invoked(page)).includes("quit_app")).toBe(false);

	await closeRequested(page);
	await expect(dialog).toBeVisible();
	await dialog.getByRole("button", { name: "Quit" }).click();
	await expect
		.poll(async () => (await invoked(page)).includes("quit_app"))
		.toBe(true);
});

test("the table's link rows come before the Scripts section, and the Scripts section is last", async ({
	page,
	context,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await context.grantPermissions(["clipboard-read", "clipboard-write"], {
		origin: baseUrl,
	});
	if (!runningState.info) throw new Error("Running fixture has info");
	await openWindow(page, runningState);

	// Document order of the rows, read from the DOM rather than pixel positions.
	const order = await page.evaluate(() => {
		const before = (first: string, second: string) =>
			(document
				.querySelector(`[data-testid="${first}"]`)
				?.compareDocumentPosition(
					document.querySelector(`[data-testid="${second}"]`) as Node,
				) ??
				0) &
				Node.DOCUMENT_POSITION_FOLLOWING
				? true
				: false;
		return {
			nameThenJoin: before("table-name", "join-row"),
			joinThenStoryteller: before("join-row", "storyteller-row"),
			storytellerThenScripts: before("storyteller-row", "scripts-section"),
			scriptsLast:
				document.querySelector("main > section:last-of-type")?.getAttribute(
					"data-testid",
				) === "scripts-section",
		};
	});
	expect(order).toEqual({
		nameThenJoin: true,
		joinThenStoryteller: true,
		storytellerThenScripts: true,
		scriptsLast: true,
	});

	await page.getByTestId("copy-join").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(runningState.info?.joinUrl);
	await page.getByTestId("copy-storyteller").click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(runningState.info?.storytellerUrl);
});
