// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { createIncidentByHand } from "./by-hand";
import { investigateButton } from "./verb";

/**
 * #606 — after the report. Two affordances the journey trace found missing:
 * nothing ended an incident, and a report could not leave the page.
 *
 * Both are driven against the real API: the incident is authored by hand (the
 * same path `manual-authorship.spec.ts` uses), then resolved in one step. The
 * export button belongs to a completed report, which needs a harness, so the
 * spec asserts the half that is reachable without one: it is absent until a
 * report exists.
 */
test.describe("#606 — closing an incident and exporting its report", () => {
	test("resolves a hand-authored incident in one step", async ({ page }) => {
		const title = `Pool exhaustion ${Date.now()}`;

		await createIncidentByHand(page, title);
		await expect(page.getByTestId("crumb-incident")).toHaveText(title);

		// Resolve is in the header's more menu for an open incident without a report (#1101)
		await page.getByTestId("header-more").click();
		const resolve = page.getByRole("menuitem", { name: "Resolve" });
		await expect(resolve).toBeVisible({ timeout: 15_000 });

		// #338's question rides on Resolve; both fields blank is allowed.
		await resolve.click();
		await page.getByTestId("confirm-resolve").click();
		await expect(page.getByTestId("header-reopen")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("header-resolve")).toHaveCount(0);

		// A resolved incident can still take a new run (#673, gate step 9): the
		// overview composer offers investigate, and its status stays resolved.
		await expect(await investigateButton(page)).toBeVisible();
		await expect(page.getByTestId("header-reopen")).toBeVisible();
	});

	test("offers no Markdown export while the incident has no report", async ({
		page,
	}) => {
		const title = `No report yet ${Date.now()}`;

		await createIncidentByHand(page, title);

		// Export as Markdown is in the header menu (header-more → menu-export); absent without a report
		await page.getByTestId("header-more").click();
		await expect(page.getByTestId("menu-export")).toHaveCount(0);
	});
});
