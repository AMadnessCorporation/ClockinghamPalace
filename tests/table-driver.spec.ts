import { expect, test } from "@playwright/test";
import { startTable } from "./helpers/table.js";
import { seatLocator } from "./helpers/ui.js";

test("R1 table driver: every action works through clicks and typing on the page", async ({
	browser,
}) => {
	const table = await startTable(browser, {
		name: "Thornfield",
		storytellers: ["Rae"],
		players: ["Ines", "Teo", "Bram"],
		spectators: ["Sora"],
		phone: ["Bram"],
	});
	try {
		const rae = table.storyteller;
		const ines = table.person("Ines");
		const teo = table.person("Teo");
		const bram = table.person("Bram");
		const sora = table.person("Sora");

		// Everyone is joined and the players are seated in order.
		for (const [person, seatNumber] of [
			[ines, 1],
			[teo, 2],
			[bram, 3],
		] as const) {
			await expect(
				seatLocator(rae.page, seatNumber),
				`seat ${seatNumber} is occupied on the storyteller's board`,
			).toHaveAttribute("data-occupied", "true");
			await expect(
				seatLocator(person.page, seatNumber),
				`seat ${seatNumber} is occupied on the player's own board`,
			).toHaveAttribute("data-occupied", "true");
		}
		expect(bram.page.viewportSize()).toEqual({ width: 390, height: 844 });
		await expect(rae.page.getByTestId("board")).toBeVisible();
		await expect(sora.page.getByTestId("board")).toBeVisible();
		await expect(seatLocator(sora.page, 4)).toHaveAttribute(
			"data-occupied",
			"false",
		);

		// Claim and leave a seat.
		await sora.claimSeat(4);
		await expect(seatLocator(rae.page, 4)).toHaveAttribute(
			"data-occupied",
			"true",
		);
		await sora.leaveSeat();
		await expect(seatLocator(rae.page, 4)).toHaveAttribute(
			"data-occupied",
			"false",
		);

		// Build the bag, draw and distribute.
		const setup = await rae.openSetup();
		await rae.buildBag(["clairvoyant", "devil", "cook", "peeping-tom"]);
		await expect(
			setup.locator('[data-testid="setup-bag-chip"][data-character-id="devil"]'),
		).toBeVisible();
		await rae.drawAndDistribute();
		await expect(rae.page.getByTestId("setup-screen")).toHaveCount(0);
		// Phones hide the right panel that holds Your character.
		for (const person of [ines, teo]) {
			await expect(person.page.getByTestId("your-character")).toBeVisible();
		}

		// Set the phase.
		await rae.setPhase("night");
		await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
			"data-phase",
			"night",
		);

		// Send a night card with chosen chips, and reply each way.
		await rae.sendNightCard(1, [{ icon: "yes" }, { heading: "you-are" }]);
		const card = ines.page.getByTestId("player-night-card");
		await expect(card).toBeVisible();
		await expect(
			card.getByTestId("player-night-chip").filter({ hasText: "Yes" }),
		).toBeVisible();
		await ines.replyGotIt();
		await expect(card).toHaveCount(0);
		await expect(seatLocator(rae.page, 1).getByTestId("card-replied")).toBeVisible();

		await rae.sendNightCard(1, [{ icon: "yes" }]);
		await expect(card).toBeVisible();
		await ines.replyPlayers(["Teo"]);
		await expect(card).toHaveCount(0);

		await rae.sendNightCard(1, [{ icon: "yes" }]);
		await expect(card).toBeVisible();
		await ines.replyCharacter("Peeping Tom");
		await expect(card).toHaveCount(0);

		await rae.sendNightCard(1, [{ icon: "yes" }]);
		await expect(card).toBeVisible();
		await ines.replyCustom("Checked the well");
		await expect(card).toHaveCount(0);
		await expect(
			seatLocator(rae.page, 1).getByTestId("card-replied"),
		).toBeVisible();

		// Players ask for a private chat by day only.
		await rae.setPhase("day");
		await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
			"data-phase",
			"day",
		);

		// Request, accept and leave a private chat.
		await ines.requestChat("Teo");
		await teo.acceptChat("Ines");
		await expect(ines.page.getByTestId("conversation-overlay")).toBeVisible();
		await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
		await ines.leaveChat();
		await expect(ines.page.getByTestId("conversation-overlay")).toHaveCount(0);
		await expect(teo.page.getByTestId("conversation-overlay")).toBeVisible();
		await teo.leaveChat();
		await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);

		// Enter a room, on desktop and on a phone.
		await teo.enterRoom("Tavern");
		await expect(
			teo.page.locator('[data-action="room-Tavern"]'),
		).toContainText("Teo");
		await bram.enterRoom("Tavern");
		await expect(
			teo.page.locator('[data-action="room-Tavern"]'),
		).toContainText("Bram");
		// Leave returns each of them to the square.
		await teo.leaveChat();
		await expect(teo.page.getByTestId("conversation-overlay")).toHaveCount(0);
		await expect(
			teo.page.locator('[data-action="room-Tavern"]'),
		).not.toContainText("Teo");

		// Point, by day.
		await rae.setPhase("day");
		await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
			"data-phase",
			"day",
		);
		await rae.startPointing();
		await expect(rae.page.getByTestId("pointing-panel")).toBeVisible();
		await expect(
			seatLocator(teo.page, 2).getByTestId("pointing-x"),
		).toBeVisible();
		await teo.point(3);
		await expect(
			seatLocator(rae.page, 2).getByTestId("pointing-hand"),
		).toBeVisible();
		await rae.closePointing();
		await expect(teo.page.getByTestId("pointing-x")).toHaveCount(0);
		await expect(rae.page.getByTestId("pointing-panel")).toHaveCount(0);

		// Nominate: a player's request, which the storyteller confirms; then vote.
		await teo.nominate("Bram");
		const request = rae.page.getByTestId("nomination-request");
		await expect(request).toContainText("Teo");
		await expect(request).toContainText("Bram");
		await rae.confirmNomination();
		await expect(request).toHaveCount(0);
		await expect(rae.page.getByTestId("nomination-panel")).toBeVisible();
		await expect(teo.page.getByTestId("nomination-panel")).toHaveCount(0);
		await rae.startVote();
		await expect(ines.page.getByTestId("vote-card")).toBeVisible();
		await teo.vote("yes");
		await ines.vote("no");
		await expect(
			seatLocator(rae.page, 2).getByTestId("seat-vote-hand"),
		).toBeVisible();
		// A lowered hand leaves no hand marker on the voter's seat.
		await expect(
			seatLocator(rae.page, 1).getByTestId("seat-vote-hand"),
		).toHaveCount(0);
	} finally {
		await table.stop();
	}
});
