// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";

test.describe("C2 — Integrations, connections & system settings journey", () => {
	test("navigates settings tabs and integration configuration form", async ({
		page,
	}) => {
		// 1. Navigate to /settings; git hosts live in Sources (#848)
		await page.goto("/settings");
		await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("settings-nav-sources")).toBeVisible({
			timeout: 15_000,
		});

		// Sources holds git hosts; a token is added in three steps (#848).
		await page.getByTestId("settings-nav-sources").click();
		await page.getByTestId("sources-add").click();
		const dialog = page.getByRole("dialog", { name: "Add a source" });
		await dialog.getByTestId("source-kind-github").click();
		await dialog.getByRole("button", { name: "Next" }).click();
		await expect(dialog.getByTestId("source-credential-kind")).toHaveCount(0);
		// Next fills in the code host's own address, so only the token is missing.
		await expect(dialog.getByTestId("source-url")).toHaveValue(
			"https://github.com",
		);
		await dialog.getByTestId("source-test").click();
		await expect(dialog.getByLabel("Token")).toHaveAccessibleDescription(
			"Token is required",
		);
		await dialog.getByTestId("source-url").fill("");
		await dialog.getByTestId("source-test").click();
		await expect(dialog.getByTestId("source-url")).toHaveAccessibleDescription(
			"Enter an address that starts with http:// or https://",
		);
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await page.getByTestId("settings-sub-alert-intake").click();
		await expect(
			page.getByRole("heading", { name: "Alert webhooks", level: 3 }),
		).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("webhook-url")).toContainText(
			"/api/webhooks/prometheus",
		);
	});
});
