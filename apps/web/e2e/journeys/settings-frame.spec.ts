// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("#523 — the settings frame", () => {
	// Agent default saves the rail's agent as the choice; later scenarios expect Auto.
	let projectId: string | null = null;
	test.afterEach(async ({ page }) => {
		await page.request.patch("/api/settings/harness", {
			data: { harness: "auto", models: { opencode: null } },
		});
		if (projectId) await page.request.delete(`/api/repositories/${projectId}`);
		projectId = null;
	});

	test("Settings takes the whole window with one page list, the agent picker sets a model, Projects lists a project", async ({
		page,
	}) => {
		await page.goto("/settings");
		await expect(page.getByTestId("settings-frame")).toBeVisible({
			timeout: 15_000,
		});

		// 1. The app's sidebar is put away; Settings' pages are the only list
		await expect(page.getByTestId("sidebar")).toBeHidden();
		await expect(page.getByTestId("pages-back")).toBeVisible();
		const sections = page.getByTestId("settings-sections");
		for (const [tab, label] of [
			["general", "General"],
			["projects", "Projects"],
			["triggers", "Schedules"],
			["agent", "Agents"],
			["models", "Models"],
			["appearance", "Appearance"],
			["shortcuts", "Keyboard shortcuts"],
			["notifications", "Notifications"],
			["usage", "Usage"],
			["gitHosts", "Git hosts"],
			["about", "About"],
		]) {
			await expect(sections.getByTestId(`settings-nav-${tab}`)).toContainText(
				label,
			);
		}
		await expect(sections.getByTestId("settings-nav-general")).toHaveAttribute(
			"aria-current",
			"page",
		);

		// 2. Agent picker choose and model pill set
		await page.goto("/settings?tab=models");
		await expect(page.getByTestId("models-settings")).toBeVisible({
			timeout: 15_000,
		});

		const picker = page
			.getByTestId("harness-run-row")
			.getByTestId("agent-picker");
		await expect(picker).toBeVisible();
		await picker.click();

		const pickerList = page.getByTestId("agent-picker-list");
		await expect(pickerList).toBeVisible();
		// The rail opens on the agent the next run uses; every row is a model by
		// its own name, none reads "Default" (#907).
		await expect(pickerList.getByTestId("model-default")).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(pickerList).toHaveCount(0);
		await expect(picker).toBeVisible();
		await expect(picker).not.toHaveText(/default$/i);

		// 3. Projects is a Settings page
		const added = await page.request.post("/api/repositories/source", {
			data: { source: process.cwd() },
		});
		expect(added.ok(), await added.text()).toBe(true);
		const project = (await added.json()) as { id: string; fullName: string };
		projectId = project.id;
		await sections.getByTestId("settings-nav-projects").click();
		await expect(page).toHaveURL(/\/settings\?tab=projects/);
		await expect(sections.getByTestId("settings-nav-projects")).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(page.getByTestId("projects-page")).toBeVisible();
		// The list names a project by its last part unless another ends the same.
		await expect(
			page
				.getByTestId("project-row")
				.filter({ has: page.locator(`a[href="/projects/${project.id}"]`) })
				.getByTestId("project-row-open"),
		).toContainText(project.fullName.split("/").pop() ?? "");
	});

	test("the New thread model picker keeps 8px clear of both viewport sides", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1400, height: 900 });
		await page.goto("/settings?tab=models");
		await page
			.getByTestId("harness-run-row")
			.getByTestId("agent-picker")
			.click();
		const list = page.getByTestId("agent-picker-list");
		// No model wait: the geometry holds whether or not the agent has listed any.
		await expect(list).toBeVisible();
		const popup = page.locator('[data-float="pop"][data-family="rail"]');
		await expect(popup).toBeVisible();

		// Polled: the popup is placed and scaled in after it mounts.
		await expect
			.poll(() =>
				popup.evaluate((el) => {
					const r = el.getBoundingClientRect();
					return {
						width: r.width,
						leftClear: r.left >= 8,
						rightClear: document.documentElement.clientWidth - r.right >= 8,
					};
				}),
			)
			.toEqual({ width: 380, leftClear: true, rightClear: true });
	});

	test("a project that is gone says so; one that failed to load offers Retry", async ({
		page,
	}) => {
		await page.goto("/projects/00000000-0000-4000-8000-000000000000");
		await expect(page.getByTestId("state-not-found")).toContainText(
			"No project here.",
			{ timeout: 15_000 },
		);

		await page.route(/\/api\/repositories\/[0-9a-f-]{36}$/, (route) =>
			route.fulfill({ status: 500, body: "{}" }),
		);
		await page.goto("/projects/00000000-0000-4000-8000-000000000001");
		const problem = page.getByTestId("state-problem");
		await expect(problem).toBeVisible({ timeout: 15_000 });
		await expect(problem.getByRole("button", { name: "Retry" })).toBeVisible();
		await expect(page.getByTestId("state-not-found")).toHaveCount(0);
	});

	test("desktop page list is flat under four headings, and only the open page is lit", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto("/settings?tab=runs");
		const sections = page.getByTestId("settings-sections");
		await expect(sections).toBeVisible({ timeout: 15_000 });

		await expect(sections.getByRole("heading")).toHaveText([
			"This app",
			"Agents and limits",
			"Projects and Git",
			"Usage and about",
		]);
		const lit = sections.locator('[aria-current="page"]');
		await expect(lit).toHaveText(["Runs"]);
		// Every page's name starts at the same edge: none is nested under another.
		const lefts = await sections
			.getByRole("link")
			.evaluateAll((links) => [
				...new Set(links.map((a) => a.getBoundingClientRect().left)),
			]);
		expect(lefts).toHaveLength(1);

		await sections.getByTestId("settings-nav-agent").click();
		await expect(lit).toHaveText(["Agents"]);
	});

	test("phone section list shows every page directly and tapping Devices opens Devices", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto("/settings");
		const list = page.getByTestId("settings-section-list");
		await expect(list).toBeVisible({ timeout: 15_000 });

		await expect(
			list.getByTestId("settings-section-permissions"),
		).toBeVisible();
		await expect(list.getByTestId("settings-section-organizer")).toBeVisible();
		await expect(list.getByTestId("settings-section-runs")).toBeVisible();
		await expect(list.getByTestId("settings-section-devices")).toBeVisible();
		await expect(list.getByTestId("settings-section-telemetry")).toBeVisible();

		await list.getByTestId("settings-section-devices").click();
		await expect(page).toHaveURL(/\/settings\?tab=devices$/);
		await expect(page.getByTestId("settings-title")).toHaveText("Devices");
	});
});
