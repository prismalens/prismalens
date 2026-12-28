// Areas (#1419): @area:thread
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

const phase = process.env.SHOT_PHASE ?? "after";

for (const width of [1280, 390])
	test(`WEBSHOT stopper ${width}`, async ({ page }) => {
		test.setTimeout(180_000);
		await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
		await page.setViewportSize({ width, height: 844 });
		await visit(page, "/_design", "design-gallery");
		await page.evaluate(() => document.documentElement.classList.add("dark"));
		await galleryComplete(page);
		const ids = ["run-end-stopped", "run-end-stopped-by", "status-labels"];
		const threads = page.getByTestId("threads-stopped").first();
		for (const id of ids) {
			const box = page
				.locator(`[data-kit-state="${id}"], [data-gallery-state="${id}"]`)
				.first();
			if (!(await box.count())) continue;
			await box.scrollIntoViewIfNeeded();
			// Faces asked for by this box load late; load again, then give it a moment to repaint.
			await page.evaluate(async () => {
				await Promise.allSettled(Array.from(document.fonts, (f) => f.load()));
				await document.fonts.ready;
			});
			await page.waitForTimeout(3000);
			console.log(id, width, await box.evaluate((el) => {
				const t = el.querySelector("p") ?? el;
				const s = getComputedStyle(t);
				return `${s.fontFamily} | ${s.fontSize} | faces ${[...document.fonts].map((f) => `${f.family}:${f.weight}:${f.status}`).join(",")}`;
			}));
			await box.screenshot({
				path: `design-shots/stopper-${id}-${phase}-${width}-dark.png`,
				animations: "disabled",
			});
		}
		await threads.scrollIntoViewIfNeeded();
		await threads.screenshot({
			path: `design-shots/stopper-notice-${phase}-${width}-dark.png`,
			animations: "disabled",
		});
	});
