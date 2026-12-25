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

test("an approval answered on another page stays answered here once you have gone back to the end, and Enter sends", async ({
	page,
	context,
	unique,
	release,
}) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	const title = unique("Answered");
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
	await expect(last).not.toBeInViewport();
	release(title);
	const card = page.getByTestId("ask-dock");
	await expect(card).toContainText("make release");
	// Going to the end reads the window again, with the ask still open in it.
	const reread = page.waitForResponse(
		(r) => r.url().includes(`${id}/window`) && r.ok(),
	);
	await page
		.getByTestId("transcript-new")
		.or(page.getByTestId("transcript-to-end"))
		.first()
		.click();
	await reread;
	await expect(last).toBeInViewport();

	const other = await context.newPage();
	await visit(other, threadPath(id));
	await other.getByTestId("ask-dock-allow").click();
	await waitForRun(
		page,
		id,
		(r) => r.status === "completed",
		"the turn to finish",
	);
	await expect(card).toHaveCount(0);

	const box = page.getByTestId("composer-input");
	await box.fill("Thanks fake-session:live");
	const sent = page.waitForResponse(
		(r) =>
			r.request().method() === "POST" &&
			r.url().includes(id) &&
			// The page marks its visit on its own clock.
			!r.url().endsWith("/visit"),
	);
	await box.press("Enter");
	expect(new URL((await sent).url()).pathname).toBe(
		`/api/threads/${id}/messages`,
	);
	expect((await sent).status()).toBe(202);
	await expect(box).toHaveText("");
	// Each run's end opens one more stream, which sends the ask and its answer again.
	await waitForRun(
		page,
		id,
		(r) => r.status === "completed",
		"the second turn to finish",
	);
	await expect(card).toHaveCount(0);
});
