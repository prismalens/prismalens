// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

async function asking(page: Page, text: string): Promise<string> {
	const res = await page.request.post("/api/threads", {
		data: { text, subject: { kind: "none" }, accessLevel: "supervised" },
	});
	expect(res.status(), await res.text()).toBe(200);
	const { threadId } = (await res.json()) as { threadId: string };
	return threadId;
}

const completed = (page: Page, id: string) =>
	waitForRun(page, id, (r) => r.status === "completed", "the turn to finish");

test.describe(() => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test("a click on a waiting row's mark answers it beside the row, and the draft being written stays", async ({
		page,
		unique,
	}) => {
		const id = await asking(
			page,
			`${unique("Mark")} fake-session:ask-long-command`,
		);
		await visit(page, "/new");
		const box = page.locator('.ProseMirror[contenteditable="true"]');
		await expect(box).toBeFocused();
		await page.keyboard.type("A draft I am writing");
		const row = page
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${id}"]`) });

		await row.getByTestId("row-why").click();

		const card = page.getByTestId("row-ask-card");
		await expect(card.getByTestId("row-ask-approve")).toBeVisible();
		await expect(page).toHaveURL(/\/new(?:\?|$)/);
		await expect(box).toHaveText("A draft I am writing");
		// The card drops a press in its first moment, so a click meant for what it covers answers nothing.
		await expect(async () => {
			await card.getByTestId("row-ask-approve").click({ timeout: 1_000 });
			await expect(card).toHaveCount(0, { timeout: 1_000 });
		}).toPass({ timeout: 10_000 });
		await completed(page, id);
		await expect(row.getByTestId("row-asks")).toHaveCount(0);
		await expect(page).toHaveURL(/\/new(?:\?|$)/);
		await expect(box).toHaveText("A draft I am writing");
	});

	test("Tab from the message box goes to Approve", async ({ page, unique }) => {
		const id = await asking(
			page,
			`${unique("Tab")} fake-session:ask-long-command`,
		);
		await visit(page, threadPath(id));
		const approve = page.getByTestId("ask-dock-allow");
		await expect(approve).toBeVisible();
		await page.locator('.ProseMirror[contenteditable="true"]').click();

		await page.keyboard.press("Tab");

		await expect(approve).toBeFocused();
		await page.keyboard.press("Enter");
		await completed(page, id);
	});
});
