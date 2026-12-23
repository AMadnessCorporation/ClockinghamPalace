// Chromium flags that keep test audio off the speakers. A spec's launchOptions replaces the config's.
export const launchArgs = ["--mute-audio"];

// Linux WebKit rejects Chromium flags, for specs that launch WebKit themselves.
export const webkitLaunchOptions = { args: [] };
