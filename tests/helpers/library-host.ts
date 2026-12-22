import {
	root as repoRoot,
	runCommand,
	startHostProcess,
} from "./desktop-host.js";

export const root = repoRoot;
export { runCommand, startHostProcess };

/** The local address the host prints when it starts. */
export function baseUrlFrom(text: string): string {
	const match = text.match(/(?:^|\r?\n)(http:\/\/127\.0\.0\.1:\d+)\r?(?:\n|$)/);
	if (!match?.[1]) throw new Error(`No local base URL in output:\n${text}`);
	return match[1];
}
