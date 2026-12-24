// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PullRequest } from "@prismalens/contracts";
import { autoAllowed, executeTool, resultValue, runView, servedTo } from "@prismalens/integrations/harness";
import { describe, expect, it, vi } from "vitest";
import { type WatchesData, watchTools } from "./watches.js";

const ctx = { runId: "run-1", signal: new AbortController().signal };

function tools(over: Partial<WatchesData> = {}) {
	const data = {
		wakeup: vi.fn(async () => ({ at: "2026-01-01T01:00:00.000Z", replaced: false })),
		link: vi.fn(async () => ({
			pr: {
				id: "pr-1",
				repo: "acme/api",
				number: 7,
				title: "Fix the pool",
				state: "open",
				review: "none",
				checks: "pending",
			} as unknown as PullRequest,
		})),
		subscribe: vi.fn(async () => ({ value: { id: "sub-1", subscribed: true } })),
		unsubscribe: vi.fn(async () => ({ value: { stopped: true } })),
		subscriptions: vi.fn(async () => ({ value: { subscriptions: [] } })),
		...over,
	} satisfies WatchesData;
	const byName = Object.fromEntries(watchTools(data).map((t) => [t.name, t]));
	const call = async (name: string, args: unknown, signal = ctx.signal) => {
		// The level allows every call here: level-rule.int.spec.ts holds what it asks and refuses.
		const c = await executeTool(byName[name] as never, args, { ...ctx, signal, byLevel: (tool, input, run) => tool.run(input, run) });
		return { isError: c.isError, body: resultValue(c.output) };
	};
	return { data, call };
}

describe("the wake and PR tools (#1024 spec B)", () => {
	it("pl_wakeup_schedule passes the delay and reason with the run's id and says what it scheduled", async () => {
		const { data, call } = tools();
		const r = await call("pl_wakeup_schedule", { delaySeconds: 600, reason: "check the rollout" });
		expect(data.wakeup).toHaveBeenCalledWith("run-1", 600, "check the rollout");
		expect(r.body).toEqual({ scheduled: "2026-01-01T01:00:00.000Z", replacedEarlier: false });
	});

	it("pl_wakeup_schedule answers disabled when the user has been silent, and run_ended for any other refusal", async () => {
		const silent = tools({
			wakeup: async () => ({
				error: "The user has not written in this thread for 7 days.",
				silent: true,
			}),
		});
		const held = await silent.call("pl_wakeup_schedule", { delaySeconds: 60, reason: "again" });
		expect(held.isError).toBe(true);
		expect(held.body).toEqual({
			error: "disabled",
			message: "The user has not written in this thread for 7 days.",
			next: "Ask the user to keep this running.",
		});
		const ended = tools({ wakeup: async () => ({ error: "the thread has ended" }) });
		const r = await ended.call("pl_wakeup_schedule", { delaySeconds: 60, reason: "again" });
		expect(r.isError).toBe(true);
		expect(r.body).toEqual({
			error: "run_ended",
			message: "the thread has ended",
			next: "Finish without a wake.",
		});
	});

	it("pl_wakeup_schedule refuses a delay outside 60 to 86,400 seconds", async () => {
		const { data, call } = tools();
		expect((await call("pl_wakeup_schedule", { delaySeconds: 59, reason: "x" })).isError).toBe(true);
		expect((await call("pl_wakeup_schedule", { delaySeconds: 86_401, reason: "x" })).isError).toBe(true);
		expect(data.wakeup).not.toHaveBeenCalled();
	});

	it("pl_pr_link answers the PR's id and state, or invalid_input when it cannot link", async () => {
		const { data, call } = tools();
		const ok = await call("pl_pr_link", { url: "https://github.com/acme/api/pull/7" });
		expect(data.link).toHaveBeenCalledWith("run-1", "https://github.com/acme/api/pull/7");
		expect(ok.body).toEqual({
			id: "pr-1",
			pr: "acme/api#7",
			title: "Fix the pool",
			state: "open",
			review: "none",
			checks: "pending",
		});
		const bad = tools({ link: async () => ({ error: "PrismaLens does not know that repository" }) });
		const r = await bad.call("pl_pr_link", { url: "https://github.com/other/repo/pull/1" });
		expect(r.isError).toBe(true);
		expect(r.body.error).toBe("invalid_input");
	});

	it("pl_pr_subscribe answers the subscription, limit_reached past the cap, invalid_input for an unlinked PR", async () => {
		const { data, call } = tools();
		const ok = await call("pl_pr_subscribe", { pr: "https://github.com/acme/api/pull/7" });
		expect(data.subscribe).toHaveBeenCalledWith("run-1", expect.objectContaining({ pr: "https://github.com/acme/api/pull/7" }));
		expect(ok.body).toEqual({ id: "sub-1", subscribed: true });
		const capped = tools({ subscribe: async () => ({ error: "limit_reached", message: "10 subscriptions", next: "Cancel one" }) });
		const full = await capped.call("pl_pr_subscribe", { pr: "https://github.com/acme/api/pull/8" });
		expect(full.isError).toBe(true);
		expect(full.body.error).toBe("limit_reached");
		const unlinked = tools({ subscribe: async () => ({ error: "invalid_input", message: "not linked", next: "Link it" }) });
		const r = await unlinked.call("pl_pr_subscribe", { pr: "nope" });
		expect(r.isError).toBe(true);
		expect(r.body.error).toBe("invalid_input");
	});

	it("pl_pr_unsubscribe passes the subscription or PR and answers whether it stopped", async () => {
		const { data, call } = tools();
		expect((await call("pl_pr_unsubscribe", { pr: "https://github.com/acme/api/pull/7" })).body).toEqual({ stopped: true });
		expect(data.unsubscribe).toHaveBeenCalledWith("run-1", { pr: "https://github.com/acme/api/pull/7" });
		const none = tools({ unsubscribe: async () => ({ value: { stopped: false } }) });
		expect((await none.call("pl_pr_unsubscribe", { pr: "https://github.com/acme/api/pull/9" })).body).toEqual({ stopped: false });
	});

	it("pl_pr_subscriptions returns the thread's subscriptions", async () => {
		const { data, call } = tools();
		expect((await call("pl_pr_subscriptions", {})).body).toEqual({ subscriptions: [] });
		expect(data.subscriptions).toHaveBeenCalledWith("run-1");
	});

	it("offers the wake and subscribe tools to an attended run and withholds them from an unattended one", () => {
		const all = watchTools({} as WatchesData);
		const names = (attended: boolean) => servedTo(all, { attended }).map((t) => t.name);
		expect(names(true)).toEqual(expect.arrayContaining(["pl_wakeup_schedule", "pl_pr_subscribe"]));
		expect(names(false)).not.toContain("pl_wakeup_schedule");
		expect(names(false)).not.toContain("pl_pr_subscribe");
	});

	it("offers pl_pr_link, pl_pr_unsubscribe and pl_pr_subscriptions to an unattended run", () => {
		const names = servedTo(watchTools({} as WatchesData), { attended: false }).map((t) => t.name);
		expect(names).toEqual(
			expect.arrayContaining(["pl_pr_link", "pl_pr_unsubscribe", "pl_pr_subscriptions"]),
		);
	});
});

