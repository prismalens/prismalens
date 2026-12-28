// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/apps

/** Connected apps is a preview, off on a fresh app: Settings doesn't offer it and a sign-in page is spent. */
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

test.describe("connected apps while the preview is off", () => {
	test("Settings does not list or find Connected apps, and its address opens General", async ({
		page,
	}) => {
		const asked: string[] = [];
		page.on("request", (r) => {
			const { pathname } = new URL(r.url());
			if (pathname === "/api/tool-clients") asked.push(pathname);
		});
		// Whether the entry shows is this answer; before it, absence proves nothing.
		const answered = page.waitForResponse(
			(r) => new URL(r.url()).pathname === "/api/previews",
		);
		await page.goto("/settings?tab=general");
		expect((await answered).status()).toBe(200);
		const sections = page.getByTestId("settings-sections");
		await expect(sections.getByTestId("settings-nav-permissions")).toHaveText(
			"Permissions",
		);
		await expect.soft(sections.getByTestId("settings-nav-apps")).toHaveCount(0);

		await page.getByTestId("settings-search").fill("Connected apps");
		const results = page.getByTestId("settings-results");
		await expect(results).toBeVisible();
		await expect.soft(results.locator('a[href*="tab=apps"]')).toHaveCount(0);

		await page.goto("/settings?tab=apps");
		await expect(page.getByTestId("settings-title")).toHaveText("General");
		await expect.soft(page.getByTestId("apps-page")).toHaveCount(0);
		expect(asked).toEqual([]);
	});

	test("Connected apps comes with its preview switch and goes with it", async ({
		page,
	}) => {
		await page.goto("/settings?tab=previews");
		const toggle = page
			.getByTestId("preview-row-connected-apps")
			.getByRole("switch");
		const entry = page
			.getByTestId("settings-sections")
			.getByTestId("settings-nav-apps");
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		await expect(entry).toHaveCount(0);
		// The switch is off limits while a change saves, and a key pressed then is lost.
		const press = async () => {
			await expect(toggle).toBeEnabled();
			await toggle.press("Space");
		};
		try {
			await press();
			await expect(toggle).toHaveAttribute("aria-checked", "true");
			await expect(entry).toHaveText("Connected apps");

			await press();
			await expect(toggle).toHaveAttribute("aria-checked", "false");
			await expect(entry).toHaveCount(0);

			await press();
			await expect(entry).toHaveText("Connected apps");

			await press();
			await expect(toggle).toHaveAttribute("aria-checked", "false");
			await expect(entry).toHaveCount(0);
		} finally {
			// The worker's stack is shared, so a failure must not leave it on.
			await page.request.put("/api/previews/connected-apps", {
				data: { on: false },
			});
		}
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
