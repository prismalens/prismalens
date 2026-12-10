// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { seedLongThread } from "./long-thread-fixtures";

/**
 * The find bar's input is the focused element on the first frame it exists, so the
 * Escape typed the moment it shows closes it. On a slow CPU, focus one passive effect
 * later left that key to the page, and the bar stayed open.
 */
test("Ctrl+F on a thread page shows the find bar's input already focused on its first frame, so Escape closes it", async ({
	page,
}) => {
	const { root } = seedLongThread(40);
	await visit(page, `/threads/${root}`, "thread-page");
	await expect(page.getByTestId("composer-input")).toBeAttached({
		timeout: 30_000,
	});
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
	await page.evaluate(() => {
		const record: string[] = [];
		(window as unknown as { __find: string[] }).__find = record;
		const seen = new MutationObserver(() => {
			const input = document.querySelector("[data-testid=find-input]");
			if (!input || record.length) return;
			record.push("mounted");
			// The first frame the input can be painted: the state a key typed then meets.
			requestAnimationFrame(() =>
				record.push(document.activeElement === input ? "focused" : "unfocused"),
			);
		});
		seen.observe(document.body, { childList: true, subtree: true });
	});
	await page.keyboard.press("Control+f");
	await expect
		.poll(() =>
			page.evaluate(() => (window as never as { __find: string[] }).__find),
		)
		.toEqual(["mounted", "focused"]);
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("find-bar")).toHaveCount(0);
});
