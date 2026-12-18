export const packageName = "@clockingham/palace-client";

type TokenRole = "storyteller" | "player" | "spectator";

type PublicParticipant = {
	name: string;
	pronouns?: string;
	role: TokenRole;
	seatNumber: number | null;
};

type PublicTableState = {
	tableId: string;
	name: string;
	scriptName: string;
	storytellerName: string | null;
	seatCount: number;
	participants: PublicParticipant[];
};

type Session = PublicParticipant & { tableId: string; seatId: string };

type StoredSession = {
	tableId: string;
	token: string;
	name: string;
	pronouns: string;
};

const storageKey = `clockingham:${window.location.origin}`;

function readStored(): StoredSession | null {
	try {
		const raw = window.localStorage.getItem(storageKey);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const value = parsed as Record<string, unknown>;
		if (
			typeof value.tableId !== "string" ||
			typeof value.token !== "string"
		) {
			return null;
		}
		return {
			tableId: value.tableId,
			token: value.token,
			name: typeof value.name === "string" ? value.name : "",
			pronouns: typeof value.pronouns === "string" ? value.pronouns : "",
		};
	} catch {
		return null;
	}
}

function writeStored(value: StoredSession): void {
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(value));
	} catch {
		// Storage may be unavailable; the session still works until refresh.
	}
}

