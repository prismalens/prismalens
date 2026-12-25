// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The card for finishing a pull request opens with what the host says now, and never waits long for it. */
import { NO_CHECKS, type PrFiles, type PullRequest } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const FILES: PrFiles = {
	headSha: HEAD,
	files: [{ path: "a.ts", status: "modified", additions: 1, deletions: 0, patch: "@@" }],
	truncated: false,
	unavailable: null,
};
const PASSED = {
	title: "Title now",
	checks: { ...NO_CHECKS, state: "passing" as const, total: 1 },
	checkRuns: [{ name: "build", state: "passing" }] as PullRequest["checkRuns"],
};
type Asked = { pr: PullRequest; answered: boolean };
/** What the host answers now, and what is stored when it does not. */
const fresh = (over: Partial<PullRequest> = {}): Asked => ({ pr: pr(over), answered: true });
const unanswered = (over: Partial<PullRequest> = {}): Asked => ({ pr: pr(over), answered: false });
const never = () => new Promise<never>(() => {});

function service(over: { prStatus?: boolean; askHost?: () => Promise<Asked | null>; files?: () => Promise<PrFiles>; one?: () => Promise<PullRequest | null> } = {}) {
	const prs = {
		one: vi.fn(over.one ?? (async () => pr())),
		askHost: vi.fn(over.askHost ?? (async () => fresh(PASSED))),
		files: vi.fn(over.files ?? (async () => FILES)),
	};
	const value = JSON.stringify({ prStatus: over.prStatus ?? true });
	const prisma = { setting: { findUnique: async () => ({ value }) } };
	return { prs, svc: new ThreadWatchesService(prisma as never, prs as never, {} as never, {} as never, {} as never) };
}

beforeEach(() => {
	vi.useFakeTimers({ now: new Date("2026-11-07T12:00:00.000Z") });
});
afterEach(() => vi.useRealTimers());

describe("ThreadWatchesService.toFinish", () => {
	it("shows the host's answer of now, not the stored one", async () => {
		const { svc, prs } = service();
		expect(await svc.toFinish(THREAD, INPUT)).toMatchObject({
			action: { kind: "merge", title: "Title now", checks: { total: 1, running: 0, passed: 1 }, changes: { total: 1 } },
		});
		expect(prs.askHost).toHaveBeenCalledWith(THREAD, PR_ID);
		expect(prs.files).toHaveBeenCalledWith(THREAD, PR_ID, { fresh: true });
	});

	it.each([
		["fails", { askHost: async () => Promise.reject(new Error("reset")), files: async () => Promise.reject(new Error("reset")) }],
		["was read last time but not now", { askHost: async () => unanswered({ stale: true, complete: false }), files: async () => Promise.reject(new Error("reset")) }],
	])("when the host %s it still opens, with the stored title and no checks, reviews or files", async (_how, over) => {
		const answer = await service(over).svc.toFinish(THREAD, INPUT);
		expect(answer).toMatchObject({ action: { kind: "merge", title: "Stored title", number: 7 } });
		for (const fact of ["checks", "reviews", "changes"]) expect(answer).not.toHaveProperty(`action.${fact}`);
	});

	it("when no host could be asked, what was stored in this same millisecond is not shown as today's checks, reviews or files", async () => {
		const { svc } = service({ askHost: async () => unanswered({ ...PASSED, fetchedAt: new Date().toISOString() }) });
		const answer = await svc.toFinish(THREAD, INPUT);
		expect(answer).toMatchObject({ action: { title: "Title now" } });
		for (const fact of ["checks", "reviews", "changes"]) expect(answer).not.toHaveProperty(`action.${fact}`);
	});

	it("files read while the branch moved are left out", async () => {
		const { svc } = service({ askHost: async () => fresh({ ...PASSED, headSha: "b".repeat(40) }) });
		const answer = await svc.toFinish(THREAD, INPUT);
		expect(answer).toMatchObject({ action: { title: "Title now" } });
		expect(answer).not.toHaveProperty("action.changes");
	});

	it("files are asked for only once the commit to finish is the stored one, and the host is asked again after them", async () => {
		const order: string[] = [];
		const { svc } = service({
			one: async () => pr({ headSha: "b".repeat(40) }),
			askHost: async () => {
				order.push("request");
				return fresh(PASSED);
			},
			files: async () => {
				order.push("files");
				return FILES;
			},
		});
		expect(await svc.toFinish(THREAD, INPUT)).toMatchObject({ action: { changes: { total: 1 } } });
		expect(order).toEqual(["request", "files", "request"]);
	});

	it("when the host never answers it opens after five seconds for the files and five for the request", async () => {
		const { svc } = service({ askHost: never, files: never });
		let opened = false;
		const answer = svc.toFinish(THREAD, INPUT).finally(() => {
			opened = true;
		});
		await vi.advanceTimersByTimeAsync(9_999);
		expect(opened).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(opened).toBe(true);
		expect(await answer).toEqual({
			action: {
				kind: "merge",
				method: "squash",
				host: "github",
				repository: "acme/shop",
				repositoryUrl: "https://github.com/acme/shop",
				number: 7,
				url: "https://github.com/acme/shop/pull/7",
				title: "Stored title",
				base: "main",
			},
		});
	});

	it("with Follow pull requests off it asks the host nothing", async () => {
		const { svc, prs } = service({ prStatus: false });
		expect(await svc.toFinish(THREAD, INPUT)).toMatchObject({ action: { title: "Stored title" } });
		expect(prs.askHost).not.toHaveBeenCalled();
		expect(prs.files).not.toHaveBeenCalled();
	});

	it("a pull request the thread does not have is refused before anyone is asked", async () => {
		const { svc } = service({ one: async () => null, askHost: async () => null });
		expect(await svc.toFinish(THREAD, INPUT)).toEqual({
			error: "not_found",
			message: "Pull request not found.",
			next: "Link it with pl_pr_link.",
		});
	});
});
