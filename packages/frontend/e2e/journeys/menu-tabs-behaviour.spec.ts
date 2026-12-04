// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Menu and tabs rows on the design gallery (#1335). Tester 1 had not tagged
 * them (`pnpm registry brief menu tabs`). Both viewports run each row.
 */
import { expect, type Page, test } from "@playwright/test";
import { openGallery } from "../steps/gallery";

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
			name: "Pull alerts",
			exact: true,
		}),
	};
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
	for (const key of ["Tab", "Shift+Tab"] as const) {
		const { menu } = await openWith(page, "Enter");
		await page.keyboard.press(key);
		await expect(menu).toHaveCount(0);
		await expect(neighbours[key]).toBeFocused();
	}
	expect(
		await page.evaluate(() => (globalThis as { __ran?: string[] }).__ran),
	).toEqual([]);
}

async function shiftF10(page: Page) {
	await openGallery(page);
	const target = page.getByTestId("kit-context-target");
	await target.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	await target.focus();
	await page.keyboard.press("Shift+F10");
	const menu = page.getByRole("menu", { name: "Row actions", exact: true });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("menuitem")).toHaveText(ROW);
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
	const { checks, reviews, files } = await tabsOf(page);
	await expect(checks).toHaveAttribute("aria-selected", "true");
	await checks.focus();
	await expect(checks).toHaveAttribute("tabindex", "0");
	await expect(reviews).toHaveAttribute("tabindex", "-1");
	await expect(files).toHaveAttribute("tabindex", "-1");
	await page.keyboard.press("Tab");
	expect(
		await page.evaluate(() => {
			const el = document.activeElement;
			const list = document.querySelector(
				'[data-kit-state="tabs"] [role="tablist"]',
			);
			return list?.contains(el) ? "inside" : "outside";
		}),
	).toBe("outside");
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
	test("Shift+F10 on the row opens Row actions with Rename, Pin, Archive, Settle, at 1280×800 @behaviour:menu#shift-f10", async ({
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
	test("Shift+F10 on the row opens Row actions with Rename, Pin, Archive, Settle, at 390×844 with touch @behaviour:menu#shift-f10", async ({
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
