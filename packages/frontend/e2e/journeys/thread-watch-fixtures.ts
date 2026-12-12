// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";
import type { CanonicalEvent, WorktreeChanges } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import {
	RUN_ID,
	serveThreadContext,
	serveThreadWindow,
} from "./live-stream-fixtures";

export const WATCH_THREAD_ID = "f5555555-5555-4555-8555-555555555555";
export const WATCH_ASK_ID = "f6666666-6666-4666-8666-666666666666";
export const WATCH_CWD = "/tmp/worktrees/pl-f5555555";
export const WATCH_HEAD = "abc123def4567890abc123def4567890abc12345";

export interface WatchThreadState {
	status: string;
	kind?: string;
	events: CanonicalEvent[];
	changes: WorktreeChanges;
}

export const WATCH_CHANGED: WorktreeChanges = {
	repos: [
		{
			state: "ok",
			repo: "repo",
			base: WATCH_HEAD,
			branch: "prismalens/shop-f5555555",
			files: [
				{
					path: "src/pay/retry.ts",
					status: "modified",
					additions: 77,
					deletions: 3,
				},
				{
					path: "src/pay/backoff.ts",
					status: "added",
					additions: 0,
					deletions: 0,
				},
			],
			additions: 77,
			deletions: 3,
			patch:
				"diff --git a/src/pay/retry.ts b/src/pay/retry.ts\n--- a/src/pay/retry.ts\n+++ b/src/pay/retry.ts\n@@ -1 +1 @@\n-retry()\n+retry({ backoff })\n",
			omitted: null,
			truncated: false,
		},
	],
};

/** Stateful sequence builder so each thread session starts at seq 0. */
export function createWatchBuilder(t0 = Date.now() - 10 * 60_000) {
	let seq = 0;
	const at = (s: number) => new Date(t0 + s * 1000).toISOString();
	const base = (s: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq: seq++,
		ts: at(s),
		label: null,
	});
	const operator = (
		s: number,
		text: string,
		delivered = true,
	): CanonicalEvent =>
		({
			kind: "operator_message",
			...base(s),
			text,
			mode: "queue",
			delivered,
		}) as CanonicalEvent;
	const work = (s: number): CanonicalEvent[] =>
		[
			{
				kind: "agent_step",
				...base(s),
				text: "",
				toolCalls: [
					{
						toolCallId: "c-cmd",
						name: "Bash",
						args: { command: "pnpm test src/pay" },
					},
					{
						toolCallId: "c-edit",
						name: "Edit",
						args: { file_path: `${WATCH_CWD}/src/pay/retry.ts` },
					},
					{
						toolCallId: "c-pl",
						name: "mcp__prismalens-1__incidents_similar",
						args: {},
					},
				],
			},
			{
				kind: "tool_result",
				...base(s + 1),
				result: {
					name: "Bash",
					toolCallId: "c-cmd",
					source: "Bash(pnpm test src/pay)",
					ok: true,
					preview: "3 passed",
				},
			},
			{
				kind: "tool_result",
				...base(s + 2),
				result: {
					name: "Edit",
					toolCallId: "c-edit",
					toolCategory: "file",
					source: "Edit(src/pay/retry.ts)",
					ok: true,
					preview: "ok",
				},
			},
			{
				kind: "harness_tool_call",
				...base(s + 3),
				server: "prismalens-1",
				name: "pl_incidents_similar",
				at: at(s + 3),
				turn: "first",
				output: "INC-7 retry storm\nmore lines",
			},
			{
				kind: "tool_result",
				...base(s + 4),
				result: {
					name: "mcp__prismalens-1__incidents_similar",
					toolCallId: "c-pl",
					source: "pl_incidents_similar",
					ok: true,
					preview: "INC-7",
				},
			},
			{
				kind: "finding_recorded",
				...base(s + 5),
				finding: {
					type: "evidence",
					id: "e1",
					observation: "Retries have no backoff",
					source: "src/pay/retry.ts",
					quote: "retry()",
					direction: "supports",
					anchor: null,
					at: at(s + 5),
				},
			},
		] as CanonicalEvent[];
	return { at, base, operator, work };
}

/** A person-started thread with a waiting permission ask in the composer dock. */
export function waitingAskThreadState(): WatchThreadState {
	const { base, operator, work } = createWatchBuilder();
	return {
		status: "running",
		changes: WATCH_CHANGED,
		events: [
			operator(0, "Add backoff to retries"),
			...work(5),
			{
				kind: "permission_ask",
				...base(20),
				askId: WATCH_ASK_ID,
				title: "pnpm test",
				detail: "pnpm test",
				toolKind: "execute",
				expiresAt: new Date(Date.now() + 600_000).toISOString(),
			} as CanonicalEvent,
		],
	};
}

/** Route the watched thread's endpoints for `state`. */
export async function serveWatchThread(
	page: Page,
	state: WatchThreadState,
): Promise<void> {
	const t0 = Date.now() - 10 * 60_000;
	const at = (s: number) => new Date(t0 + s * 1000).toISOString();
	const row = () => ({
		id: WATCH_THREAD_ID,
		incidentId: null,
		serviceId: null,
		scheduleId: null,
		repositoryId: null,
		subject: "none",
		status: state.status,
		kind: state.kind ?? "chat",
		title: "Add backoff to retries",
		accessLevel: "supervised",
		harness: null,
		model: null,
		effort: null,
		hasReport: false,
		startedAt: at(0),
		completedAt: state.status === "running" ? null : at(400),
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		report: null,
		error: null,
		liveTurn: state.status === "running" ? "answer" : null,
		workspace: {
			layout: "single",
			cwd: WATCH_CWD,
			repos: [
				{
					name: "repo",
					dir: WATCH_CWD,
					sourceKind: "folder",
					url: "/code/shop",
					subPath: null,
					connectionId: null,
					head: WATCH_HEAD,
					branch: "prismalens/shop-f5555555",
					services: [],
				},
			],
		},
		resumable: state.status !== "running",
		resumeBlockedReason: null,
		continuable: false,
		createdAt: at(0),
		updatedAt: at(0),
	});
	const json = (body: unknown) => ({
		status: 200,
		contentType: "application/json",
		body: JSON.stringify(body),
	});
	await page.route(
		(url) => url.pathname === `/api${threadPath(WATCH_THREAD_ID)}`,
		(route) => route.fulfill(json(row())),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(WATCH_THREAD_ID)}/status`,
		(route) => route.fulfill(json({ investigation: row(), job: null })),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(WATCH_THREAD_ID)}/events`,
		(route) => route.fulfill(json({ events: state.events, nextCursor: null })),
	);
	await serveThreadWindow(page, WATCH_THREAD_ID, () => state.events);
	await serveThreadContext(page, WATCH_THREAD_ID, () => ({
		title: "Add backoff to retries",
		cwd: WATCH_CWD,
		repos: [
			{
				name: "repo",
				branch: "prismalens/shop-f5555555",
				head: WATCH_HEAD,
				...(state.changes.repos[0]?.state === "ok"
					? { additions: 77, deletions: 3 }
					: { additions: null, deletions: null }),
			},
		],
	}));
	await page.route(
		(url) => url.pathname === `/api${threadPath(WATCH_THREAD_ID)}/changes`,
		(route) => route.fulfill(json(state.changes)),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(WATCH_THREAD_ID)}/workspaces`,
		(route) => route.fulfill(json({ workspaces: [], canEdit: false })),
	);
}
