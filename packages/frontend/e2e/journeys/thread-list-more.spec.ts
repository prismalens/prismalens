// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
/**
 * Thread list journeys (more) (#1020): the sidebar's Waiting for you and
 * Recents, its doors, a case's threads as rows of their own, and the Threads
 * page's filters.
 */
import { openNewThread } from "../new-thread";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";

const RUN_ID = "f6666666-6666-4666-8666-666666666666";
const id = (n: number) =>
	`f9999999-9999-4999-8999-${String(n).padStart(12, "0")}`;

const threadRow = (over: Record<string, unknown> = {}) => ({
	id: RUN_ID,
	incidentId: null,
	serviceId: null,
	scheduleId: null,
	repositoryId: null,
	subject: "none",
	status: "completed",
	kind: "chat",
	title: "Why does checkout cache miss",
	accessLevel: null,
	harness: null,
	model: null,
	effort: null,
	startedAt: null,
	completedAt: new Date().toISOString(),
	summary: null,
	rootCause: null,
	rootCauseCategory: null,
	error: null,
	awaitingApprovalAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	section: "active",
	lastActivityAt: new Date().toISOString(),
	lastVisitedAt: null,
	settledAt: null,
	unseen: false,
	latestText: "It misses after the nightly flush",
	projectName: null,
	titleSetBy: null,
	serviceName: null,
	...over,
});
type Row = ReturnType<typeof threadRow>;
interface Unit {
	section: string;
	threads: Row[];
}

/** Serves GET /threads/feed from whatever `units` returns for the request. */
async function serveFeed(
	page: Page,
	units: (params: URLSearchParams) => Unit[],
) {
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		async (route) => {
			const list = units(new URL(route.request().url()).searchParams);
			const count = (s: string) => list.filter((u) => u.section === s).length;
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					units: list,
					nextCursor: null,
					counts: {
						needs: count("needs"),
						working: count("working"),
						active: count("active"),
						settled: count("settled"),
					},
				}),
			});
		},
	);
}
const single = (rows: Row[]): Unit[] =>
	rows.map((r) => ({ section: r.section, threads: [r] }));

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
// Home claims the path /new; with exactly one project it also writes ?project=<id> to the address.
const WHOAMI = "/api/operator/whoami";
const HOME_URL = /\/new(\?project=[0-9a-f-]{36})?$/;

/** The list renders only once the app has hydrated and read the feed, so keys and clicks land. */
const hydrated = (page: Page) =>
	expect(page.getByTestId("thread-list")).toBeVisible();

