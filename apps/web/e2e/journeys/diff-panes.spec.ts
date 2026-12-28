// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/diff

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import {
	hideQueryDevtools,
	installStreamDouble,
	serveThreadWindow,
} from "./live-stream-fixtures";
import { openFromList, panelTab } from "./panel-tabs";

/**
 * The thread's diff surface and panes (#1101 categories 16 and 21), on a served thread with
 * two turns, an edit made outside them and an untracked file. With DESIGN_SHOTS set it also
 * writes the design-matrix states to DESIGN_SHOTS_DIR (default design-shots/matrix).
 */
const ID = "d1ff0000-0000-4000-8000-000000000001";
const CWD = "/tmp/worktrees/pl-d1ff0000";
const BASE = "a".repeat(40);
const T1S = "b".repeat(40);
const T1E = "c".repeat(40);
const T2S = "d".repeat(40);
const NOW = "e".repeat(40);
const OUT = resolve(process.env.DESIGN_SHOTS_DIR ?? "design-shots/matrix");

const APP_PATCH = `diff --git a/src/app.txt b/src/app.txt
index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644
--- a/src/app.txt
+++ b/src/app.txt
@@ -1,5 +1,5 @@
 line 1
 line 2
-timeout = 5
+timeout = 30
 line 4
 line 5
@@ -8,3 +8,3 @@ line 7
 line 8
 line 9
-retries = 1
+retries = 5
`;
const README_PATCH = `diff --git a/README.md b/README.md
index 3333333333333333333333333333333333333333..4444444444444444444444444444444444444444 100644
--- a/README.md
+++ b/README.md
@@ -1 +1,3 @@
 # shop
+
+Edited by hand.
`;
const NOTES_PATCH = `diff --git a/NOTES.md b/NOTES.md
new file mode 100644
index 0000000000000000000000000000000000000000..5555555555555555555555555555555555555555
--- /dev/null
+++ b/NOTES.md
@@ -0,0 +1,3 @@
+# Notes
+
+Retries raised to 5 after the second look.
`;

type Scope = "all" | "turn" | "uncommitted" | "outside";
const FILES = {
	app: { path: "src/app.txt", status: "modified", additions: 2, deletions: 2 },
	readme: { path: "README.md", status: "modified", additions: 2, deletions: 0 },
	notes: { path: "NOTES.md", status: "added", additions: 3, deletions: 0 },
} as const;

function changes(scope: Scope, turn: number | null) {
	const set =
		scope === "outside"
			? [FILES.readme]
			: scope === "turn"
				? turn === 1
					? [FILES.app]
					: [FILES.app, FILES.notes]
				: [FILES.notes, FILES.readme, FILES.app];
	const patch = set
		.map((f) =>
			f === FILES.app
				? APP_PATCH
				: f === FILES.readme
					? README_PATCH
					: NOTES_PATCH,
		)
		.join("");
	const from =
		scope === "turn"
			? turn === 1
				? T1S
				: T2S
			: scope === "outside"
				? T1E
				: BASE;
	return {
		repos: [
			{
				state: "ok",
				repo: "shop",
				base: BASE,
				branch: "prismalens/shop-d1ff0000",
				files: set,
				additions: set.reduce((n, f) => n + f.additions, 0),
				deletions: set.reduce((n, f) => n + f.deletions, 0),
				patch,
				omitted: null,
				truncated: false,
				scoped: {
					scope,
					from,
					to: NOW,
					turn: scope === "turn" ? (turn ?? 2) : null,
					live: false,
					states: Object.fromEntries(
						set.map((f) => [f.path, `100644 ${"9".repeat(40)}`]),
					),
					outside: ["README.md"],
					skipped: [],
					turns: [
						{ seq: 1, ended: true },
						{ seq: 2, ended: true },
					],
					revert: null,
					interrupted: [],
					...(scope === "all" || scope === "outside"
						? { against: { name: "main", picked: false, contained: false } }
						: {}),
				},
			},
		],
	};
}

