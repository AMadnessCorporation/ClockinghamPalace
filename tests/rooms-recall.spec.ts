import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	DESKTOP,
	expectInSquare,
	joinPlayer,
	joinSpectator,
	joinStoryteller,
	PHONE,
	startConversation,
} from "./helpers/conversations.js";
import { type RunningHost, startHost } from "./helpers/host.js";
import { launchArgs } from "./helpers/launch.js";
import { seatLocator } from "./helpers/ui.js";

test.use({
	launchOptions: {
		args: [
			...launchArgs,
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	},
});

function roomRow(page: Page, room: string): Locator {
	return page.locator(`[data-action="room-${room}"]`);
}

async function expectInRoom(page: Page, room: string, name: string) {
	await expect(roomRow(page, room)).toContainText(name);
}

function tileStyles(page: Page, seatNumber: number): Locator {
	return seatLocator(page, seatNumber).getByTestId("seat-tile");
}

async function expectDimmed(page: Page, seatNumber: number) {
	const tile = tileStyles(page, seatNumber);
	await expect(tile, `seat ${seatNumber} data-dimmed`).toHaveAttribute(
		"data-dimmed",
		"true",
	);
	await expect
		.poll(
			() =>
				tile.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return (
						/dim/i.test(element.getAttribute("class") ?? "") ||
						Number(style.opacity) < 1 ||
						style.filter !== "none"
					);
				}),
			`seat ${seatNumber} should look dimmed`,
		)
		.toBe(true);
}

async function expectNotDimmed(page: Page, seatNumber: number) {
	const tile = tileStyles(page, seatNumber);
	await expect(tile, `seat ${seatNumber} data-dimmed`).not.toHaveAttribute(
		"data-dimmed",
		/.+/,
	);
	await expect(tile, `seat ${seatNumber} class`).not.toHaveClass(/dim/i);
	await expect(tile, `seat ${seatNumber} opacity`).toHaveCSS("opacity", "1");
	await expect(tile, `seat ${seatNumber} filter`).toHaveCSS("filter", "none");
}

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

async function joinApiStoryteller(
	host: RunningHost,
	name = "Rae",
): Promise<string> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name,
				role: "storyteller",
				hostToken: host.hostToken,
			}),
		},
	);
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

