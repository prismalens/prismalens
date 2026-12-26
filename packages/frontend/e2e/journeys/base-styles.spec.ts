// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

/**
 * CSS outside every cascade layer beats Tailwind's utilities, which live in one. An element
 * default written there silently overrides each class that names the same property.
 */
for (const theme of ["dark", "light"]) {
	test(`a question's marks draw their border in text-2, and in the accent once picked, in the ${theme} theme`, async ({
		page,
	}) => {
		await page.context().addCookies([
			{
				name: "prismalens-theme",
				value: theme,
				domain: "localhost",
				path: "/",
			},
		]);
		await visit(page, "/_design?lane=composer", "design-gallery");
		await galleryComplete(page);
		const token = (name: string) =>
			page.evaluate((value) => {
				const probe = document.createElement("i");
				probe.style.color = `var(${value})`;
				document.body.append(probe);
				const { color } = getComputedStyle(probe);
				probe.remove();
				return color;
			}, name);
		const text2 = await token("--text-2");
		const accent = await token("--accent");

		const option = (label: string) =>
			page
				.locator('[data-kit-state="ask-questions"]')
				.getByTestId("ask-dock-option")
				.filter({ hasText: label });
		const radio = option("Production").locator("> span[aria-hidden]");
		const checkbox = option("Unit tests").locator("> span[aria-hidden]");
		await expect(radio).toHaveCSS("border-top-color", text2);
		await expect(checkbox).toHaveCSS("border-top-color", text2);
		await option("Production").click();
		// Picking Production goes on to the next question, which drops a press in its first moment.
		const unit = option("Unit tests");
		await expect(async () => {
			await unit.click();
			await expect(unit).toHaveAttribute("aria-pressed", "true", {
				timeout: 500,
			});
		}).toPass({ timeout: 10_000 });
		await expect(radio).toHaveCSS("border-top-color", accent);
		await expect(checkbox).toHaveCSS("border-top-color", accent);
	});
}

test("no element default sits outside a cascade layer, where it would beat every utility", async ({
	page,
}) => {
	await visit(page, "/new");
	const unlayered = await page.evaluate(() => {
		const found: string[] = [];
		const walk = (rules: CSSRuleList) => {
			for (const rule of Array.from(rules)) {
				if (rule instanceof CSSLayerBlockRule) continue;
				if (rule instanceof CSSStyleRule) {
					// Reduced motion's `!important` rule is meant to beat everything.
					const plain = Array.from(rule.style).some(
						(p) => rule.style.getPropertyPriority(p) === "",
					);
					if (plain && /^[a-z0-9*,\s]+$/i.test(rule.selectorText))
						found.push(rule.selectorText);
				} else if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
			}
		};
		for (const sheet of Array.from(document.styleSheets)) walk(sheet.cssRules);
		return found;
	});
	expect(unlayered).toEqual([]);
});
