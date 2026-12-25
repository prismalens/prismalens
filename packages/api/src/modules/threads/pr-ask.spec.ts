// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NO_CHECKS, type PrCheckRun, type PrFile, type PrFiles, type PullRequest } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { finishAction } from "./pr-ask.js";

const HEAD = "a".repeat(40);
const INPUT = { action: "merge", method: "squash", headSha: HEAD, baseRef: "main" } as const;
const run = (name: string, state: PrCheckRun["state"]) => ({ name, state }) as PrCheckRun;
const file = (path: string, additions: number, deletions: number, patch: string | null = "@@"): PrFile => ({
	path,
	status: "modified",
	additions,
	deletions,
	patch,
});
const files = (over: Partial<PrFiles> = {}): PrFiles => ({
	headSha: HEAD,
	files: [file("src/pool.ts", 40, 8), file("src/log.ts", 2, 0)],
	truncated: false,
	unavailable: null,
	...over,
});
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
	id: "pr1",
	url: "https://github.com/acme/shop/pull/7",
	host: "github",
	repo: "acme/shop",
	number: 7,
	title: "Fix the pool",
	state: "open",
	review: "approved",
	checks: { ...NO_CHECKS, state: "failing", total: 5, failed: 1, pending: 1 },
	checkRuns: [run("build", "failing"), run("unit", "passing"), run("lint", "passing"), run("docs", "neutral"), run("e2e", "pending")],
	reviewers: [{ login: "ana", state: "approved", avatarUrl: "https://avatars.example/ana" }],
	conflicts: false,
	tone: "failing",
	source: "agent",
	fetchedAt: "2026-11-07T10:00:00.000Z",
	headSha: HEAD,
	headRef: "feat",
	baseRef: "main",
	commits: 4,
	complete: true,
	...over,
});
const identity = {
	host: "github",
	repository: "acme/shop",
	repositoryUrl: "https://github.com/acme/shop",
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	title: "Fix the pool",
	head: "feat",
	base: "main",
};

describe("finishAction: what a pull request's card shows", () => {
	it("a merge has every fact the host gave, and nothing of the pins", () => {
		expect(finishAction(pr(), INPUT, { live: true, files: files() })).toEqual({
			kind: "merge",
			method: "squash",
			...identity,
			commits: 4,
			changes: {
				total: 2,
				additions: 42,
				deletions: 8,
				files: [
					{ path: "src/pool.ts", additions: 40, deletions: 8 },
					{ path: "src/log.ts", additions: 2, deletions: 0 },
				],
			},
			checks: { total: 5, failed: 1, running: 1, passed: 2, failing: ["build"] },
			reviews: [{ login: "ana", state: "approved" }],
		});
	});

	it.each([
		["enable", { kind: "auto_merge_on", method: "squash" }],
		["disable", { kind: "auto_merge_off" }],
		["ready", { kind: "mark_ready" }],
	] as const)("%s is %j", (action, expected) => {
		expect(finishAction(pr(), { ...INPUT, action }, { live: false, files: null })).toEqual({ ...expected, ...identity, commits: 4 });
	});

	it("without a fresh answer from the host it leaves out what changes on its own: checks and reviews", () => {
		const action = finishAction(pr(), INPUT, { live: false, files: files() });
		expect(action).toMatchObject({ commits: 4, changes: { total: 2 } });
		expect(action).not.toHaveProperty("checks");
		expect(action).not.toHaveProperty("reviews");
	});

	it("leaves out everything about another commit than the one being merged", () => {
		expect(finishAction(pr({ headSha: "b".repeat(40) }), INPUT, { live: true, files: files() })).toEqual({
			kind: "merge",
			method: "squash",
			...identity,
			reviews: [{ login: "ana", state: "approved" }],
		});
		expect(finishAction(pr(), INPUT, { live: true, files: files({ headSha: "b".repeat(40) }) })).not.toHaveProperty("changes");
	});

	it("the base is the one the call names, which is what the host is held to", () => {
		expect(finishAction(pr({ baseRef: "next" }), INPUT, { live: true, files: null })).toMatchObject({ base: "main" });
	});

	it.each([
		["the read was not whole", { complete: false }],
		["the host's checks were not read", { checks: { ...NO_CHECKS, state: "unknown" as const } }],
	])("leaves the checks out when %s", (_why, over) => {
		expect(finishAction(pr(over), INPUT, { live: true, files: null })).not.toHaveProperty("checks");
	});

	it("no checks at all is a known zero", () => {
		expect(finishAction(pr({ checks: NO_CHECKS, checkRuns: [] }), INPUT, { live: true, files: null })).toMatchObject({
			checks: { total: 0, failed: 0, running: 0, passed: 0, failing: [] },
		});
	});

	it("leaves out how many passed when not every check was kept", () => {
		const action = finishAction(pr({ checks: { ...NO_CHECKS, state: "failing", total: 90, failed: 1, pending: 1 } }), INPUT, { live: true, files: null });
		expect(action).toHaveProperty("checks", { total: 90, failed: 1, running: 1, failing: ["build"] });
	});

	it("a cut list of files keeps the files and leaves the totals out", () => {
		expect(finishAction(pr(), INPUT, { live: true, files: files({ files: [file("a.ts", 1, 1)], truncated: true }) })).toHaveProperty("changes", {
			files: [{ path: "a.ts", additions: 1, deletions: 1 }],
		});
	});

	it("names 50 files and still counts all of them", () => {
		const many = Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`, 1, 0));
		const action = finishAction(pr(), INPUT, { live: true, files: files({ files: many }) });
		expect(action).toMatchObject({ changes: { total: 60, additions: 60, deletions: 0 } });
		expect("changes" in action ? action.changes?.files.length : 0).toBe(50);
	});

	it("a GitLab file whose diff was left out has no line counts, so neither has the whole", () => {
		const gitlab = pr({ host: "gitlab", url: "https://gitlab.com/acme/team/shop/-/merge_requests/7", repo: "acme/team/shop" });
		const action = finishAction(gitlab, INPUT, { live: true, files: files({ files: [file("a.ts", 1, 1), file("big.sql", 0, 0, null)] }) });
		expect(action).toMatchObject({ host: "gitlab", repository: "acme/team/shop", repositoryUrl: "https://gitlab.com/acme/team/shop" });
		expect(action).toHaveProperty("changes", { total: 2, files: [{ path: "a.ts", additions: 1, deletions: 1 }, { path: "big.sql" }] });
	});

	it("files the host would not give are left out, not counted as none", () => {
		expect(finishAction(pr(), INPUT, { live: true, files: files({ files: [], unavailable: "Pull request status is off in Settings." }) })).not.toHaveProperty("changes");
	});

	it("a title and head the host never gave are left out", () => {
		const action = finishAction(pr({ title: null, headRef: undefined }), INPUT, { live: true, files: null });
		expect(action).not.toHaveProperty("title");
		expect(action).not.toHaveProperty("head");
	});
});
