// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";

/**
 * New thread from the sidebar, in no project. With projects on the stack it asks where
 * first; with none it goes straight to the page, and which one a shared stack has is not ours to say.
 */
export async function openNewThread(page: Page) {
	const sidebar = page.getByTestId("sidebar");
	await sidebar.getByTestId("nav-new").click();
	const none = page.getByTestId("new-in-none");
	await expect(async () => {
		if (await none.isVisible()) await none.click();
		await expect(page).toHaveURL(/\/new(\?|$)/, { timeout: 500 });
		await expect(none).toBeHidden({ timeout: 500 });
	}).toPass({ timeout: 15_000 });
}
