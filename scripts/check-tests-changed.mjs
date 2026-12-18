import { execFileSync } from "node:child_process";

let changed = process.env.CHANGED_FILES?.split(/[\r\n]+/).filter(Boolean);
if (changed === undefined) {
	const base = process.env.GITHUB_BASE_REF
		? `origin/${process.env.GITHUB_BASE_REF}`
		: "HEAD~1";
	changed = execFileSync(
		"git",
		["-c", "safe.directory=*", "diff", "--name-only", `${base}...HEAD`],
		{ encoding: "utf8" },
	)
		.split("\n")
		.filter(Boolean);
}

const labels = (process.env.PR_LABELS ?? "")
	.split(",")
	.map((label) => label.trim());

const sourceChanged = changed.some((file) => file.startsWith("packages/"));
const testChanged = changed.some(
	(file) => file.startsWith("tests/") || /\.(test|spec)\./.test(file),
);

if (sourceChanged && !testChanged && !labels.includes("no-test")) {
	console.error(
		"Source files under packages/ changed without any test changes. Add tests or apply the no-test label.",
	);
	process.exit(1);
}
