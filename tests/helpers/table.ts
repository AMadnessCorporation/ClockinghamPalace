import {
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
} from "@playwright/test";
import {
	acceptRequest,
	attachCapture,
	type CapturedTraffic,
	DESKTOP,
	PHONE,
	requestChatFromSeatMenu,
	requestStorytellerChat,
} from "./conversations.js";
import { type RunningHost, startHost } from "./host.js";
import {
	clickSeatTile,
	ensureGameStarted,
	seatLocator,
} from "./ui.js";


export type NightCardChip = { icon: string } | { heading: string };

export type Person = {
	name: string;
	page: Page;
	context: BrowserContext;
	capture: CapturedTraffic;
	seatNumber: number | null;
	claimSeat(seatNumber: number): Promise<void>;
	requestChat(name: string): Promise<void>;
	acceptChat(fromName: string): Promise<void>;
	leaveChat(): Promise<void>;
	enterRoom(roomName: string): Promise<void>;
	openSetup(): Promise<Locator>;
	buildBag(characterIds: string[]): Promise<void>;
	drawAndDistribute(): Promise<void>;
	setPhase(phase: "night" | "day"): Promise<void>;
	sendNightCard(seatNumber: number, chips: NightCardChip[]): Promise<void>;
	startPointing(): Promise<void>;
	closePointing(): Promise<void>;
	startVote(): Promise<void>;
	leaveSeat(seatNumber?: number): Promise<void>;
	confirmNomination(): Promise<void>;
	rejectNomination(): Promise<void>;
	undoLastAction(): Promise<void>;
	nominate(targetName: string): Promise<void>;
	nominate(nominatorSeat: number, nomineeSeat: number): Promise<void>;
	replyGotIt(): Promise<void>;
	replyPlayers(names: string[]): Promise<void>;
	replyCharacter(name: string): Promise<void>;
	replyCustom(text: string): Promise<void>;
	vote(choice: "yes" | "no"): Promise<void>;
	point(seatNumber: number): Promise<void>;
};

export type Table = {
	host: RunningHost;
	storyteller: Person;
	storytellers: Person[];
	players: Person[];
	spectators: Person[];
	people: Record<string, Person>;
	person(name: string): Person;
	stop(): Promise<void>;
};

export type StartTableOptions = {
	name?: string;
	seats?: number;
	storytellers?: string[];
	players?: string[];
	spectators?: string[];
	phone?: string[];
	pronouns?: Record<string, string>;
};

type PersonRole = "storyteller" | "player" | "spectator";

async function openControlsMenu(page: Page): Promise<Locator> {
	const controls = page.getByTestId("storytelling-controls");
	if (await controls.isVisible().catch(() => false)) {
		await controls.click();
	} else {
		await page.getByTestId("toolbar-more").click();
		await page
			.getByTestId("toolbar-more-menu")
			.getByTestId("storytelling-controls")
			.click();
	}
	const menu = page.getByTestId("storytelling-controls-menu");
	await expect(menu).toBeVisible();
	return menu;
}

