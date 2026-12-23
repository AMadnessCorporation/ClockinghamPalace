import {
	type FullTableState,
	projectPointing,
	projectTableView,
	projectTimer,
	tokenFor,
} from "@clockingham/palace-engine";
import type { TableState } from "./state.js";
import type { Participant, Session } from "./types.js";
import { displayRole, isSpectator } from "./types.js";

export function seatHasGameState(state: TableState, seatNumber: number): boolean {
	return (
		state.seatTokens.has(seatNumber) ||
		(state.seatReminders.get(seatNumber)?.length ?? 0) > 0 ||
		state.actualShrouds.has(seatNumber) ||
		state.publishedShrouds.has(seatNumber) ||
		state.ghostVoteUsed.has(seatNumber) ||
		state.pendingGhostVotes.has(seatNumber) ||
		state.seatAlignments.has(seatNumber) ||
		state.nightCards.some((card) =>
			card.recipientPlayerIds.includes(`seat:${seatNumber}`),
		)
	);
}

export type ViewsContext = {
	state: TableState;
	verifySession: (token: string) => Session | null;
};

export function createViews(ctx: ViewsContext) {
	const { state, verifySession } = ctx;
	const project = (
		participant: Participant,
		options?: { grimoireAccess?: boolean; rawGhostVotes?: boolean },
	) => {
		const seatShrouds = new Map<
			number,
			{ shrouded: boolean; published: boolean }
		>();
		for (const seatNumber of state.actualShrouds.keys()) {
			seatShrouds.set(seatNumber, {
				shrouded: true,
				published: state.publishedShrouds.has(seatNumber),
			});
		}
		for (const seatNumber of state.publishedShrouds.keys()) {
			if (!seatShrouds.has(seatNumber)) {
				seatShrouds.set(seatNumber, {
					shrouded: false,
					published: true,
				});
			}
		}
		const visibleGhostVotes = new Map(state.ghostVoteUsed);
		for (const seatNumber of state.pendingGhostVotes.keys()) {
			visibleGhostVotes.delete(seatNumber);
		}
		const fullState: FullTableState = {
			tableId: state.tableId,
			gameId: state.gameId,
			name: state.name,
			scriptName: state.scriptName,
			seatCount: state.seatCount,
			participants: state.participants.map((p) => ({
				...p,
				role: displayRole(p),
				...(state.disconnectedSeatIds.has(p.seatId)
					? { disconnected: true }
					: {}),
			})),
			seatTokens: state.seatTokens,
			seatReminders: state.seatReminders,
			characters: state.script.characters.map(tokenFor),
			phase: state.phase,
			gameStarted: state.gameStarted,
			locked: state.locked,
			grimoireAccess: state.grimoireAccess,
			seatShrouds,
			ghostVoteUsed: options?.rawGhostVotes ? state.ghostVoteUsed : visibleGhostVotes,
			seatAlignments: state.seatAlignments,
			setup: { bag: state.bag, bluffs: state.bluffs },
			distributed: state.distributed,
			seatingLocked: state.seatingLocked,
			seatAcknowledgements: state.seatAcknowledgements,
			seatNotices: state.seatNotices,
			awakeSeats: state.awakeSeats,
			lastWokenSeat: state.lastWokenSeat,
			nightNumber: state.nightNumber,
			nightCards: state.nightCards,
			votingSpeed: state.votingSpeed,
			...(state.nomination ? { nomination: state.nomination } : {}),
			...(state.nominationRequests.length > 0 ? { nominationRequests: state.nominationRequests } : {}),
			...(state.dayNominations.length > 0 ? { dayNominations: state.dayNominations } : {}),
			...(state.dayHighest ? { dayHighest: state.dayHighest } : {}),
			...(state.raisedHands.size > 0
				? {
						raisedHands: [...state.raisedHands.keys()].sort(
							(a, b) => a - b,
						),
					}
				: {}),
			...(state.timer ? { timer: projectTimer(state.timer, Date.now()) } : {}),
			...(state.pointing
				? { pointing: projectPointing(state.pointing, Date.now()) }
				: {}),
			...(state.victory ? { victory: state.victory } : {}),
			resultShown: state.resultShown,
			...(state.reveal ? { reveal: { ...state.reveal, revealedSeats: [...state.reveal.revealedSeats] } } : {}),
		};
		const viewerRole = displayRole(participant);
		const view = projectTableView(fullState, {
			role: viewerRole,
			seatId: participant.seatId,
			seatNumber: participant.seatNumber,
			...(options?.grimoireAccess ? { grimoireAccess: true } : {}),
		});
		for (const seat of view.seats) {
			const occupied = view.participants.some(
				(p) => p.role === "player" && p.seatNumber === seat.seatNumber,
			);
			if (
				viewerRole !== "storyteller" &&
				!occupied &&
				seatHasGameState(state, seat.seatNumber)
			) {
				seat.claimable = true;
			}
		}
		return view;
	};
	return {
		viewFor(token: string, options?: { grimoireAccess?: boolean }) {
			const session = verifySession(token);
			if (!session) return null;
			return project(session, options);
		},
		// Permission checks need raw ghost-vote flags: a secret-vote ghost vote is hidden from views but still blocks a raise.
		viewForParticipant(participant: Participant) {
			return project(participant, { rawGhostVotes: true });
		},
		publicState() {
			return {
				tableId: state.tableId,
				name: state.name,
				scriptName: state.scriptName,
				storytellerName:
					state.participants.find((p) => p.role === "storyteller")?.name ?? null,
				seatCount: state.seatCount,
				phase: state.phase,
				locked: state.locked,
				seatingLocked: state.seatingLocked,
				participants: state.participants
					.filter((p) => !isSpectator(p))
					.map((p) => ({
						name: p.name,
						...(p.pronouns ? { pronouns: p.pronouns } : {}),
						role: displayRole(p),
						seatNumber: p.seatNumber,
						...(state.disconnectedSeatIds.has(p.seatId)
							? { disconnected: true }
							: {}),
					})),
			};
		},
	};
}
