// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Stop holds what a thread scheduled, Resume brings it back, the person's pause is its own. */
import { randomUUID } from "node:crypto";
import { defaultSpec, type ThreadFeed } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrSubscriptionsService } from "../../src/threads/pr-subscriptions/pr-subscriptions.service.js";
import type { PullRequestsService } from "../../src/threads/pull-requests.service.js";
import type { ThreadLifecycleService } from "../../src/threads/thread-lifecycle.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { appModules, DAY, FAR_YEARLY, holdAppLoops, hour, midnight, MINUTE, record, scheduledKit, shape } from "./support/scheduled.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp({ mcp: true });
const kit = scheduledKit(pl);
const realFetch = globalThis.fetch;

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** Open pull requests of acme/shop, each with one failing check. */
function github(path: string): unknown {
	const pull = /^\/repos\/acme\/shop\/pulls\/(\d+)$/.exec(path);
	if (pull)
		return {
			title: "Fix bug",
			state: "open",
			mergeable: true,
			head: { sha: `c${pull[1]}`, ref: `fix-${pull[1]}`, repo: { full_name: "acme/shop" } },
			base: { ref: "main" },
			user: { login: "alice", avatar_url: null },
			requested_reviewers: [],
			requested_teams: [],
		};
	if (/\/(reviews|comments|events|statuses)$/.test(path)) return [];
	const checks = /\/commits\/(c\d+)\/check-runs$/.exec(path);
	if (checks)
		return {
			total_count: 1,
			check_runs: [
				{ id: 101, name: "build", status: "completed", conclusion: "failure", head_sha: checks[1], html_url: "https://ci.example.com/1" },
			],
		};
	if (path === "/graphql")
		return { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } };
	return undefined;
}

beforeAll(async () => {
	await holdAppLoops();
	vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.host !== "api.github.com") return realFetch(input, init);
		const body = github(url.pathname);
		return body === undefined ? new Response("{}", { status: 404 }) : json(body);
	}) as typeof fetch);
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
	await (await pl.prisma()).repository.create({
		data: { id: "repo-shop", fullName: "acme/shop", sourceKind: "url", url: "https://github.com/acme/shop.git" },
	});
}, 90_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllGlobals();
});

let prNumber = 100;
async function subscription(threadId: string, over: Record<string, unknown> = {}) {
	const prisma = await pl.prisma();
	const number = ++prNumber;
	const pr = await prisma.pullRequest.create({
		data: {
			threadId: threadId,
			repositoryId: "repo-shop",
			host: "github",
			url: `https://github.com/acme/shop/pull/${number}`,
			repo: "acme/shop",
			number,
			title: "Fix bug",
			source: "branch",
			state: "open",
			headSha: `c${number}`,
		},
	});
	const sub = await prisma.prSubscription.create({
		data: {
			threadId: threadId,
			prId: pr.id,
			url: pr.url,
			createdBy: "user",
			state: "active",
			spec: JSON.stringify(defaultSpec("user")),
			since: new Date(Date.now() - 10_000),
			...over,
		},
	});
	await prisma.prPoll.create({
		data: { url: pr.url, nextPollAt: new Date(), cursor: JSON.stringify({ v: 1, parts: ["checks", "threads"] }) },
	});
	pl.resolve<PullRequestsService>((await appModules()).PullRequestsService)!.forgetRemotes();
	return { sub, pr };
}
const prPass = async (now: Date) =>
	pl.resolve<PrSubscriptionsService>((await appModules()).PrSubscriptionsService)!.tick(now);

async function agentWake(threadId: string, at: Date, over: Record<string, unknown> = {}) {
	return (await pl.prisma()).threadWake.create({
		data: { threadId: threadId, kind: "agent", at, reason: "check revision 42", payload: "{}", ...over },
	});
}
const wakeRow = async (id: string) => (await pl.prisma()).threadWake.findUniqueOrThrow({ where: { id } });
const subRow = async (id: string) => (await pl.prisma()).prSubscription.findUniqueOrThrow({ where: { id } });

const within = (at: Date | null, from: number, to: number) =>
	at !== null && at.getTime() >= from && at.getTime() <= to;

