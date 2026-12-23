import { resolve } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type RunningHost, root, startHost } from "./helpers/host.js";
import {
	assignCharacterOnBoard,
	clickSeatTile,
	dragPanel,
	expectPanelMoved,
	expectPanelOnScreen,
	expectSamePlace,
	panelHandle,
	seatLocator,
	storedPanelPosition,
} from "./helpers/ui.js";

type CapturedTraffic = {
	wsFrames: string[];
	wsSent: string[];
	errors: string[];
};

type SeatToken = {
	seat: number;
	id: string;
	name: string;
};

const FIVE_TOKENS: readonly SeatToken[] = [
	{ seat: 1, id: "clairvoyant", name: "Clairvoyant" },
	{ seat: 2, id: "devil", name: "Devil" },
	{ seat: 3, id: "alcoholic", name: "Alcoholic" },
	{ seat: 4, id: "aristocrat", name: "Aristocrat" },
	{ seat: 5, id: "friar", name: "Friar" },
];

type ScenarioViewer = {
	token: string;
	role: "storyteller" | "player" | "spectator";
	name: string;
	seatNumber: number | null;
};

type ScenarioMeta = {
	tableId: string;
	viewers: ScenarioViewer[];
};

function attachCapture(page: Page): CapturedTraffic {
	const capture: CapturedTraffic = {
		wsFrames: [],
		wsSent: [],
		errors: [],
	};
	page.on("pageerror", (error) => capture.errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") capture.errors.push(message.text());
	});
	page.on("websocket", (ws) => {
		ws.on("framereceived", (frame) =>
			capture.wsFrames.push(String(frame.payload)),
		);
		ws.on("framesent", (frame) =>
			capture.wsSent.push(String(frame.payload)),
		);
	});
	return capture;
}

