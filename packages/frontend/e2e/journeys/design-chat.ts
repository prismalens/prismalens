// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";

// Reset before the page fixture records row IDs. SQLite can reuse IDs after a reset.
export const fresh = test.extend({
	context: async ({ context }, use) => {
		const reset = await context.request.post(
			"/api/settings/danger/reset-data",
			{
				data: { confirmation: "RESET" },
			},
		);
		expect(reset.ok(), await reset.text()).toBe(true);
		await use(context);
	},
});

export async function designChat(
	page: Page,
	text: string,
	status?: "completed" | "running" | "failed",
	accessLevel?: "supervised",
) {
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text,
			harness: "claude-code",
			accessLevel,
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId } = (await started.json()) as {
		investigationId: string;
	};
	const path = threadPath(investigationId);
	if (status) await waitForChat(page, path, status);
	return path;
}

export async function waitForChat(page: Page, path: string, status: string) {
	await expect
		.poll(
			async () => {
				const response = await page.request.get(`/api${path}`);
				if (!response.ok()) throw new Error(await response.text());
				return ((await response.json()) as { status: string }).status;
			},
			{ timeout: 60_000 },
		)
		.toBe(status);
}