/** One live job, one the person paused, a live and an ended subscription, a pending and a done wake. */
async function seeded(threadId: string) {
	const pausedAt = new Date(Date.now() - DAY);
	const live = await kit.job(threadId, "live");
	const paused = await kit.job(threadId, "paused", { pausedAt });
	const { sub } = await subscription(threadId);
	const { sub: over } = await subscription(threadId, { state: "ended", endedAt: pausedAt });
	const wake = await agentWake(threadId, hour(2));
	const done = await agentWake(threadId, pausedAt, { state: "done", doneAt: pausedAt });
	return { live, paused, sub, over, wake, done, pausedAt };
}

async function assertStopped(s: Awaited<ReturnType<typeof seeded>>, from: number) {
	const to = Date.now();
	const names = await (await pl.prisma()).cronJob.findMany({ where: { id: { in: [s.live.id, s.paused.id] } }, orderBy: { name: "asc" } });
	expect(names.map((j) => j.name)).toEqual(["live", "paused"]);
	const live = await kit.jobRow(s.live.id);
	const paused = await kit.jobRow(s.paused.id);
	const sub = await subRow(s.sub.id);
	const wake = await wakeRow(s.wake.id);
	expect([
		within(live.stoppedAt, from, to),
		within(paused.stoppedAt, from, to),
		within(sub.stoppedAt, from, to),
		within(wake.stoppedAt, from, to),
	]).toEqual([true, true, true, true]);
	expect(live.pausedAt).toBeNull();
	expect(paused.pausedAt).toEqual(s.pausedAt);
	expect([sub.state, wake.state]).toEqual(["active", "pending"]);
	expect((await subRow(s.over.id)).stoppedAt).toBeNull();
	expect((await wakeRow(s.done.id)).stoppedAt).toBeNull();
}

describe("Stop holds what the thread scheduled", () => {
	it("the person's Stop on a running thread stamps live jobs, subscriptions and agent wakes and deletes nothing", async () => {
		const { id } = await kit.held();
		const s = await seeded(id);
		const from = Date.now();

		await kit.stop(id);

		await assertStopped(s, from);
	});

	it("another thread's pl_thread_stop does the same", async () => {
		const { id } = await kit.held();
		const caller = await kit.finished();
		// Linked threads can read each other.
		await (await pl.prisma()).thread.update({ where: { id }, data: { parentId: caller, rootId: caller, depth: 1 } });
		const s = await seeded(id);
		const from = Date.now();

		const answer = await (await toolClient(pl, caller))("pl_thread_stop", { threads: [`/threads/${id}`], requestId: randomUUID() });
		expect([answer.isError, answer.text.split("\n")[0]]).toEqual([false, "1 stopped."]);
		await kit.ended(id);

		await assertStopped(s, from);
	});

	it("a Stop whose hold cannot be written fails and leaves every schedule as it was; the next one holds them", async () => {
		const { id } = await kit.held();
		const s = await seeded(id);
		const { prisma } = await import("../../src/store/index.js");
		const rows = async () => [
			await kit.jobRow(s.live.id),
			await kit.jobRow(s.paused.id),
			await subRow(s.sub.id),
			await wakeRow(s.wake.id),
		];
		const before = await rows();
		await prisma.$executeRawUnsafe(
			"CREATE TRIGGER refuse_hold BEFORE UPDATE OF stoppedAt ON pr_subscriptions BEGIN SELECT RAISE(ABORT, 'write refused'); END",
		);
		try {
			const refused = await kit.send("POST", `${threadPath(id)}/cancel`, {});
			expect(refused.status).toBe(500);
			expect(await rows()).toEqual(before);
		} finally {
			await prisma.$executeRawUnsafe("DROP TRIGGER refuse_hold");
		}

		const from = Date.now();
		await kit.stop(id);
		await assertStopped(s, from);
	});

	it("nothing held starts a turn after three due times, a restart or the person's message; what is made after the Stop runs", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "held job", { nextAt: hour(1) });
		const wake = await agentWake(id, hour(1));
		await subscription(id);
		await kit.stop(id);

		const passes = async (...hours: number[]) => {
			for (const n of hours) {
				await prPass(hour(n));
				await kit.beat(id, hour(n));
			}
		};
		await passes(1, 2, 3);
		expect(await kit.prompts(id)).toEqual([]);
		expect((await wakeRow(wake.id)).state).toBe("pending");

		await pl.stop();
		await pl.boot();
		await passes(4);
		expect(await kit.prompts(id)).toEqual([]);

		await kit.call("POST", `${threadPath(id)}/messages`, { text: "how is the pool", mode: "queue" });
		await eventually(() => kit.prompts(id), (p) => p.length === 1, "the person's message", 30_000);
		await passes(5, 6);
		expect(await kit.prompts(id)).toEqual(["how is the pool"]);
		expect((await wakeRow(wake.id)).state).toBe("pending");
		expect((await kit.jobRow(job.id)).lastFiredAt).toBeNull();

		const made = await kit.call<{ next: string }>("POST", `/threads/${id}/cron`, {
			schedule: "0 * * * *",
			prompt: "made after the stop",
			name: "later",
		});
		await kit.beat(id, new Date(made.next));
		expect(await kit.prompts(id)).toEqual([
			"how is the pool",
			'[From the schedule "later", not the user]\nmade after the stop',
		]);

		const { pr } = await subscription(id);
		await prPass(new Date());
		const prWakes = await (await pl.prisma()).threadWake.findMany({ where: { threadId: id, kind: "pr_status" } });
		expect(prWakes.map((w) => (JSON.parse(w.payload ?? "{}") as { prEvents: { prId: string }[] }).prEvents.map((e) => e.prId))).toEqual([[pr.id]]);
	});
});

