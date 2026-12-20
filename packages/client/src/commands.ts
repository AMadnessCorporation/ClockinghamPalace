import { app } from "./state.js";

export function nextClientMessageId(): string {
	app.commandCounter += 1;
	return `${Date.now().toString(36)}-${app.commandCounter}-${Math.random()
		.toString(36)
		.slice(2, 8)}`;
}

export function seatAction(
	command: "seat.add" | "seat.remove" | "seat.claim",
	payload: Record<string, unknown> = {},
): void {
	if (!app.current || app.mutating) return;
	const clientMessageId = nextClientMessageId();
	const frame = JSON.stringify({
		type: "command",
		command,
		payload,
		clientMessageId,
	});
	app.mutating = true;
	app.pendingCommandId = clientMessageId;
	if (app.socket && app.socket.readyState === WebSocket.OPEN && app.socketReady) {
		app.socket.send(frame);
	} else {
		app.commandQueue.push(frame);
	}
}

export function sendCommand(
	command: string,
	payload: Record<string, unknown>,
): string {
	const clientMessageId = nextClientMessageId();
	if (!app.current) return clientMessageId;
	const frame = JSON.stringify({
		type: "command",
		command,
		payload,
		clientMessageId,
	});
	if (app.socket && app.socket.readyState === WebSocket.OPEN && app.socketReady) {
		app.socket.send(frame);
	} else {
		app.commandQueue.push(frame);
	}
	return clientMessageId;
}

export function sendRoom(room: string): void {
	if (app.socket?.readyState === WebSocket.OPEN) {
		app.socket.send(JSON.stringify({ type: "set_room", room }));
	}
}

export function sendChat(action: string, payload: Record<string, unknown> = {}): void {
	if (!app.current) return;
	const frame = JSON.stringify({ type: "chat", action, ...payload });
	if (app.socket && app.socket.readyState === WebSocket.OPEN && app.socketReady) {
		app.socket.send(frame);
	} else {
		app.commandQueue.push(frame);
	}
}

export function sendTextFrame(payload: Record<string, unknown>): void {
	if (!app.current) return;
	const frame = JSON.stringify({ type: "text", action: "send", ...payload });
	if (app.socket && app.socket.readyState === WebSocket.OPEN && app.socketReady) {
		app.socket.send(frame);
	} else {
		app.commandQueue.push(frame);
	}
}
