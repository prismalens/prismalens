// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

/**
 * A kit trigger draws before its code arrives and is swapped for the real one
 * when it does. A focused trigger keeps focus across that swap (#1335). Each
 * test holds the chunk, focuses the placeholder, then lets the chunk through.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { openGallery } from "../steps/gallery";
import { visit } from "../steps/product";
import { seedLongThread } from "./long-thread-fixtures";

/** Holds one lazy chunk (dev module or built asset) until `release`. */
async function hold(
	page: Page,
	chunk: "PopoverImpl" | "MenuImpl" | "SurfaceMenus",
) {
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const seen: string[] = [];
	await page.route(
		new RegExp(
			`/(src/components/kit/${chunk}\\.tsx|assets/${chunk}-[^/]+\\.js)(\\?.*)?$`,
		),
		async (route) => {
			seen.push(route.request().url());
			await gate;
			await route.continue();
		},
	);
	return { seen, release: () => release() };
}

/** Focuses the placeholder, releases the chunk, and expects the real trigger to hold focus. */
async function keepsFocus(
	trigger: Locator,
	held: Awaited<ReturnType<typeof hold>>,
	haspopup: "menu" | "dialog",
) {
	await expect.poll(() => held.seen.length).toBe(1);
	await expect(trigger).toBeVisible();
	await trigger.focus();
	await expect(trigger).toBeFocused();
	// Still the placeholder: Radix has not named its popup yet.
	expect(await trigger.getAttribute("aria-haspopup")).toBe(null);
	held.release();
	await expect(trigger).toHaveAttribute("aria-haspopup", haspopup);
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await expect(trigger).toBeFocused();
}

async function focused(page: Page, attr: "data-testid" | "aria-label") {
	return page.evaluate(
		(name) => document.activeElement?.getAttribute(name) ?? null,
		attr,
	);
}

async function picker(page: Page) {
	const held = await hold(page, "PopoverImpl");
	await openGallery(page);
	const trigger = page
		.locator('[data-kit-state="picker-model"]')
		.getByTestId("kit-picker-model");
	await keepsFocus(trigger, held, "dialog");
	expect(await focused(page, "data-testid")).toBe("kit-picker-model");
}

// Not on the gallery: its forced-open menus share MenuImpl and take focus as they mount.
async function kitMenu(page: Page) {
	const name = `Handoff ${Date.now()}`;
	const made = await page.request.post("/api/schedules", {
		data: {
			name,
			serviceId: null,
			runbook: null,
			brief: "Check the checkout",
			recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
			harness: "opencode",
			model: null,
			effort: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		},
	});
	expect(made.ok(), await made.text()).toBe(true);
	const { id } = (await made.json()) as { id: string };
	try {
		const held = await hold(page, "MenuImpl");
		await visit(page, "/settings?tab=triggers");
		const card = page.getByTestId("schedule-row").filter({ hasText: name });
		// By CSS: a ⋯ hidden again after the swap must still be found, to read its focus.
		const trigger = card.locator(`button[aria-label="${name} actions"]`);
		// The ⋯ shows on a touch screen, or once the card holds focus.
		await card.getByRole("link", { name, exact: true }).focus();
		await keepsFocus(trigger, held, "menu");
		expect(await focused(page, "aria-label")).toBe(`${name} actions`);
	} finally {
		await page.request.delete(`/api/schedules/${id}`);
	}
}

async function surfaceMenu(page: Page) {
	const { id } = seedLongThread(40);
	const held = await hold(page, "SurfaceMenus");
	await page.goto(`/threads/${id}`);
	const trigger = page.getByRole("main").getByTestId("thread-menu");
	await keepsFocus(trigger, held, "menu");
	expect(await focused(page, "data-testid")).toBe("thread-menu");
}

function at1280() {
	test("a focused Model picker trigger keeps focus when its popover code arrives, at 1280×800", async ({
		page,
	}) => {
		await picker(page);
	});
	test("a focused schedule card ⋯ menu trigger keeps focus when its menu code arrives, at 1280×800", async ({
		page,
	}) => {
		await kitMenu(page);
	});
	test("a focused thread header ⋯ trigger keeps focus when its surface menu code arrives, at 1280×800", async ({
		page,
	}) => {
		await surfaceMenu(page);
	});
}

function at390() {
	test("a focused Model picker trigger keeps focus when its popover code arrives, at 390×844 with touch", async ({
		page,
	}) => {
		await picker(page);
	});
	test("a focused schedule card ⋯ menu trigger keeps focus when its menu code arrives, at 390×844 with touch", async ({
		page,
	}) => {
		await kitMenu(page);
	});
	test("a focused thread header ⋯ trigger keeps focus when its surface menu code arrives, at 390×844 with touch", async ({
		page,
	}) => {
		await surfaceMenu(page);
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
