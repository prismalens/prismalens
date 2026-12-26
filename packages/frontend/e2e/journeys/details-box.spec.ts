// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/box

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	hideQueryDevtools,
	installStreamDouble,
	serveThreadContext,
} from "./live-stream-fixtures";
import {
	serveWatchThread,
	WATCH_THREAD_ID,
	waitingAskThreadState,
} from "./thread-watch-fixtures";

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

	test("beside the conversation, a person moves a section and hides a row, and both hold after a reload until Reset", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const box = page.getByTestId("details-dock").getByTestId("details-card");
		await expect(box.getByTestId("details-branch")).toContainText(
			"prismalens/shop-f5555555",
		);
		expect(await blocks(page)).toEqual(["workspace", "code", "agents"]);
		await expect(box.getByTestId("details-schedule")).toBeVisible();

		const moved = saved(page);
		await box.getByTestId("details-grip-agents").focus();
		await page.keyboard.press("ArrowUp");
		await moved;
		await expect
			.poll(() => blocks(page))
			.toEqual(["workspace", "agents", "code"]);

		await box.getByRole("heading", { name: "Workspace" }).click({
			button: "right",
		});
		const hidden = saved(page);
		await page.getByTestId("menu-box-schedule").click();
		await hidden;
		await page.keyboard.press("Escape");
		await expect(box.getByTestId("details-schedule")).toHaveCount(0);

		await page.reload();
		await expect(box.getByTestId("details-branch")).toBeVisible();
		expect(await blocks(page)).toEqual(["workspace", "agents", "code"]);
		await expect(box.getByTestId("details-schedule")).toHaveCount(0);

		await box.hover();
		await box.getByTestId("details-choose").click();
		const reset = saved(page);
		await page.getByTestId("menu-box-reset").click();
		await reset;
		await page.keyboard.press("Escape");
		await expect
			.poll(() => blocks(page))
			.toEqual(["workspace", "code", "agents"]);
		await expect(box.getByTestId("details-schedule")).toHaveText(
			"Error ratePaused",
		);
	});

	test("a section dragged by its label lands where the line showed", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openThread(page);
		const box = page.getByTestId("details-card");
		const from = await box
			.getByRole("heading", { name: "Agents" })
			.boundingBox();
		const to = await box.locator('[data-block="workspace"]').boundingBox();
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
			.toEqual(["agents", "workspace", "code"]);
		await box.hover();
		await box.getByTestId("details-choose").click();
		const undone = saved(page);
		await page.getByTestId("menu-box-undo").click();
		await undone;
		await expect
			.poll(() => blocks(page))
			.toEqual(["workspace", "code", "agents"]);
	});

	test("on a phone it opens from the header, and an address for its schedule lands on that row", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openThread(page);
		await expect(page.getByTestId("details-card")).toHaveCount(0);
		await page.getByTestId("phone-facts").click();
		const box = page.getByTestId("details-card");
		await expect(box.getByTestId("details-branch")).toBeVisible();
		expect(await blocks(page)).toEqual(["workspace", "code", "agents"]);
		await page.keyboard.press("Escape");
		await expect(box).toHaveCount(0);

		await openThread(page, "?box=scheduled");
		await expect(box.getByTestId("details-schedule")).toBeFocused();
		await expect(page).toHaveURL(
			(url) => url.pathname.endsWith(WATCH_THREAD_ID) && !url.search,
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
