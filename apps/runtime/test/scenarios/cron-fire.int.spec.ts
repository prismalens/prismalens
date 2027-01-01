// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import type { CronService } from "../../src/automation/cron/cron.service.js";
import type { SchedulesService } from "../../src/automation/schedules/schedules.service.js";
import type { SessionLifecycleService } from "../../src/automation/wakes/session-lifecycle.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 1121 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

describe("Cron job fire scenario (#1024 surface F)", () => {
	it("a cron job on a finished thread fires and resumes it with the job's prompt, from the schedule by name", async () => {
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/automation/wakes/session-lifecycle.service.js");

		const prisma = await pl.prisma();
		const now = new Date();
		const promptText = "Inspect memory usage and error rates";
		const jobName = "nightly check";

		// Create finished thread
		const thread = await prisma.thread.create({
			data: {
				status: "completed",
				harness: "claude-code",
				title: "Finished cron thread",
				lastTurnOutcome: "answered",
				workspace: JSON.stringify({
					layout: "single",
					cwd: pl.workspace,
					repos: [],
				}),
			},
		});

		// Create a due cron job on the finished thread
		const cronJob = await prisma.cronJob.create({
			data: {
				threadId: thread.id,
				name: jobName,
				schedule: "0 0 * * *",
				prompt: promptText,
				recurring: true,
				nextAt: now,
			},
		});

		// 1. Cron tick picks up the due job and schedules the cron wake
		const cronService = pl.resolve<CronService>(CronService)!;
		await cronService.tick(now);

		const scheduledWake = await prisma.threadWake.findFirst({
			where: { threadId: thread.id, kind: "cron", state: "pending" },
		});
		expect(scheduledWake).not.toBeNull();
		expect(scheduledWake?.reason).toBe(promptText);

		// 2. Session lifecycle fires the wake and resumes the finished thread
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		await lifecycle.process(now);

		// Wake marked done
		const wakeAfter = await prisma.threadWake.findUnique({ where: { id: scheduledWake!.id } });
		expect(wakeAfter?.state).toBe("done");

		// Thread resumed with the prompt text and completes
		await eventually(
			() => pl.api<{ status: string }>(`${threadPath(thread.id)}`),
			(i) => i.status === "completed",
			"the resumed cron turn to finish",
			30_000,
		);

		const events = await prisma.threadEvent.findMany({
			where: { threadId: thread.id },
			orderBy: { seq: "asc" },
		});
		const msgEvent = events.find((e) => e.event.includes('"kind":"operator_message"'));
		expect(msgEvent).toBeDefined();
		const parsedEvent = JSON.parse(msgEvent?.event ?? "{}") as { text?: string; origin?: unknown };
		expect(parsedEvent.text).toBe(promptText);
		expect(parsedEvent.origin).toEqual({ kind: "schedule", id: cronJob.id, name: jobName });
	}, 90_000);

	it("a job that comes due as the wakes are looked at is sent on that beat, not the next", async () => {
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const { SchedulesService } = await import("../../src/automation/schedules/schedules.service.js");
		const prisma = await pl.prisma();
		const thread = await prisma.thread.create({
			data: { status: "completed", harness: "claude-code", title: "Same beat", lastTurnOutcome: "answered" },
		});
		await prisma.cronJob.create({
			data: { threadId: thread.id, name: "hourly", schedule: "0 * * * *", prompt: "Same beat", recurring: true, nextAt: new Date() },
		});
		const cron = pl.resolve<CronService>(CronService)!;
		// The app ticks on its own too, and a tick under way would swallow the one below.
		await cron.idle();
		const inner = cron as unknown as Record<"pass", (now: Date) => Promise<void>>;
		const pass = inner.pass.bind(cron);
		let release = () => {};
		const held = new Promise<void>((done) => {
			release = done;
		});
		const slow = vi.spyOn(inner, "pass").mockImplementation(async (now) => {
			await held;
			await pass(now);
		});
		const idle = vi.spyOn(cron, "idle");
		onTestFinished(() => {
			release();
			slow.mockRestore();
			idle.mockRestore();
		});

		const ticked = cron.tick();
		const kicked = pl.resolve<SchedulesService>(SchedulesService)!.kick();
		await vi.waitFor(() => expect(idle).toHaveBeenCalledOnce(), 3_000);
		release();
		await Promise.all([ticked, kicked]);

		const wakes = await prisma.threadWake.findMany({ where: { threadId: thread.id }, select: { kind: true, state: true } });
		expect(wakes).toEqual([{ kind: "cron", state: "done" }]);
	});
});

