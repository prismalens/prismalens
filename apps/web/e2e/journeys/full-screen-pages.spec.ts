// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

/** Managing pages take the whole window, and the way back finds the app as it was. */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

const threadRow = (i: number, section: "active" | "settled") => {
	const at = new Date(Date.now() - i * 60_000).toISOString();
	return {
		id: `f8888888-8888-4888-8888-${String(i).padStart(12, "0")}`,
		scheduleId: null,
		repositoryId: null,
		subject: "none",
		status: "completed",
		title: `Checkout question ${i}`,
		accessLevel: null,
		harness: null,
		model: null,
		effort: null,
		startedAt: null,
		completedAt: at,
		summary: null,
		error: null,
		awaitingApprovalAt: null,
		origin: "local",
		schemaVersion: 1,
		createdAt: at,
		updatedAt: at,
		section,
		lastActivityAt: at,
		lastVisitedAt: at,
		settledAt: section === "settled" ? at : null,
		unseen: false,
		latestText: "It misses after the nightly flush",
		projectName: null,
		titleSetBy: null,
		serviceName: null,
	};
};

/** 30 threads, five past the list's first 25, and two settled. */
async function serveFeed(page: Page) {
	const rows = [
		...Array.from({ length: 30 }, (_, i) => threadRow(i, "active")),
		...Array.from({ length: 2 }, (_, i) => threadRow(30 + i, "settled")),
	];
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					units: rows.map((r) => ({ section: r.section, threads: [r] })),
					nextCursor: null,
					counts: { needs: 0, active: 30, settled: 2 },
				}),
			}),
	);
}

const MISSING_THREAD = "/threads/f9999999-9999-4999-8999-999999999999";

/** From a thread address with no thread, so no message box takes the focus on the way back. */
async function openSettingsFromMissingThread(page: Page) {
	await page.goto(MISSING_THREAD);
	// The page must have mounted before Settings is pressed.
	await expect(page.getByTestId("state-not-found")).toContainText(
		"No thread here.",
		{ timeout: 15_000 },
	);
	await expect(page.getByTestId("composer-input")).toHaveCount(0);
	await page.getByTestId("nav-settings").focus();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("pages-back")).toBeVisible();
	await expect(page.getByTestId("sidebar")).toBeHidden();
}

