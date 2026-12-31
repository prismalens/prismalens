// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { resolveTheme } from "@pierre/diffs";
import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { DIFF_THEMES } from "../../src/components/thread/diff/diff-themes";
import { test } from "../steps/fixtures";
import {
	hideQueryDevtools,
	RUN_ID,
	serveChat,
	THREAD_ID,
} from "./live-stream-fixtures";

const SHA = "a".repeat(40);

const workspace = {
	layout: "single" as const,
	cwd: "/work/repo",
	repos: [
		{
			name: "repo",
			dir: "/work/repo",
			sourceKind: "folder" as const,
			url: "/src/repo",
			subPath: null,
			connectionId: null,
			head: SHA,
			branch: "main",
			services: [],
		},
	],
};

function buildContent(lineCount = 2000): string {
	const words =
		"alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ";
	const padding = words.repeat(5).slice(0, 200);
	const lines: string[] = [];
	for (let i = 1; i <= lineCount; i++) {
		lines.push(`// line ${i} ${padding}`);
	}
	return lines.join("\n");
}

function makeTwoReadEvents(): CanonicalEvent[] {
	const base = (seq: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq,
		ts: new Date(1700000000000 + seq * 1000).toISOString(),
	});

	return [
		{
			kind: "agent_step",
			...base(1),
			label: "agent",
			text: "Reading file at line 20",
			toolCalls: [
				{
					toolCallId: "read-1",
					name: "read_file",
					args: { path: "repo/src/long.ts", offset: 20 },
				},
			],
		},
		{
			kind: "tool_result",
			...base(2),
			label: null,
			result: {
				toolCallId: "read-1",
				name: "read_file",
				toolCategory: "file",
				ok: true,
				source: "read_file(repo/src/long.ts)",
				preview: "read lines around 20",
			},
		},
		{
			kind: "agent_step",
			...base(3),
			label: "agent",
			text: "Reading file at line 1500",
			toolCalls: [
				{
					toolCallId: "read-2",
					name: "read_file",
					args: { path: "repo/src/long.ts", offset: 1500 },
				},
			],
		},
		{
			kind: "tool_result",
			...base(4),
			label: null,
			result: {
				toolCallId: "read-2",
				name: "read_file",
				toolCategory: "file",
				ok: true,
				source: "read_file(repo/src/long.ts)",
				preview: "read lines around 1500",
			},
		},
	];
}

/** A report whose one piece of evidence cites the file the run read. */
async function palette(name: string): Promise<Set<string>> {
	const theme = await resolveTheme(name);
	const hex = [theme.fg, ...theme.settings.map((r) => r.settings?.foreground)];
	return new Set(
		hex
			.filter((h): h is string => typeof h === "string")
			.map((h) => {
				const n = Number.parseInt(h.slice(1, 7), 16);
				return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
			}),
	);
}

// The file view highlights in the shared worker pool, which draws with the pool's theme, not the
// view's: this reads the colours the pool painted, not the configuration (#1238).
/** A small TypeScript file, under the 256 KiB plain-text cut, so the pool's worker highlights it; line 20 holds keywords, a string and a number. */
const TS_FIXTURE = Array.from({ length: 40 }, (_, i) =>
	i === 19
		? 'export const limit = Number.parseInt(process.env.LIMIT ?? "50", 10);'
		: `const value${i + 1} = compute("step", ${i + 1});`,
).join("\n");

