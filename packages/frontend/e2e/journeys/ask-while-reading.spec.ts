// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

test("an approval that arrives while you are scrolled up shows its card at once, and takes your answer there", async ({
	page,
	unique,
	release,
}) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	const title = unique("Reading");
	const res = await page.request.post("/api/threads", {
		data: {
			text: `${title} fake-session:ask-while-reading`,
			subject: { kind: "none" },
			accessLevel: "supervised",
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	const { investigationId: id } = (await res.json()) as {
		investigationId: string;
	};
	await visit(page, threadPath(id));
	const last = page.getByText("Survey line 60 holds.", { exact: true });
	await expect(last).toBeInViewport();
	await last.hover();
	await page.mouse.wheel(0, -600);
	const read = page.getByText("Survey line 30 holds.", { exact: true });
	await expect(read).toBeInViewport();
	await expect(last).not.toBeInViewport();
	await expect(page.getByTestId("ask-dock")).toHaveCount(0);

	release(title);
	await expect(page.getByTestId("ask-dock")).toContainText("make release");
	await expect(read).toBeInViewport();
	await expect(last).not.toBeInViewport();

	await page.getByTestId("ask-dock-allow").click();
	await expect(page.getByTestId("ask-dock")).toHaveCount(0);
	await waitForRun(
		page,
		id,
		(r) => r.status === "completed",
		"the turn to finish",
	);
});
