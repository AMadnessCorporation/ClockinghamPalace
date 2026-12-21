/**
 * A view of a reopened table, without the disconnected marks. A host that was
 * not stopped brings everyone back disconnected (see table-restart.test.ts), so
 * tests comparing a reopened board with the live one leave those marks out.
 */
export function withoutDisconnectMarks<T>(view: T): T {
	if (view === null || typeof view !== "object") return view;
	const { participants } = view as { participants?: unknown };
	if (!Array.isArray(participants)) return view;
	return {
		...(view as object),
		participants: participants.map((person) => {
			const copy = { ...(person as Record<string, unknown>) };
			delete copy.disconnected;
			return copy;
		}),
	} as T;
}