describe.each([true, false])("What the running turn was about to be sent, with the message queue on: %s", (on) => {
	beforeAll(async () => {
		await pl.api("/previews/message-queue", { method: "PUT", body: { on } });
	});
	afterAll(async () => {
		await pl.api("/previews/message-queue", { method: "PUT", body: { on: false } });
	});

	it("is dropped by the Stop, stays held past a due time and a Send, and Resume sends each once", async () => {
		const { id } = await kit.held();
		const due = new Date(Date.now() - 1000);
		const job = await kit.job(id, "rates", { nextAt: due });
		const wake = await agentWake(id, due);
		await kit.tick(new Date());
		await (await pl.sessions()).process(new Date());
		const rows = async () =>
			(await kit.events(id)).flatMap((e) => (e.kind === "message_inbound" ? [[e.source, e.state, e.cause]] : []));
		expect((await rows()).sort()).toEqual([
			["schedule", "waiting", "busy"],
			["wake", "waiting", "busy"],
		]);

		await kit.stop(id);

		const dropped = [
			["schedule", "failed", "stopped"],
			["schedule", "waiting", "busy"],
			["wake", "failed", "stopped"],
			["wake", "waiting", "busy"],
		];
		await eventually(rows, (r) => r.length === 4, "both dropped messages to be recorded", 30_000);
		expect((await rows()).sort()).toEqual(dropped);
		expect((await wakeRow(wake.id)).state).toBe("cancelled");
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([record(job, due, "held", { heldBy: "stop" })]);

		await kit.beat(id, hour(2));
		expect(await kit.prompts(id)).toEqual([]);

		await kit.call("POST", `${threadPath(id)}/messages`, { text: "how is the pool", mode: "queue" });
		await eventually(() => kit.prompts(id), (p) => p.length === 1, "the person's message", 30_000);
		await kit.beat(id, hour(3));
		expect(await kit.prompts(id)).toEqual(["how is the pool"]);
		expect((await kit.jobView(id, job.id))?.paused).toBe("stopped");

		await kit.resume(id);
		for (let i = 0; i < 4; i++) await kit.beat(id);

		const said = (await kit.prompts(id)).slice(1);
		expect(said.length).toBe(2);
		expect(said.filter((p) => p.includes("prompt of rates")).length).toBe(1);
		expect(said.filter((p) => p.includes("check revision 42")).length).toBe(1);
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([record(job, due, "delivered")]);
		// The dropped ones still read as dropped.
		expect((await rows()).slice(0, 4).sort()).toEqual(dropped);
	});

	it("goes on by Resume alone, with no message sent first", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "rates", { schedule: FAR_YEARLY, nextAt: new Date(Date.now() - 1000) });
		await kit.tick(new Date());
		await (await pl.sessions()).process(new Date());
		await kit.stop(id);

		await kit.resume(id);
		for (let i = 0; i < 3; i++) await kit.beat(id);

		expect(await kit.prompts(id)).toEqual(['[From the schedule "rates", not the user]\nprompt of rates']);
		expect((await kit.jobView(id, job.id))?.paused).toBeNull();
	});
});

