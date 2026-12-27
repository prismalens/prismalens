// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/box

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete } from "../steps/gallery";
import {
	hideQueryDevtools,
	installStreamDouble,
	serveThreadContext,
} from "./live-stream-fixtures";
import {
	serveWatchThread,
	WATCH_CWD,
	WATCH_HEAD,
	WATCH_THREAD_ID,
	waitingAskThreadState,
} from "./thread-watch-fixtures";

/** What this thread has to show, in the default order. */
const BLOCKS = ["project", "schedules", "subagents"];
const blocks = (page: Page) =>
	page
		.getByTestId("details-card")
		.locator("[data-block]")
		.evaluateAll((all) => all.map((b) => b.getAttribute("data-block")));

/** A change of layout saved, so a reload reads it back from the server too. */
const saved = (page: Page) =>
	page.waitForResponse(
		(r) =>
			r.request().method() === "PUT" &&
			new URL(r.url()).pathname === "/api/settings/person" &&
			r.ok(),
	);

/** One timed job on the thread, so its box has a schedule to show. */
const serveJob = (page: Page) =>
	page.route(
		(url) => url.pathname === `/api/threads/${WATCH_THREAD_ID}/cron`,
		(route) =>
			route.fulfill({
				json: {
					jobs: [
						{
							id: "j1",
							name: "Error rate",
							schedule: "*/30 * * * *",
							prompt: "Read the error rate and say if it rose",
							recurring: true,
							next: null,
							createdBy: "agent",
							skipIfBusy: false,
							paused: "paused",
							expires: null,
							pending: false,
							lastFiredAt: null,
							skipped: 0,
							createdAt: "2026-11-04T09:00:00.000Z",
						},
					],
				},
			}),
	);

async function openThread(page: Page, search = "") {
	await page.goto(`/threads/${WATCH_THREAD_ID}${search}`);
	await expect(page.getByTestId("thread-page")).toBeVisible({
		timeout: 15_000,
	});
}

