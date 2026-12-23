import { can } from "@clockingham/palace-engine";
import { parseAnswerShape } from "../helpers.js";
import { type Participant, permissionActor } from "../types.js";
import type { CommandHandlers, HandlerContext } from "./context.js";

const NIGHT_CARD_TEXT_LIMIT = 300;
const NIGHT_CARD_CHIP_KINDS = new Set([
	"icon",
	"card",
	"player",
	"character",
	"text",
	"grimoire",
]);

function validNightCardText(value: unknown): boolean {
	return (
		typeof value === "string" &&
		value.trim().length > 0 &&
		value.length <= NIGHT_CARD_TEXT_LIMIT
	);
}

function validNightCardMessage(value: unknown): boolean {
	if (!Array.isArray(value) || value.length === 0) return false;
	return value.every((item) => {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			return false;
		}
		const chip = item as Record<string, unknown>;
		if (typeof chip.kind !== "string" || !NIGHT_CARD_CHIP_KINDS.has(chip.kind)) {
			return false;
		}
		return chip.kind !== "text" || validNightCardText(chip.text);
	});
}

export function createNightHandlers(ctx: HandlerContext): Pick<CommandHandlers, "night-card.open" | "night-card.reply" | "night-card.send" | "recall.gong" | "seat.wake"> {
	const { state, recordEvent, withClientMessageId, permissionState } = ctx;
	return {
			"seat.wake": (participant, payload, clientMessageId) => {
				const raw = payload.seatNumbers;
				const seated = new Set(
					state.participants
						.filter((p) => p.role === "player" && p.seatNumber !== null)
						.map((p) => p.seatNumber as number),
				);
				if (
					!Array.isArray(raw) ||
					raw.length === 0 ||
					!raw.every(
						(value) =>
							typeof value === "number" &&
							Number.isInteger(value) &&
							value >= 1 &&
							value <= state.seatCount &&
							seated.has(value),
					)
				) {
					return {
						ok: false,
						code: "INVALID_SEAT",
						message: "Choose one or more seated players to wake.",
					};
				}
				recordEvent(
					"seat.wake",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							seatNumbers: raw,
						},
						clientMessageId,
					),
					["storyteller", "grimoire-access-spectators"],
				);
				return { ok: true };
			},
			"recall.gong": () => ({ ok: true }),
			"night-card.send": (participant, payload, clientMessageId) => {
				const rawNames = payload.recipientNames;
				if (
					!Array.isArray(rawNames) ||
					rawNames.length === 0 ||
					!rawNames.every((entry) => typeof entry === "string")
				) {
					return {
						ok: false,
						code: "INVALID_RECIPIENT",
						message: "Choose one or more seated players.",
					};
				}
				const recipients: Participant[] = [];
				for (const recipientName of rawNames as string[]) {
					const recipient = state.participants.find(
						(p) =>
							p.role === "player" &&
							p.seatNumber !== null &&
							p.name === recipientName,
					);
					if (!recipient) {
						return {
							ok: false,
							code: "INVALID_RECIPIENT",
							message: "Choose one or more seated players.",
						};
					}
					if (!recipients.some((p) => p.seatId === recipient.seatId)) {
						recipients.push(recipient);
					}
				}
				const rawMessage = payload.message;
				if (!validNightCardMessage(rawMessage)) {
					return {
						ok: false,
						code: "INVALID_MESSAGE",
						message: "Write a message to send.",
					};
				}
				const answerShape = parseAnswerShape(payload.answerShape);
				if (!answerShape.ok) {
					return {
						ok: false,
						code: "INVALID_MESSAGE",
						message: "Write a message to send.",
					};
				}
				const recipientPlayerIds = recipients.map((p) => p.seatId);
				recordEvent(
					"night-card.send",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							recipientPlayerIds,
							message: rawMessage,
							nightNumber: state.nightNumber,
							...(answerShape.shape
								? { answerShape: answerShape.shape }
								: {}),
						},
						clientMessageId,
					),
					["storyteller", "grimoire-access-spectators", ...recipientPlayerIds],
				);
				return { ok: true };
			},
			"night-card.open": (participant, payload, clientMessageId) => {
				const rawIds = payload.cardIds;
				if (!Array.isArray(rawIds) || rawIds.length === 0) {
					return {
						ok: false,
						code: "FORBIDDEN",
						message: "You cannot do that.",
					};
				}
				const newlyOpened: string[] = [];
				const view = permissionState(participant);
				for (const rawId of rawIds) {
					const cardId = typeof rawId === "string" ? rawId : "";
					const denied = can(
						permissionActor(participant),
						"night-card.open",
						view,
						{ cardId },
					);
					if (!denied.ok) {
						return { ok: false, code: denied.code, message: denied.message };
					}
					const card = state.nightCards.find((candidate) => candidate.id === cardId);
					if (!card) continue;
					if (
						!(card.openedBy ?? []).includes(participant.seatId) &&
						!newlyOpened.includes(card.id)
					) {
						newlyOpened.push(card.id);
					}
				}
				if (newlyOpened.length === 0) return { ok: true };
				recordEvent(
					"night-card.open",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							cardIds: newlyOpened,
						},
						clientMessageId,
					),
					["storyteller", "grimoire-access-spectators", participant.seatId],
				);
				return { ok: true };
			},
			"night-card.reply": (participant, payload, clientMessageId) => {
				const cardId =
					typeof payload.cardId === "string" ? payload.cardId : "";
				const denied = can(
					permissionActor(participant),
					"night-card.reply",
					permissionState(participant),
					{ cardId },
				);
				if (!denied.ok) {
					return { ok: false, code: denied.code, message: denied.message };
				}
				const card = state.nightCards.find((candidate) => candidate.id === cardId);
				if (!card) {
					return { ok: false, code: "FORBIDDEN", message: "You cannot do that." };
				}
				const rawMessage = payload.message;
				const replyIcons = new Set(["got-it", "yes", "no"]);
				const seatedPlayerNames = new Set(
					state.participants
						.filter((p) => p.role === "player" && p.seatNumber !== null)
						.map((p) => p.name),
				);
				const invalidAnswer = () =>
					({
						ok: false,
						code: "INVALID_ANSWER",
						message: "That reply is not valid.",
					}) as const;
				if (!Array.isArray(rawMessage) || rawMessage.length === 0) {
					return invalidAnswer();
				}
				let playerPicks = 0;
				for (const item of rawMessage) {
					if (
						typeof item !== "object" ||
						item === null ||
						Array.isArray(item)
					) {
						return invalidAnswer();
					}
					const chip = item as Record<string, unknown>;
					if (chip.kind === "icon") {
						if (
							typeof chip.icon !== "string" ||
							!replyIcons.has(chip.icon)
						) {
							return invalidAnswer();
						}
					} else if (chip.kind === "player") {
						if (
							typeof chip.name !== "string" ||
							!seatedPlayerNames.has(chip.name)
						) {
							return invalidAnswer();
						}
						if (
							card.answerShape?.notYourself === true &&
							chip.name === participant.name
						) {
							return invalidAnswer();
						}
						playerPicks += 1;
					} else if (chip.kind === "character") {
						if (
							typeof chip.name !== "string" ||
							chip.name.trim().length === 0
						) {
							return invalidAnswer();
						}
					} else if (chip.kind === "text") {
						if (!validNightCardText(chip.text)) {
							return invalidAnswer();
						}
					} else {
						return invalidAnswer();
					}
				}
				if (
					card.answerShape?.pickCount !== undefined &&
					playerPicks !== card.answerShape.pickCount
				) {
					return invalidAnswer();
				}
				recordEvent(
					"night-card.reply",
					withClientMessageId(
						{
							actorSeatId: participant.seatId,
							actorName: participant.name,
							cardId: card.id,
							message: rawMessage,
						},
						clientMessageId,
					),
					["storyteller", "grimoire-access-spectators", participant.seatId],
				);
				return { ok: true };
			},
	};
}
