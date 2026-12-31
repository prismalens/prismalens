// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

test("a reply shows its first paragraph while the agent still writes, once, through a reload and after the turn ends", async ({
	page,
	unique,
	release,
}) => {
	const title = unique("Streamed");
	const res = await page.request.post("/api/threads", {
		data: {
			text: `${title} fake-session:streamed`,
			subject: { kind: "none" },
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	const { threadId: id } = (await res.json()) as { threadId: string };
	await visit(page, threadPath(id));

	const first = page.getByText("The first paragraph is written.", {
		exact: true,
	});
	const point = page.getByText("two", { exact: true });
	const second = page.getByText("The second paragraph ends the reply.", {
		exact: true,
	});
	const prose = page.getByTestId("transcript-prose");

	// The agent holds half way: the turn has not ended, and no stored step carries the text.
	await expect(first).toBeVisible();
	await expect(point).toBeVisible();
	await expect(second).toHaveCount(0);
	const midway = await page.request.get(`/api${threadPath(id)}`);
	expect(((await midway.json()) as { status: string }).status).toBe("running");

	await page.reload();
	await expect(first).toBeVisible();
	await expect(first).toHaveCount(1);
	await expect(prose).toHaveCount(1);
	await expect(second).toHaveCount(0);

	release(title);
	await expect(second).toBeVisible();
	await waitForRun(
		page,
		id,
		(r) => r.status === "completed",
		"the turn to finish",
	);
	await expect(first).toHaveCount(1);
	await expect(prose).toHaveCount(1);

	await page.reload();
	await expect(second).toBeVisible();
	await expect(first).toHaveCount(1);
	await expect(prose).toHaveCount(1);
});
