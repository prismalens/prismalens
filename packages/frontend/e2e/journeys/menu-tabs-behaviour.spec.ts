// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

/**
 * Menu and tabs rows on the design gallery (#1335). Both viewports run each row.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { openGallery } from "../steps/gallery";
import { visit } from "../steps/product";

const HEADER = ["Rename", "Settle", "Archive"];
const ROW = ["Rename", "Pin", "Archive", "Settle"];

async function menuTrigger(page: Page) {
	const trigger = page
		.locator('[data-kit-state="menu-open"]')
		.getByTestId("kit-menu-trigger");
	await trigger.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	return trigger;
}

async function openMenu(page: Page, key: "Enter" | " " | "ArrowDown") {
	const trigger = await menuTrigger(page);
	await trigger.focus();
	await page.keyboard.press(key);
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	// The shell keeps its own Thread actions menu open. The trigger's
	// aria-controls is the gallery menu this key opened.
	const id = await trigger.getAttribute("aria-controls");
	const menu = page.locator(`[id="${id}"]`);
	await expect(menu).toBeVisible();
	await expect(menu).toHaveAttribute("aria-label", "Thread actions");
	await expect(menu.getByRole("menuitem")).toHaveText(HEADER);
	return { trigger, menu };
}

/** APG menu button: Enter, Space and Down open the menu and focus the first item. */
async function openWith(page: Page, key: "Enter" | " " | "ArrowDown") {
	const opened = await openMenu(page, key);
	await expect(opened.menu.getByTestId("menu-rename")).toBeFocused();
	return opened;
}

async function enterOpens(page: Page) {
	await openGallery(page);
	await openWith(page, "Enter");
}

async function spaceOpens(page: Page) {
	await openGallery(page);
	await openWith(page, " ");
}

async function downOpens(page: Page) {
	await openGallery(page);
	await openWith(page, "ArrowDown");
}

async function arrowsMove(page: Page) {
	await openGallery(page);
	const { menu } = await openMenu(page, "Enter");
	const rename = menu.getByRole("menuitem", { name: "Rename", exact: true });
	await rename.focus();
	await expect(rename).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(
		menu.getByRole("menuitem", { name: "Settle", exact: true }),
	).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(
		menu.getByRole("menuitem", { name: "Archive", exact: true }),
	).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(
		menu.getByRole("menuitem", { name: "Settle", exact: true }),
	).toBeFocused();
}

async function escapeReturns(page: Page) {
	await openGallery(page);
	const { trigger, menu } = await openMenu(page, "Enter");
	await menu.getByTestId("menu-rename").focus();
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await expect(trigger).toBeFocused();
}

/** APG menu button: Tab and Shift+Tab close the menu and move on from its trigger. */
async function tabCloses(page: Page) {
	await openGallery(page);
	// The gallery's tab stops on each side of the trigger, in document order.
	const neighbours = {
		Tab: page.getByTestId("kit-context-target"),
		"Shift+Tab": page.getByRole("button", {
			name: "Review changes",
			exact: true,
		}),
	};
	await recordRuns(page);
	for (const key of ["Tab", "Shift+Tab"] as const) {
		const { menu } = await openWith(page, "Enter");
		await page.keyboard.press(key);
		await expect(menu).toHaveCount(0);
		await expect(neighbours[key]).toBeFocused();
	}
	expect(await ran(page)).toEqual([]);
}

/** Records every menu item that is clicked, which is how a menu runs one. */
async function recordRuns(page: Page) {
	await page.evaluate(() => {
		const seen = globalThis as { __ran?: string[] };
		seen.__ran = [];
		document.addEventListener(
			"click",
			(e) => {
				const item = (e.target as Element).closest("[role='menuitem']");
				if (item) seen.__ran?.push(item.textContent ?? "");
			},
			true,
		);
	});
}

function ran(page: Page) {
	return page.evaluate(() => (globalThis as { __ran?: string[] }).__ran);
}

