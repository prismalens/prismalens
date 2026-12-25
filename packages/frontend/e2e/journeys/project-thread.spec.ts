// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:projects @area:thread

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	deliverLive,
	eventFactory,
	hideQueryDevtools,
	installStreamDouble,
	RUN_ID,
	serveThreadContext,
	serveThreadWindow,
} from "./live-stream-fixtures";

/**
 * #1020: a project thread end to end. Add a project, start a thread on it, the agent
 * edits a file and asks to run a command, approve, stop, reload, then resume in the
 * same run and workspace. The project is real; the agent is the stream double.
 */
const THREAD_ID = "f1111111-1111-4111-8111-111111111111";
const ASK_ID = "f2222222-2222-4222-8222-222222222222";
const CWD = "/tmp/worktrees/pl-f1111111";

interface ThreadState {
	status: string;
	repositoryId: string | null;
	events: CanonicalEvent[];
}

/** The thread's run as the API would serve it, from the state the test holds. */
async function serveThread(page: Page, state: ThreadState): Promise<void> {
	const row = () => ({
		id: THREAD_ID,
		incidentId: null,
		serviceId: null,
		scheduleId: null,
		repositoryId: state.repositoryId,
		subject: "project",
		status: state.status,
		kind: "chat",
		title: "Rename retryOnce to retry",
		accessLevel: "supervised",
		harness: null,
		model: null,
		effort: null,
		startedAt: new Date().toISOString(),
		completedAt: state.status === "running" ? null : new Date().toISOString(),
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		error: null,
		liveTurn: state.status === "running" ? "answer" : null,
		workspace: {
			layout: "single",
			cwd: CWD,
			repos: [
				{
					name: "repo",
					dir: CWD,
					sourceKind: "folder",
					url: "/code/shop",
					subPath: null,
					connectionId: null,
					head: "abc123def4567890",
					branch: "prismalens/shop-f1111111",
					services: [],
				},
			],
		},
		resumable: state.status !== "running",
		resumeBlockedReason: null,
		continuable: false,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
	await page.route(
		(url) => url.pathname === `/api${threadPath(THREAD_ID)}`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(row()),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(THREAD_ID)}/status`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ investigation: row(), job: null }),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(THREAD_ID)}/events`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ events: state.events, nextCursor: null }),
			}),
	);
	await serveThreadWindow(page, THREAD_ID, () => state.events);
	await serveThreadContext(page, THREAD_ID, () => ({
		title: "Rename retryOnce to retry",
		cwd: CWD,
		repos: [
			{
				name: "repo",
				branch: "prismalens/shop-f1111111",
				head: "abc123def4567890",
				additions: 0,
				deletions: 0,
			},
		],
	}));
}

