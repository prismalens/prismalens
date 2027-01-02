// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/agents

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { designChat } from "./design-chat";

const AGENT_PAGE = "/settings?tab=agent&agent=claude-code";

async function saved(page: Page) {
	const res = await page.request.get("/api/settings/harness");
	return (await res.json()) as {
		names?: Record<string, string>;
		launchArgs?: Record<string, string[]>;
	};
}

test.afterEach(async ({ page }) => {
	await page.request.patch("/api/settings/harness", {
		data: {
			names: { "claude-code": null },
			launchArgs: { "claude-code": null },
		},
	});
});

test("the name a person gives an agent shows in Settings and on its thread's row", async ({
	page,
	agents,
}) => {
	agents.install(["claude-agent-acp", "claude"], "claude");
	await page.goto(AGENT_PAGE);
	const name = page.getByTestId("runtime-name-input");
	await name.fill("Work Claude");
	await name.press("Enter");
	await expect
		.poll(async () => (await saved(page)).names)
		.toEqual({
			"claude-code": "Work Claude",
		});
	await expect(
		page.getByRole("heading", { name: "Work Claude" }).first(),
	).toBeVisible();

	await designChat(page, "Name the agent on this row", "completed");
	await page.goto("/new");
	const row = page
		.getByTestId("thread-row-wrap")
		.filter({ hasText: "Name the agent on this row" });
	await expect(row.getByTestId("row-badge-agent")).toHaveAccessibleName(
		"Work Claude",
	);
});

test("editing one launch argument keeps the others as they were", async ({
	page,
	agents,
}) => {
	agents.install(["claude-agent-acp", "claude"], "claude");
	const args = [
		"--config",
		"C:\\tools\\config.json",
		"--tag",
		"it's caret^value",
	];
	const put = await page.request.patch("/api/settings/harness", {
		data: { launchArgs: { "claude-code": args } },
	});
	expect(put.ok(), await put.text()).toBe(true);

	await page.goto(AGENT_PAGE);
	const field = page.getByTestId("runtime-launch-args-input");
	await field.press("End");
	await field.pressSequentially(" --verbose");
	await field.press("Enter");
	await expect
		.poll(async () => (await saved(page)).launchArgs)
		.toEqual({
			"claude-code": [...args, "--verbose"],
		});
});
