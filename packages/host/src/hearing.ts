export type HearingActor = {
	role: "player" | "storyteller" | "spectator";
	seatNumber: number | null;
	room: string;
	conversationId: string | null;
	listeningConversationId: string | null;
};

const sharedSpace = (actor: HearingActor, listening = false): string => {
	const conversationId = listening
		? actor.listeningConversationId
		: actor.conversationId;
	return conversationId !== null
		? `conversation:${conversationId}`
		: `room:${actor.room}`;
};

export const canHear = (
	listener: HearingActor,
	speaker: HearingActor,
): boolean => {
	const audible =
		speaker.role === "storyteller" || speaker.seatNumber !== null;
	if (!audible) return false;
	if (listener.role !== "storyteller" && listener.seatNumber === null) {
		return sharedSpace(listener, true) === sharedSpace(speaker);
	}
	return sharedSpace(listener) === sharedSpace(speaker);
};
