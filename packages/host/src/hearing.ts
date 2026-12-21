export type HearingActor = {
	role: "player" | "storyteller" | "spectator";
	seatNumber: number | null;
	room: string;
	conversationId: string | null;
	listeningConversationId: string | null;
	hearSquareQuietly: boolean;
};

export const canHear = (
	listener: HearingActor,
	speaker: HearingActor,
): boolean | "quiet" => {
	const audible =
		speaker.role === "storyteller" || speaker.seatNumber !== null;
	if (!audible) return false;
	if (listener.role !== "storyteller" && listener.seatNumber === null) {
		if (listener.listeningConversationId !== null) {
			return speaker.conversationId === listener.listeningConversationId;
		}
		if (speaker.conversationId !== null) return false;
		return listener.room === speaker.room;
	}
	if (listener.conversationId !== null) {
		return speaker.conversationId === listener.conversationId;
	}
	if (speaker.conversationId !== null) return false;
	if (listener.room === speaker.room) return true;
	if (
		speaker.room === "square" &&
		listener.room !== "square" &&
		listener.hearSquareQuietly
	) {
		return "quiet";
	}
	return false;
};
