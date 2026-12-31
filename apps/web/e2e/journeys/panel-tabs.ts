// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Locator, Page } from "@playwright/test";

/** Turns on moving and splitting the panel's tabs, which is off until a person asks for it. */
export async function withMovableTabs(page: Page): Promise<void> {
	await page.addInitScript(() => localStorage.setItem("pl.movableTabs", "on"));
}

/** An open panel tab by its type; it carries `aria-selected`. */
export const panelTab = (page: Page, type: string): Locator =>
	page
		.getByTestId("thread-panel")
		.getByRole("tab")
		.filter({ has: page.getByTestId(`panel-tab-${type}`) });

/** Each type's row in the `+` menu, named by its action. */
const ROW: Record<string, string> = {
	browser: "paneBrowser",
	terminal: "terminal",
	changes: "paneChanges",
	files: "paneFiles",
	"pull-requests": "panePulls",
	"sub-agents": "paneSubagents",
};

/** Opens a type from the empty panel's cards, or from `+` when tabs are open. */
export async function openFromList(page: Page, type: string): Promise<void> {
	const card = page.getByTestId(`panel-open-${ROW[type]}`);
	const plus = page.getByTestId("panel-plus");
	await plus.waitFor();
	if (await card.isVisible()) return card.click();
	await plus.click();
	await page.getByTestId(`menu-${ROW[type]}`).click();
}
