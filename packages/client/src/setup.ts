import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type { CharacterToken } from "./types.js";

export async function loadPack(tableId: string, token: string): Promise<void> {
	try {
		const res = await fetch(
			`/api/tables/${encodeURIComponent(tableId)}/characters`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!res.ok) return;
		const body = (await res.json()) as { characters?: CharacterToken[] };
		if (app.current?.role !== "storyteller") return;
		app.packCharacters = Array.isArray(body.characters) ? body.characters : [];
		// Pack flags decide whether the nomination panel shows the secret-vote toggle.
		if (
			app.editorState ||
			app.reminderPickerSeat !== null ||
			app.setupStep !== null ||
			app.nightCardDialog !== null ||
			app.seatMenuSeat !== null ||
			(app.current?.state.nomination !== undefined &&
				app.current.state.nomination.locked !== true)
		)
			renderJoinedView();
	} catch {
		// Pack is only needed for the storyteller picker.
	}
}
