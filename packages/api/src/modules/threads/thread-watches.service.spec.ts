// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NO_CHECKS, type PullRequest } from "@prismalens/contracts";
import { ORPCError } from "@orpc/nest";
import { describe, expect, it, vi } from "vitest";
import { watchTools } from "../gateway/tools/watches.js";
import {
	ThreadWatchesService,
	watchMet,
} from "./thread-watches.service.js";

const THREAD = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
	id: "pr1",
	url: "https://github.com/acme/shop/pull/12",
	host: "github",
	repo: "acme/shop",
	number: 12,
	title: "Fix pool",
	state: "open",
	review: "review_required",
	checks: { ...NO_CHECKS, state: "pending", total: 2, pending: 2 },
	conflicts: false,
	tone: "attention",
	source: "agent",
	fetchedAt: null,
	...over,
});

/** The service over in-memory wakes and events. */
function harness(opts: { prs?: PullRequest[] } = {}) {
	const events: Record<string, unknown>[] = [];
	const wakes: { kind: string; at: Date; reason: string; state: string; payload?: Record<string, unknown> }[] = [];
	const prs = opts.prs ?? [pr()];
	const spoke = {
		createdAt: new Date("2026-11-01T00:00:00.000Z"),
		at: new Date("2026-11-24T12:00:00.000Z") as Date | null,
		events: [] as { event: string }[],
	};
	const prisma = {
		investigation: {
			findUnique: vi.fn(async () => ({
				id: THREAD,
				createdAt: spoke.createdAt,
				lastPersonMessageAt: spoke.at,
			})),
			updateMany: vi.fn(async ({ data }: { data: { lastPersonMessageAt?: Date } }) => {
				if (data.lastPersonMessageAt) spoke.at = data.lastPersonMessageAt;
				return { count: 1 };
			}),
		},
		investigationEvent: {
			findMany: vi.fn(async () => spoke.events),
		},
		threadWake: {
			count: vi.fn(async ({ where }: { where: { kind: { in: string[] } } }) =>
				wakes.filter((w) => where.kind.in.includes(w.kind)).length,
			),
			findMany: vi.fn(async () => wakes.map((_, i) => ({ id: `wake-id-${i}` }))),
		},
		$transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
			const beforeWakes = structuredClone(wakes);
			try {
				return await fn({
					threadWake: prisma.threadWake,
					investigationEvent: {
						aggregate: async () => ({ _max: { seq: events.length - 1 } }),
						create: async ({ data }: { data: { event: string } }) =>
							events.push(JSON.parse(data.event)),
					},
				});
			} catch (error) {
				wakes.splice(0, wakes.length, ...beforeWakes);
				throw error;
			}
		}),
	};
	const wakeSvc = {
		latest: vi.fn(async (_t: string, kind: string) =>
			[...wakes].reverse().find((w) => w.kind === kind) ?? null,
		),
		schedule: vi.fn(async (_t: string, kind: string, at: Date, reason: string) => {
			for (const w of wakes)
				if (w.kind === kind && w.state === "pending") w.state = "cancelled";
			wakes.push({ kind, at, reason, state: "pending", payload: {} });
			return "w";
		}),
	};
	const prSvc = {
		stored: vi.fn(async () => prs),
		linkFromUser: vi.fn(async (_t: string, url: string) => {
			if (!url.includes("acme"))
				throw new ORPCError("BAD_REQUEST", { message: "not on a repository PrismaLens knows" });
			return prs[0] as PullRequest;
		}),
	};
	const subs = {
		subscribe: vi.fn(async () => ({ ok: true })),
		unsubscribe: vi.fn(async () => ({ ok: true })),
		forTool: vi.fn(async () => ({ ok: true })),
	};
	const bus = { publish: vi.fn() };
	const git = { execute: vi.fn(async()=>({message:"Linked",url:"https://github.com/acme/shop/pull/12"})) };
 const svc = new ThreadWatchesService(
		prisma as never,
		prSvc as never,
		wakeSvc as never,
		subs as never,
		bus as never,git as never,
	);
	return { git,svc, events, wakes, prs, prSvc, wakeSvc, subs, bus, prisma, spoke };
}

