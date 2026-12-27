// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

/**
 * The sidebar's thread list, Home and the Search palette (#1020): starting a
 * thread, settling, renaming and stopping from a row, and reaching places.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";

const THREAD_ID = "f5555555-5555-4555-8555-555555555555";
const RUN_ID = "f6666666-6666-4666-8666-666666666666";

async function addProject(page: Page): Promise<string> {
	await page.goto("/settings?tab=projects&add=1");
	await page.getByTestId("add-project-source").fill(process.cwd());
	await page.getByTestId("add-project-submit").click();
	await expect(page.getByTestId("project-page")).toBeVisible();
	return page.url().split("/projects/")[1] ?? "";
}

/** Answers POST /threads and records what the page sent. */
async function captureStart(page: Page): Promise<Record<string, unknown>[]> {
	const started: Record<string, unknown>[] = [];
	await page.route(
		(url) => url.pathname === "/api/threads",
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			started.push(route.request().postDataJSON() as Record<string, unknown>);
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					threadId: THREAD_ID,
					jobId: "job-list-1",
					queued: true,
				}),
			});
		},
	);
	return started;
}

const threadRow = (over: Record<string, unknown> = {}) => ({
	id: RUN_ID,
	scheduleId: null,
	repositoryId: null,
	subject: "none",
	status: "completed",
	title: "Why does checkout cache miss",
	accessLevel: null,
	harness: null,
	model: null,
	effort: null,
	startedAt: null,
	completedAt: new Date().toISOString(),
	summary: null,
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
	unseen: true,
	latestText: "It misses after the nightly flush",
	projectName: null,
	titleSetBy: null,
	serviceName: null,
	...over,
});
type Row = ReturnType<typeof threadRow>;

/** Serves GET /threads/feed: one unit per row, from whatever `rows` returns for the request. */
async function serveFeed(
	page: Page,
	rows: (params: URLSearchParams) => Row[],
	nextCursor: (params: URLSearchParams) => number | null = () => null,
) {
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		async (route) => {
			const params = new URL(route.request().url()).searchParams;
			const list = rows(params);
			const count = (s: string) => list.filter((r) => r.section === s).length;
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					units: list.map((r) => ({
						section: r.section,
						threads: [r],
					})),
					nextCursor: nextCursor(params),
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

/** A sidebar row's link says its title and nothing else. */
const rowTitle = (page: Page) => page.getByTestId("thread-row");

const ASKS = {
	asks: [
		{
			ask: {
				askId: "f7777777-7777-4777-8777-777777777777",
				threadId: RUN_ID,
				kind: "permission",
				requiresHost: false,
				source: { kind: "agent" },
				title: "Restart the cache",
				openedAt: new Date().toISOString(),
				permission: { toolKind: "execute", options: [] },
			},
			ended: false,
			accessLevel: null,
		},
	],
};
/** The one open ask, an approval on the row's thread. */
const serveAsk = (page: Page) =>
	page.route(
		(url) => url.pathname === "/api/threads/asks",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(ASKS),
			}),
	);

/** The list renders only once the app has hydrated and read the feed, so keys and clicks land. */
const hydrated = (page: Page) =>
	expect(page.getByTestId("thread-list")).toBeVisible();

