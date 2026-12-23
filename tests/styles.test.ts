import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { root, startHostProcess } from "./helpers/desktop-host.js";
import { tokenValue } from "./helpers/tokens.js";

const clientSrc = resolve(root, "packages/client/src");
const clientDist = resolve(root, "packages/client/dist");
const tokensFile = "styles/tokens.css";

// A hex or rgb/hsl colour: a # and 3 to 8 hex digits, or an rgb()/hsl() call.
const COLOUR =
	/(?<![\w-])#[0-9a-fA-F]{3,8}(?![\w-])|rgba?\(|hsla?\(/i;

function textFiles(dir: string, prefix = ""): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir).sort()) {
		const rel = prefix ? `${prefix}/${entry}` : entry;
		if (statSync(join(dir, entry)).isDirectory()) {
			files.push(...textFiles(join(dir, entry), rel));
		} else if (!/\.(woff2?|png|ico)$/.test(entry)) {
			files.push(rel);
		}
	}
	return files;
}

function linkedStyleSheets(html: string): string[] {
	return Array.from(
		html.matchAll(/<link rel="stylesheet" href="([^"]+)" \/>/g),
		(match) => match[1],
	);
}

function colourOffenders(base: string, files: string[]): string[] {
	const offenders: string[] = [];
	for (const file of files) {
		if (file === tokensFile) continue;
		let text = readFileSync(join(base, file), "utf8");
		// The browser UI colour cannot read a variable; it is checked against
		// the page surface token below.
		if (file === "index.html") {
			text = text.replace(/<meta name="theme-color"[^>]*>/, "");
		}
		text.split("\n").forEach((line, index) => {
			if (COLOUR.test(line)) offenders.push(`${file}:${index + 1}`);
		});
	}
	return offenders;
}

describe("C11 client styles", () => {
	it("uses a hex or rgb colour only inside styles/tokens.css", () => {
		expect(colourOffenders(clientSrc, textFiles(clientSrc))).toEqual([]);
	});

	it("sets the browser UI colour to the page surface token", () => {
		const html = readFileSync(join(clientSrc, "index.html"), "utf8");
		const theme = html.match(
			/<meta name="theme-color" content="([^"]+)" \/>/,
		)?.[1];
		expect(theme).toBe(tokenValue("--surface-page"));
	});

	it("links styles/tokens.css first and every other style file once", () => {
		const html = readFileSync(join(clientSrc, "index.html"), "utf8");
		const hrefs = linkedStyleSheets(html);
		expect(hrefs[0]).toBe(`/${tokensFile}`);
		const files = readdirSync(join(clientSrc, "styles"))
			.filter((file) => file.endsWith(".css"))
			.map((file) => `/styles/${file}`)
			.sort();
		expect([...new Set(hrefs)].sort()).toEqual(files);
	});

	it("copies every linked stylesheet into dist and serves it on a table route", async () => {
		execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
		const host = await startHostProcess(["--port", "0"]);
		try {
			const [, origin, tableId] = await host.waitFor(
				/Join link: (http:\/\/[^\s]+)\/t\/([^\s]+)/,
			);
			const page = await fetch(`${origin}/t/${tableId}`);
			expect(page.status).toBe(200);
			const hrefs = linkedStyleSheets(await page.text());
			expect(hrefs.length).toBeGreaterThan(1);
			for (const href of hrefs) {
				const file = href.replace(/^\//, "");
				expect(existsSync(join(clientDist, file)), `${file} in dist`).toBe(
					true,
				);
				const res = await fetch(`${origin}${href}`);
				expect(res.status, href).toBe(200);
				expect(res.headers.get("content-type"), href).toMatch(/text\/css/);
				expect(await res.text(), href).toBe(
					readFileSync(join(clientSrc, file), "utf8"),
				);
			}
			expect(colourOffenders(clientDist, hrefs.map((h) => h.slice(1)))).toEqual(
				[],
			);
		} finally {
			await host.stop();
		}
	}, 60_000);
});
