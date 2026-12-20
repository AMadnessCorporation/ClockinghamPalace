const tauri = window.__TAURI__;
const invoke = tauri.core.invoke;

const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);

const tableName = byTestId("table-name");
const tableNameInput = byTestId("table-name-input");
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
const turnEnabled = byTestId("turn-enabled");
const turnKeyId = byTestId("turn-key-id");
const turnApiToken = byTestId("turn-api-token");
const turnSaved = byTestId("turn-saved");
const turnError = byTestId("turn-error");
const checkUpdateButton = byTestId("check-update");
const updateReason = byTestId("update-reason");
const updateAvailable = byTestId("update-available");
const updateVersion = byTestId("update-version");
const updateNotes = byTestId("update-notes");
const installUpdateButton = byTestId("install-update");
const updateError = byTestId("update-error");
const translocation = byTestId("translocation");

let state = {
	running: false,
	info: null,
	log: "",
	error: null,
	translocation: null,
};
let availableUpdate = null;
let updateErrorText = "";
let installingUpdate = false;
let launchChecked = false;
// A poll can come back with no info while the table runs; keep the last links we were given.
let shownLinks = { joinUrl: null, storytellerUrl: null };

function renderUpdate() {
	updateVersion.textContent = availableUpdate
		? `Version ${availableUpdate.version}`
		: "";
	updateNotes.textContent = availableUpdate?.notes ?? "";
	updateNotes.hidden = !availableUpdate?.notes;
	updateAvailable.hidden = !availableUpdate;
	updateError.hidden = !updateErrorText;
	updateError.textContent = updateErrorText;
	installUpdateButton.disabled =
		!availableUpdate || state.running || installingUpdate;
}

function render() {
	const { running, info, log, error } = state;
	startButton.disabled = running;
	stopButton.disabled = !running;
	checkUpdateButton.disabled = running;
	updateReason.hidden = !running;
	translocation.hidden = !state.translocation;
	translocation.textContent = state.translocation ?? "";
	renderUpdate();
	tableName.textContent = running && info ? info.tableName : "";
	tableNameInput.disabled = running;
	tableStatus.textContent = running ? "Table is running" : "No table running";

	if (!running) shownLinks = { joinUrl: null, storytellerUrl: null };
	if (info?.joinUrl) shownLinks.joinUrl = info.joinUrl;
	if (info?.storytellerUrl) shownLinks.storytellerUrl = info.storytellerUrl;
	joinRow.hidden = !shownLinks.joinUrl;
	joinLink.textContent = shownLinks.joinUrl ?? "";
	storytellerRow.hidden = !shownLinks.storytellerUrl;
	storytellerLink.textContent = shownLinks.storytellerUrl ?? "";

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
		state = {
			running: false,
			info: null,
			log: "",
			error: String(error),
			translocation: null,
		};
	}
	render();
	if (!launchChecked) {
		launchChecked = true;
		if (!state.running) void checkForUpdates();
	}
}

async function checkForUpdates() {
	if (state.running) return;
	try {
		const result = await invoke("check_for_update");
		availableUpdate = result && typeof result === "object" ? result : null;
		updateErrorText = "";
	} catch (error) {
		updateErrorText = String(error);
	}
	renderUpdate();
}

checkUpdateButton.addEventListener("click", () => {
	void checkForUpdates();
});

installUpdateButton.addEventListener("click", async () => {
	if (!availableUpdate || state.running || installingUpdate) return;
	installingUpdate = true;
	updateErrorText = "";
	renderUpdate();
	try {
		await invoke("install_update");
	} catch (error) {
		installingUpdate = false;
		updateErrorText = String(error);
		renderUpdate();
	}
});

void invoke("get_table_name")
	.then((name) => {
		if (typeof name === "string") tableNameInput.value = name;
	})
	.catch(() => {});
tableNameInput.addEventListener("input", () => {
	void invoke("set_table_name", { name: tableNameInput.value }).catch(() => {});
});

startButton.addEventListener("click", async () => {
	await invoke("start_table", { name: tableNameInput.value.trim() });
	await refresh();
});

stopButton.addEventListener("click", async () => {
	await invoke("stop_table");
	await refresh();
});

byTestId("copy-join").addEventListener("click", () => {
	if (shownLinks.joinUrl) navigator.clipboard.writeText(shownLinks.joinUrl);
});

byTestId("copy-storyteller").addEventListener("click", () => {
	if (shownLinks.storytellerUrl)
		navigator.clipboard.writeText(shownLinks.storytellerUrl);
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

async function loadTurnSettings() {
	try {
		const settings = await invoke("get_turn_settings");
		if (settings && typeof settings === "object") {
			turnEnabled.checked = Boolean(settings.enabled);
			turnKeyId.value = settings.keyId ?? "";
			turnApiToken.value = settings.apiToken ?? "";
		}
		turnError.hidden = true;
		turnError.textContent = "";
	} catch {
		turnEnabled.checked = false;
		turnKeyId.value = "";
		turnApiToken.value = "";
		turnError.textContent = "Could not read TURN settings. TURN is off.";
		turnError.hidden = false;
	}
}

byTestId("save-turn").addEventListener("click", async () => {
	turnSaved.hidden = true;
	turnError.hidden = true;
	try {
		await invoke("save_turn_settings", {
			settings: {
				enabled: turnEnabled.checked,
				keyId: turnKeyId.value,
				apiToken: turnApiToken.value,
			},
		});
		turnError.textContent = "";
		turnSaved.hidden = false;
	} catch (error) {
		turnSaved.hidden = true;
		turnError.textContent = String(error);
		turnError.hidden = false;
	}
});

render();
void refresh();
void loadTurnSettings();
setInterval(() => void refresh(), 300);
