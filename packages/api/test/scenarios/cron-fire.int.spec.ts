// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import type { CronService } from "../../src/modules/cron/cron.service.js";
import type { SessionLifecycleService } from "../../src/modules/wakes/session-lifecycle.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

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
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");

		const prisma = await pl.prisma();
		const now = new Date();
		const promptText = "Inspect memory usage and error rates";
		const jobName = "nightly check";

		// Create finished thread
		const thread = await prisma.investigation.create({
			data: {
				kind: "chat",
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
				investigationId: thread.id,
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
			where: { investigationId: thread.id, kind: "cron", state: "pending" },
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

		const events = await prisma.investigationEvent.findMany({
			where: { investigationId: thread.id },
			orderBy: { seq: "asc" },
		});
		const msgEvent = events.find((e) => e.event.includes('"kind":"operator_message"'));
		expect(msgEvent).toBeDefined();
		const parsedEvent = JSON.parse(msgEvent?.event ?? "{}") as { text?: string; origin?: unknown };
		expect(parsedEvent.text).toBe(promptText);
		expect(parsedEvent.origin).toEqual({ kind: "schedule", id: cronJob.id, name: jobName });
	}, 90_000);
});

describe("A schedule's waiting message the person deletes", () => {
	it("ends that fire without sending it, and the schedule sends again at its next time", async () => {
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<CronService>(CronService)!;
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		const events = async (id: string) =>
			(await prisma.investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } })).map(
				(r) => JSON.parse(r.event) as CanonicalEvent,
			);
		const ended = (id: string) =>
			eventually(
				() => prisma.investigation.findUniqueOrThrow({ where: { id } }),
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
			data: { investigationId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: first },
		});
		await cron.tick(first);
		await lifecycle.process(first);
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { investigationId: id, kind: "cron" } });
		// Stored a moment after the pass, by the running turn.
		const queued = (es: CanonicalEvent[]) => es.flatMap((e) => (e.kind === "message_queued" ? [e.messageId] : []));
		expect(queued(await eventually(() => events(id), (es) => queued(es).length > 0, "the message to wait", 30_000))).toEqual([wake.id]);

		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toEqual({ state: "withdrawn" });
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
		const second = await prisma.threadWake.findFirstOrThrow({ where: { investigationId: id, kind: "cron", id: { not: wake.id } } });
		expect(await sent()).toEqual([[second.id, true]]);
		expect(second.reason).toBe("Check the pool");
	}, 90_000);

	/** A thread waiting on an approval, with a schedule's message queued behind it and removed by the person. */
	const removedOne = async (opts: { unrecorded?: boolean } = {}) => {
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");
		const prisma = await pl.prisma();
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		const events = async () =>
			(await prisma.investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } })).map(
				(r) => JSON.parse(r.event) as CanonicalEvent,
			);
		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(events, (es) => es.some((e) => e.kind === "permission_ask"), "the ask", 30_000);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		const at = new Date();
		const job = await prisma.cronJob.create({
			data: { investigationId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: at },
		});
		const cron = pl.resolve<CronService>(CronService)!;
		await cron.tick(at);
		await lifecycle.process(at);
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { investigationId: id, kind: "cron" } });
		const { InvestigationsService } = await import("../../src/modules/investigations/investigations.service.js");
		const store = pl.resolve<InstanceType<typeof InvestigationsService>>(InvestigationsService)!;
		const append = store.appendEvents.bind(store);
		const broken = vi.spyOn(store, "appendEvents").mockImplementation(async (thread, batch) => {
			if (opts.unrecorded && batch.some((e) => e.kind === "message_inbound" && e.cause === "removed")) throw new Error("disk full");
			return append(thread, batch);
		});
		onTestFinished(() => broken.mockRestore());
		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toEqual({ state: "withdrawn" });
		await eventually(events, (es) => es.some((e) => e.kind === "message_withdrawn"), "the removal", 30_000);
		const causes = async () =>
			(await events()).flatMap((e) => (e.kind === "message_inbound" && e.messageId === wake.id ? [e.cause] : []));
		const approve = async () => {
			await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
			await eventually(
				() => prisma.investigation.findUniqueOrThrow({ where: { id } }),
				(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
				"the turn to end",
				30_000,
			);
		};
		const state = async () => (await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } })).state;
		return { id, at, prisma, cron, job, lifecycle, causes, state, approve, mend: () => broken.mockRestore() };
	};

	const saysRemoved = (t: Awaited<ReturnType<typeof removedOne>>) =>
		eventually(t.causes, (c) => c.at(-1) === "removed", "the thread to say it was removed", 10_000);

	it("says it was removed when the thread is settled right after, through Undo's window and past it", async () => {
		const t = await removedOne();
		await t.approve();
		const { undoUntil } = await pl.api<{ undoUntil: string }>(`/threads/${t.id}/settle`, { method: "POST", body: { settled: true } });
		await t.lifecycle.process(t.at);
		await saysRemoved(t);

		const { ThreadLifecycleService } = await import("../../src/modules/threads/thread-lifecycle.service.js");
		await pl.resolve<InstanceType<typeof ThreadLifecycleService>>(ThreadLifecycleService)!.teardownDue(new Date(Date.parse(undoUntil) + 1));
		await t.lifecycle.process(t.at);

		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "cancelled"]);
	}, 90_000);

	it("says it was removed when the thread is stopped right after", async () => {
		const t = await removedOne();
		await pl.api(`${threadPath(t.id)}/cancel`, { method: "POST" });
		await saysRemoved(t);

		// A Stop holds the schedule's wake; the removed one ends.
		await t.lifecycle.process(t.at);
		expect(await t.state()).toBe("skipped");
	}, 90_000);

	it("is looked at again when its removal could not be recorded", async () => {
		const t = await removedOne({ unrecorded: true });
		await t.lifecycle.process(t.at);
		expect([(await t.causes()).includes("removed"), await t.state()]).toEqual([false, "pending"]);

		t.mend();
		await t.lifecycle.process(t.at);
		expect([(await t.causes()).at(-1), await t.state()]).toEqual(["removed", "skipped"]);
	}, 90_000);

	it("says it was removed once the turn ends when that could not be recorded and its wake is already over", async () => {
		const t = await removedOne({ unrecorded: true });
		expect(await t.causes()).not.toContain("removed");
		await t.prisma.threadWake.updateMany({ where: { investigationId: t.id, kind: "cron" }, data: { state: "cancelled" } });

		t.mend();
		await pl.api(`${threadPath(t.id)}/cancel`, { method: "POST" });

		await saysRemoved(t);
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
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const prisma = await pl.prisma();
		const since = new Date();
		const thread = await prisma.investigation.create({
			data: { kind: "chat", status: "completed", harness: "claude-code", title: "Off agent", lastTurnOutcome: "answered" },
		});
		const job = await prisma.cronJob.create({
			data: { investigationId: thread.id, name: "once", schedule: "0 0 * * *", prompt: "Check once", recurring: false, nextAt: null, pendingSince: since },
		});
		await prisma.threadWake.create({
			data: {
				investigationId: thread.id,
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

describe("With the queue on, a schedule's waiting message the person deletes", () => {
	beforeAll(() => pl.api("/previews/message-queue", { method: "PUT", body: { on: true } }));
	afterAll(() => pl.api("/previews/message-queue", { method: "PUT", body: { on: false } }));

	/** A schedule due while its thread waits on an ask, its message deleted from the line. */
	async function deleted() {
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<CronService>(CronService)!;
		const lifecycle = pl.resolve<SessionLifecycleService>(SessionLifecycleService)!;
		const events = async () =>
			(await prisma.investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } })).map(
				(r) => JSON.parse(r.event) as CanonicalEvent,
			);
		const id = await pl.startChat("BooksSlow fake-session:ask");
		const asked = await eventually(events, (es) => es.some((e) => e.kind === "permission_ask"), "the ask", 30_000);
		const ask = asked.find((e) => e.kind === "permission_ask");
		if (ask?.kind !== "permission_ask") throw new Error("no ask");
		const ended = () =>
			eventually(
				() => prisma.investigation.findUniqueOrThrow({ where: { id } }),
				(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
				"the turn to end",
				30_000,
			);
		const beat = async (now: Date) => {
			await cron.tick(now);
			await lifecycle.process(now);
			await pl.tick();
			await ended();
			await lifecycle.process(now);
			await cron.tick(now);
		};
		const first = new Date();
		const job = await prisma.cronJob.create({
			data: { investigationId: id, name: "hourly", schedule: "0 * * * *", prompt: "Check the pool", recurring: true, nextAt: first },
		});
		await cron.tick(first);
		await lifecycle.process(first);
		const wake = await prisma.threadWake.findFirstOrThrow({ where: { investigationId: id, kind: "cron" } });
		expect((await prisma.queueItem.findUniqueOrThrow({ where: { id: wake.id } })).state).toBe("waiting");
		expect(await pl.api(`${threadPath(id)}/messages/${wake.id}`, { method: "DELETE" })).toEqual({ state: "withdrawn", undoMs: 8000 });
		const approve = async () => {
			await pl.api(`${threadPath(id)}/asks/${ask.askId}`, { method: "POST", body: { decision: "approve" } });
			await ended();
		};
		const sent = async () =>
			(await events()).flatMap((e) => (e.kind === "operator_message" && e.messageId && e.delivered ? [e.messageId] : []));
		const jobRow = () => prisma.cronJob.findUniqueOrThrow({ where: { id: job.id } });
		const fires = async () =>
			(await prisma.cronFire.findMany({ where: { jobId: job.id }, orderBy: { dueAt: "asc" } })).map((f) => f.outcome);
		return { prisma, lifecycle, id, first, wake, beat, approve, sent, jobRow, fires };
	}

	it("is not sent when the thread goes idle, and the schedule sends again at its next time", async () => {
		const t = await deleted();
		// The time to undo it is over.
		await t.prisma.queueItem.update({ where: { id: t.wake.id }, data: { endedAt: new Date(Date.now() - 60_000) } });
		await t.approve();
		await t.beat(t.first);

		expect(await t.sent()).toEqual([]);
		expect(await t.fires()).toEqual(["cancelled"]);
		const { pendingSince, nextAt, skipped } = await t.jobRow();
		expect([pendingSince, skipped]).toEqual([null, 0]);

		await t.beat(nextAt as Date);
		const second = await t.prisma.threadWake.findFirstOrThrow({ where: { investigationId: t.id, kind: "cron", id: { not: t.wake.id } } });
		expect(await t.sent()).toEqual([second.id]);
		expect(await t.fires()).toEqual(["cancelled", "delivered"]);
	}, 90_000);

	it("is sent once when the person undoes the delete in time", async () => {
		const t = await deleted();
		await t.lifecycle.process(t.first);
		expect((await t.prisma.threadWake.findUniqueOrThrow({ where: { id: t.wake.id } })).state).toBe("pending");
		expect(await pl.api(`${threadPath(t.id)}/messages/${t.wake.id}/restore`, { method: "POST", body: {} })).toEqual({ state: "queued" });
		await t.approve();
		await t.beat(t.first);

		expect(await t.sent()).toEqual([t.wake.id]);
		expect(await t.fires()).toEqual(["delivered"]);
		expect((await t.jobRow()).pendingSince).toBeNull();
	}, 90_000);
});

describe("Cron job limit", () => {
	it("of two creates at one below the limit, one is made and the other refused", async () => {
		const prisma = await pl.prisma();
		const before = await prisma.setting.findUnique({ where: { key: "threads.list" } });
		const value = JSON.stringify({ settleAfterDays: 3, cron: { jobs: 2 } });
		await prisma.setting.upsert({ where: { key: "threads.list" }, create: { key: "threads.list", value }, update: { value } });
		try {
			const { id } = await prisma.investigation.create({
				data: { kind: "chat", status: "completed", harness: "claude-code", title: "Cron limit thread", lastTurnOutcome: "answered" },
			});
			const call = await toolClient(pl, id);
			const create = (name: string) => call("pl_cron_create", { name, schedule: "0 0 * * *", prompt: "Check memory", recurring: true });
			expect((await create("first")).isError).toBe(false);
			const answers = await Promise.all([create("second"), create("third")]);
			expect(answers.filter((x) => !x.isError)).toHaveLength(1);
			expect(answers.filter((x) => x.isError).map((x) => x.value)).toEqual([
				{ error: "limit_reached", message: "This thread already has 2 cron jobs, its limit.", next: "Delete one with `pl_cron_delete`." },
			]);
			const made = answers[0]?.isError ? "third" : "second";
			expect(answers.find((x) => !x.isError)?.value.name).toBe(made);
			const jobs = await prisma.cronJob.findMany({
				where: { investigationId: id },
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
