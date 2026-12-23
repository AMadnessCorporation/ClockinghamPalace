import { expect, test } from "@playwright/test";
import { startHost } from "./helpers/host.js";
import { clickTopBarButton } from "./helpers/ui.js";

test.describe("M0.4 seats functional", () => {
	test("two browsers claim and move seats and see each other live", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 7 });
		const contextA = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const contextB = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			const pageA = await contextA.newPage();
			const pageB = await contextB.newPage();
			const errors: string[] = [];
			for (const p of [pageA, pageB]) {
				p.on("pageerror", (err) => errors.push(err.message));
				p.on("console", (msg) => {
					if (msg.type() === "error") errors.push(msg.text());
				});
			}

			// Player A joins
			await pageA.goto(host.joinUrl);
			await pageA.getByLabel(/display name/i).fill("Ines");
			await pageA.getByLabel(/pronouns/i).fill("she/her");
			await pageA.getByRole("button", { name: /^join$/i }).click();
			await expect(pageA.getByTestId("join-screen")).toBeHidden();
			await expect(pageA.getByTestId("seat")).toHaveCount(7);
			await expect(
				pageA.locator('[data-testid="seat"][data-occupied="true"]'),
			).toHaveCount(0);

			// Player B joins
			await pageB.goto(host.joinUrl);
			await pageB.getByLabel(/display name/i).fill("Teo");
			await pageB.getByLabel(/pronouns/i).fill("he/him");
			await pageB.getByRole("button", { name: /^join$/i }).click();
			await expect(pageB.getByTestId("join-screen")).toBeHidden();
			await expect(pageB.getByTestId("seat")).toHaveCount(7);

			// Ines claims Seat 2; both browsers see Ines in Seat 2 without reload
			const seat2A = pageA.locator('[data-testid="seat"][data-seat="2"]');
			const seat2B = pageB.locator('[data-testid="seat"][data-seat="2"]');
			await seat2A.getByRole("button").click();

			await expect(seat2A).toHaveAttribute("data-occupied", "true");
			await expect(seat2A).toContainText("Ines");
			await expect(seat2B).toHaveAttribute("data-occupied", "true");
			await expect(seat2B).toContainText("Ines");

			// Teo claims Seat 5; both browsers see Teo in Seat 5 without reload
			const seat5A = pageA.locator('[data-testid="seat"][data-seat="5"]');
			const seat5B = pageB.locator('[data-testid="seat"][data-seat="5"]');
			await seat5B.getByRole("button").click();

			await expect(seat5B).toHaveAttribute("data-occupied", "true");
			await expect(seat5B).toContainText("Teo");
			await expect(seat5A).toHaveAttribute("data-occupied", "true");
			await expect(seat5A).toContainText("Teo");

			// Ines moves from Seat 2 to Seat 6; both browsers update live
			const seat6A = pageA.locator('[data-testid="seat"][data-seat="6"]');
			const seat6B = pageB.locator('[data-testid="seat"][data-seat="6"]');
			await seat6A.getByRole("button").click();

			await expect(seat6A).toHaveAttribute("data-occupied", "true");
			await expect(seat6A).toContainText("Ines");
			await expect(seat2A).toHaveAttribute("data-occupied", "false");

			await expect(seat6B).toHaveAttribute("data-occupied", "true");
			await expect(seat6B).toContainText("Ines");
			await expect(seat2B).toHaveAttribute("data-occupied", "false");

			// Reloading Browser A keeps Ines in Seat 6 and still shows Teo in Seat 5
			await pageA.reload();
			await expect(seat6A).toHaveAttribute("data-occupied", "true");
			await expect(seat6A).toContainText("Ines");
			await expect(seat5A).toHaveAttribute("data-occupied", "true");
			await expect(seat5A).toContainText("Teo");

			expect(errors).toEqual([]);
		} finally {
			await contextA.close();
			await contextB.close();
			await host.stop();
		}
	});

	test("storyteller adds and removes seats live within 5 to 20 and players cannot", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 6 });
		const stContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const playerContext = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		try {
			const stPage = await stContext.newPage();
			const playerPage = await playerContext.newPage();

			// Storyteller joins via host link
			await stPage.goto(host.hostUrl);
			await stPage.getByLabel(/display name/i).fill("Rae");
			await stPage
				.getByRole("button", { name: /join as storyteller/i })
				.click();
			await expect(stPage.getByTestId("join-screen")).toBeHidden();
			await expect(stPage.getByTestId("seat")).toHaveCount(6);

			// Player joins and claims Seat 6
			await playerPage.goto(host.joinUrl);
			await playerPage.getByLabel(/display name/i).fill("Juno");
			await playerPage.getByRole("button", { name: /^join$/i }).click();
			await expect(playerPage.getByTestId("join-screen")).toBeHidden();
			await playerPage
				.locator('[data-testid="seat"][data-seat="6"]')
				.getByRole("button")
				.click();
			await expect(
				stPage.locator('[data-testid="seat"][data-seat="6"]'),
			).toContainText("Juno");

			// Player does not see storyteller add/remove seat buttons
			await expect(
				playerPage.getByRole("button", { name: /add seat/i }),
			).toHaveCount(0);
			await expect(
				playerPage.getByRole("button", { name: /remove seat/i }),
			).toHaveCount(0);

			// Storyteller adds a seat (6 -> 7): both browsers update live
			const addBtn = stPage.getByRole("button", { name: /add seat/i });
			const removeBtn = stPage.getByRole("button", { name: /remove seat/i });
			await clickTopBarButton(stPage, '[data-action="add-seat"]');
			await expect(stPage.getByTestId("seat")).toHaveCount(7);
			await expect(playerPage.getByTestId("seat")).toHaveCount(7);

			// Storyteller removes two seats (7 -> 6 -> 5): the highest empty
			// seat (7, then 5) is removed and seated Juno moves from 6 to 5.
			await clickTopBarButton(stPage, '[data-action="remove-seat"]');
			await expect(stPage.getByTestId("seat")).toHaveCount(6);
			await clickTopBarButton(stPage, '[data-action="remove-seat"]');
			await expect(stPage.getByTestId("seat")).toHaveCount(5);
			await expect(playerPage.getByTestId("seat")).toHaveCount(5);
			await expect(
				playerPage.locator('[data-testid="seat"][data-occupied="true"]'),
			).toHaveCount(1);
			await expect(
				playerPage.locator('[data-testid="seat"][data-seat="5"]'),
			).toContainText("Juno");

			// At minimum 5 seats, remove button is disabled
			await expect(
				stPage.locator('[data-action="remove-seat"]').first(),
			).toBeDisabled();

			// Add up to 20 seats; add button disables at 20
			for (let expected = 6; expected <= 20; expected += 1) {
				await clickTopBarButton(stPage, '[data-action="add-seat"]');
				await expect(stPage.getByTestId("seat")).toHaveCount(expected);
			}
			await expect(playerPage.getByTestId("seat")).toHaveCount(20);
			await expect(
				stPage.locator('[data-action="add-seat"]').first(),
			).toBeDisabled();
		} finally {
			await stContext.close();
			await playerContext.close();
			await host.stop();
		}
	});
});
