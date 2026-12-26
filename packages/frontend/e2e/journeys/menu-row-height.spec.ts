// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import { visit } from "../steps/product";

type Row = "menuitem" | "option";

/** Opens a gallery trigger's popup: other gallery states hold theirs open too. */
async function opened(
	page: Page,
	trigger: Locator,
	role: Row,
): Promise<Locator> {
	await trigger.click();
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	const popup = page.locator(
		`[id="${await trigger.getAttribute("aria-controls")}"]`,
	);
	await expect(popup).toBeVisible();
	await expect(popup.getByRole(role).first()).toBeVisible();
	return popup;
}

const heights = (popup: Locator, role: Row) =>
	popup
		.getByRole(role)
		.evaluateAll((els) => [
			...new Set(els.map((e) => (e as HTMLElement).offsetHeight)),
		]);

/** Rows whose words are more than 1 px off the row's middle. */
const offCentre = (popup: Locator, role: "menuitem" | "option") =>
	popup.getByRole(role).evaluateAll(
		(els) =>
			els.filter((e) => {
				const row = e.getBoundingClientRect();
				const words = document.createRange();
				words.selectNodeContents(
					[...e.querySelectorAll("span")].find(
						(el) => !el.children.length && el.textContent,
					) ?? e,
				);
				const text = words.getBoundingClientRect();
				return (
					Math.abs(row.top + row.height / 2 - (text.top + text.height / 2)) > 1
				);
			}).length,
	);

/** Every height a row has in one menu and one picker, at a window width. */
async function rows(page: Page, width: number) {
	await page.setViewportSize({ width, height: 844 });
	const menu = await opened(
		page,
		page
			.locator('[data-kit-state="menu-open"]')
			.getByRole("button", { name: "Thread actions" }),
		"menuitem",
	);
	const inMenu = await heights(menu, "menuitem");
	const menuOff = await offCentre(menu, "menuitem");
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	const picker = await opened(
		page,
		page.getByTestId("kit-picker-model"),
		"option",
	);
	const inPicker = await heights(picker, "option");
	const pickerOff = await offCentre(picker, "option");
	await page.keyboard.press("Escape");
	await expect(picker).toBeHidden();
	return { menu: inMenu, picker: inPicker, offCentre: menuOff + pickerOff };
}

test.beforeEach(async ({ page }) => {
	await visit(page, "/_design", "design-gallery");
	await galleryComplete(page);
});

test("with a mouse, menu and picker rows are 28 px, centred, in a wide and a narrow window", async ({
	page,
}) => {
	expect(await rows(page, 1280)).toEqual({
		menu: [28],
		picker: [28],
		offCentre: 0,
	});
	expect(await rows(page, 390)).toEqual({
		menu: [28],
		picker: [28],
		offCentre: 0,
	});
});

test.describe("under a finger", () => {
	test.use({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
	});

	test("menu and picker rows are 44 px, centred, on a phone and a tablet", async ({
		page,
	}) => {
		expect(await rows(page, 390)).toEqual({
			menu: [44],
			picker: [44],
			offCentre: 0,
		});
		expect(await rows(page, 1024)).toEqual({
			menu: [44],
			picker: [44],
			offCentre: 0,
		});
	});
});
