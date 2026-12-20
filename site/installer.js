export function chooseInstaller({ platform = "", userAgent = "", architecture = "" } = {}) {
	const plat = String(platform).toLowerCase();
	const ua = String(userAgent).toLowerCase();
	const arch = String(architecture).toLowerCase();
	const both = `${plat} ${ua}`;

	if (/iphone|ipad|ipod|\bios\b/.test(both)) return null;
	if (/android/.test(both)) return null;
	if (/chrome ?os|cros/.test(both)) return null;

	if (/mac/.test(both)) {
		if (arch === "arm") return "macos-arm64";
		if (arch === "x86" || arch === "x64") return "macos-x64";
		return null;
	}
	if (/^win|windows/.test(plat) || /\bwindows\b/.test(ua)) return "windows-x64";
	if (/linux/.test(both)) return "linux-x64";
	return null;
}
