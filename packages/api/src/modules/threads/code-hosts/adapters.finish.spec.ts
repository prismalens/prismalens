// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Finishing a pull request through the public adapter: GitHub merge, auto-merge on/off and ready;
 * GitLab merge and auto-merge. Every write names the head the user confirmed, so a moved head is
 * refused by the host and the adapter reports it. Request shapes follow GitHub's REST merge and
 * GraphQL `EnablePullRequestAutoMergeInput.expectedHeadOid`, and GitLab's merge-request `PUT .../merge`
 * with `sha` and `auto_merge` (not re-read from the vendors' pages in this lane).
 */

import type { PrDetail, PrFinishInput } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { sourceRequestFn } from "../../integrations/source-request.js";
import { HostWriteError } from "./common.js";
import { CODE_HOSTS } from "./registry.js";

const HEAD = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const NODE = "PR_kwDOABCD1234";
const UUID = "2f1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e10";

interface Seen {
	method: string;
	path: string;
	body: Record<string, unknown> | null;
}
type Reply = { status?: number; body: unknown };

function recorder(answer: (seen: Seen) => Reply, base: string) {
	const seen: Seen[] = [];
	const impl = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const entry: Seen = {
			method: init?.method ?? "GET",
			path: url.pathname,
			body: init?.body ? JSON.parse(String(init.body)) : null,
		};
		seen.push(entry);
		const reply = answer(entry);
		return new Response(JSON.stringify(reply.body), {
			status: reply.status ?? 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	const req = sourceRequestFn(
		base,
		{ ok: true, credential: { kind: "none" } },
		{ fetchImpl: impl, maxRedirects: 0, maxBytes: 1024 * 1024 },
	);
	return { req, seen };
}

const input = (
	action: PrFinishInput["action"],
	method: PrFinishInput["method"] = "squash",
): PrFinishInput => ({
	id: UUID,
	prId: UUID,
	headSha: HEAD,
	account: "alice",
	baseRef: "main",
	method,
	action,
	confirmKey: UUID,
});

async function failure(run: Promise<unknown>) {
	const error = await run.then(
		() => null,
		(e) => e,
	);
	expect(error).toBeInstanceOf(HostWriteError);
	return error as HostWriteError;
}

describe("github finish", () => {
	const gh = CODE_HOSTS.github;
	const base = "https://api.github.com";
	const repo = "cli/cli";
	const detail = { nodeId: NODE } as PrDetail;
	const graphql = (
		operation: string,
		pr: Record<string, unknown>,
		seen: Seen[],
	) => ({
		status: 200,
		body: { data: { [operation]: { pullRequest: pr } } },
		seen,
	});

	it("merges with the confirmed head and method on the REST merge route", async () => {
		const { req, seen } = recorder(
			() => ({ body: { merged: true, sha: "m1" } }),
			base,
		);
		await gh.finish?.(req, repo, 14927, input("merge", "rebase"), detail, base);
		expect(seen).toEqual([
			{
				method: "PUT",
				path: "/repos/cli/cli/pulls/14927/merge",
				body: { sha: HEAD, merge_method: "rebase" },
			},
		]);
	});

	it("reports a 409 from a moved head as rejected, and a 200 without merged:true as rejected", async () => {
		const moved = recorder(
			() => ({ status: 409, body: { message: "Head branch was modified. Review and try the merge again." } }),
			base,
		);
		const a = await failure(
			gh.finish!(moved.req, repo, 14927, input("merge"), detail, base),
		);
		expect([a.failure, a.status, a.message]).toEqual([
			"rejected",
			409,
			"Head branch was modified. Review and try the merge again.",
		]);
		const unmerged = recorder(() => ({ body: { merged: false } }), base);
		const b = await failure(
			gh.finish!(unmerged.req, repo, 14927, input("merge"), detail, base),
		);
		expect([b.failure, b.message]).toEqual([
			"rejected",
			"The host did not merge the pull request.",
		]);
	});

	it("enables auto-merge by GraphQL with the node id, method and expectedHeadOid", async () => {
		const { req, seen } = recorder(
			() => ({
				body: {
					data: {
						enablePullRequestAutoMerge: {
							pullRequest: { id: NODE, isDraft: false, autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z" } },
						},
					},
				},
			}),
			base,
		);
		await gh.finish?.(req, repo, 14927, input("enable", "squash"), detail, base);
		expect(seen).toHaveLength(1);
		expect([seen[0]?.method, seen[0]?.path]).toEqual(["POST", "/graphql"]);
		expect(seen[0]?.body).toEqual({
			query:
				"mutation($id:ID!, $sha:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH,expectedHeadOid:$sha}){pullRequest{id isDraft autoMergeRequest{enabledAt}}}}",
			variables: { id: NODE, sha: HEAD },
		});
	});

	it("disables auto-merge without a head or method, and marks a draft ready", async () => {
		const off = recorder(
			() => ({
				body: { data: { disablePullRequestAutoMerge: { pullRequest: { id: NODE, isDraft: false, autoMergeRequest: null } } } },
			}),
			base,
		);
		await gh.finish?.(off.req, repo, 14927, input("disable"), detail, base);
		expect(off.seen[0]?.body).toEqual({
			query:
				"mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{id isDraft autoMergeRequest{enabledAt}}}}",
			variables: { id: NODE },
		});
		const ready = recorder(
			() => ({
				body: { data: { markPullRequestReadyForReview: { pullRequest: { id: NODE, isDraft: false, autoMergeRequest: null } } } },
			}),
			base,
		);
		await gh.finish?.(ready.req, repo, 14927, input("ready"), detail, base);
		expect(ready.seen[0]?.body).toEqual({
			query:
				"mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id isDraft autoMergeRequest{enabledAt}}}}",
			variables: { id: NODE },
		});
	});

	it("reports a GraphQL refusal as rejected and an unchanged pull request as unreachable", async () => {
		const refused = recorder(
			() => ({ body: { errors: [{ type: "UNPROCESSABLE", message: "Pull request is in clean status" }] } }),
			base,
		);
		const a = await failure(
			gh.finish!(refused.req, repo, 14927, input("enable"), detail, base),
		);
		expect([a.failure, a.message]).toEqual(["rejected", "Pull request is in clean status"]);
		const still = recorder(
			() => ({ body: { data: { enablePullRequestAutoMerge: { pullRequest: { id: NODE, isDraft: false, autoMergeRequest: null } } } } }),
			base,
		);
		const b = await failure(
			gh.finish!(still.req, repo, 14927, input("enable"), detail, base),
		);
		expect([b.failure, b.message]).toEqual(["unreachable", "Check the pull request on the host."]);
		const draft = recorder(
			() => ({ body: { data: { markPullRequestReadyForReview: { pullRequest: { id: NODE, isDraft: true, autoMergeRequest: null } } } } }),
			base,
		);
		expect(
			(await failure(gh.finish!(draft.req, repo, 14927, input("ready"), detail, base))).failure,
		).toBe("unreachable");
		const other = recorder(
			() => ({ body: { data: { disablePullRequestAutoMerge: { pullRequest: { id: "PR_other", isDraft: false, autoMergeRequest: null } } } } }),
			base,
		);
		expect(
			(await failure(gh.finish!(other.req, repo, 14927, input("disable"), detail, base))).failure,
		).toBe("unreachable");
	});

	it("uses the enterprise GraphQL path when the API base ends in /api/v3", async () => {
		const ent = "https://ghe.example.com/api/v3";
		const { req, seen } = recorder(
			() => ({ body: { data: { markPullRequestReadyForReview: { pullRequest: { id: NODE, isDraft: false, autoMergeRequest: null } } } } }),
			ent,
		);
		await gh.finish?.(req, repo, 1, input("ready"), detail, ent);
		expect(seen[0]?.path).toBe("/api/graphql");
	});
});

describe("gitlab finish", () => {
	const gl = CODE_HOSTS.gitlab;
	const base = "https://gitlab.com/api/v4";
	const repo = "gitlab-org/cli";
	const merge = "/api/v4/projects/gitlab-org%2Fcli/merge_requests/1500/merge";
	const detail = {} as PrDetail;

	it("merges with the confirmed sha, auto_merge false and squash false stated", async () => {
		const { req, seen } = recorder(() => ({ body: { state: "merged" } }), base);
		await gl.finish?.(req, repo, 1500, input("merge", "merge"), detail, base);
		expect(seen).toEqual([
			{ method: "PUT", path: merge, body: { sha: HEAD, auto_merge: false, squash: false } },
		]);
	});

	it("enables auto merge with sha, auto_merge true and squash false, confirmed by merge_when_pipeline_succeeds", async () => {
		const { req, seen } = recorder(
			() => ({ body: { state: "opened", merge_when_pipeline_succeeds: true } }),
			base,
		);
		await gl.finish?.(req, repo, 1500, input("enable", "merge"), detail, base);
		expect(seen).toEqual([
			{ method: "PUT", path: merge, body: { sha: HEAD, auto_merge: true, squash: false } },
		]);
	});

	it("cancels auto merge by POST to the cancel route with an empty body", async () => {
		const { req, seen } = recorder(
			() => ({ body: { state: "opened", merge_when_pipeline_succeeds: false } }),
			base,
		);
		await gl.finish?.(req, repo, 1500, input("disable", "merge"), detail, base);
		expect(seen).toEqual([
			{
				method: "POST",
				path: "/api/v4/projects/gitlab-org%2Fcli/merge_requests/1500/cancel_merge_when_pipeline_succeeds",
				body: {},
			},
		]);
	});

	it("reports a moved head (409) as rejected and an unconfirmed result as unreachable", async () => {
		const moved = recorder(
			() => ({ status: 409, body: { message: "SHA does not match HEAD of source branch" } }),
			base,
		);
		const a = await failure(
			gl.finish!(moved.req, repo, 1500, input("merge", "merge"), detail, base),
		);
		expect([a.failure, a.status, a.message]).toEqual([
			"rejected",
			409,
			"SHA does not match HEAD of source branch",
		]);
		const notMerged = recorder(() => ({ body: { state: "opened" } }), base);
		const b = await failure(
			gl.finish!(notMerged.req, repo, 1500, input("merge", "merge"), detail, base),
		);
		expect([b.failure, b.message]).toEqual(["unreachable", "Check the merge request on the host."]);
		const notQueued = recorder(
			() => ({ body: { state: "opened", merge_when_pipeline_succeeds: false } }),
			base,
		);
		const c = await failure(
			gl.finish!(notQueued.req, repo, 1500, input("enable", "merge"), detail, base),
		);
		expect([c.failure, c.message]).toEqual(["unreachable", "Check the merge request on the host."]);
	});
});
