// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { panelTab } from "./panel-tabs";

/** The Files tab on a real folder: the API reads the disk this test writes. */
function write(dir: string, files: Record<string, string>) {
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
}

async function threadIn(page: Page, dir: string, text: string) {
	const added = await page.request.post("/api/repositories/source", {
		data: { source: dir },
	});
	expect(added.status(), await added.text()).toBe(200);
	const project = (await added.json()) as { id: string };
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "project", repositoryId: project.id },
			text,
			accessLevel: "supervised",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { threadId } = (await started.json()) as { threadId: string };
	await expect
		.poll(
			async () =>
				(
					(await (
						await page.request.get(`/api/threads/${threadId}`)
					).json()) as { status: string }
				).status,
			{ timeout: 30_000 },
		)
		.toBe("completed");
	return threadId;
}

const row = (page: Page, name: string | RegExp) =>
	page
		.getByRole("tree", { name: "Files", exact: true })
		.getByRole("treeitem", { name });

function folder(name: string): string {
	return realpathSync.native(mkdtempSync(join(tmpdir(), name)));
}

test("Files shows a plain folder as it is on disk, follows it, and keeps the place", async ({
	page,
}) => {
	const dir = folder("pl-files-plain-");
	write(dir, {
		"notes.txt": "first words\n",
		"plans/week.txt": "Monday\n",
		"plans/deep/er/month.txt": "March\n",
		...Object.fromEntries(
			Array.from({ length: 80 }, (_, i) => [
				`many/part-${String(i).padStart(2, "0")}.txt`,
				"",
			]),
		),
	});
	mkdirSync(join(dir, "hollow"));
	mkdirSync(join(dir, "broken"));
	const long = `very-${"long-".repeat(16)}name`;
	mkdirSync(join(dir, long));
	await page.setViewportSize({ width: 1280, height: 800 });
	const id = await threadIn(page, dir, "fake-session:success Look around");
	await visit(page, `/threads/${id}?panel=files`);

	await test.step("Only the top is listed, with no switch and no commit in sight", async () => {
		await expect(row(page, "notes.txt")).toBeVisible();
		await expect(row(page, "plans")).toHaveAttribute("aria-expanded", "false");
		await expect(row(page, "week.txt")).toHaveCount(0);
		const pane = page.getByTestId("files-pane");
		await expect(pane.getByRole("button")).toHaveCount(0);
		await expect(pane).not.toContainText(/commit|touched|[0-9a-f]{7}/i);
	});

	await test.step("An open folder with no rows says why: empty, or not read", async () => {
		await page.route(/\/files\?.*path=broken/, (r) =>
			r.fulfill({ status: 500, body: "{}" }),
		);
		await row(page, "hollow").click();
		await expect(row(page, "hollow")).toContainText("Empty");
		await row(page, "broken").click();
		await expect(row(page, "broken")).toContainText("Did not load");
		await page.unroute(/\/files\?.*path=broken/);
		await expect(row(page, "broken")).toContainText("Empty", {
			timeout: 20_000,
		});
		await row(page, "hollow").click();
		await row(page, "broken").click();
		await row(page, long).click();
		const note = row(page, long).getByText("Empty");
		await expect(note).toBeVisible();
		// The long name is cut, never the word.
		const [word, at] = [
			await note.boundingBox(),
			await row(page, long).boundingBox(),
		];
		if (!word || !at) throw new Error("the note or its row is not drawn");
		expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
			true,
		);
		expect(word.x + word.width).toBeLessThanOrEqual(at.x + at.width);
		await row(page, long).click();
	});

	await test.step("A file made on disk appears, a deleted one leaves, and the open folder and scroll stay", async () => {
		await row(page, "plans").click();
		await expect(row(page, "week.txt")).toBeVisible();
		await row(page, "week.txt").hover();
		await expect(row(page, "week.txt")).toHaveAttribute(
			"title",
			"plans/week.txt",
		);
		// Its 80 rows sort above `plans`, so they push that folder's files out of what is drawn.
		await row(page, "many").click();
		await expect(row(page, "part-00.txt")).toBeVisible();
		const scroll = () =>
			page
				.getByTestId("files-tree")
				.locator('[data-file-tree-virtualized-scroll="true"]');
		await scroll().evaluate((el) => {
			el.scrollTop = 200;
		});
		write(dir, { "plans/friday.txt": "Friday\n" });
		rmSync(join(dir, "notes.txt"));
		await page.waitForResponse(
			async (r) =>
				r.url().includes("path=plans") &&
				(await r.text()).includes("friday.txt"),
			{ timeout: 20_000 },
		);
		expect(
			Math.abs((await scroll().evaluate((el) => el.scrollTop)) - 200),
		).toBeLessThan(40);
		await scroll().evaluate((el) => {
			el.scrollTop = 0;
		});
		await expect(row(page, "many")).toHaveAttribute("aria-expanded", "true");
		await scroll().evaluate((el) => {
			el.scrollTop = el.scrollHeight;
		});
		await expect(row(page, "friday.txt")).toBeVisible();
		await expect(row(page, "week.txt")).toBeVisible();
		await expect(row(page, "notes.txt")).toHaveCount(0, { timeout: 15_000 });
	});

	await test.step("Search finds a file in a folder nobody opened; Escape brings the tree back as it was", async () => {
		const search = page.getByTestId("files-search");
		await search.fill("month");
		const found = page
			.getByRole("tree", { name: "Files found" })
			.getByRole("treeitem", { name: "month.txt" });
		await expect(found).toBeVisible();
		await search.press("Escape");
		await expect(search).toHaveValue("");
		await expect(row(page, "plans")).toHaveAttribute("aria-expanded", "true");

		await search.fill("month");
		await expect(found).toBeVisible();
		await search.press("Enter");
		await page.keyboard.press("ArrowDown");
		await found.press("Enter");
		await expect(page.getByTestId("file-view-code")).toContainText("March");

		await expect(page.getByTestId("file-view-back")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(found).toBeFocused();
		await search.press("Escape");
		await expect(row(page, "plans")).toBeVisible();
		await expect(search).toBeFocused();
		await search.fill("month");
		await found.click();
		await expect(page.getByTestId("file-view-code")).toContainText("March");
	});

	await test.step("The open file follows the disk, and says when it is deleted", async () => {
		write(dir, { "plans/deep/er/month.txt": "April\n" });
		await expect(page.getByTestId("file-view-code")).toContainText("April", {
			timeout: 20_000,
		});
		rmSync(join(dir, "plans/deep/er/month.txt"));
		await expect(page.getByTestId("file-view-unavailable")).toHaveText(
			"This file was deleted",
			{ timeout: 20_000 },
		);
	});
});

