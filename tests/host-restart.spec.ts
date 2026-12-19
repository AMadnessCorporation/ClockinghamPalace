import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const hostCli = resolve(root, "packages/host/dist/cli.js");

type RunningHost = {
	baseUrl: string;
	tableId: string;
	hostToken: string;
	killHard: () => Promise<void>;
	stop: () => Promise<void>;
};

type JsonResponse = {
	status: number;
	body: Record<string, unknown>;
};

type SessionView = {
	gameId: string;
	seatCount: number;
	participants: Array<{
		name: string;
		role: string;
		seatNumber: number | null;
	}>;
	seats: Array<{
		seatNumber: number;
		character?: { id: string; name: string };
		shownCharacter?: { id: string; name: string };
	}>;
};

async function startHost(dataDir: string): Promise<RunningHost> {
	const child: ChildProcess = spawn(
		process.execPath,
		[hostCli, "--port", "0", "--name", "Thornfield", "--seats", "6"],
		{
			cwd: root,
			env: { ...process.env, DATA_DIR: dataDir },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const exited = new Promise<void>((resolveExit) => {
		if (child.exitCode !== null) {
			resolveExit();
			return;
		}
		child.once("exit", () => resolveExit());
	});

	const started = await new Promise<{
		baseUrl: string;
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

		child.on("error", (error) => {
			clearTimeout(timer);
			rejectStart(error);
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
					baseUrl: baseMatch[1],
					tableId: joinMatch[2],
					hostToken: hostMatch[2],
				});
			}
		});
	});

	return {
		...started,
		killHard: async () => {
			if (child.exitCode === null) child.kill("SIGKILL");
			await exited;
		},
		stop: async () => {
			if (child.exitCode !== null) return;
			child.kill("SIGTERM");
			await exited;
		},
	};
}