describe("Resume brings back only what the Stop held", () => {
	it("pressed for a hold that is over, it brings back nothing", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "rates");
		await kit.stop(id);

		const late = await kit.call("POST", `/threads/${id}/scheduled/resume`, { since: new Date(0).toISOString() });

		expect(late).toEqual({ resumed: 0 });
		expect((await kit.jobView(id, job.id))?.paused).toBe("stopped");
	});

	it("the stopped turn's end holds what was made since the Stop, unless Resume came first", async () => {
		const prisma = await pl.prisma();
		const { pauseForStop, turnEnded } = await import("../../src/automation/wakes/stop-pause.js");
		const held = async (resumed: boolean) => {
			const id = await kit.finished();
			await prisma.$transaction((tx) => pauseForStop(tx, id));
			const job = await kit.job(id, "made while stopping");
			if (resumed) await kit.resume(id);
			await turnEnded(prisma, id, true);
			return (await kit.jobRow(job.id)).stoppedAt !== null;
		};

		expect([await held(false), await held(true)]).toEqual([true, false]);
	});

	it("records the missed range once, delivers the one-shot, the waiting fire and the wake once, even for two clients at once", async () => {
		const { id } = await kit.held();
		const waiting = await kit.job(id, "waiting", { schedule: FAR_YEARLY, nextAt: new Date(Date.now() - 1000) });
		const waitingDue = waiting.nextAt as Date;
		const daily = await kit.job(id, "daily", { schedule: "0 0 * * *", nextAt: midnight(1) });
		const once = await kit.job(id, "once", { recurring: false, nextAt: hour(2) });
		const wake = await agentWake(id, hour(2));
		const { sub } = await subscription(id);
		await kit.tick(new Date());
		await kit.stop(id);
		expect((await kit.fires(id, waiting.id)).map(shape)).toEqual([
			record(waiting, waitingDue, "held", { heldBy: "stop" }),
		]);

		// Two days pass under the Stop.
		const prisma = await pl.prisma();
		const onceDue = new Date(Date.now() - MINUTE);
		await prisma.cronJob.updateMany({ where: { threadId: id }, data: { stoppedAt: new Date(midnight(-2).getTime() - MINUTE) } });
		await prisma.cronJob.update({ where: { id: daily.id }, data: { nextAt: midnight(-2) } });
		await prisma.cronJob.update({ where: { id: once.id }, data: { nextAt: onceDue } });
		await prisma.threadWake.update({ where: { id: wake.id }, data: { at: onceDue } });

		const answers = await Promise.all([kit.resume(id), kit.resume(id)]);
		expect(answers[0].resumed + answers[1].resumed).toBe(5);
		expect(await kit.resume(id)).toEqual({ resumed: 0 });
		expect((await subRow(sub.id)).stoppedAt).toBeNull();

		await kit.beat(id);
		await kit.beat(id);
		await kit.beat(id);

		const said = (await kit.prompts(id)).join("\n");
		const times = (text: string) => said.split(text).length - 1;
		expect([
			times("prompt of waiting"),
			times("prompt of once"),
			times("check revision 42"),
			times("prompt of daily"),
		]).toEqual([1, 1, 1, 0]);
		expect((await kit.fires(id, daily.id)).map(shape)).toEqual([
			record(daily, midnight(-2), "missed", { lastDueAt: midnight(0).toISOString(), count: 3 }),
		]);
		expect((await kit.jobView(id, daily.id))?.next).toBe(midnight(1).toISOString());
		const [first] = await kit.fires(id, waiting.id);
		const [second] = await kit.fires(id, once.id);
		expect([first && shape(first), second && shape(second)]).toEqual([
			record(waiting, waitingDue, "merged"),
			record(once, onceDue, "merged"),
		]);
		expect(first?.batchId).toBe(second?.batchId);
		expect(typeof first?.batchId).toBe("string");
	});

	it("a job the person paused stays paused through Stop and Resume", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "mine");
		const view = await kit.call<{ paused: string | null }>("PATCH", `/threads/${id}/cron/${job.id}`, { paused: true });
		expect(view.paused).toBe("paused");
		await kit.stop(id);

		expect(await kit.resume(id)).toEqual({ resumed: 0 });

		expect((await kit.jobView(id, job.id))?.paused).toBe("paused");
		await kit.beat(id, hour(3));
		expect(await kit.prompts(id)).toEqual([]);
	});

	it("switching one job on after a Stop brings back that job alone, with the fire that waited", async () => {
		const { id, askId } = await kit.held();
		const due = new Date(Date.now() - 1000);
		const mine = await kit.job(id, "mine", { schedule: FAR_YEARLY, nextAt: due });
		const other = await kit.job(id, "other", { nextAt: hour(1) });
		const wake = await agentWake(id, hour(1));
		await kit.tick(new Date());
		await kit.stop(id);
		expect((await kit.jobView(id, mine.id))?.paused).toBe("stopped");
		await kit.approve(id, askId).catch(() => undefined);

		const view = await kit.call<{ paused: string | null }>("PATCH", `/threads/${id}/cron/${mine.id}`, { paused: false });
		await kit.beat(id, hour(3));

		expect(view.paused).toBeNull();
		expect(await kit.prompts(id)).toEqual(['[From the schedule "mine", not the user]\nprompt of mine']);
		expect((await kit.fires(id, mine.id)).map(shape)).toEqual([record(mine, due, "delivered")]);
		expect((await kit.jobView(id, other.id))?.paused).toBe("stopped");
		expect((await wakeRow(wake.id)).stoppedAt).not.toBeNull();
	});

	it("pausing cancels a fire not yet sent", async () => {
		const { id, askId } = await kit.held();
		const due = new Date(Date.now() - 1000);
		const job = await kit.job(id, "waiting", { nextAt: due });
		await kit.tick(new Date());

		await kit.call("PATCH", `/threads/${id}/cron/${job.id}`, { paused: true });
		await kit.approve(id, askId);
		await kit.beat(id);

		expect((await kit.fires(id, job.id)).map(shape)).toEqual([record(job, due, "cancelled")]);
		expect(await kit.prompts(id)).toEqual([]);
	});

	it("unpausing records the times that passed as one missed range and fires none of them", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "daily", { schedule: "0 0 * * *", nextAt: midnight(1) });
		await kit.call("PATCH", `/threads/${id}/cron/${job.id}`, { paused: true });
		await (await pl.prisma()).cronJob.update({
			where: { id: job.id },
			data: { pausedAt: new Date(midnight(-2).getTime() - MINUTE), nextAt: midnight(-2) },
		});

		const view = await kit.call<{ paused: string | null; next: string }>("PATCH", `/threads/${id}/cron/${job.id}`, { paused: false });
		await kit.beat(id);

		expect([view.paused, view.next]).toEqual([null, midnight(1).toISOString()]);
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, midnight(-2), "missed", { lastDueAt: midnight(0).toISOString(), count: 3 }),
		]);
		expect(await kit.prompts(id)).toEqual([]);
	});
});