/** Opens the cited TypeScript file in `mode`; the worker must highlight it, in the theme's palette, with colours pierre's lacks. */
async function openReadThread(page: Page, contents = buildContent()) {
	await hideQueryDevtools(page);
	await page.addInitScript(() =>
		localStorage.setItem("pl.transcriptView", "full"),
	);
	await serveChat(page, makeTwoReadEvents(), () => ({ workspace }));
	const api = `/api${threadPath(THREAD_ID)}`;
	await page.route(
		(url) => url.pathname === `${api}/changes`,
		(route) =>
			route.fulfill({
				json: {
					repos: [
						{
							state: "ok",
							repo: "repo",
							base: SHA,
							branch: "main",
							files: [],
							additions: 0,
							deletions: 0,
							patch: "",
							omitted: null,
							truncated: false,
							scoped: {
								interrupted: [],
								scope: "all",
								from: SHA,
								to: SHA,
								turn: null,
								live: false,
							},
						},
					],
					turns: [],
				},
			}),
	);
	const folders: Record<string, { folders: string[]; files: string[] }> = {
		"": { folders: ["src"], files: [] },
		src: { folders: [], files: ["long.ts"] },
	};
	await page.route(
		(url) => url.pathname === `${api}/files`,
		(route) => {
			const at = new URL(route.request().url()).searchParams.get("path") ?? "";
			return route.fulfill({
				json: { state: "ok", ...folders[at], stamp: null },
			});
		},
	);
	await page.route(
		(url) => url.pathname === `${api}/files/content`,
		(route) => route.fulfill({ json: { state: "ok", contents, stamp: null } }),
	);
	await page.goto(threadPath(THREAD_ID));
}

async function expectPooledPalette(
	page: Page,
	baseURL: string | undefined,
	mode: "light" | "dark",
) {
	await page.context().addCookies([
		{
			name: "prismalens-theme",
			value: mode,
			url: `${new URL(baseURL ?? "http://localhost").origin}/`,
		},
	]);
	await page.setViewportSize({ width: 1280, height: 800 });
	// Records what the page asks its workers to render, so the test knows the worker drew the file.
	await page.addInitScript(() => {
		const sent: string[] = [];
		(window as unknown as { workerRequests: string[] }).workerRequests = sent;
		const post = Worker.prototype.postMessage as (
			this: Worker,
			...args: unknown[]
		) => void;
		Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
			const msg = args[0] as { type?: string } | null;
			if (typeof msg?.type === "string") sent.push(msg.type);
			post.apply(this, args);
		} as Worker["postMessage"];
	});
	await openReadThread(page, TS_FIXTURE);
	const step1 = page.locator('[data-testid="step"][data-step="1"]');
	await expect(step1).toBeVisible({ timeout: 15_000 });
	const body = step1.getByTestId("step-body");
	if (!(await body.isVisible())) await step1.getByTestId("step-toggle").click();
	await page.locator("#open-step-1").click();
	const code = page.getByTestId("file-view-code");
	await expect(code).toBeVisible();
	const line = code.locator('[data-line="20"]');
	await expect(line).toBeInViewport({ timeout: 5000 });
	const ours = await palette(DIFF_THEMES[mode]);
	const pierre = await palette(`pierre-${mode}`);
	// Highlighting lands after the plain first paint, so poll until the worker's tokens arrive.
	await expect
		.poll(async () => {
			const painted = await line.evaluate((el) =>
				[...el.querySelectorAll("span")]
					.filter((s) => s.children.length === 0 && s.textContent?.trim())
					.map((s) => getComputedStyle(s).color),
			);
			const sent = await page.evaluate(
				() =>
					(window as unknown as { workerRequests: string[] }).workerRequests,
			);
			return {
				workerRendered: sent.includes("file"),
				highlighted: new Set(painted).size >= 3,
				foreign: painted.filter((c) => !ours.has(c)),
				ours: painted.some((c) => !pierre.has(c)),
			};
		})
		.toEqual({
			workerRendered: true,
			highlighted: true,
			foreign: [],
			ours: true,
		});
}

test("the pooled file view paints its tokens in prismalens-light (#1238)", async ({
	page,
	baseURL,
}) => {
	await expectPooledPalette(page, baseURL, "light");
});

test("the pooled file view paints its tokens in prismalens-dark (#1238)", async ({
	page,
	baseURL,
}) => {
	await expectPooledPalette(page, baseURL, "dark");
});

