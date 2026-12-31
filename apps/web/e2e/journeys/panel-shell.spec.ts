// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	forgetPanelWidth,
	hideQueryDevtools,
	installStreamDouble,
	serveChat,
	THREAD_ID,
} from "./live-stream-fixtures";
import { openFromList, withMovableTabs } from "./panel-tabs";
import {
	serveWatchThread,
	WATCH_THREAD_ID,
	waitingAskThreadState,
} from "./thread-watch-fixtures";

// The shared panel layout (#973): the page, a right panel beside it, a frame that never scrolls.
const RUN_URL = `/threads/${THREAD_ID}`;

async function openRun(page: Page, width: number, height = 800) {
	await forgetPanelWidth(page);
	await page.setViewportSize({ width, height });
	await hideQueryDevtools(page);
	await serveChat(page);
	await page.goto(RUN_URL);
	await expect(page.getByTestId("thread-page")).toBeVisible({
		timeout: 15_000,
	});
}

// The empty panel's list is whole at every width: its last row is in view (OBJ-009).
async function lastRowInView(page: Page) {
	await expect(page.getByTestId("panel-open-paneSubagents")).toBeInViewport({
		ratio: 1,
	});
}

async function frameDoesNotScroll(page: Page) {
	const { scroll, inner } = await page.evaluate(() => ({
		scroll: document.documentElement.scrollHeight,
		inner: window.innerHeight,
	}));
	expect(scroll).toBeLessThanOrEqual(inner);
}

test.describe("Shared panel layout (#973)", () => {
	test("1280 px: the panel sits beside the run, resizes by keyboard, and keeps its size and open state across a reload", async ({
		page,
	}) => {
		await openRun(page, 1280);
		await page.getByTestId("panel-toggle").click();
		const panel = page.getByTestId("panel-right");
		await expect(panel.getByTestId("thread-panel")).toBeVisible();
		await frameDoesNotScroll(page);
		await lastRowInView(page);

		const route = await page.getByTestId("shell-route").boundingBox();
		const box = await panel.boundingBox();
		if (!route || !box) throw new Error("the page and the panel have no box");
		expect(route.x + route.width).toBeLessThanOrEqual(box.x + 1);

		const sep = page.getByTestId("panel-right-separator");
		await expect(sep).toHaveAttribute("role", "separator");
		await sep.focus();
		for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
		const wider = await panel.boundingBox();
		expect(wider?.width ?? 0).toBeGreaterThan(box.width + 20);

		// The width is a person setting: the server's copy replaces the cached one after a
		// reload, so reload once the server holds what this page cached (#1154).
		const cached = await page.evaluate(() =>
			localStorage.getItem("pl.panelWidth"),
		);
		expect(cached).not.toBeNull();
		await expect
			.poll(async () => {
				const r = await page.request.get("/api/settings/person");
				const body = (await r.json()) as { values: Record<string, string> };
				return body.values["pl.panelWidth"];
			})
			.toBe(cached);
		await page.reload();
		await expect(panel.getByTestId("thread-panel")).toBeVisible({
			timeout: 15_000,
		});
		await expect
			.poll(async () =>
				Math.abs(
					((await panel.boundingBox())?.width ?? 0) - (wider?.width ?? 0),
				),
			)
			.toBeLessThan(3);

		await page.getByTestId("panel-toggle").click();
		await expect(panel).toHaveCount(0);
		await expect(page.getByTestId("panel-toggle")).toBeFocused();
		await page.reload();
		await expect(page.getByTestId("thread-page")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("panel-right")).toHaveCount(0);
	});

	test("900 px: the panel floats over the run, takes focus, and Escape returns it", async ({
		page,
	}) => {
		await openRun(page, 900);
		await page.getByTestId("panel-toggle").click();
		const panel = page.getByTestId("panel-right");
		await expect(panel).toHaveAttribute("role", "dialog");
		await expect(panel).toHaveAttribute("aria-modal", "false");
		await expect(page.locator("[role=separator]")).toHaveCount(0);
		await frameDoesNotScroll(page);
		await lastRowInView(page);
		await page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
		await expect(page.getByTestId("panel-toggle")).toBeFocused();
	});

	test("390 px: the panel is a full-screen modal sheet; focus stays in it and the page behind is hidden", async ({
		page,
	}) => {
		await openRun(page, 390, 844);
		await page.getByRole("button", { name: "Thread actions" }).click();
		await page.getByRole("menuitem", { name: "Files", exact: true }).click();
		const sheet = page.getByRole("dialog", { name: /thread panel/i });
		await expect(sheet).toBeVisible();
		const box = await sheet.boundingBox();
		expect(box?.width).toBe(390);
		expect(box?.height).toBe(844);
		const header = page.getByRole("heading", { name: "Check the worker" });
		await expect(header).toHaveCount(0);
		await expect(page.getByTestId("thread-page").locator("h1")).toHaveText(
			"Check the worker",
		);
		// A modal sheet takes focus as it opens; Tab is pressed only once it holds it.
		await expect
			.poll(() => sheet.evaluate((el) => el.contains(document.activeElement)))
			.toBe(true);
		// Tab never leaves the sheet (#974 OBJ-014).
		for (let i = 0; i < 25; i++) {
			await page.keyboard.press("Tab");
			expect(
				await sheet.evaluate((el) => el.contains(document.activeElement)),
			).toBe(true);
		}
		await page.getByTestId("thread-panel-close").click();
		await expect(sheet).toHaveCount(0);
		await expect(header).toBeVisible();
	});

	for (const path of ["/new", "/settings?tab=projects", "/settings"]) {
		test(`${path} still fills the frame without scrolling the page`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 1280, height: 800 });
			await hideQueryDevtools(page);
			await page.goto(path);
			await expect(page.getByTestId("shell-frame")).toBeVisible({
				timeout: 15_000,
			});
			await frameDoesNotScroll(page);
		});
	}
});

