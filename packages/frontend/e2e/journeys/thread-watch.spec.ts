// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { test } from "../steps/fixtures";
import { hideQueryDevtools, installStreamDouble } from "./live-stream-fixtures";
import {
	createWatchBuilder,
	serveWatchThread,
	WATCH_THREAD_ID,
	type WatchThreadState,
	waitingAskThreadState,
} from "./thread-watch-fixtures";

/**
 * #1020 S2: watching a thread work. The typed spine (commands, edits, PrismaLens
 * tools with their outcome), findings, the inline ask mirrored in the dock, the
 * finished-turn fold, "answered", the status box and the right panel, both closed
 * until opened, and the live diff with its removed-workspace state.
 */
test.describe("#1020 S2 — watch a thread work", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("typed steps, a finding, the ask inline and in the dock; status box and panel only when opened", async ({
		page,
	}) => {
		const state = waitingAskThreadState();
		await installStreamDouble(page);
		await serveWatchThread(page, state);
		await page.goto(`/threads/${WATCH_THREAD_ID}`);
		await expect(page.getByTestId("thread-page")).toBeVisible({
			timeout: 15_000,
		});

		// The spine: each step drawn by what it is; a PrismaLens tool says what came back.
		await expect(page.getByTestId("transcript-tools")).toHaveAttribute(
			"data-folded",
			"",
		);
		await page.getByTestId("tools-expand").first().click();
		await expect(
			page.locator('[data-testid="step"][data-node="command"]'),
		).toBeVisible();
		await expect(
			page.locator('[data-testid="step"][data-node="edit"]'),
		).toBeVisible();
		const pl = page.locator('[data-testid="step"][data-node="knowledge"]');
		await expect(pl.getByTestId("step-outcome")).toHaveText(
			"Running on the first turn",
		);
		const evidence = page.locator(
			'[data-testid="transcript-finding"][data-type="evidence"]',
		);
		await expect(evidence).toContainText("Retries have no backoff");
		await expect(evidence.getByTestId("finding-unverified")).toHaveText(
			"Unverified",
		);

		// The ask waits in the dock; the transcript marks where it was asked and leads there.
		await expect(page.getByTestId("dock-ask")).toBeVisible();
		await expect(page.getByTestId("transcript-ask-ref")).toBeVisible();

		// The panel is shut until opened; it opens on Details, with no Suspects on a chat.
		await expect(page.getByTestId("thread-panel")).toHaveCount(0);
		await page.getByTestId("panel-toggle").click();
		await expect(page.getByRole("tab", { name: "Details" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByRole("tab", { name: "Suspects" })).toHaveCount(0);
		await page.getByTestId("panel-toggle").click();
		await expect(page.getByTestId("thread-panel")).toHaveCount(0);

		// The box beside the transcript shows the branch and the changes; the changes open Changes.
		const box = page.getByTestId("details-dock");
		await expect(box.getByTestId("details-branch")).toHaveText(
			"prismalens/shop-f5555555",
		);
		await expect(box.getByTestId("details-changes")).toContainText("+77 −3");
		await box.getByTestId("details-changes").click();
		await expect(page.getByRole("tab", { name: "Changes" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const files = page.getByRole("tree", { name: "Changed files" });
		await expect(
			files.getByRole("treeitem", { name: "backoff.ts" }),
		).toBeVisible();
		await files.getByRole("treeitem", { name: "retry.ts" }).click();
		await expect(page.getByTestId("diff-patch")).toContainText(
			"retry({ backoff })",
		);
	});

	test("a finished thread folds its work, prints Answered, and a removed workspace says so", async ({
		page,
	}) => {
		const { base, operator, work } = createWatchBuilder();
		const state: WatchThreadState = {
			status: "completed",
			changes: {
				repos: [{ state: "unavailable", repo: "repo", reason: "removed" }],
			},
			events: [
				operator(0, "Add backoff to retries"),
				...work(5),
				{
					kind: "agent_step",
					...base(200),
					text: "Added backoff to the retry helper.",
					toolCalls: [],
				} as CanonicalEvent,
				operator(250, "Did the tests pass?"),
				{
					kind: "agent_step",
					...base(260),
					text: "Yes, all 3 passed.",
					toolCalls: [],
				} as CanonicalEvent,
			],
		};
		await serveWatchThread(page, state);
		await page.goto(`/threads/${WATCH_THREAD_ID}`);
		await expect(page.getByTestId("thread-page")).toBeVisible({
			timeout: 15_000,
		});

		const fold = page.getByTestId("turn-fold");
		await expect(fold).toHaveText(/^Worked for /);
		await expect(page.getByTestId("step")).toHaveCount(0);
		await expect(
			page.getByText("Added backoff to the retry helper."),
		).toBeVisible();
		await expect(page.getByTestId("transcript-delivery").nth(1)).toHaveText(
			"answered",
		);
		await fold.click();
		await expect(page.getByTestId("transcript-tools")).toHaveAttribute(
			"data-folded",
			"",
		);
		await page.getByTestId("tools-expand").first().click();
		await expect(page.getByTestId("step")).toHaveCount(3);

		// A removed workspace has no counts: the box keeps its branch and drops the Changes row.
		const box = page.getByTestId("details-dock");
		await expect(box.getByTestId("details-branch")).toBeVisible();
		await expect(box.getByTestId("details-changes")).toHaveCount(0);
		await page.getByTestId("panel-toggle").click();
		await page.getByRole("tab", { name: "Changes" }).click();
		await expect(page.getByTestId("diff-unavailable")).toHaveText(
			"Workspace removed",
		);
	});
});
