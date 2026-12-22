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
const addScriptsButton = byTestId("add-scripts");
const scriptList = byTestId("script-list");
const importSummary = byTestId("import-summary");
const importError = byTestId("import-error");
const exportSaved = byTestId("export-saved");
const conflictsDialog = byTestId("conflicts-dialog");
const conflictsFile = byTestId("conflicts-file");
const conflictList = byTestId("conflict-list");
const cancelImportButton = byTestId("cancel-import");
const confirmImportButton = byTestId("confirm-import");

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
let libraryList = { characters: [], scripts: [] };
let pendingImport = { paths: [], choices: {} };

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

function baseName(path) {
	const parts = String(path).split(/[\\/]/);
	return parts[parts.length - 1] || String(path);
}

function make(tag, className, testId, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (testId) node.setAttribute("data-testid", testId);
	if (text !== undefined) node.textContent = text;
	return node;
}

function clearChildren(node) {
	while (node.firstChild) node.removeChild(node.firstChild);
}

function renderScripts() {
	clearChildren(scriptList);
	const scripts = Array.isArray(libraryList.scripts) ? libraryList.scripts : [];
	for (const script of scripts) {
		const row = make("div", "script-row", "script-row");
		const head = make("div", "script-head");
		head.append(
			make("span", "script-name", "script-name", script.name ?? "Untitled script"),
		);
		if (script.builtin) {
			head.append(make("span", "script-builtin", "script-builtin", "Built-in"));
		}
		const meta = make("div", "script-meta");
		const author = make("span", "script-author", "script-author", script.author ?? "");
		author.hidden = !script.author;
		const count = (script.characterIds ?? []).length;
		const countText = `${count} character${count === 1 ? "" : "s"}`;
		meta.append(
			author,
			make("span", "script-count", "script-count", countText),
		);
		const actions = make("div", "actions");
		const exportButton = make("button", "", "export-script", "Export");
		exportButton.type = "button";
		exportButton.setAttribute("aria-label", `Export ${script.name ?? "script"}`);
		exportButton.addEventListener("click", () => void exportScript(script.id));
		actions.append(exportButton);
		if (!script.builtin) {
			const deleteButton = make("button", "", "delete-script", "Delete");
			deleteButton.type = "button";
			deleteButton.setAttribute("aria-label", `Delete ${script.name ?? "script"}`);
			deleteButton.addEventListener("click", () => void deleteScript(script.id));
			actions.append(deleteButton);
		}
		row.append(head, meta, actions);
		scriptList.append(row);
	}
}

async function refreshScripts() {
	const result = await invoke("list_scripts");
	if (result && typeof result === "object") {
		libraryList = {
			characters: Array.isArray(result.characters) ? result.characters : [],
			scripts: Array.isArray(result.scripts) ? result.scripts : [],
		};
	}
	renderScripts();
}

function showImportError(message) {
	importError.textContent = message;
	importError.hidden = !message;
	if (message) {
		importSummary.hidden = true;
		clearChildren(importSummary);
	}
}

function renderSummary(files, paths) {
	clearChildren(importSummary);
	const nameById = new Map();
	for (const entry of Array.isArray(libraryList.characters)
		? libraryList.characters
		: []) {
		if (entry && typeof entry.id === "string") nameById.set(entry.id, entry.name);
	}
	const list = Array.isArray(files) ? files : [];
	list.forEach((file, index) => {
		const block = make("div", "import-file", "import-file");
		block.append(
			make(
				"div",
				"import-file-name",
				"import-file-name",
				baseName(paths[index] ?? `file ${index + 1}`),
			),
		);
		const added = Array.isArray(file?.added) ? file.added : [];
		const addedText =
			added.length === 0
				? "No characters added"
				: `${added.length} character${added.length === 1 ? "" : "s"} added: ${added
						.map((character) => character?.name ?? character?.id ?? "")
						.join(", ")}`;
		block.append(make("p", "import-added", "import-added", addedText));
		const resolved = Array.isArray(file?.resolved) ? file.resolved : [];
		const resolvedEl = make("div", "import-resolved", "import-resolved");
		if (resolved.length > 0) {
			resolvedEl.append(
				make(
					"div",
					"import-resolved-title",
					undefined,
					`${resolved.length} ${resolved.length === 1 ? "entry" : "entries"} resolved from the library`,
				),
			);
			for (const item of resolved) {
				const entry = item?.entry ?? "";
				const id = item?.id ?? "";
				const name = nameById.get(id) ?? id;
				resolvedEl.append(
					make(
						"div",
						"import-resolved-item",
						undefined,
						`${entry} → ${name}`,
					),
				);
			}
		}
		resolvedEl.hidden = resolved.length === 0;
		block.append(resolvedEl);
		const script = file?.script ?? null;
		const savedText = script
			? `Script saved: ${script.meta?.name ?? "Untitled script"}`
			: "No script saved";
		block.append(make("p", "import-saved", "import-saved", savedText));
		importSummary.append(block);
	});
	importSummary.hidden = false;
	importError.hidden = true;
	importError.textContent = "";
}