async function rowTarget(page: Page) {
	const target = page.getByTestId("kit-context-target");
	await target.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	await target.focus();
	await expect(target).toBeFocused();
	return target;
}

async function openRowMenu(page: Page, key: "Shift+F10" | "ContextMenu") {
	await page.keyboard.press(key);
	const menu = page.getByRole("menu", { name: "Row actions", exact: true });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("menuitem")).toHaveText(ROW);
	return menu;
}

async function shiftF10(page: Page) {
	await openGallery(page);
	for (const key of ["Shift+F10", "ContextMenu"] as const) {
		await rowTarget(page);
		const menu = await openRowMenu(page, key);
		await expect(menu.getByTestId("menu-rename")).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
	}
}

/** A context menu is no Tab trap: it closes and the browser moves on from the row. */
async function rowTabCloses(page: Page, key: "Tab" | "Shift+Tab") {
	await openGallery(page);
	const stop = {
		Tab: page.getByTestId("sample.row-more"),
		"Shift+Tab": page
			.locator('[data-kit-state="menu-open"]')
			.getByTestId("kit-menu-trigger"),
	}[key];
	await recordRuns(page);
	await rowTarget(page);
	const menu = await openRowMenu(page, "Shift+F10");
	const rename = menu.getByTestId("menu-rename");
	await rename.focus();
	await expect(rename).toBeFocused();
	await page.keyboard.press(key);
	await expect(menu).toHaveCount(0);
	await expect(stop).toBeFocused();
	expect(await ran(page)).toEqual([]);
}

const SCHEDULES = ["alpha-check", "bravo-check", "charlie-check"];

/** The real schedules list over three served rows, so each stop around bravo-check is known. */
async function scheduleRowMenu(page: Page) {
	await page.route(/\/api\/schedules(\?.*)?$/, async (route) => {
		await route.fulfill({
			json: {
				schedules: SCHEDULES.map((name, i) => ({
					id: `00000000-0000-4000-8000-00000000000${i}`,
					name,
					subject: "none",
					serviceId: null,
					serviceName: "",
					repositoryId: null,
					repositoryName: null,
					runbook: null,
					brief: "Check the checkout",
					recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
					harness: "opencode",
					model: null,
					effort: null,
					missedPolicy: "run_once",
					catchUpMinutes: 60,
					report: false,
					whenAsks: "wait",
					alwaysAllow: [],
					description: "Every weekday at 09:00",
					shape: "fixed",
					enabled: true,
					pausedReason: null,
					nextRunAt: "2026-09-21T09:00:00.000Z",
					lastTick: null,
					liveRunId: null,
					revision: 1,
					createdAt: "2026-09-19T00:00:00.000Z",
					updatedAt: "2026-09-19T00:00:00.000Z",
				})),
				builtIns: [],
				canEdit: true,
				hostName: "localhost",
			},
		});
	});
	await visit(page, "/settings?tab=triggers");
	const link = page.getByRole("link", { name: "bravo-check", exact: true });
	await expect(link).toBeVisible();
	await recordRuns(page);
	await link.focus();
	await expect(link).toBeFocused();
	await page.keyboard.press("Shift+F10");
	const menu = page.getByRole("menu", {
		name: "bravo-check actions",
		exact: true,
	});
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("menuitem")).toHaveText([
		"Open",
		"Run now",
		"Pause",
		"Copy link",
	]);
	return menu;
}

async function scheduleFirstItem(page: Page) {
	const menu = await scheduleRowMenu(page);
	await expect(
		menu.getByRole("menuitem", { name: "Open", exact: true }),
	).toBeFocused();
}

