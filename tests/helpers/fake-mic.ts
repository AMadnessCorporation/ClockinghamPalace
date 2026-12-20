import type { Browser, BrowserContext } from "@playwright/test";

// Chromium's fake capture device accepts echoCancellation: "all" but produces
// silence, so audio tests request standard echo cancellation to stay audible.
function useStandardEchoCancellation(): void {
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices) return;
	const getUserMedia = mediaDevices.getUserMedia.bind(mediaDevices);
	mediaDevices.getUserMedia = (constraints?: MediaStreamConstraints) => {
		const audio = constraints?.audio;
		if (
			audio &&
			typeof audio === "object" &&
			(audio as { echoCancellation?: unknown }).echoCancellation === "all"
		) {
			constraints = {
				...constraints,
				audio: { ...audio, echoCancellation: true },
			};
		}
		return getUserMedia(constraints);
	};
}

export async function installAudibleFakeMic(
	context: BrowserContext,
): Promise<void> {
	await context.addInitScript(useStandardEchoCancellation);
}

const patched = new WeakSet<Browser>();

export function patchBrowserNewContexts(browser: Browser): void {
	if (patched.has(browser)) return;
	patched.add(browser);
	const original = browser.newContext.bind(browser);
	browser.newContext = async (...args) => {
		const context = await original(...args);
		await installAudibleFakeMic(context);
		return context;
	};
}
