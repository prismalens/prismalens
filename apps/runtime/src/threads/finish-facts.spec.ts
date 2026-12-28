// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The ask for finishing a pull request names it from what the thread holds; no host is asked. */
import { NO_CHECKS, type PullRequest } from "@prismalens/contracts";
import { describe, expect, it, vi } from "vitest";
import { ThreadWatchesService } from "./thread-watches.service.js";

const THREAD = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const PR_ID = "22222222-2222-4222-8222-222222222222";
const HEAD = "a".repeat(40);
const INPUT = {
	prId: PR_ID,
	headSha: HEAD,
	baseRef: "main",
	account: "alice",
	method: "squash",
	action: "merge",
	confirmKey: "11111111-1111-4111-8111-111111111111",
} as const;
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
	id: PR_ID,
	url: "https://github.com/acme/shop/pull/7",
	host: "github",
	repo: "acme/shop",
	number: 7,
	title: "Stored title",
	state: "open",
	review: "none",
	checks: { ...NO_CHECKS, state: "pending", total: 1, pending: 1 },
	checkRuns: [{ name: "build", state: "pending" }] as PullRequest["checkRuns"],
	reviewers: [],
	conflicts: false,
	tone: "open",
	source: "agent",
	fetchedAt: "2026-11-07T10:00:00.000Z",
	headSha: HEAD,
	complete: true,
	...over,
});
const service = (stored: PullRequest | null) => {
	const prs = { one: vi.fn(async () => stored) };
	return new ThreadWatchesService({} as never, prs as never, {} as never, {} as never, {} as never);
};

describe("ThreadWatchesService.toFinish", () => {
	it.each([
		["merge", "merge"],
		["enable", "auto_merge_on"],
		["disable", "auto_merge_off"],
		["ready", "mark_ready"],
	] as const)("names a call to %s as %s of the stored pull request", async (action, kind) => {
		expect(await service(pr({ host: "gitlab", number: 12 })).toFinish(THREAD, { ...INPUT, action } as never)).toEqual({
			action: { kind, host: "gitlab", number: 12, repo: "acme/shop" },
		});
	});

	it("reads an incomplete pull request from its host again before asking", async () => {
		const prs = { one: vi.fn(async () => pr({ complete: false })), reread: vi.fn(async () => pr({ number: 7 })) };
		const watches = new ThreadWatchesService({} as never, prs as never, {} as never, {} as never, {} as never);
		await watches.toFinish(THREAD, INPUT as never);
		expect(prs.reread.mock.calls).toEqual([[THREAD, PR_ID]]);
	});

	it("a pull request the thread does not have is refused before anyone is asked", async () => {
		expect(await service(null).toFinish(THREAD, INPUT)).toEqual({
			error: "not_found",
			message: "Pull request not found.",
			next: "Link it with pl_pr_link.",
		});
	});
});
