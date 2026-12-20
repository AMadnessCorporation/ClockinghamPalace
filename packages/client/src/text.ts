import { app } from "./state.js";
import type { TextView } from "./types.js";

export function syncIncomingText(nextText: TextView | undefined): void {
	if (!app.current || !nextText) return;
	for (const message of nextText.messages) {
		if (app.seenTextMessageIds.has(message.id)) continue;
		app.seenTextMessageIds.add(message.id);
		if (message.from === app.current.name) continue;
		if (message.tab !== app.activeTextTab) {
			app.textUnread[message.tab] = (app.textUnread[message.tab] ?? 0) + 1;
		}
	}
}
