// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Locator, type Page } from "@playwright/test";
import { defineChecks, verdict } from "../bar";

/** The sidebar's unread threads, newest first; five is enough to find one with a divider. */
async function unreadThreads(page: Page): Promise<string[]> {
	const rows = page
		.getByTestId("thread-tree")
		.locator('[data-testid="thread-row"][data-unread]');
	await expect(rows.first()).toBeVisible();
	const hrefs = await rows.evaluateAll((els) =>
		els.map((el) =>
			(
				el.closest("a") ??
				el.querySelector('a[href^="/threads/"]') ??
				el
			).getAttribute("href"),
		),
	);
	return hrefs.filter((h): h is string => !!h).slice(0, 5);
}

/** The divider a thread page opens at, or null when its transcript shows none. */
async function divider(page: Page): Promise<Locator | null> {
	await expect(page.getByTestId("thread-page")).toBeVisible();
	const d = page.getByTestId("unseen-divider");
	const shown = await d.waitFor({ state: "visible", timeout: 8000 }).then(
		() => true,
		() => false,
	);
	return shown ? d : null;
}

/** #1101 category 3, Away view and catching up. */
export default defineChecks([
	{
		item: "3.1",
		async run({ page, open, device, sim }) {
			await open("/new");
			const threads = await unreadThreads(page);
			// A device that never opened a thread knows what is new only from the server.
			const phone = await device();
			for (const [i, href] of threads.entries()) {
				await phone.goto(`${sim.url}${href}`);
				if (!(await divider(phone))) continue;
				await open(href, "thread-page");
				const again = await divider(page);
				return verdict(
					again ? ["the desktop still marks as new what the phone read"] : [],
					`unread thread ${i + 1} had its divider on the phone, then none on the desktop`,
				);
			}
			return verdict(
				[`none of ${threads.length} unread threads had a divider on the phone`],
				"",
			);
		},
	},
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
				.getByTestId("thread-tree")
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
		item: "3.3",
		async run({ page, open }) {
			await open("/new");
			const threads = await unreadThreads(page);
			for (const [i, href] of threads.entries()) {
				await open(href, "thread-page");
				const d = await divider(page);
				if (!d) continue;
				const text = (await d.textContent())?.trim() ?? "";
				const inView = await d.evaluate((el) => {
					const r = el.getBoundingClientRect();
					return r.top >= 0 && r.bottom <= innerHeight;
				});
				const fails: string[] = [];
				if (!/\d+\s+new since/i.test(text))
					fails.push(`divider text is not "N new since ...": "${text}"`);
				if (!inView) fails.push("the unseen divider is not in the viewport");
				return verdict(
					fails,
					`unread thread ${i + 1} lands on the divider "${text}" in view`,
				);
			}
			return verdict(
				[`none of ${threads.length} unread threads opened at a divider`],
				"",
			);
		},
	},
	{
		item: "3.5",
		async run({ page, open }) {
			await open("/new");
			const tree = page.getByTestId("thread-tree");
			await expect(tree).toBeVisible();

			const countEl = page.getByTestId("thread-section-needs-count");
			await expect(countEl).toBeVisible();
			const countText = (await countEl.textContent())?.trim() ?? "";
			const count = Number.parseInt(countText, 10);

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
