// @area:thread
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";

const SHOT = process.env.SHOT ?? "after";
for (const width of [390, 1280])
	test(`WEBSHOT asks ${SHOT} ${width}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/_design?lane=composer");
		await galleryComplete(page);
		const state = page
			.locator(
				'[data-testid="ask-questions"], [data-kit-state="ask-questions"], [data-gallery-state="ask-questions"]',
			)
			.first();
		await state.scrollIntoViewIfNeeded();
		await state.screenshot({
			path: `design-shots/asks-${SHOT}-${width}-dark.png`,
		});
	});
