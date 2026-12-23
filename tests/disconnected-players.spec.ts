import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	attachCapture,
	type CapturedTraffic,
	DESKTOP,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import { seatLocator } from "./helpers/ui.js";

// Pin the connection value box so its mask covers the same area on every run.
const STABLE_CONNECTION_STYLE =
	".users-connection { display: inline-flex; justify-content: flex-end; width: 140px; }";

const hostCli = resolve(root, "packages/host/dist/cli.js");
const fakeTunnel = resolve(root, "tests/helpers/fake-tunnel.mjs");

type Joined = { token: string; seatId: string; name: string };
type SocketUrlHost = { url: string; tableId: string; hostToken: string };

type RawSocket = {
	command: (
		command: string,
		payload?: Record<string, unknown>,
	) => Promise<Record<string, unknown>>;
	send: (message: Record<string, unknown>) => void;
	close: () => void;
};

type SessionTable = {
	participants?: Array<{
		name: string;
		role: string;
		seatNumber: number | null;
		disconnected?: boolean;
	}>;
	seats?: Array<{
		seatNumber: number;
		character?: { id: string; name: string };
		shownCharacter?: { id: string; name: string };
		reminders?: Array<{ text: string }>;
		shrouded?: boolean;
		ghostVoteUsed?: boolean;
		cardWaiting?: boolean;
	}>;
	nightCards?: Array<{ message?: unknown }>;
	text?: { messages?: Array<{ text?: string }> };
	conversations?: unknown[];
};

type SessionBody = {
	session: (Record<string, unknown> & { name: string; role: string }) | null;
	table: SessionTable;
};

let socketCounter = 0;

function wsUrlFor(base: string, tableId: string): string {
	return `${base.replace(/^http/, "ws")}/api/tables/${encodeURIComponent(tableId)}/ws`;
}

async function startTimedHost(
	options: {
		name?: string;
		seats?: number;
		graceMs: number;
		removeMs: number;
		dataDir?: string;
	} = { graceMs: 200, removeMs: 800 },
): Promise<RunningHost> {
	const extraArgs = [
		"--test-disconnect-grace-ms",
		String(options.graceMs),
		"--test-disconnect-remove-ms",
		String(options.removeMs),
	];
	if (options.dataDir) extraArgs.push("--data-dir", options.dataDir);
	return startHost({
		name: options.name ?? "Thornfield",
		seats: options.seats ?? 5,
		extraArgs,
	});
}

async function apiJoin(
	host: SocketUrlHost,
	body: {
		name: string;
		role: "storyteller" | "player";
		pronouns?: string;
		hostToken?: string;
	},
): Promise<Joined> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		},
	);
	expect(res.status, `join ${body.name}`).toBe(200);
	const data = (await res.json()) as {
		token: string;
		participant: { seatId: string };
	};
	return { token: data.token, seatId: data.participant.seatId, name: body.name };
}

async function apiClaim(
	host: SocketUrlHost,
	token: string,
	seatNumber: number,
): Promise<Response> {
	return fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
}

