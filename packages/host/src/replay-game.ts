import {
	type DayNominationView,
	isGameCharacter,
	type NominationState,
	type PointingState,
	type RevealState,
	type ScriptCharacter,
	type ScriptMeta,
	type TimerState,
	type VoteSeatState,
} from "@clockingham/palace-engine";
import type { StoredEvent } from "./event-store.js";
import type { ReplayDraft } from "./replay.js";
import type { TableState } from "./state.js";

export function applyGameEvent(
	draft: ReplayDraft,
	state: TableState,
	event: StoredEvent,
): boolean {
	if (event.type === "script.set") {
		const id = event.payload.scriptId;
		const name = event.payload.scriptName;
		const characters = event.payload.characters;
		if (
			typeof id === "string" &&
			typeof name === "string" &&
			Array.isArray(characters)
		) {
			const meta = event.payload.meta;
			draft.script = {
				id,
				name,
				meta:
					typeof meta === "object" && meta !== null
						? (meta as ScriptMeta)
						: null,
				characters: (characters as ScriptCharacter[]).filter(isGameCharacter),
			};
			draft.bag = [];
			draft.bluffs = [null, null, null];
			draft.seatTokens.clear();
		}
	} else if (event.type === "nomination.speed") {
		const seconds = event.payload.seconds;
		if (
			typeof seconds === "number" &&
			Number.isFinite(seconds) &&
			seconds > 0 &&
			seconds <= 60 &&
			Math.abs(seconds * 4 - Math.round(seconds * 4)) <= 1e-9
		) {
			draft.votingSpeed = seconds;
		}
	} else if (event.type === "nomination.open") {
		draft.staleNomination = false;
		draft.raisedHands.clear();
		const existing = draft.nomination as NominationState | null;
		if (!existing?.locked || existing.complete === true) {
			const nominatorSeat = Number(event.payload.nominatorSeat);
			const nomineeSeat = Number(event.payload.nomineeSeat);
			const livingSeated = state.participants.filter(
				(participant) =>
					participant.role === "player" &&
					participant.seatNumber !== null &&
					!draft.actualShrouds.has(participant.seatNumber),
			).length;
			draft.nomination = {
				nominatorSeat: Number.isInteger(nominatorSeat)
					? nominatorSeat
					: null,
				nomineeSeat: Number.isInteger(nomineeSeat) ? nomineeSeat : 1,
				noNominator: false,
				majority: Math.ceil(livingSeated / 2),
				locked: false,
			};
			draft.nominationRequests = draft.nominationRequests.filter(
				(request) => request.declined,
			);
		}
	} else if (!draft.staleNomination && event.type === "nomination.secret") {
		const current = draft.nomination as NominationState | null;
		if (
			current &&
			!current.locked &&
			typeof event.payload.enabled === "boolean"
		) {
			const next = { ...current };
			if (event.payload.enabled) next.secret = true;
			else delete next.secret;
			draft.nomination = next;
		}
	} else if (!draft.staleNomination && event.type === "nomination.exile") {
		const current = draft.nomination as NominationState | null;
		if (
			current &&
			!current.locked &&
			typeof event.payload.enabled === "boolean"
		) {
			const next = { ...current };
			if (event.payload.enabled) {
				next.exile = true;
				const allSeated = state.participants.filter(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber !== null,
				).length;
				next.majority = Math.ceil(allSeated / 2);
			} else {
				delete next.exile;
				const livingSeated = state.participants.filter(
					(participant) =>
						participant.role === "player" &&
						participant.seatNumber !== null &&
						!draft.actualShrouds.has(participant.seatNumber as number),
				).length;
				next.majority = Math.ceil(livingSeated / 2);
			}
			draft.nomination = next;
		}
	} else if (!draft.staleNomination && event.type === "nomination.nominator") {
		const current = draft.nomination as NominationState | null;
		if (current && !current.locked) {
			const seatNumber = Number(event.payload.seatNumber);
			if (Number.isInteger(seatNumber)) {
				draft.nomination = { ...current, nominatorSeat: seatNumber };
			}
		}
	} else if (!draft.staleNomination && event.type === "nomination.nominee") {
		const current = draft.nomination as NominationState | null;
		if (current && !current.locked) {
			const seatNumber = Number(event.payload.seatNumber);
			if (Number.isInteger(seatNumber)) {
				draft.nomination = { ...current, nomineeSeat: seatNumber };
			}
		}
	} else if (!draft.staleNomination && event.type === "nomination.no-nominator") {
		const current = draft.nomination as NominationState | null;
		if (current && !current.locked) {
			draft.nomination = {
				...current,
				noNominator: event.payload.enabled === true,
			};
		}
	} else if (!draft.staleNomination && event.type === "nomination.majority") {
		const current = draft.nomination as NominationState | null;
		if (current && !current.locked) {
			const majority = Number(event.payload.majority);
			if (Number.isInteger(majority) && majority > 0) {
				draft.nomination = { ...current, majority };
			}
		}
	} else if (!draft.staleNomination && event.type === "nomination.threshold") {
		const current = draft.nomination as NominationState | null;
		const threshold = Number(event.payload.threshold);
		if (
			current &&
			Number.isInteger(threshold) &&
			threshold > 0
		) {
			draft.nomination = { ...current, majority: threshold };
		}
	} else if (!draft.staleNomination && event.type === "nomination.eligibility") {
		const current = draft.nomination as NominationState | null;
		if (current) {
			const seatNumber = Number(event.payload.seatNumber);
			const eligible = event.payload.eligible === true;
			const ineligible = new Set(current.ineligibleSeats ?? []);
			if (eligible) ineligible.delete(seatNumber);
			else ineligible.add(seatNumber);
			const ineligibleSeats = [...ineligible].sort(
				(a, b) => a - b,
			);
			const next: NominationState = { ...current };
			if (ineligibleSeats.length > 0) {
				next.ineligibleSeats = ineligibleSeats;
			} else {
				delete next.ineligibleSeats;
			}
			if (
				!eligible &&
				next.votes?.[seatNumber] &&
				!next.votes[seatNumber].counted
			) {
				next.votes = {
					...next.votes,
					[seatNumber]: { raised: false, counted: false },
				};
			}
			draft.nomination = next;
		}
	} else if (!draft.staleNomination && event.type === "nomination.correct") {
		const current = draft.nomination as NominationState | null;
		const count = Number(event.payload.count);
		if (
			current?.locked &&
			Number.isInteger(count) &&
			count >= 0
		) {
			draft.nomination = { ...current, yesCount: count };
		}
	} else if (!draft.staleNomination && event.type === "nomination.start") {
		const current = draft.nomination as NominationState | null;
		if (current) {
			const votes: Record<number, VoteSeatState> = {};
			for (let seat = 1; seat <= draft.seatCount; seat += 1) {
				votes[seat] = {
					raised: current.votes?.[seat]?.raised === true,
					counted: false,
				};
			}
			const durationMs =
				typeof event.payload.durationMs === "number" &&
				Number.isFinite(event.payload.durationMs)
					? event.payload.durationMs
					: 3000;
			const startedAt =
				typeof event.payload.startedAt === "number"
					? event.payload.startedAt
					: event.timestamp;
			const endsAt =
				typeof event.payload.endsAt === "number"
					? event.payload.endsAt
					: startedAt + durationMs;
			draft.nomination = {
				...current,
				...(current.ineligibleSeats
					? { ineligibleSeats: [...current.ineligibleSeats] }
					: {}),
				locked: true,
				votes,
				sweepSeat: current.nomineeSeat,
				turnSeat: draft.clockwise(current.nomineeSeat),
				paused: false,
				complete: false,
				yesCount: 0,
				countdown: { durationMs, startedAt, endsAt },
			};
			draft.voteInterval = draft.votingSpeed;
			draft.voteEpoch += 1;
		}
	} else if (
		!draft.staleNomination &&
		(event.type === "nomination.hand" ||
			event.type === "nomination.turn-hand")
	) {
		const current = draft.nomination as NominationState | null;
		const seatNumber = Number(event.payload.seatNumber);
		if (
			Number.isInteger(seatNumber) &&
			seatNumber >= 1 &&
			seatNumber <= draft.seatCount
		) {
			if (!current && event.type === "nomination.hand") {
				if (event.payload.raised === true) {
					draft.raisedHands.set(seatNumber, true);
				} else {
					draft.raisedHands.delete(seatNumber);
				}
			} else if (
				current &&
				(event.type === "nomination.hand"
					? !current.locked || Boolean(current.votes)
					: current.locked && current.votes)
			) {
				const vote = current.votes?.[seatNumber];
				if (!current.locked || (vote && !vote.counted)) {
					draft.nomination = {
						...current,
						votes: {
							...(current.votes ?? {}),
							[seatNumber]: {
								raised: event.payload.raised === true,
								counted: false,
							},
						},
					};
				}
			}
		}
	} else if (!draft.staleNomination && event.type === "nomination.sweep") {
		const current = draft.nomination as NominationState | null;
		if (current?.locked && current.votes) {
			const seatNumber = Number(event.payload.seatNumber);
			const vote = current.votes[seatNumber];
			if (vote && !vote.counted) {
				const raised = current.ineligibleSeats?.includes(seatNumber)
					? false
					: typeof event.payload.raised === "boolean"
						? event.payload.raised
						: vote.raised;
				const fallbackYesCount =
					(current.yesCount ?? 0) + (raised ? 1 : 0);
				const yesCount =
					typeof event.payload.yesCount === "number" &&
					Number.isFinite(event.payload.yesCount)
						? event.payload.yesCount
						: fallbackYesCount;
				const count =
					typeof event.payload.count === "number" &&
					Number.isFinite(event.payload.count)
						? event.payload.count
						: yesCount;
				const countedVote: VoteSeatState = raised
					? { raised: true, counted: true, count }
					: { raised: false, counted: true };
				if (
					raised &&
					draft.actualShrouds.has(seatNumber) &&
					current.exile !== true
				) {
					draft.ghostVoteUsed.set(seatNumber, true);
					if (current.secret === true) {
						draft.pendingGhostVotes.set(seatNumber, true);
					}
				}
				const complete = seatNumber === current.nomineeSeat;
				const next = {
					...current,
					votes: {
						...current.votes,
						[seatNumber]: countedVote,
					},
					yesCount,
					sweepSeat: seatNumber,
					turnSeat: complete ? null : draft.clockwise(seatNumber),
					complete,
				};
				delete next.countdown;
				draft.nomination = next;
			}
		}
	} else if (!draft.staleNomination && event.type === "nomination.pause") {
		const current = draft.nomination as NominationState | null;
		if (current?.locked && current.votes) {
			const next = {
				...current,
				paused: event.payload.paused === true,
			};
			if (!next.paused) delete next.countdown;
			draft.nomination = next;
		}
	} else if (!draft.staleNomination && event.type === "nomination.restart") {
		const current = draft.nomination as NominationState | null;
		if (current?.locked && current.votes) {
			const votes: Record<number, VoteSeatState> = {};
			for (let seat = 1; seat <= draft.seatCount; seat += 1) {
				votes[seat] = { raised: false, counted: false };
			}
			const rest = { ...current };
			delete rest.marked;
			delete rest.countdown;
			delete rest.markApplied;
			draft.nomination = {
				...rest,
				votes,
				sweepSeat: current.nomineeSeat,
				turnSeat: draft.clockwise(current.nomineeSeat),
				paused: false,
				complete: false,
				yesCount: 0,
			};
			draft.voteEpoch += 1;
		}
	} else if (!draft.staleNomination && event.type === "nomination.mark") {
		const current = draft.nomination as NominationState | null;
		if (current?.complete) {
			const entries: DayNominationView[] = [
				...draft.dayNominations.map((entry) => ({ ...entry })),
				{
					nominatorSeat: current.nominatorSeat,
					nomineeSeat: current.nomineeSeat,
					votes: current.yesCount ?? 0,
					marked: false,
					...(current.secret === true ? { secret: true } : {}),
				},
			];
			const max = Math.max(...entries.map((entry) => entry.votes));
			const top = entries
				.map((entry, index) => (entry.votes === max ? index : -1))
				.filter((index) => index >= 0);
			const uniqueIndex = top.length === 1 ? top[0] : -1;
			draft.dayNominations = entries.map((entry, index) => ({
				...entry,
				marked: index === uniqueIndex,
			}));
			draft.dayHighest = {
				count: max,
				nomineeSeat:
					uniqueIndex === -1
						? null
						: entries[uniqueIndex].nomineeSeat,
			};
			draft.nomination = {
				...current,
				marked: uniqueIndex === entries.length - 1,
				markApplied: true,
			};
		}
	} else if (!draft.staleNomination && event.type === "nomination.close") {
		draft.nomination = null;
	} else if (!draft.staleNomination && event.type === "nomination.request") {
		const nomineeSeat = Number(event.payload.nomineeSeat);
		let nominatorSeat =
			typeof event.payload.nominatorSeat === "number"
				? event.payload.nominatorSeat
				: NaN;
		if (!Number.isInteger(nominatorSeat)) {
			const actor = state.participants.find(
				(participant) =>
					participant.seatId === event.payload.actorSeatId,
			);
			nominatorSeat = actor?.seatNumber ?? NaN;
		}
		if (
			Number.isInteger(nominatorSeat) &&
			Number.isInteger(nomineeSeat)
		) {
			draft.nominationRequests = [
				...draft.nominationRequests.filter(
					(request) =>
						!request.declined || request.nominatorSeat !== nominatorSeat,
				),
				{
					id: `nomination-request-${event.seq}`,
					nominatorSeat,
					nomineeSeat,
				},
			];
		}
	} else if (event.type === "nomination.reject") {
		const requestId = event.payload.requestId;
		draft.nominationRequests = draft.nominationRequests.map((request) =>
			request.id === requestId && !request.declined
				? { ...request, declined: true }
				: request,
		);
	} else if (event.type === "ghost-votes") {
		const action = event.payload.action;
		if (action === "return") {
			const seatNumber = Number(event.payload.seatNumber);
			draft.ghostVoteUsed.delete(seatNumber);
			draft.pendingGhostVotes.delete(seatNumber);
		} else if (action === "return-all") {
			draft.ghostVoteUsed.clear();
			draft.pendingGhostVotes.clear();
		} else if (action === "move") {
			const seatNumber = Number(event.payload.seatNumber);
			const targetSeat = Number(event.payload.targetSeat);
			if (draft.ghostVoteUsed.has(seatNumber)) {
				draft.ghostVoteUsed.delete(seatNumber);
				draft.ghostVoteUsed.set(targetSeat, true);
			}
			if (draft.pendingGhostVotes.has(seatNumber)) {
				draft.pendingGhostVotes.delete(seatNumber);
				draft.pendingGhostVotes.set(targetSeat, true);
			}
		}
	} else if (event.type === "seat.unseat") {
		const seatNumber = Number(event.payload.seatNumber);
		for (const participant of state.participants) {
			if (participant.seatNumber === seatNumber) {
				draft.moveSeatNightCards(participant.seatId, `seat:${seatNumber}`);
				participant.seatNumber = null;
			}
		}
		draft.acknowledgements.delete(seatNumber);
		draft.notices.delete(seatNumber);
		draft.awakeSeats.delete(seatNumber);
		draft.raisedHands.delete(seatNumber);
		if (draft.lastWokenSeat === seatNumber) draft.lastWokenSeat = null;
		draft.clearNominationAtSeat(seatNumber);
	} else if (event.type === "participant.remove") {
		const removedSeatId =
			typeof event.payload.seatId === "string"
				? event.payload.seatId
				: "";
		const seatNumber =
			typeof event.payload.seatNumber === "number"
				? event.payload.seatNumber
				: null;
		if (seatNumber !== null) {
			draft.moveSeatNightCards(removedSeatId, `seat:${seatNumber}`);
		}
		const index = state.participants.findIndex((p) => p.seatId === removedSeatId);
		if (index >= 0) state.participants.splice(index, 1);
		if (seatNumber !== null) {
			draft.acknowledgements.delete(seatNumber);
			draft.notices.delete(seatNumber);
			draft.awakeSeats.delete(seatNumber);
			draft.raisedHands.delete(seatNumber);
			if (draft.lastWokenSeat === seatNumber) draft.lastWokenSeat = null;
			draft.clearNominationAtSeat(seatNumber);
		}
	} else if (event.type === "seat.empty") {
		const seatNumber = Number(event.payload.seatNumber);
		for (const participant of state.participants) {
			if (participant.seatNumber === seatNumber) {
				participant.seatNumber = null;
			}
		}
		draft.seatTokens.delete(seatNumber);
		draft.seatReminders.delete(seatNumber);
		draft.actualShrouds.delete(seatNumber);
		draft.publishedShrouds.delete(seatNumber);
		draft.ghostVoteUsed.delete(seatNumber);
		draft.pendingGhostVotes.delete(seatNumber);
		draft.raisedHands.delete(seatNumber);
		draft.alignments.delete(seatNumber);
		draft.acknowledgements.delete(seatNumber);
		draft.notices.delete(seatNumber);
		draft.awakeSeats.delete(seatNumber);
		if (draft.lastWokenSeat === seatNumber) draft.lastWokenSeat = null;
		draft.clearNominationAtSeat(seatNumber);
	} else if (event.type === "timer.start") {
		const durationMs =
			typeof event.payload.durationMs === "number"
				? event.payload.durationMs
				: 0;
		const startedAt =
			typeof event.payload.startedAt === "number"
				? event.payload.startedAt
				: event.timestamp;
		const sound = event.payload.sound !== false;
		const pauseDuringNominations =
			event.payload.pauseDuringNominations !== false;
		const title =
			typeof event.payload.title === "string" &&
			event.payload.title !== ""
				? event.payload.title
				: undefined;
		const endsAtRaw = event.payload.endsAt;
		const plannedEnd =
			typeof endsAtRaw === "number"
				? endsAtRaw
				: startedAt + durationMs;
		const pausedNow = draft.timerHeld && pauseDuringNominations;
		draft.timer = {
			...(title ? { title } : {}),
			durationMs,
			startedAt,
			endsAt: pausedNow ? null : plannedEnd,
			remainingMs: pausedNow
				? durationMs
				: Math.max(0, plannedEnd - startedAt),
			sound,
			pauseDuringNominations,
		};
	} else if (event.type === "timer.cancel") {
		draft.timer = null;
	} else if (event.type === "timer.hold") {
		draft.timerHeld = event.payload.held === true;
		const activeTimer = draft.timer as TimerState | null;
		if (
			activeTimer &&
			draft.timerHeld &&
			activeTimer.endsAt !== null &&
			activeTimer.pauseDuringNominations
		) {
			draft.timer = {
				...activeTimer,
				remainingMs: Math.max(
					0,
					activeTimer.endsAt - event.timestamp,
				),
				endsAt: null,
			};
		} else if (
			activeTimer &&
			!draft.timerHeld &&
			activeTimer.endsAt === null
		) {
			draft.timer = {
				...activeTimer,
				endsAt:
					event.timestamp + activeTimer.remainingMs,
			};
		}
	} else if (event.type === "pointing.open") {
		const eligibleSeats = Array.isArray(event.payload.eligibleSeats)
			? event.payload.eligibleSeats
					.filter(
						(value): value is number =>
							typeof value === "number" &&
							Number.isInteger(value),
					)
					.sort((a, b) => a - b)
			: [];
		draft.pointing = {
			eligibleSeats,
			points: [],
			startedBy:
				typeof event.payload.actorName === "string"
					? event.payload.actorName
					: "",
		};
	} else if (event.type === "pointing.eligible") {
		const currentPointing = draft.pointing as PointingState | null;
		if (currentPointing && !currentPointing.countdown) {
			const eligibleSeats = Array.isArray(event.payload.eligibleSeats)
				? event.payload.eligibleSeats
						.filter(
							(value): value is number =>
								typeof value === "number" &&
								Number.isInteger(value),
						)
						.sort((a, b) => a - b)
				: [];
			draft.pointing = {
				eligibleSeats,
				points: currentPointing.points.filter((point) =>
					eligibleSeats.includes(point.seatNumber),
				),
				startedBy: currentPointing.startedBy,
			};
		}
	} else if (event.type === "pointing.point") {
		const seatNumber = Number(event.payload.seatNumber);
		const targetSeat = Number(event.payload.targetSeat);
		const currentPointing = draft.pointing as PointingState | null;
		if (
			currentPointing &&
			Number.isInteger(seatNumber) &&
			Number.isInteger(targetSeat) &&
			!(currentPointing.countdown &&
				event.timestamp >= currentPointing.countdown.endsAt)
		) {
			const points = currentPointing.points
				.filter((point) => point.seatNumber !== seatNumber)
				.concat([{ seatNumber, targetSeat }]);
			points.sort((a, b) => a.seatNumber - b.seatNumber);
			draft.pointing = {
				eligibleSeats: currentPointing.eligibleSeats,
				points,
				startedBy: currentPointing.startedBy,
				...(currentPointing.countdown
					? { countdown: currentPointing.countdown }
					: {}),
			};
		}
	} else if (event.type === "pointing.withdraw") {
		const seatNumber = Number(event.payload.seatNumber);
		const currentPointing = draft.pointing as PointingState | null;
		if (
			currentPointing &&
			Number.isInteger(seatNumber) &&
			!(currentPointing.countdown &&
				event.timestamp >= currentPointing.countdown.endsAt)
		) {
			draft.pointing = {
				eligibleSeats: currentPointing.eligibleSeats,
				points: currentPointing.points.filter(
					(point) => point.seatNumber !== seatNumber,
				),
				startedBy: currentPointing.startedBy,
				...(currentPointing.countdown
					? { countdown: currentPointing.countdown }
					: {}),
			};
		}
	} else if (event.type === "pointing.countdown") {
		const durationMs = Number(event.payload.durationMs);
		const startedAt = Number(event.payload.startedAt);
		const endsAt = Number(event.payload.endsAt);
		const currentPointing = draft.pointing as PointingState | null;
		if (
			currentPointing &&
			!currentPointing.countdown &&
			Number.isFinite(durationMs) &&
			Number.isFinite(startedAt) &&
			Number.isFinite(endsAt)
		) {
			draft.pointing = {
				eligibleSeats: currentPointing.eligibleSeats,
				points: currentPointing.points,
				startedBy: currentPointing.startedBy,
				countdown: { durationMs, startedAt, endsAt },
			};
		}
	} else if (event.type === "pointing.close") {
		draft.pointing = null;
	} else if (event.type === "victory.show") {
		draft.resultShown = true;
		const winner = event.payload.winner;
		const actorName =
			typeof event.payload.actorName === "string"
				? event.payload.actorName
				: "";
		if (winner === "good" || winner === "evil") {
			draft.victory = {
				winner,
				title: state.packInfo.victory[winner],
				announcedBy: actorName,
			};
		}
	} else if (event.type === "victory.hide") {
		draft.victory = null;
	} else if (event.type === "reveal.start") {
		const countdownMs =
			typeof event.payload.countdownMs === "number"
				? event.payload.countdownMs
				: 3000;
		const startedAt =
			typeof event.payload.startedAt === "number"
				? event.payload.startedAt
				: event.timestamp;
		const endsAt =
			typeof event.payload.endsAt === "number"
				? event.payload.endsAt
				: startedAt + countdownMs;
		draft.reveal = {
			phase: "countdown",
			countdownMs,
			startedAt,
			endsAt,
			revealedSeats: [],
		};
	} else if (event.type === "reveal.cancel") {
		draft.reveal = null;
	} else if (event.type === "reveal.halt") {
		const current = draft.reveal as RevealState | null;
		if (current) draft.reveal = { ...current, phase: "halted" };
	} else if (event.type === "reveal.resume") {
		const current = draft.reveal as RevealState | null;
		if (current) draft.reveal = { ...current, phase: "revealing" };
	} else if (event.type === "reveal.seat") {
		const current = draft.reveal as RevealState | null;
		if (current) {
			const seatNumber = Number(event.payload.seatNumber);
			const revealedSeats =
				Number.isInteger(seatNumber) &&
				seatNumber >= 1 &&
				seatNumber <= draft.seatCount &&
				!current.revealedSeats.includes(seatNumber)
					? [...current.revealedSeats, seatNumber].sort(
							(a, b) => a - b,
						)
					: current.revealedSeats;
			const revealPhase =
				event.payload.phase === "complete" ||
				event.payload.phase === "revealing" ||
				event.payload.phase === "halted"
					? event.payload.phase
					: current.phase;
			draft.reveal = { ...current, phase: revealPhase, revealedSeats };
		}
	} else if (event.type === "reveal.all") {
		const current = draft.reveal as RevealState | null;
		if (current) {
			const allSeats: number[] = [];
			for (let seatNumber = 1; seatNumber <= draft.seatCount; seatNumber += 1) {
				if (draft.seatTokens.has(seatNumber)) allSeats.push(seatNumber);
			}
			draft.reveal = { ...current, phase: "complete", revealedSeats: allSeats };
		}
	} else if (event.type === "reveal.tick") {
		const current = draft.reveal as RevealState | null;
		if (current) {
			const seatNumber = Number(event.payload.seatNumber);
			const revealedSeats =
				event.payload.seatNumber !== undefined &&
				Number.isInteger(seatNumber) &&
				seatNumber >= 1 &&
				seatNumber <= draft.seatCount &&
				!current.revealedSeats.includes(seatNumber)
					? [...current.revealedSeats, seatNumber].sort(
							(a, b) => a - b,
						)
					: current.revealedSeats;
			const revealPhase =
				event.payload.phase === "complete" ||
				event.payload.phase === "revealing" ||
				event.payload.phase === "halted"
					? event.payload.phase
					: current.phase;
			draft.reveal = { ...current, phase: revealPhase, revealedSeats };
		}
	} else if (event.type === "seat.kick") {
		const seatNumber = Number(event.payload.seatNumber);
		const targetSeatId =
			typeof event.payload.targetSeatId === "string"
				? event.payload.targetSeatId
				: "";
		const index = state.participants.findIndex((p) =>
			targetSeatId
				? p.seatId === targetSeatId
				: p.seatNumber === seatNumber,
		);
		const removed = index >= 0 ? state.participants[index] : null;
		if (index >= 0) state.participants.splice(index, 1);
		const targetName =
			typeof event.payload.targetName === "string"
				? event.payload.targetName
				: (removed?.name ?? "");
		if (targetName) {
			const key = targetName.toLowerCase();
			const previous = draft.kicked.get(key);
			if (previous === undefined || event.timestamp > previous) {
				draft.kicked.set(key, event.timestamp);
			}
		}
		draft.acknowledgements.delete(seatNumber);
		draft.notices.delete(seatNumber);
		draft.awakeSeats.delete(seatNumber);
		draft.raisedHands.delete(seatNumber);
		if (draft.lastWokenSeat === seatNumber) draft.lastWokenSeat = null;
		draft.clearNominationAtSeat(seatNumber);
	} else {
		return false;
	}
	return true;
}
