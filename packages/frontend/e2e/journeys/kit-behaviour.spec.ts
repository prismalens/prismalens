// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page, test } from "@playwright/test";
import { visit } from "../steps/product";

const stage = (page: Page, id: string) =>
	page.locator(`[data-kit-state="${id}"]`);

/** The kit stage's menu. A thread row's menu has the same name and key shortcuts. */
const openKitMenu = (page: Page) =>
	page
		.locator('[role="menu"][aria-label="Thread actions"][data-state="open"]')
		.filter({ hasNot: page.locator("[aria-keyshortcuts]") });

test.describe("kit menu and tabs keys", () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await visit(page, "/_design", "design-gallery");
		// The object-menu stage mounts already open; close it before a key test.
		await page.keyboard.press("Escape");
	});

	test("Enter on the menu button opens Rename, Settle and Archive @behaviour:menu#enter-opens", async ({
		page,
	}) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("Enter");
		const menu = openKitMenu(page);
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Rename",
			"Settle",
			"Archive",
		]);
	});

	test("Space on the menu button opens Rename, Settle and Archive @behaviour:menu#space-opens", async ({
		page,
	}) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("Space");
		const menu = openKitMenu(page);
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Rename",
			"Settle",
			"Archive",
		]);
	});

	test("ArrowDown on the menu button opens Rename, Settle and Archive @behaviour:menu#down-opens", async ({
		page,
	}) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("ArrowDown");
		const menu = openKitMenu(page);
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Rename",
			"Settle",
			"Archive",
		]);
	});

	test("ArrowDown moves from Rename to Settle and then to Archive @behaviour:menu#arrows-move", async ({
		page,
	}) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("Enter");
		const menu = openKitMenu(page);
		const item = (name: string) =>
			menu.getByRole("menuitem", { name, exact: true });
		await item("Rename").focus();
		await expect(item("Rename")).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(item("Settle")).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(item("Archive")).toBeFocused();
	});

	test("Escape closes the menu and returns focus to the menu button @behaviour:menu#escape-returns", async ({
		page,
	}) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("Enter");
		const menu = openKitMenu(page);
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(trigger).toBeFocused();
	});

	test("Tab closes the menu @behaviour:menu#tab-closes", async ({ page }) => {
		const trigger = stage(page, "menu-open").getByTestId("kit-menu-trigger");
		await trigger.scrollIntoViewIfNeeded();
		await trigger.focus();
		await page.keyboard.press("Enter");
		const menu = openKitMenu(page);
		await expect(menu).toBeVisible();
		await menu.getByRole("menuitem", { name: "Rename", exact: true }).focus();
		await page.keyboard.press("Tab");
		await expect(menu).toHaveCount(0);
	});

	test("Shift+F10 on the focused row opens Row actions @behaviour:menu#shift-f10", async ({
		page,
	}) => {
		const target = stage(page, "menu-context").getByTestId(
			"kit-context-target",
		);
		await target.scrollIntoViewIfNeeded();
		await target.focus();
		await page.keyboard.press("Shift+F10");
		const menu = page.getByRole("menu", { name: "Row actions" });
		await expect(menu).toBeVisible();
		await expect(menu.getByTestId("menu-rename")).toBeVisible();
		await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
	});

	test("the tab row has one tab stop: Checks is 0 and the others are -1, and Tab leaves the tabs @behaviour:tabs#one-tab-stop", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		const checks = root.getByRole("tab", { name: /^Checks/ });
		await checks.focus();
		const indexes = await root
			.getByRole("tab")
			.evaluateAll((els) => els.map((el) => (el as HTMLElement).tabIndex));
		expect(indexes).toEqual([0, -1, -1]);
		await page.keyboard.press("Tab");
		const role = await page.evaluate(
			() => document.activeElement?.getAttribute("role") ?? "",
		);
		expect(role).toBe("tabpanel");
	});

	test("ArrowRight selects Reviews after Checks @behaviour:tabs#arrow-next", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		await root.getByRole("tab", { name: /^Checks/ }).focus();
		await page.keyboard.press("ArrowRight");
		await expect(root.getByRole("tab", { name: /^Reviews/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(root.getByRole("tab", { name: /^Checks/ })).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});

	test("ArrowLeft selects Checks after Reviews @behaviour:tabs#arrow-prev", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		await root.getByRole("tab", { name: /^Reviews/ }).click();
		await root.getByRole("tab", { name: /^Reviews/ }).focus();
		await page.keyboard.press("ArrowLeft");
		await expect(root.getByRole("tab", { name: /^Checks/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(root.getByRole("tab", { name: /^Reviews/ })).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});

	test("ArrowLeft on Checks wraps to Files @behaviour:tabs#wrap", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		await root.getByRole("tab", { name: /^Checks/ }).focus();
		await page.keyboard.press("ArrowLeft");
		await expect(root.getByRole("tab", { name: /^Files/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(root.getByRole("tab", { name: /^Checks/ })).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});

	test("Home selects Checks from Files @behaviour:tabs#home", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		await root.getByRole("tab", { name: /^Files/ }).click();
		await root.getByRole("tab", { name: /^Files/ }).focus();
		await page.keyboard.press("Home");
		await expect(root.getByRole("tab", { name: /^Checks/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(root.getByRole("tab", { name: /^Files/ })).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});

	test("End selects Files from Checks @behaviour:tabs#end", async ({
		page,
	}) => {
		const root = stage(page, "tabs");
		await root.scrollIntoViewIfNeeded();
		await root.getByRole("tab", { name: /^Checks/ }).focus();
		await page.keyboard.press("End");
		await expect(root.getByRole("tab", { name: /^Files/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(root.getByRole("tab", { name: /^Checks/ })).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});
});
