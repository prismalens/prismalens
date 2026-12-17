// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("Investigation summary", () => {
	test("a report with a culprit and one without each read their own cause", async ({
		page,
	}) => {
		const summary = page.getByTestId("run-details-summary");

		await page.goto(
			"/incidents/b0111111-1111-4111-8111-111111111111/conversation?panel=summary",
		);
		await expect(summary).toContainText(
			"Connection pool size in auth-service was misconfigured and capped at 10 pool connections after release v2.4.1.",
			{ timeout: 15_000 },
		);

		await page.goto(
			"/incidents/b0222222-2222-4222-8222-222222222222/conversation?panel=summary",
		);
		await expect(summary).toContainText(
			"Upstream payment provider experiencing elevated processing latencies.",
			{ timeout: 15_000 },
		);
		await expect(page.getByText("Culprit", { exact: true })).toHaveCount(0);
	});

	test("design evidence: investigation detail page in default and dark themes", async ({
		page,
	}) => {
		const DETAIL_URL =
			"/incidents/b0111111-1111-4111-8111-111111111111/conversation?panel=summary";

		const setTheme = async (theme: "light" | "dark") => {
			await page.evaluate((value) => {
				document.cookie = `prismalens-theme=${value}; path=/; max-age=31536000`;
			}, theme);
			await page.reload();
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
		};

		// Default/Light state: set theme to light
		await page.goto(DETAIL_URL);
		await expect(page.getByTestId("run-details-summary")).toBeVisible({
			timeout: 15_000,
		});
		await setTheme("light");

		// Dark state: set theme to dark
		await setTheme("dark");
	});
});
