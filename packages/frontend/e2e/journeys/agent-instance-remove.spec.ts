// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/agents

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

const settings = "/settings?tab=agent&agent=claude-code";

test("Remove is refused while a schedule uses the login, then deletes the login and its folder", async ({
	page,
	agents,
}) => {
	test.skip(
		process.env.PRISMALENS_E2E_BUILT !== "1",
		"Remove is host-only; the Vite dev proxy forwards the request, so the API answers FORBIDDEN. Run with PRISMALENS_E2E_BUILT=1.",
	);
	agents.install(["claude-agent-acp", "claude"], "instance-auth");
	const made = await page.request.post("/api/settings/agent-instances", {
		data: { harness: "claude-code", label: "Removable" },
	});
	expect(made.status(), await made.text()).toBe(200);
	const instance = (await made.json()) as { id: string; home: string };
	const folder = dirname(instance.home);
	// The agent creates the home on first use; stand in for a signed-in login.
	mkdirSync(instance.home, { recursive: true });
	writeFileSync(join(instance.home, "sign-in"), "token");
	expect(existsSync(folder)).toBe(true);
	const bound = await page.request.post("/api/schedules", {
		data: {
			name: "Nightly bound",
			serviceId: null,
			runbook: null,
			brief: "Check error rates.",
			recurrence: { type: "cron", expr: "0 2 * * *", timezone: "UTC" },
			harness: "claude-code",
			agentInstance: instance.id,
			model: null,
			effort: null,
			missedPolicy: "skip",
			catchUpMinutes: 60,
		},
	});
	expect(bound.status(), await bound.text()).toBe(200);
	const { id: scheduleId } = (await bound.json()) as { id: string };

	await visit(page, settings, "agent-instances");
	await page.getByTestId(`agent-instance-remove-${instance.id}`).click();
	const dialog = page.getByTestId(
		`agent-instance-remove-confirm-${instance.id}`,
	);
	await expect(dialog).toContainText("Remove Removable?");
	await expect(dialog).toContainText(
		`Delete its sign-in and history (${folder})?`,
	);
	await page
		.getByTestId(`agent-instance-remove-confirm-${instance.id}-ok`)
		.click();
	await expect(dialog).toContainText(
		"Removable is in use by schedule “Nightly bound”. Stop or change it, then remove the login again.",
	);
	await expect(page.getByTestId(`agent-instance-${instance.id}`)).toBeVisible();
	expect(existsSync(folder)).toBe(true);

	await page
		.getByTestId(`agent-instance-remove-confirm-${instance.id}-cancel`)
		.click();
	const deleted = await page.request.delete(`/api/schedules/${scheduleId}`);
	expect(deleted.status(), await deleted.text()).toBe(200);

	await page.getByTestId(`agent-instance-remove-${instance.id}`).click();
	await page
		.getByTestId(`agent-instance-remove-confirm-${instance.id}-ok`)
		.click();
	await expect(page.getByTestId(`agent-instance-${instance.id}`)).toHaveCount(
		0,
	);
	expect(existsSync(folder)).toBe(false);
});