async function serve(page: Page) {
	const row = {
		id: ID,
		scheduleId: null,
		repositoryId: null,
		subject: "project",
		status: "completed",
		title: "Fix the checkout timeout",
		accessLevel: "supervised",
		harness: null,
		model: null,
		effort: null,
		startedAt: new Date().toISOString(),
		completedAt: new Date().toISOString(),
		summary: null,
		error: null,
		liveTurn: null,
		workspace: {
			layout: "single",
			cwd: CWD,
			repos: [
				{
					name: "shop",
					dir: CWD,
					sourceKind: "folder",
					url: "/code/shop",
					subPath: null,
					connectionId: null,
					head: BASE,
					branch: "prismalens/shop-d1ff0000",
					services: [],
				},
			],
		},
		resumable: true,
		resumeBlockedReason: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	};
	const json = (body: unknown) => ({
		status: 200,
		contentType: "application/json",
		body: JSON.stringify(body),
	});
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}`,
		(r) => r.fulfill(json(row)),
	);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/status`,
		(r) => r.fulfill(json({ thread: row, job: null })),
	);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/events`,
		(r) => r.fulfill(json({ events: [], nextCursor: null })),
	);
	await serveThreadWindow(page, ID, () => []);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/changes`,
		(r) => {
			const q = new URL(r.request().url()).searchParams;
			const turn = q.get("turn");
			return r.fulfill(
				json(
					changes(
						(q.get("scope") ?? "all") as Scope,
						turn ? Number(turn) : null,
					),
				),
			);
		},
	);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/changes/file`,
		(r) =>
			r.fulfill(
				json({
					state: "ok",
					contents:
						"line 1\nline 2\ntimeout = 30\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nretries = 5\n",
				}),
			),
	);
	const reverts: unknown[] = [];
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/changes/revert`,
		(r) => {
			reverts.push(r.request().postDataJSON());
			return r.fulfill(
				json({
					state: "done",
					revertId: "1700000000000",
					paths: ["src/app.txt"],
				}),
			);
		},
	);
	return reverts;
}

async function pickScope(page: Page, scope: Scope) {
	await page.getByTestId("diff-scope").click();
	await page.getByTestId(`diff-scope-${scope}`).click();
}

const shots = !!process.env.DESIGN_SHOTS;
async function shot(page: Page, name: string) {
	if (!shots) return;
	mkdirSync(OUT, { recursive: true });
	await page.waitForTimeout(300);
	await page.screenshot({
		path: join(OUT, `${name}.png`),
		animations: "disabled",
	});
}

