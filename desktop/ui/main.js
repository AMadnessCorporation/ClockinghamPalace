const tauri = window.__TAURI__;
const invoke = tauri.core.invoke;

const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);

const tableName = byTestId("table-name");
const tableStatus = byTestId("table-status");
const startButton = byTestId("start-table");
const stopButton = byTestId("stop-table");
const joinRow = byTestId("join-row");
const storytellerRow = byTestId("storyteller-row");
const joinLink = byTestId("join-link");
const storytellerLink = byTestId("storyteller-link");
const tunnelStatus = byTestId("tunnel-status");
const logOutput = byTestId("log-output");
const errorText = byTestId("error");
const dialog = byTestId("close-dialog");

let state = { running: false, info: null, log: "", error: null };

function render() {
	const { running, info, log, error } = state;
	startButton.disabled = running;
	stopButton.disabled = !running;
	tableName.textContent = running && info ? info.tableName : "";
	tableStatus.textContent = running ? "Table is running" : "No table running";

	const joinUrl = info?.joinUrl ?? null;
	joinRow.hidden = !running || !joinUrl;
	joinLink.textContent = joinUrl ?? "";
	const storytellerUrl = info?.storytellerUrl ?? null;
	storytellerRow.hidden = !running || !storytellerUrl;
	storytellerLink.textContent = storytellerUrl ?? "";

	if (!running) {
		tunnelStatus.textContent = "No tunnel";
	} else {
		const primary = info?.tunnel?.primary ?? null;
		const backup = info?.tunnel?.backup ?? null;
		tunnelStatus.textContent = [
			primary ? `Primary tunnel: connected\n${primary}` : "Primary tunnel: connecting",
			backup ? `Backup tunnel: connected\n${backup}` : "Backup tunnel: not available",
		].join("\n");
	}

	logOutput.textContent = log ?? "";
	errorText.hidden = !error;
	errorText.textContent = error ?? "";
}

async function refresh() {
	try {
		state = await invoke("desktop_state");
	} catch (error) {
		state = { running: false, info: null, log: "", error: String(error) };
	}
	render();
}

startButton.addEventListener("click", async () => {
	await invoke("start_table");
	await refresh();
});

stopButton.addEventListener("click", async () => {
	await invoke("stop_table");
	await refresh();
});

byTestId("copy-join").addEventListener("click", () => {
	if (state.info?.joinUrl) navigator.clipboard.writeText(state.info.joinUrl);
});

byTestId("copy-storyteller").addEventListener("click", () => {
	if (state.info?.storytellerUrl)
		navigator.clipboard.writeText(state.info.storytellerUrl);
});

tauri.event.listen("close-requested", () => {
	if (!dialog.open) dialog.showModal();
});

byTestId("cancel-close").addEventListener("click", () => {
	dialog.close();
});

byTestId("quit-app").addEventListener("click", async () => {
	await invoke("quit_app");
});

render();
void refresh();
setInterval(() => void refresh(), 300);
