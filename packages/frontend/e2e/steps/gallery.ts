// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";
import { visit } from "./product";

/**
 * The gallery draws menus forced open. They load after first paint and each takes
 * focus as it mounts, which would close a popup a test had already opened. This
 * returns once focus has rested on one of them.
 */
export async function openGallery(page: Page) {
	await visit(page, "/_design", "design-gallery");
	await page.waitForFunction(() => {
		const seen = globalThis as { __restsOn?: Element; __restsAt?: number };
		const el = document.activeElement;
		if (el?.getAttribute("role") !== "menu") return false;
		if (seen.__restsOn !== el) {
			seen.__restsOn = el;
			seen.__restsAt = performance.now();
		}
		return performance.now() - (seen.__restsAt ?? 0) > 500;
	});
}
