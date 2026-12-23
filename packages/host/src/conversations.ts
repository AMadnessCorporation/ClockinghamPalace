import { can, type ProjectedTableView } from "@clockingham/palace-engine";
import type { SignalingHub } from "./comms.js";
import { canHear, type HearingActor } from "./hearing.js";
import {
	type DisplayRole,
	displayRole,
	permissionActor,
	type Session,
	type Table,
	type TextView,
	type TokenRole,
} from "./index.js";

export type ConnectedPeerInfo = {
	peerId: string;
	name: string;
	role: DisplayRole;
	room: string;
	muted: boolean;
	token: string;
};

type ChatParticipant = {
	seatId: string;
	name: string;
	role: DisplayRole;
	seatNumber: number | null;
};
type ChatConversation = {
	id: string;
	members: string[];
	listeners: Set<string>;
};
type ChatRequest = {
	id: string;
	kind: "chat" | "grimoire";
	from: string;
	to: string;
	fromName: string;
	toName: string;
	expiresAt?: number;
	timer?: NodeJS.Timeout;
};
type ChatMemberView = { name: string; role: DisplayRole; seatNumber: number | null };
type ChatConversationView = {
	id: string;
	members: ChatMemberView[];
	current: boolean;
	listening?: boolean;
};
type ChatRequestView = {
	id: string;
	kind?: "chat" | "grimoire";
	direction: "incoming" | "outgoing";
	name: string;
	expiresAt?: number;
};
export type EnrichedTableView = ProjectedTableView & {
	conversations: ChatConversationView[];
	requests: ChatRequestView[];
	rooms: string[];
	text?: TextView;
};

type ConversationsDeps = {
	getTable: () => Table;
	peerInfo: Map<string, ConnectedPeerInfo>;
	signalingHub: SignalingHub;
	broadcast: () => void;
};

