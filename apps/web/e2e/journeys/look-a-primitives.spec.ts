// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools, setTheme } from "./live-stream-fixtures";

/**
 * Look pass PR A: the primitives behave as the look ruling §2 and §3 say, in
 * the real app. The package has no DOM renderer, so what a unit test cannot
 * reach is pinned here: Hint, Select, Tabs, Segmented, the breathing clock's
 * CSS, the dialog height lock.
 */
test.beforeEach(({ page }) => hideQueryDevtools(page));

test.describe("Hint: the only tooltip", () => {
	test("opens on hover, never catches the pointer, and the trigger has no native title", async ({
		page,
	}) => {
		await page.goto("/new");
		// The thread list renders once the app has hydrated, so the hover lands.
		await expect(page.getByTestId("thread-list")).toBeVisible();
		// The sidebar's Hide button: an icon whose name lives in its Hint.
		const create = page.getByTestId("sidebar").getByTestId("sidebar-hide");
		await expect(create).toBeVisible();
		expect(await create.getAttribute("title")).toBeNull();
		const hint = page.getByTestId("hint");
		// Home still settles after the list shows, and a redraw closes the tip under a still pointer.
		await expect(async () => {
			await page.mouse.move(0, 0);
			await create.hover();
			await expect(hint).toBeVisible({ timeout: 2_000 });
			await expect(hint).toHaveCSS("pointer-events", "none", { timeout: 500 });
			await expect(hint).toHaveAttribute("data-float", "tip", { timeout: 500 });
		}).toPass({ timeout: 15_000 });
	});

	test("stays open each time the keyboard comes back to its button", async ({
		page,
	}) => {
		await page.goto("/new");
		await expect(page.getByTestId("thread-list")).toBeVisible();
		const hide = page.getByTestId("sidebar").getByTestId("sidebar-hide");
		const hint = page.getByTestId("hint");
		// The first showing loads the tip's code; the next one opens inside the focus event itself.
		await expect(async () => {
			await hide.blur();
			await hide.focus();
			await expect(hint).toBeVisible({ timeout: 1_000 });
		}).toPass({ timeout: 10_000 });
		await page.keyboard.press("Tab");
		await expect(hint).toHaveCount(0);
		await page.keyboard.press("Shift+Tab");
		await expect(hide).toBeFocused();
		// A tip that shuts itself does so within a few frames of opening.
		await page.waitForTimeout(500);
		expect(await hint.count()).toBe(1);
		await expect(hint).toBeVisible();
	});

	test("the shell carries no DOM title attribute anywhere", async ({
		page,
	}) => {
		for (const path of [
			"/settings?tab=projects",
			"/settings?tab=usage",
			"/settings",
			"/new",
		]) {
			await page.goto(path);
			const bar = path === "/new" ? "sidebar" : "pages-column";
			await expect(page.getByTestId(bar)).toBeVisible();
			const titled = await page
				.locator(
					"[data-testid=sidebar] [title], [data-testid=pages-column] [title], [data-testid=page-header] [title]",
				)
				.count();
			expect(titled, `${path}: elements with a title attribute`).toBe(0);
		}
	});

	test.describe("on a touch device", () => {
		test.use({ hasTouch: true, isMobile: true });

		test("does not open: tooltips render only where (hover: hover)", async ({
			page,
		}) => {
			await page.goto("/new");
			expect(
				await page.evaluate(() => matchMedia("(hover: hover)").matches),
			).toBe(false);
			const create = page.getByTestId("sidebar-hide");
			await expect(create).toBeVisible();
			const hint = page.getByTestId("hint");
			// Radix opens it on keyboard focus; hover-less media keeps it unseen.
			// Hydration may land after the first focus, so focus again until it opens.
			await expect(async () => {
				await create.blur();
				await create.focus();
				await page.keyboard.press("Tab");
				await page.keyboard.press("Shift+Tab");
				await expect(hint).toBeAttached({ timeout: 1000 });
			}).toPass({ timeout: 10_000 });
			await expect(hint).toHaveCSS("display", "none");
		});
	});
});