test.describe("M1f.2 rooms and recall", () => {
	test("pack rooms are listed, entered, left and switched with no request, and stay open", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const contexts: BrowserContext[] = [];
		try {
			const tableRes = await fetch(`${host.url}/api/table`);
			expect(tableRes.status).toBe(200);
			const publicState = (await tableRes.json()) as {
				rooms?: string[];
			};
			expect(publicState.rooms).toEqual([
				"Tavern",
				"Orchard",
				"Mill",
				"Chapel",
			]);

			const ines = await joinPlayer(browser, host, "Ines", 1);
			contexts.push(ines.context);
			const teo = await joinPlayer(browser, host, "Teo", 2);
			contexts.push(teo.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);

			const actionNames = await ines.page
				.locator('[data-action^="room-"]')
				.evaluateAll((elements) =>
					elements.map((element) => element.getAttribute("data-action")),
				);
			expect(actionNames).toEqual([
				"room-Tavern",
				"room-Orchard",
				"room-Mill",
				"room-Chapel",
			]);
			for (const room of ["Tavern", "Orchard", "Mill", "Chapel"]) {
				await expect(roomRow(ines.page, room)).toBeVisible();
				await expect(roomRow(ines.page, room)).toContainText("empty");
			}

			// Clicking a room enters it with no request or conversation.
			await roomRow(ines.page, "Tavern").click();
			await expectInRoom(ines.page, "Tavern", "Ines");
			await expect(roomRow(ines.page, "square")).toContainText(/town square/i);
			await expect(ines.page.getByTestId("request-card")).toHaveCount(0);
			await expect(ines.page.getByTestId("conversation-row")).toHaveCount(0);
			await expect(teo.page.getByTestId("request-card")).toHaveCount(0);
			await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);

			// Everyone sees who is in a room, and room tiles dim.
			await expect(roomRow(teo.page, "Tavern")).toContainText("Ines");
			await expectDimmed(teo.page, 1);
			await expectNotDimmed(teo.page, 2);
			await roomRow(teo.page, "Tavern").click();
			await expectInRoom(teo.page, "Tavern", "Teo");
			for (const page of [ines.page, teo.page]) {
				await expect(roomRow(page, "Tavern")).toContainText("Ines");
				await expect(roomRow(page, "Tavern")).toContainText("Teo");
				await expect(page.getByTestId("request-card")).toHaveCount(0);
			}

			// A spectator listens invisibly and is never listed.
			await roomRow(sora.page, "Tavern").click();
			await expect(sora.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(sora.page.getByTestId("board")).not.toContainText("Sora");
			await expect(sora.page.getByTestId("voice-panel")).not.toContainText(
				"Sora",
			);
			for (const page of [ines.page, teo.page]) {
				await expect(roomRow(page, "Tavern")).not.toContainText("Sora");
				await expect(page.getByTestId("voice-panel")).not.toContainText(
					"Sora",
				);
			}

			// Switching rooms leaves the old room open with its other member.
			await roomRow(ines.page, "Orchard").click();
			await expectInRoom(ines.page, "Orchard", "Ines");
			await expect(roomRow(ines.page, "Tavern")).not.toContainText("Ines");
			await expect(roomRow(ines.page, "Tavern")).toContainText("Teo");
			await expect(roomRow(teo.page, "Orchard")).toContainText("Ines");
			await expect(roomRow(teo.page, "Tavern")).toContainText("Teo");
			await expect(roomRow(teo.page, "Tavern")).not.toContainText("Ines");
			await expectDimmed(teo.page, 1);

			// Teo leaves to the square; Ines stays in Orchard, Tavern stays open.
			await roomRow(teo.page, "square").click();
			await expectInSquare(teo.page);
			await expect(roomRow(teo.page, "Tavern")).toBeVisible();
			await expect(roomRow(teo.page, "Tavern")).not.toContainText("Teo");
			await expect(roomRow(teo.page, "Orchard")).toContainText("Ines");
			await expectNotDimmed(teo.page, 2);
			await expectDimmed(teo.page, 1);
			await expectInRoom(ines.page, "Orchard", "Ines");
			await expect(roomRow(ines.page, "Tavern")).not.toContainText("Teo");

			// T returns to the square from a room through the shared keymap.
			await ines.page.keyboard.press("t");
			await expectInSquare(ines.page);
			await expect(roomRow(ines.page, "square")).toHaveCount(0);
			await expect(roomRow(ines.page, "Orchard")).not.toContainText("Ines");
			await expectNotDimmed(teo.page, 1);
			await expectNotDimmed(teo.page, 2);

			for (const participant of [ines, teo, sora]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("clicking a room opens the translucent conversation overlay with its members and a Leave button, with no Add player button", async ({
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
			const bram = await joinPlayer(browser, host, "Bram", 3);
			contexts.push(bram.context);
			const sora = await joinSpectator(browser, host, "Sora");
			contexts.push(sora.context);

			await roomRow(ines.page, "Tavern").click();
			await roomRow(teo.page, "Tavern").click();
			for (const page of [ines.page, teo.page]) {
				const overlay = page.getByTestId("conversation-overlay");
				await expect(overlay).toBeVisible();
				await expect
					.poll(
						() =>
							overlay.evaluate((element) => {
								const style = window.getComputedStyle(element);
								const match = style.backgroundColor.match(/rgba?\(([^)]+)\)/);
								if (!match) return false;
								const parts = (match[1] ?? "").split(",");
								return parts.length > 3 && Number(parts[3]) < 1;
							}),
						{ message: "room overlay should be translucent" },
					)
					.toBe(true);
				const boardBox = await page.getByTestId("board").boundingBox();
				const overlayBox = await overlay.boundingBox();
				expect(boardBox).not.toBeNull();
				expect(overlayBox).not.toBeNull();
				if (boardBox && overlayBox) {
					expect(overlayBox.width).toBeGreaterThan(boardBox.width * 0.6);
					expect(overlayBox.height).toBeGreaterThan(boardBox.height * 0.6);
				}
				await expect(overlay.getByTestId("conversation-member")).toHaveCount(2);
				for (const name of ["Ines", "Teo"]) {
					const square = overlay.locator(
						`[data-testid="conversation-member"][data-name="${name}"]`,
					);
					await expect(square).toBeVisible();
					await expect(square).toContainText(name);
				}
				for (const hidden of [
					"token-official",
					"token-shown",
					"reminder-chip",
					"reminder-count-badge",
					"shroud",
					"reminder-stack",
				]) {
					await expect(overlay.locator(`[data-testid="${hidden}"]`)).toHaveCount(
						0,
					);
				}
				await expect(
					overlay.getByTestId("conversation-add-player"),
				).toHaveCount(0);
				await expect(
					overlay.getByRole("button", { name: /add player/i }),
				).toHaveCount(0);
				const leave = overlay.getByRole("button", { name: /^leave/i });
				await expect(leave).toBeVisible();
				const squares = overlay.getByTestId("conversation-member");
				const count = await squares.count();
				let lowestBottom = 0;
				for (let index = 0; index < count; index += 1) {
					const box = await squares.nth(index).boundingBox();
					if (box) lowestBottom = Math.max(lowestBottom, box.y + box.height);
				}
				const leaveBox = await leave.boundingBox();
				expect(leaveBox).not.toBeNull();
				if (leaveBox) {
					expect(leaveBox.y).toBeGreaterThanOrEqual(lowestBottom - 4);
				}
			}

			// Non-members see no overlay; the room tiles dim and the spectator is not listed.
			await expect(bram.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectDimmed(bram.page, 1);
			await roomRow(sora.page, "Tavern").click();
			await expect(sora.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expect(roomRow(ines.page, "Tavern")).not.toContainText("Sora");

			// Leave sits under the squares and returns to the square while the room stays open.
			await ines.page
				.getByTestId("conversation-overlay")
				.getByRole("button", { name: /^leave/i })
				.click();
			await expect(ines.page.getByTestId("conversation-overlay")).toHaveCount(0);
			await expectInSquare(ines.page);
			await expect(roomRow(ines.page, "Tavern")).not.toContainText("Ines");
			await expect(roomRow(teo.page, "Tavern")).not.toContainText("Ines");
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();

			for (const participant of [ines, teo, bram, sora]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("dusk empties every room", async ({ browser }) => {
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
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);

			await roomRow(ines.page, "Tavern").click();
			await expectInRoom(ines.page, "Tavern", "Ines");
			await roomRow(teo.page, "Orchard").click();
			await expectInRoom(teo.page, "Orchard", "Teo");
			await roomRow(sora.page, "Mill").click();
			await expect(roomRow(ines.page, "Tavern")).toContainText("Ines");
			await expect(roomRow(ines.page, "Orchard")).toContainText("Teo");
			await expectDimmed(ines.page, 2);

			await st.page.keyboard.press("n");
			await expect(st.page.getByTestId("phase-indicator")).toHaveAttribute(
				"data-phase",
				"night",
			);
			for (const page of [ines.page, teo.page]) {
				await expectInSquare(page);
				await expect(roomRow(page, "square")).toHaveCount(0);
			}
			for (const page of [ines.page, teo.page, sora.page, st.page]) {
				for (const room of ["Tavern", "Orchard", "Mill", "Chapel"]) {
					await expect(roomRow(page, room)).toBeVisible();
					await expect(roomRow(page, room)).not.toContainText("Ines");
					await expect(roomRow(page, room)).not.toContainText("Teo");
					await expect(roomRow(page, room)).not.toContainText("Sora");
				}
			}
			await expectNotDimmed(ines.page, 2);
			await expectNotDimmed(teo.page, 1);
			for (const participant of [ines, teo, sora, st]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	test("R rings a gong and shows a return indicator without moving anyone", async ({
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
			const bram = await joinPlayer(browser, host, "Bram", 4);
			contexts.push(bram.context);
			const st = await joinStoryteller(browser, host);
			contexts.push(st.context);

			await roomRow(ines.page, "Tavern").click();
			await expectInRoom(ines.page, "Tavern", "Ines");
			await startConversation(teo.page, "Teo", juno.page, "Juno", 3);
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
			await expect(juno.page.getByTestId("conversation-overlay")).toBeVisible();

			const pages = [
				st.page,
				ines.page,
				teo.page,
				juno.page,
				bram.page,
			];

			// Players cannot ring the gong.
			await bram.page.keyboard.press("r");
			await bram.page.waitForTimeout(250);
			for (const page of pages) {
				await expect(page.getByTestId("recall-indicator")).toHaveCount(0);
			}

			// The storyteller rings it: everyone sees the return indicator.
			await st.page.keyboard.press("r");
			for (const page of pages) {
				const indicator = page.getByTestId("recall-indicator");
				await expect(indicator).toBeVisible();
				await expect(indicator).toContainText(/return to the town square/i);
			}
			await expectInRoom(ines.page, "Tavern", "Ines");
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
			await expect(juno.page.getByTestId("conversation-overlay")).toBeVisible();
			await expectInSquare(bram.page);

			// It can be rung repeatedly and still never moves anyone.
			await st.page.keyboard.press("r");
			for (const page of pages) {
				await expect(page.getByTestId("recall-indicator")).toBeVisible();
			}
			await expectInRoom(ines.page, "Tavern", "Ines");
			await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
			await expect(juno.page.getByTestId("conversation-overlay")).toBeVisible();

			// The indicator clears itself after a short time.
			for (const page of [st.page, ines.page]) {
				await expect(page.getByTestId("recall-indicator")).toHaveCount(0, {
					timeout: 8_000,
				});
			}

			for (const participant of [ines, teo, juno, bram, st]) {
				expect(participant.capture.errors).toEqual([]);
			}
		} finally {
			for (const context of contexts) await context.close();
			await host.stop();
		}
	});

	const variants = [
		{ name: "desktop", viewport: DESKTOP },
		{ name: "phone", viewport: PHONE },
	] as const;

	for (const variant of variants) {
		test(`main screen with rooms at ${variant.name} width has a visual baseline`, async ({
			browser,
		}) => {
			test.setTimeout(60_000);
			const host = await startHost({ name: "Thornfield", seats: 7 });
			const contexts: BrowserContext[] = [];
			try {
				await joinApiStoryteller(host);
				await joinApiPlayer(host, "Juno", 3);
				await joinApiPlayer(host, "Bram", 4);
				await joinApiPlayer(host, "Odile", 5);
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
				if (variant.name === "phone") {
					await ines.page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^voice$/i })
						.click();
				}
				await roomRow(ines.page, "Tavern").click();
				if (variant.name === "phone") {
					await ines.page
						.getByTestId("bottom-tabs")
						.getByRole("button", { name: /^board$/i })
						.click();
				}
				await expectInRoom(ines.page, "Tavern", "Ines");
				await roomRow(teo.page, "Tavern").click();
				await expectInRoom(teo.page, "Tavern", "Teo");
				await expect(roomRow(ines.page, "Tavern")).toContainText("Teo");
				if (variant.name === "phone") {
					await expect(ines.page.getByTestId("voice-panel")).toBeHidden();
				}
				await ines.page.mouse.move(1, 1);
				await ines.page.evaluate(() => document.fonts.ready);
				await expect(ines.page).toHaveScreenshot(
					`main-${variant.name}.png`,
					{
						animations: "disabled",
						maxDiffPixels: 20,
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
