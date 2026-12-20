import { el } from "./dom.js";
import { app } from "./state.js";

export function spawnEnvelopeAnimation(
	from: string,
	to: string,
	size: number,
): void {
	if (!app.current) return;
	const seatOf = (name: string): number | null =>
		app.current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.name === name &&
				participant.seatNumber !== null,
		)?.seatNumber ?? null;
	const fromSeat = seatOf(from);
	const toSeat = seatOf(to);
	if (fromSeat === null || toSeat === null) return;
	const fromTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${fromSeat}"] [data-testid="seat-tile"]`,
	);
	const toTile = document.querySelector<HTMLElement>(
		`[data-testid="seat"][data-seat="${toSeat}"] [data-testid="seat-tile"]`,
	);
	if (!fromTile || !toTile) return;
	const start = fromTile.getBoundingClientRect();
	const end = toTile.getBoundingClientRect();
	const startX = start.left + start.width / 2;
	const startY = start.top + start.height / 2;
	const dx = end.left + end.width / 2 - startX;
	const dy = end.top + end.height / 2 - startY;
	const reduced =
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	const clamped = Math.max(0, Math.min(size, 180));
	const count = reduced
		? 1
		: Math.max(1, Math.min(6, 1 + Math.floor(clamped / 30)));
	const fontSize = reduced
		? 10
		: Math.max(12, Math.min(34, 12 + clamped * 0.12));
	const duration = reduced
		? 250
		: Math.max(700, Math.min(1600, 700 + clamped * 6));
	for (let index = 0; index < count; index += 1) {
		const node = el("span", "flying-envelope", "✉");
		node.dataset.testid = "flying-envelope";
		node.setAttribute("aria-hidden", "true");
		node.style.left = `${startX}px`;
		node.style.top = `${startY}px`;
		node.style.fontSize = `${Math.max(8, fontSize - (index % 2) * 2)}px`;
		document.body.append(node);
		const delay = reduced ? 0 : index * 70;
		const offset = (index - (count - 1) / 2) * 8;
		if (typeof node.animate === "function") {
			const animation = node.animate(
				[
					{
						transform:
							"translate(-50%, -50%) translate(0, 0) scale(0.75)",
						opacity: 0.9,
					},
					{
						transform: `translate(-50%, -50%) translate(${dx}px, ${dy + offset}px) scale(1)`,
						opacity: 0,
					},
				],
				{ duration, delay, easing: "ease-in-out", fill: "both" },
			);
			animation.onfinish = () => node.remove();
			animation.oncancel = () => node.remove();
		}
		window.setTimeout(() => node.remove(), duration + delay + 80);
	}
}
