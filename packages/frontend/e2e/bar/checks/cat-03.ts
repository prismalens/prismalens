// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect } from "@playwright/test";
import { defineChecks, verdict } from "../bar";
import { needsCount } from "./help-L4";

/** #1101 category 3, Away view and catching up. */
export default defineChecks([
	{
		item: "3.2",
		async run({ page, open }) {
			await open("/new");
			const home = page.getByTestId("home");
			await expect(home.getByTestId("composer-input")).toBeVisible();
			const fails: string[] = [];
			const links = await home.locator('a[href^="/threads/"]').count();
			if (links > 0) fails.push(`Home lists ${links} threads`);
			const unread = await page
				.getByTestId("thread-list")
				.locator('[data-testid="thread-row"][data-unread]')
				.count();
			if (unread === 0) fails.push("no sidebar row is marked unread");
			return verdict(
				fails,
				`Home lists no threads; the sidebar marks ${unread} as unread`,
			);
		},
	},
	{
		item: "3.5",
		async run({ page, open }) {
			await open("/new");
			const tree = page.getByTestId("thread-list");
			await expect(tree).toBeVisible();

			await expect(page.getByTestId("needs-bar")).toBeVisible();
			const count = await needsCount(page);

			// The title follows the count a moment later; give it the time a person would.
			await expect(page)
				.toHaveTitle(new RegExp(`^\\(${count}\\) `), { timeout: 10_000 })
				.catch(() => undefined);
			const title = await page.title();
			const fails: string[] = [];

			if (count > 0) {
				const expectedPrefix = `(${count})`;
				if (!title.startsWith(expectedPrefix)) {
					fails.push(
						`tab title "${title}" does not start with needs-you count prefix "${expectedPrefix}"`,
					);
				}
			} else {
				fails.push(`needs-you count is ${count}, expected > 0`);
			}

			return verdict(
				fails,
				`tab title "${title}" carries needs-you count (${count})`,
			);
		},
	},
]);
