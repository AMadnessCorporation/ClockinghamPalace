import { table } from "./state.js";

export function pushToTalkEnabled(): boolean {
	try {
		return window.localStorage.getItem("clockingham:push-to-talk") === "true";
	} catch {
		return false;
	}
}

export function hearSquareQuietlyEnabled(): boolean {
	try {
		return (
			window.localStorage.getItem("clockingham:hear-square-quietly") !==
			"false"
		);
	} catch {
		return true;
	}
}

export function isPhoneViewport(): boolean {
	return window.innerWidth <= 768;
}

export function voteSoundsEnabled(): boolean {
	try {
		return (
			window.localStorage.getItem("clockingham:vote-sounds") !== "false"
		);
	} catch {
		return true;
	}
}

export function setVoteSoundsEnabled(enabled: boolean): void {
	try {
		window.localStorage.setItem(
			"clockingham:vote-sounds",
			enabled ? "true" : "false",
		);
	} catch {
		// Storage can be unavailable; the toggle still works for this render.
	}
}

export function notifyToggle(): { label: HTMLLabelElement; input: HTMLInputElement } {
	const label = el("label", "notify-player-toggle");
	const input = document.createElement("input");
	input.type = "checkbox";
	input.dataset.testid = "notify-player";
	label.append(input, document.createTextNode(" Notify player"));
	return { label, input };
}

export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

export function focusSelectorFor(node: Element | null): string | null {
	if (!(node instanceof HTMLElement) || !table.contains(node)) return null;
	const action = node.dataset.action;
	if (action) {
		const seat = node.dataset.seat;
		return seat
			? `[data-action="${action}"][data-seat="${seat}"]`
			: `[data-action="${action}"]`;
	}
	if (node.dataset.tab) return `[data-tab="${node.dataset.tab}"]`;
	return null;
}

export function positionPopupMenu(menu: HTMLElement, anchor: HTMLElement): void {
	const rect = anchor.getBoundingClientRect();
	const width = menu.offsetWidth;
	const height = menu.offsetHeight;
	const left = Math.max(
		8,
		Math.min(
			window.innerWidth - width - 8,
			rect.left + rect.width / 2 - width / 2,
		),
	);
	let top = rect.bottom + 6;
	if (top + height > window.innerHeight - 8) {
		top = Math.max(8, rect.top - height - 6);
	}
	menu.style.left = `${left}px`;
	menu.style.top = `${top}px`;
}

export function firstVisibleTextField(): HTMLElement | null {
	const fields = [...document.querySelectorAll<HTMLElement>(
		'input, textarea, [contenteditable]:not([contenteditable="false"])',
	)].filter(
		(field) =>
			!(
				(field instanceof HTMLInputElement && field.disabled) ||
				(field instanceof HTMLTextAreaElement && field.disabled) ||
				(field instanceof HTMLInputElement && field.type === "hidden") ||
				field.getClientRects().length === 0
			),
	);
	return (
		fields.find(
			(field) => field.closest('[data-testid="text-panel"]') === null,
		) ??
		fields[0] ??
		null
	);
}
