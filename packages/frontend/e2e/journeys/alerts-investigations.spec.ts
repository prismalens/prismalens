// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("D4 substitute — alerts triage & culprit rendering journey", () => {
	test("asserts total alert count and culprit / no-culprit investigation rendering", async ({
		page,
	}) => {
		// 1. The header counts every alert, not one page (#309). Earlier tests on this stack
		// fire alerts of their own, so the list's total, at least the seed's 60, is the expected value.
		const { pagination } = (await (
			await page.request.get("/api/alerts?limit=1")
		).json()) as { pagination: { total: number } };
		expect(pagination.total).toBeGreaterThanOrEqual(60);
		await page.goto("/alerts");
		await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("alerts-total-count")).toHaveText(
			String(pagination.total),
			{ timeout: 15_000 },
		);

		// 3. Open the culprit investigation's overview (b0111111) and verify the
		//    culprit fields in situation-facts and overview.
		await page.goto("/incidents/b0111111-1111-4111-8111-111111111111");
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
		//    no-culprit state: overview renders, but absence stays absence —
		//    no service, change ref, or mechanism is invented (culprit: null
		//    in the seed, so situation-facts renders no Change/Mechanism).
		await page.goto("/incidents/b0222222-2222-4222-8222-222222222222");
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

	/**
	 * #tab=unmapped — the `/alerts?tab=unmapped` link (the dashboard used to
	 * send it; the dashboard itself is gone) used to do nothing: the alerts
	 * route declared no `validateSearch`, so the param was silently dropped.
	 * The route now honours it via a real, backend-filterable field
	 * (`unassigned`, AlertQuerySchema) — not an invented one.
	 */
	test("tab=unmapped filters alerts to those with no incident", async ({
		page,
	}) => {
		const { pagination } = (await (
			await page.request.get("/api/alerts?limit=1")
		).json()) as { pagination: { total: number } };
		// 1. Direct link (as the dashboard sends it): the Unmapped tab is
		//    pre-selected and the table only shows alerts with no incident.
		await page.goto("/alerts?tab=unmapped");
		await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			page.getByRole("tab", { name: "Unmapped", selected: true }),
		).toBeVisible({ timeout: 15_000 });

		const rows = page.getByTestId("alert-row-link");
		await expect(rows.first()).toBeVisible({ timeout: 15_000 });
		const rowCount = await rows.count();
		expect(rowCount).toBeGreaterThan(0);
		expect(rowCount).toBeLessThan(pagination.total);
		// An unmapped alert renders no "INC-" incident link.
		await expect(
			page.getByTestId("alert-list-pane").getByText(/^INC-/),
		).toHaveCount(0);

		// 2. Switching tabs updates the URL and the result set.
		await page.getByRole("tab", { name: "All Alerts" }).click();
		await expect(page).not.toHaveURL(/tab=unmapped/);
		await expect(page.getByTestId("alerts-total-count")).toHaveText(
			String(pagination.total),
			{ timeout: 15_000 },
		);

		// 3. The real repro: navigating to the link's own URL lands with the
		//    Unmapped tab selected.
		await page.goto("/alerts?tab=unmapped");
		await expect(
			page.getByRole("tab", { name: "Unmapped", selected: true }),
		).toBeVisible({ timeout: 15_000 });
	});

	/**
	 * The unassigned set is resolved server-side (`unassigned=true`,
	 * AlertQuerySchema). Filtering a page in the browser capped the tab at
	 * whatever fit in one 100-row window.
	 */
	test("tab=unmapped asks the server for the unassigned set instead of filtering a page in the browser", async ({
		page,
	}) => {
		const requested: string[] = [];
		await page.route(
			(url) => url.pathname === "/api/alerts",
			async (route, request) => {
				const url = new URL(request.url());
				requested.push(url.search);
				if (url.searchParams.get("unassigned") !== "true") {
					await route.continue();
					return;
				}
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						data: [
							{
								id: "a0000001-0000-4000-8000-000000000001",
								dedupKey: "alert-triggered",
								title: "Triggered Alert Without Incident",
								severity: "high",
								status: "triggered",
								incidentId: null,
								triggeredAt: new Date().toISOString(),
								occurrenceCount: 1,
								lastOccurrence: new Date().toISOString(),
								createdAt: new Date().toISOString(),
								updatedAt: new Date().toISOString(),
							},
							{
								id: "a0000002-0000-4000-8000-000000000002",
								dedupKey: "alert-acknowledged",
								title: "Acknowledged Alert Without Incident",
								severity: "medium",
								status: "acknowledged",
								incidentId: null,
								triggeredAt: new Date().toISOString(),
								occurrenceCount: 1,
								lastOccurrence: new Date().toISOString(),
								createdAt: new Date().toISOString(),
								updatedAt: new Date().toISOString(),
							},
						],
						pagination: { total: 137, limit: 100, offset: 0, hasMore: true },
					}),
				});
			},
		);

		await page.goto("/alerts?tab=unmapped");
		await expect(
			page.getByRole("tab", { name: "Unmapped", selected: true }),
		).toBeVisible({ timeout: 15_000 });

		// Exactly what the server returned is rendered — no second, narrower
		// predicate in the browser.
		await expect(
			page.getByText("Triggered Alert Without Incident"),
		).toBeVisible({ timeout: 15_000 });
		await expect(
			page.getByText("Acknowledged Alert Without Incident"),
		).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("alert-row-link")).toHaveCount(2);

		expect(requested.some((search) => search.includes("unassigned=true"))).toBe(
			true,
		);
		expect(requested.some((search) => search.includes("hasIncident"))).toBe(
			false,
		);

		await page.unroute("**/api/alerts");
	});

	test("the unmapped tab reads the server-side set, not a page-local filter", async ({
		page,
	}) => {
		// The tab renders exactly the rows the `unassigned=true` request answers
		// with — a page-local filter over the "all alerts" set would show
		// something else.
		const unassignedRows = Array.from({ length: 4 }, (_, i) => ({
			id: `a000000${i + 1}-0000-4000-8000-00000000000${i + 1}`,
			dedupKey: `unassigned-${i}`,
			title: `Unassigned Alert ${i + 1}`,
			severity: "high",
			status: i % 2 === 0 ? "triggered" : "acknowledged",
			incidentId: null,
			triggeredAt: new Date().toISOString(),
			occurrenceCount: 1,
			lastOccurrence: new Date().toISOString(),
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}));

		await page.route(
			(url) =>
				url.pathname === "/api/alerts" &&
				url.searchParams.get("unassigned") === "true",
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						data: unassignedRows,
						pagination: { total: 137, limit: 100, offset: 0, hasMore: true },
					}),
				});
			},
		);

		await page.goto("/alerts?tab=unmapped");
		await expect(
			page.getByRole("tab", { name: "Unmapped", selected: true }),
		).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("alert-row-link")).toHaveCount(
			unassignedRows.length,
		);
		await expect(page.getByText("Unassigned Alert 1")).toBeVisible();

		await page.unroute("**/api/alerts");
	});

	test("design evidence: alerts unmapped tab in default, dark, and empty states", async ({
		page,
	}) => {
		const setTheme = async (theme: "light" | "dark") => {
			await page.evaluate((value) => {
				document.cookie = `prismalens-theme=${value}; path=/; max-age=31536000`;
			}, theme);
			await page.reload();
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
		};

		await page.goto("/alerts?tab=unmapped");
		await expect(
			page.getByRole("tab", { name: "Unmapped", selected: true }),
		).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("alert-row-link").first()).toBeVisible({
			timeout: 15_000,
		});

		await setTheme("light");
		await setTheme("dark");

		// Empty: no alert in the seed is genuinely unmapped-and-nothing-else, so
		// the empty state is reached by stubbing the filtered response rather
		// than deleting seed data.
		await page.route(
			(url) =>
				url.pathname === "/api/alerts" &&
				url.searchParams.get("unassigned") === "true",
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						data: [],
						pagination: { total: 0, limit: 50, offset: 0, hasMore: false },
					}),
				});
			},
		);
		await page.reload();
		await expect(page.getByText("No alerts found")).toBeVisible({
			timeout: 15_000,
		});
		await page.unroute("**/api/alerts");
	});

	test("design evidence: investigation detail page in default and dark themes", async ({
		page,
	}) => {
		const DETAIL_URL = "/incidents/b0111111-1111-4111-8111-111111111111";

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

	/**
	 * #605 — the "Pull from Alertmanager" button on /alerts. The pull itself
	 * is server-side (AlertPullService); the button only starts it and shows
	 * the result as a toast. Both branches of that toast are asserted here.
	 */
	test("pull button reports sources/received/processed/caughtUp counts in a toast", async ({
		page,
	}) => {
		await page.route(
			(url) => url.pathname === "/api/alerts/pull",
			async (route) => {
				if (route.request().method() !== "POST") {
					await route.fallback();
					return;
				}
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						sources: 1,
						received: 2,
						processed: 2,
						caughtUp: 0,
						errors: [],
					}),
				});
			},
		);

		await page.goto("/alerts");
		await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible({
			timeout: 15_000,
		});

		await page.getByTestId("alerts-pull").click();

		await expect(
			page.getByText("Pulled 2 alerts, 2 new, 0 caught up", { exact: true }),
		).toBeVisible({ timeout: 15_000 });

		await page.unroute("**/api/alerts/pull");
	});

	test("pull button reports no configured connection when sources is 0", async ({
		page,
	}) => {
		await page.route(
			(url) => url.pathname === "/api/alerts/pull",
			async (route) => {
				if (route.request().method() !== "POST") {
					await route.fallback();
					return;
				}
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						sources: 0,
						received: 0,
						processed: 0,
						caughtUp: 0,
						errors: [],
					}),
				});
			},
		);

		await page.goto("/alerts");
		await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible({
			timeout: 15_000,
		});

		await page.getByTestId("alerts-pull").click();

		await expect(
			page.getByText("No Alertmanager or Prometheus connection is configured", {
				exact: true,
			}),
		).toBeVisible({ timeout: 15_000 });
		await expect(
			page.getByText("Add one under Settings, Alert intake.", {
				exact: true,
			}),
		).toBeVisible({ timeout: 15_000 });

		await page.unroute("**/api/alerts/pull");
	});

	test("design evidence: alerts pull toast in default and dark themes", async ({
		page,
	}) => {
		const setTheme = async (theme: "light" | "dark") => {
			await page.evaluate((value) => {
				document.cookie = `prismalens-theme=${value}; path=/; max-age=31536000`;
			}, theme);
			await page.reload();
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
		};

		await page.route(
			(url) => url.pathname === "/api/alerts/pull",
			async (route) => {
				if (route.request().method() !== "POST") {
					await route.fallback();
					return;
				}
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						sources: 1,
						received: 2,
						processed: 2,
						caughtUp: 0,
						errors: [],
					}),
				});
			},
		);

		await page.goto("/alerts");
		await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible({
			timeout: 15_000,
		});

		await setTheme("light");
		await page.getByTestId("alerts-pull").click();
		await expect(
			page.getByText("Pulled 2 alerts, 2 new, 0 caught up", { exact: true }),
		).toBeVisible({ timeout: 15_000 });

		await setTheme("dark");
		await page.getByTestId("alerts-pull").click();
		await expect(
			page.getByText("Pulled 2 alerts, 2 new, 0 caught up", { exact: true }),
		).toBeVisible({ timeout: 15_000 });

		await page.unroute("**/api/alerts/pull");
	});
});