// The start width at 1280 px once the saved one is forgotten; one ArrowLeft adds about 50 px.
const DEFAULT_WIDTH = 420;

const panelWidth = async (page: Page) =>
	(await page.getByTestId("panel-right").boundingBox())?.width ?? 0;

async function expectPanelWidth(page: Page, want: number) {
	await expect
		.poll(async () => Math.abs((await panelWidth(page)) - want))
		.toBeLessThan(3);
}

// The server's copy matches what this page cached, so a reload shows the saved width (#1154).
async function widthSaved(page: Page) {
	await expect
		.poll(async () => {
			const cached = await page.evaluate(() =>
				localStorage.getItem("pl.panelWidth"),
			);
			const r = await page.request.get("/api/settings/person");
			const body = (await r.json()) as { values: Record<string, string> };
			return (body.values["pl.panelWidth"] ?? null) === cached;
		})
		.toBe(true);
}

async function reopenPanel(page: Page) {
	await page.getByTestId("panel-toggle").click();
	await expect(page.getByTestId("panel-right")).toHaveCount(0);
	await page.getByTestId("panel-toggle").click();
	await expect(page.getByTestId("panel-right")).toBeVisible();
}

async function reloadPanel(page: Page) {
	await page.reload();
	await expect(
		page.getByTestId("panel-right").getByTestId("thread-panel"),
	).toBeVisible({ timeout: 15_000 });
}

// Presses `offset` px right of the separator's centre, y=450, and drags 60 px left.
async function dragBorder(page: Page, offset: number) {
	const box = await page.getByTestId("panel-right-separator").boundingBox();
	if (!box) throw new Error("the separator has no box");
	const x = box.x + box.width / 2 + offset;
	const onSeparator = await page.evaluate(
		({ px, py }) =>
			!!document
				.elementFromPoint(px, py)
				?.closest("[data-testid=panel-right-separator]"),
		{ px: x, py: 450 },
	);
	expect(
		onSeparator,
		"the grab point is on the separator only when the offset is 0",
	).toBe(offset === 0);
	await page.mouse.move(x, 450);
	await page.mouse.down();
	await page.mouse.move(x - 60, 450, { steps: 12 });
	await page.mouse.up();
}