test.describe("#1020 — thread list and Home", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("a. New on a project starts the thread there and opens its page", async ({
		page,
	}) => {
		const started = await captureStart(page);
		const projectId = await addProject(page);
		// The project's page takes the whole window, so New is back on the sidebar's pages.
		await page.goto("/new");
		await hydrated(page);
		// New thread asks where first (#1101): the projects, then No project and Add project.
		await page.getByTestId("nav-new").click();
		const picker = page.getByRole("dialog", { name: "New thread in" });
		await expect(picker.getByPlaceholder("New thread in…")).toBeFocused();
		await expect(picker.getByRole("option").last()).toHaveText("Add project");
		await expect(
			picker.getByRole("option", { name: "No project" }),
		).toBeVisible();
		await page.keyboard.type("no such project");
		await expect(picker.getByText("No match", { exact: true })).toBeVisible();
		await page.keyboard.press("Control+a");
		await page.keyboard.press("Backspace");
		await page.getByTestId(`new-in-${projectId}`).click();
		await expect(page.getByTestId("home")).toBeVisible({ timeout: 15_000 });
		await expect(page).toHaveURL(new RegExp(`project=${projectId}`));
		await page.getByTestId("composer-input").fill("Tidy the retry helper");
		// Send waits for the project's branch and worktrees, which a repository with many reads slowly.
		await expect(page.getByTestId("composer-send")).toBeEnabled();
		await page.getByTestId("composer-input").press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		expect(started[0]).toMatchObject({
			subject: { kind: "project", repositoryId: projectId },
			text: "Tidy the retry helper",
		});
	});

	test("a2. The narrow sidebar and the phone's strip ask the same, and the open thread's project comes first", async ({
		page,
	}) => {
		const projectId = await addProject(page);
		await serveFeed(page, () => [
			threadRow({ repositoryId: projectId, projectName: "acme/shop" }),
		]);
		for (const [width, button] of [
			[1000, "nav-new"],
			[390, "strip-new"],
		] as const) {
			await page.setViewportSize({ width, height: 844 });
			await page.goto(`/threads/${RUN_ID}`);
			await expect(page.getByTestId(button)).toHaveAttribute(
				"aria-haspopup",
				"dialog",
				{ timeout: 15_000 },
			);
			await page.getByTestId(button).click();
			const first = page.getByTestId("new-in").getByRole("option").first();
			await expect(first).toHaveAttribute("data-testid", `new-in-${projectId}`);
			await page.keyboard.press("Enter");
			await expect(page).toHaveURL(new RegExp(`/new\\?project=${projectId}`));
		}
	});

	test("b. /threads/new leads to Home's box, keeping its subject", async ({
		page,
	}) => {
		await page.goto("/threads/new?none=true");
		await expect(page).toHaveURL(/\/new\?none=true$/);
		await expect(page.getByTestId("new-thread-page")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("composer-input")).toBeVisible();
	});

	test("c. a thread settles from its row, and Undo pressed before Settle answers brings it back", async ({
		page,
	}) => {
		let settledAt: string | null = null;
		const settles: unknown[] = [];
		await serveFeed(page, () => [
			threadRow(
				settledAt !== null
					? { section: "settled", unseen: false, settledAt }
					: {},
			),
		]);
		let answer = () => {};
		const answered = new Promise<void>((r) => {
			answer = r;
		});
		await page.route(
			(url) => url.pathname === `/api/threads/${RUN_ID}/settle`,
			async (route) => {
				const body = route.request().postDataJSON() as { settled: boolean };
				settles.push(body);
				settledAt = body.settled ? new Date().toISOString() : null;
				if (body.settled) await answered;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						ids: [RUN_ID],
						previous: body.settled ? [{ id: RUN_ID, settledAt: null }] : [],
					}),
				});
			},
		);

		await page.goto("/new");
		const recents = page.getByTestId("thread-section-threads");
		const row = recents.getByTestId("thread-row");
		await expect(row).toHaveAttribute("data-state", "done");
		await expect(row).toHaveAttribute("data-id", RUN_ID);
		await recents.getByTestId("thread-row-wrap").hover();
		await recents.getByTestId("thread-settle").click();
		// The list holds still under the pointer, so the row stays in place and wears Settled's mark.
		await expect(row).toHaveAttribute("data-state", "settled");
		await expect(page.getByTestId("settle-undo-line")).toContainText(
			"Settled Why does checkout cache miss",
		);
		await page.getByTestId("settle-undo").click();
		await expect(page.getByTestId("settle-undo")).toBeDisabled();
		// The restore needs the states Settle answers with, so nothing more is sent yet.
		expect(settles).toEqual([{ settled: true }]);
		await expect(row).toHaveAttribute("data-state", "settled");
		answer();
		await expect(row).toHaveAttribute("data-state", "done");
		await expect(page.getByTestId("settle-undo-line")).toHaveCount(0);
		// Undo sends back what Settle answered, so each thread returns exactly (#1020).
		expect(settles).toEqual([
			{ settled: true },
			{ settled: false, restore: [{ id: RUN_ID, settledAt: null }] },
		]);
	});

	// The row's Stop went with #1101's row actions; a working thread stops from its own page.
	test("c2. a live thread's Settle stands dim, says to stop the run first and sends nothing", async ({
		page,
	}) => {
		const settles: string[] = [];
		page.on("request", (r) => {
			if (r.method() !== "GET" && /\/settle$/.test(new URL(r.url()).pathname))
				settles.push(r.url());
		});
		await serveFeed(page, () => [
			threadRow({
				status: "running",
				completedAt: null,
				startedAt: new Date().toISOString(),
				unseen: false,
				section: "working",
			}),
		]);
		await page.goto("/new");
		// The message box takes focus as it loads, which closes any tip already open.
		await expect(page.getByTestId("composer-input")).toBeFocused();
		const wrap = page
			.getByTestId("thread-section-threads")
			.getByTestId("thread-row-wrap");
		await expect(wrap.getByTestId("thread-row")).toHaveAttribute(
			"data-state",
			"working",
		);
		await wrap.hover();
		await expect(wrap.getByTestId("thread-menu")).toBeEnabled();
		const settle = wrap.getByTestId("thread-settle");
		await expect(settle).toHaveAttribute("aria-disabled", "true");
		await settle.hover();
		await expect(page.getByRole("tooltip")).toHaveText("Stop the run first");
		await settle.click({ force: true });
		await expect(page.getByTestId("settle-undo-line")).toHaveCount(0);
		await expect(wrap.getByTestId("thread-row")).toHaveAttribute(
			"data-state",
			"working",
		);
		expect(settles).toEqual([]);
	});

	test("d. the list's search hands its words on to Search, which finds a thread and places by name", async ({
		page,
	}) => {
		await serveFeed(page, (params) =>
			params.get("search") === "cache" ? [threadRow()] : [],
		);
		await page.goto("/new");
		await hydrated(page);
		await page.getByTestId("list-search").fill("cache");
		await expect(page.getByTestId("list-search-none")).toHaveText(
			"No thread matches",
		);
		await page.getByTestId("list-search-all").click();
		await expect(page.getByTestId("thread-search")).toBeVisible();
		await expect(page.getByTestId("thread-search-input")).toHaveValue("cache");
		await expect(page.getByTestId("thread-search-result")).toHaveText(
			/Why does checkout cache miss/,
		);
		await page.getByTestId("thread-search-input").fill("trig");
		const triggers = page
			.getByTestId("thread-search-place")
			.filter({ hasText: "Triggers" });
		await expect(triggers).toHaveCount(1);
		await triggers.click();
		await expect(page.getByTestId("thread-search")).toHaveCount(0);
		await expect(page).toHaveURL(/\/settings\?tab=triggers$/);
	});

	// More results went with the palette's paging (#1101 category 19): one search reads 30.
	test("e. Search asks the server for the words, lists up to 30 matches, and the one waiting on you first", async ({
		page,
	}) => {
		const asked: URLSearchParams[] = [];
		await serveFeed(page, (params) => {
			if (params.get("search") !== "retry") return [];
			asked.push(params);
			return Array.from({ length: 31 }, (_, i) =>
				threadRow({
					id: `f7777777-7777-4777-8777-${String(i).padStart(12, "0")}`,
					title: `Retry thread ${i}`,
					lastActivityAt: new Date(Date.now() - i * 60_000).toISOString(),
					...(i === 30
						? {
								status: "running",
								completedAt: null,
								awaitingApprovalAt: new Date().toISOString(),
								section: "needs",
							}
						: {}),
				}),
			);
		});
		await page.goto("/new");
		await hydrated(page);
		await page.keyboard.press("Control+k");
		await page.getByTestId("thread-search-input").fill("retry");
		const results = page.getByTestId("thread-search-result");
		await expect(results).toHaveCount(30);
		await expect(results.first()).toContainText("Retry thread 30");
		await expect(results.nth(1)).toContainText("Retry thread 0");
		expect(asked.at(-1)?.get("limit")).toBe("30");
	});

	test("e2. Search lists only the threads named by the typed words until the server answers them, then what it returned", async ({
		page,
	}) => {
		const unrelated = threadRow({
			id: "f7777777-7777-4777-8777-aaaaaaaaaaaa",
			title: "Rotate the staging API keys",
			lastActivityAt: new Date().toISOString(),
		});
		const named = threadRow({
			id: "f7777777-7777-4777-8777-bbbbbbbbbbbb",
			title: "Why does checkout CACHE miss",
			lastActivityAt: new Date(Date.now() - 60_000).toISOString(),
		});
		// The server finds this one by its text, not its title.
		const byText = threadRow({
			id: "f7777777-7777-4777-8777-cccccccccccc",
			title: "Nightly flush job",
			lastActivityAt: new Date(Date.now() - 120_000).toISOString(),
		});
		let answer = () => {};
		const answered = new Promise<void>((r) => {
			answer = r;
		});
		await page.route(
			(url) => url.pathname === "/api/threads/feed",
			async (route) => {
				const search = new URL(route.request().url()).searchParams.get(
					"search",
				);
				if (search === "cache") await answered;
				const list = search === "cache" ? [named, byText] : [unrelated, named];
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						units: list.map((r) => ({
							section: r.section,
							threads: [r],
						})),
						nextCursor: null,
						counts: {
							needs: 0,
							working: 0,
							active: list.length,
							settled: 0,
						},
					}),
				});
			},
		);
		await page.goto("/new");
		await hydrated(page);
		await page.keyboard.press("Control+k");
		const results = page.getByTestId("thread-search-result");
		await expect(results).toHaveCount(2);
		await expect(results.first()).toContainText("Rotate the staging API keys");
		await page.getByTestId("thread-search-input").fill("cache");
		await expect(results).toHaveCount(1);
		await expect(results.first()).toContainText("Why does checkout CACHE miss");
		answer();
		await expect(results).toHaveCount(2);
		await expect(results.first()).toContainText("Why does checkout CACHE miss");
		await expect(results.nth(1)).toContainText("Nightly flush job");
	});

	test("f. Search opens with the sidebar hidden, reaches the terminal, and offers none on Settings", async ({
		page,
	}) => {
		await page.goto("/new");
		await hydrated(page);
		await page.getByRole("button", { name: "Hide the sidebar" }).click();
		await expect(page.getByTestId("sidebar")).toHaveCount(0);
		await expect(page.getByTestId("sidebar-show")).toBeVisible();
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("thread-search")).toBeVisible();
		// Escape reaches the dialog only once it holds focus.
		await expect(page.getByTestId("thread-search-input")).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("thread-search")).toBeHidden();
		await page.getByTestId("sidebar-show").click();

		const terminal = page
			.getByTestId("panel-bottom")
			.getByTestId("terminal-panel");
		await page.keyboard.press("Control+k");
		await page.getByTestId("thread-search-input").fill("term");
		await page.getByTestId("thread-search-action-terminal").click();
		await expect(terminal).toBeVisible();

		await page.getByTestId("nav-settings").click();
		await expect(page.getByTestId("settings-frame")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("sidebar")).toBeHidden();
		await expect(terminal).toBeHidden();
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("thread-search")).toBeVisible();
		// An action that is offered proves the list is drawn before the absent one is read.
		await page.getByTestId("thread-search-input").fill("sheet");
		await expect(page.getByTestId("thread-search-action-help")).toBeVisible();
		await page.getByTestId("thread-search-input").fill("terminal");
		await expect(page.getByTestId("thread-search-action-help")).toBeHidden();
		await expect(page.getByTestId("thread-search-action-terminal")).toHaveCount(
			0,
		);
	});

	test("h. Settings sets how many quiet days settle a thread", async ({
		page,
	}) => {
		await page.goto("/new");
		await hydrated(page);
		await page.getByTestId("nav-settings").click();
		const days = page.getByTestId("general-settle-days");
		await expect(days).toHaveText(/7 days/);
		await days.click();
		await page.getByRole("option", { name: "3 days" }).click();
		await expect(days).toHaveText(/3 days/);
		await page.reload();
		await expect(page.getByTestId("general-settle-days")).toHaveText(/3 days/);
		await page.getByTestId("general-settle-days").click();
		await page.getByRole("option", { name: "7 days" }).click();
		await expect(page.getByTestId("general-settle-days")).toHaveText(/7 days/);
	});

	test("i. Rename from a row keeps the typed name as plain text", async ({
		page,
	}) => {
		let title = "Why does checkout cache miss";
		const sent: unknown[] = [];
		await serveFeed(page, () => [threadRow({ title, unseen: false })]);
		await page.route(
			(url) => url.pathname === `/api/threads/${RUN_ID}/title`,
			async (route) => {
				const body = route.request().postDataJSON() as { title: string };
				sent.push(body);
				title = body.title;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ id: RUN_ID, title }),
				});
			},
		);
		await page.goto("/new");
		// Rename is the first row of the row's ⋯ menu (#1101 category 1).
		const rename = async () => {
			// The row's menus load after first paint and their arrival remounts the row (#1154):
			// a menu opened before then is torn down, so act once the row's surface is in place.
			const row = page
				.locator('[data-testid="thread-row-wrap"][data-surface="thread.row"]')
				.first();
			const menu = row.getByTestId("thread-menu");
			await expect(menu).toBeEnabled();
			await row.hover();
			await menu.click();
			await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
		};
		await rename();
		const input = page.getByTestId("thread-rename-input");
		await expect(input).toBeFocused();
		await input.fill("<b>Cache</b> misses");
		await input.press("Enter");
		await expect(rowTitle(page).first()).toHaveText("<b>Cache</b> misses");
		await expect(page.getByTestId("thread-row").locator("b")).toHaveCount(0);
		expect(sent).toEqual([{ title: "<b>Cache</b> misses" }]);
		await rename();
		await page.getByTestId("thread-rename-input").fill("dropped");
		await page.getByTestId("thread-rename-input").press("Escape");
		await expect(rowTitle(page).first()).toHaveText("<b>Cache</b> misses");
		expect(sent).toHaveLength(1);
	});

	test("i2. a row shows OpenCode's mark whole, in the 14 by 14 box every row mark has", async ({
		page,
	}) => {
		await serveFeed(page, () => [threadRow({ harness: "opencode" })]);
		await page.goto("/new");
		const mark = page
			.getByTestId("row-badge-agent")
			.and(page.getByRole("img", { name: "OpenCode" }))
			.getByTestId("agent-logo");
		await expect(mark).toBeVisible({ timeout: 15_000 });
		// What is left of the mark once every box around it that hides its overflow has cut it.
		const shown = await mark.evaluate((el) => {
			let { left, top, right, bottom } = el.getBoundingClientRect();
			for (let up = el.parentElement; up; up = up.parentElement) {
				const { overflowX, overflowY } = getComputedStyle(up);
				if (overflowX === "visible" && overflowY === "visible") continue;
				const box = up.getBoundingClientRect();
				left = Math.max(left, box.left);
				top = Math.max(top, box.top);
				right = Math.min(right, box.right);
				bottom = Math.min(bottom, box.bottom);
			}
			return { width: right - left, height: bottom - top };
		});
		expect(shown).toEqual({ width: 14, height: 14 });
	});

	test("i3. a read row's agent mark shows on hover and on keyboard focus, and the row stays put", async ({
		page,
	}) => {
		await serveFeed(page, () => [
			threadRow({ harness: "claude-code", unseen: false }),
		]);
		await page.goto("/new");
		await expect(page.getByTestId("composer-input")).toBeFocused();
		const row = page.getByTestId("thread-row-wrap");
		const mark = row.getByTestId("row-badge-agent");
		const boxes = () =>
			row.evaluate((el) =>
				[
					el,
					...el.querySelectorAll(
						"[data-testid=thread-row],[data-testid=row-place],[data-testid=row-age],[data-testid=row-badge-agent]",
					),
				].map((e) => {
					const { x, y, width, height } = e.getBoundingClientRect();
					return [x, y, width, height];
				}),
			);
		await expect(mark).toHaveCSS("opacity", "0");
		const rest = await boxes();
		expect(rest).toHaveLength(5);
		expect(rest[0]?.[3]).toBe(54);

		await row.hover();
		await expect(mark).toHaveCSS("opacity", "1");
		expect(await boxes()).toEqual(rest);
		await page.mouse.move(900, 700);
		await expect(mark).toHaveCSS("opacity", "0");

		// Search and New stand just before the list.
		await page.getByTestId("nav-new").focus();
		await page.keyboard.press("Tab");
		await expect(page.getByTestId("thread-row")).toBeFocused();
		await expect(mark).toHaveCSS("opacity", "1");
		expect(await boxes()).toEqual(rest);
	});

	test("i4. a thread not yet read shows its agent mark at rest", async ({
		page,
	}) => {
		await serveFeed(page, () => [threadRow({ harness: "claude-code" })]);
		await page.goto("/new");
		await expect(page.getByTestId("row-badge-agent")).toHaveCSS("opacity", "1");
	});

	test("i5. a cut title shows whole on hover and on keyboard focus, also on the open thread, and a title that fits does not", async ({
		page,
	}) => {
		const long =
			"Checkout answers 500 for carts with more than fifty lines after the nightly cache flush";
		const other = "f7777777-7777-4777-8777-777777777777";
		await serveFeed(page, () => [
			threadRow({ title: long, unseen: false }),
			threadRow({ id: other, title: "Short one", unseen: false }),
		]);
		await page.goto("/new");
		const rows = page.getByTestId("thread-row");
		await expect(rows).toHaveCount(2);
		const cut = rows.filter({ hasText: long });
		const fits = rows.filter({ hasText: "Short one" });
		const card = page.getByTestId("row-rest-card");

		await cut.hover();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
		await page.mouse.move(900, 700);
		await expect(card).toHaveCount(0);

		// A key first, so the focus counts as the keyboard's.
		await page.getByTestId("nav-new").focus();
		await page.keyboard.press("Tab");
		await fits.focus();
		// Past the card's own wait.
		await page.waitForTimeout(900);
		await expect(card).toHaveCount(0);
		await cut.focus();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);

		await page.goto(`/threads/${RUN_ID}`);
		await expect(cut).toHaveAttribute("aria-current", "page");
		await cut.hover();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
	});

	test("i6. in a narrow window with a mouse, a press on a row's status mark shows why, and its pin takes only its own press", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 700, height: 800 });
		const pins: unknown[] = [];
		await page.route(
			(url) => url.pathname === `/api/threads/${RUN_ID}/pin`,
			(route) => {
				pins.push(route.request().postDataJSON());
				return route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						id: RUN_ID,
						pinnedAt: new Date().toISOString(),
					}),
				});
			},
		);
		await serveFeed(page, () => [
			threadRow({
				status: "failed",
				section: "needs",
				state: { status: "failed" },
				error: "The provider closed the connection.",
			}),
		]);
		await page.goto("/new");
		await expect(page.getByTestId("composer-input")).toBeVisible();
		await page.getByTestId("strip-menu").click();
		const row = page.getByTestId("phone-menu").getByTestId("thread-row-wrap");
		const pin = row.getByTestId("row-pin");
		await expect(pin).toBeAttached();
		// A press by place, as a person's is: a locator's click would wait for the mark to be clear.
		const mark = await row.getByTestId("row-why").boundingBox();
		if (!mark) throw new Error("the row draws no status mark");
		await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
		const card = page.getByTestId("row-rest-card");
		await expect(card).toBeVisible();
		// Hover opens the card as well, but only a pressed one stays once the pointer is gone.
		await page.mouse.move(690, 790);
		await page.waitForTimeout(1_000);
		await expect(card).toBeVisible();
		expect(pins).toEqual([]);
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);
		await pin.click();
		await expect.poll(() => pins).toEqual([{ on: true }]);
	});

	test("i5. a cut title shows whole on hover and on keyboard focus, also on the open thread, and a title that fits does not", async ({
		page,
	}) => {
		const long =
			"Checkout answers 500 for carts with more than fifty lines after the nightly cache flush";
		const other = "f7777777-7777-4777-8777-777777777777";
		await serveFeed(page, () => [
			threadRow({ title: long, unseen: false }),
			threadRow({ id: other, title: "Short one", unseen: false }),
		]);
		await page.goto("/new");
		const rows = page.getByTestId("thread-row");
		await expect(rows).toHaveCount(2);
		const cut = rows.filter({ hasText: long });
		const fits = rows.filter({ hasText: "Short one" });
		const card = page.getByTestId("row-rest-card");

		await cut.hover();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
		await page.mouse.move(900, 700);
		await expect(card).toHaveCount(0);

		// A key first, so the focus counts as the keyboard's.
		await page.getByTestId("nav-new").focus();
		await page.keyboard.press("Tab");
		await fits.focus();
		// Past the card's own wait.
		await page.waitForTimeout(900);
		await expect(card).toHaveCount(0);
		await cut.focus();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);

		await page.goto(`/threads/${RUN_ID}`);
		await expect(cut).toHaveAttribute("aria-current", "page");
		await cut.hover();
		await expect(card.getByText(long, { exact: true })).toBeVisible();
	});

	test("i6. a cut title shows whole on the row whose focus by arrow key scrolls the list", async ({
		page,
	}) => {
		const title = (i: number) =>
			`${i} Checkout answers 500 for carts with more than fifty lines after the nightly cache flush`;
		await serveFeed(page, () =>
			Array.from({ length: 24 }, (_, i) =>
				threadRow({
					id: `f7777777-7777-4777-8777-7777777777${String(i).padStart(2, "0")}`,
					title: title(i),
					lastActivityAt: new Date(Date.now() - i * 60_000).toISOString(),
					unseen: false,
				}),
			),
		);
		await page.setViewportSize({ width: 1280, height: 500 });
		await page.goto("/new");
		const first = page.getByTestId("thread-row").first();
		// A row is redrawn as its menus load, which drops the focus.
		await expect(async () => {
			await first.focus();
			await page.waitForTimeout(400);
			await expect(first).toBeFocused({ timeout: 100 });
		}).toPass({ timeout: 15_000 });
		const scrolled = () =>
			page.evaluate(() => {
				let el: Element | null = document.activeElement;
				while (el && el.scrollTop === 0) el = el.parentElement;
				return el !== null;
			});
		let at = 0;
		while (at < 23 && !(await scrolled())) {
			await page.keyboard.press("ArrowDown");
			at += 1;
			await page.waitForTimeout(60);
		}
		expect(await scrolled()).toBe(true);
		await expect(
			page.getByTestId("row-rest-card").getByText(title(at), { exact: true }),
		).toBeVisible();
	});

	test("j. J and K move through the rows and Enter opens the focused one", async ({
		page,
	}) => {
		const ids = [0, 1, 2].map(
			(i) => `f8888888-8888-4888-8888-${String(i).padStart(12, "0")}`,
		);
		await serveFeed(page, () =>
			ids.map((id, i) =>
				threadRow({
					id,
					title: `Row ${i}`,
					unseen: false,
					lastActivityAt: new Date(Date.now() - i * 60_000).toISOString(),
				}),
			),
		);
		await page.goto("/new");
		const rows = page
			.getByTestId("thread-section-threads")
			.getByTestId("thread-row");
		await expect(rows).toHaveCount(3);
		// With no row focused a letter goes to the message box.
		await rows.nth(0).focus();
		await page.keyboard.press("j");
		await expect(rows.nth(1)).toBeFocused();
		await page.keyboard.press("j");
		await page.keyboard.press("j");
		await expect(rows.nth(2)).toBeFocused();
		await page.keyboard.press("k");
		await expect(rows.nth(1)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${ids[1]}$`));
	});

	test.describe("on a phone", () => {
		test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

		test("g. the menu's search opens Search, which reaches Automation by touch", async ({
			page,
		}) => {
			await page.goto("/new");
			const strip = page.getByTestId("topbar");
			await expect(strip.getByTestId("strip-new")).toBeVisible();
			await expect(page.getByTestId("sidebar")).toBeHidden();
			const menu = page.getByTestId("phone-menu");
			// The placeholder precedes the interactive Home composer.
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await strip.getByTestId("strip-menu").tap();
			await expect(menu).toBeVisible();
			// The menu holds the thread list itself, so it has no Threads door (#1101 sheet §1).
			for (const id of ["list-search", "menu-settings"])
				await expect(menu.getByTestId(id)).toBeVisible();
			// Home is the strip's New and the mark; Projects and Triggers are Settings pages.
			for (const id of [
				"menu-threads",
				"menu-new",
				"menu-automation",
				"menu-projects",
			])
				await expect(menu.getByTestId(id)).toHaveCount(0);
			await expect(menu.getByTestId("thread-list")).toBeVisible();
			await menu.getByTestId("list-search").fill("t");
			await menu.getByTestId("list-search-all").tap();
			await expect(menu).toHaveCount(0);
			await expect(page.getByTestId("thread-search")).toBeVisible();
			// A phone has no bottom panel, so Terminal is not offered.
			await page.getByTestId("thread-search-input").fill("term");
			await expect(
				page.getByTestId("thread-search-action-terminal"),
			).toHaveCount(0);
			// The server's matches land under the places and move them: tap once they are in.
			const matched = page.waitForResponse(
				(r) =>
					new URL(r.url()).pathname === "/api/threads/feed" &&
					new URL(r.url()).searchParams.get("search") === "trig",
			);
			await page.getByTestId("thread-search-input").fill("trig");
			await matched;
			await page
				.getByTestId("thread-search-place")
				.filter({ hasText: "Triggers" })
				.tap();
			await expect(page).toHaveURL(/\/settings\?tab=triggers/);
			await expect(page.getByTestId("automation-page")).toBeVisible();
		});

		// The Threads page is gone (#1101 sheet §1): the count opens the list of what waits.
		test("g2. the strip shows what waits on you and lists it by urgency", async ({
			page,
		}) => {
			await serveFeed(page, () => [
				threadRow({
					status: "running",
					completedAt: null,
					awaitingApprovalAt: new Date().toISOString(),
					section: "needs",
				}),
			]);
			await serveAsk(page);
			await page.goto("/new");
			const waiting = page.getByTestId("strip-waiting");
			// The count is the most pressing kind's mark and a number; its words are the label.
			await expect(waiting).toHaveText("1");
			await expect(waiting).toHaveAttribute("aria-label", "1 to answer");
			await expect(waiting).toHaveAttribute("data-asks", "true");
			await waiting.tap();
			const needs = page.getByTestId("needs-popover");
			await expect(needs.getByTestId("thread-row")).toHaveAttribute(
				"data-id",
				RUN_ID,
			);
			// Its mark opens the answer as a sheet at the foot of the screen, not inside the list.
			await needs.getByTestId("row-why").tap();
			const sheet = page.getByTestId("row-ask-card");
			await expect(sheet.getByTestId("row-ask-approve")).toBeVisible();
			// The row's menu code arriving draws the row, and this sheet with it, once more.
			await expect
				.poll(async () => {
					const box = await sheet.boundingBox();
					return box && Math.round(box.y + box.height);
				})
				.toBe(844 - 8);
			await sheet.getByRole("button", { name: "Close" }).tap();
			await expect(sheet).toHaveCount(0);
			// A tap on the row opens the same sheet, which holds the way to its thread.
			await needs.getByTestId("thread-row").tap();
			await expect(sheet.getByTestId("row-ask-approve")).toBeVisible();
			await expect(page).toHaveURL(/\/new$/);
			await sheet.getByTestId("row-ask-open").tap();
			await expect(page).toHaveURL(new RegExp(`/threads/${RUN_ID}$`));
			await expect(needs).toHaveCount(0);
		});

		// One stamp for all: a row's own could tick over mid-list and sort the rows another way.
		const failedRows = (over: Record<string, unknown> = {}) => {
			const at = new Date().toISOString();
			return Array.from({ length: 9 }, (_, i) =>
				threadRow({
					id: `f7777777-7777-4777-8777-77777777770${i}`,
					title: `Thread ${i}`,
					status: "failed",
					section: "needs",
					state: { status: "failed" },
					lastActivityAt: at,
					latestText: "The checks failed again after the last push. ".repeat(6),
					...over,
				}),
			);
		};

		test("g5. the card of a row low on the screen shows whole, above the row", async ({
			page,
		}) => {
			const rows = failedRows();
			await serveFeed(page, () => rows);
			// Short enough that the row has less room under it than the card needs.
			await page.setViewportSize({ width: 390, height: 640 });
			await page.goto("/new");
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await page.getByTestId("strip-menu").tap();
			const row = page
				.getByTestId("phone-menu")
				.getByTestId("thread-row-wrap")
				.filter({ hasText: "Thread 7" });
			await row.getByTestId("row-why").tap();
			const card = page.getByTestId("row-rest-card");
			await expect(card).toHaveAttribute("data-side", "top");
			expect(
				await card.evaluate((el) => el.scrollHeight - el.clientHeight),
			).toBe(0);
		});

		test("g5b. a card taller than the room above and below its row stays on the screen and scrolls to its end", async ({
			page,
		}) => {
			const rows = failedRows({
				title:
					"Checkout totals drift after the nightly currency refresh ".repeat(5),
				error:
					"The provider closed the connection before the turn ended. ".repeat(
						5,
					),
				model: "a-model",
				branch: "fix/checkout-totals-after-currency-refresh",
			});
			await serveFeed(page, () => rows);
			await page.setViewportSize({ width: 320, height: 568 });
			await page.goto("/new");
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await page.getByTestId("strip-menu").tap();
			await page
				.getByTestId("phone-menu")
				.getByTestId("thread-row-wrap")
				.first()
				.getByTestId("row-why")
				.tap();
			const card = page.getByTestId("row-rest-card");
			await expect(card.getByTestId("peek-agent")).toBeAttached();
			await expect
				.poll(async () => {
					const box = await card.boundingBox();
					return (
						box && {
							top: box.y >= 8,
							bottom: box.y + box.height <= 560,
							left: box.x >= 8,
							right: box.x + box.width <= 312,
						}
					);
				})
				.toEqual({ top: true, bottom: true, left: true, right: true });
			await card.getByTestId("peek-agent").scrollIntoViewIfNeeded();
			await expect(card.getByTestId("peek-agent")).toBeInViewport({ ratio: 1 });
		});

		test("g6. offline is said once, in the header, and nothing covers the page", async ({
			page,
			context,
		}) => {
			await page.goto("/new");
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await context.setOffline(true);
			const word = page.getByTestId("phone-connection");
			await expect(word).toHaveText("This device is offline");
			const line = page.getByTestId("reconnect-line");
			await expect(line).toHaveText(/^Connection lost, retrying\./);
			expect((await line.boundingBox())?.width).toBe(1);
			await word.tap();
			await expect(page.getByTestId("phone-connection-why")).toHaveText(
				"Reconnects when it's back online.",
			);
			await context.setOffline(false);
		});

		test("g4. a pinned row shows its pin first in the list, and no row has a pin to press", async ({
			page,
		}) => {
			const pinned = "00000000-0000-4000-8000-0000000000f4";
			await serveFeed(page, () => [
				threadRow({ unseen: false }),
				threadRow({
					id: pinned,
					unseen: false,
					pinnedAt: new Date().toISOString(),
				}),
			]);
			await page.goto("/new");
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await page.getByTestId("strip-menu").tap();
			const rows = page
				.getByTestId("phone-menu")
				.getByTestId("thread-row-wrap");
			await expect(rows).toHaveCount(2);
			await expect(rows.nth(0)).toHaveAttribute("data-row", pinned);
			await expect(
				rows.nth(0).getByRole("img", { name: "Pinned" }),
			).toBeVisible();
			await expect(
				rows.nth(1).getByRole("img", { name: "Pinned" }),
			).toHaveCount(0);
			await expect(
				rows.getByRole("button", { name: /^(Pin|Unpin)$/ }),
			).toHaveCount(0);
		});

		test("g3. holding a row opens its menu, and lifting the finger leaves it open on the same page", async ({
			page,
		}) => {
			await serveFeed(page, () => [threadRow({ unseen: false })]);
			await page.goto("/new");
			await expect(page.getByTestId("composer-input")).toBeVisible();
			await page.getByTestId("strip-menu").tap();
			const row = page
				.getByTestId("phone-menu")
				.locator('[data-testid="thread-row-wrap"][data-surface="thread.row"]');
			await expect(row).toBeVisible();
			const box = await row.boundingBox();
			if (!box) throw new Error("the row has no box");
			// `tap` cannot hold, so the finger goes down and up by itself.
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: box.x + box.width / 2, y: box.y + 14 }],
			});
			const rename = page.getByRole("menuitem", {
				name: "Rename",
				exact: true,
			});
			await expect(rename).toBeVisible();
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			});
			// The click a lift makes comes within a frame or two of it.
			await page.waitForTimeout(300);
			await expect(rename).toBeVisible();
			await expect(page).toHaveURL(/\/new$/);
		});
	});
});