for (const [name, viewport] of [
	["phone", { width: 390, height: 844 }],
	["tablet", { width: 1024, height: 768 }],
] as const)
	test.describe(`a failure's notice on a touch ${name}`, () => {
		test.use({ viewport, hasTouch: true, isMobile: true });

		test("its button and Close each take the taps at their own edge", async ({
			page,
		}) => {
			await page.addInitScript(() => {
				Object.defineProperty(navigator, "clipboard", { value: undefined });
				document.execCommand = () => false;
			});
			await page.goto("/settings?tab=about");
			const save = page.getByTestId("copy-save-file");
			const close = page.locator(
				'[data-float="toast"] [data-slot="toast-close"]',
			);
			const fail = async () => {
				await page.getByTestId("about-copy-diagnostics").tap();
				await expect(save).toBeVisible();
				return {
					save: await save.boundingBox(),
					close: await close.boundingBox(),
				};
			};
			const edge = await fail();
			if (!edge.save || !edge.close) throw new Error("the notice is not drawn");
			const downloads: string[] = [];
			page.on("download", (d) => downloads.push(d.suggestedFilename()));

			// Close draws 36 px in a 48 px tap area: 5 px left of it is still Close's.
			await page.touchscreen.tap(
				edge.close.x - 5,
				edge.close.y + edge.close.height / 2,
			);
			await expect(save).toBeHidden();
			expect(downloads).toEqual([]);

			await fail();
			await page.touchscreen.tap(
				edge.save.x + edge.save.width - 1,
				edge.save.y + edge.save.height / 2,
			);
			await expect.poll(() => downloads).toEqual(["diagnostics.txt"]);
		});
	});