function makePerson(
	name: string,
	joined: {
		context: BrowserContext;
		page: Page;
		capture: CapturedTraffic;
	},
	seatNumber: number | null,
	people: Record<string, Person>,
	roles: Map<string, PersonRole>,
): Person {
	const { page, context, capture } = joined;
	const person: Person = {
		name,
		page,
		context,
		capture,
		seatNumber,
		async claimSeat(nextSeatNumber) {
			await clickSeatTile(page, nextSeatNumber);
			await expect(seatLocator(page, nextSeatNumber)).toHaveAttribute(
				"data-occupied",
				"true",
			);
			person.seatNumber = nextSeatNumber;
		},
		async requestChat(targetName) {
			const target = people[targetName];
			if (!target) throw new Error(`Unknown person ${targetName}`);
			if (roles.get(targetName) === "storyteller") {
				await requestStorytellerChat(page, targetName);
				return;
			}
			if (target.seatNumber === null) {
				throw new Error(`${targetName} has no seat`);
			}
			await requestChatFromSeatMenu(page, target.seatNumber);
		},
		async acceptChat(fromName) {
			await acceptRequest(page, fromName);
		},
		async leaveChat() {
			await page
				.getByTestId("conversation-overlay")
				.getByTestId("conversation-leave")
				.click();
			await expect(page.getByTestId("conversation-overlay")).toHaveCount(0);
		},
		async enterRoom(roomName) {
			const row = page.locator(`[data-action="room-${roomName}"]`);
			const bottomTabs = page.getByTestId("bottom-tabs");
			// Phones keep the rooms on a Voice sheet behind the bottom tabs.
			const voiceTab = bottomTabs.getByRole("button", { name: /^voice$/i });
			const phone = await voiceTab.isVisible();
			if (phone) await voiceTab.click();
			await expect(row).toBeVisible();
			await row.click();
			await expect(page.getByTestId("conversation-overlay")).toBeVisible();
		},
		async openSetup() {
			const setup = page.getByTestId("setup-screen");
			await page.keyboard.press("5");
			if (!(await setup.isVisible().catch(() => false))) {
				const menu = await openControlsMenu(page);
				await menu.getByTestId("assign-roles").click();
			}
			await expect(setup).toBeVisible();
			await expect(setup.getByTestId("setup-character").first()).toBeVisible();
			return setup;
		},
		async buildBag(characterIds) {
			const setup = page.getByTestId("setup-screen");
			for (const characterId of characterIds) {
				const chip = setup.locator(
					`[data-testid="setup-bag-chip"][data-character-id="${characterId}"]`,
				);
				const before = await chip.count();
				await setup
					.locator(
						`[data-testid="setup-character"][data-character-id="${characterId}"]`,
					)
					.getByTestId("setup-character-add")
					.click();
				await expect(chip).toHaveCount(before + 1);
			}
		},
		async drawAndDistribute() {
			const setup = page.getByTestId("setup-screen");
			await setup.getByTestId("draw-randomly").click();
			await expect(
				setup
					.locator(
						'[data-testid="setup-seat-official"][data-character-id]',
					)
					.first(),
			).toBeVisible();
			await setup.getByTestId("distribute-characters").click();
			await expect(setup).toHaveCount(0);
		},
		async setPhase(phase) {
			const indicator = page.getByTestId("phase-indicator");
			const current = await indicator.getAttribute("data-phase");
			if (current === phase) return;
			if (phase === "night") {
				const nightButton = page.getByTestId("night-button");
				if (await nightButton.isVisible().catch(() => false)) {
					await nightButton.click();
				} else {
					await page.keyboard.press("n");
				}
			} else {
				const dawnButton = page.getByTestId("dawn-button");
				if (await dawnButton.isVisible().catch(() => false)) {
					await dawnButton.click();
				} else {
					await page.keyboard.press("n");
				}
			}
			await expect(indicator).toHaveAttribute("data-phase", phase);
		},
		async sendNightCard(targetSeatNumber, chips) {
			const eye = seatLocator(page, targetSeatNumber).getByTestId(
				"awake-eye",
			);
			const card = page.getByTestId("night-card");
			// A seat already woken opens its card from the eye on its tile;
			// waking a sleeping seat opens its night card immediately.
			if (!(await eye.isVisible().catch(() => false))) {
				await clickSeatTile(page, targetSeatNumber);
				const menu = page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-wake").click();
				await expect(page.getByTestId("seat-menu")).toHaveCount(0);
				await expect(eye).toBeVisible();
			} else if (
				!(await card.isVisible().catch(() => false)) ||
				!(await card
					.locator(`#night-card-recipient-${targetSeatNumber}`)
					.isVisible()
					.catch(() => false))
			) {
				await eye.click();
			}
			await expect(card).toBeVisible();
			for (const chip of chips) {
				if ("icon" in chip) {
					await card
						.locator(
							`[data-testid="night-icon"][data-icon="${chip.icon}"]`,
						)
						.click();
				} else {
					await card
						.locator(
							`[data-testid="night-card-heading"][data-heading="${chip.heading}"]`,
						)
						.click();
				}
			}
			await card.getByTestId("night-card-send").click();
			await expect(card).toHaveCount(0);
		},
		async startPointing() {
			const menu = await openControlsMenu(page);
			await menu.getByTestId("toolbar-pointing").click();
			await expect(page.getByTestId("pointing-panel")).toBeVisible();
		},
		async closePointing() {
			await page
				.getByTestId("pointing-panel")
				.getByTestId("pointing-close")
				.click();
			await expect(page.getByTestId("pointing-panel")).toHaveCount(0);
		},
		async startVote() {
			await page
				.getByTestId("nomination-panel")
				.getByTestId("nomination-countdown")
				.click();
			await expect(page.getByTestId("vote-card")).toBeVisible();
		},
		async leaveSeat(targetSeatNumber) {
			// A player leaves their own seat from its menu before distribution; a
			// storyteller unseats anyone from the seat's menu.
			const seatNumber = targetSeatNumber ?? person.seatNumber;
			if (seatNumber === null) throw new Error("No seat to leave");
			await clickSeatTile(page, seatNumber);
			const menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			const own = menu.getByTestId("menu-leave-seat");
			if (await own.count()) {
				await own.click();
			} else {
				await menu.getByTestId("menu-unseat").click();
				const confirm = page.getByTestId("unseat-confirm");
				if (await confirm.isVisible().catch(() => false)) {
					await confirm.getByTestId("confirm-unseat").click();
				}
			}
			await expect(seatLocator(page, seatNumber)).toHaveAttribute(
				"data-occupied",
				"false",
			);
			for (const other of Object.values(people)) {
				if (other.seatNumber === seatNumber) other.seatNumber = null;
			}
		},
		async confirmNomination() {
			const request = page.getByTestId("nomination-request").last();
			await expect(request).toBeVisible();
			await request.getByTestId("nomination-request-confirm").click();
		},
		async rejectNomination() {
			const request = page.getByTestId("nomination-request").last();
			await expect(request).toBeVisible();
			await request.getByTestId("nomination-request-reject").click();
			await expect(request).toHaveCount(0);
		},
		async undoLastAction() {
			const menu = await openControlsMenu(page);
			await menu.getByTestId("undo-button").click();
			const dialog = page.getByTestId("undo-confirm");
			await expect(dialog).toBeVisible();
			await dialog.getByTestId("confirm-undo").click();
			await expect(dialog).toHaveCount(0);
		},
		async nominate(
			first: string | number,
			second?: number,
		): Promise<void> {
			if (typeof first === "string") {
				const target = people[first];
				if (!target || target.seatNumber === null) {
					throw new Error(`${first} has no seat`);
				}
				await clickSeatTile(page, target.seatNumber);
				const menu = page.getByTestId("seat-menu");
				await expect(menu).toBeVisible();
				await menu.getByTestId("menu-i-nominate").click();
				await expect(page.getByTestId("seat-menu")).toHaveCount(0);
				return;
			}
			if (second === undefined) throw new Error("Missing nominee seat");
			await ensureGameStarted(page);
			await clickSeatTile(page, first);
			const menu = page.getByTestId("seat-menu");
			await expect(menu).toBeVisible();
			await menu.getByTestId("menu-nominate").click();
			await expect(page.getByTestId("seat-menu")).toHaveCount(0);
			await clickSeatTile(page, second);
			await expect(page.getByTestId("nomination-panel")).toBeVisible();
		},
		async replyGotIt() {
			const panel = page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await panel
				.locator('[data-testid="player-night-reply"][data-reply="got-it"]')
				.click();
			await panel.getByTestId("player-night-send").click();
			await expect(panel).toHaveCount(0);
		},
		async replyPlayers(names) {
			const panel = page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await panel
				.locator('[data-testid="player-night-reply"][data-reply="player"]')
				.click();
			for (const targetName of names) {
				const target = people[targetName];
				if (!target || target.seatNumber === null) {
					throw new Error(`${targetName} has no seat`);
				}
				await clickSeatTile(page, target.seatNumber);
			}
			await panel.getByTestId("player-night-send").click();
			await expect(panel).toHaveCount(0);
		},
		async replyCharacter(characterName) {
			const panel = page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await panel
				.locator('[data-testid="player-night-reply"][data-reply="character"]')
				.click();
			await panel
				.locator(
					`[data-testid="player-night-character-option"][data-name="${characterName}"]`,
				)
				.click();
			await panel.getByTestId("player-night-send").click();
			await expect(panel).toHaveCount(0);
		},
		async replyCustom(text) {
			const panel = page.getByTestId("player-night-card");
			await expect(panel).toBeVisible();
			await panel
				.locator('[data-testid="player-night-reply"][data-reply="custom"]')
				.click();
			await panel.getByTestId("player-night-custom-input").fill(text);
			await panel.getByTestId("player-night-custom-add").click();
			await panel.getByTestId("player-night-send").click();
			await expect(panel).toHaveCount(0);
		},
		async vote(choice) {
			await page
				.getByTestId(choice === "yes" ? "vote-hand-up" : "vote-hand-down")
				.click();
		},
		async point(targetSeatNumber) {
			await clickSeatTile(page, targetSeatNumber);
		},
	};
	return person;
}

