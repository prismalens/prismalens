// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";

/**
 * The shared shell (audit §4-5): the same workspace controls at the right of every
 * page's title row, a projectless thread's panel with Details alone, the sidebar's
 * own Full, icons and hidden steps, one-step Add project and New schedule, and
 * Triggers in the column Projects uses.
 */

// The suite's browser reaches the API through Vite, which the host check refuses (terminal-panel.spec.ts).
async function asHost(page: Page) {
	await page.route(
		(url) => url.pathname === "/api/terminal/availability",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ available: true }),
			}),
	);
}

async function setUp(page: Page, width = 1440) {
	await page.setViewportSize({ width, height: 900 });
	await hideQueryDevtools(page);
	await asHost(page);
}

async function projectlessThread(page: Page): Promise<string> {
	const res = await page.request.post("/api/threads", {
		data: { subject: { kind: "none" }, text: "Hi" },
	});
	expect(res.ok(), await res.text()).toBe(true);
	return ((await res.json()) as { investigationId: string }).investigationId;
}

/** The shell is prerendered, so a click before hydration does nothing: click until it takes. */
async function clickUntil(
	page: Page,
	testId: string,
	took: () => Promise<void>,
) {
	await expect(async () => {
		await page.getByTestId(testId).click({ timeout: 2_000 });
		await took();
	}).toPass({ timeout: 20_000 });
}

/** The palette, once the shell has hydrated and its search host listens. */
async function openPalette(page: Page) {
	await expect(async () => {
		await page.getByTestId("nav-search").click();
		await expect(page.locator("[cmdk-input]")).toBeVisible({ timeout: 2_000 });
	}).toPass({ timeout: 20_000 });
}

/**
 * Whether focus entered the terminal after `armFocusWatch`. The suite's host has no shell
 * to start (#931's journeys stop at the staged line), so the line it focuses can end.
 */
const armFocusWatch = (page: Page) =>
	page.evaluate(() => {
		const w = window as unknown as { __termFocus?: boolean };
		w.__termFocus = false;
		document.addEventListener(
			"focusin",
			(e) => {
				if ((e.target as Element).closest("[data-testid=panel-bottom]"))
					w.__termFocus = true;
			},
			true,
		);
	});
const focusInTerminal = (page: Page) =>
	page.evaluate(
		() => !!(window as unknown as { __termFocus?: boolean }).__termFocus,
	);