describe("Held items are not outstanding work", () => {
	it("threads with only paused or stopped jobs, wakes or subscriptions auto-settle, and settling keeps the jobs switched as they were", async () => {
		const prisma = await pl.prisma();
		const at = new Date(Date.now() - 8 * DAY);
		const quiet = async (title: string) =>
			(
				await prisma.thread.create({
					data: { id: randomUUID(), status: "completed", harness: "claude-code", title, lastTurnOutcome: "answered", createdAt: at, lastActivityAt: at, updatedAt: at, lastVisitedAt: new Date() },
				})
			).id;
		const stoppedAt = new Date(Date.now() - DAY);
		const paused = await quiet("paused job");
		await kit.job(paused, "p", { pausedAt: stoppedAt });
		const ender = await agentWake(paused, hour(2), { stoppedAt });
		const stopped = await quiet("stopped job");
		await kit.job(stopped, "s", { stoppedAt });
		await agentWake(await quiet("stopped wake"), hour(2), { stoppedAt });
		await subscription(await quiet("stopped subscription"), { stoppedAt });

		const feed = await kit.call<ThreadFeed>("GET", "/threads/feed?limit=100");
		const titles = ["paused job", "stopped job", "stopped wake", "stopped subscription"];
		const sections = Object.fromEntries(
			feed.units.flatMap((u) => u.threads.map((t) => [t.title, u.section])).filter(([t]) => titles.includes(t as string)),
		);
		expect(sections).toEqual({
			"paused job": "settled",
			"stopped job": "settled",
			"stopped wake": "settled",
			"stopped subscription": "settled",
		});

		await pl.resolve<ThreadLifecycleService>((await appModules()).ThreadLifecycleService)!.tick(new Date());

		// The pass ran on the thread: the wake it held is ended.
		expect((await wakeRow(ender.id)).state).toBe("cancelled");
		const jobs = await prisma.cronJob.findMany({ where: { threadId: { in: [paused, stopped] } }, orderBy: { name: "asc" } });
		expect(jobs.map((j) => [j.name, j.pausedAt, j.stoppedAt])).toEqual([
			["p", stoppedAt, null],
			["s", null, stoppedAt],
		]);
	});
});