test.describe("Evidence file view resize (#874)", () => {
	test("Desktop (1280x800): cited line in view after details panel width change", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openReadThread(page);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });

		const step1Body = step1.getByTestId("step-body");
		if (!(await step1Body.isVisible())) {
			await step1.getByTestId("step-toggle").click();
		}
		await expect(step1Body).toBeVisible();

		await page.locator("#open-step-1").click();

		const details = page.getByTestId("thread-panel");
		await expect(details).toBeVisible();
		await expect(page.getByTestId("file-view")).toBeVisible();

		await expect(page).toHaveURL(/[?&]line=20(?:&|$)/);

		const line20 = page.locator('[data-line="20"]');
		await expect(line20).toBeInViewport({ timeout: 5000 });

		// Widen the panel the way a reader does: its separator, by keyboard (#973).
		await page.getByTestId("panel-right-separator").focus();
		for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowLeft");
		await page.waitForTimeout(500);

		// Step 2 opens from the transcript beside the panel: the same code view, its heights cached at the old width.
		const step2 = page.locator('[data-testid="step"][data-step="2"]');
		await expect(step2).toBeVisible();

		const step2Body = step2.getByTestId("step-body");
		if (!(await step2Body.isVisible())) {
			await step2.getByTestId("step-toggle").click();
		}
		await expect(step2Body).toBeVisible();

		await page.locator("#open-step-2").click();

		await expect(page).toHaveURL(/[?&]line=1500(?:&|$)/);
		const line1500 = page.locator('[data-line="1500"]');
		await expect(line1500).toBeInViewport({ timeout: 5000 });
	});

	test("Phone: cited line in view after viewport resize", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openReadThread(page);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });

		const step1Body = step1.getByTestId("step-body");
		if (!(await step1Body.isVisible())) {
			await step1.getByTestId("step-toggle").click();
		}
		await expect(step1Body).toBeVisible();

		await page.locator("#open-step-1").click();

		await expect(page.getByTestId("file-view")).toBeVisible();

		await expect(page).toHaveURL(/[?&]line=20(?:&|$)/);

		const line20 = page.locator('[data-line="20"]');
		await expect(line20).toBeInViewport({ timeout: 5000 });

		await page.setViewportSize({ width: 740, height: 844 });
		await page.waitForTimeout(500);

		await page.goBack();
		await expect(page.getByTestId("file-view")).toBeHidden();
		const step2 = page.locator('[data-testid="step"][data-step="2"]');
		await expect(step2).toBeVisible();

		const step2Body = step2.getByTestId("step-body");
		if (!(await step2Body.isVisible())) {
			await step2.getByTestId("step-toggle").click();
		}
		await expect(step2Body).toBeVisible();

		await page.locator("#open-step-2").click();

		await expect(page).toHaveURL(/[?&]line=1500(?:&|$)/);
		const line1500 = page.locator('[data-line="1500"]');
		await expect(line1500).toBeInViewport({ timeout: 5000 });
	});
});

for (const how of ["key", "mouse"])
	test(`On a phone, Back from a file opened by ${how} focuses that file in the tree`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openReadThread(page);
		await expect(page.getByTestId("composer-input")).toBeVisible({
			timeout: 15_000,
		});
		await page.goto(`${threadPath(THREAD_ID)}?panel=files`);
		const folder = page.locator('[role="treeitem"][data-item-path="src/"]');
		await expect(folder).toBeVisible({ timeout: 15_000 });
		const row = page.locator('[role="treeitem"][data-item-path="src/long.ts"]');
		const back = page.getByTestId("file-view-back");
		if (how === "key") {
			await folder.press("ArrowRight");
			await row.focus();
			await page.keyboard.press("Enter");
			await back.focus();
			await page.keyboard.press("Enter");
		} else {
			await folder.click();
			await row.click();
			await back.click();
		}
		await expect(back).toBeHidden();
		await expect(row).toBeFocused();
		// It keeps the focus: nothing in the sheet takes it back.
		await page.waitForTimeout(500);
		await expect(row).toBeFocused();
	});

/** The thread's changes: one line added to each of these files. */
const serveChanges = (page: Page, paths: string[]) =>
	page.route(
		(url) => url.pathname === `/api${threadPath(THREAD_ID)}/changes`,
		(route) =>
			route.fulfill({
				json: {
					repos: [
						{
							state: "ok",
							repo: "repo",
							base: SHA,
							branch: "main",
							files: paths.map((path) => ({
								path,
								status: "modified",
								additions: 1,
								deletions: 0,
							})),
							additions: paths.length,
							deletions: 0,
							patch: paths
								.map(
									(f) =>
										`diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1,2 @@\n one\n+two\n`,
								)
								.join(""),
							omitted: null,
							truncated: false,
							scoped: {
								interrupted: [],
								outside: [],
								scope: "all",
								from: SHA,
								to: SHA,
								turn: null,
								live: false,
							},
						},
					],
					turns: [],
				},
			}),
	);

