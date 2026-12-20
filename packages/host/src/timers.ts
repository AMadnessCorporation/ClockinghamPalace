import type { TableState } from "./state.js";

export type TimersContext = {
	state: TableState;
	recordEvent: (
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => void;
	notifyChange: () => void;
};

export function createTimers(ctx: TimersContext) {
	const { state, recordEvent, notifyChange } = ctx;
	const clearVoteTimer = () => {
		if (state.voteTimer !== null) {
			clearTimeout(state.voteTimer);
			state.voteTimer = null;
		}
	};
	const syncVoteTimer = () => {
		const running =
			state.nomination?.locked === true &&
			state.nomination.votes !== undefined &&
			state.nomination.paused !== true &&
			state.nomination.complete !== true &&
			typeof state.nomination.turnSeat === "number";
		if (!running || !state.nomination?.votes) {
			clearVoteTimer();
			state.voteDueAt = null;
			state.lastVoteTimerKey = null;
			return;
		}
		const countedSeats = Object.entries(state.nomination.votes)
			.filter(([, vote]) => vote.counted)
			.map(([seat]) => Number(seat))
			.sort((a, b) => a - b);
		const countdownEndsAt = state.nomination.countdown?.endsAt ?? null;
		const timingKey = JSON.stringify([
			state.voteEpoch,
			state.nomination.locked,
			state.nomination.paused === true,
			state.nomination.complete === true,
			state.nomination.sweepSeat ?? null,
			state.nomination.turnSeat ?? null,
			state.nomination.yesCount ?? 0,
			countedSeats,
			countdownEndsAt,
		]);
		if (state.lastVoteTimerKey !== timingKey || state.voteDueAt === null) {
			state.voteDueAt = Date.now() + state.voteInterval * 1000;
			if (countdownEndsAt !== null) {
				state.voteDueAt = Math.max(
					state.voteDueAt,
					countdownEndsAt + state.voteInterval * 1000,
				);
			}
			state.lastVoteTimerKey = timingKey;
		}
		clearVoteTimer();
		const delay = Math.max(0, state.voteDueAt - Date.now());
		state.voteTimer = setTimeout(() => {
			state.voteTimer = null;
			if (
				state.nomination?.locked !== true ||
				state.nomination.votes === undefined ||
				state.nomination.paused === true ||
				state.nomination.complete === true ||
				typeof state.nomination.turnSeat !== "number"
			) {
				return;
			}
			const seatNumber = state.nomination.turnSeat;
			const vote = state.nomination.votes[seatNumber];
			if (!vote) return;
			const raised = vote.raised;
			let multiplier: number | null = null;
			for (const reminder of state.seatReminders.get(seatNumber) ?? []) {
				const value = reminder.effects?.voteMultiplier;
				if (typeof value === "number" && Number.isFinite(value)) {
					multiplier = (multiplier ?? 0) + value;
				}
			}
			const contribution = raised ? (multiplier ?? 1) : 0;
			const nextYesCount = (state.nomination.yesCount ?? 0) + contribution;
			recordEvent(
				"nomination.sweep",
				{
					seatNumber,
					raised,
					yesCount: nextYesCount,
					...(raised ? { count: nextYesCount } : {}),
				},
				["all"],
			);
			notifyChange();
		}, delay);
	};
	state.syncVoteTimer = syncVoteTimer;

	const clearRevealTimer = () => {
		if (state.revealTimer === null) return;
		clearTimeout(state.revealTimer);
		state.revealTimer = null;
	};

	const scheduleRevealTimer = (ms: number, callback: () => void) => {
		clearRevealTimer();
		state.revealTimer = setTimeout(() => {
			state.revealTimer = null;
			callback();
		}, ms);
	};

	const eligibleRevealSeats = (): number[] => {
		const seats: number[] = [];
		for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
			if (state.seatTokens.has(seatNumber)) seats.push(seatNumber);
		}
		return seats;
	};

	const stepReveal = () => {
		clearRevealTimer();
		if (state.reveal?.phase !== "revealing") return;
		const eligible = eligibleRevealSeats();
		const next = eligible.find(
			(seatNumber) => !state.reveal?.revealedSeats.includes(seatNumber),
		);
		if (next === undefined) {
			recordEvent("reveal.tick", { phase: "complete" }, ["all"]);
			notifyChange();
			return;
		}
		const revealedSeats = [...state.reveal.revealedSeats, next];
		const revealPhase =
			revealedSeats.length >= eligible.length ? "complete" : "revealing";
		recordEvent("reveal.tick", { seatNumber: next, phase: revealPhase }, ["all"]);
		notifyChange();
		if (state.reveal && state.reveal.phase === "revealing") {
			scheduleRevealTimer(1000, stepReveal);
		}
	};

	const finishRevealCountdown = () => {
		clearRevealTimer();
		if (state.reveal?.phase !== "countdown") return;
		if (state.timer) {
			recordEvent(
				"timer.cancel",
				{ cancelledBy: "grimoire-reveal" },
				["all"],
			);
		}
		if (state.reveal?.phase !== "countdown") return;
		recordEvent("reveal.tick", { phase: "revealing" }, ["all"]);
		stepReveal();
	};

	return {
		clearVoteTimer,
		syncVoteTimer,
		clearRevealTimer,
		scheduleRevealTimer,
		eligibleRevealSeats,
		stepReveal,
		finishRevealCountdown,
	};
}