async function sessionOf(
	host: SocketUrlHost,
	token: string,
): Promise<SessionBody> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/session`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	expect(res.status).toBe(200);
	return (await res.json()) as SessionBody;
}

type ParticipantRow = NonNullable<SessionTable["participants"]>[number];

function participantIn(
	table: SessionTable,
	name: string,
): ParticipantRow | undefined {
	return table.participants?.find((participant) => participant.name === name);
}

async function waitForParticipant(
	host: SocketUrlHost,
	viewerToken: string,
	name: string,
	present: boolean,
	timeout = 5000,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const body = await sessionOf(host, viewerToken);
				return (body.table.participants ?? []).some(
					(participant) => participant.name === name,
				);
			},
			{ timeout },
		)
		.toBe(present);
}

async function waitForDisconnected(
	host: SocketUrlHost,
	viewerToken: string,
	name: string,
	disconnected: boolean,
	timeout = 5000,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const body = await sessionOf(host, viewerToken);
				const found = (body.table.participants ?? []).find(
					(participant) => participant.name === name,
				);
				return found !== undefined && (found.disconnected === true) === disconnected;
			},
			{ timeout },
		)
		.toBe(true);
}

async function connectRaw(wsUrl: string, token: string): Promise<RawSocket> {
	const ws = new WebSocket(wsUrl);
	const pending = new Map<
		string,
		{
			resolve: (message: Record<string, unknown>) => void;
			reject: (error: Error) => void;
		}
	>();
	let welcomeSeen = false;
	let welcomeResolve: (message: Record<string, unknown>) => void;
	let welcomeReject: (error: Error) => void;
	const welcome = new Promise<Record<string, unknown>>((res, rej) => {
		welcomeResolve = res;
		welcomeReject = rej;
	});
	ws.addEventListener("message", (event) => {
		const raw = (event as MessageEvent).data;
		const text =
			typeof raw === "string"
				? raw
				: Buffer.from(raw as ArrayBuffer).toString("utf8");
		const message = JSON.parse(text) as Record<string, unknown>;
		if (message.type === "welcome") {
			welcomeSeen = true;
			welcomeResolve(message);
			return;
		}
		if (
			(message.type === "ack" || message.type === "reject") &&
			typeof message.clientMessageId === "string"
		) {
			const waiter = pending.get(message.clientMessageId);
			if (waiter) {
				pending.delete(message.clientMessageId);
				waiter.resolve(message);
			}
		}
	});
	ws.addEventListener("close", (event) => {
		if (!welcomeSeen) {
			welcomeReject(new Error(`socket closed before welcome (${event.code})`));
		}
		for (const waiter of pending.values()) {
			waiter.reject(new Error(`socket closed (${event.code})`));
		}
		pending.clear();
	});
	ws.addEventListener("error", () => {
		if (!welcomeSeen) welcomeReject(new Error("socket error before welcome"));
	});
	await new Promise<void>((res, rej) => {
		ws.addEventListener("open", () => res(), { once: true });
		ws.addEventListener(
			"error",
			() => rej(new Error("socket failed to open")),
			{ once: true },
		);
	});
	ws.send(JSON.stringify({ type: "auth", token }));
	await welcome;
	return {
		command: (command, payload = {}) => {
			socketCounter += 1;
			const clientMessageId = `m1j1-socket-${socketCounter}`;
			return new Promise<Record<string, unknown>>((resolve, reject) => {
				pending.set(clientMessageId, { resolve, reject });
				ws.send(
					JSON.stringify({
						type: "command",
						command,
						payload,
						clientMessageId,
					}),
				);
			}).then((message) => {
				if (message.type === "reject") {
					throw new Error(
						`command ${command} rejected: ${String(message.code)} ${String(message.message)}`,
					);
				}
				return message;
			});
		},
		send: (message) => {
			ws.send(JSON.stringify(message));
		},
		close: () => {
			ws.close();
		},
	};
}

async function expectSocketRejected(
	wsUrl: string,
	token: string,
): Promise<number> {
	const ws = new WebSocket(wsUrl);
	return new Promise<number>((resolve, reject) => {
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error("socket rejection timed out"));
		}, 5000);
		ws.addEventListener("open", () =>
			ws.send(JSON.stringify({ type: "auth", token })),
		);
		ws.addEventListener("message", (event) => {
			const text = String((event as MessageEvent).data);
			if (text.includes('"type":"welcome"')) {
				clearTimeout(timer);
				ws.close();
				reject(new Error("old token was welcomed"));
			}
		});
		ws.addEventListener("close", (event) => {
			clearTimeout(timer);
			resolve(event.code);
		});
		ws.addEventListener("error", () => {
			// The close event carries the code.
		});
	});
}

async function expectCharacterShown(page: Page): Promise<void> {
	await expect(page.getByTestId("character-reveal")).toHaveCount(0);
	await expect(page.getByTestId("your-character")).toBeVisible({
		timeout: 5000,
	});
}

async function readTokenFromPage(
	page: Page,
	tableId: string,
): Promise<string | null> {
	return page.evaluate((id) => {
		const raw = window.localStorage.getItem(`clockingham:${id}`);
		if (!raw) return null;
		try {
			const parsed = JSON.parse(raw) as { token?: unknown };
			return typeof parsed.token === "string" ? parsed.token : null;
		} catch {
			return null;
		}
	}, tableId);
}

async function waitForToken(page: Page, tableId: string): Promise<string> {
	let token = "";
	await expect
		.poll(
			async () => {
				token = (await readTokenFromPage(page, tableId)) ?? "";
				return token.length > 0;
			},
			{ timeout: 5000 },
		)
		.toBe(true);
	return token;
}

async function joinUnseatedPlayer(
	browser: Browser,
	host: RunningHost,
	name: string,
	viewport = DESKTOP,
): Promise<{
	context: BrowserContext;
	page: Page;
	capture: CapturedTraffic;
}> {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", { name: /join without microphone/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function iconLabel(icon: Locator): Promise<string> {
	return icon.evaluate(
		(element) =>
			`${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`,
	);
}

async function expectDisconnectedTileIcon(
	page: Page,
	seatNumber: number,
): Promise<void> {
	const seat = seatLocator(page, seatNumber);
	const tile = seat.getByTestId("seat-tile");
	const icon = tile.getByTestId("disconnected-icon");
	await expect(icon).toBeVisible({ timeout: 5000 });
	expect(await iconLabel(icon)).toMatch(/disconnected/i);
	const style = await tile.evaluate((element) => {
		const computed = window.getComputedStyle(element);
		return {
			border: computed.borderTopColor,
			filter: computed.filter,
			opacity: Number(computed.opacity),
			dimmed:
				element.hasAttribute("data-dimmed") ||
				element.classList.contains("dimmed"),
			speaking: element.classList.contains("speaking"),
			shrouded: Boolean(element.querySelector('[data-testid="shroud"]')),
		};
	});
	expect(style.speaking, "disconnected must not be amber").toBe(false);
	expect(style.border).not.toBe("rgb(240, 180, 90)");
	expect(style.filter).not.toMatch(/grayscale|saturate\(0/);
	expect(style.dimmed).toBe(false);
	expect(style.shrouded, "disconnected must not look dead").toBe(false);
	const iconColors = await icon.evaluate((element) => {
		const computed = window.getComputedStyle(element);
		return [
			computed.color,
			computed.backgroundColor,
			computed.borderTopColor,
		];
	});
	for (const color of iconColors) {
		expect(color).not.toMatch(/240,\s*180,\s*90/);
	}
}

async function styleOf(locator: Locator): Promise<{
	color: string;
	backgroundColor: string;
	opacity: number;
	filter: string;
}> {
	return locator.evaluate((element) => {
		const computed = window.getComputedStyle(element);
		return {
			color: computed.color,
			backgroundColor: computed.backgroundColor,
			opacity: Number(computed.opacity),
			filter: computed.filter,
		};
	});
}

function colorLuminance(value: string): number {
	const match = value.match(/rgba?\(([^)]+)\)/);
	if (!match) return 255;
	const parts = match[1].split(",").map((part) => Number(part.trim()));
	const [r, g, b] = [parts[0] ?? 255, parts[1] ?? 255, parts[2] ?? 255];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function expectChipGreyed(
	chip: Locator,
	connectedChip: Locator,
): Promise<void> {
	await expect(chip).toHaveAttribute("data-disconnected", "true");
	const labels = await chip.evaluate(
		(element) =>
			`${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`,
	);
	expect(labels, "disconnected chip needs a non-colour label").toMatch(
		/disconnected/i,
	);
	const disconnected = await styleOf(chip);
	const connected = await styleOf(connectedChip);
	const greyscale = /grayscale/.test(disconnected.filter);
	const dimmer =
		disconnected.opacity < connected.opacity - 0.05 ||
		colorLuminance(disconnected.color) <
			colorLuminance(connected.color) - 20 ||
		colorLuminance(disconnected.backgroundColor) <
			colorLuminance(connected.backgroundColor) - 10;
	expect(
		greyscale || dimmer,
		`chip should be greyed: ${JSON.stringify({ disconnected, connected })}`,
	).toBe(true);
}

type TunnelHost = {
	url: string;
	localUrl: string;
	tunnelUrl: string;
	backupTunnelUrl: string;
	joinUrl: string;
	hostUrl: string;
	tableId: string;
	hostToken: string;
	stdout: () => string;
	killTunnel: (url: string) => void;
	stop: () => Promise<number | null>;
};

async function startTunnelHost(extraArgs: string[] = []): Promise<TunnelHost> {
	const pidDir = mkdtempSync(join(tmpdir(), "clockingham-m1j1-tunnels-"));
	const child: ChildProcess = spawn(
		process.execPath,
		[
			hostCli,
			"--port",
			"0",
			"--tunnel",
			"--tunnel-bin",
			fakeTunnel,
			"--localhost-run-bin",
			fakeTunnel,
			"--name",
			"Thornfield",
			"--seats",
			"5",
			...extraArgs,
		],
		{
			cwd: root,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, FAKE_TUNNEL_PID_DIR: pidDir },
		},
	);
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const started = await new Promise<{
		localUrl: string;
		tunnelUrl: string;
		backupTunnelUrl: string;
		joinUrl: string;
		hostUrl: string;
		tableId: string;
		hostToken: string;
	}>((resolveStart, rejectStart) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			rejectStart(
				new Error(
					`Timed out waiting for tunnel host.\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		}, 15_000);
		child.on("error", (error) => {
			clearTimeout(timer);
			rejectStart(error);
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			rejectStart(
				new Error(
					`Tunnel host exited before links (${String(code)}).\nstdout: ${stdout}\nstderr: ${stderr}`,
				),
			);
		});
		child.stdout?.on("data", () => {
			const localMatch = stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\r?\n/);
			const tunnelMatch = stdout.match(
				/(?:^|\n)Tunnel:\s*(https?:\/\/[^\s]+)\r?\n/,
			);
			const backupMatch = stdout.match(
				/(?:^|\n)Backup tunnel:\s*(https?:\/\/[^\s]+)\r?\n/,
			);
			const joinMatch = stdout.match(
				/(?:^|\n)Join link:\s*(https?:\/\/[^\s]+\/t\/([A-Za-z0-9_-]+))\r?\n/,
			);
			const hostMatch = stdout.match(
				/(?:^|\n)Host link:\s*(http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+\?hostToken=([A-Za-z0-9_-]+))\r?\n/,
			);
			if (
				localMatch &&
				tunnelMatch &&
				backupMatch &&
				joinMatch &&
				hostMatch
			) {
				clearTimeout(timer);
				resolveStart({
					localUrl: localMatch[1],
					tunnelUrl: tunnelMatch[1],
					backupTunnelUrl: backupMatch[1],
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
				rmSync(pidDir, { recursive: true, force: true });
				resolveStop(child.exitCode);
				return;
			}
			const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
			child.once("exit", (code) => {
				clearTimeout(timer);
				rmSync(pidDir, { recursive: true, force: true });
				resolveStop(code);
			});
			child.kill("SIGTERM");
		});
	return {
		...started,
		url: started.localUrl,
		stdout: () => stdout,
		killTunnel: (url) => {
			const port = new URL(url).port;
			const pid = Number(
				readFileSync(join(pidDir, `${port}.pid`), "utf8").trim(),
			);
			if (!Number.isInteger(pid) || pid <= 0) {
				throw new Error(`Invalid tunnel pid for ${url}`);
			}
			process.kill(pid, "SIGKILL");
		},
		stop,
	};
}