test.describe("#1020 — a project thread", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("add a project, start a thread, approve an edit, stop, reload, resume in the same workspace", async ({
		page,
	}) => {
		const state: ThreadState = {
			status: "running",
			repositoryId: null,
			events: [],
		};
		await installStreamDouble(page);
		await serveThread(page, state);
		let started: Record<string, unknown> | null = null;
		await page.route(
			(url) => url.pathname === "/api/threads",
			async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				started = route.request().postDataJSON() as Record<string, unknown>;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						investigationId: THREAD_ID,
						jobId: "job-1",
						queued: true,
					}),
				});
			},
		);

		// Add a project: a real folder, no service.
		await page.goto("/settings?tab=projects&add=1");
		await page.getByTestId("add-project-source").fill(process.cwd());
		await page.getByTestId("add-project-submit").click();
		await expect(page.getByTestId("project-page")).toBeVisible();
		state.repositoryId = page.url().split("/projects/")[1] ?? null;

		// Start a thread from the project's New thread.
		await page.getByTestId("project-go-new").click();
		await expect(page).toHaveURL(
			new RegExp(`/new\\?project=${state.repositoryId}$`),
		);
		await page.getByTestId("composer-input").fill("Rename retryOnce to retry");
		await page.getByTestId("composer-input").press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		expect(started).toMatchObject({
			subject: { kind: "project", repositoryId: state.repositoryId },
			text: "Rename retryOnce to retry",
		});
		await expect(page.getByTestId("thread-title")).toHaveText(
			"Rename retryOnce to retry",
		);
		// A follow-up's branch is in the details box; nothing sits under the composer (#1020).
		await expect(page.getByTestId("composer-branch")).toHaveCount(0);
		await expect(
			page.getByTestId("thread-composer").getByTestId("access-chip"),
		).toBeVisible();
		const branch = page
			.getByTestId("details-dock")
			.getByTestId("details-branch");
		await expect(branch).toHaveText("prismalens/shop-f1111111");

		// The agent edits a file, then asks to run a command.
		const ev = eventFactory("main");
		const edit = ev.agentStep("edit", "Renamed retryOnce in src/pay/retry.ts");
		const ask: CanonicalEvent = {
			kind: "permission_ask",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 1,
			ts: new Date().toISOString(),
			label: null,
			askId: ASK_ID,
			title: "pnpm test src/pay",
			detail: "pnpm test src/pay",
			toolKind: "execute",
			expiresAt: new Date(Date.now() + 600_000).toISOString(),
		} as CanonicalEvent;
		state.events = [edit, ask];
		await deliverLive(page, THREAD_ID, edit);
		await deliverLive(page, THREAD_ID, ask);
		await expect(page.getByText("Renamed retryOnce")).toBeVisible();

		// Approve.
		let answered: Record<string, unknown> | null = null;
		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/asks/${ASK_ID}`,
			async (route) => {
				answered = route.request().postDataJSON() as Record<string, unknown>;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ outcome: "approved" }),
				});
			},
		);
		await page.getByTestId("ask-approve").click();
		await expect.poll(() => answered).toMatchObject({ decision: "approve" });
		// The record closes the ask as the server would; a reload reads it from there.
		const approved = {
			kind: "permission_answer",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 2,
			ts: new Date().toISOString(),
			label: null,
			askId: ASK_ID,
			outcome: "approved",
		} as CanonicalEvent;
		state.events = [edit, ask, approved];
		await deliverLive(page, THREAD_ID, approved);

		// Stop.
		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/cancel`,
			async (route) => {
				state.status = "cancelled";
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({ id: THREAD_ID, status: "cancelled" }),
				});
			},
		);
		await page.getByTestId("composer-stop").click();

		// Reload: the thread is stopped, and what the agent did is still there.
		await page.reload();
		await expect(page.getByTestId("thread-state")).toHaveText(/Stopped by you/);
		await expect(page.getByText("Renamed retryOnce")).toBeVisible();

		// Resume: the follow-up goes to the same run, so the same workspace.
		let resumed: Record<string, unknown> | null = null;
		await page.route(
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/messages`,
			async (route) => {
				resumed = route.request().postDataJSON() as Record<string, unknown>;
				state.status = "running";
				await route.fulfill({
					status: 202,
					contentType: "application/json",
					body: JSON.stringify({ state: "resumed" }),
				});
			},
		);
		await page.getByTestId("composer-input").fill("Now run the tests");
		await page.getByTestId("composer-input").press("Enter");
		await expect
			.poll(() => resumed)
			.toMatchObject({
				text: "Now run the tests",
				kind: "chat",
			});
		await expect(page.getByTestId("thread-state")).toHaveText("Working");
		await expect(branch).toHaveText("prismalens/shop-f1111111");
	});

	test("the terminal open on a project moves to the new thread's worktree, and takes no focus", async ({
		page,
	}) => {
		const state: ThreadState = {
			status: "running",
			repositoryId: null,
			events: [],
		};
		await installStreamDouble(page);
		await serveThread(page, state);
		await page.route(
			(url) => url.pathname === "/api/threads",
			(route) =>
				route.request().method() === "POST"
					? route.fulfill({
							status: 200,
							contentType: "application/json",
							body: JSON.stringify({
								investigationId: THREAD_ID,
								jobId: "job-1",
								queued: true,
							}),
						})
					: route.fallback(),
		);
		await page.route("**/api/terminal/availability", (route) =>
			route.fulfill({ json: { available: true } }),
		);
		await page.route("**/api/terminal/ticket", (route) =>
			route.fulfill({ json: { ticket: "t" } }),
		);
		// Each shell the page opened: the thread or project it starts in, and whether it still runs.
		const shells: { at: string; open: boolean }[] = [];
		await page.routeWebSocket(/\/api\/terminal\/socket/, (ws) => {
			const q = new URL(ws.url()).searchParams;
			const shell = {
				at: q.get("thread")
					? `thread ${q.get("thread")}`
					: `project ${q.get("project")}`,
				open: true,
			};
			shells.push(shell);
			ws.onClose(() => {
				shell.open = false;
			});
		});

		await page.goto("/settings?tab=projects&add=1");
		await page.getByTestId("add-project-source").fill(process.cwd());
		await page.getByTestId("add-project-submit").click();
		await expect(page.getByTestId("project-page")).toBeVisible();
		state.repositoryId = page.url().split("/projects/")[1] ?? null;
		await page.getByTestId("project-go-new").click();
		await expect(page.getByTestId("composer-input")).toBeVisible();
		await page.keyboard.press("Control+Backquote");
		await expect
			.poll(() => shells)
			.toEqual([{ at: `project ${state.repositoryId}`, open: true }]);

		await page.getByTestId("composer-input").fill("Rename retryOnce to retry");
		await page.getByTestId("composer-input").press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${THREAD_ID}`));
		await expect
			.poll(() => shells)
			.toEqual([
				{ at: `project ${state.repositoryId}`, open: false },
				{ at: `thread ${THREAD_ID}`, open: true },
			]);
		await expect(
			page.getByRole("tablist", { name: "Terminals" }).getByRole("tab"),
		).toHaveText(["Terminal"]);
		const panel = page.getByTestId("terminal-panel");
		await expect(panel.locator(".xterm-screen")).toBeVisible();
		await expect(panel.locator(":focus")).toHaveCount(0);
	});
});