describe("pl_wakeup_schedule, pl_pr_link and subscriptions (#1024 spec B, #1179)", () => {
	it("tells when a watch ends: checks finished, a review decision, the merge, or a closed PR for any of them", () => {
		expect(watchMet(pr(), "checks_done")).toBeNull();
		expect(watchMet(pr({ checks: { ...NO_CHECKS, state: "failing", total: 2, failed: 1 } }), "checks_done")).toBe("checks failing (1 failed)");
		expect(watchMet(pr({ checks: { ...NO_CHECKS, state: "passing", total: 2 } }), "checks_done")).toBe("checks passing");
		expect(watchMet(pr(), "review")).toBeNull();
		expect(watchMet(pr({ review: "approved" }), "review")).toBe("approved");
		expect(watchMet(pr({ review: "changes_requested" }), "review")).toBe("changes requested");
		expect(watchMet(pr({ review: "approved" }), "merged")).toBeNull();
		expect(watchMet(pr({ state: "merged" }), "checks_done")).toBe("merged");
		expect(watchMet(pr({ state: "closed" }), "merged")).toBe("closed without merging");
	});

	it("a row the host never answered for is not 'no checks': the watch waits for a real read", () => {
		const none = { ...NO_CHECKS, state: "none" as const };
		expect(watchMet(pr({ checks: none, fetchedAt: null }), "checks_done")).toBeNull();
		expect(watchMet(pr({ checks: none, fetchedAt: "2026-01-01T00:00:00.000Z" }), "checks_done")).toBe("checks none");
	});

	it("Given a wake, Then one agent wake is pending with the agent's reason, a second replaces it, and the thread records each", async () => {
		const h = harness();
		expect(await h.svc.wakeup(THREAD, 120, "Check the rollout")).toMatchObject({ replaced: false });
		const second = await h.svc.wakeup(THREAD, 600, "Check again");
		expect(second).toMatchObject({ replaced: true });
		expect(h.wakes.filter((w) => w.state === "pending")).toEqual([
			expect.objectContaining({ kind: "agent", reason: "The wake you scheduled (pl_wakeup_schedule) is due: Check again" }),
		]);
		expect(h.events.map((e) => [e.kind, e.reason, e.replaced ?? false, e.branchId])).toEqual([
			["wake_scheduled", "Check the rollout", false, "watches"],
			["wake_scheduled", "Check again", true, "watches"],
		]);
		expect(h.bus.publish).toHaveBeenCalledTimes(2);
	});

	it("pl_pr_create submits the named repository and turn signal to the shared operation",async()=>{
 const {svc,git}=harness();
 const tool=watchTools(svc).find(t=>t.name==="pl_pr_create");
 const signal=new AbortController().signal;
 const input={title:"Ship",body:"Summary",draft:true,labels:["docs"],head:"feat",base:"main",repository:"shop"};
 expect(await tool?.run(input,{runId:THREAD,signal})).toEqual({value:{message:"Linked",url:"https://github.com/acme/shop/pull/12"}});
 expect(git.execute.mock.calls).toEqual([[THREAD,{...input,action:"createPr"},"shop","agent",signal]]);
 });
 it("Given pl_pr_link, Then a known PR is linked as the agent's and an unknown one comes back as the tool's failure", async () => {
		const h = harness();
		expect(await h.svc.link(THREAD, "https://github.com/acme/shop/pull/12")).toMatchObject({ pr: { id: "pr1" } });
		expect(h.prSvc.linkFromUser).toHaveBeenCalledWith(THREAD, expect.any(String), "agent");
		const [wakeup] = watchTools(h.svc);
 const link = watchTools(h.svc).find(t => t.name === "pl_pr_link");
		const ctx = { runId: THREAD, signal: new AbortController().signal };
		expect(await link?.run({ url: "https://example.com/other/pull/1" }, ctx)).toMatchObject({ failure: { error: "invalid_input" } });
		expect(wakeup?.input.safeParse({ delaySeconds: 30, reason: "x" }).success).toBe(false);
		expect(wakeup?.input.safeParse({ delaySeconds: 86_401, reason: "x" }).success).toBe(false);
	});

	it("accepts 13 wakes in a day, and each later one replaces the pending wake", async () => {
		const h = harness();
		const results: Awaited<ReturnType<typeof h.svc.wakeup>>[] = [];
		for (let i = 0; i < 13; i++) results.push(await h.svc.wakeup(THREAD, 60, `again ${i}`));
		expect(results.map((r) => ("replaced" in r ? r.replaced : r.error))).toEqual([
			false,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
		]);
		expect(h.wakes.filter((w) => w.state === "pending")).toEqual([
			expect.objectContaining({
				kind: "agent",
				reason: "The wake you scheduled (pl_wakeup_schedule) is due: again 12",
			}),
		]);
		expect(watchTools(h.svc)[0]?.serves.attended).toBe(true);
	});

	it("refuses a wake 8 days after the person last wrote, and accepts one at exactly 7 days", async () => {
		const late = harness();
		late.spoke.at = new Date(Date.now() - 8 * 24 * 60 * 60_000);
		expect(await late.svc.wakeup(THREAD, 60, "late")).toEqual({
			error: "The user has not written in this thread for 7 days.",
			silent: true,
		});
		const [tool] = watchTools(late.svc);
		expect(
			await tool?.run(
				{ delaySeconds: 60, reason: "late" },
				{ runId: THREAD, signal: new AbortController().signal },
			),
		).toMatchObject({
			failure: {
				error: "disabled",
				message: "The user has not written in this thread for 7 days.",
				next: "Ask the user to keep this running.",
			},
		});

		const edge = harness();
		edge.spoke.at = new Date(Date.now() - 7 * 24 * 60 * 60_000);
		const accepted = await edge.svc.wakeup(THREAD, 120, "on the day");
		expect(accepted).toMatchObject({ replaced: false });
		expect(accepted).not.toHaveProperty("error");
	});

	it.each([
		[
			"rerun",
			"rerunCheck",
			{ action: "rerun" as const, prId: "pr1", runId: "9001", confirmKey: "3a1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e11" },
			{ ok: false, failure: "off", message: "Re-run is off" },
		],
		[
			"reply",
			"replyReview",
			{ action: "reply" as const, prId: "pr1", threadId: "PRRT_1", account: "alice", body: "Fixed.", clientKey: "client-key-1" },
			{ ok: false, failure: "scope", message: "The Git host account changed. Reconnect the original account to post this draft." },
		],
	])("updatePr answers a returned ok:false from %s as invalid_input carrying the failure's message", async (_name, method, change, failed) => {
		const h = harness();
		const call = vi.fn(async () => failed);
		(h.prSvc as Record<string, unknown>)[method] = call;
		expect(await h.svc.updatePr(THREAD, change)).toEqual({
			error: "invalid_input",
			message: failed.message,
			next: "Refresh the pull request and check the item.",
		});
		expect(call).toHaveBeenCalledExactlyOnceWith({ ...change, id: THREAD });
	});

	it("updatePr answers a rerun whose result is unknown as invalid_input with the original message and a host check", async () => {
		const h = harness();
		const change = { action: "rerun" as const, prId: "pr1", runId: "9001", confirmKey: "3a1d7c0e-5c4b-4a77-9a55-6d3f1f0a9e11" };
		const failed = { ok: false, failure: "unknown", message: "The host didn't answer" };
		const call = vi.fn(async () => failed);
		(h.prSvc as Record<string, unknown>).rerunCheck = call;
		expect(await h.svc.updatePr(THREAD, change)).toEqual({
			error: "invalid_input",
			message: "The host didn't answer",
			next: "Check the result on the host before retrying.",
		});
		expect(call).toHaveBeenCalledExactlyOnceWith({ ...change, id: THREAD });
	});

	it("delegates subscribe, unsubscribe and subscriptions to PrSubscriptionsService", async () => {
		const h = harness();
		await h.svc.subscribe(THREAD, { pr: "https://github.com/acme/shop/pull/12" });
		expect(h.subs.subscribe).toHaveBeenCalledWith(THREAD, { pr: "https://github.com/acme/shop/pull/12" });

		await h.svc.unsubscribe(THREAD, { pr: "https://github.com/acme/shop/pull/12" });
		expect(h.subs.unsubscribe).toHaveBeenCalledWith(THREAD, { pr: "https://github.com/acme/shop/pull/12" });

		await h.svc.subscriptions(THREAD);
		expect(h.subs.forTool).toHaveBeenCalledWith(THREAD);
	});
});
