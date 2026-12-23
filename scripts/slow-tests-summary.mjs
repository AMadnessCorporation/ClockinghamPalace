// Writes the slowest browser tests and spec files, with their times, as GitHub
// job summary markdown. Takes the JSON reporter's files from every shard.
import { readFileSync } from "node:fs";

const MOST = 15;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

const tests = [];
for (const file of process.argv.slice(2)) {
	const report = JSON.parse(readFileSync(file, "utf8"));
	const walk = (suite) => {
		for (const spec of suite.specs ?? []) {
			for (const test of spec.tests) {
				for (const result of test.results) {
					if (result.status === "skipped") continue;
					tests.push({
						name: `${suite.file}: ${spec.title}`,
						status: result.status,
						ms: result.duration,
					});
				}
			}
		}
		for (const child of suite.suites ?? []) walk(child);
	}
	for (const suite of report.suites ?? []) walk(suite);
}

const bySlowest = (a, b) => b.ms - a.ms;
const table = (head, rows) =>
	[
		`| ${head.join(" | ")} |`,
		`| ${head.map(() => "---").join(" | ")} |`,
		...rows.map((row) => `| ${row.join(" | ")} |`),
	].join("\n");

const files = new Map();
for (const test of tests) {
	const file = test.name.slice(0, test.name.indexOf(": "));
	files.set(file, (files.get(file) ?? 0) + test.ms);
}

console.log(
	[
		"## Browser test time",
		`${seconds(tests.reduce((sum, test) => sum + test.ms, 0))} of test time across ${tests.length} tests in ${files.size} spec files.`,
		"",
		`### ${MOST} slowest tests`,
		table(
			["Test", "Time"],
			tests
				.sort(bySlowest)
				.slice(0, MOST)
				.map((test) => [
					test.status === "passed" ? test.name : `${test.name} (${test.status})`,
					seconds(test.ms),
				]),
		),
		"",
		`### ${MOST} slowest spec files`,
		table(
			["File", "Time"],
			[...files]
				.sort((a, b) => b[1] - a[1])
				.slice(0, MOST)
				.map(([file, ms]) => [file, seconds(ms)]),
		),
		"",
	].join("\n"),
);