async function request(
	baseUrl: string,
	method: "GET" | "POST",
	path: string,
	options: { token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
	const headers: Record<string, string> = {};
	if (options.token) headers.Authorization = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["Content-Type"] = "application/json";
	const res = await fetch(`${baseUrl}${path}`, {
		method,
		headers,
		body:
			options.body === undefined ? undefined : JSON.stringify(options.body),
	});
	const parsed = (await res.json()) as unknown;
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Unexpected response body from ${path}`);
	}
	return { status: res.status, body: parsed as Record<string, unknown> };
}

test.describe("M1a.1 event log survives host restart", () => {
	test.beforeAll(() => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
	});

	test("kill the host process and reopen to the same board", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-restart-"));
		let host = await startHost(dataDir);
		try {
			const rae = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/join`,
				{
					body: {
						name: "Rae",
						role: "storyteller",
						hostToken: host.hostToken,
					},
				},
			);
			expect(rae.status).toBe(200);
			const stToken = rae.body.token as string;

			const ines = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/join`,
				{ body: { name: "Ines", role: "player" } },
			);
			expect(ines.status).toBe(200);
			const playerToken = ines.body.token as string;

			const claim = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/seats/claim`,
				{ token: playerToken, body: { seatNumber: 2 } },
			);
			expect(claim.status).toBe(200);

			const clairvoyant = {
				id: "clairvoyant",
				name: "Clairvoyant",
				type: "innocent",
			};
			const altruist = {
				id: "altruist",
				name: "Altruist",
				type: "innocent",
			};
			const assign = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/seats/character`,
				{
					token: stToken,
					body: {
						seatNumber: 2,
						character: clairvoyant,
						shownCharacter: altruist,
					},
				},
			);
			expect(assign.status).toBe(200);

			const add = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/seats/add`,
				{ token: stToken, body: {} },
			);
			expect(add.status).toBe(200);
			expect((add.body.table as SessionView).seatCount).toBe(7);

			const sessionBefore = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: stToken },
			);
			expect(sessionBefore.status).toBe(200);
			const boardBefore = sessionBefore.body.table as SessionView;
			expect(boardBefore.seatCount).toBe(7);
			const seat2 = boardBefore.seats.find(
				(seat) => seat.seatNumber === 2,
			);
			expect(seat2?.character?.id).toBe("clairvoyant");
			expect(seat2?.shownCharacter?.id).toBe("altruist");
			const inesBefore = boardBefore.participants.find(
				(participant) => participant.name === "Ines",
			);
			expect(inesBefore?.seatNumber).toBe(2);

			const firstTableId = host.tableId;
			const firstHostToken = host.hostToken;
			await host.killHard();

			const files = readdirSync(dataDir).filter((name) =>
				/\.(sqlite|db)$/i.test(name),
			);
			expect(files).toHaveLength(1);
			const db = new DatabaseSync(join(dataDir, files[0] ?? ""));
			let eventCount = 0;
			let eventGameIds: string[] = [];
			let eventTypes: string[] = [];
			try {
				const rows = db
					.prepare("SELECT game_id, seq, type FROM events ORDER BY seq")
					.all() as unknown as Array<{
					game_id: string;
					seq: number;
					type: string;
				}>;
				eventCount = rows.length;
				eventGameIds = [...new Set(rows.map((row) => row.game_id))];
				eventTypes = rows.map((row) => row.type);
				expect(rows.map((row) => row.seq)).toEqual(
					rows.map((_, index) => index),
				);
			} finally {
				db.close();
			}
			expect(eventCount).toBeGreaterThanOrEqual(2);
			expect(eventGameIds).toEqual([boardBefore.gameId]);
			expect(eventTypes).toContain("character.assign");
			expect(eventTypes).toContain("seat.add");

			host = await startHost(dataDir);
			expect(host.tableId).toBe(firstTableId);
			expect(host.hostToken).toBe(firstHostToken);

			const sessionAfter = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: stToken },
			);
			expect(sessionAfter.status).toBe(200);
			expect((sessionAfter.body.session as { name: string }).name).toBe(
				"Rae",
			);
			expect(sessionAfter.body.table).toEqual(boardBefore);

			const playerSession = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/session`,
				{ token: playerToken },
			);
			expect(playerSession.status).toBe(200);
			const playerBoard = playerSession.body.table as SessionView;
			const playerSeat2 = playerBoard.seats.find(
				(seat) => seat.seatNumber === 2,
			);
			expect(playerSeat2?.character).toBeUndefined();
			expect(playerSeat2?.shownCharacter).toBeUndefined();
			const playerBoardWire = JSON.stringify(playerBoard);
			expect(playerBoardWire).not.toContain("clairvoyant");
			expect(playerBoardWire).not.toContain("altruist");
			expect(playerBoardWire).not.toContain("Clairvoyant");
			expect(playerBoardWire).not.toContain("Altruist");
		} finally {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	test("undo over HTTP confirms who acted and appends a revert", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-undo-http-"));
		const host = await startHost(dataDir);
		try {
			const rae = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/join`,
				{
					body: {
						name: "Rae",
						role: "storyteller",
						hostToken: host.hostToken,
					},
				},
			);
			expect(rae.status).toBe(200);
			const stToken = rae.body.token as string;
			const ines = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/join`,
				{ body: { name: "Ines", role: "player" } },
			);
			expect(ines.status).toBe(200);
			const playerToken = ines.body.token as string;

			const forbidden = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/undo`,
				{ token: playerToken },
			);
			expect(forbidden.status).toBe(403);

			const empty = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken },
			);
			expect(empty.status).toBe(200);
			expect(empty.body).toEqual({ action: null });

			const assign = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/seats/character`,
				{
					token: stToken,
					body: {
						seatNumber: 1,
						character: {
							id: "clairvoyant",
							name: "Clairvoyant",
							type: "innocent",
						},
					},
				},
			);
			expect(assign.status).toBe(200);

			const pending = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken },
			);
			expect(pending.status).toBe(200);
			const action = pending.body.action as {
				seq: number;
				type: string;
				actorName: string;
				actorSeatId: string;
				description: string;
			};
			expect(action).toMatchObject({
				type: "character.assign",
				actorName: "Rae",
			});
			expect(action.description).toContain("Rae");

			const conflict = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken, body: { seq: action.seq + 1 } },
			);
			expect(conflict.status).toBe(409);
			expect(conflict.body.error).toBe("UNDO_CONFLICT");

			const undone = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken, body: { seq: action.seq } },
			);
			expect(undone.status).toBe(200);
			const board = undone.body.table as SessionView;
			expect(
				board.seats.find((seat) => seat.seatNumber === 1)?.character,
			).toBeUndefined();

			const afterUndo = await request(
				host.baseUrl,
				"GET",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken },
			);
			expect(afterUndo.status).toBe(200);
			expect(afterUndo.body).toEqual({ action: null });

			const nothing = await request(
				host.baseUrl,
				"POST",
				`/api/tables/${host.tableId}/undo`,
				{ token: stToken, body: { seq: action.seq } },
			);
			expect(nothing.status).toBe(400);
			expect(nothing.body.error).toBe("NOTHING_TO_UNDO");
		} finally {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});
});
