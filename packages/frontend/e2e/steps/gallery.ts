// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";

// #1477: 24 seconds at 4x CPU needs headroom for slower CI runners.
export const GALLERY_COMPLETE = { timeout: 60_000 };

export async function galleryComplete(page: Page) {
	await expect(
		page.locator('[data-testid="design-gallery"][data-complete="true"]'),
	).toBeVisible(GALLERY_COMPLETE);
}

/**
 * The gallery draws menus forced open. They load after first paint and each takes
 * focus as it mounts, which would close a popup a test had already opened. This
 * returns once focus has rested on one of them.
 */
export async function openGallery(page: Page) {
	// No `visit`: its first-paint cutoff is shorter than the gallery needs (#1394).
	await page.goto("/_design");
	await galleryComplete(page);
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