export async function startTable(
	browser: Browser,
	options: StartTableOptions = {},
): Promise<Table> {
	const name = options.name ?? "Thornfield";
	const phone = new Set(options.phone ?? []);
	const seatCount =
		options.seats ?? Math.max(5, (options.players ?? []).length + 1);
	const host = await startHost({ name, seats: seatCount });
	const people: Record<string, Person> = {};
	const roles = new Map<string, PersonRole>();
	const storytellers: Person[] = [];
	const players: Person[] = [];
	const spectators: Person[] = [];
	const contexts: BrowserContext[] = [];
	const openPage = async (
		personName: string,
		url: string,
		fill: (page: Page) => Promise<void>,
	) => {
		// The same contexts the existing specs open, so pictures do not move.
		const context = await browser.newContext({
			viewport: phone.has(personName) ? PHONE : DESKTOP,
		});
		const page = await context.newPage();
		const capture = attachCapture(page);
		contexts.push(context);
		await page.goto(url);
		await fill(page);
		await expect(page.getByTestId("join-screen")).toBeHidden();
		await expect(page.getByTestId("board")).toBeVisible();
		return { context, page, capture };
	};
	const fillName = async (page: Page, personName: string) => {
		await page.getByLabel(/display name/i).fill(personName);
		const pronouns = options.pronouns?.[personName];
		if (pronouns) {
			await page.getByLabel(/pronouns/i).fill(pronouns);
		}
	};
	try {
		for (const storytellerName of options.storytellers ?? ["Rae"]) {
			const joined = await openPage(
				storytellerName,
				host.hostUrl,
				async (page) => {
					await fillName(page, storytellerName);
					await page
						.getByRole("button", { name: /join as storyteller/i })
						.click();
				},
			);
			roles.set(storytellerName, "storyteller");
			const person = makePerson(
				storytellerName,
				joined,
				null,
				people,
				roles,
			);
			people[storytellerName] = person;
			storytellers.push(person);
		}
		for (const [index, playerName] of (options.players ?? []).entries()) {
			const joined = await openPage(
				playerName,
				host.joinUrl,
				async (page) => {
					await fillName(page, playerName);
					await page
						.getByRole("button", { name: /join without microphone/i })
						.click();
					await expect(page.getByTestId("join-screen")).toBeHidden();
					await clickSeatTile(page, index + 1);
					await expect(seatLocator(page, index + 1)).toHaveAttribute(
						"data-occupied",
						"true",
					);
				},
			);
			roles.set(playerName, "player");
			const person = makePerson(
				playerName,
				joined,
				index + 1,
				people,
				roles,
			);
			people[playerName] = person;
			players.push(person);
		}
		for (const spectatorName of options.spectators ?? []) {
			const joined = await openPage(
				spectatorName,
				host.joinUrl,
				async (page) => {
					await fillName(page, spectatorName);
					await page
						.getByRole("button", { name: /join without microphone/i })
						.click();
				},
			);
			roles.set(spectatorName, "spectator");
			const person = makePerson(
				spectatorName,
				joined,
				null,
				people,
				roles,
			);
			people[spectatorName] = person;
			spectators.push(person);
		}
		const storyteller = storytellers[0];
		if (!storyteller) throw new Error("A table needs a storyteller");
		return {
			host,
			storyteller,
			storytellers,
			players,
			spectators,
			people,
			person(personName) {
				const person = people[personName];
				if (!person) throw new Error(`Unknown person ${personName}`);
				return person;
			},
			async stop() {
				for (const context of contexts) {
					await context.close();
				}
				await host.stop();
			},
		};
	} catch (error) {
		for (const context of contexts) {
			await context.close().catch(() => {});
		}
		await host.stop();
		throw error;
	}
}
