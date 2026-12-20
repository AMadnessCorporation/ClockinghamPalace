const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
	process.stderr.write(
		`Clockingham Palace needs Node 22.5 or newer. This Node is ${process.versions.node}.\n`,
	);
	process.exit(1);
}
import("./cli-main.js").catch((error: unknown) => {
	process.stderr.write(
		`${error instanceof Error ? error.message : String(error)}\n`,
	);
	process.exit(1);
});
