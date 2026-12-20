// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

/**
 * Advanced surfaces on a fresh workspace (#1239 §2): none is a door or a word on the first-use
 * path, and each is still reachable from its home before it is earned. Same fresh setup as
 * first-use.spec.ts.
 * @reset-data: the first step factory-resets the stack, so it runs alone after the rest (playwright.config.ts).
 */
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { resetWorkspace } from "./fresh-workspace";

test.describe("Advanced surfaces on a fresh workspace (#1239)", {
	tag: "@reset-data",
}, () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			if (sessionStorage.getItem("pl-e2e-fresh")) return;
			sessionStorage.setItem("pl-e2e-fresh", "1");
			localStorage.clear();
		});
		await resetWorkspace(page);
	});

	test("Sources tests and saves a working Alertmanager connection", async ({
		page,
		alertmanager,
	}) => {
		await page.goto("/settings?tab=sources");
		await page.getByTestId("sources-add").click();
		const dialog = page.getByTestId("add-source-dialog");
		await dialog.getByTestId("source-kind-alertmanager").click();
		await dialog.getByRole("button", { name: "Next" }).click();
		await dialog.getByTestId("source-url").fill(alertmanager.url);
		await dialog.getByTestId("source-name").fill("Fixture Alertmanager");
		await dialog.getByTestId("source-credential-kind").click();
		await page.getByRole("option", { name: "No credential" }).click();
		await dialog.getByTestId("source-test").click();
		await expect(dialog.getByTestId("source-test-word")).toHaveText(
			"Connected",
			{ timeout: 20_000 },
		);
		await dialog.getByTestId("source-save").click();
		await expect(dialog).toBeHidden({ timeout: 20_000 });
		const row = page
			.getByTestId("source-row")
			.filter({ hasText: "Fixture Alertmanager" });
		await expect(row.getByTestId("source-state")).toHaveText("Connected");
	});
});
