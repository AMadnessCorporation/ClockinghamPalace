// A spec's launchOptions replaces the config's, so specs that set any must build on this list.
export const launchArgs = [
	"--use-fake-device-for-media-stream",
	"--use-fake-ui-for-media-stream",
	"--mute-audio",
	"--autoplay-policy=no-user-gesture-required",
];
