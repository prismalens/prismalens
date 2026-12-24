// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

/**
 * The box shows the base a run will copy (#1239 PR D): a folder on master reads "Run copy of
 * master" on Home and on the project page, follows the folder to feat when the box is focused,
 * and the thread panel after Send says the same with the commit.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { THREAD_RECORDS_PATH } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { fixtureRepo, git } from "./fresh-workspace";

test("a folder project shows Run copy of its checked-out branch on Home and its page, refreshed on focus, and the thread panel agrees", async ({
	page,
	context,
}) => {
	const dir = fixtureRepo("run-base-fixture", "master");
	const added = await page.request.post("/api/repositories/source", {
		data: { source: dir },
	});
	expect(added.ok(), await added.text()).toBe(true);
	const { id } = (await added.json()) as { id: string };

	const home = page;
	await home.goto(`/new?project=${id}`);
	await expect(home.getByTestId("composer-branch")).toHaveText(
		"Run copy of master",
	);
	const projectPage = await context.newPage();
	await projectPage.goto(`/projects/${id}`);
	await expect(projectPage.getByTestId("composer-branch")).toHaveText(
		"Run copy of master",
	);

	git(dir, "switch", "-q", "-c", "feat");
	writeFileSync(join(dir, "feat.txt"), "on feat\n");
	git(dir, "add", "feat.txt");
	git(dir, "commit", "-q", "-m", "on feat");
	const sha = git(dir, "rev-parse", "--short=7", "HEAD");

	await home.getByRole("heading").first().click();
	await home.getByTestId("composer-input").click();
	await expect(home.getByTestId("composer-branch")).toHaveText(
		"Run copy of feat",
	);
	await projectPage.getByRole("heading").first().click();
	await projectPage.getByTestId("composer-input").click();
	await expect(projectPage.getByTestId("composer-branch")).toHaveText(
		"Run copy of feat",
	);

	await home.getByTestId("composer-input").fill("Tidy the retry helper");
	await home.getByTestId("composer-send").click();
	await expect(home).toHaveURL(/\/threads\/[^/]+$/);
	await expect(home.getByTestId("details-detached").first()).toHaveText(
		`Run copy of feat at ${sha}`,
		{ timeout: 30_000 },
	);
});

test("Enter pressed on New while the project's workspaces load starts one thread there once they are in", async ({
	page,
}) => {
	const dir = fixtureRepo("enter-while-loading", "master");
	const sha = git(dir, "rev-parse", "--short=7", "HEAD");
	const added = await page.request.post("/api/repositories/source", {
		data: { source: dir },
	});
	expect(added.ok(), await added.text()).toBe(true);
	const { id } = (await added.json()) as { id: string };

	let answer = () => {};
	const held = new Promise<void>((done) => {
		answer = done;
	});
	await page.route(`**/api/repositories/${id}/run-base`, async (route) => {
		await held;
		await route.continue();
	});
	const starts: unknown[] = [];
	page.on("request", (request) => {
		if (
			request.method() === "POST" &&
			new URL(request.url()).pathname === "/api/threads"
		)
			starts.push(request.postDataJSON());
	});

	await page.goto(`/new?project=${id}`);
	await expect(page.getByTestId("workspace-reserve")).toBeVisible();
	const box = page.getByTestId("composer-input");
	await box.fill("Tidy the retry helper");
	await box.press("Enter");
	await box.press("Enter");
	await expect(
		page.getByTestId("composer-send").locator('[data-ring="busy"]'),
	).toBeVisible();
	expect(starts).toEqual([]);

	answer();
	await expect(page).toHaveURL(/\/threads\/[^/]+$/);
	await expect(page.getByTestId("details-detached").first()).toHaveText(
		`Run copy of master at ${sha}`,
		{ timeout: 30_000 },
	);
	expect(starts).toEqual([
		expect.objectContaining({
			text: "Tidy the retry helper",
			subject: { kind: "project", repositoryId: id },
		}),
	]);
	const { data } = (await (
		await page.request.get(`/api${THREAD_RECORDS_PATH}?limit=100`)
	).json()) as { data: { repositoryId: string | null }[] };
	expect(data.filter((thread) => thread.repositoryId === id)).toHaveLength(1);
});
