import { renderJoinedView } from "./render-bus.js";
import { app } from "./state.js";

export function showNotice(message: string): void {
	app.notice = message;
	if (app.noticeTimer !== null) window.clearTimeout(app.noticeTimer);
	app.noticeTimer = window.setTimeout(() => {
		app.noticeTimer = null;
		app.notice = null;
		if (app.current) renderJoinedView();
	}, 4000);
	renderJoinedView();
}

export function clearNotice(): void {
	app.notice = null;
	if (app.noticeTimer !== null) window.clearTimeout(app.noticeTimer);
	app.noticeTimer = null;
}
