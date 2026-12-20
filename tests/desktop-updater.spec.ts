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
	translocation: string | null;
};

type AvailableUpdate = {
	version: string;
	notes: string;
};

const stoppedState: DesktopState = {
	running: false,
	info: null,
	log: "",
	error: null,
	translocation: null,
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
	log: "",
	error: null,
	translocation: null,
};

async function openWindow(
	page: Page,
	options: { state: DesktopState; update: AvailableUpdate | null },
): Promise<void> {
	await page.addInitScript(
		(options: { state: DesktopState; update: AvailableUpdate | null }) => {
			const mock = {
				state: options.state,
				update: options.update,
				calls: [] as string[],
			};
			(window as unknown as { __desktopMock: typeof mock }).__desktopMock = mock;
			(window as unknown as { __TAURI__: unknown }).__TAURI__ = {
				core: {
					invoke: async (cmd: string) => {
						mock.calls.push(cmd);
						if (cmd === "desktop_state") {
							return JSON.parse(JSON.stringify(mock.state));
						}
						if (cmd === "check_for_update") {
							return mock.update ? { ...mock.update } : null;
						}
						return null;
					},
				},
				event: {
					listen: async () => () => undefined,
				},
			};
		},
		options,
	);
	await page.goto(`${baseUrl}/index.html`);
}

async function invoked(page: Page): Promise<string[]> {
	return page.evaluate(
		() =>
			(
				window as unknown as {
					__desktopMock: { calls: string[] };
				}
			).__desktopMock.calls,
	);
}

test("finds a newer release at launch, shows its version and notes, and installs and restarts in one click", async ({
	page,
}) => {
	const update = {
		version: "0.2.0",
		notes: "Tunnel fixes and a faster launch.",
	};
	await openWindow(page, { state: stoppedState, update });

	await expect
		.poll(async () => (await invoked(page)).includes("check_for_update"))
		.toBe(true);
	await expect(page.getByText("0.2.0")).toBeVisible();
	await expect(page.getByText("Tunnel fixes and a faster launch.")).toBeVisible();

	const install = page.getByRole("button", { name: "Install and restart" });
	await expect(install).toBeEnabled();
	await install.click();
	await expect
		.poll(async () => (await invoked(page)).includes("install_update"))
		.toBe(true);
});

test("Check for updates runs a fresh check when no update was found at launch", async ({
	page,
}) => {
	await openWindow(page, { state: stoppedState, update: null });
	const count = async () =>
		(await invoked(page)).filter((cmd) => cmd === "check_for_update").length;
	await expect.poll(count).toBe(1);

	await page.getByRole("button", { name: "Check for updates" }).click();
	await expect.poll(count).toBe(2);
});

test("refuses updates while a table is running: disabled with a reason and no check starts", async ({
	page,
}) => {
	await openWindow(page, {
		state: runningState,
		update: { version: "0.2.0", notes: "Tunnel fixes." },
	});
	const button = page.getByRole("button", { name: "Check for updates" });
	await expect(button).toBeDisabled();
	await expect(page.getByText("Stop the table before updating.")).toBeVisible();
	await page.waitForTimeout(250);
	expect((await invoked(page)).includes("check_for_update")).toBe(false);
});

test("asks to move the app to Applications when running from a relocated copy", async ({
	page,
}) => {
	await openWindow(page, {
		state: {
			...stoppedState,
			translocation:
				"Move Clockingham Palace to Applications before updates can install.",
		},
		update: null,
	});
	await expect(
		page.getByText(
			"Move Clockingham Palace to Applications before updates can install.",
		),
	).toBeVisible();
});
