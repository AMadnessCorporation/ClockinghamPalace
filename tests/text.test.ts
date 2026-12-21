import { afterEach, describe, expect, it } from "vitest";
import { createTable, type Table } from "../packages/host/src/index.js";

type Joined = { token: string; seatId: string; name: string };

const tables: Table[] = [];

afterEach(() => {
	for (const table of tables.splice(0)) table.close();
});

function setup(seatCount = 6) {
	const table = createTable({ name: "Thornfield", seatCount });
	tables.push(table);
	let commandCounter = 0;
	const join = (
		name: string,
		role: "player" | "storyteller",
	): Joined => {
		const result = table.join({
			name,
			role,
			...(role === "storyteller" ? { hostToken: table.hostToken } : {}),
		});
		if (!result.ok) throw new Error(`join failed for ${name}`);
		return { token: result.token, seatId: result.participant.seatId, name };
	};
	const claim = (person: Joined, seatNumber: number) => {
		commandCounter += 1;
		const result = table.command(person.token, {
			type: "seat.claim",
			payload: { seatNumber },
			clientMessageId: `text-${commandCounter}`,
		});
		expect(result, `${person.name} claims seat ${seatNumber}`).toMatchObject({
			ok: true,
		});
	};
	return { table, join, claim };
}

describe("M1f.4 text", () => {
	it("gives every spectator read-only Public and Whispers streams with full whisper text plus writable Spectators chat, and no player thread", () => {
		const { table, join, claim } = setup();
		const ines = join("Ines", "player");
		claim(ines, 1);
		const teo = join("Teo", "player");
		claim(teo, 2);
		const juno = join("Juno", "player");
		claim(juno, 3);
		const rae = join("Rae", "storyteller");
		const sora = join("Sora", "player");
		const tam = join("Tam", "player");

		expect(
			table.sendText(ines.token, {
				channel: "public",
				text: "public-hello",
			}),
		).toEqual({ ok: true });
		expect(
			table.sendText(sora.token, {
				channel: "spectators",
				text: "spectators-hello",
			}),
		).toEqual({ ok: true });
		expect(
			table.sendText(ines.token, { to: "Teo", text: "whisper-secret" }),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(teo.token, { to: "Ines", text: "whisper-reply" }),
		).toMatchObject({ ok: true });
		expect(
			table.sendText(rae.token, { to: "Ines", text: "thread-secret" }),
		).toMatchObject({ ok: true });

		// Spectators cannot write in Public and get no thread with an individual player.
		expect(
			table.sendText(sora.token, { channel: "public", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(sora.token, { to: "Ines", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(sora.token, { to: "Rae", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });

		for (const spectator of [sora, tam]) {
			const text = table.textFor(spectator.token);
			expect(text?.tabs).toEqual(["Public", "Whispers", "Spectators"]);
			const messages = text?.messages ?? [];
			expect(
				messages.some(
					(message) =>
						message.kind === "public" &&
						message.tab === "Public" &&
						message.text === "public-hello",
				),
			).toBe(true);
			expect(
				messages.some(
					(message) =>
						message.kind === "spectators" &&
						message.tab === "Spectators" &&
						message.text === "spectators-hello",
				),
			).toBe(true);
			expect(
				messages
					.filter(
						(message) =>
							message.kind === "whisper" && message.tab === "Whispers",
					)
					.map((message) => [message.from, message.to, message.text]),
			).toEqual([
				["Ines", "Teo", "whisper-secret"],
				["Teo", "Ines", "whisper-reply"],
			]);
			expect(
				messages.find((message) => message.text === "thread-secret"),
			).toMatchObject({
				kind: "thread",
				tab: "Whispers",
				from: "Rae",
				to: "Ines",
			});
			expect(text?.tabs).not.toContain("Ines");
			expect(text?.tabs).not.toContain("Rae");
		}

		// A non-recipient player still gets no whisper or thread text.
		const junoText = JSON.stringify(table.textFor(juno.token));
		expect(junoText).not.toContain("whisper-secret");
		expect(junoText).not.toContain("whisper-reply");
		expect(junoText).not.toContain("thread-secret");

		// The storyteller still reads the whisper stream.
		const raeText = table.textFor(rae.token);
		expect(raeText?.tabs).toContain("Whispers");
		expect(
			raeText?.messages
				.filter(
					(message) => message.kind === "whisper" && message.tab === "Whispers",
				)
				.map((message) => message.text),
		).toEqual(["whisper-secret", "whisper-reply"]);
	});

	it("gives a player one thread tab per storyteller, routes each message to that storyteller, and lets every storyteller read every player thread", () => {
		const { table, join, claim } = setup();
		const ines = join("Ines", "player");
		claim(ines, 1);
		const teo = join("Teo", "player");
		claim(teo, 2);
		const juno = join("Juno", "player");
		claim(juno, 3);
		const rae = join("Rae", "storyteller");
		const quinn = join("Quinn", "storyteller");
		const sora = join("Sora", "player");

		expect(table.textFor(ines.token)?.tabs).toEqual([
			"Public",
			"Teo",
			"Rae",
			"Quinn",
		]);
		expect(table.textFor(teo.token)?.tabs).toEqual([
			"Public",
			"Ines",
			"Juno",
			"Rae",
			"Quinn",
		]);
		expect(table.textFor(juno.token)?.tabs).toEqual([
			"Public",
			"Teo",
			"Rae",
			"Quinn",
		]);
		expect(table.textFor(sora.token)?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
		]);
		expect(table.textFor(rae.token)?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
		]);
		expect(table.textFor(quinn.token)?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
		]);

		const send = (from: Joined, to: string, text: string) => {
			expect(table.sendText(from.token, { to, text })).toEqual({ ok: true });
		};
		send(ines, "Rae", "to-rae");
		send(ines, "Quinn", "to-quinn");
		send(teo, "Rae", "teo-to-rae");
		send(rae, "Ines", "rae-reply");
		send(quinn, "Ines", "quinn-reply");

		const threads = (token: string) =>
			(table.textFor(token)?.messages ?? [])
				.filter((message) => message.kind === "thread")
				.map((message) => [
					message.tab,
					message.from,
					message.to,
					message.text,
				]);
		expect(threads(ines.token)).toEqual([
			["Rae", "Ines", "Rae", "to-rae"],
			["Quinn", "Ines", "Quinn", "to-quinn"],
			["Rae", "Rae", "Ines", "rae-reply"],
			["Quinn", "Quinn", "Ines", "quinn-reply"],
		]);
		expect(threads(teo.token)).toEqual([
			["Rae", "Teo", "Rae", "teo-to-rae"],
		]);
		expect(threads(juno.token)).toEqual([]);
		expect(threads(sora.token)).toEqual([
			["Whispers", "Ines", "Rae", "to-rae"],
			["Whispers", "Ines", "Quinn", "to-quinn"],
			["Whispers", "Teo", "Rae", "teo-to-rae"],
			["Whispers", "Rae", "Ines", "rae-reply"],
			["Whispers", "Quinn", "Ines", "quinn-reply"],
		]);
		const allThreads = [
			["Ines", "Ines", "Rae", "to-rae"],
			["Ines", "Ines", "Quinn", "to-quinn"],
			["Teo", "Teo", "Rae", "teo-to-rae"],
			["Ines", "Rae", "Ines", "rae-reply"],
			["Ines", "Quinn", "Ines", "quinn-reply"],
		];
		for (const storyteller of [rae, quinn]) {
			expect(table.textFor(storyteller.token)?.tabs).toEqual([
				"Public",
				"Whispers",
				"Spectators",
				"Ines",
				"Teo",
			]);
			expect(threads(storyteller.token)).toEqual(allThreads);
		}
	});

	it("limits every text message to 300 characters with no exception", () => {
		const { table, join, claim } = setup();
		const ines = join("Ines", "player");
		claim(ines, 1);
		const teo = join("Teo", "player");
		claim(teo, 2);
		const rae = join("Rae", "storyteller");
		const quinn = join("Quinn", "storyteller");
		const sora = join("Sora", "player");
		const exact = "a".repeat(300);
		const tooLong = "a".repeat(301);
		const cases = [
			{
				label: "player public",
				token: ines.token,
				request: (text: string) => ({ channel: "public", text }),
			},
			{
				label: "storyteller public",
				token: rae.token,
				request: (text: string) => ({ channel: "public", text }),
			},
			{
				label: "spectator chat",
				token: sora.token,
				request: (text: string) => ({ channel: "spectators", text }),
			},
			{
				label: "storyteller spectator chat",
				token: rae.token,
				request: (text: string) => ({ channel: "spectators", text }),
			},
			{
				label: "player whisper",
				token: ines.token,
				request: (text: string) => ({ to: "Teo", text }),
			},
			{
				label: "player thread to Rae",
				token: ines.token,
				request: (text: string) => ({ to: "Rae", text }),
			},
			{
				label: "player thread to Quinn",
				token: teo.token,
				request: (text: string) => ({ to: "Quinn", text }),
			},
			{
				label: "storyteller thread to player",
				token: rae.token,
				request: (text: string) => ({ to: "Ines", text }),
			},
			{
				label: "storyteller thread to storyteller",
				token: rae.token,
				request: (text: string) => ({ to: "Quinn", text }),
			},
		];
		for (const { label, token, request } of cases) {
			expect(
				table.sendText(token, request(exact)),
				`${label} accepts 300 characters`,
			).toMatchObject({ ok: true });
			expect(
				table.sendText(token, request(tooLong)),
				`${label} rejects 301 characters`,
			).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
		}
		const stored = JSON.stringify([
			table.textFor(ines.token),
			table.textFor(teo.token),
			table.textFor(rae.token),
			table.textFor(quinn.token),
			table.textFor(sora.token),
		]);
		expect(stored).not.toContain(tooLong);
		expect(stored).toContain(exact);
	});

	it("gives an unseated player spectator text rules, player text rules after claiming, and spectator rules again after unseating", () => {
		const { table, join, claim } = setup();
		const ines = join("Ines", "player");
		claim(ines, 1);
		const teo = join("Teo", "player");
		claim(teo, 2);
		const rae = join("Rae", "storyteller");
		const kit = join("Kit", "player");

		// Unseated: spectator tabs, read-only Public, writable Spectators chat.
		expect(table.textFor(kit.token)?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
		]);
		expect(
			table.sendText(kit.token, { channel: "public", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(kit.token, { channel: "spectators", text: "hello" }),
		).toEqual({ ok: true });

		// Claiming a seat makes them a player with player text rules.
		claim(kit, 3);
		expect(table.textFor(kit.token)?.tabs).toEqual(["Public", "Teo", "Rae"]);
		expect(
			table.sendText(kit.token, { channel: "public", text: "hi players" }),
		).toEqual({ ok: true });
		expect(
			table.sendText(kit.token, { channel: "spectators", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(ines.token, { to: "Teo", text: "whisper-secret" }),
		).toMatchObject({ ok: true });
		expect(JSON.stringify(table.textFor(kit.token))).not.toContain(
			"whisper-secret",
		);
		expect(
			table.sendText(kit.token, { to: "Rae", text: "kit-thread" }),
		).toMatchObject({ ok: true });

		// Losing the seat makes them a spectator again.
		expect(
			table.command(rae.token, {
				type: "seat.unseat",
				payload: { seatNumber: 3 },
			}),
		).toMatchObject({ ok: true });
		const kitText = table.textFor(kit.token);
		expect(kitText?.tabs).toEqual(["Public", "Whispers", "Spectators"]);
		expect(
			(kitText?.messages ?? []).filter(
				(message) => message.tab === "Whispers" && message.kind === "thread",
			).map((message) => [message.from, message.to, message.text]),
		).toEqual([["Kit", "Rae", "kit-thread"]]);
		expect(JSON.stringify(kitText)).toContain("whisper-secret");
		expect(
			table.sendText(kit.token, { channel: "public", text: "nope" }),
		).toMatchObject({ ok: false, code: "FORBIDDEN" });
		expect(
			table.sendText(kit.token, { channel: "spectators", text: "back" }),
		).toEqual({ ok: true });
	});

	it("lets storytellers message each other directly, delivered only to the pair and spectators' whisper stream and limited to 300 characters", () => {
		const { table, join, claim } = setup();
		const ines = join("Ines", "player");
		claim(ines, 1);
		const teo = join("Teo", "player");
		claim(teo, 2);
		const rae = join("Rae", "storyteller");
		const quinn = join("Quinn", "storyteller");
		const wren = join("Wren", "storyteller");
		const sora = join("Sora", "player");

		expect(
			table.sendText(rae.token, { to: "Quinn", text: "   " }),
		).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
		expect(
			table.sendText(rae.token, { to: "Quinn", text: "a".repeat(301) }),
		).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
		expect(
			table.sendText(rae.token, { to: "Quinn", text: "co-secret-one" }),
		).toEqual({ ok: true });
		expect(
			table.sendText(quinn.token, { to: "Rae", text: "co-secret-two" }),
		).toEqual({ ok: true });

		const raeText = table.textFor(rae.token);
		expect(raeText?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
			"Quinn",
		]);
		expect(
			(raeText?.messages ?? [])
				.filter((message) => message.tab === "Quinn")
				.map((message) => [message.from, message.to, message.text]),
		).toEqual([
			["Rae", "Quinn", "co-secret-one"],
			["Quinn", "Rae", "co-secret-two"],
		]);

		const quinnText = table.textFor(quinn.token);
		expect(quinnText?.tabs).toEqual([
			"Public",
			"Whispers",
			"Spectators",
			"Rae",
		]);
		expect(
			(quinnText?.messages ?? [])
				.filter((message) => message.tab === "Rae")
				.map((message) => [message.from, message.to, message.text]),
		).toEqual([
			["Rae", "Quinn", "co-secret-one"],
			["Quinn", "Rae", "co-secret-two"],
		]);

		const soraText = table.textFor(sora.token);
		expect(soraText?.tabs).toEqual(["Public", "Whispers", "Spectators"]);
		expect(
			(soraText?.messages ?? [])
				.filter((message) => message.tab === "Whispers")
				.map((message) => [message.from, message.to, message.text]),
		).toEqual([
			["Rae", "Quinn", "co-secret-one"],
			["Quinn", "Rae", "co-secret-two"],
		]);

		for (const player of [ines, teo]) {
			const text = table.textFor(player.token);
			const messages = text?.messages ?? [];
			expect(
				messages.some(
					(message) =>
						message.text === "co-secret-one" ||
						message.text === "co-secret-two",
				),
				`${player.name} receives no storyteller-to-storyteller text`,
			).toBe(false);
		}
		const wrenText = table.textFor(wren.token);
		expect(wrenText?.tabs).toEqual(["Public", "Whispers", "Spectators"]);
		expect(JSON.stringify(wrenText)).not.toContain("co-secret-one");
		expect(JSON.stringify(wrenText)).not.toContain("co-secret-two");
	});
});
