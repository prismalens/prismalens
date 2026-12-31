// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:projects

/**
 * Add project (#1020): one dialog for a folder or a git URL. The host browses its own
 * folders, never seeing a file name; a plain folder adds as Folder, and two picks inside
 * one repo add as two projects.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

/** Each journey adds its own folders: one inside the checkout is another journey's project. */
function tree() {
	const root = mkdtempSync(join(tmpdir(), "pl-e2e-add-"));
	mkdirSync(join(root, "notes"));
	mkdirSync(join(root, "shop", "api"), { recursive: true });
	mkdirSync(join(root, "shop", "web"), { recursive: true });
	writeFileSync(join(root, "secret-plans.txt"), "x");
	execFileSync("git", ["init", "-q"], {
		windowsHide: true,
		cwd: join(root, "shop"),
	});
	return root;
}

test.describe("#1020 — Add project", () => {
	test("browses folders only, and a plain folder adds as a Folder project", async ({
		page,
	}) => {
		const root = tree();
		await page.goto("/settings?tab=projects");
		// With no project yet the page is the ways to add one; otherwise it has the button.
		await page
			.getByTestId("add-project")
			.or(page.getByTestId("add-first-folder"))
			.click();
		const dialog = page.getByTestId("add-project-dialog");
		await dialog.getByTestId("add-project-source").fill(`${root}${sep}`);
		const entries = dialog.getByTestId("add-project-entry");
		await expect(entries).toHaveText(["notes", "shop"]);
		await expect(dialog).not.toContainText("secret-plans");

		await entries.filter({ hasText: "notes" }).click();
		await expect(dialog.getByTestId("add-project-source")).toHaveValue(
			join(root, "notes"),
		);
		const found = dialog.getByTestId("add-project-found");
		await expect(found).toHaveAttribute("data-found", "plain");
		await expect(found).toContainText("notes");
		await expect(found).toContainText("No git");
		await expect(found).toContainText(join(root, "notes"));
		await dialog.getByTestId("add-project-submit").click();

		await expect(page.getByTestId("project-page")).toBeVisible();
		const row = page.getByTestId("project-repository");
		await expect(row).toHaveCount(1);
		await expect(row).toContainText("notes");
		await expect(row.getByTestId("project-folder-branch")).toHaveCount(0);
		await expect(row.getByTestId("project-folder-word")).toHaveCount(0);
		// The row's icon names the kind.
		await row.locator("> span").first().hover();
		await expect(page.getByRole("tooltip")).toHaveText("Folder without git");
		await expect(page.getByTestId("project-start-git")).toBeVisible();
		await expect(page.getByTestId("project-folders")).not.toContainText(
			"not a git repository",
		);
	});

	test("two picks inside one repo make two projects", async ({ page }) => {
		const root = tree();
		const ids: string[] = [];
		for (const sub of ["api", "web"]) {
			await page.goto("/settings?tab=projects&add=1");
			const dialog = page.getByTestId("add-project-dialog");
			await dialog
				.getByTestId("add-project-source")
				.fill(join(root, "shop", sub));
			const found = dialog.getByTestId("add-project-found");
			await expect(found).toHaveAttribute("data-found", "inside");
			await expect(found).toContainText(sub);
			await expect(found).toContainText("Inside shop");
			await dialog.getByTestId("add-project-submit").click();
			await expect(page.getByTestId("project-name")).toHaveText(`shop/${sub}`);
			ids.push(page.url().split("/projects/")[1] ?? "");
		}
		expect(ids[0]).not.toBe(ids[1]);
	});
});