test.describe("#1101 — the thread's diff and panes", () => {
	test.beforeEach(async ({ page }) => {
		await hideQueryDevtools(page);
		await installStreamDouble(page);
	});

	test("the diff names its scope, splits when wide, goes unified when narrow, and switches scope", async ({
		page,
	}) => {
		await serve(page);
		await page.setViewportSize({ width: 1600, height: 900 });
		await page.goto(`/threads/${ID}?panel=changes&path=shop:src/app.txt`);
		await expect(page.getByTestId("diff-surface")).toBeVisible();
		// The scope is a picker; the line beside it counts what it holds.
		await expect(page.getByTestId("diff-scope")).toHaveText("All changes");
		await expect(page.getByTestId("changes-base")).toHaveText("vs main");
		await expect(page.getByTestId("diff-scope-named")).toHaveText(
			"· 3 files +7 −2",
		);
		// The side panel is narrower than two code columns: with no style pressed it stays unified.
		await expect(page.getByTestId("diff-file-pane")).toHaveAttribute(
			"data-split",
			"unified",
		);
		await shot(page, "diff-unified-1600");
		const split = page.getByTestId("diff-style-split");
		await expect(split).toHaveAttribute("aria-pressed", "false");
		await split.click();
		await expect(split).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByTestId("diff-file-pane")).toHaveAttribute(
			"data-split",
			"split",
		);
		await shot(page, "diff-split-1600");
		await split.click();
		await expect(split).toHaveAttribute("aria-pressed", "false");
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByTestId("diff-file-pane")).toHaveAttribute(
			"data-split",
			"unified",
		);
		await shot(page, "diff-unified-390");
		await page.setViewportSize({ width: 1600, height: 900 });
		for (const [s, label, named] of [
			["turn", "This turn", "· 2 files +5 −2"],
			["uncommitted", "Uncommitted", "· 3 files +7 −2"],
			["outside", "Outside turns", "· 1 file +2 −0"],
		] as const) {
			await pickScope(page, s);
			await expect(page.getByTestId("diff-scope")).toHaveText(label);
			await expect(page.getByTestId("diff-scope-named")).toHaveText(named);
			await expect(page).toHaveURL(new RegExp(`scope=${s}`));
			await shot(page, `diff-scope-${s}-1600`);
		}
		// A scope other than All marks the picker and offers Clear back to it.
		await expect(page.getByTestId("diff-scope-dot")).toBeVisible();
		await page.getByTestId("diff-scope-clear").click();
		await expect(page.getByTestId("diff-scope")).toHaveText("All changes");
	});

	test("a revert and a turn's Undo run at once, each with the way back in its notice", async ({
		page,
	}) => {
		const reverts = await serve(page);
		await page.setViewportSize({ width: 1600, height: 900 });
		await page.goto(`/threads/${ID}?panel=changes&path=shop:src/app.txt`);
		await page.getByTestId("diff-revert-file").click();
		await expect.poll(() => reverts.length).toBe(1);
		expect(reverts[0]).toMatchObject({
			repo: "shop",
			scope: "all",
			from: BASE,
			target: { kind: "file", path: "src/app.txt" },
			expect: { "src/app.txt": `100644 ${"9".repeat(40)}` },
		});
		await page.getByTestId("diff-undo-revert").click();
		await expect.poll(() => reverts.length).toBe(2);
		expect(reverts[1]).toMatchObject({ target: { kind: "undo" } });
		await pickScope(page, "turn");
		await page.getByTestId("turn-undo").click();
		await expect.poll(() => reverts.length).toBe(3);
		expect(reverts[2]).toMatchObject({ target: { kind: "turn" } });
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await shot(page, "diff-turn-undo-1600");
	});

	test("a + on a line opens a comment, and two comments go to the composer as two chips", async ({
		page,
	}) => {
		// The thread's saved draft is restored into the box; one an earlier attempt left adds its chips (#1154).
		await page.request.delete(
			`/api/drafts/${encodeURIComponent(`thread:${ID}`)}`,
		);
		await serve(page);
		await page.setViewportSize({ width: 1600, height: 900 });
		await page.goto(`/threads/${ID}?panel=changes&path=shop:src/app.txt`);
		await page
			.getByTestId("composer-stand-in")
			.or(page.getByTestId("composer-input"))
			.click();
		await expect(page.getByTestId("composer-input")).toBeVisible();
		const patch = page.getByTestId("diff-patch");
		// The highlighted line, not the plain stand-in that covers it until the highlighter is up.
		const line = patch.locator('[data-line-type="change-addition"]', {
			hasText: "timeout = 30",
		});
		await expect(line).toBeVisible();
		await expect(page.getByTestId("diff-patch-stand-in")).toHaveCount(0);
		// The `+` follows pointer moves; a redraw after one hover leaves it hidden until the next,
		// so the pointer moves again until it shows. The first comment opens from it.
		const plus = patch.locator("[data-utility-button]").last();
		await expect
			.poll(async () => {
				await line.hover();
				return plus.isVisible();
			})
			.toBe(true);
		await plus.click();
		await page.getByLabel("Comment for the agent").fill("Why 30 and not 20?");
		await shot(page, "diff-comment-open-1600");
		await page.getByTestId("diff-comment-add").click();
		// The second opens from the line number, on the added side of line 10.
		await patch.getByText("10", { exact: true }).last().click();
		await page
			.getByLabel("Comment for the agent")
			.fill("Make this configurable");
		await page.getByTestId("diff-comment-add").click();
		await expect(page.getByTestId("diff-comment-added")).toHaveText([
			"In your message: Why 30 and not 20?",
			"In your message: Make this configurable",
		]);
		await expect(page.getByTestId("composer-quote")).toHaveText([
			"src/app.txt:3 · Why 30 and not 20?",
			"src/app.txt:10 · Make this configurable",
		]);
		await shot(page, "diff-comment-chips-1600");
	});

	test("+ lists the six things a panel opens by name and key with no counts, and the empty panel lists the same rows", async ({
		page,
	}) => {
		await serve(page);
		// A browser that is not the host's cannot open the terminal.
		await page.route(
			(u) => u.pathname === "/api/terminal/availability",
			(r) =>
				r.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ available: false, reason: "not-host" }),
				}),
		);
		await page.setViewportSize({ width: 1600, height: 900 });
		const said = (rows: Locator) => rows.allTextContents();
		// This thread has changed lines; a row's whole text is its name, then its key or reason.
		const LIST = [
			"BrowserAlt+4",
			"TerminalOnly on the host",
			"ChangesAlt+2",
			"FilesAlt+3",
			"Pull requestsAlt+1",
			"Sub-agentsAlt+5",
		];
		await page.goto(`/threads/${ID}?panel=new`);
		await expect
			.poll(() => said(page.getByTestId("panel-empty").getByRole("button")))
			.toEqual(LIST);
		// The row is `aria-disabled` yet answers a press, which Playwright waits on unless forced.
		await page.getByTestId("panel-open-terminal").click({ force: true });
		await expect(
			page.getByText("The terminal opens only on the host.", { exact: true }),
		).toBeVisible();
		await shot(page, "panes-new-tab-1600");

		await page.goto(`/threads/${ID}?panel=files`);
		await page.getByTestId("panel-plus").click();
		await expect.poll(() => said(page.getByRole("menuitem"))).toEqual(LIST);
		// The reason stands under the name, which keeps the one line its neighbours have.
		// Read in one frame, by layout: the menu is still scaling in.
		const rows = await page.getByRole("menu").evaluate((menu) => {
			const at = (sel: string) => {
				const el = menu.querySelector<HTMLElement>(sel);
				if (!el) throw new Error(`nothing matches ${sel}`);
				return el;
			};
			const name = at('[data-testid="menu-terminal"] [data-slot="name"]');
			const why = at('[data-testid="menu-terminal-why"]');
			return {
				name: name.offsetHeight,
				neighbour: at('[data-testid="menu-paneFiles"] [data-slot="name"]')
					.offsetHeight,
				gap:
					why.getBoundingClientRect().top - name.getBoundingClientRect().bottom,
			};
		});
		expect(rows.name).toBe(rows.neighbour);
		expect(rows.gap).toBeGreaterThanOrEqual(0);

		await page.getByTestId("menu-paneSubagents").click();
		await expect(panelTab(page, "sub-agents")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await page.keyboard.press("Alt+1");
		await expect(panelTab(page, "pull-requests")).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	test("a tab's menu splits it to the right of another", async ({ page }) => {
		await serve(page);
		await page.setViewportSize({ width: 1600, height: 900 });
		await page.goto(`/threads/${ID}?panel=new`);
		await openFromList(page, "files");
		await openFromList(page, "changes");
		await panelTab(page, "changes").click({ button: "right" });
		await page.getByTestId("menu-splitRight").click();
		const bodies = page.getByTestId("panel-body").filter({ visible: true });
		await expect(bodies).toHaveCount(2);
		const files = await page.locator('[data-tab="files"]').boundingBox();
		const changes = await page.locator('[data-tab="changes"]').boundingBox();
		if (!files || !changes) throw new Error("a split tab has no box");
		expect(changes.x).toBeGreaterThanOrEqual(files.x + files.width);
		expect(changes.y).toBe(files.y);
		await shot(page, "panes-tiled-1600");
	});
});

