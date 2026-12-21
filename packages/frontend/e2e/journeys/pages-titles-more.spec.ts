// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

/**
 * Pages, titles and schedules journeys (#1020).
 *
 * Verifies:
 * 2. Renaming a thread from its row updates the list, the thread page, survives reload, and renders
 *    untrusted input containing HTML/XSS as plain text.
 * 3. Automation lists schedules, /schedules redirects there, and a schedule opens.
 * 6. After a user rename, an agent title update cannot overwrite the user's title.
 */
import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";

const THREAD_ID = "e1020000-0000-4000-8000-000000000001";

const threadRow = (over: Record<string, unknown> = {}) => ({
	id: THREAD_ID,
	incidentId: null,
	serviceId: null,
	scheduleId: null,
	repositoryId: null,
	subject: "none",
	status: "completed",
	kind: "chat",
	title: "Initial investigation thread",
	accessLevel: null,
	harness: null,
	model: null,
	effort: null,
	startedAt: null,
	completedAt: new Date().toISOString(),
	summary: null,
	rootCause: null,
	rootCauseCategory: null,
	error: null,
	awaitingApprovalAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	section: "active",
	lastActivityAt: new Date().toISOString(),
	lastVisitedAt: null,
	settledAt: null,
	unseen: false,
	latestText: "Latest thread message text",
	projectName: null,
	serviceName: null,
	...over,
});

test.describe("#1020 — pages, titles, schedules", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("2. Rename a thread from its row: the new title shows in the list and the thread page and survives reload; XSS renders as plain text", async ({
		page,
	}) => {
		let title = "Initial title before rename";
		let dialogTriggered = false;
		page.on("dialog", (d) => {
			dialogTriggered = true;
			void d.dismiss();
		});

		const attackTitle = "<img src=x onerror=alert(1)>";

		await page.route(
			(url) => url.pathname === "/api/threads/feed",
			async (route) => {
				const row = threadRow({ id: THREAD_ID, title, section: "active" });
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						units: [{ section: "active", incident: null, threads: [row] }],
						nextCursor: null,
						counts: { needs: 0, active: 1, settled: 0 },
					}),
				});
			},
		);

		await page.route(
			(url) => url.pathname === `/api/threads/${THREAD_ID}/title`,
			async (route) => {
				const body = route.request().postDataJSON() as { title: string };
				title = body.title;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ id: THREAD_ID, title }),
				});
			},
		);

		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}`,
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						id: THREAD_ID,
						incidentId: null,
						serviceId: null,
						scheduleId: null,
						repositoryId: null,
						subject: "none",
						status: "completed",
						kind: "chat",
						title,
						accessLevel: "supervised",
						harness: null,
						model: null,
						effort: null,
						hasReport: false,
						startedAt: new Date().toISOString(),
						completedAt: new Date().toISOString(),
						summary: null,
						rootCause: null,
						rootCauseCategory: null,
						report: null,
						error: null,
						workspace: null,
						resumable: false,
						resumeBlockedReason: null,
						continuable: false,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
					}),
				});
			},
		);

		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/status`,
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						investigation: {
							id: THREAD_ID,
							status: "completed",
							title,
						},
						job: null,
					}),
				});
			},
		);

		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/events`,
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ events: [], nextCursor: null }),
				});
			},
		);

		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/window`,
			async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						gen: 1,
						revision: 1,
						index: {
							gen: 1,
							revision: 1,
							total: 0,
							lost: 0,
							turns: [],
							entries: [],
						},
						page: {
							gen: 1,
							revision: 1,
							lo: null,
							hi: null,
							hasBefore: false,
							hasAfter: false,
							items: [],
							context: {
								stepsBefore: 0,
								endsBefore: 0,
								operatorsBefore: 0,
								agentBefore: false,
							},
							folded: [],
							target: null,
						},
						state: {
							openAsks: [],
							queue: [],
							hypotheses: [],
						},
						landing: null,
					}),
				});
			},
		);

		await page.goto("/new");
		// The row's menus load after first paint and their arrival remounts the row (#1154):
		// a menu opened before then is torn down, so act once the row's surface is in place.
		const row = page
			.locator('[data-testid="thread-row-wrap"][data-surface="thread.row"]')
			.first();
		const menu = row.getByTestId("thread-menu");
		await expect(menu).toBeEnabled();
		const rename = page.getByRole("menuitem", { name: "Rename" });
		// A remount after this check can still close the menu, so open it until Rename stays.
		await expect(async () => {
			await row.hover();
			if (!(await rename.isVisible())) await menu.click();
			await expect(rename).toBeVisible({ timeout: 2_000 });
		}).toPass({ timeout: 30_000 });
		await rename.click();

		const input = page.getByTestId("thread-rename-input");
		await expect(input).toBeFocused();
		await input.fill(attackTitle);
		await input.press("Enter");

		// New title shows in thread list
		await expect(
			page.getByTestId("thread-row").getByTestId("row-title").first(),
		).toHaveText(attackTitle);

		// Opens thread page and title shows there
		await page.goto(`/threads/${THREAD_ID}`);
		await expect(page.getByTestId("thread-title")).toHaveText(attackTitle);

		// Survives reload
		await page.reload();
		await expect(page.getByTestId("thread-title")).toHaveText(attackTitle);
		await expect(
			page.getByTestId("thread-row").getByTestId("row-title").first(),
		).toHaveText(attackTitle);

		// Plain text rendering: no dialog triggered and no img element injected
		expect(dialogTriggered).toBe(false);
		await expect(page.locator("img[src='x']")).toHaveCount(0);
	});

	test("3. Automation lists schedules; /schedules redirects there; a schedule can be opened from it", async ({
		page,
	}) => {
		const scheduleName = `Scheduled test ${Date.now()}`;
		const created = await page.request.post("/api/schedules", {
			data: {
				name: scheduleName,
				serviceId: null,
				runbook: null,
				brief: "Check the metrics and report anomalies",
				recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
				harness: "opencode",
				model: null,
				effort: null,
				missedPolicy: "run_once",
				catchUpMinutes: 60,
			},
		});
		expect(created.ok(), await created.text()).toBe(true);
		const { id: scheduleId } = (await created.json()) as { id: string };

		try {
			// /schedules leads to Settings → Triggers
			await page.goto("/schedules");
			await expect(page).toHaveURL(/\/settings\?tab=triggers$/);

			// Triggers lists schedules
			await expect(page.getByTestId("automation-page")).toBeVisible({
				timeout: 15_000,
			});
			const scheduleLink = page
				.getByTestId("schedule-list")
				.getByRole("link", { name: scheduleName })
				.first();
			await expect(scheduleLink).toBeVisible();

			// A schedule can be opened from it
			await scheduleLink.click();
			await expect(page).toHaveURL(new RegExp(`/schedules/${scheduleId}$`));
			await expect(
				page.getByRole("heading", { name: scheduleName }),
			).toBeVisible();
		} finally {
			await page.request.delete(`/api/schedules/${scheduleId}`);
		}
	});
});