test.describe("the details box", () => {
	test.beforeEach(async ({ page }) => {
		await hideQueryDevtools(page);
		await installStreamDouble(page);
		await serveWatchThread(page, waitingAskThreadState());
		await serveJob(page);
	});

	test("beside the conversation, a person moves a section and hides another from their menus, and both hold after a reload until Reset", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const box = page.getByTestId("details-dock").getByTestId("details-card");
		await expect(box.getByTestId("details-branch")).toContainText(
			"prismalens/shop-f5555555",
		);
		expect(await blocks(page)).toEqual(BLOCKS);
		// Docked, the header offers no button for it.
		await expect(page.getByTestId("details-button")).toHaveCount(0);

		const schedules = box.getByRole("heading", { name: "Schedules" });
		await schedules.click({ button: "right" });
		const moved = saved(page);
		await page.getByTestId("menu-moveUp").click();
		await moved;
		await expect
			.poll(() => blocks(page))
			.toEqual(["schedules", "project", "subagents"]);

		await schedules.click({ button: "right" });
		const hidden = saved(page);
		await page.getByTestId("menu-show.subagents").click();
		await hidden;
		await page.keyboard.press("Escape");
		await expect(box.getByTestId("details-subagent")).toHaveCount(0);

		await page.reload();
		await expect(box.getByTestId("details-branch")).toBeVisible();
		await expect.poll(() => blocks(page)).toEqual(["schedules", "project"]);

		await schedules.click({ button: "right" });
		const reset = saved(page);
		await page.getByTestId("menu-resetBox").click();
		await reset;
		await page.keyboard.press("Escape");
		await expect.poll(() => blocks(page)).toEqual(BLOCKS);
		await expect(box.getByTestId("details-schedule")).toHaveText(
			"Error ratePaused",
		);
	});

	test("how full the context is stands in the box alone, and under the message box where the box isn't", async ({
		page,
	}) => {
		await serveWatchThread(page, {
			...waitingAskThreadState(),
			harness: "claude-code",
			usage: { used: 48_000, size: 200_000 },
		});
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const row = page.getByTestId("details-context");
		const meter = page.getByTestId("context-meter");
		await expect(row).toHaveText("Context24%");
		await expect(meter).toBeAttached();
		await expect(meter).toBeHidden();
		const composer = page.getByTestId("thread-composer");
		const at = await composer.boundingBox();

		await row.click({ button: "right" });
		await page.getByTestId("menu-whatFills").click();
		await expect(page.getByTestId("context-meter-dialog")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("context-meter-dialog")).toBeHidden();

		await row.click({ button: "right" });
		const hidden = saved(page);
		await page.getByTestId("menu-show.context").click();
		await hidden;
		await page.keyboard.press("Escape");
		await expect(row).toHaveCount(0);
		await expect(meter).toHaveText("48k/200k");
		await expect(meter).toBeVisible();
		expect(await composer.boundingBox()).toEqual(at);

		await page.getByTestId("details-card").click({ button: "right" });
		const reset = saved(page);
		await page.getByTestId("menu-resetBox").click();
		await reset;
		await page.keyboard.press("Escape");
		await expect(meter).toBeHidden();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(meter).toBeVisible();
	});

	test("a section dragged by its label lands where the line showed", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const box = page.getByTestId("details-card");
		const from = await box
			.getByRole("heading", { name: "Schedules" })
			.boundingBox();
		const to = await box.locator('[data-block="project"]').boundingBox();
		if (!from || !to) throw new Error("the box's sections have no size");
		await page.mouse.move(from.x + 10, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
		await expect(page.getByTestId("details-drop-line")).toHaveCount(1);
		const moved = saved(page);
		await page.mouse.up();
		await moved;
		await expect
			.poll(() => blocks(page))
			.toEqual(["schedules", "project", "subagents"]);
	});

	test("on a phone it opens from the header, and an address for its schedule lands on that row", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openThread(page);
		await expect(page.getByTestId("details-card")).toHaveCount(0);
		await expect(page.getByTestId("phone-facts")).toHaveAccessibleName(
			"Details",
		);
		await page.getByTestId("phone-facts").click();
		const box = page.getByTestId("details-card");
		await expect(box.getByTestId("details-branch")).toBeVisible();
		expect(await blocks(page)).toEqual(BLOCKS);
		await page.keyboard.press("Escape");
		await expect(box).toHaveCount(0);

		await openThread(page, "?box=scheduled");
		await expect(box.getByTestId("details-schedule")).toBeFocused();
		await expect(page).toHaveURL(
			(url) => url.pathname.endsWith(WATCH_THREAD_ID) && !url.search,
		);
	});

	test("on a narrow window the header's button stands in for the box, and widening docks it", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 900, height: 800 });
		await openThread(page);
		const button = page.getByTestId("details-button");
		await expect(button).toBeVisible();
		await expect(page.getByTestId("details-card")).toHaveCount(0);

		await page.setViewportSize({ width: 1440, height: 800 });
		const dock = page.getByTestId("details-dock");
		await expect(dock).toHaveAttribute("data-dock", "docked");
		await expect(
			dock.getByTestId("details-card").getByTestId("details-branch"),
		).toHaveText("prismalens/shop-f5555555");
		await expect(button).toHaveCount(0);
	});

	test("with the panel open on a narrow window, the header's button still opens the local folder", async ({
		page,
	}) => {
		// Wide enough for the panel to stand beside the thread rather than float over it.
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		await page.getByTestId("panel-toggle").click();
		await expect(page.getByTestId("thread-panel")).toBeVisible();
		await page.getByTestId("details-button").click();
		await expect(
			page.getByTestId("details-card").getByTestId("details-open-with"),
		).toHaveAccessibleName("Open with");
	});

	test("the keyboard reaches a detached branch, whose hint says its whole origin and commit", async ({
		page,
	}) => {
		const from = "release/2026-11-checkout-retries-with-backoff-and-jitter";
		const detached = {
			name: "repo",
			branch: null,
			detached: true,
			from,
			head: WATCH_HEAD,
			tip: "9f3c2ab1d4e5f60718293a4b5c6d7e8f90a1b2c3",
			additions: 0,
			deletions: 0,
		};
		await serveThreadContext(page, WATCH_THREAD_ID, () => ({
			title: "Add backoff to retries",
			cwd: WATCH_CWD,
			repos: [detached],
		}));
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const box = page.getByTestId("details-card");
		const branch = box.getByTestId("details-branch");
		await expect(branch).toHaveText("at 9f3c2ab");
		page.on("console", (m) => m.text().startsWith("DBG") && console.log(m.text()));
		await box.getByTestId("details-place").focus();
		// Tab on from the project's name; the controls between them are not the point.
		for (let i = 0; i < 6; i++) {
			await page.keyboard.press("Tab");
			if (await branch.evaluate((el) => el === document.activeElement)) break;
		}
		await expect(branch).toBeFocused();
		await expect(page.getByTestId("hint")).toHaveText(
			`On no branch, at 9f3c2ab, from ${from}Its own worktree: ${WATCH_CWD}`,
		);
	});

	test("an old address for a schedule's runs opens no panel and lands on its row, which opens the schedule", async ({
		page,
	}) => {
		await page.route(
			(url) => url.pathname === `/api/threads/${WATCH_THREAD_ID}/cron`,
			(route) => route.fulfill({ json: { jobs: [] } }),
		);
		await serveThreadContext(page, WATCH_THREAD_ID, () => ({
			title: "Morning check",
			cwd: "/work",
			repos: [],
			schedule: {
				id: "sch-1",
				name: "Morning check",
				recurrence: {
					type: "interval",
					everyMinutes: 1440,
					anchorAt: "2026-11-05T09:00:00.000Z",
				},
				nextRunAt: null,
				lastRuns: [],
			},
		}));
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page, "?panel=kind");
		const row = page
			.getByTestId("details-card")
			.getByTestId("details-schedule");
		await expect(row).toHaveText("Morning check· Every dayno next run");
		await expect(row).toBeFocused();
		await expect(row).toHaveAttribute("href", "/schedules/sch-1");
		await expect(page.getByTestId("thread-panel")).toHaveCount(0);
		await expect(page).toHaveURL(
			(url) => url.pathname.endsWith(WATCH_THREAD_ID) && !url.search,
		);
	});
});

