// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { expect } from "@playwright/test";
import { pseudo } from "../../src/design/pseudo-loc";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { FIRST_PAINT, visit } from "../steps/product";
import { walkOpenStates } from "./gallery-walk";
import { type TextFault, textFaults } from "./text-faults";

test("measures menu items while open and excludes them after the walk", async ({
	page,
}) => {
	// It opens every state of the gallery: 114 s measured on a CI runner, more on a slow one.
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
	const css =
		'[data-testid="test-measured-menu"] [role=menuitem]{width:20px;overflow:hidden;white-space:nowrap;padding:0;gap:0} [data-testid="test-measured-menu"] [role=menuitem] svg{display:none} [data-testid="test-measured-menu"] [role=menuitem] span{flex:none;overflow:visible}';
	let measured: TextFault[] = [];
	let items: string[] = [];
	let menuId = "";
	const trigger = page
		.locator('[data-kit-state="menu-open"]')
		.getByTestId("kit-menu-trigger");
	await walkOpenStates(
		page,
		async (key) => {
			if (key !== "menu-open") return;
			expect(await trigger.getAttribute("aria-expanded")).toBe("true");
			menuId = (await trigger.getAttribute("aria-controls")) ?? "";
			expect(menuId).not.toBe("");
			const menu = page.locator(`[id="${menuId}"]`);
			await expect(menu).toBeVisible();
			await expect(menu).toHaveAttribute("data-state", "open");
			await menu.evaluate((element) => {
				element.setAttribute("data-testid", "test-measured-menu");
			});
			const clipping = await page.addStyleTag({ content: css });
			items = await menu.getByRole("menuitem").allTextContents();
			measured = await page.evaluate(textFaults);
			await clipping.evaluate((style) => {
				style.parentNode?.removeChild(style);
			});
		},
		{ wide: true },
	);
	await page.addStyleTag({ content: css });
	expect(items).toEqual(["Rename", "Settle", "Archive"]);
	expect(
		measured.some(
			(f) =>
				f.kind === "cut-x" &&
				f.where.includes("test-measured-menu") &&
				items.includes(f.text),
		),
	).toBe(true);
	await expect(page.locator(`[id="${menuId}"]`)).toHaveCount(0);
	expect(
		(await page.evaluate(textFaults)).some(
			(f) => f.kind === "cut-x" && f.where.includes("test-measured-menu"),
		),
	).toBe(false);
});

test("stress localises the text-fit caption and the plain gallery preserves it", async ({
	page,
}) => {
	const caption = "Text that doesn't fit: cut with a hint, or wrapped";
	await visit(page, "/_design?stress=1", "design-gallery");
	await galleryComplete(page);
	await expect(page.locator('[data-kit-state="text-fit"]')).toContainText(
		pseudo(caption),
	);
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
	await expect(page.locator('[data-kit-state="text-fit"]')).toContainText(
		caption,
	);
});

test("the stress gallery frame paints within the first-paint budget while its sections are still mounting", async ({
	page,
}) => {
	// Approximate CI speed locally; CI runs at its own speed (#1477).
	if (!process.env.CI) {
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
	}
	await visit(page, "/_design?stress=1", "design-gallery");
	const gallery = page.getByTestId("design-gallery");
	await expect(gallery).toBeVisible(FIRST_PAINT);
	expect(await gallery.getAttribute("data-complete")).not.toBe("true");
	await galleryComplete(page);
	await expect(gallery).toHaveAttribute("data-complete", "true");
});
