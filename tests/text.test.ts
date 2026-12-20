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
		role: "player" | "spectator" | "storyteller",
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
		const sora = join("Sora", "spectator");
		const tam = join("Tam", "spectator");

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
			expect(messages.some((message) => message.text === "thread-secret")).toBe(
				false,
			);
			expect(text?.tabs).not.toContain("Ines");
			expect(text?.tabs).not.toContain("Rae");
		}

		// A non-recipient player still gets no whisper text.
		const junoText = JSON.stringify(table.textFor(juno.token));
		expect(junoText).not.toContain("whisper-secret");
		expect(junoText).not.toContain("whisper-reply");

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
});
