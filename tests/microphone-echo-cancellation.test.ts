import { describe, expect, it } from "vitest";
import { createComms } from "../packages/client/src/comms/index.js";

type FakeTrackSettings = {
	echoCancellation?: unknown;
};

type FakeTrack = {
	kind: "audio";
	enabled: boolean;
	stop: () => void;
	getSettings: () => FakeTrackSettings;
};

class FakeMediaStream {
	private tracks: FakeTrack[];

	constructor(tracks: FakeTrack[] = []) {
		this.tracks = tracks;
	}

	getTracks(): FakeTrack[] {
		return this.tracks;
	}

	getAudioTracks(): FakeTrack[] {
		return this.tracks.filter((track) => track.kind === "audio");
	}
}

function fakeTrack(settings: FakeTrackSettings): FakeTrack {
	return {
		kind: "audio",
		enabled: true,
		stop: () => {},
		getSettings: () => settings,
	};
}

type SavedGlobals = {
	navigator: PropertyDescriptor | undefined;
	window: unknown;
	MediaStream: unknown;
};

function installFakeBrowser(
	respond: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
): { calls: MediaStreamConstraints[]; saved: SavedGlobals } {
	const holder = globalThis as unknown as Record<string, unknown>;
	const saved: SavedGlobals = {
		navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
		window: holder.window,
		MediaStream: holder.MediaStream,
	};
	const calls: MediaStreamConstraints[] = [];
	Object.defineProperty(globalThis, "navigator", {
		value: {
			mediaDevices: {
				getUserMedia: (constraints: MediaStreamConstraints) => {
					calls.push(constraints);
					return respond(constraints);
				},
			},
		},
		configurable: true,
	});
	holder.window = {
		setInterval: (fn: () => void, ms?: number) =>
			globalThis.setInterval(fn, ms) as unknown as number,
		clearInterval: (id: number) => globalThis.clearInterval(id),
		addEventListener: () => {},
		removeEventListener: () => {},
	};
	holder.MediaStream = FakeMediaStream;
	return { calls, saved };
}

function restoreFakeBrowser(saved: SavedGlobals): void {
	const holder = globalThis as unknown as Record<string, unknown>;
	if (saved.navigator) {
		Object.defineProperty(globalThis, "navigator", saved.navigator);
	}
	holder.window = saved.window;
	holder.MediaStream = saved.MediaStream;
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

function constraintError(): DOMException {
	const error = new DOMException(
		"echoCancellation constraint could not be satisfied",
		"OverconstrainedError",
	);
	Object.defineProperty(error, "constraint", {
		value: "echoCancellation",
	});
	return error;
}

describe("microphone echo cancellation", () => {
	it("requests full echo cancellation with noise suppression and auto gain unchanged", async () => {
		const track = fakeTrack({ echoCancellation: "all" });
		const { calls, saved } = installFakeBrowser(async () =>
			(new FakeMediaStream([track]) as unknown as MediaStream),
		);
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			comms = createComms({ mic: true, sendSignal: () => {} });
			await settle();
			expect(calls).toHaveLength(1);
			expect(calls[0]).toEqual({
				audio: {
					channelCount: 1,
					echoCancellation: "all",
					noiseSuppression: true,
					autoGainControl: true,
				},
				video: false,
			});
			const diagnostics = await comms.getDiagnostics();
			expect(diagnostics.hasMic).toBe(true);
			expect(diagnostics.echoCancellation).toBe("all");
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it.each([
		["a type error", new TypeError("echoCancellation must be a boolean")],
		["a constraint error", constraintError()],
	] as const)(
		"falls back to true when full echo cancellation is rejected with %s and logs the resulting setting",
		async (_label, rejection) => {
			const track = fakeTrack({ echoCancellation: true });
			const { calls, saved } = installFakeBrowser(async (constraints) => {
				const audio = constraints.audio as {
					echoCancellation?: unknown;
				};
				if (audio.echoCancellation === "all") throw rejection;
				return new FakeMediaStream([track]) as unknown as MediaStream;
			});
			let comms: ReturnType<typeof createComms> | null = null;
			try {
				comms = createComms({ mic: true, sendSignal: () => {} });
				await settle();
				expect(calls).toHaveLength(2);
				expect(calls[0]).toEqual({
					audio: {
						channelCount: 1,
						echoCancellation: "all",
						noiseSuppression: true,
						autoGainControl: true,
					},
					video: false,
				});
				expect(calls[1]).toEqual({
					audio: {
						channelCount: 1,
						echoCancellation: true,
						noiseSuppression: true,
						autoGainControl: true,
					},
					video: false,
				});
				const diagnostics = await comms.getDiagnostics();
				expect(diagnostics.hasMic).toBe(true);
				expect(diagnostics.echoCancellation).toBe(true);
			} finally {
				comms?.stop();
				restoreFakeBrowser(saved);
			}
		},
	);

	it("does not retry when the microphone request fails for another reason", async () => {
		const { calls, saved } = installFakeBrowser(async () => {
			throw new DOMException("Permission denied", "NotAllowedError");
		});
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			comms = createComms({ mic: true, sendSignal: () => {} });
			await settle();
			expect(calls).toHaveLength(1);
			expect((await comms.getDiagnostics()).hasMic).toBe(false);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});

	it("retries only once when the fallback also fails", async () => {
		const { calls, saved } = installFakeBrowser(async (constraints) => {
			const audio = constraints.audio as { echoCancellation?: unknown };
			if (audio.echoCancellation === "all") {
				throw new TypeError("echoCancellation must be a boolean");
			}
			throw new DOMException("Device unavailable", "NotFoundError");
		});
		let comms: ReturnType<typeof createComms> | null = null;
		try {
			comms = createComms({ mic: true, sendSignal: () => {} });
			await settle();
			expect(calls).toHaveLength(2);
			expect((await comms.getDiagnostics()).hasMic).toBe(false);
		} finally {
			comms?.stop();
			restoreFakeBrowser(saved);
		}
	});
});
