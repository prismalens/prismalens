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