/** Where a case's names and the row under them stand, against its box. */
const layoutOf = (page: Page, id: string) =>
	page
		.locator(`[data-kit-state="${id}"] [data-testid="details-card"]`)
		.evaluate((card) => {
			const top = card.getBoundingClientRect().top;
			const at = (row: string) =>
				[...card.querySelectorAll(`[data-testid="details-${row}"] .truncate`)]
					.map((el) => el.getBoundingClientRect())
					.map((r) => [r.left, r.top - top, r.width].map(Math.round));
			const under = card.querySelector('[data-part="context"]');
			return {
				names: [...at("repo-name"), ...at("branch")],
				under: under && Math.round(under.getBoundingClientRect().top - top),
			};
		});

for (const [before, after, cut] of [
	["details-clean", "details-full", 0],
	["details-long-before", "details-long", 1],
] as const)
	test(`${after}: the names and the rows below stand where they did before its changes and pull request came`, async ({
		page,
	}) => {
		await page.goto("/_design?lane=box");
		await galleryComplete(page);
		const [was, now] = [
			await layoutOf(page, before),
			await layoutOf(page, after),
		];
		expect(was.names).toHaveLength(2);
		expect(was.under).toBeGreaterThan(0);
		const relative = ({ names, under }: typeof was) => ({
			names: names.map(([left, top, width]) => [
				(left as number) - (names[0]?.[0] as number),
				top,
				width,
			]),
			under,
		});
		expect(relative(now)).toEqual(relative(was));
		const branch = page.locator(
			`[data-kit-state="${after}"] [data-testid="details-branch"] .truncate`,
		);
		expect(
			await branch.evaluate((el) => Number(el.scrollWidth > el.clientWidth)),
		).toBe(cut);
	});
