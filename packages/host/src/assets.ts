import { getAsset, isSea } from "node:sea";

export type SeaAssetIndex = {
	client: string[];
	pack: string[];
};

let cachedIndex: SeaAssetIndex | null = null;

export function isSeaRuntime(): boolean {
	return isSea();
}

export function seaAssetIndex(): SeaAssetIndex {
	if (!cachedIndex) {
		cachedIndex = JSON.parse(
			getAsset("asset-index.json", "utf8"),
		) as SeaAssetIndex;
	}
	return cachedIndex;
}

export function readSeaAsset(key: string): Buffer {
	return Buffer.from(getAsset(key));
}

export function readSeaAssetText(key: string): string {
	return getAsset(key, "utf8");
}
