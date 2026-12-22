import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import {
	clickSeatTile,
	ensureGameStarted,
	seatLocator,
} from "./helpers/ui.js";

const variants = [
	{ name: "desktop", viewport: DESKTOP },
	{ name: "phone", viewport: PHONE },
] as const;

// Fixed-width, single-line timestamp boxes keep the screenshot mask rectangle the
// same size across runs: Inter's digits have different widths, so some clock times
// would otherwise wrap inside the box and make every message row taller.
const STABLE_TIMESTAMP_STYLE =
	'[data-testid="text-message-time"] { display: inline-block; width: 4.6em; overflow: hidden; white-space: nowrap; }';

async function joinApiPlayer(
	host: RunningHost,
	name: string,
	seatNumber: number,
): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "player" }),
		},
	);
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	const claim = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/seats/claim`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${data.token}`,
			},
			body: JSON.stringify({ seatNumber }),
		},
	);
	expect(claim.status).toBe(200);
	return data.token;
}

function textPanel(page: Page): Locator {
	return page.getByTestId("text-panel");
}

function textTab(page: Page, name: string): Locator {
	return textPanel(page).locator(
		`[data-testid="text-tab"][data-tab="${name}"]`,
	);
}

function textMessage(page: Page, text: string): Locator {
	return textPanel(page)
		.getByTestId("text-message")
		.filter({ hasText: text });
}

function composerFor(page: Page, recipient: string): Locator {
	return page.locator(
		`[data-testid="whisper-composer"][data-recipient="${recipient}"]`,
	);
}

async function selectTextTab(page: Page, name: string): Promise<void> {
	const tab = textTab(page, name);
	await expect(tab, `text tab ${name}`).toBeVisible();
	await tab.click();
	await expect(tab).toHaveAttribute("data-current", "true");
}

async function tabNames(page: Page): Promise<string[]> {
	return textPanel(page)
		.locator('[data-testid="text-tab"]')
		.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-tab") ?? ""),
		);
}

async function sendText(page: Page, text: string): Promise<void> {
	const input = page.getByTestId("text-input");
	await expect(input).toBeVisible();
	await input.fill(text);
	await page.getByTestId("text-send").click();
}

async function whisperFromEnter(
	page: Page,
	recipientSeat: number,
	text: string,
): Promise<void> {
	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}
	});
	await page.keyboard.press("Enter");
	const envelope = seatLocator(page, recipientSeat).getByTestId(
		"whisper-envelope",
	);
	await expect(envelope).toBeVisible();
	await envelope.click();
	await sendText(page, text);
}

async function openThreadFromSeatMenu(
	page: Page,
	seatNumber: number,
	recipient: string,
	text: string,
): Promise<void> {
	await ensureGameStarted(page);
	await clickSeatTile(page, seatNumber);
	const menu = page.getByTestId("seat-menu");
	await expect(menu).toBeVisible();
	await menu.getByTestId("menu-message").click();
	if (!(await textPanel(page).isVisible())) {
		const textBottomTab = page
			.getByTestId("bottom-tabs")
			.locator('[data-tab="Text"]');
		if ((await textBottomTab.count()) > 0) await textBottomTab.click();
	}
	await expect(composerFor(page, recipient)).toBeVisible();
	await sendText(page, text);
}

function deliveredTextTabs(capture: CapturedTraffic): string[][] {
	const found: string[][] = [];
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (!value || typeof value !== "object") return;
		const record = value as Record<string, unknown>;
		const text = record.text;
		if (text && typeof text === "object") {
			const tabs = (text as Record<string, unknown>).tabs;
			if (Array.isArray(tabs)) {
				found.push(tabs.map((tab) => String(tab)));
			}
		}
		for (const item of Object.values(record)) visit(item);
	};
	for (const raw of [...capture.apiBodies, ...capture.wsFrames]) {
		try {
			visit(JSON.parse(raw));
		} catch {
			// Non-JSON frames are not protocol messages.
		}
	}
	return found;
}

function parseFrames(capture: CapturedTraffic): Array<Record<string, unknown>> {
	const frames: Array<Record<string, unknown>> = [];
	for (const raw of capture.wsFrames) {
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				frames.push(parsed as Record<string, unknown>);
			}
		} catch {
			// Non-JSON frames are not protocol messages.
		}
	}
	return frames;
}

function envelopeFrames(
	capture: CapturedTraffic,
): Array<Record<string, unknown>> {
	return parseFrames(capture).filter((frame) => frame.type === "envelope");
}

function wireFor(capture: CapturedTraffic): string {
	return [...capture.wsFrames, ...capture.apiBodies].join("\n");
}

async function expectNoLeak(
	page: Page,
	capture: CapturedTraffic,
	label: string,
	...secrets: string[]
): Promise<string> {
	await page.waitForTimeout(200);
	const wire = wireFor(capture);
	const dom = await page.locator("body").innerText();
	for (const secret of secrets) {
		expect(wire, `${label} wire leaked whisper/thread text`).not.toContain(
			secret,
		);
		expect(dom, `${label} DOM leaked whisper/thread text`).not.toContain(secret);
	}
	return wire;
}

