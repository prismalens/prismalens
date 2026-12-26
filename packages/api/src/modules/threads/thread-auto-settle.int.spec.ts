// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Auto-settle never ends a thread that has outstanding work (#1334). */
import { randomUUID } from "node:crypto";
import { DEFAULT_SETTLE_AFTER_DAYS, defaultSpec } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { runDirFor } from "../../infrastructure/dispatch/investigation-run.js";
import { CronService } from "../cron/cron.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { PrSubscriptionsService } from "./pr-subscriptions/pr-subscriptions.service.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";
import { ThreadsService } from "./threads.service.js";

vi.setConfig({ testTimeout: 7_000 }); // slowest test 2240 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
const realFetch = globalThis.fetch;
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** The one PR the subscription case reads: open, with one failing check. */
const GITHUB: Record<string, unknown> = {
	"/repos/acme/shop/pulls/123": {
		title: "Fix bug",
		state: "open",
		mergeable: true,
		head: { sha: "c111111", ref: "fix-bug", repo: { full_name: "acme/shop" } },
		base: { ref: "main" },
		user: { login: "alice", avatar_url: null },
		requested_reviewers: [],
		requested_teams: [],
	},
	"/repos/acme/shop/pulls/123/reviews": [],
	"/repos/acme/shop/pulls/123/comments": [],
	"/repos/acme/shop/issues/123/comments": [],
	"/repos/acme/shop/issues/123/events": [],
	"/repos/acme/shop/commits/c111111/statuses": [],
	"/repos/acme/shop/commits/c111111/check-runs": {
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
	},
	"/graphql": {
		data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } },
	},
};

beforeAll(async () => {
	// These scenarios drive the passes that can consume their retired cron rows (#1334).
	using cron = vi.spyOn(CronService.prototype, "onModuleInit").mockImplementation(() => {});
	using settle = vi.spyOn(ThreadLifecycleService.prototype, "onModuleInit").mockImplementation(() => {});
	vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.host !== "api.github.com") return realFetch(input, init);
		const body = GITHUB[url.pathname];
		return body === undefined ? new Response("{}", { status: 404 }) : json(body);
	}) as typeof fetch);
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllGlobals();
});

beforeEach(async () => {
	await pl.resolve<ThreadsService>(ThreadsService)!.updateSettings({ settleAfterDays: 3 });
});

/**
 * A thread last active now, and a pass time four days on: quiet past the 3-day window,
 * while the app's own loops (real clock) see nothing due.
 */
async function quietThread(title: string, over: Record<string, unknown> = {}) {
	const prisma = await pl.prisma();
	const active = new Date();
	const id = randomUUID();
	const row = await prisma.investigation.create({
		data: {
			id,
			kind: "chat",
			status: "completed",
			harness: "claude-code",
			title,
			lastTurnOutcome: "answered",
			lastActivityAt: active,
			updatedAt: active,
			// The run's own dir: a follow-up rebuilds nothing outside it.
			workspace: JSON.stringify({ layout: "unmapped", cwd: runDirFor(id), repos: [] }),
			...over,
		},
	});
	return { id: row.id, now: new Date(active.getTime() + 4 * DAY) };
}

const settlePass = (now: Date) => pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.tick(now);

async function wakePass(now: Date) {
	await pl.resolve<SessionLifecycleService>(SessionLifecycleService)!.process(now);
	await pl.tick();
}

const wakeState = async (id: string) => (await (await pl.prisma()).threadWake.findUnique({ where: { id } }))?.state;

/** Every message the thread was handed, in order. */
async function heard(threadId: string): Promise<string[]> {
	const rows = await (await pl.prisma()).investigationEvent.findMany({
		where: { investigationId: threadId },
		orderBy: { seq: "asc" },
	});
	return rows
		.map((r) => JSON.parse(r.event) as { kind: string; text?: string })
		.filter((e) => e.kind === "operator_message")
		.map((e) => e.text ?? "");
}

/** Waits out the resumed turn and answers how it ended: the agent must have taken the message. */
async function turnEnded(id: string) {
	const prisma = await pl.prisma();
	const row = await eventually(
		() => prisma.investigation.findUniqueOrThrow({ where: { id } }),
		(i) => !["pending", "running"].includes(i.status),
		"the resumed turn to finish",
		30_000,
	);
	return { status: row.status, lastTurnOutcome: row.lastTurnOutcome, error: row.error };
}

