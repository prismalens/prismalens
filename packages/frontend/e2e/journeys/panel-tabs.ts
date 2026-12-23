// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Locator, Page } from "@playwright/test";

/** An open panel tab by its type; it carries `aria-selected`. */
export const panelTab = (page: Page, type: string): Locator =>
	page
		.getByTestId("thread-panel")
		.getByRole("tab")
		.filter({ has: page.getByTestId(`panel-tab-${type}`) });

/** Opens a type from the empty panel's cards, or from `+` when tabs are open. */
export async function openFromList(page: Page, type: string): Promise<void> {
	const card = page.getByTestId(`panel-open-${type}`);
	const plus = page.getByTestId("panel-plus");
	await plus.waitFor();
	if (await card.isVisible()) return card.click();
	await plus.click();
	await page.getByTestId(`menu-${type}`).click();
}
