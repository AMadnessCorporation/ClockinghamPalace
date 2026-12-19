export type KeymapAction = "toggle-phase";

export type KeyBinding = {
	code: string;
	role: "storyteller";
	action: KeymapAction;
};

export const KEY_BINDINGS: readonly KeyBinding[] = [
	{ code: "KeyN", role: "storyteller", action: "toggle-phase" },
];

export function isTypingTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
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
	return (
		KEY_BINDINGS.find(
			(binding) => binding.code === event.code && binding.role === role,
		) ?? null
	);
}
