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

type TurnSettings = {
	enabled: boolean;
	keyId: string;
	apiToken: string;
};

const defaultSettings: TurnSettings = {
	enabled: false,
	keyId: "",
	apiToken: "",
};

const stoppedState = {
	running: false,
	info: null,
	log: "",
	error: null,
};

type SettingsMock = {
	settings: TurnSettings;
	calls: Array<{ cmd: string; args: unknown }>;
	emit: (name: string) => void;
};

async function openWindow(
	page: Page,
	initial: TurnSettings,
	options: { failLoad?: boolean } = {},
): Promise<void> {
	await page.addInitScript(
		([settings, failLoad]: [TurnSettings, boolean]) => {
			const mock = {
				settings,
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
						if (cmd === "desktop_state")
							return JSON.parse(JSON.stringify(stoppedState));
						if (cmd === "get_turn_settings") {
							if (failLoad) throw new Error("keychain unavailable");
							return JSON.parse(JSON.stringify(mock.settings));
						}
						if (cmd === "save_turn_settings") {
							const next = (args as { settings?: TurnSettings } | null)?.settings;
							if (next) mock.settings = { ...next };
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
		},
		[initial, Boolean(options.failLoad)] as [TurnSettings, boolean],
	);
	await page.goto(`${baseUrl}/index.html`);
}

async function mockState(page: Page): Promise<SettingsMock> {
	return page.evaluate(
		() => (window as unknown as { __desktopMock: SettingsMock }).__desktopMock,
	);
}

test("shows a Use TURN switch and key fields that save through the app", async ({
	page,
}) => {
	await openWindow(page, defaultSettings);
	const toggle = page.getByTestId("turn-enabled");
	const keyId = page.getByTestId("turn-key-id");
	const apiToken = page.getByTestId("turn-api-token");
	await expect(toggle).toBeVisible();
	await expect(toggle).not.toBeChecked();
	await expect(page.getByLabel("Use TURN")).toBeVisible();
	await expect(page.getByLabel("TURN key ID")).toBeVisible();
	await expect(page.getByLabel("API token")).toBeVisible();
	await expect(apiToken).toHaveAttribute("type", "password");

	await toggle.check();
	await keyId.fill("saved-turn-key-id");
	await apiToken.fill("saved-turn-api-token");
	await page.getByTestId("save-turn").click();

	await expect
		.poll(async () => {
			const state = await mockState(page);
			return state.calls.some((call) => call.cmd === "save_turn_settings");
		})
		.toBe(true);
	const state = await mockState(page);
	const saveCall = state.calls.find((call) => call.cmd === "save_turn_settings");
	expect(saveCall?.args).toEqual({
		settings: {
			enabled: true,
			keyId: "saved-turn-key-id",
			apiToken: "saved-turn-api-token",
		},
	});
	expect(state.settings).toEqual({
		enabled: true,
		keyId: "saved-turn-key-id",
		apiToken: "saved-turn-api-token",
	});
	await expect(page.getByTestId("turn-saved")).toBeVisible();

	const stored = await page.evaluate(() => ({
		local: JSON.stringify({ ...localStorage }),
		session: JSON.stringify({ ...sessionStorage }),
		cookie: document.cookie,
	}));
	expect(JSON.stringify(stored)).not.toContain("saved-turn-key-id");
	expect(JSON.stringify(stored)).not.toContain("saved-turn-api-token");
});

test("loads saved TURN settings when the window opens", async ({ page }) => {
	await openWindow(page, {
		enabled: true,
		keyId: "loaded-turn-key-id",
		apiToken: "loaded-turn-api-token",
	});
	await expect(page.getByTestId("turn-enabled")).toBeChecked();
	await expect(page.getByTestId("turn-key-id")).toHaveValue(
		"loaded-turn-key-id",
	);
	await expect(page.getByTestId("turn-api-token")).toHaveValue(
		"loaded-turn-api-token",
	);
	const state = await mockState(page);
	expect(state.calls.some((call) => call.cmd === "get_turn_settings")).toBe(
		true,
	);
});

test("shows an error when TURN settings cannot be read", async ({ page }) => {
	await openWindow(page, defaultSettings, { failLoad: true });
	await expect(page.getByTestId("turn-error")).toBeVisible();
	await expect(page.getByTestId("turn-error")).toContainText(
		/Could not read TURN settings/i,
	);
	await expect(page.getByTestId("turn-enabled")).not.toBeChecked();
	await expect(page.getByTestId("turn-key-id")).toHaveValue("");
	await expect(page.getByTestId("turn-api-token")).toHaveValue("");
});

test("saving the switch off sends disabled settings", async ({ page }) => {
	await openWindow(page, {
		enabled: true,
		keyId: "loaded-turn-key-id",
		apiToken: "loaded-turn-api-token",
	});
	const toggle = page.getByTestId("turn-enabled");
	await expect(toggle).toBeChecked();
	await toggle.uncheck();
	await page.getByTestId("save-turn").click();
	await expect
		.poll(async () => {
			const state = await mockState(page);
			return state.calls.some((call) => call.cmd === "save_turn_settings");
		})
		.toBe(true);
	const state = await mockState(page);
	const saveCall = state.calls.find((call) => call.cmd === "save_turn_settings");
	expect(saveCall?.args).toEqual({
		settings: {
			enabled: false,
			keyId: "loaded-turn-key-id",
			apiToken: "loaded-turn-api-token",
		},
	});
});
