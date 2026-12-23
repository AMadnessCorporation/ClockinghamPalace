import { tokenFor } from "@clockingham/palace-engine";
import { el } from "./dom.js";
import { closeOverlay, overlay as overlayValue } from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type { GrimoireSnapshot } from "./types.js";

export function renderGrimoireCopyOverlay(
	snapshot: GrimoireSnapshot,
	editor: {
		snapshot: GrimoireSnapshot;
		picker:
			| { kind: "seat"; seatIndex: number }
			| { kind: "bluff"; index: number }
			| null;
	} | null,
	playerInfo?: { nightNumber: number },
): HTMLElement {
	const overlay = el(
		"div",
		editor ? "grimoire-copy-overlay" : "grimoire-copy-overlay player",
	);
	overlay.id = "grimoire-copy-overlay";
	overlay.dataset.testid = "grimoire-copy-overlay";
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", "The Grimoire");
	const panel = el("section", "grimoire-copy");
	panel.id = "grimoire-copy";
	if (editor) panel.dataset.movable = "grimoire-copy";
	const title = el("h2", "grimoire-copy-title", "The Grimoire");
	title.id = "grimoire-copy-title";
	title.dataset.testid = "grimoire-copy-title";
	if (editor) title.dataset.movableHandle = "";
	panel.append(title);
	let subtitle = "Changes here never touch the real grimoire.";
	if (editor) {
		const recipient = overlayValue("night-card")?.recipients[0];
		const recipientSeat = recipient
			? app.current?.state.seats?.find(
					(seat) => seat.seatNumber === recipient.seatNumber,
				)
			: undefined;
		const characterName = recipientSeat?.character?.name;
		if (recipient && characterName) {
			subtitle = `Copy for ${recipient.name} (${characterName}). Changes here never touch the real grimoire.`;
		} else if (recipient) {
			subtitle = `Copy for ${recipient.name}. Changes here never touch the real grimoire.`;
		}
	} else {
		const storyteller = app.current?.state.storytellerName ?? "the storyteller";
		subtitle = `Sent by ${storyteller}, night ${playerInfo?.nightNumber ?? 1}. Read only.`;
	}
	const subtitleEl = el("p", "grimoire-copy-subtitle", subtitle);
	subtitleEl.id = "grimoire-copy-subtitle";
	panel.append(subtitleEl);

	const board = el("div", "grimoire-copy-board");
	board.id = "grimoire-copy-board";
	board.dataset.testid = "grimoire-copy-board";
	const arena = el("div", "grimoire-copy-arena");
	arena.id = "grimoire-copy-arena";
	const totalSeats = Math.max(1, snapshot.seats.length);
	for (const [seatIndex, seat] of snapshot.seats.entries()) {
		const seatEl = el("div", "grimoire-copy-seat");
		seatEl.id = `grimoire-copy-seat-${seat.seatNumber}`;
		seatEl.dataset.testid = "grimoire-copy-seat";
		seatEl.dataset.seat = String(seat.seatNumber);
		const angle = -Math.PI / 2 + (2 * Math.PI * seatIndex) / totalSeats;
		seatEl.style.setProperty("--x", `${50 + 42 * Math.cos(angle)}%`);
		seatEl.style.setProperty("--y", `${50 + 37 * Math.sin(angle)}%`);
		const openPicker = () => {
			if (!editor) return;
			editor.picker = { kind: "seat", seatIndex };
			renderJoinedView();
		};
		const editing =
			editor?.picker?.kind === "seat" &&
			editor.picker.seatIndex === seatIndex;
		if (seat.character) {
			const token = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-token",
					`team-${seat.character.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				seat.character.name,
			);
			token.id = `grimoire-copy-token-${seat.seatNumber}`;
			token.dataset.testid = "grimoire-copy-token";
			token.dataset.characterId = seat.character.id;
			if (token instanceof HTMLButtonElement) {
				token.type = "button";
				token.addEventListener("click", openPicker);
			}
			seatEl.append(token);
		} else if (editor) {
			const empty = el(
				"button",
				editing ? "grimoire-copy-empty editing" : "grimoire-copy-empty",
				"Empty",
			);
			empty.type = "button";
			empty.id = `grimoire-copy-empty-${seat.seatNumber}`;
			empty.addEventListener("click", openPicker);
			seatEl.append(empty);
		}
		if (seat.reminders.length > 0) {
			const reminders = el("div", "grimoire-copy-reminders");
			reminders.id = `grimoire-copy-reminders-${seat.seatNumber}`;
			for (const [reminderIndex, reminder] of seat.reminders.entries()) {
				const chip = el(
					"span",
					reminder.kind === "custom"
						? "grimoire-copy-reminder custom"
						: "grimoire-copy-reminder",
					reminder.text,
				);
				chip.id = `grimoire-copy-reminder-${seat.seatNumber}-${reminderIndex}-${encodeURIComponent(reminder.text)}`;
				chip.dataset.testid = "grimoire-copy-reminder";
				chip.dataset.reminderText = reminder.text;
				reminders.append(chip);
			}
			seatEl.append(reminders);
		}
		arena.append(seatEl);
	}

	if (snapshot.bluffs.length > 0) {
		const bluffs = el("div", "grimoire-bluffs");
		bluffs.id = "grimoire-bluffs";
		bluffs.dataset.testid = "grimoire-bluffs";
		const bluffsTitle = el("h3", "grimoire-bluffs-title", "Bluffs");
		bluffsTitle.id = "grimoire-bluffs-title";
		bluffs.append(bluffsTitle);
		const list = el("div", "grimoire-bluff-list");
		list.id = "grimoire-bluff-list";
		for (const [index, bluff] of snapshot.bluffs.entries()) {
			const editing =
				editor?.picker?.kind === "bluff" && editor.picker.index === index;
			const node = el(
				editor ? "button" : "span",
				[
					"grimoire-copy-bluff",
					`team-${bluff.type}`,
					editing ? "editing" : "",
				]
					.filter(Boolean)
					.join(" "),
				bluff.name,
			);
			node.id = `grimoire-copy-bluff-${index}-${encodeURIComponent(bluff.id)}`;
			node.dataset.testid = "grimoire-copy-bluff";
			node.dataset.characterId = bluff.id;
			if (node instanceof HTMLButtonElement) {
				node.type = "button";
				node.addEventListener("click", () => {
					if (!editor) return;
					editor.picker = { kind: "bluff", index };
					renderJoinedView();
				});
			}
			list.append(node);
		}
		bluffs.append(list);
		arena.append(bluffs);
	}
	board.append(arena);
	panel.append(board);

	if (editor?.picker) {
		const target = editor.picker;
		const pickerKey =
			target.kind === "seat" ? `seat-${target.seatIndex}` : `bluff-${target.index}`;
		const closePicker = () => {
			editor.picker = null;
			renderJoinedView();
		};
		const picker = el("div", "grimoire-copy-picker");
		picker.id = `grimoire-copy-picker-${pickerKey}`;
		picker.dataset.testid = "grimoire-copy-picker";
		picker.append(el("h3", undefined, "Choose character"));
		const options = el("div", "grimoire-copy-options");
		options.id = `grimoire-copy-options-${pickerKey}`;
		for (const character of app.packCharacters) {
			const option = el(
				"button",
				"grimoire-copy-character-option",
				character.name,
			);
			option.type = "button";
			option.id = `grimoire-copy-character-option-${pickerKey}-${encodeURIComponent(character.id)}`;
			option.dataset.testid = "grimoire-copy-character-option";
			option.dataset.characterId = character.id;
			option.addEventListener("click", () => {
				const token = tokenFor(character);
				if (target.kind === "seat") {
					const seat = editor.snapshot.seats[target.seatIndex];
					if (seat) {
						const previous = seat.character;
						const staleReminders = new Set(
							previous
								? (app.packCharacters.find(
										(character) => character.id === previous.id,
									)?.reminders ?? [])
								: [],
						);
						seat.character = token;
						seat.reminders = seat.reminders.filter(
							(reminder) =>
								reminder.kind !== "character" ||
								!staleReminders.has(reminder.text),
						);
					}
				} else {
					editor.snapshot.bluffs[target.index] = token;
				}
				closePicker();
			});
			options.append(option);
		}
		picker.append(options);
		const cancel = el(
			"button",
			"secondary grimoire-copy-picker-cancel",
			"Cancel",
		);
		cancel.type = "button";
		cancel.id = `grimoire-copy-picker-cancel-${pickerKey}`;
		cancel.dataset.testid = "grimoire-copy-picker-cancel";
		cancel.addEventListener("click", () => {
			if (target.kind === "seat") {
				const seat = editor.snapshot.seats[target.seatIndex];
				if (seat) {
					seat.character = null;
				}
			} else {
				editor.snapshot.bluffs.splice(target.index, 1);
			}
			closePicker();
		});
		picker.append(cancel);

		if (target.kind === "seat") {
			const seat = editor.snapshot.seats[target.seatIndex];
			if (seat) {
				if (seat.reminders.length > 0) {
					const existing = el(
						"div",
						"grimoire-copy-existing-reminders",
					);
					existing.id = `grimoire-copy-existing-reminders-${pickerKey}`;
					for (const [reminderIndex, reminder] of seat.reminders.entries()) {
						const remove = el(
							"button",
							"grimoire-copy-reminder-remove",
							`× ${reminder.text}`,
						);
						remove.type = "button";
						remove.id = `grimoire-copy-reminder-remove-${pickerKey}-${reminderIndex}-${encodeURIComponent(reminder.text)}`;
						remove.dataset.testid = "grimoire-copy-reminder-remove";
						remove.dataset.reminderText = reminder.text;
						remove.addEventListener("click", () => {
							seat.reminders.splice(reminderIndex, 1);
							closePicker();
						});
						existing.append(remove);
					}
					picker.append(existing);
				}
				const reminderOptions = el(
					"div",
					"grimoire-copy-reminder-options",
				);
				reminderOptions.id = `grimoire-copy-reminder-options-${pickerKey}`;
				const inPlay = new Set(
					editor.snapshot.seats
						.map((copySeat) => copySeat.character?.id)
						.filter(
							(id): id is string => typeof id === "string",
						),
				);
				const seen = new Set<string>();
				const addReminderOption = (
					kind: "character" | "global",
					text: string,
				) => {
					const key = `${kind}:${text}`;
					if (seen.has(key)) return;
					seen.add(key);
					const option = el(
						"button",
						"grimoire-copy-reminder-option",
						text,
					);
					option.type = "button";
					option.id = `grimoire-copy-reminder-option-${pickerKey}-${encodeURIComponent(key)}`;
					option.dataset.testid = "grimoire-copy-reminder-option";
					option.dataset.reminderText = text;
					option.addEventListener("click", () => {
						seat.reminders.push({ text, kind });
						closePicker();
					});
					reminderOptions.append(option);
				};
				for (const character of app.packCharacters) {
					if (!inPlay.has(character.id)) continue;
					for (const reminder of character.reminders ?? []) {
						addReminderOption("character", reminder);
					}
				}
				for (const character of app.packCharacters) {
					for (const reminder of character.remindersGlobal ?? []) {
						addReminderOption("global", reminder);
					}
				}
				if (reminderOptions.childElementCount > 0) {
					picker.append(reminderOptions);
				}
			}
		}
		panel.append(picker);
	}

	const footer = el("div", "grimoire-copy-footer");
	footer.id = "grimoire-copy-footer";
	if (editor) {
		const save = el("button", "primary grimoire-copy-save", "Save");
		save.type = "button";
		save.id = "grimoire-copy-save";
		save.dataset.testid = "grimoire-copy-save";
		save.addEventListener("click", () => {
			const nightCard = overlayValue("night-card");
			const copyEditor = overlayValue("grimoire-copy-editor");
			if (!nightCard || !copyEditor) return;
			nightCard.message.push({
				kind: "grimoire",
				snapshot: copyEditor.snapshot,
			});
			closeOverlay("grimoire-copy-editor");
			renderJoinedView();
		});
		const cancel = el("button", "secondary grimoire-copy-cancel", "Cancel");
		cancel.type = "button";
		cancel.id = "grimoire-copy-cancel";
		cancel.dataset.testid = "grimoire-copy-cancel";
		cancel.addEventListener("click", () => {
			closeOverlay("grimoire-copy-editor");
			renderJoinedView();
		});
		footer.append(save, cancel);
	} else {
		const close = el("button", "secondary grimoire-copy-close", "Close");
		close.type = "button";
		close.id = "grimoire-copy-close";
		close.dataset.testid = "grimoire-copy-close";
		close.addEventListener("click", () => {
			closeOverlay("player-grimoire-copy");
			renderJoinedView();
		});
		footer.append(close);
	}
	panel.append(footer);
	overlay.append(panel);
	return overlay;
}