for (const theme of ["dark", "light"] as const)
	for (const size of [
		{ width: 1280, height: 900 },
		{ width: 390, height: 844 },
	]) {
		test(`WEBSHOT changes ${size.width}-${theme}`, async ({ page }) => {
			const name = `${size.width}-${theme}`;
			const dir = process.env.WEBSHOT_DIR ?? "design-shots";
			const url = test.info().project.use.baseURL ?? "http://localhost";
			await page.context().addCookies([
				{
					name: "prismalens-theme",
					value: theme,
					url: `${new URL(url).origin}/`,
				},
			]);
			await hideQueryDevtools(page);
			await installStreamDouble(page);
			await page.setViewportSize(size);
			await serve(page);
			let state: "plain" | "contained" | "gone" = "plain";
			await page.route(
				(u) => u.pathname === `/api${threadPath(ID)}/changes`,
				(r) => {
					const body = changes("all", null);
					const repo = body.repos[0] as Record<string, unknown> & {
						scoped: Record<string, unknown>;
					};
					if (state === "contained") {
						Object.assign(repo, {
							files: [],
							additions: 0,
							deletions: 0,
							patch: "",
						});
						repo.scoped.against = {
							name: "main",
							picked: false,
							contained: true,
						};
					}
					if (state === "gone")
						repo.scoped.against = {
							name: "main",
							picked: false,
							contained: false,
							gone: "release/0.5",
						};
					return r.fulfill({
						status: 200,
						contentType: "application/json",
						body: JSON.stringify(body),
					});
				},
			);
			await page.route(
				(u) => u.pathname === `/api${threadPath(ID)}/changes/bases`,
				(r) =>
					r.fulfill({
						status: 200,
						contentType: "application/json",
						body: JSON.stringify({
							automatic: "main",
							branches: [
								"main",
								"release/0.6",
								"feat/checkout-retries",
								"fix/timeout-on-slow-links",
								"origin/dependabot/npm_and_yarn/vite-8.1.4",
							].map((name) => ({ name, remote: name.startsWith("origin/") })),
							more: false,
						}),
					}),
			);
			for (const s of ["plain", "contained", "gone"] as const) {
				state = s;
				await page.goto(`/threads/${ID}?panel=changes`);
				await expect(page.getByTestId("changes-base")).toHaveText("vs main");
				await page.waitForTimeout(4000);
				await page.screenshot({ path: `${dir}/changes-${s}-${name}.png` });
				if (s !== "plain") continue;
				await page.getByTestId("changes-base").click();
				await expect(page.getByTestId("changes-base-automatic")).toBeVisible();
				await expect(
					page.getByRole("option", { name: "release/0.6" }),
				).toBeVisible();
				await page.waitForTimeout(400);
				await page.screenshot({ path: `${dir}/changes-picker-${name}.png` });
			}
		});
	}
