// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";
import { defineChecks, verdict } from "../bar";

/** A schedule this check owns: made through the API, deleted when `use` ends. */
async function withSchedule<T>(
	page: Page,
	use: (s: { id: string; name: string }) => Promise<T>,
): Promise<T> {
	const name = `Bar 22 check ${Date.now()}`;
	const created = await page.request.post("/api/schedules", {
		data: {
			name,
			serviceId: null,
			brief: "Check the checkout",
			recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
			harness: "opencode",
			model: null,
			effort: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		},
	});
	expect(created.ok(), await created.text()).toBe(true);
	const { id } = (await created.json()) as { id: string };
	try {
		return await use({ id, name });
	} finally {
		await page.request.delete(`/api/schedules/${id}`);
	}
}

/**
 * #1101 category 22, Scheduled tasks.
 */
export default defineChecks([
	{
		item: "22.1",
		async run({ page, open }) {
			return withSchedule(page, async ({ name }) => {
				await open("/settings?tab=triggers", "automation-page");
				const row = page.getByTestId("schedule-row").filter({ hasText: name });
				await expect(row).toBeVisible({ timeout: 20_000 });
				const text = (await row.innerText()).replace(/\s+/g, " ").trim();
				const fails: string[] = [];
				if (!/Weekdays 09:00|Weekdays 9:00/i.test(text)) {
					fails.push("the row does not state its cadence");
				}
				if (!text.includes("Next "))
					fails.push("the row does not say its next time");
				if (!(await row.getByRole("switch").isChecked()))
					fails.push("a new schedule's switch is off");
				return verdict(
					fails,
					`new schedule row reads "${text.slice(0, 120)}", switch on`,
				);
			});
		},
	},
	{
		item: "22.2",
		async run({ page }) {
			return withSchedule(page, async ({ id }) => {
				const ran = await page.request.post(`/api/schedules/${id}/run`);
				expect(ran.ok(), await ran.text()).toBe(true);
				await page.goto(`/schedules/${id}`);
				const row = page.getByTestId("schedule-sent-row").first();
				await expect(row).toBeVisible({ timeout: 30_000 });
				const href = await row.getAttribute("href");
				const fails: string[] = [];
				if (!href || !/^\/threads\//.test(href))
					fails.push(`the history row links to ${href}, not a thread`);
				else {
					await row.click();
					await expect(page.getByTestId("thread-page")).toBeVisible();
				}
				return verdict(
					fails,
					`a run-now message is in the history and opens ${href}`,
				);
			});
		},
	},
	{
		item: "22.3",
		async run({ page, open, sim }) {
			const fails: string[] = [];
			const conditions = [
				"host.restart",
				"agent.message-loop",
				"seed: long-thread",
			];
			for (const c of conditions) {
				try {
					await open(sim.thread(c), "thread-page");
					// The header's menu, not a sidebar row's; a click on a header still loading is lost on the slow link (#1101 cat 22).
					const menuButton = page
						.locator("main")
						.getByRole("button", { name: "Thread actions" })
						.first();
					await expect(menuButton).toBeVisible({ timeout: 30_000 });
					const action = page.locator(
						'[data-testid^="menu-"][data-testid$="schedule"]',
					);
					await expect(async () => {
						await page.keyboard.press("Escape");
						await menuButton.click();
						await expect(action).toBeVisible({ timeout: 4000 });
					}).toPass({ timeout: 60_000 });
					// The row reads disabled until the schedules list loads.
					await expect(action)
						.not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 })
						.catch(() => undefined);
					if ((await action.getAttribute("aria-disabled")) === "true") {
						fails.push(`${c}: 'Add scheduled task' is disabled`);
					} else {
						await action.click({ timeout: 10_000 });
						const opened = await expect(page.getByTestId("schedule-form"))
							.toBeVisible({ timeout: 10_000 })
							.then(
								() => true,
								() => false,
							);
						if (!opened)
							fails.push(
								`${c}: picking 'Add scheduled task' opened no dialog (ThreadMenu never sets scheduling)`,
							);
					}
				} catch (e) {
					fails.push(`${c}: ${String(e).split("\n")[0]?.slice(0, 90)}`);
				}
				await page.keyboard.press("Escape");
			}

			return verdict(
				fails,
				`${conditions.length} threads' menus offer 'Add scheduled task' and each opens the schedule dialog`,
			);
		},
	},
	{
		item: "22.4",
		async run({ page, open }) {
			// The templates fill a page with no schedules yet.
			await page.route(/\/api\/schedules(\?.*)?$/, (route) =>
				route.request().method() === "GET"
					? route.fulfill({
							json: { canEdit: true, schedules: [], inThreads: [] },
						})
					: route.continue(),
			);
			await open("/settings?tab=triggers", "automation-page");
			const fails: string[] = [];

			const templatesSection = page.getByTestId("schedule-templates");
			await expect(templatesSection).toBeVisible();

			const t1 = page.getByTestId("schedule-template-daily-digest");
			const t2 = page.getByTestId("schedule-template-recheck-pr");

			if (!(await t1.isVisible())) fails.push("template missing: Daily digest");
			if (!(await t2.isVisible()))
				fails.push("template missing: Re-check a PR");

			// Click Daily digest and verify prefilled dialog
			await t1.click();
			const dialog = page.getByTestId("schedule-form");
			await expect(dialog).toBeVisible();

			const nameInput = dialog.getByTestId("schedule-name");
			await expect(nameInput).toBeVisible();
			const prefilledName = await nameInput.inputValue();

			if (!prefilledName.includes("Daily digest")) {
				fails.push(
					`name input prefill is "${prefilledName}", expected "Daily digest"`,
				);
			}

			await page.keyboard.press("Escape");

			return verdict(
				fails,
				`2 templates present (Daily digest, Re-check a PR); clicking template opens dialog with name prefilled to "${prefilledName}"`,
			);
		},
	},
]);
