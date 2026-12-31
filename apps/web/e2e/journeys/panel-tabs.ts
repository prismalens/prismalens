// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";

/** Opens the Changes panel from the empty panel's cards, or from `+` when tabs are open. */
export async function openChanges(page: Page): Promise<void> {
	const card = page.getByTestId("panel-open-paneChanges");
	const plus = page.getByTestId("panel-plus");
	await plus.waitFor();
	if (await card.isVisible()) return card.click();
	await plus.click();
	await page.getByTestId("menu-paneChanges").click();
}
