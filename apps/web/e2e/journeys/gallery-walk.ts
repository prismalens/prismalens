// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Hovers until the hint opens: the pointer comes in from outside in steps, as a person's does,
 * and again when the hint's first wait was cut short.
 */
async function hoverForHint(page: Page, target: Locator, name: string) {
	await expect(async () => {
		const box = await target.boundingBox();
		if (!box) throw new Error(`no box to hover for the hint "${name}"`);
		const y = box.y + box.height / 2;
		await page.mouse.move(box.x - 40, y);
		await page.mouse.move(box.x + 12, y, { steps: 8 });
		await page.getByRole("tooltip", { name }).waitFor({ timeout: 2_000 });
	}).toPass({ timeout: 15_000 });
}

/** The `data-kit-state` boxes the walk opens something in. */
export const WALK_STAGES = [
	"menu-open",
	"menu-context",
	"popover-card",
	"picker-model",
	"picker-effort",
	"picker-mode",
	"picker-row",
	"details-docked",
	"details-narrow",
	"tool-line-open",
	"tabs",
	"rail",
	"text-fit",
];

/**
 * The kit gallery's open states, by the interaction a user makes: `at` runs while each is
 * open, with its key and the `data-kit-state` box it shows in (none when a popover leaves
 * the box). The design matrix shoots them; the text guard measures them.
 */
export async function walkOpenStates(
	page: Page,
	at: (key: string, id?: string) => Promise<void>,
	{
		wide,
		hints = false,
		menuOnly = false,
		say = (t) => t,
	}: {
		wide: boolean;
		/** Opt-in: hover hints open unreliably under Playwright (y2-f1 plan, F1 item "hover hints"). */
		hints?: boolean;
		/** Stops once the first menu is closed, for a test that reads nothing else. */
		menuOnly?: boolean;
		/** The words as drawn: stress mode passes `pseudo`. */
		say?: (text: string) => string;
	},
) {
	const stage = (id: string) => page.locator(`[data-kit-state="${id}"]`);
	const opened = async (id: string, testId: string, key: string) => {
		await stage(id).scrollIntoViewIfNeeded();
		// Other stages hold their own menus, so the trigger is the one in this stage.
		await stage(id).getByTestId(testId).click();
		await at(key, id);
	};
	await opened("menu-open", "kit-menu-trigger", "menu-open");
	await page.keyboard.press("Escape");
	if (menuOnly) return;
	await stage("menu-context").scrollIntoViewIfNeeded();
	await page.getByTestId("kit-context-target").click({ button: "right" });
	await at("menu-context-open", "menu-context");
	await page.keyboard.press("Escape");
	await opened("popover-card", "kit-popover-trigger", "popover-card-open");
	await page.keyboard.press("Escape");
	for (const p of ["model", "effort", "mode"]) {
		await opened(`picker-${p}`, `kit-picker-${p}`, `picker-${p}-open`);
		if (p === "model") {
			await page.keyboard.type("son");
			await at("picker-model-search", "picker-model");
		}
		await page.keyboard.press("Escape");
	}
	await stage("picker-row").scrollIntoViewIfNeeded();
	if (hints) {
		await hoverForHint(
			page,
			page.getByTestId("kit-picker-locked"),
			say("Set when the run started"),
		);
		await at("picker-locked-hint", "picker-row");
	}
	// A narrow window draws the docked demo as a button, so only a wide one hovers the card.
	if (wide) {
		await stage("details-docked").scrollIntoViewIfNeeded();
		await stage("details-docked").getByTestId("details-card").hover();
		await at("details-docked-hover", "details-docked");
	}
	await stage("details-narrow").scrollIntoViewIfNeeded();
	await stage("details-narrow").getByTestId("details-button").click();
	await at("details-narrow-open", "details-narrow");
	await at("details-narrow-open-view");
	await page.keyboard.press("Escape");
	await stage("tool-line-open").scrollIntoViewIfNeeded();
	await stage("tool-line-open").locator("pre").hover();
	await at("tool-line-open-hover", "tool-line-open");
	// A clicked tab shows only its word and underline; keyboard focus outlines the label.
	await stage("tabs").scrollIntoViewIfNeeded();
	await stage("tabs")
		.getByRole("tab", { name: say("Reviews") })
		.click();
	await at("tabs-clicked", "tabs");
	await page.keyboard.press("ArrowRight");
	await at("tabs-keyboard", "tabs");
	await stage("rail").scrollIntoViewIfNeeded();
	await page.keyboard.press("Shift");
	await stage("rail").getByTestId("rail").focus();
	await page.keyboard.press("ArrowDown");
	await at("rail-focus", "rail");
	await stage("text-fit").scrollIntoViewIfNeeded();
	if (hints) {
		await hoverForHint(
			page,
			stage("text-fit").getByTestId("text-fit-cut"),
			say("checkout-service-reconciliation-weekly-report"),
		);
		await at("text-fit-hint", "text-fit");
	}
}
