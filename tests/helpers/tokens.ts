import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** The value of one variable defined in the client's styles/tokens.css. */
export function tokenValue(name: string): string {
	const tokens = readFileSync(
		resolve(
			import.meta.dirname,
			"../../packages/client/src/styles/tokens.css",
		),
		"utf8",
	);
	const match = tokens.match(new RegExp(`${name}:\\s*([^;]+);`));
	if (!match) throw new Error(`styles/tokens.css does not define ${name}`);
	return match[1].trim();
}