async function apiJoin(
	host: RunningHost,
	body: {
		name: string;
		role: "storyteller" | "player";
		hostToken?: string;
	},
): Promise<string> {
	const res = await fetch(`${host.url}/api/tables/${host.tableId}/join`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

async function apiClaim(
	host: RunningHost,
	token: string,
	seatNumber: number,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${host.tableId}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(res.status).toBe(200);
}

async function seedPlayers(
	host: RunningHost,
	names: Array<[string, number]>,
): Promise<Array<{ name: string; seat: number; token: string }>> {
	const seeded: Array<{ name: string; seat: number; token: string }> = [];
	for (const [name, seat] of names) {
		const token = await apiJoin(host, { name, role: "player" });
		await apiClaim(host, token, seat);
		seeded.push({ name, seat, token });
	}
	return seeded;
}

async function joinStorytellerPage(
	browser: Browser,
	host: RunningHost,
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(host.hostUrl);
	await page.getByLabel(/display name/i).fill("Rae");
	await page
		.getByRole("button", { name: /join as storyteller/i })
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openPageForToken(
	browser: Browser,
	host: RunningHost,
	token: string,
	viewport: { width: number; height: number } = {
		width: 1440,
		height: 900,
	},
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(
		`${host.url}/t/${host.tableId}#token=${encodeURIComponent(token)}`,
	);
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function placeToken(
	page: Page,
	seatNumber: number,
	characterId: string,
): Promise<void> {
	await assignCharacterOnBoard(page, seatNumber, characterId);
}

async function startScenarioHost(): Promise<{
	host: RunningHost;
	meta: ScenarioMeta;
}> {
	const scenarioFile = resolve(root, "scenarios/walkthrough-setup.json");
	const host = await startHost({ extraArgs: ["--scenario", scenarioFile] });
	const res = await fetch(`${host.url}/api/dev/scenario`);
	expect(res.status).toBe(200);
	const meta = (await res.json()) as ScenarioMeta;
	return { host, meta };
}

async function openScenarioViewer(
	browser: Browser,
	host: RunningHost,
	meta: ScenarioMeta,
	viewer: ScenarioViewer,
	viewport: { width: number; height: number },
) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	const capture = attachCapture(page);
	await page.goto(
		`${host.url}/t/${meta.tableId}?scenario=1#token=${encodeURIComponent(viewer.token)}`,
	);
	await expect(page.getByTestId("join-screen")).toBeHidden();
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

type RevealSnapshot = {
	phase: string;
	revealedSeats: number[];
	endsAt?: number;
};

function revealSnapshots(
	capture: CapturedTraffic,
	fromIndex: number,
): RevealSnapshot[] {
	const snapshots: RevealSnapshot[] = [];
	for (const raw of capture.wsFrames.slice(fromIndex)) {
		let message: Record<string, unknown> | null = null;
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === "object") {
				message = parsed as Record<string, unknown>;
			}
		} catch {
			continue;
		}
		if (!message || (message.type !== "event" && message.type !== "welcome")) {
			continue;
		}
		const view = message.view;
		if (!view || typeof view !== "object") continue;
		const reveal = (view as Record<string, unknown>).reveal;
		if (!reveal || typeof reveal !== "object") continue;
		const record = reveal as Record<string, unknown>;
		snapshots.push({
			phase: String(record.phase ?? ""),
			revealedSeats: Array.isArray(record.revealedSeats)
				? (record.revealedSeats as unknown[]).map(Number)
				: [],
			endsAt: typeof record.endsAt === "number" ? record.endsAt : undefined,
		});
	}
	return snapshots;
}

// The host times the reveal with real timers: a countdown, then one seat per
// second. A cancelled countdown is only proven dead once the end time the host
// announced has passed, and a stopped reveal once a further seat was due.
async function expectCountdownPassed(
	capture: CapturedTraffic,
	fromIndex: number,
): Promise<void> {
	const endsAt = revealSnapshots(capture, fromIndex).find(
		(snapshot) => snapshot.phase === "countdown",
	)?.endsAt;
	expect(endsAt).toBeDefined();
	await expect
		.poll(() => Date.now(), { timeout: 10_000 })
		.toBeGreaterThan((endsAt ?? 0) + 300);
}

async function expectRevealStepPassed(stoppedAt: number): Promise<void> {
	await expect
		.poll(() => Date.now())
		.toBeGreaterThan(stoppedAt + 1000 + 200);
}

function assertFramesLeakSafe(
	capture: CapturedTraffic,
	fromIndex: number,
	options: { expectReveal: boolean },
): void {
	let sawReveal = false;
	for (const raw of capture.wsFrames.slice(fromIndex)) {
		let message: Record<string, unknown> | null = null;
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === "object") {
				message = parsed as Record<string, unknown>;
			}
		} catch {
			continue;
		}
		if (!message || (message.type !== "event" && message.type !== "welcome")) {
			continue;
		}
		const view = message.view;
		if (!view || typeof view !== "object") continue;
		const record = view as Record<string, unknown>;
		const reveal = record.reveal as
			| { phase?: unknown; revealedSeats?: unknown }
			| undefined;
		if (reveal) sawReveal = true;
		const revealed = new Set<number>(
			Array.isArray(reveal?.revealedSeats)
				? (reveal.revealedSeats as unknown[]).map(Number)
				: [],
		);
		for (const token of FIVE_TOKENS) {
			if (revealed.has(token.seat)) continue;
			expect(raw, `frame leaked ${token.name}`).not.toContain(token.name);
			expect(raw, `frame leaked ${token.id}`).not.toContain(token.id);
		}
		const seats = Array.isArray(record.seats)
			? (record.seats as Array<Record<string, unknown>>)
			: [];
		for (const seat of seats) {
			expect(Object.hasOwn(seat, "character")).toBe(false);
			expect(Object.hasOwn(seat, "shownCharacter")).toBe(false);
			expect(Object.hasOwn(seat, "reminders")).toBe(false);
			const seatNumber = Number(seat.seatNumber);
			if (!revealed.has(seatNumber)) {
				expect(Object.hasOwn(seat, "revealedCharacter")).toBe(false);
			} else {
				const expected = FIVE_TOKENS.find(
					(token) => token.seat === seatNumber,
				);
				expect(
					(seat.revealedCharacter as { id?: unknown } | undefined)?.id,
				).toBe(expected?.id);
			}
		}
		expect(JSON.stringify(record)).not.toMatch(
			/"setup"\s*:|"bluffs"\s*:|"bag"\s*:/,
		);
	}
	expect(sawReveal, "reveal frames").toBe(options.expectReveal);
}

