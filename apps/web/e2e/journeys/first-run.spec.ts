// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:onboarding

/**
 * First run (#1239 (e)): the host's browser on a workspace that has not finished first run opens
 * on the one-time welcome screen; Skip lands on Home, and Home stays after a reload. The setting
 * is shared with every journey on the stack, so it is put back when done.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { apiOriginOf, asHostBrowser, setFirstRunDone } from "../steps/product";

test.describe("#1239 (e) first run", () => {
	test.afterEach(async ({ page, baseURL }) =>
		setFirstRunDone(page, true, apiOriginOf(baseURL)),
	);

	test("/ lands on /welcome until skipped; Skip opens /new, and a reload stays on /new", async ({
		page,
		baseURL,
	}) => {
		test.setTimeout(120_000);
		const apiOrigin = apiOriginOf(baseURL);
		await setFirstRunDone(page, false, apiOrigin);
		await asHostBrowser(page, apiOrigin);

		await page.goto("/");
		// The redirect keeps where the load was going, here `/`.
		await expect(page).toHaveURL(/\/welcome\?next=%2F$/, { timeout: 30_000 });
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Start from the projects you already work in",
		);
		await expect(page.getByTestId("welcome-skip")).toHaveText("Skip");

		await page.getByTestId("welcome-skip").click();
		await expectHome(page);

		await page.reload();
		await expectHome(page);
	});
});

/** Home at /new, whatever its query: a stack holding one project writes that project there. */
async function expectHome(page: Page) {
	await expect
		.poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
		.toBe("/new");
	await expect(page.getByTestId("home")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId("welcome")).toHaveCount(0);
}
