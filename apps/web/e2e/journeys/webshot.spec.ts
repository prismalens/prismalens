import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

const OUT = resolve("design-shots");
const SIDE = process.env.WEBSHOT ?? "after";

test.use({ timezoneId: "UTC", locale: "en-US" });

test("WEBSHOT usage cost", async ({ page }) => {
	test.setTimeout(300_000);
	mkdirSync(OUT, { recursive: true });
	await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page
		.context()
		.addCookies([
			{
				name: "prismalens-theme",
				value: "dark",
				domain: "localhost",
				path: "/",
			},
		]);
	for (const width of [390, 1280]) {
		await page.setViewportSize({ width, height: 900 });
		await visit(page, "/_design", "design-gallery");
		await galleryComplete(page);
		for (const state of ["reported", "mixed", "estimated", "card"]) {
			const box = page
				.locator(
					`[data-kit-state="webshot-${state}"], [data-gallery-state="webshot-${state}"]`,
				)
				.first();
			await box.scrollIntoViewIfNeeded();
			await page.waitForTimeout(500);
			await box.screenshot({
				path: `${OUT}/cost-${state}-${SIDE}-${width}-dark.png`,
				animations: "disabled",
			});
		}
	}
});
