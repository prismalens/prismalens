// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:schedules

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

/** A workspace with no schedules of its own, over the real API. */
async function emptyWorkspace(page: Page) {
	await page.route(/\/api\/schedules(\?.*)?$/, async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const res = await route.fetch();
		await route.fulfill({
			response: res,
			json: { ...(await res.json()), schedules: [] },
		});
	});
}

/** #979 - Search opens the schedules list (#1020), and a schedule opens its history. */
test.describe("#979 - schedules", () => {
	test("Search opens the Schedules list, and a row opens that schedule's history", async ({
		page,
	}) => {
		const name = `Journey check ${Date.now()}`;
		const created = await page.request.post("/api/schedules", {
			data: {
				name,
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

		// Schedules live under Settings → Schedules (#1020).
		await page.goto("/new");
		await page.getByTestId("sidebar").getByTestId("nav-settings").click();
		await page.getByTestId("settings-nav-triggers").click();
		await expect(page).toHaveURL(/\/settings\?tab=triggers$/);
		await expect(page.getByTestId("settings-title")).toHaveText("Schedules", {
			timeout: 15_000,
		});

		await page.getByRole("link", { name }).first().click();
		await expect(page).toHaveURL(new RegExp(`/schedules/${id}$`));
		await expect(page.getByRole("heading", { name })).toBeVisible();

		await page.request.delete(`/api/schedules/${id}`);
	});

	test("with no schedule of its own the page has one New schedule, and a new schedule is about no project", async ({
		page,
	}) => {
		await emptyWorkspace(page);
		await page.goto("/schedules");
		const empty = page.getByTestId("schedules-empty");
		await expect(empty).toHaveText(/No schedules yet/, { timeout: 15_000 });
		await expect(
			page.getByRole("button", { name: "New schedule" }),
		).toHaveCount(1);
		await expect(
			empty.locator("xpath=following-sibling::*[1]"),
		).toHaveAttribute("data-testid", "schedule-templates");

		await page.getByTestId("new-schedule").click();
		const dialog = page.getByTestId("schedule-form");
		await expect(dialog.getByTestId("schedule-project")).toHaveText(
			"No project",
		);
		await dialog.getByTestId("schedule-form-submit").click();
		await expect(dialog.getByTestId("schedule-box-fault")).toContainText(
			"Write the message.",
		);
		// A schedules read still in flight must not outlive the test's routes.
		await page.unrouteAll({ behavior: "ignoreErrors" });
	});

	test("a schedule is a saved composer: no project, no attach, its own name (#1020)", async ({
		page,
	}) => {
		await page.goto("/settings?tab=triggers");
		await page.getByTestId("new-schedule").click({ timeout: 15_000 });
		const dialog = page.getByTestId("schedule-form");
		const name = `Saved composer ${Date.now()}`;
		await dialog.getByTestId("schedule-name").fill(name);
		const box = dialog.getByTestId("composer-input");
		await expect(dialog.getByTestId("composer-attach")).toHaveCount(0);
		await expect(
			box.locator("xpath=ancestor::form").getByTestId("access-chip"),
		).toBeVisible();
		await box.fill("Summarise what changed this week");
		await expect(dialog.getByTestId("schedule-asks-wait")).toHaveCount(0);
		await dialog.getByRole("button", { name: "Create schedule" }).click();
		await expect(dialog).toBeHidden();

		const list = await (await page.request.get("/api/schedules")).json();
		const made = (
			list.schedules as Array<{
				id: string;
				name: string;
				subject: string;
			}>
		).find((s) => s.name === name);
		expect(made).toMatchObject({
			subject: "none",
		});
		await expect(
			page.getByTestId("settings-frame").getByText("No project").first(),
		).toBeVisible();
		await page.request.delete(`/api/schedules/${made?.id}`);
	});
});

test.describe("a schedule form on a touch phone", () => {
	test.use({
		hasTouch: true,
		isMobile: true,
		viewport: { width: 390, height: 844 },
	});

	test("its radios draw 16 px circles and take a tap 20 px above", async ({
		page,
	}) => {
		await page.goto("/settings?tab=triggers");
		await page.getByTestId("new-schedule").click({ timeout: 15_000 });
		const dialog = page.getByTestId("schedule-form");
		for (const id of ["new", "thread"]) {
			const radio = dialog.getByTestId(`schedule-choice-${id}`);
			await expect(radio).toBeVisible();
			expect(
				await radio.evaluate((el: HTMLElement) => [
					el.offsetWidth,
					el.offsetHeight,
				]),
			).toEqual([16, 16]);
		}
		const first = dialog.getByTestId("schedule-choice-new");
		// Polled: the dialog is still sliding in when it first shows.
		await expect
			.poll(() =>
				first.evaluate((el) => {
					const box = el.getBoundingClientRect();
					const hit = document.elementFromPoint(
						box.x + box.width / 2,
						box.y + box.height / 2 - 20,
					);
					return hit === el;
				}),
			)
			.toBe(true);
	});
});

test("WEBSHOT schedule removal", async ({ page }) => {
	const stage = process.env.SHOT_STAGE ?? "after";
	for (const width of [390, 1280]) {
		await page.setViewportSize({ width, height: 844 });
		const created = await page.request.post("/api/schedules", {
			data: {
				name: "Nightly check",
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
		await page.goto(`/schedules/${id}`);
		await page.getByRole("button", { name: "Schedule actions" }).click();
		await page.getByRole("menuitem", { name: "Delete schedule" }).click();
		if (stage === "before")
			await expect(page.getByRole("alertdialog")).toBeVisible();
		else
			await expect(
				page.getByText("Removed Nightly check", { exact: true }).first(),
			).toBeVisible();
		if (stage === "after")
			await expect.soft(page).not.toHaveURL(new RegExp(id));
		if (stage === "after")
			await expect
				.soft(page.getByRole("button", { name: "Schedule actions" }))
				.toHaveCount(0);
		await page.screenshot({
			path: `design-shots/undo-schedule-${stage}-${width}-dark.png`,
			animations: "disabled",
		});
		if (stage === "before") await page.request.delete(`/api/schedules/${id}`);
	}
});
