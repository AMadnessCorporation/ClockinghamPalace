import { expect, test } from "@playwright/test";
import type { CapturedTraffic } from "./helpers/conversations.js";
import { startTable } from "./helpers/table.js";
import { clickSeatTile } from "./helpers/ui.js";

// Storyteller-only nomination request data that must never reach this viewer.
function nominationLeaks(
	capture: CapturedTraffic,
	allowed: string[] = [],
): string[] {
	const leaks: string[] = [];
	const inspect = (value: unknown, path: string) => {
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				inspect(item, `${path}[${index}]`);
			});
			return;
		}
		if (!value || typeof value !== "object") return;
		const object = value as Record<string, unknown>;
		for (const key of ["nominationRequests", "declinedNominations"]) {
			if (
				Array.isArray(object[key]) &&
				object[key].length > 0 &&
				!allowed.includes(key)
			) {
				leaks.push(`${path}.${key}=${JSON.stringify(object[key])}`);
			}
		}
		for (const [key, child] of Object.entries(object)) {
			inspect(child, `${path}.${key}`);
		}
	};
	for (const text of [...capture.wsFrames, ...capture.apiBodies]) {
		try {
			inspect(JSON.parse(text), "wire");
		} catch {
			// Not a JSON frame.
		}
	}
	return leaks;
}

test("PT4 nomination requests: Reject tells only the nominator, Undo brings the request back, and nobody can ask at night", async ({
	browser,
}) => {
	const table = await startTable(browser, {
		name: "Thornfield",
		storytellers: ["Rae", "Wren"],
		players: ["Ines", "Teo", "Bram"],
	});
	try {
		const rae = table.storyteller;
		const wren = table.storytellers[1];
		const ines = table.person("Ines");
		const teo = table.person("Teo");
		const bram = table.person("Bram");
		const notice = ines.page.getByTestId("nomination-declined-notice");

		// A player's request waits on every storyteller's screen.
		await ines.nominate("Teo");
		for (const storyteller of [rae, wren]) {
			const request = storyteller.page.getByTestId("nomination-request");
			await expect(request).toHaveCount(1);
			await expect(request).toContainText("Ines");
			await expect(request).toContainText("Teo");
		}

		// Reject removes it for both storytellers and tells only the nominator.
		await rae.rejectNomination();
		for (const storyteller of [rae, wren]) {
			await expect(
				storyteller.page.getByTestId("nomination-request"),
			).toHaveCount(0);
		}
		await expect(notice).toBeVisible();
		await expect(notice).toContainText("declined");
		await expect(notice).toContainText("Teo");
		for (const outsider of [teo, bram]) {
			await expect(outsider.page.getByTestId("nomination-declined-notice")).toHaveCount(
				0,
			);
			expect(nominationLeaks(outsider.capture), `${outsider.name} leak`).toEqual([]);
		}
		// The nominator is told of the decline and nothing else.
		expect(
			nominationLeaks(ines.capture, ["declinedNominations"]),
			"Ines leak",
		).toEqual([]);

		// Undo brings the request back for everyone and takes the notice away.
		await rae.undoLastAction();
		for (const storyteller of [rae, wren]) {
			await expect(
				storyteller.page.getByTestId("nomination-request"),
			).toHaveCount(1);
		}
		await expect(notice).toHaveCount(0);

		// Confirm still opens the nomination.
		await rae.confirmNomination();
		for (const person of [rae, wren]) {
			await expect(person.page.getByTestId("nomination-panel")).toBeVisible();
		}
		// Players see the nomination clock, never the storyteller's panel.
		await expect(ines.page.getByTestId("clock-hand-long")).toBeVisible();
		await expect(ines.page.getByTestId("nomination-panel")).toHaveCount(0);
		await expect(rae.page.getByTestId("nomination-request")).toHaveCount(0);

		// At night the seat menu offers no I nominate.
		await rae.setPhase("night");
		await expect(ines.page.getByTestId("phase-indicator")).toHaveAttribute(
			"data-phase",
			"night",
		);
		await clickSeatTile(ines.page, 2);
		const menu = ines.page.getByTestId("seat-menu");
		await expect(menu).toBeVisible();
		await expect(menu.getByTestId("menu-i-nominate")).toHaveCount(0);
		for (const person of [rae, wren, ines, teo, bram]) {
			expect(person.capture.errors, `${person.name} errors`).toEqual([]);
		}
	} finally {
		await table.stop();
	}
});