/** `touch` shows every card's actions button, so it is the stop before bravo-check. */
async function scheduleTabCloses(
	page: Page,
	key: "Tab" | "Shift+Tab",
	touch = false,
) {
	const menu = await scheduleRowMenu(page);
	const stop = {
		Tab: page.getByRole("button", { name: "bravo-check actions", exact: true }),
		"Shift+Tab": touch
			? page.getByRole("button", { name: "alpha-check actions", exact: true })
			: page.getByRole("link", { name: "alpha-check", exact: true }),
	}[key];
	const open = menu.getByRole("menuitem", { name: "Open", exact: true });
	await open.focus();
	await expect(open).toBeFocused();
	await page.keyboard.press(key);
	await expect(menu).toHaveCount(0);
	await expect(stop).toBeFocused();
	await expect(page).toHaveURL(/\/settings\?tab=triggers$/);
	expect(await ran(page)).toEqual([]);
}

async function tabsOf(page: Page) {
	const stage = page.locator('[data-kit-state="tabs"]');
	await stage.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	const list = stage.getByRole("tablist", {
		name: "Pull request",
		exact: true,
	});
	return {
		stage,
		list,
		checks: list.getByRole("tab", { name: "Checks 2", exact: true }),
		reviews: list.getByRole("tab", { name: "Reviews 1", exact: true }),
		files: list.getByRole("tab", { name: "Files 12", exact: true }),
	};
}

async function oneTabStop(page: Page) {
	await openGallery(page);
	const { stage, list, checks, reviews, files } = await tabsOf(page);
	await expect(list.getByRole("tab")).toHaveCount(3);
	await expect(checks).toHaveAttribute("aria-selected", "true");
	await checks.focus();
	await expect(checks).toHaveAttribute("tabindex", "0");
	await expect(reviews).toHaveAttribute("tabindex", "-1");
	await expect(files).toHaveAttribute("tabindex", "-1");
	await page.keyboard.press("Tab");
	await expect(stage.getByRole("tabpanel")).toBeFocused();
}

async function arrowNext(page: Page) {
	await openGallery(page);
	const { stage, checks, reviews } = await tabsOf(page);
	await checks.focus();
	await page.keyboard.press("ArrowRight");
	await expect(reviews).toBeFocused();
	await expect(reviews).toHaveAttribute("aria-selected", "true");
	await expect(checks).toHaveAttribute("aria-selected", "false");
	await expect(
		stage.getByText("packages/api/src/orders/query.ts:31", { exact: true }),
	).toBeVisible();
	await expect(
		stage.getByText("unit tests, e2e", { exact: true }),
	).toBeHidden();
}

async function arrowPrev(page: Page) {
	await openGallery(page);
	const { checks, reviews } = await tabsOf(page);
	await checks.focus();
	await page.keyboard.press("ArrowRight");
	await expect(reviews).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(checks).toBeFocused();
	await expect(checks).toHaveAttribute("aria-selected", "true");
	await expect(reviews).toHaveAttribute("aria-selected", "false");
}

async function wrap(page: Page) {
	await openGallery(page);
	const { checks, files } = await tabsOf(page);
	await checks.focus();
	await page.keyboard.press("ArrowLeft");
	await expect(files).toBeFocused();
	await expect(files).toHaveAttribute("aria-selected", "true");
	await expect(checks).toHaveAttribute("aria-selected", "false");
	await page.keyboard.press("ArrowRight");
	await expect(checks).toBeFocused();
	await expect(checks).toHaveAttribute("aria-selected", "true");
}

async function home(page: Page) {
	await openGallery(page);
	const { checks, files } = await tabsOf(page);
	await checks.focus();
	await page.keyboard.press("End");
	await expect(files).toBeFocused();
	await page.keyboard.press("Home");
	await expect(checks).toBeFocused();
	await expect(checks).toHaveAttribute("aria-selected", "true");
	await expect(files).toHaveAttribute("aria-selected", "false");
}

async function end(page: Page) {
	await openGallery(page);
	const { checks, files } = await tabsOf(page);
	await checks.focus();
	await page.keyboard.press("End");
	await expect(files).toBeFocused();
	await expect(files).toHaveAttribute("aria-selected", "true");
	await expect(checks).toHaveAttribute("aria-selected", "false");
}

