// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/apps

/** Outside apps are off in a shipped build: Settings doesn't offer them, and a sign-in page is spent. */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

const REQUEST = "/connect/local/requests/nope";

async function expectSpentSignIn(page: Page) {
	await page.goto(REQUEST);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(
		"This request ended",
	);
	await expect(page.getByTestId("sign-in-page")).toHaveText(
		"Start again from the app.",
	);
	expect(new URL(page.url()).pathname).toBe(REQUEST);
	// The app's frame stays mounted behind a whole-window page; hidden is what matters.
	await expect.soft(page.getByTestId("sidebar")).toBeHidden();
	await expect.soft(page.getByTestId("thread-list")).toBeHidden();
	// The pairing page's way in, which every unpaired dead end offers.
	await expect.soft(page.getByTestId("pair-get-new")).toHaveCount(0);
}

test.describe("connected apps while outside apps are off", () => {
	test("Settings does not list or find Connected apps, and its address says they are off", async ({
		page,
	}) => {
		// Whether the entry shows is this answer; before it, absence proves nothing.
		const answered = page.waitForResponse(
			(r) => new URL(r.url()).pathname === "/api/tool-clients",
		);
		await page.goto("/settings?tab=general");
		expect((await answered).status()).toBe(200);
		const sections = page.getByTestId("settings-sections");
		await expect(sections.getByTestId("settings-nav-tools")).toHaveText(
			"Tools",
		);
		await expect.soft(sections.getByTestId("settings-nav-apps")).toHaveCount(0);

		await page.getByTestId("settings-search").fill("Connected apps");
		const results = page.getByTestId("settings-results");
		await expect(results).toBeVisible();
		await expect.soft(results.locator('a[href*="tab=apps"]')).toHaveCount(0);

		await page.goto("/settings?tab=apps");
		await expect
			.soft(page.getByTestId("apps-disabled"))
			.toHaveText("Connected apps are off");
		await expect
			.soft(page.getByRole("button", { name: /^connect\b/i }))
			.toHaveCount(0);
	});

	test("the sign-in page for a request that does not exist says it ended, paired or not", async ({
		page,
		browser,
		baseURL,
	}) => {
		await expectSpentSignIn(page);

		// Fresh: the project's storage state would pair it as the host.
		const context = await browser.newContext({
			baseURL,
			storageState: { cookies: [], origins: [] },
		});
		const stranger = await context.newPage();
		await expectSpentSignIn(stranger);
		const who = await stranger.request.get("/api/operator/whoami");
		expect((await who.json()).via).toBeNull();
		await context.close();
	});
});
