// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core @area:home

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { seedLongThread } from "./long-thread-fixtures";

test.describe("Thread navigation", () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
	});

	test("sidebar thread list: one flat row per thread with its status mark, no nesting, opening on its thread page (#1020)", async ({
		page,
	}) => {
		const { id } = seedLongThread(40);
		await visit(page, "/new");
		const tree = page.getByTestId("thread-list");
		await expect(tree).toBeVisible({ timeout: 15_000 });
		// One flat list (#1101 category 1): the thread is a row of its own, with no children.
		const row = tree.locator(`[data-testid="thread-row"][data-id="${id}"]`);
		// The list draws 25 rows at first; other tests' threads may stand above this one.
		await expect(async () => {
			if ((await row.count()) === 0)
				await tree.getByTestId("threads-show-more").click({ timeout: 2_000 });
			await expect(row).toHaveCount(1, { timeout: 2_000 });
		}).toPass({ timeout: 30_000 });
		await expect(row).toHaveAttribute("href", `/threads/${id}`);
		// Its state is one status mark named by its word, never a fold (#1101 cat 1, cat 2).
		await expect(
			tree
				.getByTestId("thread-row-wrap")
				.filter({ has: page.locator(`[data-id="${id}"]`) })
				.getByRole("img", { name: "Done" }),
		).toBeVisible();
		await expect(row.getByTestId("row-status")).toHaveCount(0);
		await expect(tree.getByTestId("tree-toggle")).toHaveCount(0);
		await expect(page.getByTestId("nav-settings")).toBeVisible();
	});
});

for (const width of [1280, 390])
	test(`Search keeps its keys after a click on a result type at ${width}px: Down moves, typing filters, Enter runs`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await visit(page, "/new");
		await page.keyboard.press("Control+k");
		const field = page.getByTestId("thread-search-input");
		await expect(field).toBeFocused();
		const actions = page.getByTestId("palette-tab-actions");
		await actions.click();
		await expect(actions).toHaveAttribute("aria-selected", "true");
		await expect(field).toBeFocused();
		const rows = page.getByTestId("thread-search").getByRole("option");
		const lit = page.locator("[cmdk-item][data-highlighted]");
		const second = await rows.nth(1).innerText();
		await page.keyboard.press("ArrowDown");
		await expect(lit).toHaveText(second, { useInnerText: true });
		await page.keyboard.type("keyboard sheet");
		await expect(lit).toContainText("Keyboard sheet");
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("thread-search")).toHaveCount(0);
		await expect(
			page.getByRole("dialog").filter({ hasText: "Keyboard" }),
		).toBeVisible();
	});

test.describe("by touch", () => {
	test.use({ hasTouch: true });
	for (const width of [1280, 390])
		test(`a tap on a result type at ${width}px doesn't focus Search's field, which would open the on-screen keyboard`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 800 });
			await visit(page, "/new");
			await page.keyboard.press("Control+k");
			await expect(page.getByTestId("thread-search-input")).toBeFocused();
			const threads = page.getByTestId("palette-tab-threads");
			await threads.tap();
			await expect(threads).toHaveAttribute("aria-selected", "true");
			await expect(threads).toBeFocused();
		});
});
