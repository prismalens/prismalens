// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:projects

/**
 * First run's import list as a browser draws it (#1239): the middots between each agent's
 * note, and a checkbox that keeps its 16 px box on a phone while its tap area is 48 px. jsdom
 * draws neither pseudo-element, so these are read from computed style on the design gallery.
 */
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

const list = (page: import("@playwright/test").Page) =>
	page.getByTestId("gallery-project-import-list");

test.describe("#1239 import list look", () => {
	test("puts a middot after every agent note but the last, which gets none", async ({
		page,
	}) => {
		await visit(page, "/_design", "design-gallery");
		await galleryComplete(page);
		const afters = await list(page)
			.getByTestId("import-notes")
			.locator("li")
			.evaluateAll((items) =>
				items.map((li) => getComputedStyle(li, "::after").content),
			);
		// The gallery's list has six agent lines and one "2 on other drives" line.
		expect(afters).toEqual(['"·"', '"·"', '"·"', '"·"', '"·"', '"·"', "none"]);
	});

	test("keeps a checkbox's 16 px box on a phone and gives it a 48 px tap area", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await visit(page, "/_design", "design-gallery");
		await galleryComplete(page);
		const box = list(page).getByRole("checkbox").first();
		await box.scrollIntoViewIfNeeded();
		const size = await box.evaluate((el) => {
			const r = el.getBoundingClientRect();
			const tap = getComputedStyle(el, "::after");
			return {
				box: [r.width, r.height],
				tap: [tap.width, tap.height],
			};
		});
		expect(size).toEqual({ box: [16, 16], tap: ["48px", "48px"] });
	});
});
