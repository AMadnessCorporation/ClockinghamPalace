import { type BrowserContext, expect, test } from "@playwright/test";
import { joinPlayer, PHONE } from "./helpers/conversations.js";
import { startHost } from "./helpers/host.js";

const TOUCH_PHONE = { hasTouch: true, isMobile: true };

type Rgba = { r: number; g: number; b: number; a: number };

function parseColors(value: string): Rgba[] {
	const colors: Rgba[] = [];
	for (const match of value.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
		const hex = match[1] ?? "";
		if (hex.length === 3) {
			colors.push({
				r: Number.parseInt(`${hex[0]}${hex[0]}`, 16),
				g: Number.parseInt(`${hex[1]}${hex[1]}`, 16),
				b: Number.parseInt(`${hex[2]}${hex[2]}`, 16),
				a: 1,
			});
		} else {
			colors.push({
				r: Number.parseInt(hex.slice(0, 2), 16),
				g: Number.parseInt(hex.slice(2, 4), 16),
				b: Number.parseInt(hex.slice(4, 6), 16),
				a: 1,
			});
		}
	}
	for (const match of value.matchAll(/rgba?\(([^)]+)\)/gi)) {
		const parts = (match[1] ?? "")
			.split(/[\s,/]+/)
			.filter(Boolean)
			.map(Number);
		if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) {
			continue;
		}
		colors.push({
			r: parts[0] ?? 0,
			g: parts[1] ?? 0,
			b: parts[2] ?? 0,
			a: parts[3] ?? 1,
		});
	}
	return colors;
}

function colorKey(color: Rgba): string {
	return `${color.r},${color.g},${color.b}`;
}

function isDark(color: Rgba): boolean {
	return color.r <= 0x30 && color.g <= 0x30 && color.b <= 0x30;
}