test.describe("Select: keyboard", () => {
	const DAYS = ["1 day", "3 days", "7 days", "14 days", "30 days"];
	/** How long a quiet thread waits before it settles: five choices, 7 days unless changed. */
	async function settleDays(page: Page) {
		await page.goto("/settings");
		const trigger = page.getByTestId("general-settle-days");
		await expect(trigger).toHaveText("7 days");
		return trigger;
	}
	test.afterEach(async ({ page }) => {
		const res = await page.request.put("/api/threads/settings", {
			data: { settleAfterDays: 7 },
		});
		expect(res.status(), await res.text()).toBe(200);
	});

	test("Enter opens, arrows move, Enter chooses, Esc closes without changing", async ({
		page,
	}) => {
		const trigger = await settleDays(page);
		await expect(trigger).toHaveAttribute("role", "combobox");

		await trigger.focus();
		await page.keyboard.press("Enter");
		const list = page.getByRole("listbox");
		await expect(list).toBeVisible();
		const options = list.getByRole("option");
		await expect(options).toHaveText(DAYS);
		await expect(options.nth(2)).toBeFocused();

		await page.keyboard.press("ArrowDown");
		await expect(options.nth(3)).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(options.nth(2)).toBeFocused();

		await page.keyboard.press("ArrowDown");
		await expect(options.nth(3)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(list).toBeHidden();
		await expect(trigger).toHaveText("14 days");
		await expect(trigger).toBeFocused();

		await page.keyboard.press("Enter");
		await expect(list).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await expect(options.nth(4)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(list).toBeHidden();
		await expect(trigger).toHaveText("14 days");
		await expect(trigger).toBeFocused();
	});

	test("typeahead jumps to the option that starts with the typed letters", async ({
		page,
	}) => {
		const trigger = await settleDays(page);
		await trigger.focus();
		await page.keyboard.press("Enter");
		const list = page.getByRole("listbox");
		await expect(list).toBeVisible();
		await expect(list.getByRole("option", { selected: true })).toBeFocused();
		await page.keyboard.type("30");
		await expect(list.getByRole("option", { name: "30 days" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(trigger).toHaveText("30 days");
	});

	test("the trigger is a button with a combobox role, never a native select", async ({
		page,
	}) => {
		const trigger = await settleDays(page);
		await expect(trigger).toHaveJSProperty("tagName", "BUTTON");
		// Radix keeps an aria-hidden form twin; the page has no other native select.
		await expect(page.locator("select:not([aria-hidden=true])")).toHaveCount(0);
	});
});

test.describe("Tabs", () => {
	test("one tab stop, arrows move and select, the underline follows", async ({
		page,
	}) => {
		await page.goto("/settings?tab=usage");
		const tabs = page.getByRole("tablist", { name: "Usage" });
		const tokens = tabs.getByRole("tab", { name: "Tokens" });
		const cost = tabs.getByRole("tab", { name: "Cost" });
		const limits = tabs.getByRole("tab", { name: "Limits" });

		await expect(tokens).toHaveAttribute("aria-selected", "true");
		await expect(cost).toHaveAttribute("aria-selected", "false");
		await expect(cost).toHaveAttribute("tabindex", "-1");

		// The underline slides to its tab, and the tabs shift as the page settles: measure it against its tab.
		const underline = page.getByTestId("tab-underline");
		const offBy = (tab: Locator) => async () =>
			Math.abs(
				((await underline.boundingBox())?.x ?? -1) -
					((await tab.boundingBox())?.x ?? -2),
			);
		await expect.poll(offBy(tokens)).toBeLessThan(1);

		await tokens.focus();
		await expect(tokens).toHaveAttribute("tabindex", "0");
		await expect(cost).toHaveAttribute("tabindex", "-1");
		await page.keyboard.press("ArrowRight");
		await expect(cost).toBeFocused();
		await expect(cost).toHaveAttribute("aria-selected", "true");
		await expect(tokens).toHaveAttribute("aria-selected", "false");
		await expect(cost).toHaveAttribute("tabindex", "0");
		await expect(tokens).toHaveAttribute("tabindex", "-1");
		await expect.poll(offBy(cost)).toBeLessThan(1);
		expect(await underline.count()).toBe(1);

		await page.keyboard.press("ArrowLeft");
		await expect(tokens).toBeFocused();
		await expect(tokens).toHaveAttribute("aria-selected", "true");
		await expect.poll(offBy(tokens)).toBeLessThan(1);

		await page.keyboard.press("End");
		await expect(limits).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("Home");
		await expect(tokens).toHaveAttribute("aria-selected", "true");
	});
});

test.describe("Segmented", () => {
	test("a labelled group of buttons, one pressed; a click moves the pressed state", async ({
		page,
	}) => {
		await page.goto("/settings?tab=usage");
		const view = page.getByTestId("usage-range");
		await expect(view).toBeVisible();
		await expect(view).toHaveAccessibleName("Range");
		const week = page.getByTestId("usage-range-7d");
		const month = page.getByTestId("usage-range-30d");
		await expect(week).toHaveAttribute("aria-pressed", "true");
		await expect(month).toHaveAttribute("aria-pressed", "false");

		await month.click();
		await expect(month).toHaveAttribute("aria-pressed", "true");
		await expect(week).toHaveAttribute("aria-pressed", "false");

		await week.focus();
		await page.keyboard.press("Enter");
		await expect(week).toHaveAttribute("aria-pressed", "true");
		await page.keyboard.press("Tab");
		await expect(month).toBeFocused();
	});
});

test.describe("the breathing clock", () => {
	const breathing = async (page: import("@playwright/test").Page) =>
		page.evaluate(() => {
			const el = document.createElement("span");
			el.className = "breathe";
			el.id = "probe-breathe";
			el.textContent = "x";
			document.body.append(el);
		});

	test("the shell sets one phase from performance.now() % 2400, and a breathing element uses it", async ({
		page,
	}) => {
		await page.goto("/new");
		await expect(page.getByTestId("sidebar")).toBeVisible();
		const read = () =>
			page.evaluate(() =>
				document.documentElement.style.getPropertyValue("--breathe-phase"),
			);
		await expect.poll(read).not.toBe("");
		const phase = await read();
		const ms = Number.parseFloat(phase);
		expect(phase).toMatch(/^-[\d.]+ms$/);
		expect(ms).toBeGreaterThan(-2400);
		const now = await page.evaluate(() => performance.now());
		expect(-ms).toBeLessThanOrEqual(now);
		await breathing(page);
		const probe = page.locator("#probe-breathe");
		await expect(probe).toHaveCSS("animation-name", "pl-breathe");
		await expect(probe).toHaveCSS("animation-duration", "2.4s");
		const delayMs = await probe.evaluate(
			(el) => Number.parseFloat(getComputedStyle(el).animationDelay) * 1000,
		);
		expect(delayMs).toBeCloseTo(ms, 0);
	});

	test("every loop is paused while data-reconnecting is set", async ({
		page,
	}) => {
		await page.goto("/new");
		await expect(page.getByTestId("sidebar")).toBeVisible();
		await breathing(page);
		const probe = page.locator("#probe-breathe");
		await expect(probe).toHaveCSS("animation-play-state", "running");
		await page.evaluate(() =>
			document.documentElement.setAttribute("data-reconnecting", ""),
		);
		await expect(probe).toHaveCSS("animation-play-state", "paused");
		await page.evaluate(() =>
			document.documentElement.removeAttribute("data-reconnecting"),
		);
		await expect(probe).toHaveCSS("animation-play-state", "running");
	});

	test.describe("reduced motion", () => {
		test.use({ reducedMotion: "reduce" });

		test("breathing stops", async ({ page }) => {
			await page.goto("/new");
			await expect(page.getByTestId("sidebar")).toBeVisible();
			await breathing(page);
			await expect(page.locator("#probe-breathe")).toHaveCSS(
				"animation-name",
				"none",
			);
		});
	});
});

test.describe("dialog height lock", () => {
	// Leave room below the dialog's 80dvh cap for the growth probe.
	test.use({ viewport: { width: 1280, height: 1100 } });

	test("a dialog grows with its content and never shrinks back while open", async ({
		page,
	}) => {
		await page.goto("/new");
		await expect(page.getByTestId("composer-subject")).toBeVisible();
		await page.getByTestId("composer-subject").click();
		await page.getByRole("option", { name: "Add project" }).click();
		const dialog = page.getByTestId("add-project-dialog");
		await expect(dialog).toBeVisible();
		const height = async () => (await dialog.boundingBox())?.height ?? 0;
		await expect.poll(height).toBeGreaterThan(100);
		const before = await height();

		await dialog.evaluate((el) => {
			const filler = document.createElement("div");
			filler.id = "probe-filler";
			filler.style.height = "90px";
			el.append(filler);
		});
		await expect.poll(height).toBeGreaterThan(before + 40);
		await page.waitForTimeout(300);
		const grown = await height();

		await dialog.evaluate(() =>
			document.getElementById("probe-filler")?.remove(),
		);
		await page.waitForTimeout(300);
		expect(await height()).toBeGreaterThanOrEqual(grown - 0.5);
	});
});

for (const theme of ["dark", "light"] as const) {
	test(`${theme}: keyboard focus draws one solid focus outline`, async ({
		page,
	}) => {
		await page.goto("/new");
		await setTheme(page, theme);
		await expect(page.getByTestId("thread-list")).toBeVisible();
		const focus = await page.evaluate(() => {
			const probe = document.createElement("i");
			probe.style.color = "var(--focus)";
			document.body.append(probe);
			const c = getComputedStyle(probe).color;
			probe.remove();
			return c;
		});
		const target = page.getByTestId("sidebar-hide");
		await target.focus();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Shift+Tab");
		await expect(target).toBeFocused();
		await expect(target).toHaveCSS("outline-style", "solid");
		await expect(target).toHaveCSS("outline-width", "2px");
		// The colour eases in over a transition; wait for it.
		await expect(target).toHaveCSS("outline-color", focus);
	});
}
