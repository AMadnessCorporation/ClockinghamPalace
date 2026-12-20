export const scenarioMode =
	new URLSearchParams(window.location.search).get("scenario") === "1";
export const debugMode = new URLSearchParams(window.location.search).has("debug");

if (scenarioMode) {
	document.documentElement.classList.add("scenario-mode");
}