test.describe("Safari layout", () => {
	test("the bottom tabs are fully inside the visible viewport with the browser toolbar shown", async ({
		browser,
	}) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const phone = await joinPlayer(
				browser,
				host,
				"Mo",
				1,
				PHONE,
				TOUCH_PHONE,
			);
			context = phone.context;
			const page = phone.page;
			// Safari's toolbar takes visible height away from the large viewport.
			await page.setViewportSize({ width: 390, height: 700 });

			const css = await page.evaluate(() => {
				const badVh: string[] = [];
				const tableDvh: string[] = [];
				const safeAreaSelectors: string[] = [];
				const styleRules: CSSStyleRule[] = [];
				const visit = (rules: CSSRuleList) => {
					for (const rule of Array.from(rules)) {
						if (rule instanceof CSSStyleRule) {
							styleRules.push(rule);
						} else if ("cssRules" in rule) {
							visit((rule as CSSGroupingRule).cssRules);
						}
					}
				};
				for (const sheet of Array.from(document.styleSheets)) {
					try {
						visit(sheet.cssRules);
					} catch {
						// Cross-origin sheets are not used by the client.
					}
				}
				const safeVariables = new Set<string>();
				for (const rule of styleRules) {
					for (let index = 0; index < rule.style.length; index += 1) {
						const property = rule.style[index];
						if (!property?.startsWith("--")) continue;
						if (
							rule.style
								.getPropertyValue(property)
								.includes("env(safe-area-inset-bottom)")
						) {
							safeVariables.add(property);
						}
					}
				}
				const usesSafeArea = (value: string) =>
					value.includes("env(safe-area-inset-bottom)") ||
					Array.from(safeVariables).some((variable) =>
						value.includes(`var(${variable})`),
					);
				for (const rule of styleRules) {
					for (let index = 0; index < rule.style.length; index += 1) {
						const property = rule.style[index];
						if (!property) continue;
						const value = rule.style.getPropertyValue(property);
						if (/\d(?:\.\d+)?vh\b/i.test(value)) {
							badVh.push(`${rule.selectorText} ${property}: ${value}`);
						}
						if (
							rule.selectorText.includes('[data-testid="table"]') &&
							property === "height" &&
							value.includes("100dvh")
						) {
							tableDvh.push(`${rule.selectorText} height: ${value}`);
						}
						if (
							(property.startsWith("padding") || property === "bottom") &&
							usesSafeArea(value)
						) {
							safeAreaSelectors.push(rule.selectorText);
						}
					}
				}
				const viewport = document.querySelector('meta[name="viewport"]');
				return {
					badVh,
					tableDvh,
					safeAreaSelectors,
					viewportContent: viewport?.getAttribute("content") ?? "",
					innerHeight: window.innerHeight,
				};
			});

			expect(css.viewportContent).toContain("viewport-fit=cover");
			expect(css.badVh).toEqual([]);
			expect(css.tableDvh.length).toBeGreaterThan(0);
			expect(
				css.safeAreaSelectors.some((selector) =>
					selector.includes(".bottom-tabs"),
				),
			).toBe(true);
			expect(
				css.safeAreaSelectors.some((selector) =>
					selector.includes(".voice-panel"),
				),
			).toBe(true);
			expect(
				css.safeAreaSelectors.some((selector) =>
					selector.includes(".right-panel"),
				),
			).toBe(true);
			expect(
				css.safeAreaSelectors.some((selector) =>
					selector.includes(".hand-card"),
				),
			).toBe(true);

			expect(css.innerHeight).toBe(700);
			const tableBox = await page.getByTestId("table").boundingBox();
			expect(tableBox).not.toBeNull();
			if (tableBox) {
				expect(tableBox.height).toBeLessThanOrEqual(700 + 0.5);
			}
			const bottomTabs = page.getByTestId("bottom-tabs");
			await expect(bottomTabs).toBeVisible();
			const tabsBox = await bottomTabs.boundingBox();
			expect(tabsBox).not.toBeNull();
			if (tabsBox) {
				expect(tabsBox.y).toBeGreaterThanOrEqual(0);
				expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(700 + 0.5);
			}
			const tabButtons = bottomTabs.getByRole("button");
			const count = await tabButtons.count();
			expect(count).toBeGreaterThan(0);
			for (let index = 0; index < count; index += 1) {
				const box = await tabButtons.nth(index).boundingBox();
				expect(box).not.toBeNull();
				if (!box) continue;
				expect(box.x).toBeGreaterThanOrEqual(-0.5);
				expect(box.x + box.width).toBeLessThanOrEqual(390 + 0.5);
				expect(box.y).toBeGreaterThanOrEqual(-0.5);
				expect(box.y + box.height).toBeLessThanOrEqual(700 + 0.5);
			}
		} finally {
			await context?.close();
			await host.stop();
		}
	});

	test("no white is visible below the app", async ({ browser }) => {
		const host = await startHost({ name: "Thornfield", seats: 5 });
		let context: BrowserContext | null = null;
		try {
			const phone = await joinPlayer(
				browser,
				host,
				"Mo",
				1,
				PHONE,
				TOUCH_PHONE,
			);
			context = phone.context;
			const styles = await phone.page.evaluate(() => {
				const html = getComputedStyle(document.documentElement);
				const body = getComputedStyle(document.body);
				const theme = document.querySelector('meta[name="theme-color"]');
				return {
					htmlBackgroundColor: html.backgroundColor,
					htmlBackgroundImage: html.backgroundImage,
					bodyBackgroundColor: body.backgroundColor,
					bodyBackgroundImage: body.backgroundImage,
					theme: theme?.getAttribute("content") ?? null,
				};
			});

			const htmlColors = [
				...parseColors(styles.htmlBackgroundColor).filter(
					(color) => color.a > 0,
				),
				...parseColors(styles.htmlBackgroundImage),
			];
			const bodyColors = [
				...parseColors(styles.bodyBackgroundColor).filter(
					(color) => color.a > 0,
				),
				...parseColors(styles.bodyBackgroundImage),
			];
			expect(htmlColors.length).toBeGreaterThan(0);
			for (const color of htmlColors) {
				expect(isDark(color), `html background ${colorKey(color)}`).toBe(true);
			}
			const bodyKeys = new Set(bodyColors.map(colorKey));
			const sameAsBody =
				styles.htmlBackgroundImage === styles.bodyBackgroundImage ||
				htmlColors.every((color) => bodyKeys.has(colorKey(color)));
			expect(sameAsBody).toBe(true);

			expect(styles.theme).not.toBeNull();
			const themeColors = parseColors(styles.theme ?? "");
			expect(themeColors.length).toBeGreaterThan(0);
			for (const color of themeColors) {
				expect(isDark(color), `theme-color ${colorKey(color)}`).toBe(true);
			}
			const htmlKeys = new Set(htmlColors.map(colorKey));
			expect(
				themeColors.some(
					(color) =>
						htmlKeys.has(colorKey(color)) || bodyKeys.has(colorKey(color)),
				),
			).toBe(true);
		} finally {
			await context?.close();
			await host.stop();
		}
	});
});