function openConflicts(conflicts, paths) {
	pendingImport = { paths: [...paths], choices: {} };
	clearChildren(conflictList);
	conflictsFile.textContent = `Conflicts in ${paths.map(baseName).join(", ")}`;
	confirmImportButton.disabled = true;
	conflicts.forEach((conflict, index) => {
		const row = make("div", "conflict-row", "conflict-row");
		row.append(
			make(
				"strong",
				"conflict-name",
				"conflict-name",
				conflict.existing?.name ?? conflict.incoming?.name ?? conflict.id,
			),
		);
		const columns = make("div", "conflict-columns");
		const existing = make("div", "conflict-column");
		existing.append(make("h3", undefined, undefined, "Existing"));
		existing.append(
			make(
				"p",
				"conflict-ability",
				"conflict-existing",
				conflict.existing?.ability ?? "",
			),
		);
		const incoming = make("div", "conflict-column");
		incoming.append(make("h3", undefined, undefined, "New"));
		incoming.append(
			make(
				"p",
				"conflict-ability",
				"conflict-incoming",
				conflict.incoming?.ability ?? "",
			),
		);
		columns.append(existing, incoming);
		const choices = make("div", "conflict-choices");
		for (const [value, label] of [
			["replace", "Replace"],
			["keep", "Keep both"],
		]) {
			const labelEl = make("label", "conflict-choice");
			const input = document.createElement("input");
			input.type = "radio";
			input.name = `conflict-${index}`;
			input.value = value;
			input.addEventListener("change", () => {
				if (!input.checked) return;
				// shortcut: choices are keyed by the existing character's id, so two
				// rows for that character share one choice; upgrade when the host
				// takes a choice per conflict.
				pendingImport.choices[conflict.id] = value;
				confirmImportButton.disabled = !conflicts.every(
					(item) => pendingImport.choices[item.id] !== undefined,
				);
			});
			labelEl.append(input, document.createTextNode(` ${label}`));
			choices.append(labelEl);
		}
		row.append(columns, choices);
		conflictList.append(row);
	});
	if (!conflictsDialog.open) conflictsDialog.showModal();
}

async function applyImportResult(result, paths) {
	if (!result || typeof result !== "object") {
		showImportError("The import gave no answer.");
		return;
	}
	if (result.status === "imported") {
		await refreshScripts();
		renderSummary(result.files, paths);
		return;
	}
	if (result.status === "invalid") {
		showImportError(result.message ?? "The file could not be imported.");
		return;
	}
	if (result.status === "unresolved") {
		const ids = Array.isArray(result.ids) ? result.ids : [];
		showImportError(
			`These characters are not in the library: ${ids.join(", ")}\nAdd a file that includes these characters first, then try again.`,
		);
		return;
	}
	if (result.status === "conflicts") {
		importSummary.hidden = true;
		clearChildren(importSummary);
		importError.hidden = true;
		importError.textContent = "";
		openConflicts(
			Array.isArray(result.conflicts) ? result.conflicts : [],
			paths,
		);
		return;
	}
	showImportError("The import gave an unexpected answer.");
}

async function importPaths(paths, choices) {
	try {
		const result = await invoke("import_files", { paths, choices });
		await applyImportResult(result, paths);
	} catch (error) {
		showImportError(errorMessage(error));
	}
}

async function exportScript(id) {
	try {
		const result = await invoke("export_script", { id });
		const path = result && typeof result === "object" ? result.path ?? "" : "";
		exportSaved.textContent = `Saved to ${path}`;
		exportSaved.hidden = false;
		importError.hidden = true;
		importError.textContent = "";
	} catch (error) {
		exportSaved.hidden = true;
		showImportError(errorMessage(error));
	}
}

async function deleteScript(id) {
	try {
		await invoke("delete_script", { id });
		await refreshScripts();
	} catch (error) {
		showImportError(errorMessage(error));
	}
}

addScriptsButton.addEventListener("click", async () => {
	let picked;
	try {
		picked = await invoke("pick_script_files");
	} catch (error) {
		showImportError(errorMessage(error));
		return;
	}
	const paths = Array.isArray(picked) ? picked : [];
	if (paths.length === 0) return;
	await importPaths(paths, {});
});

cancelImportButton.addEventListener("click", () => {
	pendingImport = { paths: [], choices: {} };
	conflictsDialog.close();
});

confirmImportButton.addEventListener("click", async () => {
	if (confirmImportButton.disabled) return;
	const paths = [...pendingImport.paths];
	const choices = { ...pendingImport.choices };
	conflictsDialog.close();
	await importPaths(paths, choices);
});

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
void refreshScripts().catch((error) => showImportError(errorMessage(error)));
setInterval(() => void refresh(), 300);
