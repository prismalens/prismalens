// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";

test.describe("the message box keeps the keyboard after a send", () => {
	for (const by of ["Enter", "the button"] as const)
		test(`sent with ${by} in a thread, the next words land in the box`, async ({
			page,
		}) => {
			const id = await startChat(page, "Say hello");
			await waitForRun(
				page,
				id,
				(r) => r.status === "completed",
				"the first turn",
			);
			await visit(page, `/threads/${id}`, "thread-page");
			const input = page.getByTestId("composer-input");
			await input.click();
			await input.pressSequentially("One more thing");
			if (by === "Enter") await page.keyboard.press("Enter");
			else await page.getByTestId("composer-send").click();
			await expect(input).toHaveText("");
			await expect(page.getByTestId("thread-page")).toContainText(
				"One more thing",
			);
			await expect(input).toBeFocused();
			await page.keyboard.type("and another");
			await expect(input).toHaveText("and another");
			// The turn's end redraws the box's controls; the caret stays.
			await waitForRun(
				page,
				id,
				(r) => r.status === "completed",
				"the second turn",
			);
			await page.keyboard.type(" still");
			await expect(input).toHaveText("and another still");
		});

	test("sent from Home, the thread it opens takes the next words", async ({
		page,
	}) => {
		await visit(page, "/new", "home");
		const input = page.getByTestId("composer-input");
		await input.click();
		await input.pressSequentially("Say hello");
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/);
		await expect(page.getByTestId("thread-page")).toBeVisible();
		await expect(input).toBeFocused();
		await page.keyboard.type("and more");
		await expect(input).toHaveText("and more");
	});
});
