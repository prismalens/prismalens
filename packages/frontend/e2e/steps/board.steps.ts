// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect } from "@playwright/test";
import {
	THREAD_RECORDS_PATH,
	threadPath,
} from "@prismalens/contracts/thread-paths";
import { Given, Then } from "./fixtures";
import { visit } from "./product";

Given("a paired browser on a workspace with no incidents", async ({ page }) => {
	// Settings, Danger zone, Reset data: the product's own way to an empty workspace.
	// It refuses while runs are live, so the scenarios before this one's are stopped first.
	await expect
		.poll(
			async () => {
				for (const status of ["running", "pending"]) {
					const { data } = (await (
						await page.request.get(
							`/api${THREAD_RECORDS_PATH}?status=${status}&limit=100`,
						)
					).json()) as { data: { id: string }[] };
					for (const r of data)
						await page.request.post(`/api${threadPath(r.id)}/cancel`);
				}
				const reset = await page.request.post(
					"/api/settings/danger/reset-data",
					{
						data: { confirmation: "RESET" },
					},
				);
				return reset.ok();
			},
			{ timeout: 30_000, intervals: [1_000] },
		)
		.toBe(true);
});

Then("I see the Home question and the message box", async ({ page }) => {
	const home = page.getByTestId("home");
	await expect(home).toBeVisible();
	await expect(home.getByRole("heading")).toHaveText(
		/^What should we work on in\s.+\?$/,
	);
	await expect(home.getByTestId("composer-input")).toBeVisible();
});

Given("no coding agent is on PATH", async ({ page, agents, $test }) => {
	agents.hide();
	const res = (await (
		await page.request.get("/api/settings/harnesses")
	).json()) as {
		harnesses: { label: string; installed: boolean }[];
	};
	const real = res.harnesses.filter((h) => h.installed).map((h) => h.label);
	$test.skip(
		real.length > 0,
		`this machine has ${real.join(", ")} on PATH outside the suite's fakes`,
	);
});

Then(
	"Home's agent chip says no agent is installed and opens Settings, Agents",
	async ({ page }) => {
		await visit(page, "/new");
		// Home's box carries the agent's readiness; not ready, it links to Settings (HomeComposer).
		const chip = page.getByTestId("home").getByTestId("composer-agent-ready");
		await expect(chip).toHaveAttribute("data-state", "missing");
		await expect(chip).toHaveAccessibleName(/: No agent installed$/);
		await chip.click();
		await expect(page).toHaveURL(/tab=agent/);
		await expect(page.getByTestId("settings-title")).toHaveText("Agents");
	},
);
