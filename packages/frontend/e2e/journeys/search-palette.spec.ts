// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core @area:home

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	detail,
	LIVE,
	QUIET,
	resolveIncident,
	storedAlertCase,
	visit,
	waitForRun,
} from "../steps/product";

test("Ctrl+K finds a past incident by title and opens it", async ({ page }) => {
	const made = await page.request.post("/api/incidents", {
		data: { title: `Palette find me ${Date.now()}` },
	});
	expect(made.ok()).toBe(true);
	const { id, title } = (await made.json()) as { id: string; title: string };
	await visit(page, "/new");
	await page.keyboard.press("Control+k");
	const palette = page.getByTestId("thread-search");
	await expect(palette).toBeVisible();
	await palette.getByTestId("thread-search-input").fill(title);
	const hit = palette.getByTestId("thread-search-incident").first();
	await expect(hit).toContainText(title);
	await hit.click();
	await expect(page).toHaveURL(new RegExp(`/incidents/${id}/conversation$`));
	await expect(palette).toBeHidden();
});

test.describe("Case navigation", () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
	});

	test("sidebar thread list: one flat row per run with its status, no nesting, Search finds quiet incidents (#1020)", async ({
		page,
		unique,
	}) => {
		test.slow();
		// Nine quiet incidents and one with a finding: the finding is a thread in Recents; Search finds the quiet ones (#1020).
		const prefix = unique("TreeItem");
		const treeIncidents: { id: string; number: number; title: string }[] = [];
		for (let i = 0; i < 9; i++) {
			const inc = await storedAlertCase(page, {
				name: `${prefix}-${i}`,
				service: {
					name: "tree-test-service",
					displayName: "Tree Test Service",
				},
				quiet: true,
			});
			treeIncidents.push(inc);
		}

		// Also an incident with a run on LIVE service
		const liveRunInc = await storedAlertCase(page, {
			name: unique("TreeLiveRun"),
			service: LIVE,
			session: "success",
		});
		const completedRun = await waitForRun(
			page,
			liveRunInc.id,
			(r) => r.status === "completed",
			"completed run",
		);

		await visit(page, "/new");
		const tree = page.getByTestId("thread-list");
		await expect(tree).toBeVisible({ timeout: 15_000 });
		// One flat list (#1101 category 1): the run is a row of its own, under one section, with no children.
		const row = tree.locator(
			`[data-testid="thread-row"][data-id="${completedRun.id}"]`,
		);
		await expect(row).toHaveCount(1);
		await expect(row).toBeVisible();
		await expect(row).toHaveAttribute(
			"href",
			new RegExp(`/incidents/${liveRunInc.id}/conversation`),
		);
		// Its state is one status mark named by its word, never a fold (#1101 cat 1, cat 2).
		await expect(row.getByRole("img", { name: "Done" })).toBeVisible();
		await expect(row.getByTestId("row-status")).toHaveCount(0);
		await expect(tree.getByTestId("tree-toggle")).toHaveCount(0);
		await expect(
			tree.locator(
				treeIncidents
					.map((inc) => `a[href*="/incidents/${inc.id}"]`)
					.join(", "),
			),
		).toHaveCount(0);

		// A quiet incident has no run, so it is no thread: Search finds it by name (#1020).
		await page.getByTestId("nav-search").click();
		await page.getByTestId("thread-search-input").fill(prefix);
		await expect(page.getByTestId("thread-search-incident")).toHaveCount(8);
		await page.keyboard.press("Escape");

		// nav-settings at the foot of sidebar
		await expect(page.getByTestId("nav-settings")).toBeVisible();
	});

	test("reopens a resolved incident from the header behind confirm dialog", async ({
		page,
		unique,
	}) => {
		const inc = await storedAlertCase(page, {
			name: unique("ReopenFromBand"),
			service: QUIET,
			quiet: true,
		});
		await resolveIncident(page, inc.id);

		await visit(page, `/incidents/${inc.id}/conversation`);
		const reopenBtn = page.getByTestId("header-reopen");
		await expect(reopenBtn).toBeVisible({ timeout: 15_000 });
		await reopenBtn.click();

		const dialog = page.getByTestId("reopen-dialog");
		await expect(dialog).toBeVisible();
		await dialog.getByTestId("confirm-reopen-incident").click();

		await expect
			.poll(async () => {
				const d = await detail(page, inc.id);
				return d.status;
			})
			.toBe("investigating");
		// With no run, Resolve is no header button but the ⋯ menu's (#1101).
		await expect(page.getByTestId("header-reopen")).toHaveCount(0);
		await page.getByTestId("header-more").click();
		await expect(page.getByTestId("menu-resolve")).toBeVisible();
		await page.keyboard.press("Escape");
	});
});