describe("A schedule's waiting message the person deletes", () => {
	/** Past the seconds in which its removal can be undone. */
	const undoOver = async (id: string) =>
		(await pl.prisma()).queueItem.update({ where: { id }, data: { endedAt: new Date(Date.now() - 60_000) } });

	it("ends that fire without sending it, and the schedule sends again at its next time", async () => {
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/automation/wakes/session-lifecycle.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<CronService>(CronService)!;
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		const events = async (id: string) =>
			(await prisma.threadEvent.findMany({ where: { threadId: id }, orderBy: { seq: "asc" } })).map(
				(r) => JSON.parse(r.event) as CanonicalEvent,
			);
		const ended = (id: string) =>
			eventually(
				() => prisma.thread.findUniqueOrThrow({ where: { id } }),
				(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
				"the turn to end",
				30_000,
			);

		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(
			() => events(id),
			(es) => es.some((e) => e.kind === "permission_ask"),
			"the ask",
			30_000,
		);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");

		const first = new Date();
		const job = await prisma.cronJob.create({
			data: { threadId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: first },
		});
		await cron.tick(first);
		await lifecycle.process(first);
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { threadId: id, kind: "cron" } });
		const waiting = async () =>
			(await pl.api<{ messages: { messageId: string }[] }>(`${threadPath(id)}/line`)).messages.map((m) => m.messageId);
		expect(await eventually(waiting, (ids) => ids.length > 0, "the waiting message", 10_000)).toEqual([wake.id]);

		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toMatchObject({ state: "withdrawn" });
		await undoOver(wake.id);
		await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
		await ended(id);
		await lifecycle.process(first);
		await cron.tick(first);

		const sent = async () => (await events(id)).flatMap((e) => (e.kind === "operator_message" && e.messageId ? [[e.messageId, e.delivered]] : []));
		expect(await sent()).toEqual([]);
		const { pendingSince, nextAt, skipped } = await prisma.cronJob.findUniqueOrThrow({ where: { id: job.id } });
		expect([pendingSince, skipped]).toEqual([null, 0]);
		const inbox = (await events(id)).flatMap((e) => (e.kind === "message_inbound" && e.messageId === wake.id ? [[e.state, e.line]] : []));
		expect(inbox.at(-1)).toEqual(["failed", "Not delivered: The message was removed"]);

		const next = nextAt as Date;
		await cron.tick(next);
		await lifecycle.process(next);
		await pl.tick();
		await ended(id);
		const second = await prisma.threadWake.findFirstOrThrow({ where: { threadId: id, kind: "cron", id: { not: wake.id } } });
		expect(await sent()).toEqual([[second.id, true]]);
		expect(second.reason).toBe("Check the pool");
	}, 90_000);

	/** A thread waiting on an approval, with a schedule's message queued behind it and removed by the person. */
	const removedOne = async (opts: { unrecorded?: boolean } = {}) => {
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/automation/wakes/session-lifecycle.service.js");
		const prisma = await pl.prisma();
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		const events = async () =>
			(await prisma.threadEvent.findMany({ where: { threadId: id }, orderBy: { seq: "asc" } })).map(
				(r) => JSON.parse(r.event) as CanonicalEvent,
			);
		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(events, (es) => es.some((e) => e.kind === "permission_ask"), "the ask", 30_000);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		const at = new Date();
		const job = await prisma.cronJob.create({
			data: { threadId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: at },
		});
		const cron = pl.resolve<CronService>(CronService)!;
		await cron.tick(at);
		await lifecycle.process(at);
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { threadId: id, kind: "cron" } });
		const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
		const store = pl.resolve<InstanceType<typeof ThreadRunsService>>(ThreadRunsService)!;
		const append = store.appendEvents.bind(store);
		const broken = vi.spyOn(store, "appendEvents").mockImplementation(async (thread, batch) => {
			if (opts.unrecorded && batch.some((e) => e.kind === "message_inbound" && e.cause === "removed")) throw new Error("disk full");
			return append(thread, batch);
		});
		onTestFinished(() => broken.mockRestore());
		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toMatchObject({ state: "withdrawn" });
		await undoOver(wake.id);
		const causes = async () =>
			(await events()).flatMap((e) => (e.kind === "message_inbound" && e.messageId === wake.id ? [e.cause] : []));
		const approve = async () => {
			await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
			await eventually(
				() => prisma.thread.findUniqueOrThrow({ where: { id } }),
				(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
				"the turn to end",
				30_000,
			);
		};
		const state = async () => (await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } })).state;
		/** How the removed message stands, and how often the agent got it. */
		const kept = async () => ({
			state: (await prisma.queueItem.findUnique({ where: { id: wake.id } }))?.state,
			said: (await events()).filter((e) => e.kind === "operator_message" && e.messageId === wake.id).length,
		});
		return { id, at, prisma, cron, job, lifecycle, causes, state, kept, approve, mend: () => broken.mockRestore() };
	};

	const saysRemoved = (t: Awaited<ReturnType<typeof removedOne>>) =>
		eventually(t.causes, (c) => c.at(-1) === "removed", "the thread to say it was removed", 10_000);

	it("says it was removed when the thread is settled right after, through Undo's window and past it", async () => {
		const t = await removedOne();
		await t.approve();
		const { undoUntil } = await pl.api<{ undoUntil: string }>(`/threads/${t.id}/settle`, { method: "POST", body: { settled: true } });
		await t.lifecycle.process(t.at);
		await saysRemoved(t);

		const { ThreadLifecycleService } = await import("../../src/threads/thread-lifecycle.service.js");
		await pl.resolve<InstanceType<typeof ThreadLifecycleService>>(ThreadLifecycleService)!.teardownDue(new Date(Date.parse(undoUntil) + 1));
		await t.lifecycle.process(t.at);

		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "skipped"]);
	}, 90_000);

	it("says it was removed when the thread is stopped right after", async () => {
		const t = await removedOne();
		await pl.api(`${threadPath(t.id)}/cancel`, { method: "POST" });
		await t.lifecycle.process(t.at);
		await saysRemoved(t);
		expect(await t.state()).toBe("skipped");

		// Continue brings back what the Stop held, never what the person removed.
		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST" });
		await t.cron.tick(t.at);
		await t.lifecycle.process(t.at);
		expect(await t.kept()).toEqual({ state: "taken_back", said: 0 });
		expect(await t.prisma.threadWake.count({ where: { threadId: t.id, kind: "cron" } })).toBe(1);
	}, 90_000);

	it("is looked at again when its removal could not be recorded", async () => {
		const t = await removedOne({ unrecorded: true });
		await t.lifecycle.process(t.at);
		expect([(await t.causes()).includes("removed"), await t.state()]).toEqual([false, "pending"]);

		t.mend();
		await t.lifecycle.process(t.at);
		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "skipped"]);
	}, 90_000);

	it("doesn't cost the schedule its next time when that is the first pass after", async () => {
		const t = await removedOne();
		await t.approve();
		await t.lifecycle.process(t.at);
		expect(await t.state()).toBe("skipped");

		const { nextAt } = await t.prisma.cronJob.findUniqueOrThrow({ where: { id: t.job.id } });
		await t.cron.tick(nextAt as Date);

		const { pendingSince, skipped } = await t.prisma.cronJob.findUniqueOrThrow({ where: { id: t.job.id } });
		expect([pendingSince, skipped]).toEqual([nextAt, 0]);
	}, 90_000);
});

