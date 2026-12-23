// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Locator, Page } from "@playwright/test";

/** An open panel tab by its type; it carries `aria-selected`. */
export const panelTab = (page: Page, type: string): Locator =>
	page
		.getByTestId("thread-panel")
		.getByRole("tab")
		.filter({ has: page.getByTestId(`panel-tab-${type}`) });

/** Opens a type from the empty panel's list, or from `+` when tabs are open. */
export async function openFromList(page: Page, type: string): Promise<void> {
	const empty = page.getByTestId("panel-empty");
	const plus = page.getByTestId("panel-plus");
	await plus.waitFor();
	if (!(await empty.isVisible())) await plus.click();
	await page.getByTestId(`panel-open-${type}`).click();
}