function at1280() {
	test("Tab from Rename in Row actions closes it, runs nothing, and focuses Tool actions, the stop after the row, at 1280×800 @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await rowTabCloses(page, "Tab");
	});
	test("Shift+Tab from Rename in Row actions closes it, runs nothing, and focuses Thread actions, the stop before the row, at 1280×800 @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await rowTabCloses(page, "Shift+Tab");
	});
	test("Tab from Open in the bravo-check schedule row menu closes it, runs nothing, stays on Triggers, and focuses the bravo-check actions button, at 1280×800 @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await scheduleTabCloses(page, "Tab");
	});
	test("Shift+Tab from Open in the bravo-check schedule row menu closes it, runs nothing, stays on Triggers, and focuses the alpha-check link, at 1280×800 @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await scheduleTabCloses(page, "Shift+Tab");
	});
	test("Shift+F10 on the bravo-check schedule row opens Open, Run now, Pause, Copy link and focuses Open, at 1280×800 @behaviour:menu#shift-f10", async ({
		page,
	}) => {
		await scheduleFirstItem(page);
	});
	test("Enter on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 1280×800 @behaviour:menu#enter-opens", async ({
		page,
	}) => {
		await enterOpens(page);
	});
	test("Space on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 1280×800 @behaviour:menu#space-opens", async ({
		page,
	}) => {
		await spaceOpens(page);
	});
	test("ArrowDown on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 1280×800 @behaviour:menu#down-opens", async ({
		page,
	}) => {
		await downOpens(page);
	});
	test("ArrowDown moves Rename to Settle to Archive, and ArrowUp returns to Settle, at 1280×800 @behaviour:menu#arrows-move", async ({
		page,
	}) => {
		await arrowsMove(page);
	});
	test("Escape closes Thread actions and returns focus to the trigger, at 1280×800 @behaviour:menu#escape-returns", async ({
		page,
	}) => {
		await escapeReturns(page);
	});
	test("Tab and Shift+Tab from Rename close Thread actions, run nothing, and focus the stop after and before the trigger, at 1280×800 @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await tabCloses(page);
	});
	test("Shift+F10 and the ContextMenu key on the row each open Row actions with Rename, Pin, Archive, Settle and focus Rename, at 1280×800 @behaviour:menu#shift-f10", async ({
		page,
	}) => {
		await shiftF10(page);
	});
	test("Pull request tabs keep one tab stop: Checks 2 is tabindex 0, Reviews 1 and Files 12 are -1, and Tab leaves the tablist, at 1280×800 @behaviour:tabs#one-tab-stop", async ({
		page,
	}) => {
		await oneTabStop(page);
	});
	test("ArrowRight from Checks 2 selects Reviews 1 and shows its panel, at 1280×800 @behaviour:tabs#arrow-next", async ({
		page,
	}) => {
		await arrowNext(page);
	});
	test("ArrowLeft from Reviews 1 selects Checks 2, at 1280×800 @behaviour:tabs#arrow-prev", async ({
		page,
	}) => {
		await arrowPrev(page);
	});
	test("ArrowLeft from Checks 2 wraps to Files 12, and ArrowRight wraps back to Checks 2, at 1280×800 @behaviour:tabs#wrap", async ({
		page,
	}) => {
		await wrap(page);
	});
	test("Home from Files 12 selects Checks 2, at 1280×800 @behaviour:tabs#home", async ({
		page,
	}) => {
		await home(page);
	});
	test("End from Checks 2 selects Files 12, at 1280×800 @behaviour:tabs#end", async ({
		page,
	}) => {
		await end(page);
	});
}

