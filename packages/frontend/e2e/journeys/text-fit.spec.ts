// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

async function expectWrapped(
	page: import("@playwright/test").Page,
	id: string,
) {
	const text = page.getByTestId(id);
	await text.evaluate((element) => {
		element.textContent = "x".repeat(60);
		(element.parentElement as HTMLElement).style.width = "120px";
		(element as HTMLElement).style.display = "block";
		(element as HTMLElement).style.width = "120px";
	});
	const layout = await text.evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			scrollWidth: element.scrollWidth,
			clientWidth: element.clientWidth,
			lineHeight: Number.parseFloat(style.lineHeight),
			height: element.getBoundingClientRect().height,
		};
	});
	expect(layout.clientWidth).toBe(120);
	expect(layout.height).toBeGreaterThan(layout.lineHeight * 1.5);
	expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
}

test.describe("touch", () => {
	test.use({ hasTouch: true, isMobile: true });
	test("@behaviour:text-fit#touch-wraps wraps truncated text on coarse pointers", async ({
		page,
	}) => {
		await visit(page, "/_design", "design-gallery");
		await galleryComplete(page);
		expect(
			await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
		).toBe(true);
		await expectWrapped(page, "text-fit-cut");
	});
});

test("@behaviour:text-fit#wrap-breaks wraps an unbroken word without overflow", async ({
	page,
}) => {
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
	await expectWrapped(page, "text-fit-wrap");
});
