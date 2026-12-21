import type { TableState } from "./state.js";
import { displayRole } from "./types.js";

export type PresenceContext = {
	state: TableState;
	recordEvent: (
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => void;
	saveRecord: () => void;
	notifyChange: () => void;
};

export function createPresence(ctx: PresenceContext) {
	const { state, recordEvent, saveRecord, notifyChange } = ctx;
	const clearPresenceTimer = (
		map: Map<string, ReturnType<typeof setTimeout>>,
		seatId: string,
	) => {
		const presenceTimer = map.get(seatId);
		if (presenceTimer === undefined) return;
		clearTimeout(presenceTimer);
		map.delete(seatId);
	};
	const clearGraceTimer = (seatId: string) =>
		clearPresenceTimer(state.graceTimers, seatId);
	const clearRemovalTimer = (seatId: string) =>
		clearPresenceTimer(state.removalTimers, seatId);
	const pauseRemovalTimers = () => {
		state.removalPaused = true;
		for (const seatId of [...state.removalTimers.keys()]) clearRemovalTimer(seatId);
	};
	const scheduleRemovalTimer = (seatId: string) => {
		if (state.removalPaused) return;
		const participant = state.participants.find((p) => p.seatId === seatId);
		if (!participant) return;
		clearRemovalTimer(seatId);
		const removalTimer = setTimeout(() => {
			state.removalTimers.delete(seatId);
			if (
				state.removalPaused ||
				state.connectedSeatIds.has(seatId) ||
				!state.disconnectedSeatIds.has(seatId)
			) {
				return;
			}
			const target = state.participants.find((p) => p.seatId === seatId);
			if (!target) return;
			const payload = {
				seatId: target.seatId,
				name: target.name,
				role: displayRole(target),
				seatNumber: target.seatNumber,
			};
			state.connectedSeatIds.delete(seatId);
			state.disconnectedSeatIds.delete(seatId);
			clearGraceTimer(seatId);
			recordEvent("participant.remove", payload, ["all"]);
			saveRecord();
			notifyChange();
		}, state.disconnectRemoveMs);
		state.removalTimers.set(seatId, removalTimer);
	};
	const maybeResumeRemovalTimers = () => {
		if (!state.removalPaused || !state.tunnelsUp) return;
		if (state.connectedSeatIds.size * 2 < state.participants.length) return;
		state.removalPaused = false;
		for (const seatId of [...state.disconnectedSeatIds]) scheduleRemovalTimer(seatId);
	};
	const setParticipantConnected = (seatId: string, connected: boolean) => {
		if (!state.participants.some((p) => p.seatId === seatId)) return;
		if (connected) {
			if (state.connectedSeatIds.has(seatId)) return;
			state.connectedSeatIds.add(seatId);
			clearGraceTimer(seatId);
			clearRemovalTimer(seatId);
			state.dropWindow = state.dropWindow.filter((drop) => drop.seatId !== seatId);
			const wasDisconnected = state.disconnectedSeatIds.delete(seatId);
			if (wasDisconnected) notifyChange();
			maybeResumeRemovalTimers();
			return;
		}
		if (!state.connectedSeatIds.has(seatId)) return;
		const now = Date.now();
		state.dropWindow = state.dropWindow.filter(
			(drop) => now - drop.at <= state.disconnectGraceMs,
		);
		if (state.dropWindow.length === 0) state.dropWindowBase = state.connectedSeatIds.size;
		state.connectedSeatIds.delete(seatId);
		state.dropWindow.push({ seatId, at: now });
		if (state.dropWindow.length > state.dropWindowBase / 2) pauseRemovalTimers();
		clearRemovalTimer(seatId);
		clearGraceTimer(seatId);
		const graceTimer = setTimeout(() => {
			state.graceTimers.delete(seatId);
			if (state.connectedSeatIds.has(seatId)) return;
			const participant = state.participants.find((p) => p.seatId === seatId);
			if (!participant || state.disconnectedSeatIds.has(seatId)) return;
			state.disconnectedSeatIds.add(seatId);
			notifyChange();
			scheduleRemovalTimer(seatId);
		}, state.disconnectGraceMs);
		state.graceTimers.set(seatId, graceTimer);
	};

	const restoreDisconnected = () => {
		for (const participant of state.participants) {
			state.disconnectedSeatIds.add(participant.seatId);
			scheduleRemovalTimer(participant.seatId);
		}
	};

	return {
		clearGraceTimer,
		clearRemovalTimer,
		pauseRemovalTimers,
		maybeResumeRemovalTimers,
		setParticipantConnected,
		restoreDisconnected,
	};
}
