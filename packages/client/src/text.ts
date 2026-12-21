import { sendTextFrame } from "./commands.js";
import { el, isPhoneViewport } from "./dom.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type {
	PublicParticipant,
	PublicTableState,
	TextView,
} from "./types.js";

export function openTextThread(name: string): void {
	app.activeTextTab = name;
	app.textTabChosen = true;
	app.textDraft = "";
	app.focusTextInput = true;
	if (isPhoneViewport()) {
		app.sheetOpen = true;
		app.voiceTab = "text";
		app.sidebarHidden = false;
	}
	renderJoinedView();
}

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

export function lastReceivedWhisperTab(
	state: PublicTableState,
	meName: string,
): string | null {
	const tabs = new Set(state.text?.tabs ?? []);
	const messages = state.text?.messages ?? [];
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (
			message.kind === "whisper" &&
			message.from !== meName &&
			tabs.has(message.tab)
		) {
			return message.tab;
		}
	}
	return null;
}

export function updateTextFades(): void {
	const now = Date.now();
	for (const row of document.querySelectorAll<HTMLElement>(
		'[data-testid="text-message"][data-fade-timestamp]',
	)) {
		const timestamp = Number(row.dataset.fadeTimestamp);
		if (!Number.isFinite(timestamp)) continue;
		const age = now - timestamp;
		if (age >= 60_000) {
			row.remove();
			continue;
		}
		row.dataset.faded = age >= 30_000 ? "true" : "false";
	}
}

export function renderTextPanel(
	state: PublicTableState,
	me: PublicParticipant,
): HTMLElement {
	const panel = el("section", "text-section text-panel");
	panel.dataset.testid = "text-panel";
	panel.id = "text-panel";
	const panelTitle = el("h3", "text-title text-panel-title", "Text");
	panel.append(panelTitle);
	const textState = state.text;
	const tabs = textState?.tabs ?? [];
	if (app.activeTextTab === null) {
		const preferred =
			me.role === "player"
				? lastReceivedWhisperTab(state, me.name)
				: null;
		app.activeTextTab =
			preferred ??
			(tabs.includes("Public") ? "Public" : (tabs[0] ?? null));
	}
	const active = app.activeTextTab;
	const tabRow = el("div", "text-tabs");
	for (const name of tabs) {
		const tab = el("button", "text-tab", name);
		tab.type = "button";
		tab.id = `text-tab-${encodeURIComponent(name)}`;
		tab.dataset.testid = "text-tab";
		tab.dataset.tab = name;
		if (name === active) tab.dataset.current = "true";
		const unread = app.textUnread[name] ?? 0;
		if (unread > 0) {
			tab.dataset.unread = String(unread);
			tab.append(el("span", "text-tab-unread", String(unread)));
		}
		tab.addEventListener("click", () => {
			app.activeTextTab = name;
			app.textTabChosen = true;
			app.textDraft = "";
			delete app.textUnread[name];
			app.focusTextInput = true;
			renderJoinedView();
		});
		tabRow.append(tab);
	}
	panel.append(tabRow);

	const list = el("div", "text-messages");
	list.id = `text-messages-${encodeURIComponent(active ?? "")}`;
	const now = Date.now();
	for (const message of textState?.messages ?? []) {
		if (message.tab !== active) continue;
		const playerFades = me.role !== "storyteller";
		let faded = false;
		if (playerFades) {
			const age = now - message.timestamp;
			if (age >= 60_000) continue;
			faded = age >= 30_000;
		}
		const row = el("div", "text-message");
		row.id = `text-message-${encodeURIComponent(message.id)}`;
		row.dataset.testid = "text-message";
		if (message.from === me.name) row.classList.add("own");
		if (playerFades) {
			row.dataset.faded = faded ? "true" : "false";
			row.dataset.fadeTimestamp = String(message.timestamp);
		}
		if (
			active === "Whispers" &&
			(message.kind === "whisper" || message.kind === "thread")
		) {
			const from = el("span", "text-message-from");
			from.append(
				el("strong", undefined, message.from),
				document.createTextNode(" → "),
				el("strong", undefined, message.to ?? ""),
			);
			row.append(from);
		} else if (message.kind === "thread" || message.kind === "whisper") {
			const from = el("span", "text-message-from");
			from.append(
				el("strong", undefined, message.from),
				document.createTextNode(": "),
			);
			row.append(from);
		}
		row.append(el("span", "text-message-text", message.text));
		const time = el(
			"span",
			"text-message-time",
			new Date(message.timestamp).toLocaleTimeString([], {
				hour: "2-digit",
				minute: "2-digit",
			}),
		);
		time.dataset.testid = "text-message-time";
		row.append(time);
		list.append(row);
	}
	panel.append(list);

	const standardTab =
		active === null ||
		active === "Whispers" ||
		(me.role === "spectator" && active === "Public");
	const revealActive =
		state.reveal !== undefined && state.reveal.phase !== "countdown";
	if (!standardTab && active !== null && !revealActive) {
		const recipient =
			active === "Public" || active === "Spectators" ? null : active;
		const composer = el("div", "whisper-composer");
		composer.id = "whisper-composer";
		composer.dataset.testid = "whisper-composer";
		if (recipient !== null) composer.dataset.recipient = recipient;
		const labelText =
			recipient === null
				? `Message ${active}`
				: me.role === "storyteller"
					? `Message ${recipient}`
					: `Whisper to ${recipient}`;
		const label = el("label", undefined, labelText);
		const input = el("input", "whisper-input");
		input.id = "text-input";
		input.type = "text";
		input.dataset.testid = "text-input";
		input.placeholder = recipient ? `Message ${recipient}` : `Message ${active}`;
		input.setAttribute("aria-label", labelText);
		input.value = app.textDraft;
		input.setAttribute("value", app.textDraft);
		input.maxLength = 300;
		const counter = el("span", "text-character-count");
		counter.id = "text-character-count";
		counter.dataset.testid = "text-character-count";
		const updateCounter = () => {
			const length = input.value.length;
			counter.textContent = `${length}/300`;
			counter.hidden = length < 250;
		};
		updateCounter();
		input.addEventListener("input", () => {
			app.textDraft = input.value;
			updateCounter();
		});
		const send = el("button", "primary text-send", "Send");
		send.type = "button";
		send.id = "text-send";
		send.dataset.testid = "text-send";
		const submit = () => {
			const value = input.value;
			if (!value.trim() || app.activeTextTab === null) return;
			if (app.activeTextTab === "Public") {
				sendTextFrame({ channel: "public", text: value });
			} else if (app.activeTextTab === "Spectators") {
				sendTextFrame({ channel: "spectators", text: value });
			} else {
				sendTextFrame({ to: app.activeTextTab, text: value });
			}
			app.textDraft = "";
			input.value = "";
		};
		send.addEventListener("click", submit);
		input.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			submit();
		});
		composer.append(label, input, counter, send);
		panel.append(composer);
	}
	return panel;
}
