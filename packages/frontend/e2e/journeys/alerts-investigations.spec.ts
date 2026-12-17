// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("Investigation summary", () => {
	test("renders culprit and no-culprit investigations", async ({ page }) => {
		// 3. Open the culprit investigation (b0111111) and verify the
		//    culprit fields in situation-facts.
		await page.goto(
			"/incidents/b0111111-1111-4111-8111-111111111111/conversation",
		);
		await expect(page.getByTestId("situation")).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			page.getByText("API Gateway", { exact: false }).first(),
		).toBeVisible({ timeout: 15_000 });
		const facts = page.getByTestId("situation-facts");
		await expect(facts.getByText("v2.4.1", { exact: true })).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			facts.getByText("connection-pool exhaustion", { exact: false }).first(),
		).toBeVisible({ timeout: 15_000 });

		// 4. Open no-culprit incident (b0222222) and verify the stable
		//    no-culprit state: the summary renders, but absence stays absence —
		//    no service, change ref, or mechanism is invented (culprit: null
		//    in the seed, so situation-facts renders no Change/Mechanism).
		await page.goto(
			"/incidents/b0222222-2222-4222-8222-222222222222/conversation",
		);
		await expect(page.getByTestId("situation")).toBeVisible({
			timeout: 15_000,
		});
		await page.getByTestId("header-more").click();
		await page.getByRole("menuitem", { name: "Run details" }).click();
		await page.getByTestId("panel-tab-kind").click();
		await expect(page.getByTestId("run-details-incident")).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			page
				.getByTestId("run-details-summary")
				.getByText(
					"Upstream payment provider experiencing elevated processing latencies.",
				),
		).toBeVisible({ timeout: 15_000 });
		const noCulpritFacts = page.getByTestId("situation-facts");
		await expect(noCulpritFacts.getByText("Change")).toHaveCount(0);
		await expect(noCulpritFacts.getByText("Mechanism")).toHaveCount(0);
		await expect(page.getByText("Culprit", { exact: true })).not.toBeVisible();
	});

	test("design evidence: investigation detail page in default and dark themes", async ({
		page,
	}) => {
		const DETAIL_URL =
			"/incidents/b0111111-1111-4111-8111-111111111111/conversation";

		const setTheme = async (theme: "light" | "dark") => {
			await page.evaluate((value) => {
				document.cookie = `prismalens-theme=${value}; path=/; max-age=31536000`;
			}, theme);
			await page.reload();
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
		};

		// Default/Light state: set theme to light
		await page.goto(DETAIL_URL);
		await expect(page.getByTestId("situation")).toBeVisible({
			timeout: 15_000,
		});
		await setTheme("light");

		// Dark state: set theme to dark
		await setTheme("dark");
	});
});