test.describe("the shared shell (audit §4-5)", () => {
	test("every page has one set of header controls in its title row, and its Terminal opens the terminal with the cursor in it", async ({
		page,
	}) => {
		await setUp(page);
		const thread = await projectlessThread(page);
		for (const path of [
			"/new",
			"/settings",
			"/automation",
			"/projects",
			`/threads/${thread}`,
		]) {
			await page.goto(path);
			const controls = page.getByTestId("header-controls");
			await expect(controls, path).toHaveCount(1, { timeout: 20_000 });
			await expect(
				page.locator("[data-title-row] [data-testid=header-controls]"),
				path,
			).toHaveCount(1);
			const terminal = page.getByTestId("header-terminal");
			await armFocusWatch(page);
			await terminal.click();
			await expect(
				page.getByTestId("panel-bottom").getByTestId("terminal-panel"),
				path,
			).toBeVisible();
			await expect(terminal).toHaveAttribute("aria-expanded", "true");
			await expect
				.poll(() => focusInTerminal(page), { message: path })
				.toBe(true);
			await page.keyboard.press("Control+Backquote");
			await expect(page.getByTestId("panel-bottom"), path).toHaveCount(0);
		}
		// The sidebar foot no longer repeats the terminal.
		await expect(page.getByTestId("nav-terminal")).toHaveCount(0);
	});

	test("a projectless thread's panel opens on Details alone; New tab says why Changes and Files cannot open", async ({
		page,
	}) => {
		await setUp(page);
		const thread = await projectlessThread(page);
		await page.goto(`/threads/${thread}`);
		// The pane menu moved into the panel; the header's last control opens Details.
		await expect(
			page.getByTestId("thread-page").locator("header [data-testid=pane-menu]"),
		).toHaveCount(0);
		const toggle = page.getByTestId("panel-toggle");
		await expect(toggle).toHaveAttribute("aria-label", "Open Details", {
			timeout: 20_000,
		});
		await toggle.click();
		const panel = page.getByTestId("thread-panel");
		await expect(panel.getByTestId("panel-body")).toHaveAttribute(
			"data-tab",
			"thread",
		);
		await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
			"Details",
		);
		await expect(panel.locator("[data-testid^=panel-tab-]")).toHaveCount(0);
		await panel.getByTestId("panel-new-tab").click();
		for (const id of ["changes", "files"]) {
			await expect(page.getByTestId(`new-tab-open-${id}`)).toBeDisabled();
			await expect(
				page
					.getByTestId(`new-tab-${id}`)
					.getByRole("button", { name: /About/ }),
			).toHaveCount(1);
		}
	});

	test("1440: the sidebar steps from full to icons to hidden and back from its own buttons, and keeps the choice across a reload", async ({
		page,
	}) => {
		await setUp(page);
		await page.goto("/settings");
		const html = page.locator("html");
		const sidebar = page.getByTestId("sidebar");
		await expect(sidebar).toBeVisible({ timeout: 20_000 });
		expect((await sidebar.boundingBox())?.width).toBe(320);

		await clickUntil(page, "sidebar-fold", () =>
			expect(html).toHaveAttribute("data-sidebar-folded", { timeout: 1_000 }),
		);
		expect((await sidebar.boundingBox())?.width).toBe(64);
		const expand = page.getByTestId("sidebar-expand");
		await expect(expand).toBeVisible();
		await expect(expand).toHaveAccessibleName("Expand the sidebar");

		await page.getByTestId("sidebar-rail-hide").click();
		await expect(html).toHaveAttribute("data-sidebar-hidden");
		await expect(sidebar).toHaveCount(0);
		await page.getByTestId("sidebar-show").click();
		// Show brings back the width it had: icons.
		await expect(html).toHaveAttribute("data-sidebar-folded");

		await page.reload();
		await expect(sidebar).toBeVisible({ timeout: 20_000 });
		await expect(html).toHaveAttribute("data-sidebar-folded");
		await clickUntil(page, "sidebar-expand", () =>
			expect(html).not.toHaveAttribute("data-sidebar-folded", {
				timeout: 1_000,
			}),
		);
		expect((await sidebar.boundingBox())?.width).toBe(320);
	});

	test("1024: the narrow-window rail offers Hide but not Expand, which only a folded choice undoes", async ({
		page,
	}) => {
		await setUp(page, 1024);
		await page.goto("/settings");
		await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
		await expect(page.getByTestId("sidebar-expand")).toBeHidden();
		await clickUntil(page, "sidebar-rail-hide", () =>
			expect(page.locator("html")).toHaveAttribute("data-sidebar-hidden", {
				timeout: 1_000,
			}),
		);
	});

	test("Add project opens the same form from the palette, the Projects door and /projects?add=1", async ({
		page,
	}) => {
		await setUp(page);
		const dialog = page.getByRole("dialog", { name: "Add project" });
		await page.goto("/settings");
		await openPalette(page);
		await page.getByTestId("thread-search-action-addProject").click();
		await expect(dialog).toBeVisible({ timeout: 20_000 });
		await page.keyboard.press("Escape");
		await expect(page).toHaveURL(/\/projects$/);

		await page.goto("/settings");
		await page.getByTestId("nav-projects").hover();
		await clickUntil(page, "door-add-project", () =>
			expect(dialog).toBeVisible({ timeout: 2_000 }),
		);

		await page.goto("/projects?add=1");
		await expect(dialog).toBeVisible({ timeout: 20_000 });
	});

	test("New schedule opens the schedule form from the palette, the Triggers door and /automation?new=1, and closing drops the link", async ({
		page,
	}) => {
		await setUp(page);
		const dialog = page.getByTestId("schedule-dialog");
		await page.goto("/settings");
		await openPalette(page);
		await page.getByTestId("thread-search-action-newSchedule").click();
		await expect(dialog).toBeVisible({ timeout: 20_000 });
		await expect(
			dialog.getByRole("heading", { name: "New schedule" }),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page).toHaveURL(/\/automation$/);

		await page.goto("/settings");
		await page.getByTestId("nav-automation").hover();
		await clickUntil(page, "door-new-schedule", () =>
			expect(dialog).toBeVisible({ timeout: 2_000 }),
		);

		await page.goto("/automation?new=1");
		await expect(dialog).toBeVisible({ timeout: 20_000 });
	});

	for (const width of [960, 1440])
		test(`${width}: Triggers starts its body where Projects does, in the reading column`, async ({
			page,
		}) => {
			await setUp(page, width);
			const columnLeft = () =>
				page.evaluate(() => {
					const el = document.querySelector<HTMLElement>(
						"[class*='max-w-(--reading-w)']",
					);
					const r = el?.getBoundingClientRect();
					return r
						? { left: Math.round(r.left), width: Math.round(r.width) }
						: null;
				});
			await page.goto("/projects");
			await expect(page.getByTestId("projects-page")).toBeVisible({
				timeout: 20_000,
			});
			const projects = await columnLeft();
			await page.goto("/automation");
			await expect(page.locator("#auto-schedules")).toBeVisible({
				timeout: 20_000,
			});
			const triggers = await columnLeft();
			expect(triggers).toEqual(projects);
			const section = await page
				.locator("section[aria-labelledby=auto-schedules]")
				.boundingBox();
			expect(Math.round(section?.x ?? -1)).toBe(triggers?.left);
		});
});