for (const how of ["key", "mouse"])
	test(`On a phone, Files from a change opened by ${how} focuses that change in the list`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openReadThread(page);
		await serveChanges(page, ["src/a.ts", "src/b.ts"]);
		await page.goto(`${threadPath(THREAD_ID)}?panel=changes`);
		const row = page
			.getByTestId("diff-files")
			.locator('[role="treeitem"][data-item-path="src/b.ts"]');
		await expect(row).toBeVisible({ timeout: 15_000 });
		const files = page.getByTestId("diff-narrow-files");
		if (how === "key") {
			await row.focus();
			await page.keyboard.press("Enter");
		} else await row.click();
		// The list is gone, so the way back to it has the focus.
		await expect(files).toBeFocused();
		// The pane shows the file before until this one draws, and View file opens what it shows.
		await expect(page.getByTestId("diff-file-name")).toHaveText(/b\.ts/);
		// The whole file and back: its button has the focus again.
		const view = page.getByTestId("diff-view-file");
		await view.focus();
		if (how === "key") await page.keyboard.press("Enter");
		else await view.click();
		await page.getByTestId("file-view-back").focus();
		if (how === "key") await page.keyboard.press("Enter");
		else await page.getByTestId("file-view-back").click();
		await expect(view).toBeFocused();
		await files.focus();
		if (how === "key") await page.keyboard.press("Enter");
		else await files.click();
		await expect(files).toBeHidden();
		await expect(row).toBeFocused();
	});

test("On a phone, Files from a change in a folder the list opened closed focuses that change", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openReadThread(page);
	// Over 200 files, the list opens two folders deep.
	const top = Array.from({ length: 205 }, (_, i) => `z/f${100 + i}.ts`);
	await serveChanges(page, [
		"a/b/one.ts",
		"a/b/c/d/deep.ts",
		"a/b/c/e/other.ts",
		...top,
	]);
	await page.goto(`${threadPath(THREAD_ID)}?panel=changes`);
	const tree = page.getByTestId("diff-files");
	const at = (path: string) =>
		tree.locator(`[role="treeitem"][data-item-path="${path}"]`);
	await expect(at("a/b/one.ts")).toBeVisible({ timeout: 15_000 });
	await expect(at("a/b/c/d/deep.ts")).toHaveCount(0);
	await at("a/b/one.ts").click();
	await page.getByTestId("diff-narrow-prev").click();
	await expect(page.getByTestId("diff-narrow-bar")).toContainText("2 of 208");
	await page.getByTestId("diff-narrow-prev").click();
	await expect(page.getByTestId("diff-narrow-bar")).toContainText("1 of 208");
	await page.getByTestId("diff-narrow-files").click();
	await expect(at("a/b/c/d/deep.ts")).toBeFocused();
});

test("On a phone, a change list that draws after the reader moved on leaves focus with them", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	let draw = () => {};
	const held = new Promise<void>((resolve) => {
		draw = resolve;
	});
	await page.route(/\/DiffTree(\.tsx|-[\w-]{8}\.js)/, async (route) => {
		await held;
		await route.continue();
	});
	await openReadThread(page);
	await serveChanges(page, ["src/a.ts", "src/b.ts"]);
	await page.goto(`${threadPath(THREAD_ID)}?panel=changes&path=repo:src/b.ts`);
	await page.getByTestId("diff-narrow-files").click();
	await expect(page.getByTestId("diff-files-stand-in")).toBeVisible();
	const other = page.getByTestId("diff-view").getByRole("button").first();
	await other.focus();
	draw();
	await expect(
		page
			.getByTestId("diff-files")
			.locator('[role="treeitem"][data-item-path="src/b.ts"]'),
	).toBeVisible();
	await page.waitForTimeout(500);
	await expect(other).toBeFocused();
});
