import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type StoredEvent = {
	gameId: string;
	seq: number;
	timestamp: number;
	type: string;
	payload: Record<string, unknown>;
	audience: unknown;
};

export type EventStore = {
	loadRecord: () => unknown;
	saveRecord: (record: unknown) => void;
	loadEvents: (gameId: string) => StoredEvent[];
	appendEvent: (
		gameId: string,
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => StoredEvent;
	close: () => void;
};

export function openEventStore(dataDir?: string): EventStore {
	if (dataDir !== undefined) mkdirSync(dataDir, { recursive: true });
	const db = new DatabaseSync(
		dataDir === undefined ? ":memory:" : join(dataDir, "table.sqlite"),
	);
	let closed = false;
	db.exec(`
		CREATE TABLE IF NOT EXISTS events (
			game_id TEXT NOT NULL,
			seq INTEGER NOT NULL,
			timestamp INTEGER NOT NULL,
			type TEXT NOT NULL,
			payload_json TEXT NOT NULL,
			audience_json TEXT NOT NULL,
			PRIMARY KEY (game_id, seq)
		);
		CREATE TABLE IF NOT EXISTS table_record (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			record_json TEXT NOT NULL
		);
	`);
	let lastTimestamp = 0;

	const active = (): DatabaseSync => {
		if (closed) throw new Error("Event store is closed.");
		return db;
	};

	return {
		loadRecord() {
			const row = active()
				.prepare("SELECT record_json FROM table_record WHERE id = 1")
				.get() as { record_json: string } | undefined;
			return row ? JSON.parse(row.record_json) : null;
		},
		saveRecord(record) {
			active()
				.prepare(
					"INSERT OR REPLACE INTO table_record (id, record_json) VALUES (1, ?)",
				)
				.run(JSON.stringify(record));
		},
		loadEvents(gameId) {
			const rows = active()
				.prepare(
					"SELECT game_id, seq, timestamp, type, payload_json, audience_json FROM events WHERE game_id = ? ORDER BY seq",
				)
				.all(gameId) as unknown as Array<Record<string, unknown>>;
			return rows.map((row) => {
				const timestamp = Number(row.timestamp);
				if (timestamp > lastTimestamp) lastTimestamp = timestamp;
				return {
					gameId: String(row.game_id),
					seq: Number(row.seq),
					timestamp,
					type: String(row.type),
					payload: JSON.parse(String(row.payload_json)) as Record<
						string,
						unknown
					>,
					audience: JSON.parse(String(row.audience_json)) as unknown,
				};
			});
		},
		appendEvent(gameId, type, payload, audience) {
			const handle = active();
			const nextRow = handle
				.prepare(
					"SELECT COALESCE(MAX(seq) + 1, 0) AS next FROM events WHERE game_id = ?",
				)
				.get(gameId) as { next: number };
			const seq = Number(nextRow.next);
			const timestamp = Math.max(Date.now(), lastTimestamp);
			lastTimestamp = timestamp;
			handle
				.prepare(
					"INSERT INTO events (game_id, seq, timestamp, type, payload_json, audience_json) VALUES (?, ?, ?, ?, ?, ?)",
				)
				.run(
					gameId,
					seq,
					timestamp,
					type,
					JSON.stringify(payload),
					JSON.stringify(audience),
				);
			return { gameId, seq, timestamp, type, payload, audience };
		},
		close() {
			if (closed) return;
			closed = true;
			db.close();
		},
	};
}
