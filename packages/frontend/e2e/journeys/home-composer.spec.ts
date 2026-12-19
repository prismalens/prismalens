// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:home

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

async function withoutProjects(page: Page) {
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

test.describe("Home on a new workspace", () => {
	test("Send starts a thread from the first line and opens it", async ({
		page,
		agents,
	}) => {
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
		await visit(page, "/new");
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

	test("Send stays off for an empty or blank box, and a start the server refuses keeps the draft and says so", async ({
		page,
		agents,
	}) => {
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
		// The box restores the stack's saved new:home draft after its read lands (#1154).
		await page.request.delete("/api/drafts/new%3Ahome");
		await visit(page, "/new?none=true");
		const box = page.getByTestId("composer-input");
		const send = page.getByTestId("composer-send");
		await box.fill("");
		await expect(send).toBeDisabled({ timeout: 15_000 });
		await box.fill("   ");
		await expect(send).toBeDisabled();

		await page.route("**/api/threads", async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			await route.fulfill({
				status: 500,
				contentType: "application/json",
				body: JSON.stringify({ message: "Internal server error" }),
			});
		});
		await box.fill("A start the server refuses");
		await expect(send).toBeEnabled();
		await box.press("Enter");
		await expect(page.getByTestId("composer-refusal")).toBeVisible({
			timeout: 15_000,
		});
		await expect(box).toHaveText("A start the server refuses");
		await expect(page).toHaveURL(/\/new\?none=true$/);
	});

	test("the subject picker offers no Add a service, and the Services page opens the service form with its code field", async ({
		page,
	}) => {
		await withoutProjects(page);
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
		await visit(page, "/settings");
		await page.getByTestId("nav-new").click();
		await expect(page).toHaveURL(/\/new$/);
		await expect(
			page.getByTestId("home").getByTestId("composer-input"),
		).toBeVisible();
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
		await visit(page, "/new?none=true");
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
