// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:alerts

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("#523 — the alerts frame", () => {
	test("one alert list, on the page; the sidebar keeps the threads", async ({
		page,
	}) => {
		// 1. /alerts holds its own list at every width; the sidebar keeps the threads (#1020 D1)
		await page.goto("/alerts");
		const frame = page.getByTestId("alerts-frame");
		await expect(frame).toBeVisible({ timeout: 15_000 });
		await expect(page).toHaveURL(/\/alerts$/);
		const pane = page.getByTestId("alert-list-pane");
		await expect(pane).toBeVisible();
		await expect(pane).toHaveCount(1);
		await expect(
			page.getByTestId("sidebar").getByTestId("alert-list-pane"),
		).toHaveCount(0);

		// Header controls
		await expect(page.getByTestId("alert-list-filters-toggle")).toBeVisible();
		await expect(page.getByTestId("alerts-pull")).toBeVisible();
		// Sources are configured from here too, not only from Settings (#1020 cold-start 2).
		await expect(page.getByTestId("alerts-connect")).toHaveAttribute(
			"href",
			/\/settings\?tab=alert-intake/,
		);
		await expect(page.getByTestId("alerts-total-count")).toBeVisible();
		await expect(page.getByRole("tab", { name: "All alerts" })).toBeVisible();
		await expect(page.getByRole("tab", { name: "Unmapped" })).toBeVisible();

		// Group labels and rows (firing first)
		await expect(pane.getByTestId("group-firing")).toBeVisible();
		const rows = pane.getByTestId("alert-row-link");
		await expect(rows.first()).toBeVisible();
		expect(await rows.count()).toBeGreaterThan(0);

		// 2. The alert record fills the page
		await rows.first().click();
		const detail = page.getByTestId("alert-detail");
		await expect(detail).toBeVisible();
		await expect(detail.getByRole("heading").first()).toBeVisible();
		await expect(page.locator("#identity")).toBeVisible();
	});

	test("stats view shows the numbers as one line", async ({ page }) => {
		await page.goto("/alerts?view=stats");
		await expect(page.getByTestId("alerts-frame")).toBeVisible({
			timeout: 20_000,
		});

		const overview = page.getByTestId("alerts-overview");
		await expect(overview).toBeVisible({ timeout: 20_000 });
		// One sentence, not three framed tiles (study-v3 §2: no number in a box).
		await expect(overview.getByTestId("alerts-stat-firing")).toHaveText(
			/^\d+ firing of \d+, \d+ cleared\.$/,
		);
		await expect(overview.getByTestId("live-slot")).toHaveCount(0);
	});

	test("an alert leaves Acknowledge to its incident; Resolve is in its menu", async ({
		page,
	}) => {
		await page.goto("/alerts");
		const pane = page.getByTestId("alert-list-pane");
		await expect(pane.getByTestId("alert-row-link").first()).toBeVisible({
			timeout: 15_000,
		});
		const unfold = page.getByTestId("alerts-unfold");
		if (await unfold.isVisible()) {
			await unfold.click();
		}
		await pane
			.getByTestId("alert-row-link")
			.filter({ hasText: "Storm alert #1:" })
			.click();
		const detail = page.getByTestId("alert-detail");
		await expect(detail).toBeVisible({ timeout: 15_000 });

		await expect(detail.getByTestId("alert-open-incident")).toHaveText(
			"Open INC-1",
		);
		await expect(page.getByTestId("alert-acknowledge")).toHaveCount(0);
		await detail.getByTestId("alert-more").click();
		await expect(page.getByTestId("menu-resolve")).toBeVisible();
	});

	test("empty — no alerts found", async ({ page }) => {
		await page.route("**/api/alerts*", async (route) => {
			if (route.request().method() === "GET") {
				const url = new URL(route.request().url());
				if (url.pathname === "/api/alerts") {
					await route.fulfill({
						status: 200,
						contentType: "application/json",
						body: JSON.stringify({
							data: [],
							pagination: { total: 0, limit: 100, offset: 0, hasMore: false },
						}),
					});
					return;
				}
			}
			await route.fallback();
		});

		await page.goto("/alerts");
		await expect(page.getByTestId("alerts-empty-state")).toBeVisible({
			timeout: 20_000,
		});
		await expect(page.getByText("No alerts found")).toBeVisible();

		await page.unroute("**/api/alerts*");
	});
});