test.describe("full-screen managing pages", () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test("Back to New thread keeps the thread list as it was unfolded and puts focus in the message box", async ({
		page,
	}) => {
		await serveFeed(page);
		await page.goto("/new");
		const threads = page
			.getByTestId("thread-section-threads")
			.getByTestId("thread-row");
		await expect(threads).toHaveCount(25, { timeout: 15_000 });
		await page.getByTestId("threads-show-more").click();
		await expect(threads).toHaveCount(30);
		const settled = page.getByTestId("settled-toggle");
		await settled.click();
		await expect(settled).toHaveAttribute("aria-expanded", "true");

		const door = page.getByTestId("nav-settings");
		await door.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("pages-back")).toBeVisible();
		await expect(page.getByTestId("sidebar")).toBeHidden();
		await page.getByTestId("pages-back").click();

		await expect(page).toHaveURL(/\/new$/);
		await expect(settled).toHaveAttribute("aria-expanded", "true");
		await expect(threads).toHaveCount(30);
		// The New thread page takes the focus itself, so the door does not.
		await expect(page.getByTestId("composer-input")).toBeFocused();
	});

	test("Back by the button returns focus to the Settings door on a page with no message box", async ({
		page,
	}) => {
		await openSettingsFromMissingThread(page);
		await page.getByTestId("pages-back").click();
		await expect(page).toHaveURL(new RegExp(`${MISSING_THREAD}$`));
		await expect(page.getByTestId("nav-settings")).toBeFocused();
	});

	test("Back by Escape returns focus to the Settings door on a page with no message box", async ({
		page,
	}) => {
		await openSettingsFromMissingThread(page);
		await page.keyboard.press("Escape");
		await expect(page).toHaveURL(new RegExp(`${MISSING_THREAD}$`));
		await expect(page.getByTestId("nav-settings")).toBeFocused();
	});

	test("Settings pressed while the page is still loading goes Back to that page, not to New thread", async ({
		page,
	}) => {
		// The layout gives its first-run question 3 s; stretched, only this test ends the wait.
		await page.addInitScript(() => {
			const real = window.setTimeout.bind(window);
			window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: []) =>
				real(run, ms === 3_000 ? 600_000 : ms, ...rest)) as typeof setTimeout;
		});
		let release = () => {};
		const released = new Promise<void>((r) => {
			release = r;
		});
		let ask = () => {};
		const asked = new Promise<void>((r) => {
			ask = r;
		});
		await page.route(
			(url) => url.pathname === "/api/projects/import/available",
			async (route) => {
				ask();
				await released;
				await route.continue();
			},
		);

		await page.goto(MISSING_THREAD);
		await asked;
		// The thread list draws once the app is live, so the door is a working link by then.
		await expect(page.getByTestId("thread-list")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("state-not-found")).toHaveCount(0);
		await page.getByTestId("nav-settings").click();
		await expect(page).toHaveURL(/\/settings$/);
		await expect(page.getByTestId("pages-back")).toHaveCount(0);
		release();
		await page.getByTestId("pages-back").click();

		await expect(page).toHaveURL(new RegExp(`${MISSING_THREAD}$`));
		await expect(page.getByTestId("state-not-found")).toContainText(
			"No thread here.",
		);
	});

	test("searching Settings lights no page, and clearing lights the open one again", async ({
		page,
	}) => {
		await page.goto("/settings?tab=appearance");
		const sections = page.getByTestId("settings-sections");
		const lit = sections.locator("[aria-current]");
		await expect(lit).toHaveText(["Appearance"], { timeout: 15_000 });
		const search = page.getByTestId("settings-search");
		await search.fill("theme");
		await expect(page.getByTestId("settings-results")).toBeVisible();
		await expect(lit).toHaveCount(0);
		await search.fill("");
		await expect(lit).toHaveText(["Appearance"]);
	});

	test("Enter in the search box opens the first result's page and focuses its title", async ({
		page,
	}) => {
		await page.goto("/settings?tab=appearance");
		const search = page.getByTestId("settings-search");
		await search.fill("branch");
		// The first of the two rows "branch" finds, on the Runs page.
		await expect(
			page.getByTestId("settings-result").first().getByRole("link"),
		).toHaveText("Workspace branch");
		await search.press("Enter");

		await expect(page).toHaveURL(/\/settings\?tab=runs$/);
		const title = page.getByTestId("settings-title");
		await expect(title).toHaveText("Runs");
		await expect(title).toBeFocused();
	});

	test("clearing the search box by keyboard keeps focus in the box", async ({
		page,
	}) => {
		await page.goto("/settings?tab=appearance");
		const search = page.getByTestId("settings-search");
		await search.fill("branch");
		await expect(page.getByTestId("settings-results")).toBeVisible();
		// Keys go to whatever has focus, so nothing here puts it back in the box.
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.press("Backspace");

		await expect(search).toHaveValue("");
		await expect(page.getByTestId("settings-results")).toHaveCount(0);
		await expect(search).toBeFocused();
	});
});

const PROJECT = "f7777777-7777-4777-8777-777777777777";

