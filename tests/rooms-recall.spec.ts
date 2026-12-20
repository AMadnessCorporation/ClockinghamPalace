import {
	type Browser,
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
import { seatLocator } from "./helpers/ui.js";

const AUDIBLE_THRESHOLD = 0.01;
const QUIET_THRESHOLD = 0.003;
type Mode = "direct" | "relayed";

test.use({
	launchOptions: {
		args: [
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

type PeerDiagnostics = {
	peerId: string;
	connectionState: string;
	relayed: boolean;
	allowed?: boolean;
	volume?: number;
};

type CommsDiagnostics = {
	peerId: string | null;
	hasMic: boolean;
	peers: PeerDiagnostics[];
};

async function readCommsDiagnostics(page: Page): Promise<CommsDiagnostics> {
	return page.evaluate(async () => {
		const api = (
			window as unknown as {
				__clockinghamComms?: {
					getDiagnostics: () => Promise<CommsDiagnostics>;
				};
			}
		).__clockinghamComms;
		if (!api) throw new Error("__clockinghamComms diagnostics missing");
		return api.getDiagnostics();
	});
}

function peerFor(
	diag: CommsDiagnostics,
	peerId: string | null,
): PeerDiagnostics | undefined {
	if (!peerId) return undefined;
	return diag.peers.find((peer) => peer.peerId === peerId);
}

// Replaces the browser microphone with a controllable oscillator so tests can
// switch between a tone and true silence without touching mute.
function installFakeMicTone(): void {
	const holder = window as unknown as {
		__setFakeMicTone?: (on: boolean) => void;
	};
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices) return;
	mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
		if (!constraints?.audio) {
			throw new Error("expected an audio-only request");
		}
		const ctx = new AudioContext();
		void ctx.resume().catch(() => {});
		const oscillator = ctx.createOscillator();
		oscillator.type = "sine";
		oscillator.frequency.value = 440;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const destination = ctx.createMediaStreamDestination();
		oscillator.connect(gain);
		gain.connect(destination);
		oscillator.start();
		holder.__setFakeMicTone = (on: boolean) => {
			gain.gain.value = on ? 0.4 : 0;
		};
		return destination.stream;
	};
}

// Measures what a page actually plays: relayed audio is scheduled as buffer
// sources, and direct audio plays through remote <audio> elements.
function installAudioOutputProbe(): void {
	const holder = window as unknown as {
		__audioProbe?: { heard: number[]; reset: () => void };
		__audioProbeContext?: AudioContext;
	};
	const state = {
		heard: [] as number[],
		reset: () => {
			state.heard.length = 0;
		},
	};
	holder.__audioProbe = state;
	const taps = new WeakMap<
		MediaStream,
		{ analyser: AnalyserNode; data: Float32Array<ArrayBuffer> }
	>();

	const NativeContext = window.AudioContext;
	if (typeof NativeContext === "function") {
		const Wrapped = function (
			this: unknown,
			...args: ConstructorParameters<typeof AudioContext>
		) {
			const ctx = new NativeContext(...args);
			const createBufferSource = ctx.createBufferSource.bind(ctx);
			ctx.createBufferSource = () => {
				const source = createBufferSource();
				let gainNode: GainNode | null = null;
				const originalConnect = source.connect.bind(source);
				const wrapped = source as unknown as {
					connect: (
						destination: AudioNode,
						output?: number,
						input?: number,
					) => AudioNode;
				};
				wrapped.connect = (destination, output, input) => {
					if (destination instanceof GainNode) gainNode = destination;
					if (output !== undefined && input !== undefined) {
						return originalConnect(destination, output, input);
					}
					if (output !== undefined) {
						return originalConnect(destination, output);
					}
					return originalConnect(destination);
				};
				const start = source.start.bind(source);
				source.start = (
					...startArgs: Parameters<AudioBufferSourceNode["start"]>
				) => {
					const buffer = source.buffer;
					if (buffer) {
						const data = buffer.getChannelData(0);
						let sum = 0;
						for (let i = 0; i < data.length; i += 1) {
							const sample = data[i] ?? 0;
							sum += sample * sample;
						}
						const gain = gainNode ? gainNode.gain.value : 1;
						const energy =
							Math.sqrt(sum / Math.max(1, data.length)) * gain;
						if (energy > 0) state.heard.push(energy);
					}
					return start(...startArgs);
				};
				return source;
			};
			return ctx;
		};
		Wrapped.prototype = NativeContext.prototype;
		Object.setPrototypeOf(Wrapped, NativeContext);
		window.AudioContext = Wrapped as unknown as typeof AudioContext;
	}

	const sample = (): void => {
		for (const audio of document.querySelectorAll<HTMLAudioElement>(
			'audio[data-testid="remote-audio"]',
		)) {
			const stream = audio.srcObject;
			if (!(stream instanceof MediaStream)) continue;
			let tap = taps.get(stream);
			if (!tap) {
				try {
					let ctx = holder.__audioProbeContext;
					if (!ctx) {
						ctx = new window.AudioContext();
						void ctx.resume().catch(() => {});
						holder.__audioProbeContext = ctx;
					}
					const source = ctx.createMediaStreamSource(stream);
					const analyser = ctx.createAnalyser();
					analyser.fftSize = 512;
					const sink = ctx.createGain();
					sink.gain.value = 0;
					source.connect(analyser);
					analyser.connect(sink);
					sink.connect(ctx.destination);
					tap = {
						analyser,
						data: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
					};
					taps.set(stream, tap);
				} catch {
					continue;
				}
			}
			if (audio.muted || audio.paused) continue;
			tap.analyser.getFloatTimeDomainData(tap.data);
			let sum = 0;
			for (let i = 0; i < tap.data.length; i += 1) {
				const value = tap.data[i] ?? 0;
				sum += value * value;
			}
			// Output level as actually played, including the element's volume.
			const rms = Math.sqrt(sum / tap.data.length) * audio.volume;
			if (rms > 0) state.heard.push(rms);
		}
	};
	window.setInterval(sample, 50);
}

function forceIceFailureScript(): void {
	const NativePC = window.RTCPeerConnection;
	const WrappedPC = function (
		this: RTCPeerConnection,
		config?: RTCConfiguration,
	) {
		return new NativePC({
			...(config ?? {}),
			iceServers: [],
			iceTransportPolicy: "relay",
		});
	} as unknown as typeof RTCPeerConnection;
	WrappedPC.prototype = NativePC.prototype;
	Object.setPrototypeOf(WrappedPC, NativePC);
	window.RTCPeerConnection = WrappedPC;
}

function disableQuietSquareScript(): void {
	try {
		window.localStorage.setItem("clockingham:hear-square-quietly", "false");
	} catch {
		// Storage may be unavailable.
	}
}

async function setFakeMicTone(page: Page, on: boolean): Promise<void> {
	await page.waitForFunction(
		() =>
			typeof (window as unknown as { __setFakeMicTone?: unknown })
				.__setFakeMicTone === "function",
	);
	await page.evaluate((next) => {
		(
			window as unknown as { __setFakeMicTone: (on: boolean) => void }
		).__setFakeMicTone(next);
	}, on);
}

async function resetHeard(page: Page): Promise<void> {
	await page.evaluate(() => {
		(
			window as unknown as {
				__audioProbe?: { reset: () => void };
			}
		).__audioProbe?.reset();
	});
}

async function maxHeard(page: Page): Promise<number> {
	const heard = await page.evaluate(() => {
		const probe = (
			window as unknown as { __audioProbe?: { heard: number[] } }
		).__audioProbe;
		return probe ? [...probe.heard] : [];
	});
	let max = 0;
	for (const value of heard) {
		if (value > max) max = value;
	}
	return max;
}

async function waitUntilHeard(
	page: Page,
	threshold = AUDIBLE_THRESHOLD,
): Promise<void> {
	await expect
		.poll(() => maxHeard(page), { timeout: 8_000 })
		.toBeGreaterThan(threshold);
}

async function expectNeverHeard(
	page: Page,
	ms: number,
	threshold = AUDIBLE_THRESHOLD,
): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < ms) {
		expect(await maxHeard(page)).toBeLessThan(threshold);
		await page.waitForTimeout(100);
	}
	expect(await maxHeard(page)).toBeLessThan(threshold);
}

async function joinWithMic(
	page: Page,
	joinUrl: string,
	name: string,
): Promise<void> {
	await page.goto(joinUrl);
	await page.getByLabel(/display name/i).fill(name);
	await page.getByRole("button", { name: /^join$/i }).click();
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function claimSeat(page: Page, seatNumber: number): Promise<void> {
	const seat = seatLocator(page, seatNumber);
	await seat.getByTestId("seat-tile").click();
	await expect(seat).toHaveAttribute("data-occupied", "true");
}

async function joinSpectatorWithMic(
	page: Page,
	host: RunningHost,
	name: string,
): Promise<void> {
	const res = await fetch(
		`${host.url}/api/tables/${encodeURIComponent(host.tableId)}/join`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, role: "spectator" }),
		},
	);
	expect(res.ok).toBe(true);
	const body = (await res.json()) as { token: string };
	await page.addInitScript(
		({ tableId, token, displayName }) => {
			window.localStorage.setItem(
				`clockingham:${tableId}`,
				JSON.stringify({
					tableId,
					token,
					name: displayName,
					pronouns: "",
					mic: true,
				}),
			);
		},
		{ tableId: host.tableId, token: body.token, displayName: name },
	);
	await page.goto(host.joinUrl);
	await expect(page.getByTestId("join-screen")).toBeHidden();
}