function stripHostToken(): void {
	const url = new URL(window.location.href);
	if (!url.searchParams.has("hostToken")) return;
	url.searchParams.delete("hostToken");
	window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function roleLabel(role: TokenRole): string {
	if (role === "storyteller") return "Storyteller";
	if (role === "spectator") return "Spectator";
	return "Seated";
}

function seatSummary(seatCount: number): string {
	if (seatCount === 0) return "Empty table — no seats yet";
	if (seatCount === 1) return "1 seat taken";
	return `${seatCount} seats taken`;
}

const table = document.createElement("div");
table.dataset.testid = "table";
table.setAttribute("aria-label", "Table");

function clearTable(): void {
	table.replaceChildren();
}

function renderJoinScreen(
	state: PublicTableState,
	remembered: StoredSession | null,
	hostToken: string | null,
): void {
	clearTable();
	const panel = document.createElement("div");
	panel.className = "panel join-screen";
	panel.dataset.testid = "join-screen";

	const heading = document.createElement("h1");
	heading.textContent = state.name;

	const subtitle = document.createElement("p");
	subtitle.className = "subtitle";
	const parts: string[] = [];
	if (state.storytellerName) parts.push(`Storyteller: ${state.storytellerName}`);
	parts.push(state.scriptName);
	parts.push(seatSummary(state.seatCount));
	subtitle.textContent = parts.join(" · ");

	const form = document.createElement("form");
	form.className = "form";
	form.noValidate = true;

	const nameLabel = document.createElement("label");
	nameLabel.htmlFor = "display-name";
	nameLabel.textContent = "Display name";
	const nameInput = document.createElement("input");
	nameInput.id = "display-name";
	nameInput.name = "name";
	nameInput.required = true;
	nameInput.value = remembered?.name ?? "";

	const pronounsLabel = document.createElement("label");
	pronounsLabel.htmlFor = "pronouns";
	pronounsLabel.textContent = "Pronouns (optional)";
	const pronounsInput = document.createElement("input");
	pronounsInput.id = "pronouns";
	pronounsInput.name = "pronouns";
	pronounsInput.value = remembered?.pronouns ?? "";

	let errorElement: HTMLElement | null = null;
	function showError(message: string): void {
		if (!errorElement) {
			errorElement = document.createElement("p");
			errorElement.className = "error";
			errorElement.setAttribute("role", "alert");
			form.append(errorElement);
		}
		errorElement.textContent = message;
	}

	let joining = false;
	const joinButtons: HTMLButtonElement[] = [];
	function setBusy(busy: boolean): void {
		for (const button of joinButtons) button.disabled = busy;
	}

	async function join(role: TokenRole): Promise<void> {
		if (joining) return;
		joining = true;
		setBusy(true);
		if (errorElement) {
			errorElement.remove();
			errorElement = null;
		}
		const name = nameInput.value;
		const pronouns = pronounsInput.value;
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/join`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name,
						pronouns,
						role,
						hostToken: role === "storyteller" ? hostToken : undefined,
					}),
				},
			);
			const body = (await res.json()) as {
				token?: string;
				participant?: PublicParticipant;
				table?: PublicTableState;
				message?: string;
			};
			if (!res.ok || !body.token || !body.participant || !body.table) {
				showError(body.message ?? "Could not join this table.");
				return;
			}
			writeStored({
				tableId: body.table.tableId,
				token: body.token,
				name: body.participant.name,
				pronouns: body.participant.pronouns ?? "",
			});
			stripHostToken();
			renderJoinedView(body.table, body.participant);
		} catch {
			showError("Could not reach the host. Check the link and try again.");
		} finally {
			joining = false;
			setBusy(false);
		}
	}

	const primary = document.createElement("button");
	primary.type = "submit";
	primary.className = "primary";
	primary.textContent = "Join";
	joinButtons.push(primary);
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		void join("player");
	});

	const micNote = document.createElement("p");
	micNote.className = "note";
	micNote.textContent = "Turns on your microphone and starts audio";

	const noMic = document.createElement("button");
	noMic.type = "button";
	noMic.className = "secondary";
	noMic.textContent = "Join without microphone";
	noMic.addEventListener("click", () => void join("player"));
	joinButtons.push(noMic);

	const spectator = document.createElement("button");
	spectator.type = "button";
	spectator.className = "secondary outline";
	spectator.textContent = "Watch as spectator";
	spectator.addEventListener("click", () => void join("spectator"));
	joinButtons.push(spectator);

	const secondaryRow = document.createElement("div");
	secondaryRow.className = "secondary-row";
	secondaryRow.append(noMic, spectator);

	form.append(
		nameLabel,
		nameInput,
		pronounsLabel,
		pronounsInput,
		primary,
		micNote,
		secondaryRow,
	);

	if (hostToken) {
		const storyteller = document.createElement("button");
		storyteller.type = "button";
		storyteller.className = "secondary";
		storyteller.textContent = "Join as Storyteller";
		storyteller.addEventListener("click", () => void join("storyteller"));
		joinButtons.push(storyteller);
		form.append(storyteller);
	}

	const footer = document.createElement("p");
	footer.className = "note";
	footer.textContent =
		"After joining you pick a seat. This browser remembers your name and seat for this link.";

	panel.append(heading, subtitle, form, footer);
	table.append(panel);
}

function renderJoinedView(
	state: PublicTableState,
	me: PublicParticipant,
): void {
	clearTable();
	const panel = document.createElement("div");
	panel.className = "panel table-view";

	const heading = document.createElement("h1");
	heading.textContent = state.name;

	const subtitle = document.createElement("p");
	subtitle.className = "subtitle";
	subtitle.textContent = `${state.scriptName} · ${seatSummary(state.seatCount)}`;

	const you = document.createElement("p");
	you.className = "you";
	const youName = document.createElement("strong");
	youName.textContent = me.name;
	const badge = document.createElement("span");
	badge.className = "badge";
	badge.textContent = roleLabel(me.role);
	you.append(youName);
	if (me.pronouns) you.append(` (${me.pronouns})`);
	you.append(" ", badge);

	const seats = document.createElement("div");
	seats.className = "seats";

	if (state.seatCount === 0) {
		const empty = document.createElement("p");
		empty.className = "note";
		empty.textContent = "Empty table — no seats yet";
		seats.append(empty);
	}

	for (const participant of state.participants) {
		if (participant.role !== "player") continue;
		const seat = document.createElement("div");
		seat.className = "seat";
		seat.dataset.testid = "seat";
		const name = document.createElement("span");
		name.className = "seat-name";
		name.textContent = participant.name;
		seat.append(name);
		if (participant.pronouns) {
			const pronouns = document.createElement("span");
			pronouns.className = "seat-pronouns";
			pronouns.textContent = participant.pronouns;
			seat.append(pronouns);
		}
		if (participant.seatNumber !== null) {
			const number = document.createElement("span");
			number.className = "seat-number";
			number.textContent = `Seat ${participant.seatNumber}`;
			seat.append(number);
		}
		seats.append(seat);
	}

	panel.append(heading, subtitle, you, seats);

	if (me.role === "storyteller") {
		const copy = document.createElement("button");
		copy.type = "button";
		copy.className = "secondary";
		copy.textContent = "Copy join link";
		copy.addEventListener("click", () => {
			const link = `${window.location.origin}/t/${state.tableId}`;
			const done = () => {
				copy.textContent = "Copied join link";
			};
			if (navigator.clipboard?.writeText) {
				navigator.clipboard.writeText(link).then(done, () => {
					// Clipboard blocked; the link stays available in the address bar.
				});
			}
		});
		panel.append(copy);
	}

	table.append(panel);
}

async function boot(): Promise<void> {
	document.getElementById("app")?.append(table);

	const pathMatch = window.location.pathname.match(/^\/t\/([^/]+)\/?$/);
	const routeTableId = pathMatch
		? decodeURIComponent(pathMatch[1])
		: null;
	const endpoint = routeTableId
		? `/api/tables/${encodeURIComponent(routeTableId)}`
		: "/api/table";

	let state: PublicTableState;
	try {
		const res = await fetch(endpoint);
		if (!res.ok) throw new Error("table not found");
		state = (await res.json()) as PublicTableState;
	} catch {
		clearTable();
		const error = document.createElement("p");
		error.className = "panel error";
		error.setAttribute("role", "alert");
		error.textContent = "This table could not be found.";
		table.append(error);
		return;
	}

	const stored = readStored();
	const hostToken = new URLSearchParams(window.location.search).get(
		"hostToken",
	);

	if (stored?.tableId === state.tableId) {
		try {
			const res = await fetch(
				`/api/tables/${encodeURIComponent(state.tableId)}/session`,
				{ headers: { Authorization: `Bearer ${stored.token}` } },
			);
			if (res.ok) {
				const body = (await res.json()) as {
					session: Session | null;
					table: PublicTableState;
				};
				if (body.session) {
					stripHostToken();
					renderJoinedView(body.table, body.session);
					return;
				}
			}
		} catch {
			// Fall through to the join screen.
		}
	}

	renderJoinScreen(state, stored, hostToken);
}

void boot();
