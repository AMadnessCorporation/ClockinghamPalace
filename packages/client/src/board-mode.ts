import { pointingFrozen } from "./nominations.js";
import { isOpen } from "./overlays.js";
import { app } from "./state.js";
import type { PublicTableState } from "./types.js";

export type BoardMode =
	| "normal"
	| "night-pick"
	| "nominate"
	| "vote"
	| "point"
	| "reveal";

export type SeatClickDecision =
	| { kind: "none" }
	| { kind: "swallow" }
	| { kind: "claim"; seatNumber: number }
	| { kind: "night-pick"; name: string }
	| { kind: "player-menu"; seatNumber: number }
	| { kind: "storyteller-menu"; seatNumber: number }
	| { kind: "nomination-pick"; seatNumber: number }
	| { kind: "reveal-seat"; seatNumber: number }
	| { kind: "point"; targetSeat: number }
	| { kind: "withdraw-point" };

function mySeatNumber(state: PublicTableState): number | null {
	return (
		state.participants.find(
			(participant) =>
				participant.name === app.current?.name &&
				participant.role === app.current?.role,
		)?.seatNumber ?? null
	);
}

export function currentBoardMode(role: "storyteller" | "player"): BoardMode {
	const state = app.current?.state;
	if (role === "storyteller") {
		if (state?.reveal && state.reveal.phase !== "countdown") return "reveal";
		if (app.nominationPick) return "nominate";
		if (state?.nomination) return "vote";
		return "normal";
	}
	if (app.playerNightPickMode && isOpen("player-night-card")) {
		return "night-pick";
	}
	if (!state) return "normal";
	const pointing = state.pointing;
	const seat = mySeatNumber(state);
	if (
		pointing &&
		seat !== null &&
		pointing.eligibleSeats.includes(seat) &&
		!pointingFrozen(pointing)
	) {
		return "point";
	}
	if (state.nomination) return "vote";
	return "normal";
}

export function decideSeatClick(
	role: "storyteller" | "player",
	seatNumber: number,
	occupied: boolean,
): SeatClickDecision {
	if (role === "storyteller") {
		if (currentBoardMode("storyteller") === "reveal") {
			const revealed =
				app.current?.state.reveal?.revealedSeats.includes(seatNumber) === true;
			if (!revealed) return { kind: "reveal-seat", seatNumber };
		}
		if (app.nominationPick) return { kind: "nomination-pick", seatNumber };
		return { kind: "storyteller-menu", seatNumber };
	}
	if (!occupied) {
		return currentBoardMode("player") === "night-pick"
			? { kind: "swallow" }
			: { kind: "claim", seatNumber };
	}
	const state = app.current?.state;
	if (!state) return { kind: "none" };
	const occupant = state.participants.find(
		(participant) =>
			participant.role === "player" && participant.seatNumber === seatNumber,
	);
	if (!occupant) return { kind: "none" };
	const mode = currentBoardMode("player");
	if (mode === "night-pick") return { kind: "night-pick", name: occupant.name };
	const me = mySeatNumber(state);
	if (me === seatNumber) return { kind: "player-menu", seatNumber };
	const pointing = state.pointing;
	if (mode === "point" && pointing) {
		const mine = pointing.points.find((point) => point.seatNumber === me);
		if (mine && mine.targetSeat === seatNumber) {
			return { kind: "withdraw-point" };
		}
		return { kind: "point", targetSeat: seatNumber };
	}
	if (pointing && me !== null && pointing.eligibleSeats.includes(me)) {
		// The round is frozen (otherwise the mode would be point): the click is ignored.
		return { kind: "none" };
	}
	return { kind: "player-menu", seatNumber };
}