test.describe("Panel width is kept after every kind of resize (#973)", () => {
	test.afterEach(async ({ page }) => {
		await forgetPanelWidth(page);
	});

	for (const [name, offset] of [
		["4 px right of the border's centre, on adjacent content", 4],
		["the border itself", 0],
	] as const) {
		test(`1280 px: a drag from ${name} widens the panel and the width survives close, reopen and reload`, async ({
			page,
		}) => {
			await openRun(page, 1280);
			await page.getByTestId("panel-toggle").click();
			await expectPanelWidth(page, DEFAULT_WIDTH);

			await dragBorder(page, offset);
			await expect
				.poll(() => panelWidth(page))
				.toBeGreaterThanOrEqual(DEFAULT_WIDTH + 57);
			const dragged = await panelWidth(page);
			expect(dragged).toBeLessThanOrEqual(DEFAULT_WIDTH + 63);
			await widthSaved(page);

			await reopenPanel(page);
			await expectPanelWidth(page, dragged);
			await reloadPanel(page);
			await expectPanelWidth(page, dragged);
		});
	}

	test("1280 px: one ArrowLeft press widens the panel by 40 to 60 px and the width survives close, reopen and reload", async ({
		page,
	}) => {
		await openRun(page, 1280);
		await page.getByTestId("panel-toggle").click();
		await expectPanelWidth(page, DEFAULT_WIDTH);

		await page.getByTestId("panel-right-separator").focus();
		await page.keyboard.press("ArrowLeft");
		await expect
			.poll(() => panelWidth(page))
			.toBeGreaterThan(DEFAULT_WIDTH + 40);
		const stepped = await panelWidth(page);
		expect(stepped).toBeLessThan(DEFAULT_WIDTH + 60);
		await widthSaved(page);

		await reopenPanel(page);
		await expectPanelWidth(page, stepped);
		await reloadPanel(page);
		await expectPanelWidth(page, stepped);
	});

	test("1280 px: a double-click on the border resets a saved width to 420 px and the reset survives close, reopen and reload", async ({
		page,
	}) => {
		await openRun(page, 1280);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-right-separator").focus();
		await page.keyboard.press("ArrowLeft");
		await expect
			.poll(() => panelWidth(page))
			.toBeGreaterThan(DEFAULT_WIDTH + 40);
		await widthSaved(page);

		await page.getByTestId("panel-right-separator").dblclick();
		await expectPanelWidth(page, DEFAULT_WIDTH);
		await widthSaved(page);

		await reopenPanel(page);
		await expectPanelWidth(page, DEFAULT_WIDTH);
		await reloadPanel(page);
		await expectPanelWidth(page, DEFAULT_WIDTH);
	});

	const PERSON = "/api/settings/person";
	const stored = async (page: Page) =>
		(await (await page.request.get(PERSON)).json()).values;
	const cached = (page: Page, key: string) =>
		page.evaluate((k) => localStorage.getItem(k), key);

	test("1280 px: a double-click reset saved during startup survives a settings read that began before it", async ({
		page,
	}) => {
		let asked = 0;
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		await page.route("**/api/settings/person", async (route) => {
			if (route.request().method() !== "GET") return route.continue();
			asked += 1;
			// Only the page's first read is late; the one a save makes for itself answers.
			if (asked > 1) return route.continue();
			await held;
			await route.fulfill({ json: { values: { "pl.panelWidth": "470" } } });
		});
		await openRun(page, 1280);
		await expect.poll(() => asked).toBe(1);

		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-right-separator").focus();
		await page.keyboard.press("ArrowLeft");
		await expect
			.poll(() => panelWidth(page))
			.toBeGreaterThan(DEFAULT_WIDTH + 40);
		await widthSaved(page);
		await page.getByTestId("panel-right-separator").dblclick();
		await expectPanelWidth(page, DEFAULT_WIDTH);
		await widthSaved(page);

		const landed = page.waitForResponse(
			(r) => r.url().endsWith(PERSON) && r.request().method() === "GET",
		);
		release();
		await (await landed).finished();
		// Closing and opening gives the page time to apply the read, and draws the kept width.
		await reopenPanel(page);
		await expectPanelWidth(page, DEFAULT_WIDTH);
		expect(await cached(page, "pl.panelWidth")).toBe("");
	});

	const widen = async (page: Page, past: number) => {
		await page.getByTestId("panel-right-separator").focus();
		await page.keyboard.press("ArrowLeft");
		await expect.poll(() => panelWidth(page)).toBeGreaterThan(past);
	};
	// A reload that has only the server's copy to go by.
	const freshRead = async (page: Page) => {
		await page.evaluate(() => {
			localStorage.removeItem("pl.panelWidth");
			localStorage.removeItem("pl.transcriptView");
		});
		await reloadPanel(page);
	};

	for (const first of ["is slow", "fails"] as const) {
		test(`1280 px: early resizes keep the person's saved transcript view when the first settings read ${first}`, async ({
			page,
		}) => {
			const saves: unknown[] = [];
			page.on("request", (r) => {
				if (r.method() === "PUT" && r.url().endsWith(PERSON))
					saves.push(r.postDataJSON().values);
			});
			let asked = 0;
			let release = () => {};
			const held = new Promise<void>((r) => {
				release = r;
			});
			await page.route(`**${PERSON}`, async (route) => {
				if (route.request().method() !== "GET") return route.continue();
				asked += 1;
				if (first === "fails")
					return route.fulfill({ status: 500, json: { message: "no" } });
				await held;
				await route.continue();
			});
			await openRun(page, 1280);
			await page.request.put(PERSON, {
				data: { values: { "pl.transcriptView": "full" } },
			});
			await expect.poll(() => asked).toBeGreaterThan(0);

			await page.getByTestId("panel-toggle").click();
			await widen(page, DEFAULT_WIDTH + 40);
			await widen(page, DEFAULT_WIDTH + 80);
			// The change shows and is kept here before anything is saved.
			const width = await cached(page, "pl.panelWidth");
			expect(Number(width)).toBeGreaterThan(DEFAULT_WIDTH + 80);
			expect(saves).toEqual([]);

			let want = width;
			if (first === "fails") {
				await page.unroute(`**${PERSON}`);
				await page.keyboard.press("ArrowRight");
				await expect.poll(() => cached(page, "pl.panelWidth")).not.toBe(width);
				want = await cached(page, "pl.panelWidth");
			} else release();
			await expect
				.poll(() => stored(page))
				.toEqual({ "pl.panelWidth": want, "pl.transcriptView": "full" });
			expect(saves).toEqual([
				{ "pl.panelWidth": want, "pl.transcriptView": "full" },
			]);

			await freshRead(page);
			await expect.poll(() => cached(page, "pl.transcriptView")).toBe("full");
			expect(await cached(page, "pl.panelWidth")).toBe(want);
			await expectPanelWidth(page, Number(want));
			await page.request.put(PERSON, { data: { values: {} } });
		});
	}

	test("1280 px: a split shows each side's open tab with its whole name, and lists the rest behind a count", async ({
		page,
	}) => {
		await withMovableTabs(page);
		await page.setViewportSize({ width: 1280, height: 840 });
		await hideQueryDevtools(page);
		await installStreamDouble(page);
		await serveWatchThread(page, waitingAskThreadState());
		await page.goto(`/threads/${WATCH_THREAD_ID}`);
		await page.getByTestId("panel-toggle").click();
		for (const type of [
			"files",
			"changes",
			"pull-requests",
			"sub-agents",
			"browser",
		])
			await openFromList(page, type);
		await page.getByTestId("panel-tab-browser").click({ button: "right" });
		await page.getByRole("menuitem", { name: "Split right" }).click();
		const subagents = page.getByTestId("panel-tab-sub-agents");
		const browser = page.getByTestId("panel-tab-browser");
		const whole = (tab: typeof browser) =>
			tab.locator("span.truncate").evaluate((el) => ({
				text: el.textContent,
				cut: el.scrollWidth > el.clientWidth,
			}));
		await expect(subagents).toBeInViewport({ ratio: 1 });
		await expect(browser).toBeInViewport({ ratio: 1 });
		await expect
			.poll(() => whole(subagents))
			.toEqual({ text: "Sub-agents", cut: false });
		await expect
			.poll(() => whole(browser))
			.toEqual({ text: "Browser", cut: false });

		await expect(page.getByTestId("panel-tabs-folded")).toHaveText("4");
		await page.getByTestId("panel-tabs-folded").click();
		await page
			.getByTestId("panel-tab-list-row")
			.filter({ hasText: "Files" })
			.click();
		await expect
			.poll(() => whole(page.getByTestId("panel-tab-files")))
			.toEqual({ text: "Files", cut: false });
	});
});
