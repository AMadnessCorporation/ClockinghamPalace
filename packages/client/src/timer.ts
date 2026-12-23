import { sendCommand } from "./commands.js";
import { el, isPhoneViewport } from "./dom.js";
import {
	closeOverlay,
	overlayCloseButton,
	overlay as overlayValue,
} from "./overlays.js";
import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";
import type {
	PublicTableState,
	TimerView,
} from "./types.js";

export function formatTimerRemaining(ms: number): string {
	const total = Math.ceil(Math.max(0, ms) / 1000);
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function playTimerBeep(): void {
	const beep = new Audio(
		"data:audio/wav;base64,UklGRtQEAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YbAEAACAgIKDgX55d3l/h42NhntwbHB9jJeYjXpoYGZ5kKGjlHphVVx0k6qvnXxcSlFulbO6p39XQEVnlbvGsYRTNjlek8HSvYpRLC1UkcfdyZJRJCBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r+AQB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv4BAHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUB/v+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1Af7/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139ywbTIcMm2w3N+1czccL2eq2uC6eTscK2Gk1+K/f0AdKFue1OPEhkUfJVWY0OPIjEogI0+SzeTNkk8jIEqMyOPQmFUlH0WGxOPUnlsoHUCAv+LXpGErHDt5uuDaqmcvHDdztd/csG0yHDJtsNzftXM3HC9nqtrgunk7HCthpNfiv39AHShbntTjxIZFHyVVmNDjyIxKICNPks3kzZJPIyBKjMjj0JhVJR9FhsTj1J5bKB1AgL/i16RhKxw7ebrg2qpnLxw3c7Xf3LBtMhwybbDc37VzNxwvZ6ra4Lp5OxwrYaTX4r9/QB0oW57U48SGRR8lVZjQ48iMSiAjT5LN5M2STyMgSozI49CYVSUfRYbE49SeWygdQIC/4tekYSscO3m64NqqZy8cN3O139uubTYiOG6r0tOudUItPmyhxsmse045RGqYur+of1hFTGqRrrWjg2JQVWyLo6qehWtcXm+GmZ+XhXJnaHOCj5OPhHlycniAhoiGgX58fX8=",
	);
	void beep.play().catch(() => {
		// Audio may be unavailable; the visual countdown still finishes.
	});
}

export function updateTimerDisplayElement(display: HTMLElement): void {
	const previousStatus = display.dataset.status;
	const endsRaw = display.dataset.endsAt;
	const endsAt = endsRaw === undefined ? null : Number(endsRaw);
	const hasEnds = endsAt !== null && Number.isFinite(endsAt);
	const remainingMs = hasEnds
		? Math.max(0, (endsAt as number) - Date.now())
		: Math.max(0, Number(display.dataset.remainingMs) || 0);
	const status =
		remainingMs <= 0
			? "finished"
			: hasEnds
				? "running"
				: "paused";
	display.dataset.status = status;
	const time = display.querySelector<HTMLElement>(".timer-time");
	if (time) time.textContent = formatTimerRemaining(remainingMs);
	if (
		previousStatus !== undefined &&
		previousStatus !== "finished" &&
		status === "finished" &&
		display.dataset.sound === "true"
	) {
		const key = display.dataset.timerKey ?? "";
		if (app.timerBeepedKey !== key) {
			app.timerBeepedKey = key;
			playTimerBeep();
		}
	}
}

export function updateTimerDisplays(): void {
	for (const display of document.querySelectorAll<HTMLElement>(
		'[data-testid="timer-display"]',
	)) {
		updateTimerDisplayElement(display);
	}
}

export function renderTimerDisplay(timer: TimerView): HTMLElement {
	const display = el("div", "timer-display");
	display.id = "timer-display";
	display.dataset.testid = "timer-display";
	display.dataset.movable = "timer-display";
	display.dataset.movableHandle = "";
	if (timer.title) {
		display.append(el("span", "timer-title", timer.title));
	}
	const time = el("span", "timer-time");
	display.append(time);
	display.dataset.remainingMs = String(timer.remainingMs);
	display.dataset.sound = timer.sound ? "true" : "false";
	display.dataset.timerKey = `${timer.startedAt}:${timer.durationMs}`;
	display.dataset.status = timer.status;
	if (timer.endsAt !== null) display.dataset.endsAt = String(timer.endsAt);
	updateTimerDisplayElement(display);
	return display;
}

export function renderTimerDialog(state: PublicTableState): HTMLElement {
	const dialogState = overlayValue("timer-dialog");
	const overlay = el("div", "token-editor-overlay");
	overlay.id = "overlay-timer-dialog";
	if (!dialogState) return overlay;
	const dialog = el("section", "token-editor timer-dialog");
	dialog.id = "timer-dialog";
	dialog.dataset.testid = "timer-dialog";
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-label", "Timer");
	const header = el("div", "token-editor-header");
	header.append(el("h2", undefined, "Timer"));
	if (isPhoneViewport()) {
		header.append(overlayCloseButton("timer-dialog", "timer"));
	}
	dialog.append(header);

	const minutesLabel = el("label", "timer-field");
	minutesLabel.append(el("span", undefined, "Minutes"));
	const minutesInput = document.createElement("input");
	minutesInput.type = "number";
	minutesInput.min = "0";
	minutesInput.max = "60";
	minutesInput.step = "any";
	minutesInput.id = "timer-minutes";
	minutesInput.dataset.testid = "timer-minutes";
	minutesInput.value = dialogState.minutes;
	minutesInput.setAttribute("value", dialogState.minutes);
	minutesInput.addEventListener("input", () => {
		dialogState.minutes = minutesInput.value;
	});
	minutesLabel.append(minutesInput);
	dialog.append(minutesLabel);

	const titleLabel = el("label", "timer-field");
	titleLabel.append(el("span", undefined, "Title"));
	const titleInput = document.createElement("input");
	titleInput.type = "text";
	titleInput.id = "timer-title";
	titleInput.dataset.testid = "timer-title";
	titleInput.value = dialogState.title;
	titleInput.setAttribute("value", dialogState.title);
	titleInput.addEventListener("input", () => {
		dialogState.title = titleInput.value;
	});
	titleLabel.append(titleInput);
	dialog.append(titleLabel);

	const soundLabel = el("label", "timer-check");
	const soundInput = document.createElement("input");
	soundInput.type = "checkbox";
	soundInput.id = "timer-sound";
	soundInput.dataset.testid = "timer-sound";
	soundInput.checked = dialogState.sound;
	soundInput.addEventListener("change", () => {
		dialogState.sound = soundInput.checked;
	});
	soundLabel.append(soundInput, document.createTextNode(" Sound at zero"));
	dialog.append(soundLabel);

	const pauseLabel = el("label", "timer-check");
	const pauseInput = document.createElement("input");
	pauseInput.type = "checkbox";
	pauseInput.id = "timer-pause-during-nominations";
	pauseInput.dataset.testid = "timer-pause-during-nominations";
	pauseInput.checked = dialogState.pauseDuringNominations;
	pauseInput.addEventListener("change", () => {
		dialogState.pauseDuringNominations = pauseInput.checked;
	});
	pauseLabel.append(
		pauseInput,
		document.createTextNode(" Pause during nominations and votes"),
	);
	dialog.append(pauseLabel);

	const actions = el("div", "timer-actions");
	const start = el("button", "primary", "Start timer");
	start.type = "button";
	start.id = "start-timer";
	start.dataset.testid = "start-timer";
	start.addEventListener("click", () => {
		if (!dialogState) return;
		const minutes = Number(dialogState.minutes);
		if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60) return;
		const durationSeconds = Math.round(minutes * 60);
		if (durationSeconds < 1) return;
		const title = dialogState.title.trim();
		sendCommand("timer.start", {
			durationSeconds,
			...(title ? { title } : {}),
			sound: dialogState.sound,
			pauseDuringNominations: dialogState.pauseDuringNominations,
		});
		closeOverlay("timer-dialog");
		renderJoinedView();
	});
	actions.append(start);
	if (state.timer) {
		const cancel = el("button", "secondary", "Cancel timer");
		cancel.type = "button";
		cancel.id = "cancel-timer";
		cancel.dataset.testid = "cancel-timer";
		cancel.addEventListener("click", () => {
			sendCommand("timer.cancel", {});
			closeOverlay("timer-dialog");
			renderJoinedView();
		});
		actions.append(cancel);
	}
	dialog.append(actions);
	overlay.append(dialog);
	return overlay;
}