describe("the pull request tools (#1176)", () => {
	const PR_UUID = "11111111-1111-4111-8111-111111111111";
	const KEY = "22222222-2222-4222-8222-222222222222";
	const unavailable = {
		error: "disabled",
		message: "Pull request actions unavailable.",
		next: "Open the pull request on the host.",
	};

	it("pl_pr_link answers the account, head, base, merge settings, only failing rerunnable runs and every conversation", async () => {
		const { call } = tools({
			link: async () => ({
				pr: {
					id: "pr-1",
					repo: "acme/api",
					number: 7,
					title: "Fix the pool",
					state: "open",
					review: "none",
					checks: "failing",
					account: "octo",
					headSha: "abc123",
					baseRef: "main",
					mergeMethods: ["squash", "rebase"],
					autoMerge: true,
					checkRuns: [
						{ id: "r1", name: "unit", state: "failing", rerunnable: true },
						{ id: "r2", name: "lint", state: "failing", rerunnable: false },
						{ id: "r3", name: "e2e", state: "passing", rerunnable: true },
						{ id: "r4", name: "docs", state: "pending", rerunnable: true },
					],
					reviewThreads: [
						{ id: "t1", path: "src/a.ts", line: 12, resolved: false, author: "bot", excerpt: "x" },
						{ id: "t2", path: "src/b.ts", line: null, resolved: true, author: "bot", excerpt: "y" },
					],
				} as unknown as PullRequest,
			}),
		});
		const r = await call("pl_pr_link", { url: "https://github.com/acme/api/pull/7" });
		expect(r.isError).toBe(false);
		expect(r.body).toEqual({
			id: "pr-1",
			account: "octo",
			headSha: "abc123",
			baseRef: "main",
			mergeMethods: ["squash", "rebase"],
			autoMerge: true,
			runs: [{ id: "r1", name: "unit" }],
			conversations: [
				{ id: "t1", path: "src/a.ts", line: 12, resolved: false },
				{ id: "t2", path: "src/b.ts", line: null, resolved: true },
			],
			pr: "acme/api#7",
			title: "Fix the pool",
			state: "open",
			review: "none",
			checks: "failing",
		});
	});

	it("pl_pr_link leaves runs and conversations out when the host gave none", async () => {
		const { call } = tools();
		const r = await call("pl_pr_link", { url: "https://github.com/acme/api/pull/7" });
		expect(r.body).not.toHaveProperty("runs");
		expect(r.body).not.toHaveProperty("conversations");
	});

	it("pl_pr_finish answers a handler failure with its error, message and next", async () => {
		const { call } = tools({
			finish: async () => ({ error: "not_found", message: "gone", next: "Link it again" }),
		});
		const r = await call("pl_pr_finish", {
			prId: PR_UUID,
			account: "octo",
			headSha: "abc123",
			baseRef: "main",
			method: "merge",
			action: "ready",
			confirmKey: KEY,
		});
		expect(r.isError).toBe(true);
		expect(r.body).toEqual({ error: "not_found", message: "gone", next: "Link it again" });
	});

	it("pl_pr_finish answers disabled with host advice when no finish handler exists", async () => {
		const { call } = tools();
		const r = await call("pl_pr_finish", {
			prId: PR_UUID,
			account: "octo",
			headSha: "abc123",
			baseRef: "main",
			method: "merge",
			action: "enable",
			confirmKey: KEY,
		});
		expect(r.isError).toBe(true);
		expect(r.body).toEqual(unavailable);
	});

	it("pl_pr_update answers disabled with host advice when no update handler exists", async () => {
		const { call } = tools();
		const r = await call("pl_pr_update", {
			change: { action: "rerun", prId: PR_UUID, runId: "r1", confirmKey: KEY },
		});
		expect(r.isError).toBe(true);
		expect(r.body).toEqual(unavailable);
	});

	it("offers pl_pr_update and pl_pr_finish to an attended run and withholds them from an unattended one", () => {
		const all = watchTools({} as WatchesData);
		const names = (attended: boolean) => servedTo(all, { attended }).map((t) => t.name);
		expect(names(true)).toEqual(expect.arrayContaining(["pl_pr_update", "pl_pr_finish"]));
		expect(names(false)).not.toContain("pl_pr_update");
		expect(names(false)).not.toContain("pl_pr_finish");
	});

	it("leaves pl_pr_update to the agent's own prompt, and allows the calls PrismaLens asks about itself, so one call is one card", () => {
  const allowed = autoAllowed(runView(watchTools({} as WatchesData), {search:false}));
  expect(allowed).toContain("pl_pr_link");
  expect(allowed).toEqual(expect.arrayContaining(["pl_pr_finish", "pl_pr_create", "pl_turn_revert"]));
  expect(allowed).not.toContain("pl_pr_update");
	});
});

