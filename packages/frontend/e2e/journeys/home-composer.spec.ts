// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:home

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/**
 * Home shows while the workspace has no incidents. The stack is shared with
 * seeded specs, so the empty counts are served here instead of resetting data.
 */
async function looksNew(page: Page, services: "keep" | "none") {
	await page.route("**/api/incidents/stats*", async (route) => {
		const res = await route.fetch();
		await route.fulfill({
			response: res,
			json: { ...(await res.json()), total: 0 },
		});
	});
	if (services === "none") {
		await page.route("**/api/services*", async (route) => {
			await route.fulfill({
				contentType: "application/json",
				json: { data: [], total: 0 },
			});
		});
		await page.route("**/api/repositories*", async (route) => {
			await route.fulfill({
				contentType: "application/json",
				json: { data: [], total: 0 },
			});
		});
	}
}

test.describe("Home on a new workspace", () => {
	test("Send starts a thread from the first line and opens it", async ({
		page,
		agents,
	}) => {
		await looksNew(page, "keep");
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
		await visit(page, "/incidents");
		const home = page.getByTestId("home");
		await expect(home).toBeVisible();
		await home
			.getByTestId("composer-input")
			.fill("Checkout returns 502 since noon\nMostly EU traffic");
		await home.getByTestId("composer-send").click();
		await expect(page).toHaveURL(/\/threads\/[^/]+$/);
		await expect(page.getByTestId("transcript")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("thread-title")).toContainText(
			"Checkout returns 502 since noon",
		);
		// A chat is not an incident: no severity, firing or Resolve button (#1020 D10).
		await expect(page.getByTestId("header-severity")).toHaveCount(0);
		await expect(page.getByTestId("header-firing")).toHaveCount(0);
		await expect(page.getByTestId("header-resolve")).toHaveCount(0);
		await expect(page).not.toHaveTitle(/INC-/);
	});

	test("the subject picker offers no Add a service, and the Services page opens the service form with its code field", async ({
		page,
	}) => {
		await looksNew(page, "none");
		await visit(page, "/new");
		await page.getByTestId("composer-subject").click();
		await expect(
			page.getByRole("option", { name: "Add project" }),
		).toBeVisible();
		await expect(
			page.getByRole("option", { name: "Add a service" }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");

		// With no project the Projects page offers no Services link, so Services opens by address.
		await visit(page, "/settings?tab=projects", "projects-page");
		await expect(page.getByTestId("projects-services")).toHaveCount(0);
		await visit(page, "/services");
		await page.getByTestId("add-service").click();
		const dialog = page.getByTestId("service-form-dialog");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("service-repository-input")).toBeVisible();
	});

	test("New in the sidebar opens the same box on a busy workspace", async ({
		page,
	}) => {
		await visit(page, "/incidents");
		await page.getByTestId("nav-new").click();
		await expect(page).toHaveURL(/\/new$/);
		await expect(
			page.getByTestId("home").getByTestId("composer-input"),
		).toBeVisible();
	});

	test("Severity Picker in /new?incident=true supports keyboard open, ArrowDown, Enter commit, Tab/Shift+Tab dismissal, and Escape", async ({
		page,
	}) => {
		await visit(page, "/new?incident=true&none=true");
		const trigger = page.getByTestId("composer-severity");
		await expect(trigger).toBeVisible({ timeout: 15_000 });
		await expect(trigger).toContainText("High");

		await trigger.focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("dialog", { name: "Severity" });
		await expect(dialog).toBeVisible();

		// Current option is clearly indicated on open.
		const highOption = dialog.getByTestId("severity-high");
		await expect(highOption).toHaveAttribute("data-on", "true");
		await expect(highOption.getByLabel("Current")).toBeVisible();

		// ArrowDown works immediately on open and Enter commits the highlighted option.
		await expect(dialog.getByTestId("severity-critical")).toHaveAttribute(
			"data-selected",
			"true",
		);
		await page.keyboard.press("ArrowDown");
		await expect(highOption).toHaveAttribute("data-selected", "true");
		await page.keyboard.press("ArrowDown");
		await expect(dialog.getByTestId("severity-medium")).toHaveAttribute(
			"data-selected",
			"true",
		);
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(trigger).toContainText("Medium");
		await expect(page).toHaveURL(/severity=medium/);

		// Re-open (already loaded): Tab dismisses and moves focus forward to composer input.
		await trigger.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Tab");
		await expect(dialog).toHaveCount(0);
		await expect(page.getByTestId("composer-input")).toBeFocused();
		await expect(trigger).toContainText("Medium");

		// Shift+Tab dismisses and moves focus backward to the Incident toggle.
		await trigger.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Shift+Tab");
		await expect(dialog).toHaveCount(0);
		await expect(page.getByTestId("composer-incident")).toBeFocused();
		await expect(trigger).toContainText("Medium");
		await expect(page).toHaveURL(/severity=medium/);

		// Escape dismisses without changing the value and returns focus to the trigger.
		await trigger.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(trigger).toContainText("Medium");
		await expect(trigger).toBeFocused();
	});

	test("Agent/model picker opens on search and supports rail-to-search keyboard navigation", async ({
		page,
		agents,
	}) => {
		agents.install(["opencode", "claude-agent-acp"], "opencode");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "opencode" },
		});
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await visit(page, "/new?incident=true&none=true");
		const trigger = page.getByTestId("agent-picker");
		await expect(trigger).toBeVisible({ timeout: 15_000 });

		await trigger.click();
		const search = page.getByTestId("picker-search");
		await expect(search).toBeFocused();

		// Left from empty search moves to the active rail tab; Right returns to search.
		await page.keyboard.press("ArrowLeft");
		const activeTab = page
			.getByTestId("picker-rail")
			.locator('[role="tab"][aria-selected="true"]');
		await expect(activeTab).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(search).toBeFocused();

		await page.keyboard.press("Escape");
		await expect(page.getByTestId("agent-picker-list")).toHaveCount(0);
		await expect(trigger).toBeFocused();

		// Tab dismisses and moves focus forward to the next footer control (Permission, since this agent offers no effort level).
		await trigger.click();
		await expect(search).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.getByTestId("agent-picker-list")).toHaveCount(0);
		await expect(page.getByTestId("effort-chip")).toHaveCount(0);
		await expect(page.getByTestId("access-chip")).toBeFocused();

		// Shift+Tab dismisses and moves focus backward to Attach a file.
		await trigger.click();
		await expect(search).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await expect(page.getByTestId("agent-picker-list")).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Attach a file" }),
		).toBeFocused();

		// From anywhere inside: Tab from a rail tile leaves the same way, and the
		// chip still names the model it had (a row's star: settings-harness.spec.ts).
		const label = await trigger.getAttribute("aria-label");
		await trigger.click();
		await page.keyboard.press("ArrowLeft");
		await expect(activeTab).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Tab");
		await expect(page.getByTestId("agent-picker-list")).toHaveCount(0);
		await expect(page.getByTestId("effort-chip")).toHaveCount(0);
		await expect(page.getByTestId("access-chip")).toBeFocused();
		await expect(trigger).toHaveAttribute("aria-label", label ?? "");
	});
});
