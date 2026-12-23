import type { ProjectedTableView, SeatReminder } from "@clockingham/palace-engine";
import type { TableState } from "../state.js";
import type {
	AssignCharacterResult,
	ClaimSeatResult,
	CommandResult,
	Participant,
	PendingUndoAction,
	ReminderResult,
	SeatActionResult,
	UndoResult,
} from "../types.js";

export type HandlerContext = {
	state: TableState;
	recordEvent: (
		type: string,
		payload: Record<string, unknown>,
		audience: unknown,
	) => void;
	withClientMessageId: (
		payload: Record<string, unknown>,
		clientMessageId?: string,
	) => Record<string, unknown>;
	validSeat: (value: unknown) => value is number;
	seatHasGameState: (seatNumber: number) => boolean;
	occupiedPlayerSeats: () => number[];
	parsePointingEligibleSeats: (raw: unknown) => number[] | null;
	permissionState: (participant: Participant) => ProjectedTableView;
	findReminder: (
		reminderId: string,
	) => { seatNumber: number; reminder: SeatReminder } | null;
	findLatestAction: () => PendingUndoAction | null;
	saveRecord: () => void;
	rebuildFromLog: () => void;
	scheduleRevealTimer: (ms: number, callback: () => void) => void;
	clearRevealTimer: () => void;
	stepReveal: () => void;
	finishRevealCountdown: () => void;
};

export type CommandHandlers = {
		"seat.claim": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ClaimSeatResult;
		"seat.add": (
			participant: Participant,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.remove": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"character.assign": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => AssignCharacterResult;
		"bag.add": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"bag.remove": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"bag.draw": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.reorder": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.shuffle": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"bluff.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reminder.add": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"reminder.move": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"reminder.remove": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => ReminderResult;
		"phase.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.wake": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"recall.gong": () => SeatActionResult;
		"timer.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"timer.cancel": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.cancel": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.halt": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.resume": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.seat": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"reveal.all": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"night-card.send": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"night-card.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"night-card.reply": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"shroud.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"alignment.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.unseat": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.leave": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.kick": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"seat.empty": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		distribute: (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"script.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"seating.set": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"character.acknowledge": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.nominator": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.nominee": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.no-nominator": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.majority": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.secret": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.exile": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.start": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.close": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.reject": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.request": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.open": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.eligible": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.point": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.withdraw": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.countdown": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"pointing.close": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => SeatActionResult;
		"nomination.hand": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.turn-hand": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.speed": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.pause": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.restart": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.mark": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"victory.show": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"victory.hide": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"game.new": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.threshold": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.eligibility": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"nomination.correct": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		"ghost-votes": (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => CommandResult;
		undo: (
			participant: Participant,
			payload: Record<string, unknown>,
			clientMessageId?: string,
		) => UndoResult;
}
