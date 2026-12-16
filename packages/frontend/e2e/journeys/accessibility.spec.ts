// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools, setTheme } from "./live-stream-fixtures";

/** The demo storm incident PRISMALENS_SEED_DEMO seeds on every stack. */
const DEMO_INCIDENT = "/incidents/b0111111-1111-4111-8111-111111111111";
/** Demo incident #3 has alerts but no investigation runs, rendering the overview page. */
const DEMO_INCIDENT_NO_RUN = "/incidents/b0333333-3333-4333-8333-333333333333";

/**
 * Known and not yet fixed, so a new violation still fails: a model row is a
 * role="option" holding its star button (a listbox redesign, not a small fix).
 */
const KNOWN: Record<string, string[]> = {
	picker: ["nested-interactive", "aria-required-children"],
};

/** Serious and critical axe violations on the page as it stands, one line each. */
async function blocking(page: Page, screen: string): Promise<string[]> {
	const { violations } = await new AxeBuilder({ page })
		.exclude(".tsqd-parent-container")
		.disableRules(KNOWN[screen] ?? [])
		.analyze();
	return violations
		.filter((v) => v.impact === "serious" || v.impact === "critical")
		.map(
			(v) =>
				`${v.impact} ${v.id}: ${v.help} (${v.nodes
					.slice(0, 3)
					.map((n) => n.target.join(" "))
					.join(" | ")})`,
		);
}

/** An opening popover fades in; mid-fade, axe reads blended colours as low contrast. */
async function settled(l: Locator) {
	await expect
		.poll(() =>
			l.evaluate((el) =>
				el
					.getAnimations({ subtree: true })
					.every((a) => a.playState !== "running"),
			),
		)
		.toBe(true);
}

test.describe("Accessibility at 1440, dark", () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test.beforeEach(async ({ page }) => {
		await hideQueryDevtools(page);
		await page.goto("/new");
		await setTheme(page, "dark");
	});

	test("the inbox and conversation have no serious or critical axe violations", async ({
		page,
	}) => {
		test.slow();
		const found: Record<string, string[]> = {};

		await page.goto("/incidents");
		await expect(page.getByTestId("inbox")).toBeVisible({
			timeout: 15_000,
		});
		found.inbox = await blocking(page, "inbox");

		// The box and its chips live on Conversation (#673); a draft shows all three.
		await page.goto(`${DEMO_INCIDENT}/conversation?thread=new`);
		await expect(page.getByTestId("docked-composer")).toBeVisible({
			timeout: 15_000,
		});
		found.conversation = await blocking(page, "conversation");
		expect(found).toEqual({ inbox: [], conversation: [] });
	});

	test("Home, the picker, an ordinary thread and Settings have no serious or critical axe violations", async ({
		page,
		agents,
	}) => {
		test.slow();
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
		await page.goto("/new?none=true");
		const home = page.getByTestId("home");
		await expect(home.getByTestId("composer-input")).toBeVisible();
		const found: Record<string, string[]> = {};
		found.home = await blocking(page, "home");

		await page.getByTestId("agent-picker").click();
		const picker = page.getByTestId("agent-picker-list");
		await expect(picker).toBeVisible();
		await settled(picker);
		found.picker = await blocking(page, "picker");
		await page.keyboard.press("Escape");
		await expect(picker).toBeHidden();

		await home.getByTestId("composer-input").fill("Check the checkout queue");
		await home.getByTestId("composer-send").click();
		await expect(page).toHaveURL(/\/threads\/[^/]+$/);
		await expect(page.getByTestId("transcript-scroller")).toBeVisible();
		await expect(page.getByTestId("composer-input")).toBeVisible();
		found.thread = await blocking(page, "thread");

		await page.goto("/settings");
		await expect(page.getByTestId("settings-frame")).toBeVisible({
			timeout: 15_000,
		});
		found.settings = await blocking(page, "settings");

		expect(found).toEqual({
			home: [],
			thread: [],
			picker: [],
			settings: [],
		});
	});

	test("an incident record has no serious or critical axe violations", async ({
		page,
	}) => {
		await page.goto(DEMO_INCIDENT_NO_RUN);
		await expect(page.getByTestId("incident-overview")).toBeVisible({
			timeout: 15_000,
		});
		const found = await blocking(page, "record");
		expect(found).toEqual([]);
	});
});