describe("the turn revert and PR create tools", () => {
	it("pl_turn_revert forwards the turn with the run id and answers the handler's value", async () => {
		const queueRevert = vi.fn(async () => ({ value: { queued: true } }));
		const { call } = tools({ queueRevert });
		const r = await call("pl_turn_revert", { turn: 3 });
		expect(queueRevert).toHaveBeenCalledExactlyOnceWith("run-1", 3);
		expect(r.body).toEqual({ queued: true });
	});

	it("pl_turn_revert answers disabled with the Changes advice when no handler exists", async () => {
		const { call } = tools();
		const r = await call("pl_turn_revert", {});
		expect(r.isError).toBe(true);
		expect(r.body).toEqual({
			error: "disabled",
			message: "Turn snapshots unavailable.",
			next: "Open Changes in the thread.",
		});
	});

	it("pl_pr_create forwards the parsed input and the run id, and answers the result", async () => {
		const createPr = vi.fn(async () => ({ message: "Opened", url: "https://github.com/acme/api/pull/9" }));
		const { call } = tools({ createPr });
		const r = await call("pl_pr_create", { title: "Fix", base: "main", head: "fix" });
		expect(createPr).toHaveBeenCalledExactlyOnceWith(
			"run-1",
			{ title: "Fix", body: "", base: "main", head: "fix", labels: [] },
			expect.any(AbortSignal),
		);
		expect(r.isError).toBe(false);
		expect(r.body).toEqual({ message: "Opened", url: "https://github.com/acme/api/pull/9" });
	});

	it("pl_pr_create hands createPr a signal that aborts when the run's signal aborts", async () => {
		const run = new AbortController();
		let given: AbortSignal | undefined;
		const createPr = vi.fn(async (_id: string, _input: unknown, signal: AbortSignal) => {
			given = signal;
			return { message: "Opened" };
		});
		const { call } = tools({ createPr });
		await call("pl_pr_create", { title: "Fix", base: "main", head: "fix" }, run.signal);
		expect(given?.aborted).toBe(false);
		run.abort();
		expect(given?.aborted).toBe(true);
	});

	it("pl_pr_create answers invalid_input with the handler's message when it reports an error", async () => {
		const { call } = tools({ createPr: async () => ({ message: "No commits to open", error: true }) });
		const r = await call("pl_pr_create", { title: "Fix", base: "main", head: "fix" });
		expect(r.isError).toBe(true);
		expect(r.body).toEqual({
			error: "invalid_input",
			message: "No commits to open",
			next: "Correct the problem and retry.",
		});
	});

	it("pl_pr_create answers invalid_input saying Git actions are unavailable when no handler exists", async () => {
		const { call } = tools();
		const r = await call("pl_pr_create", { title: "Fix", base: "main", head: "fix" });
		expect(r.isError).toBe(true);
		expect(r.body).toEqual({
			error: "invalid_input",
			message: "Git actions unavailable.",
			next: "Correct the problem and retry.",
		});
	});
});
