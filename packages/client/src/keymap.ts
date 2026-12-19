export type KeymapAction =
	| "raise-hand"
	| "open-chat"
	| "accept-request-1"
	| "accept-request-2"
	| "accept-request-3"
	| "leave-chat"
	| "show-square"
	| "toggle-phase"
	| "show-night-info"
	| "characters"
	| "night-order"
	| "users"
	| "settings"
	| "shortcuts"
	| "timer"
	| "recall"
	| "reveal-grimoire"
	| "victory"
	| "nominations"
	| "deafen"
	| "mute"
	| "camera"
	| "leave"
	| "fullscreen"
	| "gather-players"
	| "select-edition"
	| "read-rules"
	| "regular-or-house-rule"
	| "select-characters"
	| "focus-text"
	| "close-popup";

export type KeyBinding = {
	code: string;
	role: "player" | "storyteller" | "spectator" | "all";
	action: KeymapAction;
	description: string;
};

export const KEY_BINDINGS: readonly KeyBinding[] = [
	{
		code: "Space",
		role: "all",
		action: "raise-hand",
		description: "Raise or lower hand; storyteller: mark the player during a vote",
	},
	{ code: "Enter", role: "all", action: "open-chat", description: "Open a chat" },
	{
		code: "Digit1",
		role: "all",
		action: "accept-request-1",
		description: "Accept waiting chat request 1",
	},
	{
		code: "Digit2",
		role: "all",
		action: "accept-request-2",
		description: "Accept waiting chat request 2",
	},
	{
		code: "Digit3",
		role: "all",
		action: "accept-request-3",
		description: "Accept waiting chat request 3",
	},
	{
		code: "Backspace",
		role: "all",
		action: "leave-chat",
		description: "Leave chat",
	},
	{ code: "KeyT", role: "all", action: "show-square", description: "Show square" },
	{
		code: "KeyN",
		role: "storyteller",
		action: "toggle-phase",
		description: "Toggle night phase",
	},
	{
		code: "KeyN",
		role: "player",
		action: "show-night-info",
		description: "Show tonight's night info",
	},
	{ code: "KeyC", role: "all", action: "characters", description: "Characters" },
	{ code: "KeyO", role: "all", action: "night-order", description: "Night order" },
	{ code: "KeyU", role: "all", action: "users", description: "Users" },
	{ code: "KeyQ", role: "all", action: "settings", description: "Settings" },
	{ code: "Slash", role: "all", action: "shortcuts", description: "Shortcuts" },
	{ code: "KeyZ", role: "storyteller", action: "timer", description: "Set timer" },
	{
		code: "KeyR",
		role: "storyteller",
		action: "recall",
		description: "Recall everyone (gong)",
	},
	{
		code: "KeyG",
		role: "storyteller",
		action: "reveal-grimoire",
		description: "Reveal grimoire",
	},
	{
		code: "KeyW",
		role: "storyteller",
		action: "victory",
		description: "Victory reveal",
	},
	{ code: "KeyV", role: "all", action: "nominations", description: "Nominations" },
	{ code: "KeyD", role: "all", action: "deafen", description: "Deafen" },
	{
		code: "Period",
		role: "all",
		action: "mute",
		description: "Mute microphone or push to talk",
	},
	{ code: "Comma", role: "all", action: "camera", description: "Toggle camera" },
	{ code: "KeyL", role: "all", action: "leave", description: "Leave session" },
	{ code: "F11", role: "all", action: "fullscreen", description: "Fullscreen" },
	{
		code: "Digit1",
		role: "storyteller",
		action: "gather-players",
		description: "Gather players (seats)",
	},
	{
		code: "Digit2",
		role: "storyteller",
		action: "select-edition",
		description: "Select edition",
	},
	{
		code: "Digit3",
		role: "storyteller",
		action: "read-rules",
		description: "Read the rules",
	},
	{
		code: "Digit4",
		role: "storyteller",
		action: "regular-or-house-rule",
		description: "Add a Regular or House Rule",
	},
	{
		code: "Digit5",
		role: "storyteller",
		action: "select-characters",
		description: "Select characters",
	},
	{
		code: "Tab",
		role: "all",
		action: "focus-text",
		description: "Move focus into or out of the text box",
	},
	{
		code: "Escape",
		role: "all",
		action: "close-popup",
		description: "Close any popup",
	},
];

export function isTypingTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
		return false;
	}
	const tag = target.tagName;
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		target.isContentEditable
	);
}

export function bindingForEvent(
	event: KeyboardEvent,
	role: string,
): KeyBinding | null {
	if (
		event.repeat ||
		event.ctrlKey ||
		event.metaKey ||
		event.altKey ||
		isTypingTarget(event.target)
	) {
		return null;
	}
	const matches = (binding: KeyBinding): boolean =>
		binding.code === event.code &&
		(binding.role === role || binding.role === "all");
	return (
		KEY_BINDINGS.find(
			(binding) => matches(binding) && binding.role === role,
		) ??
		KEY_BINDINGS.find(matches) ??
		null
	);
}
