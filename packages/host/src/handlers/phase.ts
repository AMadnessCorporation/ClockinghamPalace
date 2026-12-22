import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { CommandHandlers, HandlerContext } from "./context.js";

export function resetGame(
	ctx: Pick<HandlerContext, "state" | "rebuildFromLog" | "saveRecord">,
	scriptName?: unknown,
): void {
	const { state, rebuildFromLog, saveRecord } = ctx;
	const oldGameId = state.gameId;
	if (state.dataDir !== undefined) {
		const replayDir = join(state.dataDir, "replays");
		mkdirSync(replayDir, { recursive: true });
		writeFileSync(
			join(replayDir, `${oldGameId}.json.gz`),
			gzipSync(JSON.stringify({ gameId: oldGameId, events: state.eventLog })),
		);
	}
	state.gameId = state.bytes(9).toString("base64url");
	const trimmed = typeof scriptName === "string" ? scriptName.trim() : "";
	state.startingScript =
		trimmed.length > 0
			? { ...state.script, name: trimmed }
			: state.script;
	state.eventLog = [];
	state.baseSeatCount = state.seatCount;
	state.baseParticipantSeats = new Map(
		state.participants
			.filter((item) => item.seatNumber !== null)
			.map((item) => [item.seatId, item.seatNumber as number]),
	);
	rebuildFromLog();
	saveRecord();
}

export function createPhaseHandlers(ctx: HandlerContext): Pick<CommandHandlers, "game.new" | "phase.set" | "undo"> {
	const { state, recordEvent, withClientMessageId, findLatestAction, saveRecord, clearRevealTimer, scheduleRevealTimer, stepReveal, finishRevealCountdown } = ctx;
	return {
			"phase.set": (participant, payload, clientMessageId) => {
				const nextPhase = payload.phase;
				if (nextPhase !== "day" && nextPhase !== "night") {
					return {
						ok: false,
						code: "INVALID_PHASE",
						message: "Choose day or night.",
					};
				}
				recordEvent(
					"phase.set",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							phase: nextPhase,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				return { ok: true };
			},
			"game.new": (_participant, payload, _clientMessageId) => {
				if (state.resultShown !== true && payload.force !== true) {
					return {
						ok: false,
						code: "INVALID_VICTORY",
						message: "Show the win result before starting a new game.",
					};
				}
				if (
					payload.packId !== undefined &&
					payload.packId !== state.packInfo.packId
				) {
					return {
						ok: false,
						code: "UNKNOWN_PACK",
						message: "That pack is not installed.",
					};
				}
				resetGame(ctx, payload.scriptName);
				return { ok: true };
			},
			undo: (participant, payload, clientMessageId) => {
				const expectedSeq = payload.seq as number;
				const latest = findLatestAction();
				if (!latest) {
					return {
						ok: false,
						code: "NOTHING_TO_UNDO",
						message: "There is nothing to undo.",
					};
				}
				if (latest.seq !== expectedSeq) {
					return {
						ok: false,
						code: "UNDO_CONFLICT",
						message: "That action is no longer the latest.",
					};
				}
				if (latest.type === "seat.kick") {
					const kickEvent = state.eventLog.find(
						(event) => event.seq === expectedSeq,
					);
					const targetName =
						kickEvent && typeof kickEvent.payload.targetName === "string"
							? kickEvent.payload.targetName
							: "";
					if (
						targetName &&
						state.participants.some(
							(p) => p.name.toLowerCase() === targetName.toLowerCase(),
						)
					) {
						return {
							ok: false,
							code: "UNDO_CONFLICT",
							message: "That name is already at this table.",
						};
					}
				}
				recordEvent(
					"undo",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							revertsSeq: expectedSeq,
						},
						clientMessageId,
					),
					["storyteller"],
				);
				if (latest.type.startsWith("reveal.")) {
					clearRevealTimer();
					if (state.reveal?.phase === "countdown") {
						scheduleRevealTimer(
							Math.max(0, state.reveal.endsAt - Date.now()),
							finishRevealCountdown,
						);
					} else if (state.reveal?.phase === "revealing") {
						scheduleRevealTimer(1000, stepReveal);
					}
				}
				saveRecord();
				return { ok: true };
			},
	};
}