/** One project, `workbench`, with one of the three threads on it. */
async function serveProject(page: Page) {
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					units: Array.from({ length: 3 }, (_, i) => ({
						section: "active",
						threads: [
							{
								...threadRow(i, "active"),
								...(i === 1 ? { repositoryId: PROJECT } : {}),
							},
						],
					})),
					nextCursor: null,
					counts: { needs: 0, active: 3, settled: 0 },
				}),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api/repositories/${PROJECT}`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					id: PROJECT,
					fullName: "workbench",
					url: "C:/work/workbench",
					subPath: null,
					iconUrl: null,
					sourceKind: "folder",
					plain: false,
					missing: false,
					services: [],
					syncError: null,
					syncBranch: "main",
					syncHead: null,
				}),
			}),
	);
}

for (const [screen, width, holds, hide] of [
	["a wide window", 1440, "sidebar", false],
	["a wide window whose sidebar was hidden", 1440, "sidebar", true],
	["a narrow window", 1024, "threads-sheet", false],
	["a phone", 390, "phone-menu", false],
] as const)
	test(`Threads on a project's page shows that project's threads on ${screen}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		await serveProject(page);
		if (hide) {
			await page.goto("/new");
			// The list draws once the app is live, so the button works by then.
			await expect(page.getByTestId("thread-row")).toHaveCount(3);
			await page.getByTestId("sidebar-hide").click();
			await expect(page.getByTestId("sidebar")).toHaveCount(0);
		}
		await page.goto(`/projects/${PROJECT}`);
		await expect(page.getByTestId("project-name")).toHaveText("workbench");
		await expect(page.getByTestId("composer-input")).toHaveCount(0);
		await page.getByTestId("project-go-threads").click();

		await expect(page).toHaveURL(new RegExp(`/new\\?project=${PROJECT}$`));
		const list = page.getByTestId(holds);
		await expect(list.getByTestId("project-filter-name")).toHaveText(
			"workbench",
		);
		await expect(list.getByTestId("thread-row")).toHaveCount(1);
		await expect(list.getByTestId("thread-row")).toHaveAttribute(
			"data-id",
			threadRow(1, "active").id,
		);
		await list.getByTestId("project-filter-clear").click();
		await expect(list.getByTestId("thread-row")).toHaveCount(3);
	});

test("a page's title stays in line with its rows when the sidebar was hidden", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 844 });
	await serveFeed(page);
	await page.goto("/new");
	await expect(page.getByTestId("thread-row").first()).toBeVisible();
	await page.getByTestId("sidebar-hide").click();
	await expect(page.getByTestId("sidebar")).toHaveCount(0);
	await page.goto("/settings");
	await expect(page.getByTestId("settings-title")).toHaveText("General");
	await expect(page.getByTestId("page-header")).toHaveCSS(
		"padding-left",
		"0px",
	);
});

test.describe("the managing pages' widths", () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test("General, a project and a schedule share a 232 px list and stand at a thread's width and place, with no picked value cut", async ({
		page,
	}) => {
		await page.goto("/settings?tab=projects&add=1");
		await page.getByTestId("add-project-source").fill(process.cwd());
		await page.getByTestId("add-project-submit").click();
		await expect(page.getByTestId("project-page")).toBeVisible();
		const project = new URL(page.url()).pathname;
		const made = await page.request.post("/api/schedules", {
			data: {
				name: "Width check",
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
		for (const path of ["/settings?tab=general", project, `/schedules/${id}`]) {
			await page.goto(path);
			await expect(page.getByTestId("page-header")).toBeVisible({
				timeout: 15_000,
			});
			const box = (id: string) => page.getByTestId(id).boundingBox();
			// A thread's column: 760 px in the middle of what its 320 px sidebar leaves.
			expect
				.soft(await box("page-header"), path)
				.toMatchObject({ x: 500, width: 760 });
			expect.soft((await box("pages-column"))?.width, path).toBe(232);
			// Each picked value shows whole beside its chevron.
			const cut = await page
				.locator("main [role=combobox] > span")
				.evaluateAll((els) =>
					els
						.filter((e) => e.scrollWidth > e.clientWidth)
						.map((e) => e.textContent),
				);
			expect.soft(cut, path).toEqual([]);
		}
		await page.request.delete(`/api/schedules/${id}`);
	});
});

test.describe("Settings on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test("opening a page from the list by Enter focuses its title", async ({
		page,
	}) => {
		await page.goto("/settings");
		const row = page.getByTestId("settings-section-appearance");
		await row.focus();
		await page.keyboard.press("Enter");

		await expect(page).toHaveURL(/\/settings\?tab=appearance$/);
		const title = page.getByTestId("settings-title");
		await expect(title).toHaveText("Appearance");
		await expect(title).toBeFocused();
	});
});
