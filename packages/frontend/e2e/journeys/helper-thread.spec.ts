// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { emptySchedules, hostSecret } from "./helper-fixture";

const THREAD_ID = "f5555555-5555-4555-8555-555555555555";

async function captureStart(
	page: Page,
): Promise<{ body: () => string | null }> {
	let sent: string | null = null;
	await page.route(
		(url) => url.pathname === "/api/threads",
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			sent = route.request().postData();
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					investigationId: THREAD_ID,
					jobId: "job-1",
					queued: true,
				}),
			});
		},
	);
	return { body: () => sent };
}

test.describe("helper threads on empty pages (#1020)", () => {
	test("the empty schedules page starts a no-subject thread that names its page and carries no token", async ({
		page,
	}) => {
		await emptySchedules(page, false);
		const start = await captureStart(page);
		const token = hostSecret();
		expect(token.length).toBeGreaterThan(8);

		await page.goto("/settings?tab=triggers");
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toHaveAttribute("data-place", "schedules", {
			timeout: 20_000,
		});
		await expect(page.getByTestId("schedules-empty")).toBeVisible();
		const input = helper.getByTestId("composer-input");
		await expect(input).toHaveAttribute("aria-label", "Ask how schedules work");
		await expect(input).not.toBeFocused();

		await input.fill("How do I schedule work?");
		await input.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		const body = start.body() ?? "";
		expect(JSON.parse(body)).toMatchObject({
			subject: { kind: "none" },
			text: "How do I schedule work?",
			place: "schedules",
		});
		expect(body).not.toContain(token);
	});

	test("the empty Services page offers the same composer for its page", async ({
		page,
	}) => {
		await page.route("**/api/services/teams*", (route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ teams: [] }),
			}),
		);
		await page.route("**/api/services?*", (route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ data: [], total: 0 }),
			}),
		);
		await page.goto("/services");
		const helper = page.getByTestId("helper-thread");
		await expect(helper).toHaveAttribute("data-place", "services", {
			timeout: 20_000,
		});
		await expect(helper.getByTestId("composer-input")).toHaveAttribute(
			"aria-label",
			"Ask how to add a service",
		);
	});
});