const ANSWERED = { status: "completed", lastTurnOutcome: "answered", error: null };

/** A wake a Stop holds: not outstanding work, and ended by a settle's teardown. */
const heldWake = async (threadId: string) =>
	(await pl.prisma()).threadWake.create({
		data: { investigationId: threadId, kind: "agent", at: new Date(Date.now() + DAY), reason: "held", payload: "{}", stoppedAt: new Date() },
	});

async function agentWake(threadId: string, at: Date, reason: string) {
	return (await pl.prisma()).threadWake.create({
		data: { investigationId: threadId, kind: "agent", at, reason, payload: "{}" },
	});
}

/** A cron row with nothing left to fire: it makes a thread a settle candidate without being work. */
async function retiredCron(threadId: string, name: string) {
	return (await pl.prisma()).cronJob.create({
		data: { investigationId: threadId, name, schedule: "0 * * * *", prompt: "done", recurring: false, nextAt: null },
	});
}

describe("auto-settle leaves outstanding work to deliver (#1334)", () => {
	it("a wake due in the future survives the settle pass, waits for its time and then reaches the thread", async () => {
		const { id, now } = await quietThread("future-wake");
		await retiredCron(id, "spent");
		const wake = await agentWake(id, new Date(now.getTime() + DAY), "Check the future rollout");

		await settlePass(now);
		await wakePass(now);
		expect(await wakeState(wake.id)).toBe("pending");

		await wakePass(new Date(now.getTime() + DAY));
		expect(await wakeState(wake.id)).toBe("done");
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual(["Check the future rollout"]);
	}, 90_000);

	it("a wake due exactly at the pass's now survives the settle pass and reaches the thread", async () => {
		const { id, now } = await quietThread("due-now-wake");
		await retiredCron(id, "spent");
		const wake = await agentWake(id, now, "Check the rollout due now");

		await settlePass(now);
		await wakePass(now);

		expect(await wakeState(wake.id)).toBe("done");
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual(["Check the rollout due now"]);
	}, 90_000);

	it("an overdue wake survives the settle pass and reaches the thread", async () => {
		const { id, now } = await quietThread("overdue-wake");
		await retiredCron(id, "spent");
		const wake = await agentWake(id, new Date(now.getTime() - HOUR), "Check the overdue rollout");

		await settlePass(now);
		await wakePass(now);

		expect(await wakeState(wake.id)).toBe("done");
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual(["Check the overdue rollout"]);
	}, 90_000);

	it("a one-shot cron job with a fire pending (nextAt null) survives the settle pass and its fire reaches the thread", async () => {
		const { id, now } = await quietThread("pending-one-shot");
		const prisma = await pl.prisma();
		await prisma.cronJob.create({
			data: {
				investigationId: id,
				name: "one shot",
				schedule: "0 0 * * *",
				prompt: "Verify the fix once",
				recurring: false,
				nextAt: null,
				pendingSince: new Date(),
			},
		});

		await settlePass(now);
		await pl.resolve<CronService>(CronService)!.tick(now);
		await wakePass(now);

		const wakes = await prisma.threadWake.findMany({ where: { investigationId: id, kind: "cron" } });
		expect(wakes.map((w) => ({ state: w.state, reason: w.reason }))).toEqual([
			{ state: "done", reason: "Verify the fix once" },
		]);
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual(["Verify the fix once"]);
	}, 90_000);

	it("a weekly cron job whose next fire is ahead survives the settle pass and fires at nextAt", async () => {
		const { id, now } = await quietThread("weekly-cron");
		const prisma = await pl.prisma();
		const nextAt = new Date(now.getTime() + DAY);
		const job = await prisma.cronJob.create({
			data: {
				investigationId: id,
				name: "weekly review",
				schedule: "0 9 * * 1",
				prompt: "Review the week",
				recurring: true,
				nextAt,
			},
		});

		await settlePass(now);
		await pl.resolve<CronService>(CronService)!.tick(nextAt);
		await wakePass(nextAt);

		expect((await prisma.cronJob.findUnique({ where: { id: job.id } }))?.lastFiredAt).toEqual(nextAt);
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual(["Review the week"]);
	}, 90_000);

	it("a live PR subscription survives the settle pass, stays active and its failing check reaches the thread", async () => {
		const prisma = await pl.prisma();
		await prisma.repository.create({
			data: { id: "repo-shop", fullName: "acme/shop", sourceKind: "url", url: "https://github.com/acme/shop.git" },
		});
		const { id, now } = await quietThread("pr-under-review");
		await retiredCron(id, "spent");
		const pr = await prisma.pullRequest.create({
			data: {
				investigationId: id,
				repositoryId: "repo-shop",
				host: "github",
				url: "https://github.com/acme/shop/pull/123",
				repo: "acme/shop",
				number: 123,
				title: "Fix bug",
				source: "branch",
				state: "open",
				headSha: "c111111",
			},
		});
		const sub = await prisma.prSubscription.create({
			data: {
				investigationId: id,
				prId: pr.id,
				url: pr.url,
				createdBy: "user",
				state: "active",
				spec: JSON.stringify(defaultSpec("user")),
				since: new Date(Date.now() - 10_000),
			},
		});
		await prisma.prPoll.create({
			data: { url: pr.url, nextPollAt: new Date(), cursor: JSON.stringify({ v: 1, parts: ["checks", "threads"] }) },
		});
		pl.resolve<PullRequestsService>(PullRequestsService)!.forgetRemotes();

		await settlePass(now);
		await pl.resolve<PrSubscriptionsService>(PrSubscriptionsService)!.tick(now);

		expect((await prisma.prSubscription.findUnique({ where: { id: sub.id } }))?.state).toBe("active");
		const wakes = await prisma.threadWake.findMany({ where: { investigationId: id, kind: "pr_status" } });
		expect(wakes.map((w) => w.state)).toEqual(["pending"]);
		const wake = wakes[0]!;
		expect(wake.payload).toContain("failing check");

		await wakePass(new Date(now.getTime() + 61_000));
		expect(await wakeState(wake.id)).toBe("done");
		expect(await turnEnded(id)).toEqual(ANSWERED);
		expect(await heard(id)).toEqual([wake.reason]);
	}, 90_000);

	it("a disconnected PR subscription is still live: the settle pass leaves it disconnected, with no end reason", async () => {
		const prisma = await pl.prisma();
		const { id, now } = await quietThread("pr-host-down");
		await retiredCron(id, "spent");
		const pr = await prisma.pullRequest.create({
			data: {
				investigationId: id,
				host: "github",
				url: "https://github.com/acme/other/pull/7",
				repo: "acme/other",
				number: 7,
				title: "Host down",
				source: "branch",
				state: "open",
				headSha: "d222222",
			},
		});
		const sub = await prisma.prSubscription.create({
			data: {
				investigationId: id,
				prId: pr.id,
				url: pr.url,
				createdBy: "user",
				state: "disconnected",
				spec: JSON.stringify(defaultSpec("user")),
				since: new Date(),
			},
		});

		await settlePass(now);

		const after = await prisma.prSubscription.findUniqueOrThrow({ where: { id: sub.id } });
		expect({ state: after.state, endReason: after.endReason }).toEqual({ state: "disconnected", endReason: null });
	}, 90_000);

	it.each(["pending", "approved", "executing"])(
		"an open ask in state %s keeps the thread: the settle pass leaves the ask and the thread's rows as they were",
		async (state) => {
			const prisma = await pl.prisma();
			const { id, now } = await quietThread(`open-ask-${state}`);
			const cron = await retiredCron(id, "spent");
			const action = await prisma.pendingAction.create({
				data: { callerId: id, rootId: id, tool: "pl_test", args: "{}", requestId: `req-${state}`, state },
			});

			await settlePass(now);

			expect((await prisma.pendingAction.findUnique({ where: { id: action.id } }))?.state).toBe(state);
			expect((await prisma.cronJob.findMany({ where: { investigationId: id } })).map((c) => c.id)).toEqual([cron.id]);
			expect((await prisma.investigation.findUniqueOrThrow({ where: { id } })).endedNote).toBeNull();
		},
		90_000,
	);

	// Seam: `$transaction` is the one point after candidate selection and before the teardown commits, whatever query selects.
	it("work armed after the thread was picked but before the teardown commits is kept, and nothing is ended", async () => {
		const prisma = await pl.prisma();
		const { id, now } = await quietThread("armed-in-the-gap");
		const cron = await retiredCron(id, "spent");
		const held = await heldWake(id);
		const transaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
		let wakeId = "";
		const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
			wakeId = (await agentWake(id, new Date(now.getTime() + DAY), "Armed in the gap")).id;
			return transaction(...args);
		}) as never);

		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.autoSettle(now);
		spy.mockRestore();

		// "" would mean no teardown transaction ran, so the race was never set up.
		expect(wakeId).not.toBe("");
		expect([await wakeState(wakeId), await wakeState(held.id)]).toEqual(["pending", "pending"]);
		expect((await prisma.cronJob.findMany({ where: { investigationId: id } })).map((c) => c.id)).toEqual([cron.id]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id } })).endedNote).toBeNull();
	}, 90_000);

	it("with no stored setting the quiet window is 7 days: 6 days quiet is kept, 8 days quiet is ended", async () => {
		const prisma = await pl.prisma();
		await prisma.setting.deleteMany({ where: { key: "threads.list" } });
		const now = new Date();
		const quietFor = async (days: number) => {
			const at = new Date(now.getTime() - days * DAY);
			const { id } = await quietThread(`quiet-${days}-days`, { lastActivityAt: at, updatedAt: at });
			await retiredCron(id, `spent-${days}`);
			return { id, wake: (await heldWake(id)).id };
		};
		const six = await quietFor(6);
		const eight = await quietFor(8);

		expect(DEFAULT_SETTLE_AFTER_DAYS).toBe(7);
		expect(await pl.resolve<ThreadsService>(ThreadsService)!.getSettings()).toEqual({ settleAfterDays: 7 });
		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.autoSettle(now);

		expect([await wakeState(six.wake), await wakeState(eight.wake)]).toEqual(["pending", "cancelled"]);
		const names = async (id: string) => (await prisma.cronJob.findMany({ where: { investigationId: id } })).map((c) => c.name);
		expect([await names(six.id), await names(eight.id)]).toEqual([["spent-6"], ["spent-8"]]);
	}, 90_000);

	it("a thread reopened after its quiet days keeps what it holds until they pass again", async () => {
		const prisma = await pl.prisma();
		const at = new Date(Date.now() - 10 * DAY);
		const { id } = await quietThread("reopened", { lastActivityAt: at, updatedAt: at });
		await retiredCron(id, "spent");
		const held = await heldWake(id);
		const before = Date.now();
		await pl.resolve<ThreadsService>(ThreadsService)!.settle(id, false);
		const after = Date.now();

		await settlePass(new Date(before + 3 * DAY - 1));
		expect(await wakeState(held.id)).toBe("pending");
		await settlePass(new Date(after + 3 * DAY + 1));
		expect(await wakeState(held.id)).toBe("cancelled");
	}, 90_000);

	it.each(["reopened", "last active"])("a thread %s exactly the quiet days ago, so already in Settled, ends what it holds", async (what) => {
		const prisma = await pl.prisma();
		const now = new Date();
		const cutoff = new Date(now.getTime() - 3 * DAY);
		const at = what === "reopened" ? new Date(cutoff.getTime() - DAY) : cutoff;
		const { id } = await quietThread(`cutoff-${what}`, {
			lastActivityAt: at,
			updatedAt: at,
			...(what === "reopened" ? { reopenedAt: cutoff } : {}),
		});
		await retiredCron(id, "spent");
		const held = await heldWake(id);

		await settlePass(now);

		expect(await wakeState(held.id)).toBe("cancelled");
	}, 90_000);

	it("a thread reopened after the pass picked it keeps what it holds", async () => {
		const prisma = await pl.prisma();
		const at = new Date(Date.now() - 10 * DAY);
		const { id } = await quietThread("reopened-meanwhile", { lastActivityAt: at, updatedAt: at });
		const cron = await retiredCron(id, "spent");
		const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
		let reopened = false;
		using _ = vi.spyOn(prisma, "$transaction", "get").mockReturnValue((async (...args: unknown[]) => {
			if (!reopened) {
				reopened = true;
				await pl.resolve<ThreadsService>(ThreadsService)!.settle(id, false);
			}
			return real(...args);
		}) as never);

		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.autoSettle(new Date());

		expect(reopened).toBe(true);
		expect((await prisma.cronJob.findMany({ where: { investigationId: id } })).map((c) => c.id)).toEqual([cron.id]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id } })).endedNote).toBeNull();
	}, 90_000);
});
