// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

/**
 * Text typed while Home's draft load is in flight survives the load and is what Send sends
 * (#1225, kept apart from the first-use journey): the load is held back, the person types, the
 * load lands, and the box holds exactly what they typed. A regression guard: #1225's fix is on
 * main, so this passes there.
 */
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

const TYPED = "Rename retryOnce to retry, and keep the old name as an alias";

test("text typed while the draft load is delayed is kept after the load and sent verbatim", async ({
	page,
}) => {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/api/drafts/*", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		await held;
		await route.fallback();
	});
	let started: { text?: string } | null = null;
	await page.route(
		(url) => url.pathname === "/api/threads",
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			started = route.request().postDataJSON() as { text?: string };
			await route.fulfill({
				contentType: "application/json",
				json: {
					investigationId: "00000000-0000-4000-8000-000000000002",
					jobId: null,
					queued: false,
				},
			});
		},
	);

	// Other specs on this stack save a Home draft; this one starts from none.
	await page.request.delete("/api/drafts/new%3Ahome");
	await page.goto("/new?none=true");
	const box = page.getByTestId("composer-input");
	await expect(box).toBeVisible();
	await box.click();
	await page.keyboard.type(TYPED);
	const loaded = page.waitForResponse(
		(r) => r.request().method() === "GET" && r.url().includes("/api/drafts/"),
	);
	release();
	await loaded;

	// The load has landed; the box keeps what was typed while it was in flight.
	await expect(box).toHaveText(TYPED);
	await page.getByTestId("composer-send").click();
	await expect.poll(() => started?.text).toBe(TYPED);
});
