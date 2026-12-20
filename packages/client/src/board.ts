export function layoutSeats(board: HTMLElement, seats: HTMLElement[]): void {
	const width = board.clientWidth;
	const height = board.clientHeight;
	const n = seats.length;
	const ellipse = board.querySelector<HTMLElement>(".ellipse");
	if (!width || !height || n === 0) return;

	const phone = window.innerWidth <= 768;
	const dense = n >= 14;
	const tile = phone
		? n <= 5
			? 60
			: n <= 7
				? 56
				: n <= 12
					? 52
					: 45
		: n <= 5
			? 84
			: n <= 7
				? 80
				: n <= 12
					? 68
					: n <= 16
						? 58
						: 54;
	const half = tile / 2;
	const gapX = phone ? 0.5 : 12;
	const verticalMargin = dense ? 38 : 52;
	const maxRx = Math.max(40, width / 2 - half - gapX);
	const maxRy = Math.max(40, height / 2 - half - verticalMargin);
	const cx = width / 2;
	const cy = height / 2;
	let rx: number;
	let ry: number;
	if (phone) {
		rx = maxRx;
		ry = rx;
		const seatBoxesOverlap = (candidateRy: number) => {
			const centers = seats.map((_, index) => {
				const angle = (index / n) * Math.PI * 2;
				return {
					x: rx * Math.sin(angle),
					y: -candidateRy * Math.cos(angle),
				};
			});
			for (let i = 0; i < centers.length; i += 1) {
				for (let j = i + 1; j < centers.length; j += 1) {
					const overlapX =
						tile - Math.abs(centers[i].x - centers[j].x);
					const overlapY =
						tile - Math.abs(centers[i].y - centers[j].y);
					if (overlapX > 0.4 && overlapY > 0.4) return true;
				}
			}
			return false;
		};
		if (seatBoxesOverlap(ry)) {
			let lo = rx;
			let hi = rx * 1.25;
			if (!seatBoxesOverlap(hi)) {
				for (let step = 0; step < 16; step += 1) {
					const mid = (lo + hi) / 2;
					if (seatBoxesOverlap(mid)) lo = mid;
					else hi = mid;
				}
			}
			ry = hi;
		}
	} else {
		rx = Math.min(maxRx, width * 0.36);
		ry = Math.min(maxRy, height * 0.42);
	}
	if (ellipse) {
		ellipse.style.width = `${rx * 2}px`;
		ellipse.style.height = `${ry * 2}px`;
		ellipse.style.left = `${cx}px`;
		ellipse.style.top = `${cy}px`;
	}

	seats.forEach((seat, index) => {
		const angle = (index / n) * Math.PI * 2;
		const x = cx + rx * Math.sin(angle);
		const y = cy - ry * Math.cos(angle);
		seat.style.width = `${tile}px`;
		seat.style.height = `${tile}px`;
		seat.style.transform = `translate(${x - half}px, ${y - half}px)`;
		seat.dataset.half = y < cy ? "top" : "bottom";
		const dx = cx - x;
		const dy = cy - y;
		const dist = Math.hypot(dx, dy) || 1;
		const tokens = seat.querySelectorAll<HTMLElement>(".seat-token");
		const tokenSize =
			tokens.length > 1
				? phone
					? 0.44
					: 0.54
				: phone
					? n <= 5
						? 0.82
						: n <= 12
							? 0.8
							: 0.9
					: 0.8;
		const tokenOffset =
			tokens.length > 1 ? (phone ? 0.5 : 0.38) : phone ? 0.9 : 0.6;
		const baseFont = phone ? (n <= 5 ? 9 : 8) : n <= 5 ? 10 : n <= 12 ? 9 : 8;
		tokens.forEach((token, tokenIndex) => {
			const tokenPixels = tile * tokenSize;
			token.style.width = `${tokenPixels}px`;
			token.style.height = `${tokenPixels}px`;
			const label = token.querySelector<HTMLElement>(".seat-character");
			if (label) {
				const longest = Math.max(
					1,
					...(label.textContent ?? "")
						.trim()
						.split(/\s+/)
						.map((word) => word.length),
				);
				// Shrinks long single words just enough to stay on one line inside the token.
				const fit = (tokenPixels - 4) / (longest * 0.5);
				label.style.fontSize = `${Math.min(baseFont, fit)}px`;
			}
			if (tokens.length > 1) {
				const side = tokenIndex === 0 ? -1 : 1;
				const perp = side * (phone ? 0.22 : 0.28);
				const tx =
					(dx / dist) * tile * tokenOffset -
					(dy / dist) * tile * perp;
				const ty =
					(dy / dist) * tile * tokenOffset +
					(dx / dist) * tile * perp;
				token.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			} else {
				token.style.transform = `translate(-50%, -50%) translate(${(dx / dist) * tile * tokenOffset}px, ${(dy / dist) * tile * tokenOffset}px)`;
			}
		});
		const remindersBox = seat.querySelector<HTMLElement>(".seat-reminders");
		if (remindersBox) {
			const ux = dx / dist;
			const uy = dy / dist;
			const hasToken = tokens.length > 0;
			const stackOffset = phone
				? tile * (hasToken ? 1.55 : 1.22)
				: tile * (hasToken ? 1.4 : 1.05);
			remindersBox.style.transform = `translate(-50%, -50%) translate(${ux * stackOffset}px, ${uy * stackOffset}px)`;
			const controls =
				remindersBox.querySelector<HTMLElement>(".reminder-controls");
			if (controls) {
				if (hasToken) {
					const controlOffset = phone
						? -(stackOffset + tile * 0.3)
						: tile * 0.3;
					if (phone) {
						controls.style.flexDirection =
							Math.abs(dx) > Math.abs(dy) ? "column" : "row";
					}
					controls.style.transform = `translate(${ux * controlOffset}px, ${uy * controlOffset}px)`;
				} else {
					controls.style.flexDirection = "";
					controls.style.transform = "";
				}
			}
			const chips = seat.querySelectorAll<HTMLElement>(
				".reminder-stack .reminder-chip",
			);
			const perpX = -uy;
			const perpY = ux;
			chips.forEach((chip, index) => {
				const extra = hasToken
					? (phone ? 26 : tile * 0.3 + 36) +
						index * (phone ? 16 : 27)
					: (phone ? 26 : 16) + index * (phone ? 16 : 27);
				const spread =
					(index - (chips.length - 1) / 2) * (phone ? 16 : 27);
				const tx = ux * extra + perpX * spread;
				const ty = uy * extra + perpY * spread;
				chip.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px)`;
			});
		}
	});
}