describe("A schedule whose agent is turned off", () => {
	it("keeps its one-time fire for later when the message was refused", async () => {
		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		const prisma = await pl.prisma();
		const since = new Date();
		const thread = await prisma.thread.create({
			data: { status: "completed", harness: "claude-code", title: "Off agent", lastTurnOutcome: "answered" },
		});
		const job = await prisma.cronJob.create({
			data: { threadId: thread.id, name: "once", schedule: "0 0 * * *", prompt: "Check once", recurring: false, nextAt: null, pendingSince: since },
		});
		await prisma.threadWake.create({
			data: {
				threadId: thread.id,
				kind: "cron",
				at: since,
				reason: "Check once",
				state: "skipped",
				doneAt: since,
				payload: JSON.stringify({ jobs: [{ id: job.id, since: since.toISOString() }], skipped: "Claude Code is off.", gaveUp: true }),
			},
		});

		await pl.resolve<CronService>(CronService)!.sync(thread.id, since);

		expect((await prisma.cronJob.findUnique({ where: { id: job.id } }))?.pendingSince).toEqual(since);
	});
});

describe("Cron job limit", () => {
	it("of two creates at one below the limit, one is made and the other refused", async () => {
		const prisma = await pl.prisma();
		const before = await prisma.setting.findUnique({ where: { key: "threads.list" } });
		const value = JSON.stringify({ settleAfterDays: 3, cron: { jobs: 2 } });
		await prisma.setting.upsert({ where: { key: "threads.list" }, create: { key: "threads.list", value }, update: { value } });
		try {
			const { id } = await prisma.thread.create({
				data: { status: "completed", harness: "claude-code", title: "Cron limit thread", lastTurnOutcome: "answered" },
			});
			const call = await toolClient(pl, id);
			const create = (name: string) => call("pl_cron_create", { name, schedule: "0 0 * * *", prompt: "Check memory", recurring: true });
			expect((await create("first")).isError).toBe(false);
			const answers = await Promise.all([create("second"), create("third")]);
			expect(answers.filter((x) => !x.isError)).toHaveLength(1);
			expect(answers.filter((x) => x.isError).map((x) => x.value)).toEqual([
				{ error: "limit_reached", message: "This thread already has 2 schedules, its limit.", next: "Delete one with `pl_cron_delete`." },
			]);
			const made = answers[0]?.isError ? "third" : "second";
			expect(answers.find((x) => !x.isError)?.value.name).toBe(made);
			const jobs = await prisma.cronJob.findMany({
				where: { threadId: id },
				orderBy: { name: "asc" },
				select: { name: true, schedule: true, prompt: true, recurring: true },
			});
			const sent = { schedule: "0 0 * * *", prompt: "Check memory", recurring: true };
			expect(jobs).toEqual([{ name: "first", ...sent }, { name: made, ...sent }]);
		} finally {
			if (before) await prisma.setting.update({ where: { key: "threads.list" }, data: { value: before.value } });
			else await prisma.setting.delete({ where: { key: "threads.list" } });
		}
	});
});