export function createConversations({
	getTable,
	peerInfo,
	signalingHub,
	broadcast,
}: ConversationsDeps) {
	const knownParticipants = new Map<string, ChatParticipant>();
	const conversations = new Map<string, ChatConversation>();
	let chatRequests: ChatRequest[] = [];
	const grimoireGrants = new Map<string, string>();
	let chatSeq = 0;
	const nextChatId = (prefix: string): string => {
		chatSeq += 1;
		return `${prefix}-${chatSeq}`;
	};
	const rememberParticipant = (participant: {
		seatId: string;
		name: string;
		role: TokenRole | DisplayRole;
		seatNumber: number | null;
	}): void => {
		knownParticipants.set(participant.seatId, {
			seatId: participant.seatId,
			name: participant.name,
			role: displayRole(participant),
			seatNumber: participant.seatNumber,
		});
	};
	const isNight = (): boolean =>
		getTable().publicState().phase === "night";
	const isStorytellerSeat = (seatId: string): boolean =>
		knownParticipants.get(seatId)?.role === "storyteller";
	const roomOf = (peerId: string): string =>
		peerInfo.get(peerId)?.room ?? "square";
	const conversationOfSeat = (seatId: string): ChatConversation | null => {
		for (const conversation of conversations.values()) {
			if (conversation.members.includes(seatId)) return conversation;
		}
		return null;
	};
	const allStorytellers = (conversation: ChatConversation): boolean =>
		conversation.members.length > 0 &&
		conversation.members.every(
			(seatId) => knownParticipants.get(seatId)?.role === "storyteller",
		);
	const pruneStorytellerListeners = (conversation: ChatConversation): void => {
		if (allStorytellers(conversation)) conversation.listeners.clear();
	};
	const listeningConversationOf = (seatId: string): ChatConversation | null => {
		for (const conversation of conversations.values()) {
			if (
				conversation.listeners.has(seatId) &&
				!allStorytellers(conversation)
			) {
				return conversation;
			}
		}
		return null;
	};
	const actorOf = (peerId: string): HearingActor | null => {
		const info = peerInfo.get(peerId);
		const session = info && getTable().verifySession(info.token);
		if (!info || !session) return null;
		return {
			role: displayRole(session),
			seatNumber: session.seatNumber,
			room: roomOf(peerId),
			conversationId: conversationOfSeat(session.seatId)?.id ?? null,
			listeningConversationId:
				listeningConversationOf(session.seatId)?.id ?? null,
		};
	};
	const applyCommsPolicy = (): void => {
		signalingHub.setPolicy((listener, speaker) => {
			const listening = actorOf(listener);
			const speaking = actorOf(speaker);
			if (!listening || !speaking) return false;
			return canHear(listening, speaking);
		});
	};

	const chatViewFor = (
		session: Session | null,
	): Pick<EnrichedTableView, "conversations" | "requests"> => {
		const viewerRole = session ? displayRole(session) : null;
		return {
		conversations: [...conversations.values()]
			.filter((conversation) => {
				const member = Boolean(
					session && conversation.members.includes(session.seatId),
				);
				if (allStorytellers(conversation)) return member;
				const hasStoryteller = conversation.members.some(
					(seatId) =>
						knownParticipants.get(seatId)?.role === "storyteller",
				);
				return (
					!hasStoryteller || viewerRole === "spectator" || member
				);
			})
			.map((conversation) => ({
				id: conversation.id,
				members: conversation.members
					.map((seatId) => knownParticipants.get(seatId))
					.filter(
						(member): member is ChatParticipant =>
							Boolean(member) && member?.role !== "spectator",
					)
					.map((member) => ({
						name: member.name,
						role: member.role,
						seatNumber: member.seatNumber,
					})),
				current: session
					? conversation.members.includes(session.seatId)
					: false,
				...(session &&
				viewerRole === "spectator" &&
				conversation.listeners.has(session.seatId)
					? { listening: true }
					: {}),
			})),
		requests: session
			? chatRequests.flatMap((request): ChatRequestView[] => {
					if (request.kind === "grimoire") {
						if (
							viewerRole === "spectator" &&
							request.from === session.seatId
						) {
							return [
								{
									id: request.id,
									kind: "grimoire",
									direction: "outgoing",
									name: "Storytellers",
								},
							];
						}
						if (viewerRole === "storyteller") {
							return [
								{
									id: request.id,
									kind: "grimoire",
									direction: "incoming",
									name: request.fromName,
								},
							];
						}
						return [];
					}
					if (
						request.from !== session.seatId &&
						request.to !== session.seatId
					) {
						return [];
					}
					return [
						{
							id: request.id,
							kind: "chat",
							direction:
								request.from === session.seatId
									? ("outgoing" as const)
									: ("incoming" as const),
							name:
								request.from === session.seatId
									? request.toName
									: request.fromName,
							expiresAt: request.expiresAt,
						},
					];
				})
			: [],
		};
	};

	function cleanupChatForSeat(seatId: string): void {
		removeRequestsWhere(
			(request) => request.from === seatId || request.to === seatId,
		);
		for (const conversation of [...conversations.values()]) {
			conversation.listeners.delete(seatId);
			if (!conversation.members.includes(seatId)) continue;
			conversation.members = conversation.members.filter(
				(member) => member !== seatId,
			);
			if (conversation.members.length === 0) {
				deleteConversation(conversation.id);
			} else {
				pruneStorytellerListeners(conversation);
			}
		}
	}

	function pruneMissingParticipants(): boolean {
		const present = new Set(
			getTable()
				.publicState()
				.participants.map(
					(participant) =>
						`${participant.role}:${participant.name.toLowerCase()}`,
				),
		);
		let changed = false;
		for (const participant of [...knownParticipants.values()]) {
			if (participant.role === "spectator") continue;
			if (
				present.has(
					`${participant.role}:${participant.name.toLowerCase()}`,
				)
			) {
				continue;
			}
			knownParticipants.delete(participant.seatId);
			cleanupChatForSeat(participant.seatId);
			changed = true;
		}
		return changed;
	}

	function removeRequestsWhere(
		predicate: (request: ChatRequest) => boolean,
	): void {
		const removed = chatRequests.filter(predicate);
		if (removed.length === 0) return;
		for (const request of removed) {
			if (request.timer) clearTimeout(request.timer);
		}
		chatRequests = chatRequests.filter(
			(request) => !removed.includes(request),
		);
	}

	function deleteConversation(conversationId: string): void {
		conversations.delete(conversationId);
	}

	function moveMemberToConversation(
		conversation: ChatConversation,
		seatId: string,
	): void {
		for (const other of [...conversations.values()]) {
			if (other.id === conversation.id) continue;
			if (!other.members.includes(seatId)) continue;
			other.members = other.members.filter((member) => member !== seatId);
			if (
				other.members.length === 0 ||
				(isNight() && !other.members.some(isStorytellerSeat))
			) {
				deleteConversation(other.id);
			} else pruneStorytellerListeners(other);
		}
		if (!conversation.members.includes(seatId)) {
			conversation.members.push(seatId);
		}
		pruneStorytellerListeners(conversation);
	}

	function findChatParticipant(name: string): ChatParticipant | null {
		const lowered = name.toLowerCase();
		for (const participant of knownParticipants.values()) {
			if (
				participant.role !== "spectator" &&
				participant.name.toLowerCase() === lowered
			) {
				return participant;
			}
		}
		return null;
	}

	function createChatRequest(fromSeatId: string, toSeatId: string): void {
		const from = knownParticipants.get(fromSeatId);
		const to = knownParticipants.get(toSeatId);
		if (!from || !to || fromSeatId === toSeatId) return;
		if (from.role === "spectator" || to.role === "spectator") return;
		const id = nextChatId("req");
		const expiresAt = Date.now() + 10_000;
		const timer = setTimeout(() => {
			removeRequestsWhere((request) => request.id === id);
			broadcast();
		}, 10_000);
		timer.unref?.();
		chatRequests.push({
			id,
			kind: "chat",
			from: fromSeatId,
			to: toSeatId,
			fromName: from.name,
			toName: to.name,
			expiresAt,
			timer,
		});
	}

	function createGrimoireRequest(fromSeatId: string): void {
		const from = knownParticipants.get(fromSeatId);
		if (!from || from.role !== "spectator") return;
		if (
			chatRequests.some(
				(request) =>
					request.kind === "grimoire" && request.from === fromSeatId,
			)
		) {
			return;
		}
		chatRequests.push({
			id: nextChatId("req"),
			kind: "grimoire",
			from: fromSeatId,
			to: "",
			fromName: from.name,
			toName: "",
		});
	}

	function acceptChatRequest(request: ChatRequest): void {
		const requester = knownParticipants.get(request.from);
		const target = knownParticipants.get(request.to);
		const isStorytellerChat =
			requester?.role === "storyteller" || target?.role === "storyteller";
		let conversation: ChatConversation;
		if (isStorytellerChat) {
			conversation = {
				id: nextChatId("conv"),
				members: [],
				listeners: new Set<string>(),
			};
			conversations.set(conversation.id, conversation);
		} else {
			const requesterConversation = conversationOfSeat(request.from);
			const targetConversation = conversationOfSeat(request.to);
			conversation =
				requesterConversation ??
				targetConversation ?? {
					id: nextChatId("conv"),
					members: [],
					listeners: new Set<string>(),
				};
			if (!conversations.has(conversation.id)) {
				conversations.set(conversation.id, conversation);
			}
		}
		removeRequestsWhere(
			(candidate) =>
				candidate.id === request.id ||
				candidate.to === request.to ||
				candidate.from === request.to ||
				candidate.from === request.from,
		);
		moveMemberToConversation(conversation, request.from);
		moveMemberToConversation(conversation, request.to);
	}

	function leaveCurrentConversation(seatId: string): boolean {
		const conversation = conversationOfSeat(seatId);
		if (!conversation) return false;
		conversation.members = conversation.members.filter(
			(member) => member !== seatId,
		);
		removeRequestsWhere((request) => request.from === seatId);
		if (conversation.members.length === 0) {
			deleteConversation(conversation.id);
		} else {
			pruneStorytellerListeners(conversation);
		}
		return true;
	}

	function listenToConversation(
		seatId: string,
		conversationId: string,
	): boolean {
		const conversation = conversations.get(conversationId);
		if (!conversation || allStorytellers(conversation)) return false;
		for (const other of conversations.values()) other.listeners.delete(seatId);
		conversation.listeners.add(seatId);
		return true;
	}

	function joinConversation(seatId: string, conversationId: string): boolean {
		const conversation = conversations.get(conversationId);
		if (!conversation) return false;
		if (
			allStorytellers(conversation) &&
			!conversation.members.includes(seatId)
		) {
			return false;
		}
		moveMemberToConversation(conversation, seatId);
		return true;
	}

	function clearChatState(): void {
		for (const request of chatRequests) {
			if (request.timer) clearTimeout(request.timer);
		}
		chatRequests = [];
		conversations.clear();
	}

	function endPlayerChats(): void {
		for (const conversation of [...conversations.values()]) {
			if (conversation.members.some(isStorytellerSeat)) continue;
			deleteConversation(conversation.id);
		}
		removeRequestsWhere(
			(request) =>
				request.kind === "chat" &&
				!isStorytellerSeat(request.from) &&
				!isStorytellerSeat(request.to),
		);
	}

	function grimoireAccessFor(session: Session): boolean {
		if (displayRole(session) !== "spectator") return false;
		const table = getTable();
		const phase = table.revealPhase ?? null;
		if (phase !== null && phase !== "countdown") return false;
		return grimoireGrants.get(session.seatId) === table.gameId;
	}

	function handleChatMessage(
		seatId: string,
		record: Record<string, unknown>,
	): boolean {
		const participant = knownParticipants.get(seatId);
		if (!participant) return false;
		const action = typeof record.action === "string" ? record.action : "";
		if (action === "request-grimoire") {
			if (participant.role !== "spectator") return false;
			createGrimoireRequest(seatId);
			return true;
		}
		if (participant.role === "spectator") {
			if (action === "listen" && typeof record.conversationId === "string") {
				return listenToConversation(seatId, record.conversationId);
			}
			return false;
		}
		if (action === "request") {
			const toName = typeof record.toName === "string" ? record.toName : "";
			const target = findChatParticipant(toName);
			if (!target) return false;
			if (
				!can(permissionActor(participant), "chat.request", getTable().publicState(), {
					person: toName,
				}).ok
			) {
				return false;
			}
			createChatRequest(seatId, target.seatId);
			return true;
		}
		if (action === "cancel" || action === "decline" || action === "accept") {
			const requestId =
				typeof record.requestId === "string" ? record.requestId : "";
			const request = chatRequests.find(
				(candidate) => candidate.id === requestId,
			);
			if (!request) return false;
			if (request.kind === "grimoire") {
				if (participant.role !== "storyteller") return false;
				if (action === "cancel") return false;
				removeRequestsWhere((candidate) => candidate.id === request.id);
				if (action === "accept") {
					grimoireGrants.set(request.from, getTable().gameId);
				}
				return true;
			}
			if (action === "cancel") {
				if (request.from !== seatId) return false;
				removeRequestsWhere((candidate) => candidate.id === request.id);
				return true;
			}
			if (request.to !== seatId) return false;
			if (action === "decline") {
				removeRequestsWhere((candidate) => candidate.id === request.id);
				return true;
			}
			// The host lets a storyteller accept too; chat.request carries the same night-and-role rule.
			if (
				!can(permissionActor(participant), "chat.request", getTable().publicState(), {
					person: knownParticipants.get(request.from)?.name,
				}).ok
			) {
				return false;
			}
			acceptChatRequest(request);
			return true;
		}
		if (action === "leave") return leaveCurrentConversation(seatId);
		if (action === "join" && typeof record.conversationId === "string") {
			if (
				!can(permissionActor(participant), "chat.join", getTable().publicState()).ok
			) {
				return false;
			}
			return joinConversation(seatId, record.conversationId);
		}
		return false;
	}

	return {
		rememberParticipant,
		applyCommsPolicy,
		chatViewFor,
		cleanupChatForSeat,
		pruneMissingParticipants,
		clearChatState,
		endPlayerChats,
		grimoireAccessFor,
		handleChatMessage,
	};
}