async function waitForPeers(
	page: Page,
	count: number,
	mode: Mode,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const diag = await readCommsDiagnostics(page);
				if (!diag.hasMic || diag.peers.length !== count) return false;
				return diag.peers.every((peer) =>
					mode === "direct"
						? peer.connectionState === "connected" && !peer.relayed
						: peer.relayed,
				);
			},
			{ timeout: 25_000 },
		)
		.toBe(true);
}

async function openAudioTable(
	browser: Browser,
	mode: Mode,
	tableName: string,
	seatedNames: string[],
	options: { spectatorName?: string; quietSquare?: boolean } = {},
) {
	const host = await startHost({ name: tableName, seats: 6 });
	const contexts: BrowserContext[] = [];
	const pages: Page[] = [];
	const frames = new Map<Page, Array<Record<string, unknown>>>();
	const errors: string[] = [];
	try {
		const total = seatedNames.length + (options.spectatorName ? 1 : 0);
		for (let index = 0; index < total; index += 1) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
				permissions: ["microphone"],
			});
			await context.addInitScript(installAudioOutputProbe);
			await context.addInitScript(installFakeMicTone);
			if (options.quietSquare === false) {
				await context.addInitScript(disableQuietSquareScript);
			}
			if (mode === "relayed") {
				await context.addInitScript(forceIceFailureScript);
			}
			contexts.push(context);
			const page = await context.newPage();
			const captured: Array<Record<string, unknown>> = [];
			frames.set(page, captured);
			page.on("websocket", (ws) => {
				ws.on("framereceived", (frame) => {
					try {
						const parsed = JSON.parse(String(frame.payload)) as Record<
							string,
							unknown
						>;
						if (parsed.type === "comms_audio") captured.push(parsed);
					} catch {
						// Ignore malformed frames.
					}
				});
			});
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			pages.push(page);
		}
		const seatedPages = pages.slice(0, seatedNames.length);
		for (let index = 0; index < seatedNames.length; index += 1) {
			const page = seatedPages[index];
			const name = seatedNames[index];
			if (!page || !name) throw new Error("page missing");
			await joinWithMic(page, host.joinUrl, name);
			await claimSeat(page, index + 1);
		}
		const spectatorPage = options.spectatorName
			? (pages[pages.length - 1] ?? null)
			: null;
		if (spectatorPage && options.spectatorName) {
			await joinSpectatorWithMic(spectatorPage, host, options.spectatorName);
		}
		for (const page of pages) {
			await waitForPeers(page, total - 1, mode);
		}
		return {
			host,
			seatedPages,
			spectatorPage,
			frames,
			errors,
			close: async () => {
				for (const context of contexts) await context.close();
				await host.stop();
			},
		};
	} catch (error) {
		for (const context of contexts) await context.close();
		await host.stop();
		throw error;
	}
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

	for (const mode of ["direct", "relayed"] as const) {
		test.describe(`${mode} pairs`, () => {
			test("room audio stays inside the room and the square plays quietly by default", async ({
				browser,
			}) => {
				test.setTimeout(90_000);
				const table = await openAudioTable(
					browser,
					mode,
					`Room Audio ${mode}`,
					["Ines", "Teo", "Bram"],
					{ spectatorName: "Sora" },
				);
				try {
					const [pageInes, pageTeo, pageBram] = table.seatedPages;
					const pageSora = table.spectatorPage;
					if (!pageInes || !pageTeo || !pageBram || !pageSora) {
						throw new Error("pages missing");
					}
					await roomRow(pageInes, "Tavern").click();
					await roomRow(pageTeo, "Tavern").click();
					await roomRow(pageSora, "Tavern").click();
					await expectInRoom(pageInes, "Tavern", "Ines");
					await expectInRoom(pageTeo, "Tavern", "Teo");

					await expect
						.poll(
							async () => {
								const [di, dt, db, ds] = await Promise.all([
									readCommsDiagnostics(pageInes),
									readCommsDiagnostics(pageTeo),
									readCommsDiagnostics(pageBram),
									readCommsDiagnostics(pageSora),
								]);
								const inesId = di.peerId;
								const teoId = dt.peerId;
								const bramId = db.peerId;
								const soraId = ds.peerId;
								if (!inesId || !teoId || !bramId || !soraId) return false;
								const full = (peer: PeerDiagnostics | undefined) =>
									peer?.allowed === true &&
									typeof peer.volume === "number" &&
									peer.volume >= 0.9 &&
									peer.volume <= 1;
								const quiet = (peer: PeerDiagnostics | undefined) =>
									peer?.allowed === true &&
									typeof peer.volume === "number" &&
									peer.volume > 0 &&
									peer.volume < 1 &&
									peer.volume <= 0.5;
								const off = (peer: PeerDiagnostics | undefined) =>
									peer?.allowed !== true;
								return (
									full(peerFor(di, teoId)) &&
									quiet(peerFor(di, bramId)) &&
									off(peerFor(di, soraId)) &&
									full(peerFor(dt, inesId)) &&
									quiet(peerFor(dt, bramId)) &&
									off(peerFor(dt, soraId)) &&
									full(peerFor(ds, inesId)) &&
									full(peerFor(ds, teoId)) &&
									off(peerFor(ds, bramId)) &&
									off(peerFor(db, inesId)) &&
									off(peerFor(db, teoId)) &&
									off(peerFor(db, soraId))
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					const [di, dt, ds] = await Promise.all([
						readCommsDiagnostics(pageInes),
						readCommsDiagnostics(pageTeo),
						readCommsDiagnostics(pageSora),
					]);
					const inesId = di.peerId;
					const teoId = dt.peerId;
					const soraId = ds.peerId;

					// Give the replaced send tracks a moment to settle.
					await pageInes.waitForTimeout(300);
					(table.frames.get(pageBram) ?? []).length = 0;

					// Ines's room audio reaches Teo and the listening spectator, never the square.
					await setFakeMicTone(pageInes, true);
					await resetHeard(pageTeo);
					await resetHeard(pageSora);
					await resetHeard(pageBram);
					await waitUntilHeard(pageTeo);
					await waitUntilHeard(pageSora);
					await pageTeo.waitForTimeout(400);
					const fullPeak = await maxHeard(pageTeo);
					expect(fullPeak).toBeGreaterThan(AUDIBLE_THRESHOLD);
					await expectNeverHeard(pageBram, 1_200);
					await setFakeMicTone(pageInes, false);
					await pageInes.waitForTimeout(300);

					// Teo's room audio reaches Ines and the spectator, never the square.
					await resetHeard(pageInes);
					await resetHeard(pageSora);
					await resetHeard(pageBram);
					await setFakeMicTone(pageTeo, true);
					await waitUntilHeard(pageInes);
					await waitUntilHeard(pageSora);
					await expectNeverHeard(pageBram, 1_200);
					await setFakeMicTone(pageTeo, false);
					await pageTeo.waitForTimeout(300);
					expect(
						(table.frames.get(pageBram) ?? []).filter((frame) =>
							[inesId, teoId, soraId].includes(String(frame.from)),
						),
					).toEqual([]);

					// The spectator is never heard by anyone.
					await resetHeard(pageInes);
					await resetHeard(pageTeo);
					await resetHeard(pageBram);
					await setFakeMicTone(pageSora, true);
					await Promise.all([
						expectNeverHeard(pageInes, 1_000),
						expectNeverHeard(pageTeo, 1_000),
						expectNeverHeard(pageBram, 1_000),
					]);
					await setFakeMicTone(pageSora, false);

					// The square is heard quietly by room members (setting on by default).
					await resetHeard(pageInes);
					await resetHeard(pageTeo);
					await resetHeard(pageSora);
					await setFakeMicTone(pageBram, true);
					await waitUntilHeard(pageInes, QUIET_THRESHOLD);
					await waitUntilHeard(pageTeo, QUIET_THRESHOLD);
					await pageTeo.waitForTimeout(400);
					const quietPeak = await maxHeard(pageTeo);
					expect(quietPeak).toBeGreaterThan(QUIET_THRESHOLD);
					expect(quietPeak).toBeLessThan(fullPeak * 0.7);
					await expectNeverHeard(pageSora, 1_000);
					await setFakeMicTone(pageBram, false);

					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});

			test("the square is silent in a room when the setting is off", async ({
				browser,
			}) => {
				test.setTimeout(75_000);
				const table = await openAudioTable(
					browser,
					mode,
					`Quiet Off ${mode}`,
					["Ines", "Bram"],
					{ quietSquare: false },
				);
				try {
					const [pageInes, pageBram] = table.seatedPages;
					if (!pageInes || !pageBram) throw new Error("pages missing");
					await roomRow(pageInes, "Tavern").click();
					await expectInRoom(pageInes, "Tavern", "Ines");

					await expect
						.poll(
							async () => {
								const [di, db] = await Promise.all([
									readCommsDiagnostics(pageInes),
									readCommsDiagnostics(pageBram),
								]);
								const inesId = di.peerId;
								const bramId = db.peerId;
								if (!inesId || !bramId) return false;
								const inesHearsBram = peerFor(di, bramId);
								const bramHearsInes = peerFor(db, inesId);
								return (
									inesHearsBram?.allowed !== true &&
									(typeof inesHearsBram?.volume !== "number" ||
										inesHearsBram.volume === 0) &&
									bramHearsInes?.allowed !== true
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);

					const diagInes = await readCommsDiagnostics(pageInes);
					const diagBram = await readCommsDiagnostics(pageBram);
					const bramId = diagBram.peerId;
					const inesId = diagInes.peerId;
					if (!bramId || !inesId) throw new Error("peer ids missing");

					await pageInes.waitForTimeout(300);
					(table.frames.get(pageInes) ?? []).length = 0;
					await setFakeMicTone(pageBram, true);
					await resetHeard(pageInes);
					await expectNeverHeard(pageInes, 1_500);
					await setFakeMicTone(pageBram, false);
					await pageBram.waitForTimeout(300);
					expect(
						(table.frames.get(pageInes) ?? []).filter(
							(frame) => frame.from === bramId,
						),
					).toEqual([]);

					// Leaving the room restores the square at full volume.
					await roomRow(pageInes, "square").click();
					await expectInSquare(pageInes);
					await expect
						.poll(
							async () => {
								const diag = await readCommsDiagnostics(pageInes);
								const peer = peerFor(diag, bramId);
								return (
									peer?.allowed === true &&
									typeof peer.volume === "number" &&
									peer.volume >= 0.9
								);
							},
							{ timeout: 15_000 },
						)
						.toBe(true);
					await resetHeard(pageInes);
					await setFakeMicTone(pageBram, true);
					await waitUntilHeard(pageInes);
					await setFakeMicTone(pageBram, false);

					// Room audio still never reaches the square.
					await roomRow(pageInes, "Tavern").click();
					await expectInRoom(pageInes, "Tavern", "Ines");
					await pageInes.waitForTimeout(300);
					await resetHeard(pageBram);
					await setFakeMicTone(pageInes, true);
					await expectNeverHeard(pageBram, 1_200);
					await setFakeMicTone(pageInes, false);

					expect(table.errors).toEqual([]);
				} finally {
					await table.close();
				}
			});
		});
	}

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
						maxDiffPixelRatio: 0.01,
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