async function expectTokenRevealed(
	page: Page,
	seatNumber: number,
	id: string,
	name: string,
): Promise<void> {
	const token = seatLocator(page, seatNumber).getByTestId("token-reveal");
	await expect(token).toBeVisible();
	await expect(token).toHaveAttribute("data-character-id", id);
	await expect(token).toHaveClass(/team-/);
	await expect(token).toContainText(name);
}

async function revealedSeatNumbers(page: Page): Promise<number[]> {
	return page
		.locator('[data-testid="seat"][data-revealed="true"]')
		.evaluateAll((elements) =>
			elements.map((element) =>
				Number(element.getAttribute("data-seat")),
			),
		);
}

test.describe("M1e.2 grimoire reveal", () => {
	test("G starts the countdown, G again and Esc cancel it and expose nothing, and the Reveal grimoire button starts it too", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const soraToken = await apiJoin(host, {
				name: "Sora",
				role: "player",
			});
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const ines = await openPageForToken(
				browser,
				host,
				seeded[0].token,
			);
			contexts.push(ines.context);
			const spec = await openPageForToken(browser, host, soraToken);
			contexts.push(spec.context);

			await placeToken(st.page, 1, "clairvoyant");
			await placeToken(st.page, 2, "devil");
			await placeToken(st.page, 3, "alcoholic");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await expect(
				ines.page.getByTestId("reveal-grimoire"),
			).toHaveCount(0);
			await ines.page.keyboard.press("g");
			await expect(st.page.getByTestId("reveal-panel")).toHaveCount(0);

			const inesMark = ines.capture.wsFrames.length;
			const specMark = spec.capture.wsFrames.length;
			let stMark = st.capture.wsFrames.length;
			const panel = st.page.getByTestId("reveal-panel");

			await st.page.keyboard.press("g");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await expect(panel).toContainText(/grimoire reveal/i);
			await expect(ines.page.getByTestId("reveal-panel")).toHaveCount(0);
			await expect(spec.page.getByTestId("reveal-panel")).toHaveCount(0);

			await st.page.keyboard.press("g");
			await expect(panel).toHaveCount(0);
			await expectCountdownPassed(st.capture, stMark);
			await expect(panel).toHaveCount(0);
			await expect(ines.page.getByTestId("token-reveal")).toHaveCount(0);
			await expect(spec.page.getByTestId("token-reveal")).toHaveCount(0);

			// During a game the toolbar reveal button is Reveal grimoire.
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			const revealButton = st.page.getByTestId("reveal-grimoire");
			await expect(revealButton).toBeVisible();
			await expect(revealButton).toContainText(/reveal grimoire/i);
			stMark = st.capture.wsFrames.length;
			await revealButton.click();
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await st.page.keyboard.press("Escape");
			await expect(panel).toHaveCount(0);
			await expectCountdownPassed(st.capture, stMark);
			await expect(panel).toHaveCount(0);
			await expect(ines.page.getByTestId("token-reveal")).toHaveCount(0);
			await expect(spec.page.getByTestId("token-reveal")).toHaveCount(0);

			assertFramesLeakSafe(ines.capture, inesMark, {
				expectReveal: false,
			});
			assertFramesLeakSafe(spec.capture, specMark, {
				expectReveal: false,
			});
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

test("the reveal panel moves by its title, stays on screen, keeps its place while the reveal re-renders it, and a double-click on the title resets it", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
			]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			await placeToken(st.page, 1, "detective");
			await placeToken(st.page, 2, "devil");
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			await st.page.keyboard.press("g");
			const panel = st.page.getByTestId("reveal-panel");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-movable", "reveal-panel");
			const defaultBox = await panel.boundingBox();
			expect(defaultBox).not.toBeNull();

			const drag = await dragPanel(st.page, panel, "reveal-panel", -300, -250);
			expectPanelMoved(drag, -300, -250);
			expect(
				await storedPanelPosition(st.page, host.tableId, "reveal-panel"),
			).not.toBeNull();

			// The countdown ends and the panel is re-rendered as seats reveal.
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 8000,
			});
			expectSamePlace(drag.after, await panel.boundingBox());

			await dragPanel(st.page, panel, "reveal-panel", 5000, 5000);
			await expectPanelOnScreen(st.page, panel);
			await panelHandle(st.page, "reveal-panel").dblclick();
			expectSamePlace(defaultBox, await panel.boundingBox());
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);
			expect(st.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the countdown finishes with the whisper box closed, timers stopped and clockwise reveal from the top seat with per-seat leak safety", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const soraToken = await apiJoin(host, {
				name: "Sora",
				role: "player",
			});
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const ines = await openPageForToken(
				browser,
				host,
				seeded[0].token,
			);
			contexts.push(ines.context);
			const teo = await openPageForToken(browser, host, seeded[1].token);
			contexts.push(teo.context);
			const juno = await openPageForToken(browser, host, seeded[2].token);
			contexts.push(juno.context);
			const spec = await openPageForToken(browser, host, soraToken);
			contexts.push(spec.context);

			for (const token of FIVE_TOKENS) {
				await placeToken(st.page, token.seat, token.id);
			}

			await ines.page.keyboard.press("Enter");
			const envelope = seatLocator(ines.page, 2).getByTestId(
				"whisper-envelope",
			);
			await expect(envelope).toBeVisible();
			await envelope.click();
			const composer = ines.page.locator(
				'[data-testid="whisper-composer"][data-recipient="Teo"]',
			);
			await expect(composer).toBeVisible();

			await st.page.keyboard.press("z");
			const timerDialog = st.page.getByTestId("timer-dialog");
			await expect(timerDialog).toBeVisible();
			await timerDialog.getByTestId("timer-minutes").fill("5");
			await timerDialog.getByTestId("start-timer").click();
			await expect(timerDialog).toHaveCount(0);
			await expect(st.page.getByTestId("timer-display")).toBeVisible();
			await expect(ines.page.getByTestId("timer-display")).toBeVisible();

			const watchers = [ines, teo, juno, spec];
			const marks = watchers.map(
				(watcher) => watcher.capture.wsFrames.length,
			);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await st.page.keyboard.press("g");
			const panel = st.page.getByTestId("reveal-panel");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});
			await expect(composer).toHaveCount(0);
			await expect(ines.page.getByTestId("text-panel")).toBeVisible();
			await expect(st.page.getByTestId("timer-display")).toHaveCount(0);
			await expect(ines.page.getByTestId("timer-display")).toHaveCount(0);

			await expect(panel).toHaveAttribute("data-phase", "complete", {
				timeout: 15_000,
			});
			for (const page of [
				st.page,
				ines.page,
				teo.page,
				juno.page,
				spec.page,
			]) {
				for (const token of FIVE_TOKENS) {
					await expectTokenRevealed(
						page,
						token.seat,
						token.id,
						token.name,
					);
				}
			}
			const progress = revealSnapshots(ines.capture, marks[0]);
			expect(progress.some((snapshot) => snapshot.phase === "revealing")).toBe(
				true,
			);
			const complete = progress.find(
				(snapshot) => snapshot.phase === "complete",
			);
			expect(complete?.revealedSeats).toEqual([1, 2, 3, 4, 5]);
			for (const snapshot of progress) {
				expect(
					snapshot.revealedSeats.every(
						(seat, index) => seat === index + 1,
					),
					JSON.stringify(snapshot),
				).toBe(true);
			}
			for (const [index, watcher] of watchers.entries()) {
				assertFramesLeakSafe(watcher.capture, marks[index], {
					expectReveal: true,
				});
			}

			for (const player of seeded) {
				const res = await fetch(
					`${host.url}/api/tables/${host.tableId}/session`,
					{
						headers: { Authorization: `Bearer ${player.token}` },
					},
				);
				expect(res.status).toBe(200);
				const body = (await res.json()) as {
					table?: { seats?: Array<Record<string, unknown>> };
				};
				for (const token of FIVE_TOKENS) {
					const seat = body.table?.seats?.find(
						(candidate) => candidate.seatNumber === token.seat,
					);
					expect(
						(seat?.revealedCharacter as { id?: unknown } | undefined)?.id,
					).toBe(token.id);
					expect(Object.hasOwn(seat ?? {}, "character")).toBe(false);
					expect(Object.hasOwn(seat ?? {}, "shownCharacter")).toBe(false);
				}
			}

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
			expect(teo.capture.errors).toEqual([]);
			expect(juno.capture.errors).toEqual([]);
			expect(spec.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("halt, click reveal in any order and resume clockwise skipping revealed seats", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const ines = await openPageForToken(
				browser,
				host,
				seeded[0].token,
			);
			contexts.push(ines.context);
			for (const token of FIVE_TOKENS) {
				await placeToken(st.page, token.seat, token.id);
			}
			const mark = ines.capture.wsFrames.length;
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await st.page.keyboard.press("g");
			const panel = st.page.getByTestId("reveal-panel");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});
			await panel.getByTestId("reveal-halt").click();
			await expect(panel).toHaveAttribute("data-phase", "halted");
			await expect(panel).toContainText(/halted/i);

			const haltedRevealed = await revealedSeatNumbers(st.page);
			expect(haltedRevealed).toContain(1);
			expect(haltedRevealed).not.toContain(5);
			await expectRevealStepPassed(Date.now());
			expect(await revealedSeatNumbers(st.page)).toEqual(haltedRevealed);
			expect(await revealedSeatNumbers(ines.page)).toEqual(haltedRevealed);

			// Every token is face down for everyone until its seat is revealed.
			for (const page of [st.page, ines.page]) {
				await expect(page.getByTestId("reveal-label")).toHaveCount(0);
				await expect(page.getByTestId("token-official")).toHaveCount(0);
				for (const seatNumber of [1, 2, 3, 4, 5]) {
					const seat = seatLocator(page, seatNumber);
					if (haltedRevealed.includes(seatNumber)) {
						await expect(seat.getByTestId("token-face-down")).toHaveCount(
							0,
						);
						continue;
					}
					const faceDown = seat.getByTestId("token-face-down");
					await expect(faceDown).toBeVisible();
					await expect(faceDown).not.toHaveAttribute(
						"data-character-id",
						/.+/,
					);
					await expect(faceDown).not.toContainText(
						/Clairvoyant|Devil|Alcoholic|Aristocrat|Friar/,
					);
					await expect(seat.getByTestId("token-reveal")).toHaveCount(0);
				}
			}
			const faceDownStyles = await st.page
				.getByTestId("token-face-down")
				.evaluateAll((elements) =>
					elements.map((element) => {
						const style = window.getComputedStyle(element);
						return `${element.className}|${style.backgroundColor}|${style.borderColor}|${style.color}`;
					}),
				);
			expect(faceDownStyles.length).toBeGreaterThan(0);
			expect(new Set(faceDownStyles).size).toBe(1);
			await expect(ines.page.getByTestId("reveal-peek")).toHaveCount(0);
			await expect(st.page.getByTestId("reveal-peek")).toHaveCount(0);

			const seat5 = seatLocator(st.page, 5);
			await expect(seat5).toHaveAttribute("data-revealed", "false");
			await seat5.hover();
			await expect(st.page.getByTestId("reveal-peek")).toHaveCount(0);
			expect(await st.page.getByTestId("board").innerText()).not.toContain(
				"Friar",
			);
			await st.page.mouse.move(1, 1);

			await expect(
				seatLocator(ines.page, 5).getByTestId("token-reveal"),
			).toHaveCount(0);
			expect(await ines.page.getByTestId("board").innerText()).not.toContain(
				"Friar",
			);

			const revealedSet = new Set(haltedRevealed);
			const hiddenSeat =
				[4, 3, 2].find((seat) => !revealedSet.has(seat)) ?? 4;
			const hiddenToken = FIVE_TOKENS.find(
				(token) => token.seat === hiddenSeat,
			);
			expect(hiddenToken).toBeDefined();
			await clickSeatTile(st.page, hiddenSeat);
			await expect(st.page.getByTestId("seat-menu")).toHaveCount(0);
			await expect(seatLocator(st.page, hiddenSeat)).toHaveAttribute(
				"data-revealed",
				"true",
			);
			if (hiddenToken) {
				await expectTokenRevealed(
					st.page,
					hiddenSeat,
					hiddenToken.id,
					hiddenToken.name,
				);
				await expectTokenRevealed(
					ines.page,
					hiddenSeat,
					hiddenToken.id,
					hiddenToken.name,
				);
			}

			await panel.getByTestId("reveal-resume").click();
			await expect(panel).toHaveAttribute("data-phase", "revealing");
			await expect(panel).toHaveAttribute("data-phase", "complete", {
				timeout: 15_000,
			});
			for (const token of FIVE_TOKENS) {
				await expectTokenRevealed(
					st.page,
					token.seat,
					token.id,
					token.name,
				);
				await expectTokenRevealed(
					ines.page,
					token.seat,
					token.id,
					token.name,
				);
			}
			for (const page of [st.page, ines.page]) {
				await expect(page.getByTestId("reveal-label")).toHaveCount(0);
				await expect(page.getByTestId("token-face-down")).toHaveCount(0);
			}
			assertFramesLeakSafe(ines.capture, mark, { expectReveal: true });
			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("all tokens are face down for everyone during the reveal, clicking turns one over for everyone at once, and reveal all finishes the real tokens", async ({
		browser,
	}) => {
		const { host, meta } = await startScenarioHost();
		const contexts: BrowserContext[] = [];
		try {
			const storyteller = meta.viewers.find(
				(viewer) => viewer.role === "storyteller",
			);
			const cara = meta.viewers.find(
				(viewer) => viewer.role === "player" && viewer.seatNumber === 3,
			);
			expect(storyteller).toBeDefined();
			expect(cara).toBeDefined();
			if (!storyteller || !cara) return;
			const st = await openScenarioViewer(browser, host, meta, storyteller, {
				width: 1440,
				height: 900,
			});
			contexts.push(st.context);
			const player = await openScenarioViewer(browser, host, meta, cara, {
				width: 1440,
				height: 900,
			});
			contexts.push(player.context);

			await expect(st.page.getByTestId("seat")).toHaveCount(7);
			await expect(
				seatLocator(player.page, 3).getByTestId("token-reveal"),
			).toHaveCount(0);
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);

			await st.page.keyboard.press("g");
			const panel = st.page.getByTestId("reveal-panel");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});

			// Tokens are face down for everyone, reminders are hidden, and the
			// storyteller has no name, team colour or hover preview.
			await expect(st.page.getByTestId("reminder-count-badge")).toHaveCount(0);
			await expect(st.page.getByTestId("reminder-chip")).toHaveCount(0);
			await expect(st.page.getByTestId("reveal-peek")).toHaveCount(0);
			await expect(st.page.getByTestId("token-official")).toHaveCount(0);
			for (const page of [st.page, player.page]) {
				await expect(
					seatLocator(page, 5).getByTestId("token-face-down"),
				).toBeVisible();
				await expect(
					seatLocator(page, 5).getByTestId("token-reveal"),
				).toHaveCount(0);
			}
			const faceDownStyles = await st.page
				.getByTestId("token-face-down")
				.evaluateAll((elements) =>
					elements.map((element) => {
						const style = window.getComputedStyle(element);
						return `${element.className}|${style.backgroundColor}|${style.borderColor}|${style.color}`;
					}),
				);
			expect(faceDownStyles.length).toBeGreaterThan(0);
			expect(new Set(faceDownStyles).size).toBe(1);
			expect(await st.page.getByTestId("board").innerText()).not.toContain(
				"Introvert",
			);
			await seatLocator(st.page, 5).hover();
			await expect(st.page.getByTestId("reveal-peek")).toHaveCount(0);

			// Clicking a token while the automatic reveal runs flips it for everyone at once.
			await clickSeatTile(st.page, 5);
			await expectTokenRevealed(st.page, 5, "introvert", "Introvert");
			await expectTokenRevealed(player.page, 5, "introvert", "Introvert");
			await expect(st.page.getByTestId("reminder-count-badge")).toHaveCount(0);

			await panel.getByTestId("reveal-all").click();
			await expect(panel).toHaveAttribute("data-phase", "complete");
			for (const page of [st.page, player.page]) {
				await expect(
					page.locator('[data-testid="seat"][data-revealed="true"]'),
				).toHaveCount(7);
				await expect(page.getByTestId("reveal-label")).toHaveCount(0);
				await expect(page.getByTestId("token-face-down")).toHaveCount(0);
			}
			const walkthroughTokens: SeatToken[] = [
				{ seat: 1, id: "clairvoyant", name: "Clairvoyant" },
				{ seat: 2, id: "devil", name: "Devil" },
				{ seat: 3, id: "alcoholic", name: "Alcoholic" },
				{ seat: 4, id: "aristocrat", name: "Aristocrat" },
				{ seat: 5, id: "introvert", name: "Introvert" },
				{ seat: 6, id: "cook", name: "Cook" },
				{ seat: 7, id: "friar", name: "Friar" },
			];
			for (const token of walkthroughTokens) {
				await expectTokenRevealed(
					st.page,
					token.seat,
					token.id,
					token.name,
				);
				await expectTokenRevealed(
					player.page,
					token.seat,
					token.id,
					token.name,
				);
			}
			const playerBoard = await player.page
				.getByTestId("board")
				.innerText();
			expect(playerBoard).toContain("Alcoholic");
			expect(playerBoard).not.toContain("Peeping Tom");
			expect(st.capture.errors).toEqual([]);
			expect(player.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Close ends the grimoire reveal during the countdown, while revealing, and after it has halted or completed", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const host = await startHost({ name: "Thornfield", seats: 5 });
		const contexts: BrowserContext[] = [];
		try {
			const seeded = await seedPlayers(host, [
				["Ines", 1],
				["Teo", 2],
				["Juno", 3],
				["Bram", 4],
				["Odile", 5],
			]);
			const st = await joinStorytellerPage(browser, host);
			contexts.push(st.context);
			const ines = await openPageForToken(browser, host, seeded[0].token);
			contexts.push(ines.context);
			for (const token of FIVE_TOKENS) {
				await placeToken(st.page, token.seat, token.id);
			}
			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			const panel = st.page.getByTestId("reveal-panel");

			// Close before it starts: cancels the countdown and exposes nothing.
			const stMark = st.capture.wsFrames.length;
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			const close = panel.getByTestId("reveal-close");
			await expect(close).toHaveText(/close/i);
			await close.click();
			await expect(panel).toHaveCount(0);
			await expectCountdownPassed(st.capture, stMark);
			await expect(panel).toHaveCount(0);
			await expect(st.page.getByTestId("token-reveal")).toHaveCount(0);
			await expect(ines.page.getByTestId("token-reveal")).toHaveCount(0);

			// Close while it is running: stop further reveals and end the reveal.
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);
			const stoppedAt = await revealedSeatNumbers(st.page);
			await expectRevealStepPassed(Date.now());
			expect(await revealedSeatNumbers(st.page)).toEqual(stoppedAt);
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);

			// Close after it has stopped (halted).
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});
			await panel.getByTestId("reveal-halt").click();
			await expect(panel).toHaveAttribute("data-phase", "halted");
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);

			// Close after it has stopped (complete).
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "revealing", {
				timeout: 12_000,
			});
			await panel.getByTestId("reveal-all").click();
			await expect(panel).toHaveAttribute("data-phase", "complete");
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);
			await st.page.keyboard.press("g");
			await expect(panel).toHaveAttribute("data-phase", "countdown");
			await panel.getByTestId("reveal-close").click();
			await expect(panel).toHaveCount(0);

			expect(st.capture.errors).toEqual([]);
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	const viewports = [
		{ name: "desktop", width: 1440, height: 900 },
		{ name: "phone", width: 390, height: 844 },
	] as const;

	for (const viewport of viewports) {
		test(`the halted grimoire reveal at ${viewport.name} width has a visual baseline`, async ({
			browser,
		}) => {
			const { host, meta } = await startScenarioHost();
			let context: BrowserContext | null = null;
			try {
				const storyteller = meta.viewers.find(
					(viewer) => viewer.role === "storyteller",
				);
				expect(storyteller).toBeDefined();
				if (!storyteller) return;
				const st = await openScenarioViewer(browser, host, meta, storyteller, {
					width: viewport.width,
					height: viewport.height,
				});
				context = st.context;
				const page = st.page;
				await expect(page.getByTestId("seat")).toHaveCount(7);
				await page.keyboard.press("n");
				await expect(page.getByTestId("phase-indicator")).toHaveAttribute(
					"data-phase",
					"night",
				);

				// Halt as soon as the countdown ends so the state is deterministic.
				await page.evaluate(() => {
					const observer = new MutationObserver(() => {
						const panel = document.querySelector(
							'[data-testid="reveal-panel"]',
						);
						if (panel?.getAttribute("data-phase") !== "revealing") return;
						const button = document.querySelector<HTMLButtonElement>(
							'[data-testid="reveal-halt"]',
						);
						if (button) {
							button.click();
							observer.disconnect();
						}
					});
					observer.observe(document.body, {
						childList: true,
						subtree: true,
						attributes: true,
					});
				});
				await page.keyboard.press("g");
				const panel = page.getByTestId("reveal-panel");
				await expect(panel).toHaveAttribute("data-phase", "halted", {
					timeout: 12_000,
				});
				await expect(seatLocator(page, 1)).toHaveAttribute(
					"data-revealed",
					"true",
				);
				await clickSeatTile(page, 5);
				await expect(seatLocator(page, 5)).toHaveAttribute(
					"data-revealed",
					"true",
				);
				await expect(panel).toContainText(/halted/i);
				await expect(page.getByTestId("reveal-label")).toHaveCount(0);
				await expect(page.getByTestId("token-official")).toHaveCount(0);
				await expect(page.getByTestId("token-face-down")).toHaveCount(5);
				await page.mouse.move(1, 1);
				await page.evaluate(() => document.fonts.ready);
				await expect(page).toHaveScreenshot(
					`reveal-${viewport.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
					},
				);
				expect(st.capture.errors).toEqual([]);
			} finally {
				await context?.close();
				await host.stop();
			}
		});
	}
});
