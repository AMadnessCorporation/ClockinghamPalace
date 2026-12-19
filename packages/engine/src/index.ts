export const packageName = "@clockingham/palace-engine";

export type ViewerRole = "storyteller" | "player" | "spectator" | "public";

export type CharacterType =
	| "innocent"
	| "stranger"
	| "henchman"
	| "boss-monster"
	| "drifter";

export type CharacterToken = {
	id: string;
	name: string;
	type: CharacterType;
};

export type SeatAssignment = {
	officialToken: CharacterToken;
	shownToken?: CharacterToken;
};

export type SeatReminder = {
	id: string;
	kind: "character" | "global" | "custom";
	text: string;
	sourceCharacterId?: string;
	effects?: Record<string, unknown>;
};


export type Viewer = {
	role: ViewerRole;
	seatId?: string;
	seatNumber?: number | null;
};

export type TableParticipantState = {
	seatId: string;
	name: string;
	pronouns?: string;
	role: Exclude<ViewerRole, "public">;
	seatNumber: number | null;
};

export type FullTableState = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	seatCount: number;
	participants: TableParticipantState[];
	seatTokens: Map<number, SeatAssignment>;
	seatReminders?: Map<number, SeatReminder[]>;
};

export type ProjectedParticipant = {
	name: string;
	pronouns?: string;
	role: Exclude<ViewerRole, "public">;
	seatNumber: number | null;
};

export type ProjectedSeat = {
	seatNumber: number;
	character?: CharacterToken;
	shownCharacter?: CharacterToken;
	reminders?: SeatReminder[];
};

export type ProjectedTableView = {
	tableId: string;
	gameId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	participants: ProjectedParticipant[];
	seats: ProjectedSeat[];
};

function cloneToken(token: CharacterToken): CharacterToken {
	return { id: token.id, name: token.name, type: token.type };
}

function cloneReminder(reminder: SeatReminder): SeatReminder {
	return {
		id: reminder.id,
		kind: reminder.kind,
		text: reminder.text,
		...(reminder.sourceCharacterId !== undefined
			? { sourceCharacterId: reminder.sourceCharacterId }
			: {}),
		...(reminder.effects !== undefined
			? { effects: { ...reminder.effects } }
			: {}),
	};
}

export function projectTableView(
	state: FullTableState,
	viewer: Viewer,
): ProjectedTableView {
	const seats: ProjectedSeat[] = [];
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const assignment = state.seatTokens.get(seatNumber);
		if (viewer.role !== "storyteller") {
			seats.push({ seatNumber });
			continue;
		}
		const seat: ProjectedSeat = { seatNumber };
		if (assignment) {
			seat.character = cloneToken(assignment.officialToken);
			seat.shownCharacter = cloneToken(
				assignment.shownToken ?? assignment.officialToken,
			);
		}
		const reminders = state.seatReminders?.get(seatNumber);
		if (reminders && reminders.length > 0) {
			seat.reminders = reminders.map(cloneReminder);
		}
		seats.push(seat);
	}

	return {
		tableId: state.tableId,
		gameId: state.gameId,
		name: state.name,
		scriptName: state.scriptName,
		storytellerName:
			state.participants.find((p) => p.role === "storyteller")?.name ?? null,
		seatCount: state.seatCount,
		participants: state.participants.map((p) => ({
			name: p.name,
			...(p.pronouns ? { pronouns: p.pronouns } : {}),
			role: p.role,
			seatNumber: p.seatNumber,
		})),
		seats,
	};
}
