import { voteSoundsEnabled } from "../dom.js";
import type { PublicTableState } from "../types.js";

let audioContext: AudioContext | null = null;
let seenCountedSeats = new Set<number>();
let endTonePlayed = false;

function context(): AudioContext | null {
	const Ctor =
		window.AudioContext ??
		(
			window as unknown as {
				webkitAudioContext?: typeof AudioContext;
			}
		).webkitAudioContext;
	if (!Ctor) return null;
	if (!audioContext) audioContext = new Ctor();
	return audioContext;
}

export function unlockVoteAudio(): void {
	if (!voteSoundsEnabled()) return;
	const ctx = context();
	if (!ctx) return;
	if (ctx.state === "suspended") void ctx.resume().catch(() => {});
}

function playTone(frequency: number, duration: number, level: number): void {
	if (!voteSoundsEnabled()) return;
	const ctx = context();
	if (!ctx) return;
	if (ctx.state === "suspended") void ctx.resume().catch(() => {});
	const oscillator = ctx.createOscillator();
	const gain = ctx.createGain();
	const now = ctx.currentTime;
	oscillator.type = "sine";
	oscillator.frequency.value = frequency;
	gain.gain.setValueAtTime(0.0001, now);
	gain.gain.exponentialRampToValueAtTime(level, now + 0.012);
	gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
	oscillator.connect(gain);
	gain.connect(ctx.destination);
	oscillator.start(now);
	oscillator.stop(now + duration + 0.02);
}

export function updateVoteSounds(state: PublicTableState): void {
	const nomination = state.nomination;
	if (!nomination?.locked) {
		seenCountedSeats = new Set();
		endTonePlayed = false;
		return;
	}
	const votes = nomination.votes ?? {};
	const countedSeats = Object.entries(votes)
		.filter(([, vote]) => vote.counted)
		.map(([seat]) => Number(seat));
	if (nomination.complete !== true && countedSeats.length === 0) {
		seenCountedSeats = new Set();
		endTonePlayed = false;
	}
	for (const seatNumber of countedSeats) {
		if (seenCountedSeats.has(seatNumber)) continue;
		seenCountedSeats.add(seatNumber);
		playTone(520, 0.06, 0.04);
	}
	if (nomination.complete === true && !endTonePlayed) {
		endTonePlayed = true;
		playTone(780, 0.18, 0.05);
	}
}
