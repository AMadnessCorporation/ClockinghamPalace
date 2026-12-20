export function tableViewHtml(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Table view</title>
<style>
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
	font-family: "Inter", "Space Grotesk", system-ui, sans-serif;
	background: #0c0814;
	color: #efe8f7;
	display: flex;
	flex-direction: column;
	height: 100vh;
	overflow: hidden;
}
.toolbar {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	flex-wrap: wrap;
	padding: 10px 14px;
	background: #0e0917;
	border-bottom: 1px solid #241a35;
}
.title { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.toolbar h1 {
	margin: 0;
	font-family: "Space Grotesk", "Inter", system-ui, sans-serif;
	font-size: 17px;
	font-weight: 600;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.step-label { color: #cbbfe0; font-size: 12.5px; white-space: nowrap; }
.controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
button, select {
	min-height: 36px;
	padding: 0 12px;
	border-radius: 8px;
	border: 1px solid #3a2c52;
	background: #241a35;
	color: #efe8f7;
	font: inherit;
	font-size: 13px;
	font-weight: 600;
}
button { cursor: pointer; }
button:disabled { opacity: 0.45; cursor: not-allowed; }
button[data-action="reset-scenario"] { border-color: #f0b45a; }
button:focus-visible, select:focus-visible { outline: 2px solid #f0b45a; outline-offset: 2px; }
.panes {
	flex: 1 1 auto;
	min-height: 0;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
	gap: 8px;
	padding: 10px;
	overflow: auto;
}
.pane {
	min-width: 0;
	min-height: 180px;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	border: 1px solid #241a35;
	border-radius: 10px;
	background: #120c1c;
}
.pane-header {
	flex: 0 0 auto;
	padding: 6px 10px;
	font-size: 12px;
	font-weight: 600;
	color: #cbbfe0;
	background: #0e0917;
	border-bottom: 1px solid #241a35;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.pane iframe {
	flex: 1 1 auto;
	width: 100%;
	min-height: 140px;
	border: 0;
	background: #0c0814;
}
</style>
</head>
<body>
<header class="toolbar" data-testid="scenario-toolbar">
	<div class="title">
		<h1 id="scenario-name">Scenario</h1>
		<span class="step-label" id="step-label"></span>
	</div>
	<div class="controls">
		<button type="button" data-action="prev-step">Previous</button>
		<select data-action="jump-step" aria-label="Jump to step"></select>
		<button type="button" data-action="next-step">Next</button>
		<button type="button" data-action="reset-scenario">Reset</button>
	</div>
</header>
<main class="panes" id="panes"></main>
<script>
(function () {
	var panes = document.getElementById("panes");
	var nameEl = document.getElementById("scenario-name");
	var stepLabelEl = document.getElementById("step-label");
	var prevBtn = document.querySelector('[data-action="prev-step"]');
	var nextBtn = document.querySelector('[data-action="next-step"]');
	var jumpSelect = document.querySelector('[data-action="jump-step"]');
	var resetBtn = document.querySelector('[data-action="reset-scenario"]');
	var currentMeta = null;
	var paneSignature = "";

	function signature(meta) {
		return JSON.stringify({
			tableId: meta.tableId,
			gameId: meta.gameId,
			viewers: meta.viewers.map(function (viewer) {
				return {
					token: viewer.token,
					role: viewer.role,
					name: viewer.name,
					seatNumber: viewer.seatNumber
				};
			})
		});
	}

	function paneTitle(viewer) {
		if (viewer.role === "storyteller") return "Storyteller · " + viewer.name;
		if (viewer.role === "player") {
			return "Seat " + viewer.seatNumber + " · " + viewer.name;
		}
		return "Spectator · " + viewer.name;
	}

	function frameUrl(meta, token) {
		var url = new URL("/t/" + encodeURIComponent(meta.tableId), window.location.origin);
		url.searchParams.set("scenario", "1");
		url.hash = "token=" + encodeURIComponent(token);
		return url.toString();
	}

	function renderPanes(meta) {
		panes.replaceChildren();
		for (var i = 0; i < meta.viewers.length; i += 1) {
			var viewer = meta.viewers[i];
			var pane = document.createElement("section");
			pane.className = "pane";
			pane.dataset.testid = "scenario-pane";
			pane.dataset.role = viewer.role;
			if (viewer.role === "player" && viewer.seatNumber !== null) {
				pane.dataset.seat = String(viewer.seatNumber);
			}
			var header = document.createElement("div");
			header.className = "pane-header";
			header.textContent = paneTitle(viewer);
			var frame = document.createElement("iframe");
			frame.title = paneTitle(viewer);
			frame.src = frameUrl(meta, viewer.token);
			pane.append(header, frame);
			panes.append(pane);
		}
	}

	function renderSteps(meta) {
		var labels = meta.stepLabels || [];
		jumpSelect.replaceChildren();
		for (var i = 0; i < labels.length; i += 1) {
			var option = document.createElement("option");
			option.value = String(i);
			option.textContent = labels[i];
			jumpSelect.append(option);
		}
		jumpSelect.value = String(meta.stepIndex);
	}

	function applyMeta(meta) {
		if (!meta) return;
		currentMeta = meta;
		nameEl.textContent = meta.name;
		stepLabelEl.textContent = meta.stepLabel || "";
		renderSteps(meta);
		prevBtn.disabled = meta.stepIndex <= 0;
		nextBtn.disabled = meta.stepIndex >= meta.stepCount - 1;
		var nextSignature = signature(meta);
		if (nextSignature !== paneSignature) {
			paneSignature = nextSignature;
			renderPanes(meta);
		}
	}

	async function post(url, body) {
		try {
			var res = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body || {})
			});
			if (res.ok) applyMeta(await res.json());
		} catch {
			// The next event or reload resyncs the view.
		}
	}

	prevBtn.addEventListener("click", function () {
		if (!currentMeta) return;
		post("/api/dev/scenario/step", { stepIndex: currentMeta.stepIndex - 1 });
	});
	nextBtn.addEventListener("click", function () {
		if (!currentMeta) return;
		post("/api/dev/scenario/step", { stepIndex: currentMeta.stepIndex + 1 });
	});
	jumpSelect.addEventListener("change", function () {
		post("/api/dev/scenario/step", { stepIndex: Number(jumpSelect.value) });
	});
	resetBtn.addEventListener("click", function () {
		post("/api/dev/scenario/reset", {});
	});

	fetch("/api/dev/scenario")
		.then(function (res) { return res.ok ? res.json() : null; })
		.then(applyMeta)
		.catch(function () {});

	try {
		var events = new EventSource("/api/dev/scenario/events");
		events.onmessage = function (event) {
			try {
				applyMeta(JSON.parse(event.data));
			} catch {
				// Ignore malformed frames.
			}
		};
	} catch {
		// SSE is unavailable; controls still work through POST responses.
	}
})();
</script>
</body>
</html>`;
}