async function messageStyle(
	message: Locator,
): Promise<{ color: string; opacity: string }> {
	return message.evaluate((element) => {
		const style = window.getComputedStyle(element);
		return { color: style.color, opacity: style.opacity };
	});
}

function sqliteFile(dataDir: string): string {
	const files = readdirSync(dataDir).filter((name) =>
		/\.(sqlite|db)$/i.test(name),
	);
	expect(files).toHaveLength(1);
	return join(dataDir, files[0] ?? "");
}

function storedEventPayloads(dataDir: string): string[] {
	const db = new DatabaseSync(sqliteFile(dataDir));
	try {
		const rows = db
			.prepare("SELECT payload_json FROM events ORDER BY seq")
			.all() as unknown as Array<{ payload_json: unknown }>;
		return rows.map((row) => String(row.payload_json));
	} finally {
		db.close();
	}
}

async function joinWithClock(
	browser: Browser,
	host: RunningHost,
	role: "player" | "spectator" | "storyteller",
	name: string,
	seatNumber?: number,
): Promise<{
	context: BrowserContext;
	page: Page;
	capture: CapturedTraffic;
}> {
	const context = await browser.newContext({ viewport: DESKTOP });
	const page = await context.newPage();
	await page.clock.install({ time: new Date() });
	const capture = attachCapture(page);
	await page.goto(role === "storyteller" ? host.hostUrl : host.joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page
		.getByRole("button", {
			name:
				role === "storyteller"
					? /join as storyteller/i
					: /join without microphone/i,
		})
		.click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
	if (role === "player" && seatNumber !== undefined) {
		const seat = seatLocator(page, seatNumber);
		await seat.getByTestId("seat-tile").click();
		await expect(seat).toHaveAttribute("data-occupied", "true");
	}
	await expect(page.getByTestId("board")).toBeVisible();
	return { context, page, capture };
}

async function openPhoneText(page: Page): Promise<void> {
	await page
		.getByTestId("bottom-tabs")
		.locator('[data-tab="Text"]')
		.click();
	await expect(textPanel(page)).toBeVisible();
}

test.describe("M1f.4 text", () => {
	test("no role is delivered or shown a Table tab and Public is the default", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			const roles = [
				{ role: "player", participant: ines, tabs: ["Public", "Rae"] },
				{
					role: "storyteller",
					participant: rae,
					tabs: ["Public", "Whispers", "Spectators"],
				},
				{
					role: "spectator",
					participant: sora,
					tabs: ["Public", "Whispers", "Spectators"],
				},
			] as const;

			for (const { role, participant, tabs } of roles) {
				await expect
					.poll(
						() =>
							JSON.stringify(
								deliveredTextTabs(participant.capture).at(-1) ?? null,
							),
						`${role} receives its text view`,
					)
					.toBe(JSON.stringify([...tabs]));
				const delivered = deliveredTextTabs(participant.capture);
				expect(delivered.at(-1), `${role} delivered tabs`).toEqual([...tabs]);
				for (const deliveredTabs of delivered) {
					expect(
						deliveredTabs,
						`${role} delivered no Table tab`,
					).not.toContain("Table");
				}
				expect(await tabNames(participant.page), `${role} tabs`).toEqual([
					...tabs,
				]);
				await expect(
					textTab(participant.page, "Table"),
					`${role} shows no Table tab`,
				).toHaveCount(0);
				await expect(
					textPanel(participant.page).locator(
						'[data-testid="text-tab"][data-current="true"]',
					),
					`${role} defaults to Public`,
				).toHaveAttribute("data-tab", "Public");
			}

			for (const participant of [ines, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("Enter shows the whisper envelope only on adjacent seats' tiles", async ({
		browser,
	}) => {
		test.setTimeout(45_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			await joinApiPlayer(host, "Teo", 2);
			await joinApiPlayer(host, "Juno", 3);
			await joinApiPlayer(host, "Bram", 4);
			await joinApiPlayer(host, "Odile", 6);
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			await expect(textPanel(ines.page)).toHaveCount(1);
			expect(await tabNames(ines.page)).toEqual([
				"Public",
				"Teo",
				"Odile",
			]);

			await seatLocator(ines.page, 2).getByTestId("seat-tile").hover();
			await expect(ines.page.getByTestId("chat-bubble")).toHaveCount(0);
			await expect(ines.page.getByTestId("whisper-envelope")).toHaveCount(0);

			await ines.page.keyboard.press("Enter");
			await expect(ines.page.getByTestId("chat-bubble")).toHaveCount(4);
			await expect(ines.page.getByTestId("whisper-envelope")).toHaveCount(2);
			for (const seatNumber of [2, 6]) {
				await expect(
					seatLocator(ines.page, seatNumber).getByTestId("whisper-envelope"),
					`adjacent seat ${seatNumber} shows envelope`,
				).toBeVisible();
			}
			for (const seatNumber of [1, 3, 4, 5]) {
				await expect(
					seatLocator(ines.page, seatNumber).getByTestId("whisper-envelope"),
					`seat ${seatNumber} shows no envelope`,
				).toHaveCount(0);
			}
			expect(ines.capture.errors).toEqual([]);
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a non-recipient player never receives whisper text, gets only an envelope sized by length, and the storyteller and spectators read the stream", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const juno = await joinPlayer(browser, host, "Juno", 3);
			contexts.push(juno.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			expect(await tabNames(ines.page)).toEqual(["Public", "Teo", "Rae"]);
			expect(await tabNames(rae.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			const whisperText = "zebra-whisper-secret-4821";
			await ines.page.keyboard.press("Enter");
			const envelope = seatLocator(ines.page, 2).getByTestId(
				"whisper-envelope",
			);
			await expect(envelope).toBeVisible();
			await envelope.click();
			await expect(composerFor(ines.page, "Teo")).toBeVisible();
			await expect(ines.page.getByTestId("text-input")).toBeFocused();
			await sendText(ines.page, whisperText);
			await expect(textMessage(ines.page, whisperText)).toBeVisible();

			const teoInesTab = textTab(teo.page, "Ines");
			await expect(teoInesTab).toBeVisible();
			await expect(teoInesTab).toHaveAttribute("data-unread", "1");
			await selectTextTab(teo.page, "Ines");
			await expect(textMessage(teo.page, whisperText)).toBeVisible();
			const unreadAfter = Number(
				(await teoInesTab.getAttribute("data-unread")) ?? "0",
			);
			expect(unreadAfter).toBe(0);

			const replyText = "zebra-reply-secret-7712";
			await sendText(teo.page, replyText);
			await expect(textMessage(ines.page, replyText)).toBeVisible();

			// Non-recipient players get no whisper text anywhere.
			const junoWire = await expectNoLeak(
				juno.page,
				juno.capture,
				"Juno",
				whisperText,
				replyText,
			);
			expect(junoWire).not.toContain(replyText);

			// A spectator reads every whisper in the read-only Whispers stream.
			await selectTextTab(sora.page, "Whispers");
			const soraWhisper = textMessage(sora.page, whisperText);
			await expect(soraWhisper).toBeVisible();
			await expect(soraWhisper).toContainText("Ines");
			await expect(soraWhisper).toContainText("Teo");
			const soraReply = textMessage(sora.page, replyText);
			await expect(soraReply).toBeVisible();
			await expect(soraReply).toContainText("Teo");
			await expect(soraReply).toContainText("Ines");
			await expect(sora.page.getByTestId("text-input")).toHaveCount(0);
			await expect(sora.page.getByTestId("text-send")).toHaveCount(0);

			// Everyone outside the recipient gets an envelope carrying only a size.
			for (const [label, page, capture] of [
				["Juno", juno.page, juno.capture],
				["Sora", sora.page, sora.capture],
			] as const) {
				await expect
					.poll(() => envelopeFrames(capture).length, {
						message: `${label} receives an envelope event`,
					})
					.toBeGreaterThan(0);
				const sizes = envelopeFrames(capture).map((frame) => frame.size);
				expect(sizes, `${label} envelope sizes`).toContain(whisperText.length);
				expect(sizes, `${label} reply envelope sizes`).toContain(
					replyText.length,
				);
				for (const frame of envelopeFrames(capture)) {
					expect(typeof frame.size, `${label} envelope size type`).toBe(
						"number",
					);
					expect(frame, `${label} envelope has no text field`).not.toHaveProperty(
						"text",
					);
					const serialized = JSON.stringify(frame);
					expect(serialized).not.toContain(whisperText);
					expect(serialized).not.toContain(replyText);
				}
				const dom = await page.locator("body").innerText();
				if (label === "Juno") {
					expect(dom, `${label} DOM`).not.toContain(whisperText);
					expect(dom, `${label} DOM`).not.toContain(replyText);
				} else {
					expect(dom, `${label} DOM`).toContain(whisperText);
					expect(dom, `${label} DOM`).toContain(replyText);
				}
			}

			// The storyteller reads every whisper in the unified stream.
			await selectTextTab(rae.page, "Whispers");
			const streamItem = textMessage(rae.page, whisperText);
			await expect(streamItem).toBeVisible();
			await expect(streamItem).toContainText("Teo");
			await expect(streamItem).toContainText("Ines");
			await expect(streamItem).toContainText(whisperText);
			await expect(streamItem.getByTestId("text-message-time")).toBeVisible();

			for (const participant of [ines, teo, juno, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("a player has one thread per storyteller, every storyteller reads every player thread, and no other player sees it", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);
			const quinn = await joinStoryteller(browser, host, "Quinn");
			contexts.push(quinn.context);

			expect(await tabNames(ines.page)).toEqual([
				"Public",
				"Teo",
				"Rae",
				"Quinn",
			]);
			expect(await tabNames(teo.page)).toEqual([
				"Public",
				"Ines",
				"Rae",
				"Quinn",
			]);
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			const mark = {
				teo: teo.capture.wsFrames.length,
				sora: sora.capture.wsFrames.length,
			};
			const raeThread = "thread-rae-secret-aaa";
			const inesReply = "thread-ines-reply-bbb";
			const quinnThread = "thread-quinn-secret-ccc";

			await openThreadFromSeatMenu(rae.page, 1, "Ines", raeThread);
			const inesRaeTab = textTab(ines.page, "Rae");
			await expect(inesRaeTab).toBeVisible();
			await expect(inesRaeTab).toHaveAttribute("data-unread", "1");
			await selectTextTab(ines.page, "Rae");
			await expect(textMessage(ines.page, raeThread)).toBeVisible();
			await sendText(ines.page, inesReply);
			await expect(textMessage(rae.page, inesReply)).toBeVisible();

			await openThreadFromSeatMenu(quinn.page, 1, "Ines", quinnThread);
			const inesQuinnTab = textTab(ines.page, "Quinn");
			await expect(inesQuinnTab).toBeVisible();
			await selectTextTab(ines.page, "Quinn");
			await expect(textMessage(ines.page, quinnThread)).toBeVisible();
			await expect(
				textPanel(ines.page)
					.getByTestId("text-message")
					.filter({ hasText: raeThread }),
			).toHaveCount(0);
			await selectTextTab(ines.page, "Rae");
			await expect(textMessage(ines.page, raeThread)).toBeVisible();
			await expect(textMessage(ines.page, inesReply)).toBeVisible();
			await expect(
				textPanel(ines.page)
					.getByTestId("text-message")
					.filter({ hasText: quinnThread }),
			).toHaveCount(0);

			// Every storyteller reads every player thread.
			for (const storyteller of [rae, quinn]) {
				await expect(textMessage(storyteller.page, raeThread)).toBeVisible();
				await expect(textMessage(storyteller.page, inesReply)).toBeVisible();
				await expect(textMessage(storyteller.page, quinnThread)).toBeVisible();
			}

			// Other players receive no thread text, tab or envelope.
			// Spectators read every storyteller thread in the read-only Whispers
			// stream, with sender and recipient, but get no thread tab.
			await teo.page.waitForTimeout(200);
			expect(await tabNames(teo.page)).toEqual([
				"Public",
				"Ines",
				"Rae",
				"Quinn",
			]);
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);
			await expectNoLeak(
				teo.page,
				teo.capture,
				"Teo",
				raeThread,
				inesReply,
				quinnThread,
			);
			await selectTextTab(sora.page, "Whispers");
			for (const [secret, sender, recipient] of [
				[raeThread, "Rae", "Ines"],
				[inesReply, "Ines", "Rae"],
				[quinnThread, "Quinn", "Ines"],
			] as const) {
				const row = textMessage(sora.page, secret);
				await expect(row, `spectator Whispers row ${secret}`).toBeVisible();
				await expect(row).toContainText(sender);
				await expect(row).toContainText(recipient);
			}
			const soraWire = wireFor(sora.capture);
			for (const secret of [raeThread, inesReply, quinnThread]) {
				expect(soraWire, "spectator wire includes Whispers text").toContain(
					secret,
				);
			}
			for (const [label, capture, from] of [
				["Teo", teo.capture, mark.teo],
				["Sora", sora.capture, mark.sora],
			] as const) {
				const newFrames = capture.wsFrames.slice(from);
				const envelopes = newFrames
					.map((raw) => {
						try {
							return JSON.parse(raw) as Record<string, unknown>;
						} catch {
							return null;
						}
					})
					.filter((frame) => frame?.type === "envelope");
				expect(envelopes, `${label} receives no envelope for a thread`).toEqual(
					[],
				);
			}

			for (const participant of [ines, teo, sora, rae, quinn]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("leak check: a player's thread with a storyteller appears in spectators' Whispers stream and never reaches another player", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			const toRae = "player-to-storyteller-leak-611";
			const reply = "storyteller-to-player-leak-612";

			await selectTextTab(ines.page, "Rae");
			await sendText(ines.page, toRae);
			await expect(textTab(rae.page, "Ines")).toBeVisible();
			await selectTextTab(rae.page, "Ines");
			await expect(textMessage(rae.page, toRae)).toBeVisible();
			await sendText(rae.page, reply);
			await selectTextTab(ines.page, "Rae");
			await expect(textMessage(ines.page, reply)).toBeVisible();

			await selectTextTab(sora.page, "Whispers");
			const toRaeRow = textMessage(sora.page, toRae);
			await expect(toRaeRow).toBeVisible();
			await expect(toRaeRow).toContainText("Ines");
			await expect(toRaeRow).toContainText("Rae");
			const replyRow = textMessage(sora.page, reply);
			await expect(replyRow).toBeVisible();
			await expect(replyRow).toContainText("Rae");
			await expect(replyRow).toContainText("Ines");
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			await expectNoLeak(teo.page, teo.capture, "Teo", toRae, reply);
			expect(await tabNames(teo.page)).toEqual(["Public", "Ines", "Rae"]);
			await expect(textMessage(teo.page, toRae)).toHaveCount(0);

			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("the Spectators tab is never delivered to seated players and spectator Public is read-only", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			expect(await tabNames(ines.page)).toEqual(["Public", "Teo", "Rae"]);
			expect(await tabNames(teo.page)).toEqual(["Public", "Ines", "Rae"]);
			expect(await tabNames(rae.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);
			expect(await tabNames(sora.page)).toEqual([
				"Public",
				"Whispers",
				"Spectators",
			]);

			const seatedMarks = new Map([
				[
					"Ines",
					{
						frames: ines.capture.wsFrames.length,
						api: ines.capture.apiBodies.length,
					},
				],
				[
					"Teo",
					{
						frames: teo.capture.wsFrames.length,
						api: teo.capture.apiBodies.length,
					},
				],
			]);

			const spectatorText = "spectators-only-secret-5519";
			await selectTextTab(sora.page, "Spectators");
			await sendText(sora.page, spectatorText);
			await expect(textMessage(sora.page, spectatorText)).toBeVisible();
			await selectTextTab(rae.page, "Spectators");
			await expect(textMessage(rae.page, spectatorText)).toBeVisible();

			for (const [label, page, capture] of [
				["Ines", ines.page, ines.capture],
				["Teo", teo.page, teo.capture],
			] as const) {
				await expect(textTab(page, "Spectators")).toHaveCount(0);
				await expectNoLeak(page, capture, label, spectatorText);
				const mark = seatedMarks.get(label);
				if (!mark) throw new Error(`missing seated mark for ${label}`);
				const seatedWire = [
					...capture.wsFrames.slice(mark.frames),
					...capture.apiBodies.slice(mark.api),
				].join("\n");
				expect(
					seatedWire,
					`${label} seated wire has no Spectators tab`,
				).not.toContain("Spectators");
			}

			// Public chat reaches every role; spectators can read but not write.
			const publicText = "public-hello-secret-8890";
			await selectTextTab(ines.page, "Public");
			await sendText(ines.page, publicText);
			await expect(textMessage(ines.page, publicText)).toBeVisible();
			await selectTextTab(teo.page, "Public");
			await expect(textMessage(teo.page, publicText)).toBeVisible();
			await selectTextTab(rae.page, "Public");
			await expect(textMessage(rae.page, publicText)).toBeVisible();
			await selectTextTab(sora.page, "Public");
			await expect(textMessage(sora.page, publicText)).toBeVisible();
			await expect(sora.page.getByTestId("text-input")).toHaveCount(0);
			await expect(sora.page.getByTestId("text-send")).toHaveCount(0);
			await selectTextTab(sora.page, "Whispers");
			await expect(sora.page.getByTestId("text-input")).toHaveCount(0);
			await expect(sora.page.getByTestId("text-send")).toHaveCount(0);
			await selectTextTab(sora.page, "Spectators");
			await expect(sora.page.getByTestId("text-input")).toBeVisible();

			for (const [label, page, capture] of [
				["Ines", ines.page, ines.capture],
				["Teo", teo.page, teo.capture],
			] as const) {
				await expectNoLeak(page, capture, label, spectatorText);
			}

			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("every text composer stops at 300 characters and shows the count as the limit nears", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			// Start a thread so the storyteller has an Ines thread tab.
			await selectTextTab(ines.page, "Rae");
			await expect(composerFor(ines.page, "Rae")).toBeVisible();
			await sendText(ines.page, "hello");
			await expect(textTab(rae.page, "Ines")).toBeVisible();

			const exact = "a".repeat(300);
			const expectLimitedComposer = async (
				page: Page,
				tab: string,
				label: string,
			) => {
				await selectTextTab(page, tab);
				const composer = page.getByTestId("whisper-composer");
				await expect(composer, label).toBeVisible();
				const input = composer.getByTestId("text-input");
				await expect(input, label).toHaveAttribute("maxlength", "300");
				const counter = composer.getByTestId("text-character-count");
				await expect(counter, label).toBeHidden();
				await input.fill("a".repeat(249));
				await expect(counter, label).toBeHidden();
				await input.fill("a".repeat(250));
				await expect(counter, label).toBeVisible();
				await expect(counter).toHaveText("250/300");
				await input.fill(exact);
				await expect(counter).toHaveText("300/300");
				await input.press("b");
				await expect(input).toHaveValue(exact);
				await expect(counter).toHaveText("300/300");
				await input.fill("");
			};

			for (const tab of ["Public", "Teo", "Rae"]) {
				await expectLimitedComposer(ines.page, tab, `player ${tab}`);
			}
			await selectTextTab(sora.page, "Public");
			await expect(sora.page.getByTestId("text-input")).toHaveCount(0);
			await selectTextTab(sora.page, "Whispers");
			await expect(sora.page.getByTestId("text-input")).toHaveCount(0);
			await expectLimitedComposer(sora.page, "Spectators", "spectator Spectators");
			for (const tab of ["Public", "Spectators", "Ines"]) {
				await expectLimitedComposer(rae.page, tab, `storyteller ${tab}`);
			}

			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("every message on players' and spectators' screens turns grey after 30 seconds and disappears after 1 minute, while storyteller screens keep every message", async ({
		browser,
	}) => {
		test.setTimeout(90_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinWithClock(browser, host, "player", "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinWithClock(browser, host, "spectator", "Sora");
			contexts.push(sora.context);
			const rae = await joinWithClock(browser, host, "storyteller", "Rae");
			contexts.push(rae.context);

			const whisperText = "whisper-fade-zeta-451";
			const threadText = "thread-fade-omega-452";
			const playerPublicText = "public-player-fade-453";
			const storytellerPublicText = "public-storyteller-fade-454";
			const spectatorText = "spectators-fade-455";

			await whisperFromEnter(teo.page, 1, whisperText);
			await openThreadFromSeatMenu(rae.page, 1, "Ines", threadText);
			await selectTextTab(ines.page, "Public");
			await sendText(ines.page, playerPublicText);
			await selectTextTab(rae.page, "Public");
			await sendText(rae.page, storytellerPublicText);
			await selectTextTab(sora.page, "Spectators");
			await sendText(sora.page, spectatorText);

			const freshStyles = new Map<Locator, { color: string; opacity: string }>();
			const rememberFresh = async (locator: Locator, label: string) => {
				await expect(locator, label).toBeVisible();
				await expect(locator, label).not.toHaveAttribute("data-faded", "true");
				freshStyles.set(locator, await messageStyle(locator));
			};

			await selectTextTab(ines.page, "Teo");
			const inesWhisper = textMessage(ines.page, whisperText);
			await rememberFresh(inesWhisper, "player whisper");
			await selectTextTab(ines.page, "Rae");
			const inesThread = textMessage(ines.page, threadText);
			await rememberFresh(inesThread, "player thread");
			await selectTextTab(ines.page, "Public");
			const inesPublic = textMessage(ines.page, playerPublicText);
			await rememberFresh(inesPublic, "player public");

			await selectTextTab(sora.page, "Public");
			const soraPublic = textMessage(sora.page, storytellerPublicText);
			await rememberFresh(soraPublic, "spectator public");
			await selectTextTab(sora.page, "Spectators");
			const soraSpectators = textMessage(sora.page, spectatorText);
			await rememberFresh(soraSpectators, "spectator chat");

			await selectTextTab(rae.page, "Public");
			const raePublic = textMessage(rae.page, storytellerPublicText);
			await expect(raePublic).toBeVisible();
			await selectTextTab(rae.page, "Whispers");
			const raeWhisper = textMessage(rae.page, whisperText);
			await expect(raeWhisper).toBeVisible();
			await selectTextTab(rae.page, "Ines");
			const raeThread = textMessage(rae.page, threadText);
			await expect(raeThread).toBeVisible();

			for (const page of [ines.page, sora.page, rae.page]) {
				await page.clock.fastForward(32_000);
			}

			const expectFaded = async (locator: Locator, label: string) => {
				await expect(locator, label).toHaveAttribute("data-faded", "true");
				const faded = await messageStyle(locator);
				const fresh = freshStyles.get(locator);
				expect(
					faded.color !== fresh?.color ||
						Number(faded.opacity) < Number(fresh?.opacity),
					`${label} looks gray`,
				).toBe(true);
			};

			await selectTextTab(ines.page, "Teo");
			await expectFaded(inesWhisper, "player whisper");
			await selectTextTab(ines.page, "Rae");
			await expectFaded(inesThread, "player thread");
			await selectTextTab(ines.page, "Public");
			await expectFaded(inesPublic, "player public");

			await selectTextTab(sora.page, "Public");
			await expectFaded(soraPublic, "spectator public");
			await selectTextTab(sora.page, "Spectators");
			await expectFaded(soraSpectators, "spectator chat");

			await selectTextTab(rae.page, "Public");
			await expect(raePublic).toBeVisible();
			expect(await raePublic.getAttribute("data-faded")).not.toBe("true");
			await selectTextTab(rae.page, "Whispers");
			await expect(raeWhisper).toBeVisible();
			expect(await raeWhisper.getAttribute("data-faded")).not.toBe("true");
			await selectTextTab(rae.page, "Ines");
			await expect(raeThread).toBeVisible();
			expect(await raeThread.getAttribute("data-faded")).not.toBe("true");

			for (const page of [ines.page, sora.page, rae.page]) {
				await page.clock.fastForward(35_000);
			}

			await selectTextTab(ines.page, "Teo");
			await expect(textMessage(ines.page, whisperText)).toHaveCount(0);
			await selectTextTab(ines.page, "Rae");
			await expect(textMessage(ines.page, threadText)).toHaveCount(0);
			await selectTextTab(ines.page, "Public");
			await expect(textMessage(ines.page, playerPublicText)).toHaveCount(0);

			await selectTextTab(sora.page, "Public");
			await expect(textMessage(sora.page, storytellerPublicText)).toHaveCount(0);
			await selectTextTab(sora.page, "Spectators");
			await expect(textMessage(sora.page, spectatorText)).toHaveCount(0);

			await selectTextTab(rae.page, "Public");
			await expect(raePublic).toBeVisible();
			await selectTextTab(rae.page, "Whispers");
			await expect(raeWhisper).toBeVisible();
			await selectTextTab(rae.page, "Ines");
			await expect(raeThread).toBeVisible();

			for (const participant of [ines, teo, sora, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("storyteller threads and the whisper stream persist in the game log and after a storyteller reload", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const dataDir = mkdtempSync(join(tmpdir(), "clockingham-text-"));
		const host = await startHost({
			name: "Thornfield",
			seats: 6,
			extraArgs: ["--data-dir", dataDir],
		});
		const contexts: BrowserContext[] = [];
		try {
			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const rae = await joinStoryteller(browser, host, "Rae");
			contexts.push(rae.context);

			const whisperText = "persist-whisper-signal-901";
			const threadText = "persist-thread-signal-902";
			const replyText = "persist-reply-signal-903";

			await whisperFromEnter(teo.page, 1, whisperText);
			await openThreadFromSeatMenu(rae.page, 1, "Ines", threadText);
			await selectTextTab(ines.page, "Rae");
			await sendText(ines.page, replyText);
			await expect(textMessage(rae.page, replyText)).toBeVisible();

			await selectTextTab(rae.page, "Whispers");
			const streamItem = textMessage(rae.page, whisperText);
			await expect(streamItem).toBeVisible();
			await expect(streamItem).toContainText("Teo");
			await expect(streamItem).toContainText("Ines");
			await selectTextTab(rae.page, "Ines");
			await expect(textMessage(rae.page, threadText)).toBeVisible();
			await expect(textMessage(rae.page, replyText)).toBeVisible();

			await rae.page.reload();
			await expect(rae.page.getByTestId("board")).toBeVisible();
			await selectTextTab(rae.page, "Whispers");
			await expect(textMessage(rae.page, whisperText)).toBeVisible();
			await selectTextTab(rae.page, "Ines");
			await expect(textMessage(rae.page, threadText)).toBeVisible();
			await expect(textMessage(rae.page, replyText)).toBeVisible();

			const payloads = storedEventPayloads(dataDir);
			expect(
				payloads.some((payload) => payload.includes(whisperText)),
				"whisper stored in game log",
			).toBe(true);
			expect(
				payloads.some((payload) => payload.includes(threadText)),
				"storyteller thread stored in game log",
			).toBe(true);
			expect(
				payloads.some((payload) => payload.includes(replyText)),
				"player reply stored in game log",
			).toBe(true);

			for (const participant of [ines, teo, rae]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});

	for (const variant of variants) {
		test(`main screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 6 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Juno", 3);
				await joinApiPlayer(host, "Bram", 4);
				const ines = await joinPlayer(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				contexts.push(ines.context);
				const teo = await joinPlayer(browser, host, "Teo", 2);
				contexts.push(teo.context);
				const odile = await joinPlayer(browser, host, "Odile", 6);
				contexts.push(odile.context);
				const rae = await joinStoryteller(browser, host, "Rae");
				contexts.push(rae.context);

				await selectTextTab(teo.page, "Public");
				await sendText(teo.page, "I think the Friar is lying");
				await whisperFromEnter(teo.page, 1, "nominating after Ines");
				await whisperFromEnter(odile.page, 1, "agreed, watch his vote");
				await openThreadFromSeatMenu(
					rae.page,
					1,
					"Ines",
					"wake up for your ability tonight",
				);
				await selectTextTab(rae.page, "Public");
				await sendText(rae.page, "nominations open soon");

				if (variant.name === "phone") {
					await ines.page.mouse.move(1, 1);
					await ines.page.evaluate(() => document.fonts.ready);
					await expect(ines.page).toHaveScreenshot(
						`main-${variant.name}.png`,
						{
							animations: "disabled",
							maxDiffPixels: 20,
						},
					);
				} else {
					await selectTextTab(ines.page, "Public");
					await textPanel(ines.page).scrollIntoViewIfNeeded();
					await ines.page.mouse.move(1, 1);
					await ines.page.evaluate(() => document.fonts.ready);
					await ines.page.addStyleTag({ content: STABLE_TIMESTAMP_STYLE });
					await expect(ines.page).toHaveScreenshot(
						`main-${variant.name}.png`,
						{
							animations: "disabled",
							maxDiffPixels: 20,
							mask: [ines.page.locator('[data-testid="text-message-time"]')],
						},
					);
				}
				expect(ines.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`inbox screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 6 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Ash", 2);
				const kit = await joinPlayer(browser, host, "Kit", 1);
				contexts.push(kit.context);
				const rae = await joinStoryteller(
					browser,
					host,
					"Rae",
					variant.viewport,
				);
				contexts.push(rae.context);

				await openThreadFromSeatMenu(
					rae.page,
					1,
					"Kit",
					"wake up for your ability tonight",
				);
				await selectTextTab(kit.page, "Rae");
				await sendText(kit.page, "is my info from tonight right?");
				if (variant.name === "phone") {
					await rae.page
						.getByTestId("bottom-tabs")
						.locator('[data-tab="Board"]')
						.click();
				}
				await openThreadFromSeatMenu(rae.page, 2, "Ash", "good morning");
				await selectTextTab(rae.page, "Kit");
				if (variant.name === "phone") await openPhoneText(rae.page);
				await selectTextTab(rae.page, "Kit");
				if (variant.name === "desktop") {
					await textPanel(rae.page).scrollIntoViewIfNeeded();
				}
				await rae.page.mouse.move(1, 1);
				await rae.page.evaluate(() => document.fonts.ready);
				await rae.page.addStyleTag({ content: STABLE_TIMESTAMP_STYLE });
				await expect(rae.page).toHaveScreenshot(
					`inbox-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [rae.page.locator('[data-testid="text-message-time"]')],
					},
				);
				expect(rae.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`whispers screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 6 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Bram", 2);
				await joinApiPlayer(host, "Sol", 4);
				await joinApiPlayer(host, "Ines", 6);
				const odile = await joinPlayer(browser, host, "Odile", 1);
				contexts.push(odile.context);
				const kit = await joinPlayer(browser, host, "Kit", 3);
				contexts.push(kit.context);
				const priya = await joinPlayer(browser, host, "Priya", 5);
				contexts.push(priya.context);
				const rae = await joinStoryteller(
					browser,
					host,
					"Rae",
					variant.viewport,
				);
				contexts.push(rae.context);

				await whisperFromEnter(
					odile.page,
					2,
					"i'm the Friar. who do you want protected tonight?",
				);
				await whisperFromEnter(kit.page, 4, "sus");
				await whisperFromEnter(
					priya.page,
					6,
					"honestly I think Ines is lying about the Cook claim, watch her vote",
				);
				if (variant.name === "phone") await openPhoneText(rae.page);
				await selectTextTab(rae.page, "Whispers");
				if (variant.name === "desktop") {
					await textPanel(rae.page).scrollIntoViewIfNeeded();
				}
				await rae.page.mouse.move(1, 1);
				await rae.page.evaluate(() => document.fonts.ready);
				await rae.page.addStyleTag({ content: STABLE_TIMESTAMP_STYLE });
				await expect(rae.page).toHaveScreenshot(
					`whispers-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [rae.page.locator('[data-testid="text-message-time"]')],
					},
				);
				expect(rae.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});

		test(`phone-text screen at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 6 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiPlayer(host, "Teo", 2);
				await joinApiPlayer(host, "Kit", 3);
				const ines = await joinPlayer(
					browser,
					host,
					"Ines",
					1,
					variant.viewport,
				);
				contexts.push(ines.context);
				const odile = await joinPlayer(browser, host, "Odile", 6);
				contexts.push(odile.context);

				await whisperFromEnter(odile.page, 1, "i think Teo is lying");
				if (variant.name === "phone") await openPhoneText(ines.page);
				await selectTextTab(ines.page, "Odile");
				await sendText(ines.page, "agreed, watch his vote");
				await whisperFromEnter(odile.page, 1, "nominating after Ines");
				if (variant.name === "phone") await openPhoneText(ines.page);
				await selectTextTab(ines.page, "Odile");
				if (variant.name === "desktop") {
					await textPanel(ines.page).scrollIntoViewIfNeeded();
				}
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await ines.page.addStyleTag({ content: STABLE_TIMESTAMP_STYLE });
				await expect(ines.page).toHaveScreenshot(
					`phone-text-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
						mask: [ines.page.locator('[data-testid="text-message-time"]')],
					},
				);
				expect(ines.capture.errors).toEqual([]);
			} finally {
				for (const context of contexts) await context.close();
				await host.stop();
			}
		});
	}
});
