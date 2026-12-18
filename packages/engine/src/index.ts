export const packageName = "@clockingham/palace-engine";

export type ViewerRole = "storyteller" | "player" | "spectator" | "public";

export type CharacterType =
	| "innocent"
	| "stranger"
	| "henchman"
	| "boss-monster";

export type CharacterToken = {
	id: string;
	name: string;
	type: CharacterType;
};

export type SeatAssignment = {
	officialToken: CharacterToken;
	shownToken?: CharacterToken;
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

export function projectTableView(
	state: FullTableState,
	viewer: Viewer,
): ProjectedTableView {
	let ownSeatNumber: number | null = null;
	if (viewer.role === "player") {
		ownSeatNumber = viewer.seatNumber ?? null;
		if (ownSeatNumber === null && viewer.seatId) {
			const self = state.participants.find(
				(p) => p.seatId === viewer.seatId && p.role === "player",
			);
			ownSeatNumber = self?.seatNumber ?? null;
		}
	}

	const seats: ProjectedSeat[] = [];
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const assignment = state.seatTokens.get(seatNumber);
		if (!assignment) {
			seats.push({ seatNumber });
			continue;
		}
		if (viewer.role === "storyteller") {
			seats.push({
				seatNumber,
				character: cloneToken(assignment.officialToken),
				shownCharacter: cloneToken(
					assignment.shownToken ?? assignment.officialToken,
				),
			});
		} else if (viewer.role === "player" && seatNumber === ownSeatNumber) {
			seats.push({
				seatNumber,
				character: cloneToken(
					assignment.shownToken ?? assignment.officialToken,
				),
			});
		} else {
			seats.push({ seatNumber });
		}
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