function at390() {
	test("Tab from Rename in Row actions closes it, runs nothing, and focuses Tool actions, the stop after the row, at 390×844 with touch @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await rowTabCloses(page, "Tab");
	});
	test("Shift+Tab from Rename in Row actions closes it, runs nothing, and focuses Thread actions, the stop before the row, at 390×844 with touch @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await rowTabCloses(page, "Shift+Tab");
	});
	test("Tab from Open in the bravo-check schedule row menu closes it, runs nothing, stays on Triggers, and focuses the bravo-check actions button, at 390×844 with touch @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await scheduleTabCloses(page, "Tab");
	});
	test("Shift+Tab from Open in the bravo-check schedule row menu closes it, runs nothing, stays on Triggers, and focuses the alpha-check actions button, at 390×844 with touch @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await scheduleTabCloses(page, "Shift+Tab", true);
	});
	test("Shift+F10 on the bravo-check schedule row opens Open, Run now, Pause, Copy link and focuses Open, at 390×844 with touch @behaviour:menu#shift-f10", async ({
		page,
	}) => {
		await scheduleFirstItem(page);
	});
	test("Enter on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 390×844 with touch @behaviour:menu#enter-opens", async ({
		page,
	}) => {
		await enterOpens(page);
	});
	test("Space on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 390×844 with touch @behaviour:menu#space-opens", async ({
		page,
	}) => {
		await spaceOpens(page);
	});
	test("ArrowDown on Thread actions opens the menu, focuses Rename, and lists Rename, Settle, Archive, at 390×844 with touch @behaviour:menu#down-opens", async ({
		page,
	}) => {
		await downOpens(page);
	});
	test("ArrowDown moves Rename to Settle to Archive, and ArrowUp returns to Settle, at 390×844 with touch @behaviour:menu#arrows-move", async ({
		page,
	}) => {
		await arrowsMove(page);
	});
	test("Escape closes Thread actions and returns focus to the trigger, at 390×844 with touch @behaviour:menu#escape-returns", async ({
		page,
	}) => {
		await escapeReturns(page);
	});
	test("Tab and Shift+Tab from Rename close Thread actions, run nothing, and focus the stop after and before the trigger, at 390×844 with touch @behaviour:menu#tab-closes", async ({
		page,
	}) => {
		await tabCloses(page);
	});
	test("Shift+F10 and the ContextMenu key on the row each open Row actions with Rename, Pin, Archive, Settle and focus Rename, at 390×844 with touch @behaviour:menu#shift-f10", async ({
		page,
	}) => {
		await shiftF10(page);
	});
	test("Pull request tabs keep one tab stop: Checks 2 is tabindex 0, Reviews 1 and Files 12 are -1, and Tab leaves the tablist, at 390×844 with touch @behaviour:tabs#one-tab-stop", async ({
		page,
	}) => {
		await oneTabStop(page);
	});
	test("ArrowRight from Checks 2 selects Reviews 1 and shows its panel, at 390×844 with touch @behaviour:tabs#arrow-next", async ({
		page,
	}) => {
		await arrowNext(page);
	});
	test("ArrowLeft from Reviews 1 selects Checks 2, at 390×844 with touch @behaviour:tabs#arrow-prev", async ({
		page,
	}) => {
		await arrowPrev(page);
	});
	test("ArrowLeft from Checks 2 wraps to Files 12, and ArrowRight wraps back to Checks 2, at 390×844 with touch @behaviour:tabs#wrap", async ({
		page,
	}) => {
		await wrap(page);
	});
	test("Home from Files 12 selects Checks 2, at 390×844 with touch @behaviour:tabs#home", async ({
		page,
	}) => {
		await home(page);
	});
	test("End from Checks 2 selects Files 12, at 390×844 with touch @behaviour:tabs#end", async ({
		page,
	}) => {
		await end(page);
	});
}

test.describe("1280×800", () => {
	test.use({ viewport: { width: 1280, height: 800 } });
	at1280();
});

test.describe("390×844", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
	at390();
});