test.describe("M1j.1 disconnected players", () => {
	test("marks a participant disconnected after the grace period, shows the icon on every screen without looking dead or amber, and greys Users overlay chips including spectators", async ({
		browser,
	}) => {
		test.setTimeout(30_000);
		const host = await startTimedHost({ graceMs: 350, removeMs: 6000 });
		const sockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const teo = await apiJoin(host, { name: "Teo", role: "player" });
			expect((await apiClaim(host, teo.token, 2)).status).toBe(200);
			const juno = await apiJoin(host, { name: "Juno", role: "player" });
			expect((await apiClaim(host, juno.token, 3)).status).toBe(200);
			const sora = await apiJoin(host, { name: "Sora", role: "player" });
			const socketUrl = wsUrlFor(host.url, host.tableId);
			sockets.push(await connectRaw(socketUrl, rae.token));
			sockets.push(await connectRaw(socketUrl, juno.token));
			const teoSocket = await connectRaw(socketUrl, teo.token);
			const soraSocket = await connectRaw(socketUrl, sora.token);

			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);
			const tam = await joinSpectator(browser, host, "Tam");
			contexts.push(tam.context);

			await expect(
				seatLocator(ines.page, 2).getByTestId("disconnected-icon"),
			).toHaveCount(0);
			teoSocket.close();
			soraSocket.close();
			await waitForDisconnected(host, rae.token, "Teo", true);
			await waitForDisconnected(host, rae.token, "Sora", true);

			for (const page of [ines.page, quinn.page, tam.page]) {
				await expectDisconnectedTileIcon(page, 2);
			}

			await ines.page.keyboard.press("u");
			const overlay = ines.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			const playerChips = overlay
				.getByTestId("users-group-players")
				.getByTestId("users-chip");
			const teoChip = playerChips.filter({ hasText: /^Teo$/ });
			const junoChip = playerChips.filter({ hasText: /^Juno$/ });
			const soraChip = overlay
				.getByTestId("users-group-spectators")
				.getByTestId("users-chip")
				.filter({ hasText: /^Sora$/ });
			await expectChipGreyed(teoChip, junoChip);
			await expectChipGreyed(soraChip, junoChip);
			await expect(junoChip).not.toHaveAttribute("data-disconnected", "true");

			sockets.push(await connectRaw(socketUrl, teo.token));
			await waitForDisconnected(host, rae.token, "Teo", false);
			for (const page of [ines.page, quinn.page, tam.page]) {
				await expect(
					seatLocator(page, 2).getByTestId("disconnected-icon"),
				).toHaveCount(0, { timeout: 5000 });
			}
			await expect(teoChip).not.toHaveAttribute("data-disconnected", "true");
			await expect(soraChip).toHaveAttribute("data-disconnected", "true");
			expect(ines.capture.errors).toEqual([]);
			expect(quinn.capture.errors).toEqual([]);
			expect(tam.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("keeps game state through a short disconnect, rejoining from the same browser restores everything, and the player leaves any private conversation", async ({
		browser,
	}) => {
		test.setTimeout(30_000);
		const host = await startTimedHost({ graceMs: 250, removeMs: 2000 });
		const sockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const stSocket = await connectRaw(
				wsUrlFor(host.url, host.tableId),
				rae.token,
			);
			sockets.push(stSocket);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const teoToken = await waitForToken(teo.page, host.tableId);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);

			await stSocket.command("character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await stSocket.command("reminder.add", {
				seatNumber: 1,
				reminder: { kind: "custom", text: "Checked" },
			});
			await stSocket.command("shroud.set", {
				seatNumber: 1,
				shrouded: true,
				publish: true,
			});
			await stSocket.command("distribute");
			await expectCharacterShown(ines.page);
			await stSocket.command("phase.set", { phase: "night" });
			await stSocket.command("seat.wake", { seatNumbers: [1] });
			await stSocket.command("night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "icon", icon: "yes" }],
			});
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");

			await stSocket.command("phase.set", { phase: "day" });
			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await expect(
				teo.page.getByTestId("conversation-overlay"),
			).toBeVisible();
			await expect
				.poll(
					async () =>
						(await sessionOf(host, teoToken)).table.conversations?.length ??
						0,
				)
				.toBeGreaterThan(0);

			await ines.page.close();
			await waitForDisconnected(host, rae.token, "Ines", true);
			// Ines leaves the conversation on disconnect; Teo stays in it alone.
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible({
				timeout: 5000,
			});
			const remainingConversations =
				(await sessionOf(host, teoToken)).table.conversations ?? [];
			expect(remainingConversations).toHaveLength(1);
			expect(JSON.stringify(remainingConversations)).toContain("Teo");
			expect(JSON.stringify(remainingConversations)).not.toContain("Ines");

			const stBody = await sessionOf(host, rae.token);
			const seat1 = stBody.table.seats?.find(
				(seat) => seat.seatNumber === 1,
			);
			expect(seat1).toMatchObject({
				character: { id: "clairvoyant" },
				shrouded: true,
			});
			expect(
				(seat1?.reminders ?? []).some(
					(reminder) => reminder.text === "Checked",
				),
			).toBe(true);
			expect(stBody.table.nightCards?.length ?? 0).toBeGreaterThan(0);

			const back = await ines.context.newPage();
			await back.goto(host.joinUrl);
			await expect(back.getByTestId("join-screen")).toHaveCount(0);
			await expect(seatLocator(back, 1)).toHaveAttribute(
				"data-occupied",
				"true",
			);
			await expect(
				seatLocator(back, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");
			await waitForDisconnected(host, rae.token, "Ines", false);
			await back.waitForTimeout(2300);
			expect((await sessionOf(host, rae.token)).session).not.toBeNull();
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Ines")
					?.disconnected,
			).not.toBe(true);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("removes a player, a spectator and a storyteller at the full timeout and not before, rejects old tokens, and frees names with no rejoin block", async () => {
		test.setTimeout(30_000);
		const host = await startTimedHost({ graceMs: 200, removeMs: 1000 });
		const sockets: RawSocket[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const ines = await apiJoin(host, { name: "Ines", role: "player" });
			expect((await apiClaim(host, ines.token, 1)).status).toBe(200);
			const teo = await apiJoin(host, { name: "Teo", role: "player" });
			expect((await apiClaim(host, teo.token, 2)).status).toBe(200);
			const juno = await apiJoin(host, { name: "Juno", role: "player" });
			expect((await apiClaim(host, juno.token, 3)).status).toBe(200);
			const sora = await apiJoin(host, { name: "Sora", role: "player" });
			const socketUrl = wsUrlFor(host.url, host.tableId);
			const raeSocket = await connectRaw(socketUrl, rae.token);
			sockets.push(raeSocket);
			sockets.push(await connectRaw(socketUrl, teo.token));
			sockets.push(await connectRaw(socketUrl, juno.token));
			const inesSocket = await connectRaw(socketUrl, ines.token);
			const soraSocket = await connectRaw(socketUrl, sora.token);

			inesSocket.close();
			soraSocket.close();
			await waitForDisconnected(host, rae.token, "Ines", true, 3000);
			await waitForDisconnected(host, rae.token, "Sora", true, 3000);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Ines"),
			).toBeDefined();
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Sora"),
			).toBeDefined();

			await waitForParticipant(host, rae.token, "Ines", false, 4000);
			await waitForParticipant(host, rae.token, "Sora", false, 4000);
			expect((await sessionOf(host, ines.token)).session).toBeNull();
			expect((await sessionOf(host, sora.token)).session).toBeNull();
			expect(await expectSocketRejected(socketUrl, ines.token)).toBe(4401);

			const rejoinInes = await apiJoin(host, { name: "Ines", role: "player" });
			expect(rejoinInes.token).toBeTruthy();
			const rejoinSora = await apiJoin(host, {
				name: "Sora",
				role: "player",
			});
			expect(rejoinSora.token).toBeTruthy();

			raeSocket.close();
			await waitForDisconnected(host, teo.token, "Rae", true, 3000);
			await waitForParticipant(host, teo.token, "Rae", false, 4000);
			expect((await sessionOf(host, rae.token)).session).toBeNull();
			expect(await expectSocketRejected(socketUrl, rae.token)).toBe(4401);
		} finally {
			for (const socket of sockets) socket.close();
			await host.stop();
		}
	});

	test("a storyteller disconnect shows on every screen while players keep chatting and raising hands, and the storyteller link restores the same view", async ({
		browser,
	}) => {
		test.setTimeout(40_000);
		const host = await startTimedHost({ graceMs: 300, removeMs: 20_000 });
		const contexts: BrowserContext[] = [];
		const sockets: RawSocket[] = [];
		try {
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const raeToken = await waitForToken(rae.page, host.tableId);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const inesToken = await waitForToken(ines.page, host.tableId);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const socketUrl = wsUrlFor(host.url, host.tableId);
			const juno = await apiJoin(host, { name: "Juno", role: "player" });
			expect((await apiClaim(host, juno.token, 3)).status).toBe(200);
			const junoSocket = await connectRaw(socketUrl, juno.token);
			sockets.push(junoSocket);
			const stSocket = await connectRaw(socketUrl, raeToken);
			sockets.push(stSocket);
			await stSocket.command("character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await stSocket.command("distribute");
			await stSocket.command("phase.set", { phase: "night" });
			stSocket.close();
			await expect(
				seatLocator(rae.page, 1).getByTestId("token-official"),
			).toHaveText("Clairvoyant");
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");
			await expect(rae.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await rae.page.close();
			junoSocket.close();
			await waitForDisconnected(host, inesToken, "Rae", true, 4000);
			await waitForDisconnected(host, inesToken, "Juno", true, 4000);

			const iconStyle = (locator: Locator) =>
				locator.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						width: style.width,
						height: style.height,
						borderRadius: style.borderRadius,
						backgroundColor: style.backgroundColor,
						borderColor: style.borderTopColor,
						color: style.color,
						fontSize: style.fontSize,
					};
				});
			for (const page of [ines.page, teo.page]) {
				const raeTile = page
					.locator(".storyteller-tile")
					.filter({ hasText: "Rae" });
				const raeIcon = raeTile.getByTestId("disconnected-icon");
				await expect(raeIcon).toBeVisible({ timeout: 5000 });
				expect(await iconLabel(raeIcon)).toMatch(/disconnected/i);
				const junoIcon = seatLocator(page, 3)
					.getByTestId("seat-tile")
					.getByTestId("disconnected-icon");
				await expect(junoIcon).toBeVisible({ timeout: 5000 });
				expect(await iconStyle(raeIcon)).toEqual(await iconStyle(junoIcon));
			}

			await ines.page.keyboard.press("u");
			const overlay = ines.page.getByTestId("users-overlay");
			await expect(overlay).toBeVisible();
			const raeChip = overlay
				.getByTestId("users-group-storytellers")
				.getByTestId("users-chip")
				.filter({ hasText: /^Rae$/ });
			const teoChip = overlay
				.getByTestId("users-group-players")
				.getByTestId("users-chip")
				.filter({ hasText: /^Teo$/ });
			await expectChipGreyed(raeChip, teoChip);
			await ines.page.keyboard.press("Escape");
			await expect(overlay).toBeHidden();

			await ines.page.keyboard.press("Space");
			await expect(
				seatLocator(teo.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();
			await ines.page.getByTestId("text-input").fill(
				"still here while the storyteller is away",
			);
			await ines.page.getByTestId("text-send").click();
			await expect(
				teo.page
					.getByTestId("text-message")
					.filter({ hasText: "still here while the storyteller is away" }),
			).toBeVisible();

			const back = await rae.context.newPage();
			await back.goto(host.hostUrl);
			await expect(back.getByTestId("join-screen")).toBeHidden({
				timeout: 5000,
			});
			await expect(back.getByTestId("board")).toBeVisible();
			await expect(
				seatLocator(back, 1).getByTestId("token-official"),
			).toHaveText("Clairvoyant");
			await expect(back.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await waitForDisconnected(host, inesToken, "Rae", false, 4000);
			for (const page of [ines.page, teo.page]) {
				await expect(
					page
						.locator(".storyteller-tile")
						.filter({ hasText: "Rae" })
						.getByTestId("disconnected-icon"),
				).toHaveCount(0, { timeout: 5000 });
			}
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a table with no storyteller stays up and a removed storyteller rejoins through the storyteller link", async ({
		browser,
	}) => {
		test.setTimeout(40_000);
		const host = await startTimedHost({ graceMs: 150, removeMs: 700 });
		const contexts: BrowserContext[] = [];
		const sockets: RawSocket[] = [];
		try {
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const raeToken = await waitForToken(rae.page, host.tableId);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const inesToken = await waitForToken(ines.page, host.tableId);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const socketUrl = wsUrlFor(host.url, host.tableId);
			const stSocket = await connectRaw(socketUrl, raeToken);
			sockets.push(stSocket);
			await stSocket.command("character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await stSocket.command("distribute");
			await stSocket.command("phase.set", { phase: "night" });
			stSocket.close();
			await expect(
				seatLocator(rae.page, 1).getByTestId("token-official"),
			).toHaveText("Clairvoyant");

			await rae.page.close();
			await waitForDisconnected(host, inesToken, "Rae", true, 4000);
			await waitForParticipant(host, inesToken, "Rae", false, 5000);

			// The host process and table keep running with no storyteller.
			await expect
				.poll(async () => {
					const body = await sessionOf(host, inesToken);
					return {
						rae: participantIn(body.table, "Rae") !== undefined,
						seated: participantIn(body.table, "Ines")?.seatNumber ?? null,
					};
				})
				.toEqual({ rae: false, seated: 1 });
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");
			await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await ines.page.keyboard.press("Space");
			await expect(
				seatLocator(teo.page, 1).getByTestId("seat-vote-hand"),
			).toBeVisible();

			// Commands from the removed storyteller's old connection are refused.
			expect((await sessionOf(host, raeToken)).session).toBeNull();
			expect(await expectSocketRejected(socketUrl, raeToken)).toBe(4401);
			const staleCommand = await fetch(
				`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/add`,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${raeToken}`,
					},
					body: "{}",
				},
			);
			expect(staleCommand.status).toBe(401);

			// Rejoin through the storyteller link with the same name and see the same table.
			const back = await rae.context.newPage();
			const backCapture = attachCapture(back);
			await back.goto(host.hostUrl);
			await expect(back.getByTestId("join-screen")).toBeVisible();
			await expect(back.getByLabel(/display name/i)).toHaveValue("Rae");
			await back
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(back.getByTestId("join-screen")).toBeHidden();
			await expect(back.getByTestId("board")).toBeVisible();
			await expect(
				seatLocator(back, 1).getByTestId("token-official"),
			).toHaveText("Clairvoyant");
			await expect(back.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			const rejoinedToken = await waitForToken(back, host.tableId);
			const rejoined = await sessionOf(host, rejoinedToken);
			expect(rejoined.session).toMatchObject({
				name: "Rae",
				role: "storyteller",
			});
			expect(rejoined.table.seats?.find((seat) => seat.seatNumber === 1)?.character).toMatchObject({
				id: "clairvoyant",
			});
			await expect(
				ines.page
					.locator(".storyteller-tile")
					.filter({ hasText: "Rae" }),
			).toBeVisible();
			await expect(
				ines.page
					.locator(".storyteller-tile")
					.filter({ hasText: "Rae" })
					.getByTestId("disconnected-icon"),
			).toHaveCount(0);
			expect(backCapture.errors).toEqual([]);
			expect(rae.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("drops everyone at once without removing anyone while paused, and one player dropping alone is still removed", async () => {
		test.setTimeout(30_000);
		const host = await startTimedHost({ graceMs: 120, removeMs: 1000 });
		const sockets: RawSocket[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const ines = await apiJoin(host, { name: "Ines", role: "player" });
			expect((await apiClaim(host, ines.token, 1)).status).toBe(200);
			const teo = await apiJoin(host, { name: "Teo", role: "player" });
			expect((await apiClaim(host, teo.token, 2)).status).toBe(200);
			const bram = await apiJoin(host, { name: "Bram", role: "player" });
			expect((await apiClaim(host, bram.token, 3)).status).toBe(200);
			const sora = await apiJoin(host, { name: "Sora", role: "player" });
			const socketUrl = wsUrlFor(host.url, host.tableId);
			const all = [rae, ines, teo, bram, sora];
			const opened: RawSocket[] = [];
			for (const person of all) {
				opened.push(await connectRaw(socketUrl, person.token));
			}

			for (const socket of opened) socket.close();
			await waitForDisconnected(host, rae.token, "Ines", true, 3000);
			const pausedBody = await sessionOf(host, rae.token);
			for (const name of ["Rae", "Ines", "Teo", "Bram", "Sora"]) {
				expect(
					participantIn(pausedBody.table, name)?.disconnected,
					`${name} disconnected meanwhile`,
				).toBe(true);
			}
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 2400));
			for (const person of all) {
				expect(
					(await sessionOf(host, person.token)).session,
					`${person.name} kept while paused`,
				).not.toBeNull();
			}

			// Less than half of the five reconnects: timers stay paused.
			sockets.push(await connectRaw(socketUrl, rae.token));
			await waitForDisconnected(host, rae.token, "Rae", false, 3000);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 900));
			for (const person of [ines, teo, bram, sora]) {
				expect(
					(await sessionOf(host, person.token)).session,
					`${person.name} kept below half`,
				).not.toBeNull();
			}

			// Reaching half of the table restarts the timers for those still away.
			sockets.push(await connectRaw(socketUrl, ines.token));
			sockets.push(await connectRaw(socketUrl, teo.token));
			await waitForDisconnected(host, rae.token, "Ines", false, 3000);
			await waitForDisconnected(host, rae.token, "Teo", false, 3000);
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Bram"),
			).toBeDefined();
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Sora"),
			).toBeDefined();
			await waitForParticipant(host, rae.token, "Bram", false, 4000);
			await waitForParticipant(host, rae.token, "Sora", false, 4000);
		} finally {
			for (const socket of sockets) socket.close();
			await host.stop();
		}
	});

	test("reconnecting before the removal time cancels the removal", async () => {
		const host = await startTimedHost({ graceMs: 150, removeMs: 900 });
		const sockets: RawSocket[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const ines = await apiJoin(host, { name: "Ines", role: "player" });
			expect((await apiClaim(host, ines.token, 1)).status).toBe(200);
			const teo = await apiJoin(host, { name: "Teo", role: "player" });
			expect((await apiClaim(host, teo.token, 2)).status).toBe(200);
			const sora = await apiJoin(host, { name: "Sora", role: "player" });
			const socketUrl = wsUrlFor(host.url, host.tableId);
			sockets.push(await connectRaw(socketUrl, rae.token));
			sockets.push(await connectRaw(socketUrl, teo.token));
			sockets.push(await connectRaw(socketUrl, sora.token));
			const inesSocket = await connectRaw(socketUrl, ines.token);
			inesSocket.close();
			await waitForDisconnected(host, rae.token, "Ines", true, 3000);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
			sockets.push(await connectRaw(socketUrl, ines.token));
			await waitForDisconnected(host, rae.token, "Ines", false, 3000);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 1300));
			expect((await sessionOf(host, ines.token)).session).not.toBeNull();
			expect(
				participantIn((await sessionOf(host, rae.token)).table, "Ines")
					?.disconnected,
			).not.toBe(true);
		} finally {
			for (const socket of sockets) socket.close();
			await host.stop();
		}
	});

	test("unseating and removal keep the seat's game state, open seats with game state show click to claim to seatless players and spectators mid-game, and private texts and conversations do not transfer", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startTimedHost({ graceMs: 200, removeMs: 700 });
		const sockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const stSocket = await connectRaw(
				wsUrlFor(host.url, host.tableId),
				rae.token,
			);
			sockets.push(stSocket);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const inesToken = await waitForToken(ines.page, host.tableId);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const teoToken = await waitForToken(teo.page, host.tableId);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const kit = await joinUnseatedPlayer(browser, host, "Kit");
			contexts.push(kit.context);

			await stSocket.command("character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await stSocket.command("reminder.add", {
				seatNumber: 1,
				reminder: { kind: "custom", text: "Checked" },
			});
			await stSocket.command("shroud.set", {
				seatNumber: 1,
				shrouded: true,
				publish: true,
			});
			await stSocket.command("character.assign", {
				seatNumber: 2,
				character: { id: "cook", name: "Cook", type: "townsfolk" },
			});
			await stSocket.command("reminder.add", {
				seatNumber: 2,
				reminder: { kind: "custom", text: "Teo note" },
			});
			await stSocket.command("shroud.set", {
				seatNumber: 2,
				shrouded: true,
				publish: true,
			});
			await stSocket.command("distribute");
			await expectCharacterShown(ines.page);
			await expectCharacterShown(teo.page);
			await stSocket.command("phase.set", { phase: "night" });
			await stSocket.command("seat.wake", { seatNumbers: [1] });
			await stSocket.command("night-card.send", {
				recipientNames: ["Ines"],
				message: [{ kind: "text", text: "Night secret for seat one" }],
			});

			const inesExtra = await connectRaw(
				wsUrlFor(host.url, host.tableId),
				inesToken,
			);
			inesExtra.send({ type: "text", to: "Teo", text: "secret whisper from Ines" });
			inesExtra.send({
				type: "text",
				to: "Rae",
				text: "secret storyteller thread from Ines",
			});
			await expect
				.poll(async () => {
					const text = JSON.stringify(
						(await sessionOf(host, rae.token)).table.text,
					);
					return (
						text.includes("secret whisper from Ines") &&
						text.includes("secret storyteller thread from Ines")
					);
				})
				.toBe(true);
			inesExtra.close();

			// Unseating keeps seat 2's game state and lets the seatless player
			// claim it back even though seating is locked.
			await stSocket.command("seat.unseat", { seatNumber: 2 });
			const stAfterUnseat = await sessionOf(host, rae.token);
			expect(
				stAfterUnseat.table.seats?.find((seat) => seat.seatNumber === 2),
			).toMatchObject({
				character: { id: "cook" },
				shrouded: true,
			});
			const seat2Teo = seatLocator(teo.page, 2);
			await expect(
				seat2Teo.getByRole("button", { name: /claim seat 2/i }),
			).toBeVisible({ timeout: 5000 });
			await expect(seat2Teo.getByTestId("seat-tile")).toContainText(
				/click to claim/i,
			);
			await expect(
				seatLocator(sora.page, 2).getByRole("button", {
					name: /claim seat 2/i,
				}),
			).toBeVisible({ timeout: 5000 });
			await seat2Teo.getByTestId("seat-tile").click();
			await expect(seat2Teo).toHaveAttribute("data-occupied", "true");
			await expect(seat2Teo).toContainText("Teo");
			await expect(seat2Teo.getByTestId("token-own")).toHaveText("Cook");
			await expectCharacterShown(teo.page);

			await stSocket.command("phase.set", { phase: "day" });
			await startConversation(ines.page, "Ines", teo.page, "Teo", 2);
			await expect(
				teo.page.getByTestId("conversation-overlay"),
			).toBeVisible();
			await expect
				.poll(
					async () =>
						(await sessionOf(host, teoToken)).table.conversations?.length ??
						0,
				)
				.toBeGreaterThan(0);

			// Ines disconnects alone and is removed; the seat keeps its state.
			await ines.page.close();
			await waitForDisconnected(host, rae.token, "Ines", true, 3000);
			// Ines leaves the conversation on disconnect; Teo stays in it alone.
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible({
				timeout: 5000,
			});
			const remainingConversations =
				(await sessionOf(host, teoToken)).table.conversations ?? [];
			expect(remainingConversations).toHaveLength(1);
			expect(JSON.stringify(remainingConversations)).toContain("Teo");
			expect(JSON.stringify(remainingConversations)).not.toContain("Ines");
			await waitForParticipant(host, rae.token, "Ines", false, 4000);
			const stAfterRemoval = await sessionOf(host, rae.token);
			expect(
				stAfterRemoval.table.seats?.find((seat) => seat.seatNumber === 1),
			).toMatchObject({
				character: { id: "clairvoyant" },
				shrouded: true,
			});
			expect(
				(stAfterRemoval.table.seats?.find((seat) => seat.seatNumber === 1)
					?.reminders ?? []).some((reminder) => reminder.text === "Checked"),
			).toBe(true);

			// The spectator and the seatless player both see click to claim on the
			// open seat with game state, and cannot claim an empty seat without it.
			const seat1Sora = seatLocator(sora.page, 1);
			await expect(
				seat1Sora.getByRole("button", { name: /claim seat 1/i }),
			).toBeVisible({ timeout: 5000 });
			await expect(seat1Sora.getByTestId("seat-tile")).toContainText(
				/click to claim/i,
			);
			const seat1Kit = seatLocator(kit.page, 1);
			await expect(
				seat1Kit.getByRole("button", { name: /claim seat 1/i }),
			).toBeVisible({ timeout: 5000 });
			await expect(seat1Kit.getByTestId("seat-tile")).toContainText(
				/click to claim/i,
			);
			await expect(
				seatLocator(kit.page, 3).getByTestId("seat-tile"),
			).not.toContainText(/click to claim/i);
			await expect(
				seatLocator(kit.page, 3).getByRole("button", {
					name: /claim seat 3/i,
				}),
			).toHaveCount(0);

			const soraClaimMark = {
				frames: sora.capture.wsFrames.length,
				api: sora.capture.apiBodies.length,
			};
			await seat1Sora.getByTestId("seat-tile").click();
			await expect(seat1Sora).toHaveAttribute("data-occupied", "true");
			await expect(seat1Sora).toContainText("Sora");
			await expect(seat1Sora.getByTestId("token-own")).toHaveText("Clairvoyant");
			await sora.page.reload();
			await expect(seatLocator(sora.page, 1)).toHaveAttribute(
				"data-occupied",
				"true",
			);
			await expect(
				seatLocator(sora.page, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");
			const soraToken = await waitForToken(sora.page, host.tableId);
			const soraSession = await sessionOf(host, soraToken);
			expect(participantIn(soraSession.table, "Sora")).toMatchObject({
				role: "player",
				seatNumber: 1,
			});
			expect(
				soraSession.table.seats?.find((seat) => seat.seatNumber === 1),
			).toMatchObject({
				shownCharacter: { id: "clairvoyant" },
				shrouded: true,
			});
			expect(
				JSON.stringify(
					soraSession.table.seats?.find((seat) => seat.seatNumber === 1),
				),
			).not.toMatch(/Checked|reminder/i);
			expect(
				soraSession.table.nightCards?.some((card) =>
					JSON.stringify(card.message).includes("Night secret for seat one"),
				),
			).toBe(true);
			const soraText = JSON.stringify(soraSession.table.text);
			expect(soraText).not.toContain("secret whisper from Ines");
			expect(soraText).not.toContain("secret storyteller thread from Ines");
			// The previous player's conversations do not transfer: Sora is in
			// none, while Teo stays in the old conversation alone.
			const soraConversations = soraSession.table.conversations ?? [];
			expect(soraConversations).toHaveLength(1);
			expect(JSON.stringify(soraConversations)).toContain("Teo");
			expect(JSON.stringify(soraConversations)).not.toContain("Sora");
			expect(JSON.stringify(soraConversations)).not.toContain("Ines");
			const soraWire = [
				...sora.capture.wsFrames,
				...sora.capture.apiBodies,
			].join("\n");
			// Spectators read the Whispers stream, so only check that the
			// previous player's private texts do not reach Sora as a player.
			const soraPlayerWire = [
				...sora.capture.wsFrames.slice(soraClaimMark.frames),
				...sora.capture.apiBodies.slice(soraClaimMark.api),
			].join("\n");
			expect(soraPlayerWire).not.toContain("secret whisper from Ines");
			expect(soraPlayerWire).not.toContain("secret storyteller thread from Ines");
			// Spectators read storyteller threads in the Whispers stream.
			expect(soraWire).toContain("secret storyteller thread from Ines");
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(sora.capture.errors).toEqual([]);
			expect(kit.capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a removed player who comes back sees the join screen, can join again with the same name, and reclaim their old seat", async ({
		browser,
	}) => {
		test.setTimeout(30_000);
		const host = await startTimedHost({ graceMs: 150, removeMs: 600 });
		const sockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			const stSocket = await connectRaw(
				wsUrlFor(host.url, host.tableId),
				rae.token,
			);
			sockets.push(stSocket);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			await stSocket.command("character.assign", {
				seatNumber: 1,
				character: { id: "clairvoyant", name: "Clairvoyant", type: "townsfolk" },
			});
			await stSocket.command("distribute");
			await expectCharacterShown(ines.page);
			await expect(
				seatLocator(ines.page, 1).getByTestId("token-own"),
			).toHaveText("Clairvoyant");
			const oldToken = await waitForToken(ines.page, host.tableId);

			await ines.page.close();
			await waitForParticipant(host, rae.token, "Ines", false, 4000);
			expect((await sessionOf(host, oldToken)).session).toBeNull();

			const back = await ines.context.newPage();
			await back.goto(host.joinUrl);
			await expect(back.getByTestId("join-screen")).toBeVisible();
			await expect(back.getByLabel(/display name/i)).toHaveValue("Ines");
			await back
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(back.getByTestId("join-screen")).toBeHidden();
			await expect(back.getByTestId("board")).toBeVisible();

			const seat1 = seatLocator(back, 1);
			await expect(seat1).toHaveAttribute("data-occupied", "false");
			await expect(
				seat1.getByRole("button", { name: /claim seat 1/i }),
			).toBeVisible({ timeout: 5000 });
			await expect(seat1.getByTestId("seat-tile")).toContainText(
				/click to claim/i,
			);
			await seat1.getByTestId("seat-tile").click();
			await expect(seat1).toHaveAttribute("data-occupied", "true");
			await expect(seat1).toContainText("Ines");
			await expect(seat1.getByTestId("token-own")).toHaveText("Clairvoyant");
			expect(
				await expectSocketRejected(
					wsUrlFor(host.url, host.tableId),
					oldToken,
				),
			).toBe(4401);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("pauses the removal timer while the host is replacing a tunnel", async ({
		browser,
	}) => {
		test.setTimeout(40_000);
		const host = await startTunnelHost([
			"--test-disconnect-grace-ms",
			"150",
			"--test-disconnect-remove-ms",
			"700",
		]);
		const sockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		try {
			const rae = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
			sockets.push(
				await connectRaw(wsUrlFor(host.localUrl, host.tableId), rae.token),
			);
			const context = await browser.newContext({ viewport: DESKTOP });
			contexts.push(context);
			await context.addInitScript(() => {
				const holder = window as unknown as { __testSockets?: WebSocket[] };
				holder.__testSockets = [];
				const Original = window.WebSocket;
				window.WebSocket = class extends Original {
					constructor(url: string | URL, protocols?: string | string[]) {
						super(url, protocols);
						holder.__testSockets?.push(this);
					}
				} as typeof WebSocket;
			});
			const page = await context.newPage();
			const capture = attachCapture(page);
			await page.goto(host.joinUrl);
			await page.getByLabel(/display name/i).fill("Ines");
			await page
				.getByRole("button", { name: /join without microphone/i })
				.click();
			await expect(page.getByTestId("join-screen")).toBeHidden();
			const seat1 = seatLocator(page, 1);
			await seat1.getByTestId("seat-tile").click();
			await expect(seat1).toHaveAttribute("data-occupied", "true");

			await context.setOffline(true);
			await page.evaluate(() => {
				const holder = window as unknown as { __testSockets?: WebSocket[] };
				for (const socket of holder.__testSockets ?? []) {
					if (socket.readyState === WebSocket.OPEN) socket.close();
				}
			});
			host.killTunnel(host.tunnelUrl);
			await waitForDisconnected(host, rae.token, "Ines", true, 4000);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 1400));
			const body = await sessionOf(host, rae.token);
			expect(participantIn(body.table, "Ines")).toBeDefined();
			expect(participantIn(body.table, "Ines")?.disconnected).toBe(true);
			expect(capture.errors).toEqual([]);
		} finally {
			for (const socket of sockets) socket.close();
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", viewport: DESKTOP },
		{ name: "phone", viewport: PHONE },
	] as const;

	async function setupDisconnectedBoard(
		browser: Browser,
		host: RunningHost,
		options: {
			storytellerPage: boolean;
			viewport?: { width: number; height: number };
		},
	): Promise<{
		storageSockets: RawSocket[];
		contexts: BrowserContext[];
		page: Page;
	}> {
		const storageSockets: RawSocket[] = [];
		const contexts: BrowserContext[] = [];
		const socketUrl = wsUrlFor(host.url, host.tableId);
		let st: Joined;
		let page: Page | undefined;
		if (options.storytellerPage) {
			const joined = await joinStoryteller(
				browser,
				host,
				"Rae",
				options.viewport ?? DESKTOP,
			);
			contexts.push(joined.context);
			page = joined.page;
			const token = await waitForToken(joined.page, host.tableId);
			st = { token, seatId: "", name: "Rae" };
		} else {
			st = await apiJoin(host, {
				name: "Rae",
				role: "storyteller",
				hostToken: host.hostToken,
			});
		}
		const stSocket = await connectRaw(socketUrl, st.token);
		storageSockets.push(stSocket);
		const teo = await apiJoin(host, { name: "Teo", role: "player" });
		expect((await apiClaim(host, teo.token, 2)).status).toBe(200);
		const juno = await apiJoin(host, { name: "Juno", role: "player" });
		expect((await apiClaim(host, juno.token, 3)).status).toBe(200);
		const bram = await apiJoin(host, { name: "Bram", role: "player" });
		expect((await apiClaim(host, bram.token, 4)).status).toBe(200);
		const sora = await apiJoin(host, { name: "Sora", role: "player" });
		const tam = await apiJoin(host, { name: "Tam", role: "player" });
		storageSockets.push(
			await connectRaw(socketUrl, teo.token),
			await connectRaw(socketUrl, juno.token),
			await connectRaw(socketUrl, tam.token),
		);
		const bramSocket = await connectRaw(socketUrl, bram.token);
		const soraSocket = await connectRaw(socketUrl, sora.token);

		for (const [seatNumber, id, name] of [
			[2, "cook", "Cook"],
			[3, "clairvoyant", "Clairvoyant"],
			[4, "peeping-tom", "Peeping Tom"],
		] as const) {
			await stSocket.command("character.assign", {
				seatNumber,
				character: { id, name, type: "townsfolk" },
			});
		}
		if (options.storytellerPage) {
			await stSocket.command("phase.set", { phase: "night" });
			await page?.getByTestId("board").waitFor();
		} else {
			const ines = await joinPlayer(
				browser,
				host,
				"Ines",
				1,
				options.viewport ?? DESKTOP,
			);
			contexts.push(ines.context);
			page = ines.page;
		}
		if (!page) throw new Error("screenshot page missing");
		bramSocket.close();
		soraSocket.close();
		await waitForDisconnected(host, st.token, "Bram", true, 4000);
		await waitForDisconnected(host, st.token, "Sora", true, 4000);
		return { storageSockets, contexts, page };
	}

	for (const variant of variants) {
		test(`main screen at ${variant.name} width shows a disconnected tile icon`, async ({
			browser,
		}) => {
			const host = await startTimedHost({
				graceMs: 100,
				removeMs: 60_000,
				seats: 7,
			});
			const contexts: BrowserContext[] = [];
			const sockets: RawSocket[] = [];
			try {
				const setup = await setupDisconnectedBoard(browser, host, {
					storytellerPage: false,
					viewport: variant.viewport,
				});
				contexts.push(...setup.contexts);
				sockets.push(...setup.storageSockets);
				const page = setup.page;
				await expectDisconnectedTileIcon(page, 4);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(`main-${variant.name}.png`, {
					animations: "disabled",
					maxDiffPixels: 20,
				});
			} finally {
				for (const socket of sockets) socket.close();
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`storyteller screen at ${variant.name} width shows a disconnected tile icon`, async ({
			browser,
		}) => {
			const host = await startTimedHost({
				graceMs: 100,
				removeMs: 60_000,
				seats: 7,
			});
			const contexts: BrowserContext[] = [];
			const sockets: RawSocket[] = [];
			try {
				const setup = await setupDisconnectedBoard(browser, host, {
					storytellerPage: true,
					viewport: variant.viewport,
				});
				contexts.push(...setup.contexts);
				sockets.push(...setup.storageSockets);
				const page = setup.page;
				await expectDisconnectedTileIcon(page, 4);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`storyteller-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
			} finally {
				for (const socket of sockets) socket.close();
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`users overlay at ${variant.name} width greys disconnected player and spectator chips`, async ({
			browser,
		}) => {
			const host = await startTimedHost({
				graceMs: 100,
				removeMs: 60_000,
				seats: 7,
			});
			const contexts: BrowserContext[] = [];
			const sockets: RawSocket[] = [];
			try {
				const setup = await setupDisconnectedBoard(browser, host, {
					storytellerPage: false,
					viewport: variant.viewport,
				});
				contexts.push(...setup.contexts);
				sockets.push(...setup.storageSockets);
				const page = setup.page;
				await page.keyboard.press("u");
				const overlay = page.getByTestId("users-overlay");
				await expect(overlay).toBeVisible();
				const bramChip = overlay
					.getByTestId("users-group-players")
					.getByTestId("users-chip")
					.filter({ hasText: /^Bram$/ });
				const teoChip = overlay
					.getByTestId("users-group-players")
					.getByTestId("users-chip")
					.filter({ hasText: /^Teo$/ });
				const soraChip = overlay
					.getByTestId("users-group-spectators")
					.getByTestId("users-chip")
					.filter({ hasText: /^Sora$/ });
				await expectChipGreyed(bramChip, teoChip);
				await expectChipGreyed(soraChip, teoChip);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await page.addStyleTag({ content: STABLE_CONNECTION_STYLE });
				await expect(page).toHaveScreenshot(
					`users-overlay-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [page.locator(".users-connection")],
					},
				);
			} finally {
				for (const socket of sockets) socket.close();
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});
	}
});
