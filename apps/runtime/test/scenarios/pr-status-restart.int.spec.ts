// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";
import { findPrWake, pollPullRequests, readWake, runWakePass, seedPrSubscribedThread } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 32_000 }); // slowest test 10431 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
const realFetch = globalThis.fetch;

let commentsResponse: unknown[] = [];
const checkRunsResponse = {
	total_count: 1,
	check_runs: [
		{
			id: 101,
			name: "build",
			status: "completed",
			conclusion: "failure",
			head_sha: "c111111",
			html_url: "https://ci.example.com/build/1",
		},
	],
};

const pullResponse = {
	title: "Fix bug",
	state: "open",
	mergeable: true,
	head: {
		sha: "c111111",
		ref: "fix-bug",
		repo: { full_name: "acme/shop" },
	},
	base: { ref: "main" },
	user: { login: "alice", avatar_url: null },
	requested_reviewers: [],
	requested_teams: [],
};

beforeAll(async () => {
	vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.host !== "api.github.com") return realFetch(input, init);

		if (url.pathname === "/repos/acme/shop/pulls/123") {
			return new Response(JSON.stringify(pullResponse), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/repos/acme/shop/pulls/123/reviews") {
			return new Response("[]", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/repos/acme/shop/commits/c111111/check-runs") {
			return new Response(JSON.stringify(checkRunsResponse), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/repos/acme/shop/issues/123/comments") {
			return new Response(JSON.stringify(commentsResponse), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/repos/acme/shop/pulls/123/comments") {
			return new Response("[]", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/graphql") {
			return new Response(
				JSON.stringify({
					data: {
						repository: {
							pullRequest: {
								reviewThreads: {
									pageInfo: { hasNextPage: false, endCursor: null },
									nodes: [],
								},
							},
						},
					},
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		}
		if (url.pathname === "/repos/acme/shop/commits/c111111/statuses") {
			return new Response("[]", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		if (url.pathname === "/repos/acme/shop/issues/123/events") {
			return new Response("[]", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response("{}", { status: 404 });
	}) as typeof fetch);

	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllGlobals();
});

describe("PR status delivery across restart scenario (#1024 surface F)", () => {
	it("a fake git host fixture serves a PR; a failing check is delivered once; restart; a new comment is delivered once and the check line is not repeated", async () => {
		const now = new Date();
		const thread = await seedPrSubscribedThread(pl, now);

		// 1. First tick polls git host and detects failing check
		await pollPullRequests(pl, now);

		// Wake was scheduled 60s later
		const wake1 = await findPrWake(pl, thread.id);
		expect(wake1).not.toBeNull();
		expect(wake1?.payload).toContain("failing check");

		// Deliver the wake via session lifecycle (resumes finished thread)
		const afterBatch1 = new Date(now.getTime() + 61_000);
		await runWakePass(pl, afterBatch1);

		// Wake is completed and thread is resumed
		const admittedWake1 = await readWake(pl, wake1!.id);
		expect(admittedWake1?.state).toBe("done");

		// Wait for thread to finish before restarting
		await eventually(
			() => pl.api<{ status: string }>(`${threadPath(thread.id)}`),
			(i) => i.status === "completed",
			"the thread to complete turn 1",
			30_000,
		);

		// 2. Restart PrismaLens
		await pl.stop();
		await pl.boot();

		// Update git host: failing check still present, but new comment arrives
		commentsResponse = [
			{
				id: 201,
				body: "Could you inspect the failure?",
				created_at: new Date(now.getTime() + 10_000).toISOString(),
				updated_at: new Date(now.getTime() + 10_000).toISOString(),
				user: { login: "carol", type: "User" },
			},
		];

		// Tick after restart (e.g. 2 minutes later)
		const restartTime = new Date(now.getTime() + 120_000);
		await pollPullRequests(pl, restartTime);

		// Second wake should carry ONLY the new comment, NOT repeating the failing check line
		const wake2 = await findPrWake(pl, thread.id, wake1!.id);
		expect(wake2).not.toBeNull();
		expect(wake2?.reason).toContain("@carol");
		expect(wake2?.reason).toContain("Could you inspect the failure?");
		expect(JSON.stringify(wake2)).not.toContain("failing check");
		expect(wake2?.reason.includes("check failed")).toBe(false);

		// Deliver second wake (resumes thread)
		const afterBatch2 = new Date(restartTime.getTime() + 61_000);
		await runWakePass(pl, afterBatch2);

		const admittedWake2 = await readWake(pl, wake2!.id);
		expect(admittedWake2?.state).toBe("done");
	}, 90_000);
});