test("Files marks what the agent changed in its worktree, and lists files git does not know", async ({
	page,
}) => {
	const dir = folder("pl-files-git-");
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.email=t@t.local", "-c", "user.name=T", ...args],
			{ cwd: dir, windowsHide: true },
		);
	write(dir, {
		"src/app.txt": "line 1\ntimeout = 5\n",
		"src/same.txt": "same\n",
		".gitignore": "*.log\n",
	});
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "first");
	await page.setViewportSize({ width: 1280, height: 800 });
	const id = await threadIn(page, dir, "fake-session:diff-turns fix");
	const thread = (await (
		await page.request.get(`/api/threads/${id}`)
	).json()) as { workspace: { cwd: string } };
	write(thread.workspace.cwd, { "debug.log": "ignored by git\n" });

	await visit(page, `/threads/${id}?panel=files`);
	await expect(row(page, "debug.log")).toBeVisible({ timeout: 15_000 });
	await row(page, "src").click();
	await expect(row(page, "app.txt")).toHaveAttribute(
		"data-item-git-status",
		"modified",
	);
	await expect(row(page, "same.txt")).toBeVisible();
	await expect(row(page, "same.txt")).not.toHaveAttribute(
		"data-item-git-status",
		/.*/,
	);

	await row(page, "app.txt").click();
	await expect(page.getByTestId("file-view-code")).toContainText(
		"timeout = 30",
	);
	await page.getByTestId("file-view-changes").click();
	await expect(panelTab(page, "changes")).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("a thread with no project says its own folder is empty", async ({
	page,
}) => {
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: "fake-session:success Just talk",
			accessLevel: "supervised",
		},
	});
	const { threadId } = (await started.json()) as { threadId: string };
	await expect
		.poll(
			async () =>
				(
					(await (
						await page.request.get(`/api/threads/${threadId}`)
					).json()) as { status: string }
				).status,
			{ timeout: 30_000 },
		)
		.toBe("completed");
	await visit(page, `/threads/${threadId}?panel=files`);
	await expect(page.getByTestId("files-empty")).toHaveText(
		"This folder is empty",
	);
});