test.describe("#1020 — thread list journeys (more)", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	// The sidebar is one list: a bar that counts what needs you, Threads with Show more, and
	// Settled folded at the foot.
	test("1. Threads puts the approval first, then the failure, then the rest by last activity, 25 then Show more; the bar counts both and Settled folds at the foot", async ({
		page,
	}) => {
		const asks = threadRow({
			id: id(100),
			title: "Thread with pending approval",
			status: "running",
			completedAt: null,
			awaitingApprovalAt: new Date().toISOString(),
			section: "needs",
			lastActivityAt: ago(30 * MIN),
		});
		const live = threadRow({
			id: id(101),
			title: "Live running thread",
			status: "running",
			completedAt: null,
			lastActivityAt: ago(1 * MIN),
			section: "working",
		});
		const failed = threadRow({
			id: id(102),
			title: "Failed thread",
			status: "failed",
			section: "needs",
			lastActivityAt: ago(2 * MIN),
		});
		const settled = threadRow({
			id: id(103),
			title: "Quiet settled thread",
			section: "settled",
			settledAt: ago(60 * MIN),
			lastActivityAt: ago(3 * MIN),
		});
		const older = Array.from({ length: 24 }, (_, i) =>
			threadRow({
				id: id(i),
				title: `Older thread ${i}`,
				lastActivityAt: ago((10 + i) * MIN),
			}),
		);
		await serveFeed(page, () =>
			single([...older, settled, failed, asks, live]),
		);

		await page.goto("/new");
		const list = page.getByTestId("thread-list");
		const threads = list.getByTestId("thread-section-threads");
		const rows = threads.getByTestId("thread-row");
		// 27 are not settled: 25 are drawn, then Show 2 more.
		await expect(rows).toHaveCount(25);
		for (const [at, n, state] of [
			[0, 100, "approval"],
			[1, 102, "failed"],
			[2, 101, "working"],
			[3, 0, "done"],
		] as const) {
			await expect(rows.nth(at)).toHaveAttribute("data-id", id(n));
			await expect(rows.nth(at)).toHaveAttribute("data-state", state);
			await expect(rows.nth(at)).toHaveAttribute("href", `/threads/${id(n)}`);
		}
		await expect(threads.locator(`[data-id="${id(103)}"]`)).toHaveCount(0);
		const more = threads.getByTestId("threads-show-more");
		await expect(more).toHaveText("Show 2 more");
		await more.click();
		await expect(rows).toHaveCount(27);
		await expect(more).toHaveCount(0);

		// Settled is folded at the foot with its count, and opens to the settled thread.
		const settledGroup = list.getByTestId("thread-section-settled");
		await expect(settledGroup.getByTestId("settled-toggle")).toContainText(
			"Settled1",
		);
		await expect(settledGroup.getByTestId("thread-row")).toHaveCount(0);
		await settledGroup.getByTestId("settled-toggle").click();
		await expect(settledGroup.getByTestId("thread-row")).toHaveAttribute(
			"data-id",
			id(103),
		);
	});

	test("1b. Closed, Settled stays at the foot of the list while the rows scroll above it; opened, its threads are in sight", async ({
		page,
	}) => {
		await serveFeed(page, () =>
			single([
				...Array.from({ length: 25 }, (_, i) =>
					threadRow({ id: id(300 + i), title: `Open thread ${i}` }),
				),
				threadRow({
					id: id(400),
					title: "Finished long ago",
					section: "settled",
					completedAt: ago(60 * MIN),
					settledAt: ago(30 * MIN),
					lastActivityAt: ago(60 * MIN),
				}),
			]),
		);
		await page.goto("/new");
		const list = page.getByTestId("thread-list");
		const toggle = list.getByTestId("settled-toggle");
		await expect(list.getByTestId("thread-row")).toHaveCount(25);
		/** How far the closed line ends from the foot of what scrolls, with the list scrolled to `part` of its way. */
		const gapAt = (part: number) =>
			toggle.evaluate((el, part) => {
				let box = el.parentElement;
				while (box && getComputedStyle(box).overflowY !== "auto")
					box = box.parentElement;
				if (!box) throw new Error("the list has no scroll container");
				const way = box.scrollHeight - box.clientHeight;
				if (way < 200) throw new Error(`the list scrolls only ${way} px`);
				box.scrollTop = way * part;
				return Math.round(
					box.getBoundingClientRect().bottom -
						el.getBoundingClientRect().bottom,
				);
			}, part);
		expect([await gapAt(0), await gapAt(0.5), await gapAt(1)]).toEqual([
			0, 0, 0,
		]);

		await gapAt(0);
		await toggle.click();
		await expect(
			list.getByTestId("thread-section-settled").getByTestId("thread-row"),
		).toBeInViewport({ ratio: 1 });
		await expect(toggle).toBeInViewport({ ratio: 1 });
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(await gapAt(0)).toBe(0);
	});

	test("2. A settled thread is off Threads, and new activity brings it back at the top as working", async ({
		page,
	}) => {
		let hasNewActivity = false;
		const threadId = id(200);
		await serveFeed(page, () =>
			single([
				threadRow({
					id: id(201),
					title: "Recent other thread",
					lastActivityAt: ago(5 * MIN),
				}),
				threadRow({
					id: threadId,
					title: "Checkout latency investigation",
					section: hasNewActivity ? "working" : "settled",
					status: hasNewActivity ? "running" : "completed",
					completedAt: hasNewActivity ? null : ago(60 * MIN),
					settledAt: ago(30 * MIN),
					lastActivityAt: hasNewActivity ? ago(0) : ago(60 * MIN),
				}),
			]),
		);

		await page.goto("/new");
		const rows = page
			.getByTestId("thread-section-threads")
			.getByTestId("thread-row");
		// Settled, it is off Threads.
		await expect(rows).toHaveCount(1);
		await expect(rows.nth(0)).toHaveAttribute("data-id", id(201));

		hasNewActivity = true;
		await page.reload();

		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0)).toHaveAttribute("data-id", threadId);
		await expect(rows.nth(0)).toHaveAttribute("data-state", "working");
		await expect(rows.nth(0)).toContainText("Checkout latency investigation");
	});

	test("3. The palette narrows by typing and holds no filters; the sidebar's search keeps the rows that hold every word, in place, and clearing it restores them", async ({
		page,
	}) => {
		const rows = [
			threadRow({
				id: id(301),
				title: "Alpha chat on repo one",
				status: "running",
				completedAt: null,
				section: "working",
				lastActivityAt: ago(30 * MIN),
			}),
			threadRow({
				id: id(302),
				title: "Beta investigation on repo two",
				kind: "report",
				lastActivityAt: ago(60 * MIN),
			}),
			threadRow({
				id: id(303),
				title: "Gamma scheduled check",
				lastActivityAt: ago(90 * MIN),
			}),
		];
		await serveFeed(page, (params) => {
			const search = params.get("search")?.toLowerCase();
			return single(
				rows.filter((r) => !search || r.title.toLowerCase().includes(search)),
			);
		});

		await page.goto("/new");
		await hydrated(page);
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("thread-search")).toBeVisible();
		const results = page.getByTestId("thread-search-result");
		await expect(results).toHaveCount(3);
		await expect(page.getByTestId("thread-search-filters")).toHaveCount(0);
		await page.getByTestId("thread-search-input").fill("Alpha");
		await expect(results).toHaveCount(1);
		await expect(results).toHaveText(/Alpha chat/);
		await page.getByTestId("thread-search-input").fill("");
		await expect(results).toHaveCount(3);
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("thread-search")).toHaveCount(0);

		const titles = page.getByTestId("thread-list").getByTestId("thread-row");
		await expect(titles).toHaveText([
			"Alpha chat on repo one",
			"Beta investigation on repo two",
			"Gamma scheduled check",
		]);
		const search = page.getByTestId("list-search");
		await search.fill("repo TWO");
		await expect(titles).toHaveText(["Beta investigation on repo two"]);
		// A state is a word the row holds, so it narrows the list too.
		await search.fill("working");
		await expect(titles).toHaveText(["Alpha chat on repo one"]);
		await search.press("Escape");
		await expect(search).toHaveValue("");
		await expect(titles).toHaveCount(3);
		// Down goes to the first row it kept, the clear button back to an empty field, and a second Esc out.
		await search.fill("repo");
		await search.press("ArrowDown");
		await expect(titles.first()).toBeFocused();
		await page.getByTestId("list-search-clear").click();
		await expect(search).toHaveValue("");
		await expect(search).toBeFocused();
		await search.press("Escape");
		await expect(search).not.toBeFocused();
		await expect(page).toHaveURL(HOME_URL);
	});

	// #1101's list is flat (sheet §1): a case's threads are rows of their own, not one block.
	test("4. A case's threads list as rows of their own, by last activity, each titled by itself and opening its own thread", async ({
		page,
	}) => {
		const INCIDENT_ID = "b0111111-1111-4111-8111-111111111111";
		const t1 = threadRow({
			id: id(401),
			incidentId: INCIDENT_ID,
			title: "Root cause analysis",
			triggerType: "auto_critical",
			status: "running",
			completedAt: null,
			section: "working",
			lastActivityAt: ago(1 * MIN),
		});
		const t2 = threadRow({
			id: id(402),
			incidentId: INCIDENT_ID,
			title: "Mitigation run",
			lastActivityAt: ago(5 * MIN),
		});
		await serveFeed(page, () => [
			{
				section: "active",
				incident: {
					id: INCIDENT_ID,
					number: 99,
					title: "Gateway 502 spike",
					severity: "critical",
					status: "investigating",
				},
				threads: [t1, t2],
			},
			...single([
				threadRow({
					id: id(403),
					title: "A plain thread",
					lastActivityAt: ago(2 * MIN),
				}),
			]),
		]);

		await page.goto("/new");
		const rows = page
			.getByTestId("thread-section-threads")
			.getByTestId("thread-row");
		const at = (n: number) => "/threads/" + id(n);
		// By last activity: the case's first run, the plain thread, then the case's other run.
		await expect(rows).toHaveCount(3);
		await expect(rows.nth(0)).toHaveAttribute("data-id", id(401));
		await expect(rows.nth(0)).toHaveAttribute("href", at(401));
		await expect(rows.nth(0)).toHaveAttribute("data-state", "working");
		await expect(rows.nth(0)).toHaveText("Root cause analysis");
		await expect(rows.nth(1)).toHaveAttribute("href", `/threads/${id(403)}`);
		await expect(rows.nth(2)).toHaveAttribute("href", at(402));
		await expect(rows.nth(2)).toHaveText("Mitigation run");
		await expect(page.getByTestId("thread-unit")).toHaveCount(0);
		await expect(page.getByTestId("thread-incident-chip")).toHaveCount(0);
		await rows.nth(0).click();
		await expect(page).toHaveURL(at(401));
	});

	test("Settings stays below the list and Alt H or Ctrl Shift O opens Home", async ({
		page,
	}) => {
		// The Threads page is gone (#1101 sheet §1): /threads lands on Home, the list is the sidebar.
		await page.goto("/threads");
		await expect(page).toHaveURL(HOME_URL);
		const sidebar = page.getByTestId("sidebar");
		await expect(sidebar).toBeVisible();
		// Projects and Triggers are Settings pages, not doors; the mark is the way Home.
		const doors: [string, RegExp][] = [
			["nav-settings", /\/settings/],
			["nav-home", HOME_URL],
			["nav-new", HOME_URL],
		];
		for (const [door] of doors)
			await expect(sidebar.getByTestId(door)).toBeVisible();
		// The list has its own search, so Search's icon belongs to the rail.
		await expect(sidebar.getByTestId("list-search")).toBeVisible();
		await expect(sidebar.getByTestId("nav-search")).toBeHidden();
		await expect(sidebar.getByTestId("nav-automation")).toHaveCount(0);
		await expect(sidebar.getByTestId("nav-projects")).toHaveCount(0);
		// At full width the list is in the sidebar, so its rail door stays hidden.
		await expect(sidebar.getByTestId("nav-threads")).toBeHidden();
		await expect(sidebar.getByTestId("nav-incidents")).toBeHidden();
		await expect(sidebar.getByTestId("nav-alerts")).toHaveCount(0);
		// Settings sits at the foot, below the list.
		const settingsBox = await sidebar.getByTestId("nav-settings").boundingBox();
		const listBox = await sidebar.getByTestId("thread-list").boundingBox();
		expect(settingsBox?.y ?? 0).toBeGreaterThan(listBox?.y ?? 0);
		await expect(sidebar.getByTestId("nav-home")).toHaveAttribute(
			"aria-current",
			"page",
		);
		for (const [door, url] of doors.slice(0, 2)) {
			await sidebar.getByTestId(door).click();
			await expect(page).toHaveURL(url);
		}
		await page.goto("/settings");
		await openNewThread(page);

		await page.goto("/settings");
		await expect(page.getByTestId("settings-sections")).toBeVisible();
		await page.keyboard.press("Alt+h");
		await expect(page).toHaveURL(HOME_URL);
		// Ctrl Shift O opens Home
		await page.goto("/settings");
		await expect(page.getByTestId("thread-list")).toBeVisible();
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await page.keyboard.press("Control+Shift+O");
		await expect(page).toHaveURL(HOME_URL);
		await expect(page.getByTestId("new-thread-page")).toBeVisible({
			timeout: 15_000,
		});
	});

	test("6. The list is read-only safe: a thread title containing <img src=x onerror=alert(1)> renders as plain text", async ({
		page,
	}) => {
		let dialogFired = false;
		page.on("dialog", (dialog) => {
			dialogFired = true;
			void dialog.dismiss();
		});
		const xss = "<img src=x onerror=alert(1)>";
		await serveFeed(page, () => single([threadRow({ title: xss })]));

		await page.goto("/new");
		await expect(page.getByTestId("thread-row")).toHaveText(xss);
		// The Threads page is gone (#1101 sheet §1); the palette is the other place a title shows.
		await hydrated(page);
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("thread-search-result")).toContainText(xss);
		await expect(page.locator("img[src='x']")).toHaveCount(0);
		expect(dialogFired).toBe(false);
	});

	test("7. Archiving a row from the keyboard takes it off at once with an Undo, and leaves focus on the next row", async ({
		page,
	}) => {
		const rows = [1, 2, 3].map((n) =>
			threadRow({
				id: id(700 + n),
				title: `Row ${n}`,
				unseen: false,
				lastActivityAt: ago(n * MIN),
			}),
		);
		let archived = false;
		await serveFeed(page, () =>
			single(archived ? rows.filter((r) => r.id !== id(702)) : rows),
		);
		await page.route(
			(url) => url.pathname === `/api/threads/${id(702)}/archive`,
			async (route) => {
				archived = (route.request().postDataJSON() as { on: boolean }).on;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: "{}",
				});
			},
		);
		await page.goto("/settings");
		await hydrated(page);
		const titles = page.getByTestId("thread-list").getByTestId("thread-row");
		await expect(titles).toHaveText(["Row 1", "Row 2", "Row 3"]);
		// The row's menu code lands after first content; the row carries its surface from then on.
		await expect(
			page.locator(
				'[data-testid="thread-row-wrap"][data-surface="thread.row"]',
			),
		).toHaveCount(3);
		await titles.nth(1).focus();
		await page.keyboard.press("Shift+F10");
		await page
			.getByRole("menuitem", { name: "Archive", exact: true })
			.press("Enter", { timeout: 10_000 });
		await expect(titles).toHaveText(["Row 1", "Row 3"]);
		await expect(titles.nth(1)).toBeFocused();
		await page.getByTestId("archive-undo").click();
		await expect(titles).toHaveText(["Row 1", "Row 2", "Row 3"]);
	});

	test("8. A slow link shows the page is coming, then says it is still loading, and moves nothing when it stops", async ({
		page,
	}) => {
		let let_in = () => {};
		const open = new Promise<void>((done) => {
			let_in = done;
		});
		let answer = () => {};
		const answered = new Promise<void>((done) => {
			answer = done;
		});
		await page.route(
			(url) => url.pathname === WHOAMI,
			async (route) => {
				await open;
				await route.fallback();
			},
		);
		await page.route(
			(url) => url.pathname === "/api/threads/feed",
			async (route) => {
				await answered;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						units: single([threadRow({ id: id(801), title: "Here at last" })]),
						nextCursor: null,
						counts: { needs: 0, working: 0, active: 1, settled: 0 },
					}),
				});
			},
		);
		await page.goto("/settings", { waitUntil: "commit" });
		await expect(page.getByTestId("state-loading").first()).toBeVisible({
			timeout: 30_000,
		});
		let_in();
		const heading = page.getByTestId("settings-sections");
		await expect(heading).toBeVisible({ timeout: 30_000 });
		const before = await heading.boundingBox();
		const slow = page.getByTestId("slow-line");
		await expect(slow).toHaveText("Slow connection, still loading", {
			timeout: 15_000,
		});
		expect(await heading.boundingBox()).toEqual(before);
		answer();
		await expect(
			page.getByTestId("thread-list").getByTestId("thread-row"),
		).toHaveText("Here at last");
		await expect(slow).toHaveCount(0);
	});
});
