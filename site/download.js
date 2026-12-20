import { chooseInstaller } from "./installer.js";

function webglRenderer() {
	try {
		const gl = document.createElement("canvas").getContext("webgl");
		if (!gl) return "";
		const ext = gl.getExtension("WEBGL_debug_renderer_info");
		return String(
			ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
		).toLowerCase();
	} catch {
		return "";
	}
}

async function detectArchitecture(platform) {
	const uaData = navigator.userAgentData;
	if (uaData?.getHighEntropyValues) {
		try {
			const high = await uaData.getHighEntropyValues(["architecture"]);
			if (high?.architecture) return high.architecture;
		} catch {}
	}
	if (/mac/i.test(platform)) {
		const renderer = webglRenderer();
		if (renderer.includes("apple")) return "arm";
		if (renderer.includes("intel")) return "x86";
	}
	return "";
}

async function init() {
	const platform = navigator.userAgentData?.platform || navigator.platform || "";
	const userAgent = navigator.userAgent || "";
	const architecture = await detectArchitecture(platform);
	const key = chooseInstaller({ platform, userAgent, architecture });

	const button = document.getElementById("download-button");
	const links = document.querySelectorAll("[data-installer]");

	const selected = key
		? [...links].find((link) => link.dataset.installer === key)
		: null;

	if (selected) {
		button.href = selected.href;
		button.hidden = false;
		for (const link of links) {
			link.hidden = link.dataset.installer === key;
		}
	} else {
		button.hidden = true;
		for (const link of links) link.hidden = false;
	}
}

init();
