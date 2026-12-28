// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";

const KEPT = "1 schedule you made stays, without a thread";

/** Delete from the open thread's ⋯, through its question. */
async function deleteOpenThread(page: Page, id: string) {
	await page.goto(`/threads/${id}`);
	await page.locator("main").getByTestId("thread-menu").click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	const dialog = page.getByTestId("delete-thread-dialog");
	await expect(dialog.getByTestId("delete-thread-lines")).toHaveText(KEPT);
	await page.getByTestId("delete-thread-dialog-ok").click();
	await expect(dialog).toHaveCount(0);
	await expect(page).toHaveURL(/\/new(\?.*)?$/);
}

test("delete a thread with a person's schedule, undo it, then let a delete stand", async ({
	page,
	agents,
	unique,
}) => {
	agents.install(["claude-agent-acp", "claude"], "claude");
	const name = unique("Morning check");
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: unique("Delete me"),
			harness: "claude-code",
		},
	});
	expect(started.ok(), await started.text()).toBe(true);
	const { threadId: id } = (await started.json()) as { threadId: string };
	await expect
		.poll(
			async () => {
				const res = await page.request.get(`/api${threadPath(id)}`);
				return ((await res.json()) as { status: string }).status;
			},
			{ timeout: 30_000 },
		)
		.toBe("completed");
	const made = await page.request.post(`/api/threads/${id}/cron`, {
		data: { schedule: "0 9 * * *", prompt: "Check it", name },
	});
	expect(made.ok(), await made.text()).toBe(true);
	const { id: jobId } = (await made.json()) as { id: string };
	const row = page
		.getByTestId("thread-list")
		.locator(`a[href="/threads/${id}"]`);

	await deleteOpenThread(page, id);
	await expect(row).toHaveCount(0);
	await page.getByTestId("thread-delete-undo").click();
	await expect(row).toHaveCount(1);

	await deleteOpenThread(page, id);
	await expect(row).toHaveCount(0);
	// The server removes it once the Undo window has passed.
	await expect
		.poll(
			async () => (await page.request.get(`/api${threadPath(id)}`)).status(),
			{ timeout: 60_000 },
		)
		.toBe(404);
	await page.goto("/schedules");
	const schedule = page.getByTestId("schedule-row").filter({ hasText: name });
	await expect(schedule).toContainText("Can't send: its thread was deleted.");
	await expect(
		schedule.getByRole("button", { name: "Pick a thread" }),
	).toBeVisible();

	const dropped = await page.request.delete(
		`/api/schedules/in-threads/${jobId}`,
	);
	expect(dropped.ok(), await dropped.text()).toBe(true);
});
