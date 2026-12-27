// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The scheduler over a temp SQLite database (#979): what the operator asked to see proven.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger } from "../../host/logger/index.js";
import { withAsk } from "./allowed-asks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 815 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-schedules-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const folderRead = vi.hoisted(() => ({ busy: false, paths: [] as string[] }));
vi.mock("../../threads/dispatch/folder-lock.js", async (orig) => {
	const real = await orig<typeof import("../../threads/dispatch/folder-lock.js")>();
	return {
		...real,
		canonical: (...args: Parameters<typeof real.canonical>) => {
			folderRead.paths.push(args[0]);
			if (folderRead.busy) throw new real.CanonicalBusy();
			return real.canonical(...args);
		},
	};
});

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { PrismaJobStore } = await import("../../threads/dispatch/job-store.js");
const { SchedulesService } = await import("./schedules.service.js");

type Prisma = InstanceType<typeof PrismaService>;
type Gap = { kind: "asleep" | "off"; from: Date; to: Date };

describe("SchedulesService (#979)", () => {
	let prisma: Prisma;
	let checkoutId: string;
	const gaps: Gap[] = [];
	const lifecycle = {
		observe: vi.fn(() => null),
		gapCovering: vi.fn((at: Date) => gaps.find((g) => g.from <= at && at <= g.to) ?? null),
	};
	const ready = vi.fn(async () => ({ ready: true as const }));
	const started: string[] = [];

	function scheduler() {
		return new SchedulesService(
			prisma,
			{
				startAdmitted: (id: string) => started.push(id),
			} as never,
			{ ensureReady: ready } as never,
			lifecycle as never,
		);
	}

	const input = (over: Record<string, unknown> = {}) => ({
		name: "Morning check",
		brief: "Look at the last 12 hours.",
		recurrence: { type: "cron" as const, expr: "0 9 * * *", timezone: "UTC" },
		harness: "claude-code" as const,
		model: null,
		effort: null,
		missedPolicy: "run_once" as const,
		catchUpMinutes: 360,
		repositoryId: checkoutId,
		accessLevel: null,
		...over,
	});

	async function ticks(scheduleId: string) {
		return prisma.scheduleTick.findMany({ where: { scheduleId }, orderBy: { scheduledFor: "asc" } });
	}

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import("../../store/migrator/index.js");
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		prisma = new PrismaService();
		await prisma.$connect();
		const repo = await prisma.repository.create({
			data: { fullName: "org/checkout", sourceKind: "url", url: "https://example.test/checkout.git" },
		});
		checkoutId = repo.id;
	});

	afterAll(async () => {
		await prisma?.$disconnect();
		rmSync(env.root, { recursive: true, force: true });
	});

	beforeEach(async () => {
		await prisma.job.deleteMany();
		await prisma.threadWake.deleteMany();
		await prisma.cronJob.deleteMany();
		await prisma.thread.deleteMany();
		await prisma.schedule.deleteMany();
		gaps.length = 0;
		started.length = 0;
		lifecycle.observe.mockClear();
		ready.mockResolvedValue({ ready: true });
	});

	describe("a login removed between a save's check and its write", () => {
		const gone = (id: string) => `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.`;
		const newLogin = async () => (await prisma.agentInstance.create({ data: { harness: "claude-code", label: "Work" } })).id;
		/** A scheduler whose login check passes, then loses the login before the save's write. */
		const removing = () =>
			new SchedulesService(
				prisma,
				{ startAdmitted: () => {} } as never,
				{
					ensureReady: ready,
					resolveInstance: async (_harness: string, id: string) => {
						await prisma.agentInstance.delete({ where: { id } });
						return {};
					},
				} as never,
				lifecycle as never,
			);
		const refusal = (outcome: unknown) => ({
			type: (outcome as object).constructor,
			code: (outcome as { code?: string }).code,
			message: (outcome as Error).message,
		});

		it("refuses a create and writes no schedule", async () => {
			const { ScheduleError } = await import("./schedules.service.js");
			const id = await newLogin();
			const outcome = await removing()
				.create(input({ agentInstance: id }), "host", new Date("2026-07-10T08:00:00Z"))
				.catch((e: unknown) => e);
			expect(refusal(outcome)).toEqual({ type: ScheduleError, code: "BAD_REQUEST", message: gone(id) });
			expect(await prisma.schedule.findMany()).toEqual([]);
		});

		it("refuses an update and leaves the schedule as it was", async () => {
			const { ScheduleError } = await import("./schedules.service.js");
			const created = await scheduler().create(input(), "host", new Date("2026-07-10T08:00:00Z"));
			const before = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
			const id = await newLogin();
			const outcome = await removing()
				.update(created.id, created.revision, input({ name: "Renamed", agentInstance: id }), "host", new Date("2026-07-10T08:30:00Z"))
				.catch((e: unknown) => e);
			expect(refusal(outcome)).toEqual({ type: ScheduleError, code: "BAD_REQUEST", message: gone(id) });
			expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toEqual(before);
		});
	});

	describe("Undo of a removal", () => {
		const at = new Date("2026-07-10T08:00:00Z");
		const ENDED = { code: "UNDO_ENDED", status: 409, message: "It was removed too long ago to undo. Add it again." };
		const rows = async (id: string) => ({
			schedule: await prisma.schedule.findUnique({ where: { id } }),
			ticks: await ticks(id),
			roots: await prisma.scheduleRoot.findMany({ where: { scheduleId: id } }),
		});

		it("puts back the same row, run history, repositories and creator", async () => {
			const s = scheduler();
			const { id } = await s.create(input(), "maker", at);
			await s.evaluate(new Date("2026-07-10T09:00:05Z"));
			await prisma.scheduleRoot.create({
				data: { scheduleId: id, memberId: "m1", position: 0, name: "app", path: "/p/app", gitDir: "/p/app/.git", destination: "app", baseRef: "main" },
			});
			await prisma.schedule.update({ where: { id }, data: { alwaysAllow: JSON.stringify([{ kind: "command", identity: "h" }]) } });
			const before = await rows(id);
			const shown = await s.get(id, undefined, 10);
			expect(before.ticks.map((t) => t.outcome)).toEqual(["started"]);

			const removed = await s.remove(id, "host");
			expect(await rows(id)).toEqual({ schedule: null, ticks: [], roots: [] });

			const restored = await s.restore(removed.undo, "host");

			expect(await rows(id)).toEqual(before);
			expect(restored).toEqual(shown.schedule);
			expect(await s.get(id, undefined, 10)).toEqual(shown);
			const events = await prisma.scheduleEvent.findMany({ where: { scheduleId: id } });
			expect(events.map((e) => [e.action, e.deviceId]).sort()).toEqual([
				["created", "maker"],
				["deleted", "host"],
				["restored", "host"],
			]);
		});

		it("brings a paused schedule back paused", async () => {
			const s = scheduler();
			const { id } = await s.create(input({ repositoryId: null }), "host", at);
			await s.setEnabled(id, false, "host", at);
			const before = await rows(id);
			const { undo } = await s.remove(id, "host");

			await s.restore(undo, "host");

			expect(await rows(id)).toEqual(before);
			expect(before.schedule?.enabled).toBe(false);
		});

		it("does not fire while removed, and a time that passed meanwhile is started late as a missed run is", async () => {
			const s = scheduler();
			const { id } = await s.create(input({ repositoryId: null }), "host", at);
			const { undo } = await s.remove(id, "host");

			await s.evaluate(new Date("2026-07-10T09:00:05Z"));
			expect([started, await prisma.thread.count(), await ticks(id)]).toEqual([[], 0, []]);

			await s.restore(undo, "host");
			await s.evaluate(new Date("2026-07-10T09:10:00Z"));

			expect((await ticks(id)).map((t) => [t.scheduledFor.toISOString(), t.outcome])).toEqual([
				["2026-07-10T09:00:00.000Z", "late_started"],
			]);
		});

		it("refuses a second restore and changes nothing", async () => {
			const s = scheduler();
			const { id } = await s.create(input({ repositoryId: null }), "host", at);
			const { undo } = await s.remove(id, "host");
			await s.restore(undo, "host");
			const before = await rows(id);

			await expect(s.restore(undo, "host")).rejects.toMatchObject(ENDED);
			expect(await rows(id)).toEqual(before);
		});

		it("refuses a restore once the time has ended", async () => {
			const s = scheduler();
			const { id } = await s.create(input({ repositoryId: null }), "host", at);
			const { undo } = await s.remove(id, "host");
			const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000 + 1);
			try {
				await expect(s.restore(undo, "host")).rejects.toMatchObject(ENDED);
			} finally {
				later.mockRestore();
			}
			expect(await prisma.schedule.findMany()).toEqual([]);
		});

		it("refuses a restore into a project that was removed since", async () => {
			const s = scheduler();
			const repo = await prisma.repository.create({
				data: { fullName: "org/gone", sourceKind: "url", url: "https://example.test/gone.git" },
			});
			const { id } = await s.create(input({ repositoryId: repo.id }), "host", at);
			const { undo } = await s.remove(id, "host");
			await prisma.repository.update({ where: { id: repo.id }, data: { removedAt: at } });

			await expect(s.restore(undo, "host")).rejects.toMatchObject({ code: "NOT_FOUND", message: "That project no longer exists." });
			expect(await prisma.schedule.findMany()).toEqual([]);
		});

		it("refuses a restore whose login was removed since", async () => {
			const s = new SchedulesService(
				prisma,
				{ startAdmitted: () => {} } as never,
				{ ensureReady: ready, resolveInstance: async () => ({}) } as never,
				lifecycle as never,
			);
			const login = await prisma.agentInstance.create({ data: { harness: "claude-code", label: "Spare" } });
			const { id } = await s.create(input({ agentInstance: login.id, repositoryId: null }), "host", at);
			const { undo } = await s.remove(id, "host");
			await prisma.agentInstance.delete({ where: { id: login.id } });

			await expect(s.restore(undo, "host")).rejects.toMatchObject({
				code: "BAD_REQUEST",
				message: `Agent instance ${login.id} does not exist. Choose another agent in Settings → Agents.`,
			});
			expect(await prisma.schedule.findMany()).toEqual([]);
		});
	});

	describe("no number stops a schedule", () => {
		const at = new Date("2026-07-10T08:00:00Z");

		it("saves the 51st schedule and fires it", async () => {
			const s = scheduler();
			for (let i = 1; i <= 50; i++) await s.create(input({ name: `n${i}`, repositoryId: null }), "host", at);
			const extra = await s.create(input({ name: "n51", repositoryId: null }), "host", at);
			await s.evaluate(new Date("2026-07-10T09:00:05Z"));
			expect((await ticks(extra.id)).map((t) => t.outcome)).toEqual(["started"]);
			expect(await prisma.schedule.count()).toBe(51);
		}, 30_000);

		it("takes a 200 character name and a 10,000 character message, and saves both whole", async () => {
			const { ScheduleInputSchema } = await import("@prismalens/wire");
			const long = input({ name: "n".repeat(200), brief: "b".repeat(10_000), repositoryId: null });
			const created = await scheduler().create(ScheduleInputSchema.parse(long), "host", at);
			const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
			expect([row.name, row.brief]).toEqual(["n".repeat(200), "b".repeat(10_000)]);
		});

		it.each([
			["every minute, as a cron expression", { type: "cron" as const, expr: "* * * * *", timezone: "UTC" }, "2026-07-10T08:01:00.000Z"],
			["every minute, as an interval", { type: "interval" as const, everyMinutes: 1, anchorAt: "2026-07-10T08:00:00.000Z" }, "2026-07-10T08:01:00.000Z"],
			["every 30,000 minutes", { type: "interval" as const, everyMinutes: 30_000, anchorAt: "2026-07-10T08:00:00.000Z" }, "2026-07-31T04:00:00.000Z"],
		])("saves a schedule that runs %s", async (_how, recurrence, next) => {
			const { ScheduleInputSchema } = await import("@prismalens/wire");
			const parsed = ScheduleInputSchema.parse(input({ recurrence, repositoryId: null }));
			const created = await scheduler().create(parsed, "host", at);
			expect(created.nextRunAt).toBe(next);
		});

		it.each([0, 1, 20_000])("takes a catch-up window of %i minutes", async (catchUpMinutes) => {
			const { ScheduleInputSchema } = await import("@prismalens/wire");
			expect(ScheduleInputSchema.parse(input({ catchUpMinutes })).catchUpMinutes).toBe(catchUpMinutes);
		});

		it("refuses an interval past the last date there is", async () => {
			const recurrence = { type: "interval" as const, everyMinutes: 1e15, anchorAt: "2026-07-10T08:00:00.000Z" };
			await expect(scheduler().create(input({ recurrence, repositoryId: null }), "host", at)).rejects.toThrow("This schedule never runs.");
			expect(await prisma.schedule.count()).toBe(0);
		});

		it("fires 1,000 schedules due in one minute once each, in order, reading 100 at a time", async () => {
			const first = await scheduler().create(input({ repositoryId: null }), "host", at);
			const { id: _id, ...row } = await prisma.schedule.findUniqueOrThrow({ where: { id: first.id } });
			await prisma.schedule.deleteMany();
			const ids = Array.from({ length: 1_000 }, (_, i) => `load-${String(i).padStart(4, "0")}`);
			await prisma.schedule.createMany({ data: ids.map((id) => ({ ...row, id })) });

			const reads: [number | undefined, number][] = [];
			const delegate = new Proxy(prisma.schedule, {
				get: (target, key) =>
					key === "findMany"
						? async (args: { take?: number }) => {
								const rows = await target.findMany(args);
								reads.push([args.take, rows.length]);
								return rows;
							}
						: Reflect.get(target, key),
			});
			const counted = new Proxy(prisma, {
				get: (target, key) => {
					if (key === "schedule") return delegate;
					const value = Reflect.get(target, key);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const s = new SchedulesService(
				counted,
				{ startAdmitted: (id: string) => started.push(id) } as never,
				{ ensureReady: ready } as never,
				lifecycle as never,
			);
			const due = new Date("2026-07-10T09:00:05Z");

			await s.evaluate(due);

			expect(reads).toEqual([...Array.from({ length: 10 }, () => [100, 100]), [100, 0]]);
			const threads = await prisma.thread.findMany({ select: { id: true, scheduleId: true } });
			const scheduleOf = new Map(threads.map((t) => [t.id, t.scheduleId]));
			expect(started.map((id) => scheduleOf.get(id))).toEqual(ids);
			await s.evaluate(due);
			expect(await prisma.scheduleTick.count()).toBe(1_000);
			expect(started.length).toBe(1_000);
		}, 120_000);
	});

	describe("the list of every schedule", () => {
		const threadJob = async (thread: Record<string, unknown>, job: Record<string, unknown> = {}) => {
			const { id } = await prisma.thread.create({
				data: { status: "completed", title: "Watch the deploy", harness: "claude-code", ...thread },
			});
			const row = await prisma.cronJob.create({
				data: {
					threadId: id,
					name: "Deploy watch",
					schedule: "0 9 * * *",
					recurrence: JSON.stringify({ type: "cron", expr: "0 9 * * *", timezone: "UTC" }),
					prompt: "Check the deploy.",
					nextAt: new Date("2026-06-02T09:00:00Z"),
					createdBy: "user",
					createdAt: new Date("2026-06-01T08:00:00Z"),
					...job,
				},
			});
			return { threadId: id, jobId: row.id };
		};
		const listedJob = (id: string) => ({
			id,
			name: "Deploy watch",
			schedule: "0 9 * * *",
			recurrence: { type: "cron", expr: "0 9 * * *", timezone: "UTC" },
			missedPolicy: "run_once",
			prompt: "Check the deploy.",
			recurring: true,
			createdBy: "user",
			skipIfBusy: false,
			paused: null,
			next: "2026-06-02T09:00:00.000Z",
			expires: null,
			pending: false,
			lastFiredAt: null,
			skipped: 0,
			createdAt: "2026-06-01T08:00:00.000Z",
		});

		it("holds schedules and the threads' own schedules, and nothing else", async () => {
			expect(await scheduler().list()).toStrictEqual({ schedules: [], inThreads: [] });
		});

		it("carries no unread count on a schedule", async () => {
			const s = scheduler();
			await s.create(input(), "host", new Date("2026-06-01T08:00:00Z"));
			const { schedules } = await s.list();
			expect(schedules.map((x) => [x.name, "unreadRuns" in x])).toEqual([["Morning check", false]]);
		});

		it("lists a thread's schedule with its times in words, its thread and its project, a settled thread too", async () => {
			const inProject = await threadJob({ repositoryId: checkoutId });
			const settled = await threadJob(
				{ title: "Old notes", settledAt: new Date("2026-06-01T12:00:00Z") },
				{ createdAt: new Date("2026-06-01T08:00:01Z") },
			);
			expect((await scheduler().list()).inThreads).toStrictEqual([
				{
					job: listedJob(inProject.jobId),
					description: "Every day at 09:00",
					threadId: inProject.threadId,
					title: "Watch the deploy",
					repositoryId: checkoutId,
					repositoryName: "org/checkout",
					fault: null,
				},
				{
					job: { ...listedJob(settled.jobId), createdAt: "2026-06-01T08:00:01.000Z" },
					description: "Every day at 09:00",
					threadId: settled.threadId,
					title: "Old notes",
					repositoryId: null,
					repositoryName: null,
					fault: null,
				},
			]);
		});

		it("shows a person's schedule of a thread waiting for deletion as gone, and leaves an agent's out", async () => {
			const deleteAt = new Date("2026-06-03T00:00:00Z");
			const kept = await threadJob({});
			const mine = await threadJob({ deleteAt }, { createdAt: new Date("2026-06-01T08:00:01Z") });
			await threadJob({ deleteAt }, { createdBy: "agent" });
			expect((await scheduler().list()).inThreads.map((t) => [t.job.id, t.threadId, t.title, t.fault])).toEqual([
				[kept.jobId, kept.threadId, "Watch the deploy", null],
				[mine.jobId, null, null, { kind: "thread_gone" }],
			]);
		});

		it("still lists a schedule whose stored times can't be read, with no recurrence and no words", async () => {
			const bad = await threadJob({}, { recurrence: "not json" });
			const listed = (await scheduler().list()).inThreads;
			expect(listed.map((t) => [t.threadId, t.job.id, t.job.recurrence, t.job.next, t.description])).toEqual([
				[bad.threadId, bad.jobId, null, null, null],
			]);
		});
	});

	describe("what a schedule waits for", () => {
		const firstRun = async () => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			await s.evaluate(new Date("2026-06-02T09:00:10Z"));
			const run = await prisma.thread.findFirstOrThrow({ where: { scheduleId: created.id } });
			return { s, id: created.id, threadId: run.id };
		};
		const waitsFor = async (s: ReturnType<typeof scheduler>) => (await s.list()).schedules.map((x) => x.waitsFor);
		/** The thread as a run leaves it: its job over, so only the thread says where it stands. */
		const leave = async (threadId: string, data: Record<string, unknown>, sent: boolean) => {
			await prisma.job.updateMany({ data: { status: "failed" } });
			await prisma.thread.update({ where: { id: threadId }, data: { title: "Run of the check", ...data } });
			if (sent) await promptOut(threadId);
		};

		it.each([
			["is still working", { status: "running" }, false, false],
			["failed after the agent got the message", { status: "failed" }, true, true],
			["failed by a usage limit", { status: "failed", endReason: "limited" }, false, false],
		])("names the newest thread while it %s", async (_how, data, sent, failed) => {
			const { s, threadId } = await firstRun();
			await leave(threadId, data, sent);
			expect(await waitsFor(s)).toEqual([{ threadId, title: "Run of the check", failed }]);
		});

		it.each([
			["completed", { status: "completed" }, true],
			["failed and was settled", { status: "failed", settledAt: new Date("2026-06-02T12:00:00Z") }, true],
			["failed before any prompt went out", { status: "failed" }, false],
		])("waits for nothing once the newest thread %s", async (_how, data, sent) => {
			const { s, threadId } = await firstRun();
			await leave(threadId, data, sent);
			expect(await waitsFor(s)).toEqual([null]);
		});

		it("waits for nothing before its first thread", async () => {
			const s = scheduler();
			await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			expect(await waitsFor(s)).toEqual([null]);
		});

		it("waits for nothing while an older thread works and the newest one is completed", async () => {
			const { s, id, threadId } = await firstRun();
			await leave(threadId, { status: "running", createdAt: new Date("2026-06-02T09:00:10Z") }, false);
			await prisma.thread.create({
				data: { status: "completed", title: "Newer", harness: "claude-code", scheduleId: id, createdAt: new Date("2026-06-03T09:00:10Z") },
			});
			expect(await waitsFor(s)).toEqual([null]);
		});

		it("waits for nothing while the schedule is switched off", async () => {
			const { s, id, threadId } = await firstRun();
			await leave(threadId, { status: "running" }, false);
			await s.setEnabled(id, false, "host");
			expect(await waitsFor(s)).toEqual([null]);
		});
	});

	describe("saving a schedule that is switched off", () => {
		const pausedByPrismaLens = async () => {
			const s = scheduler();
			const created = await s.create(input({ repositoryId: null }), "host", new Date("2026-06-02T08:00:00Z"));
			await prisma.schedule.update({ where: { id: created.id }, data: { bindingsHash: "saved-on-something-else" } });
			await s.evaluate(new Date("2026-06-02T09:00:05Z"));
			const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
			return { s, row };
		};

		it("says what the schedule runs on changed, when it is not a project's code", async () => {
			const { row } = await pausedByPrismaLens();
			expect([row.enabled, row.pausedReason]).toEqual([
				false,
				"What this schedule runs on changed since it was saved. Save it again to confirm.",
			]);
		});

		it("switches on one PrismaLens switched off, clears the reason and sets the next time", async () => {
			const { s, row } = await pausedByPrismaLens();
			const saved = await s.update(row.id, row.revision, input({ repositoryId: null }), "host", new Date("2026-06-05T10:00:00Z"));
			expect(saved).toMatchObject({ enabled: true, pausedReason: null, nextRunAt: "2026-06-06T09:00:00.000Z" });
			expect(await prisma.schedule.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
				enabled: true,
				pausedReason: null,
				nextRunAt: new Date("2026-06-06T09:00:00Z"),
			});
		});

		it("leaves one the person switched off switched off", async () => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			const off = await s.setEnabled(created.id, false, "host");
			const saved = await s.update(off.id, off.revision, input({ name: "Renamed" }), "host", new Date("2026-06-05T10:00:00Z"));
			expect(saved).toMatchObject({ name: "Renamed", enabled: false, pausedReason: null, nextRunAt: null });
			expect((await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).enabled).toBe(false);
		});
	});

	describe("any subject and level (#1020)", () => {
		const project = (over: Record<string, unknown> = {}) =>
			prisma.repository.create({
				data: { fullName: `org/shop-${randomUUID()}`, sourceKind: "url", url: `https://example.test/${randomUUID()}.git`, subPath: "apps/web", ...over },
			});
		const jobOf = async (threadId: string | null | undefined) =>
			JSON.parse((await prisma.job.findUniqueOrThrow({ where: { threadId: threadId as string } })).payload);

		it("runs a project schedule in the project's code, at its sub-path, as a run on the project", async () => {
			const repo = await project();
			const s = scheduler();
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-01T08:00:00Z"));
			expect(created).toMatchObject({ subject: "project", repositoryId: repo.id, repositoryName: repo.fullName });
			await s.evaluate(new Date("2026-07-01T09:00:05Z"));
			const [tick] = await ticks(created.id);
			expect(tick?.outcome).toBe("started");
			const run = await prisma.thread.findUniqueOrThrow({ where: { id: tick?.threadId as string } });
			expect(run).toMatchObject({ repositoryId: repo.id, scheduleId: created.id, triggerType: "scheduled", title: "Morning check · 09:00" });
			const job = await jobOf(tick?.threadId);
			expect(job).toMatchObject({ startedBy: "schedule", chat: { text: "Look at the last 12 hours." } });
			expect(job.scheduled).toMatchObject({ subject: "project", repositoryId: repo.id });
			expect(job.scheduled.repos).toEqual([expect.objectContaining({ url: repo.url, subPath: "apps/web" })]);
		});

		it("pauses a project schedule when the project's code location changes", async () => {
			const repo = await project();
			const s = scheduler();
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-02T08:00:00Z"));
			await prisma.repository.update({ where: { id: repo.id }, data: { subPath: "apps/api" } });
			await s.evaluate(new Date("2026-07-02T09:00:05Z"));
			expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
			const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
			expect(row.enabled).toBe(false);
			expect(row.pausedReason).toBe("The project's code location changed since this schedule was saved. Save it again to confirm.");
			expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);
		});

		it("runs a schedule with no code on nothing, and nothing it does not read pauses it", async () => {
			const s = scheduler();
			const created = await s.create(input({ repositoryId: null }), "host", new Date("2026-07-03T08:00:00Z"));
			expect(created.subject).toBe("none");
			await s.evaluate(new Date("2026-07-03T09:00:05Z"));
			const [tick] = await ticks(created.id);
			expect(tick?.outcome).toBe("started");
			const job = await jobOf(tick?.threadId);
			expect(job.scheduled).toMatchObject({ subject: "none", repos: [] });
		});

		it("Report off makes each run a chat whose first message is the saved text", async () => {
			const s = scheduler();
			const created = await s.create(input({ report: false }), "host", new Date("2026-07-04T08:00:00Z"));
			await s.evaluate(new Date("2026-07-04T09:00:05Z"));
			const [tick] = await ticks(created.id);
			const run = await prisma.thread.findUniqueOrThrow({ where: { id: tick?.threadId as string } });
			const job = await jobOf(tick?.threadId);
			expect(job).toMatchObject({ chat: { text: "Look at the last 12 hours." } });
			expect(job.brief).toBeUndefined();
		});

		it("runs at the level the schedule saved", async () => {
			const s = scheduler();
			const created = await s.create(input({ accessLevel: "auto-edits" }), "host", new Date("2026-07-05T08:00:00Z"));
			expect(created).toMatchObject({ accessLevel: "auto-edits" });
			await s.evaluate(new Date("2026-07-05T09:00:05Z"));
			const [tick] = await ticks(created.id);
			const job = await jobOf(tick?.threadId);
			expect(job).toMatchObject({ accessLevel: "auto-edits", startedBy: "schedule" });
			const run = await prisma.thread.findUniqueOrThrow({ where: { id: tick?.threadId as string } });
			expect(run.accessLevel).toBe("auto-edits");
		});

		it("remembers Always allow per schedule and hands it to the next run, never to another schedule", async () => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-07-06T08:00:00Z"));
			const other = await s.create(input({ name: "Other" }), "host", new Date("2026-07-06T08:00:00Z"));
			await prisma.schedule.update({ where: { id: created.id }, data: { alwaysAllow: withAsk(null, { kind: "execute", identity: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) } });
			expect((await s.get(created.id, undefined, 10)).schedule.alwaysAllow).toEqual([{ kind: "execute", identity: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }]);
			await s.evaluate(new Date("2026-07-06T09:00:05Z"));
			const mine = (await ticks(created.id))[0];
			const theirs = (await ticks(other.id))[0];
			expect((await jobOf(mine?.threadId)).scheduled.alwaysAllow).toEqual([{ kind: "execute", identity: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }]);
			expect((await jobOf(theirs?.threadId)).scheduled.alwaysAllow).toBeUndefined();
		});

		it("keeps running a project schedule saved before the service name left its fingerprint", async () => {
			const repo = await project();
			const s = scheduler();
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
			const ref = { sourceKind: "url", url: repo.url, defaultBranch: repo.defaultBranch, subPath: "apps/web", connectionId: null, serviceName: repo.fullName };
			const saved = createHash("sha256").update(JSON.stringify({ subject: "project", repos: [ref] })).digest("hex");
			await prisma.schedule.update({ where: { id: created.id }, data: { bindingsHash: saved } });
			await s.evaluate(new Date("2026-07-07T09:00:05Z"));
			const all = await ticks(created.id);
			expect(all.map((t) => t.outcome)).toEqual(["started"]);
			expect((await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).enabled).toBe(true);
			const run = await prisma.thread.findUniqueOrThrow({ where: { id: all[0]?.threadId as string } });
			expect(run).toMatchObject({ repositoryId: repo.id, scheduleId: created.id, triggerType: "scheduled", title: "Morning check · 09:00" });
			const job = await jobOf(all[0]?.threadId);
			expect(job.scheduled.repos).toEqual([expect.objectContaining({ url: repo.url, subPath: "apps/web" })]);
		});

		/** A plain folder project on disk. */
		const folderProject = async () => {
			const url = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-sched-folder-")));
			return { url, repo: await project({ sourceKind: "folder", url, plain: true, subPath: null }) };
		};

		it("saves, switches on and runs a Folder project's schedule on the folder itself", async () => {
			const { url, repo } = await folderProject();
			try {
				const s = scheduler();
				const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
				await s.setEnabled(created.id, false, "host");
				expect((await s.setEnabled(created.id, true, "host", new Date("2026-07-07T08:10:00Z"))).enabled).toBe(true);
				const tick = await s.runNow(created.id, "host", new Date("2026-07-07T08:30:00Z"));
				expect(tick.outcome).toBe("run_now");
				expect((await jobOf(tick.run?.id)).scheduled.repos).toEqual([
					expect.objectContaining({ sourceKind: "folder", url, plain: true }),
				]);
			} finally {
				rmSync(url, { recursive: true, force: true });
			}
		});

		it("keeps a due time while another thread works in the folder, takes it once free, and refuses run now", async () => {
			const { url, repo } = await folderProject();
			try {
				const s = scheduler();
				const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
				const other = await prisma.thread.create({
					data: { status: "running", title: "Other", harness: "claude-code", repositoryId: repo.id },
				});
				await s.evaluate(new Date("2026-07-07T09:00:05Z"));
				expect(await ticks(created.id)).toEqual([]);
				expect((await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).nextRunAt).toEqual(
					new Date("2026-07-07T09:00:00Z"),
				);
				await expect(s.runNow(created.id, "host", new Date("2026-07-07T09:00:10Z"))).rejects.toMatchObject({
					code: "CONFLICT",
					message: "A thread is already working in this folder.",
				});
				expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);

				await prisma.thread.update({ where: { id: other.id }, data: { status: "completed" } });
				await s.evaluate(new Date("2026-07-07T09:00:40Z"));
				expect((await ticks(created.id)).map((t) => [t.outcome, t.scheduledFor.toISOString()])).toEqual([
					["started", "2026-07-07T09:00:00.000Z"],
				]);
				expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(1);
			} finally {
				rmSync(url, { recursive: true, force: true });
			}
		});

		it("pauses a schedule whose project turned into a Folder project, and switches on again", async () => {
			const s = scheduler();
			const repo = await project({ subPath: null });
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
			await prisma.repository.update({ where: { id: repo.id }, data: { plain: true } });
			await s.evaluate(new Date("2026-07-07T09:00:05Z"));
			expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
			expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);
			expect((await s.setEnabled(created.id, true, "host")).enabled).toBe(true);
		});

		it("pauses a project schedule whose folder was swapped for a link to another repository (CP4 OBJ-014)", async () => {
			const base = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-sched-swap-")));
			const real = join(base, "shop");
			const other = join(base, "other");
			mkdirSync(real);
			mkdirSync(other);
			const repo = await project({ sourceKind: "folder", url: real, subPath: null });
			const s = scheduler();
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-08T08:00:00Z"));
			renameSync(real, join(base, "shop-aside"));
			symlinkSync(other, real, "junction");
			try {
				await s.evaluate(new Date("2026-07-08T09:00:05Z"));
				expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
				expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);
				const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
				expect(row).toMatchObject({ enabled: false });
				expect(row.pausedReason).toBe("The project's folder is not where it was saved. Save the schedule again to confirm.");
				await expect(s.setEnabled(created.id, true, "host")).rejects.toMatchObject({
					code: "BAD_REQUEST",
					message: "The project's folder is not where it was saved. Save the schedule again to confirm.",
				});
			} finally {
				rmSync(base, { recursive: true, force: true });
			}
		});

		it("skips a due time while the project's folder is gone, leaves the switch on, and sends once it is back", async () => {
			const { url, repo } = await folderProject();
			const s = scheduler();
			const fault = async () => (await s.list()).schedules.map((x) => x.fault);
			try {
				const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
				expect(await fault()).toEqual([null]);
				rmSync(url, { recursive: true, force: true });
				expect(await fault()).toEqual([{ kind: "folder_missing" }]);

				await s.evaluate(new Date("2026-07-07T09:00:05Z"));

				expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_folder_missing"]);
				expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
					enabled: true,
					pausedReason: null,
					nextRunAt: new Date("2026-07-08T09:00:00Z"),
				});
				await expect(s.runNow(created.id, "host", new Date("2026-07-07T10:00:00Z"))).rejects.toMatchObject({
					code: "CONFLICT",
					message: "The project's folder is not there, so nothing was sent.",
				});
				expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);

				mkdirSync(url);
				expect(await fault()).toEqual([null]);
				await s.evaluate(new Date("2026-07-08T09:00:05Z"));

				expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_folder_missing", "started"]);
				expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(1);
			} finally {
				rmSync(url, { recursive: true, force: true });
			}
		});

		it("reads a folder once for a list, however many schedules are on it", async () => {
			const { url, repo } = await folderProject();
			const s = scheduler();
			try {
				for (const name of ["one", "two"])
					await s.create(input({ name, repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
				folderRead.paths.length = 0;

				await s.list();

				expect(folderRead.paths).toEqual([url]);
			} finally {
				rmSync(url, { recursive: true, force: true });
			}
		});

		it("does not pause a project schedule when the folder read is merely busy (#1020)", async () => {
			const base = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-sched-busy-")));
			const real = join(base, "shop");
			mkdirSync(real);
			const repo = await project({ sourceKind: "folder", url: real, subPath: null });
			const s = scheduler();
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-09T08:00:00Z"));
			folderRead.busy = true;
			try {
				await s.evaluate(new Date("2026-07-09T09:00:05Z"));
				expect((await s.list()).schedules.map((x) => x.fault)).toEqual([null]);
			} finally {
				folderRead.busy = false;
				rmSync(base, { recursive: true, force: true });
			}
			expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ enabled: true, pausedReason: null });
		});
	});

	it("runs once after a sleep that spanned three slots, and says it slept", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-05-29T10:00:00Z"));
		gaps.push({ kind: "asleep", from: new Date("2026-05-29T22:00:00Z"), to: new Date("2026-06-01T10:30:00Z") });

		await s.evaluate(new Date("2026-06-01T10:32:00Z"));

		const [tick, ...rest] = await ticks(created.id);
		expect(rest).toEqual([]);
		expect(tick).toMatchObject({ outcome: "late_started", reason: "asleep", missedCount: 2 });
		expect(tick?.scheduledFor).toEqual(new Date("2026-06-01T09:00:00Z"));
		expect(lifecycle.observe).toHaveBeenCalled();
		const job = await prisma.job.findUniqueOrThrow({ where: { threadId: tick?.threadId as string } });
		expect(job).toMatchObject({ kind: "scheduled", priority: 5 });
		expect(job.startBy).toBeNull();
		const payload = JSON.parse(job.payload);
		// No level chosen: the run takes the person's default from Settings, as their own threads do.
		expect(payload).not.toHaveProperty("accessLevel");
		expect(started).toEqual([tick?.threadId]);
		const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
		expect(row.nextRunAt).toEqual(new Date("2026-06-02T09:00:00Z"));
	});

	const threads = (scheduleId: string) =>
		prisma.thread.findMany({ where: { scheduleId }, orderBy: { createdAt: "asc" } });
	const setThreads = (scheduleId: string, data: Record<string, unknown>) =>
		prisma.thread.updateMany({ where: { scheduleId }, data });
	const nextRunAt = async (id: string) => (await prisma.schedule.findUniqueOrThrow({ where: { id } })).nextRunAt;
	/** One stored event of a thread's record. */
	const said = async (threadId: string, event: { kind: string; [k: string]: unknown }) => {
		const seq = (await prisma.threadEvent.count({ where: { threadId } })) + 1;
		const base = { runId: threadId, branchId: "run", path: [], seq, ts: "2026-06-02T09:00:20.000Z" };
		await prisma.threadEvent.create({
			data: { threadId, seq, branchId: "run", event: JSON.stringify({ ...base, ...event }) },
		});
	};
	const promptOut = (threadId: string) =>
		said(threadId, { kind: "turn_input", inputId: randomUUID(), attempt: 1, chars: 1, partKinds: ["text"] });
	/** What a run whose agent never opened leaves: a failed thread, its message stored as not delivered, a failed job. */
	const failUnsent = async (threadId: string) => {
		const at = new Date("2026-06-02T09:00:30Z");
		await prisma.thread.update({
			where: { id: threadId },
			data: {
				status: "failed",
				error: "The agent exited while opening its session.",
				endReason: "interrupted",
				completedAt: at,
				cutTurnId: "turn-1",
				cutCause: "agent_exit",
				cutLogin: "{}",
			},
		});
		await said(threadId, { kind: "operator_message", text: "Look at the last 12 hours.", mode: "queue", delivered: false });
		await prisma.job.update({
			where: { threadId },
			data: { status: "failed", payload: "{}", attempts: 3, claimedBy: "old-process", claimedAt: at, heartbeatAt: at, finishedAt: at, lastError: "exited" },
		});
	};

	it.each(["pending", "running"])(
		"skips a due time while the newest thread is %s, moves the next time on and refuses run now",
		async (status) => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			await s.evaluate(new Date("2026-06-02T09:00:10Z"));
			await setThreads(created.id, { status });

			await s.evaluate(new Date("2026-06-03T09:00:10Z"));

			expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", "skipped_overlap"]);
			expect(await nextRunAt(created.id)).toEqual(new Date("2026-06-04T09:00:00Z"));
			await expect(s.runNow(created.id, "host", new Date("2026-06-03T10:00:00Z"))).rejects.toMatchObject({
				code: "CONFLICT",
				message: "A run of this schedule is still going.",
			});
			expect((await threads(created.id)).length).toBe(1);
		},
	);

	it("starts a new thread while only an older one of the schedule is still running", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		await setThreads(created.id, { status: "completed", createdAt: new Date("2026-06-02T09:00:10Z") });
		const [older] = await threads(created.id);
		await s.evaluate(new Date("2026-06-03T09:00:10Z"));
		await prisma.thread.updateMany({
			where: { scheduleId: created.id, id: { not: older?.id } },
			data: { status: "completed", createdAt: new Date("2026-06-03T09:00:10Z") },
		});
		await prisma.thread.update({ where: { id: older?.id as string }, data: { status: "running" } });

		await s.evaluate(new Date("2026-06-04T09:00:10Z"));

		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", "started", "started"]);
		expect((await threads(created.id)).length).toBe(3);
	});

	it.each([
		["an error", false],
		["a usage limit", true],
	])(
		"skips every due time while the newest thread failed with %s and is not settled, and stays switched on",
		async (_why, limited) => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			await s.evaluate(new Date("2026-06-02T09:00:10Z"));
			await setThreads(created.id, { status: "failed", endReason: limited ? "limited" : null });
			const [run] = await threads(created.id);
			if (!limited) await promptOut(run?.id as string);
			if (limited) {
				await prisma.threadWake.create({
					data: {
						threadId: run?.id as string,
						kind: "limit",
						state: "pending",
						at: new Date("2026-06-20T00:00:00Z"),
						reason: "Usage limit reached",
					},
				});
			}

			for (const day of ["03", "04", "05", "06", "07"]) await s.evaluate(new Date(`2026-06-${day}T09:00:10Z`));

			expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", ...Array(5).fill("skipped_overlap")]);
			expect((await threads(created.id)).length).toBe(1);
			expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
				enabled: true,
				pausedReason: null,
				nextRunAt: new Date("2026-06-08T09:00:00Z"),
			});
		},
	);

	it.each([
		["completed", { status: "completed" }],
		["was stopped", { status: "cancelled" }],
		["failed and was settled", { status: "failed", settledAt: new Date("2026-06-02T12:00:00Z") }],
		["failed and was deleted", { status: "failed", deleteAt: new Date("2026-06-02T12:00:00Z") }],
		["was deleted while running", { status: "running", deleteAt: new Date("2026-06-02T12:00:00Z") }],
	])("starts a new thread at the due time after the newest one %s", async (_how, data) => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		await setThreads(created.id, data);

		await s.evaluate(new Date("2026-06-03T09:00:10Z"));

		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", "started"]);
		expect((await threads(created.id)).length).toBe(2);
	});

	it("runs now while the newest thread has failed", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		await setThreads(created.id, { status: "failed" });
		await prisma.job.updateMany({ data: { status: "failed" } });

		expect((await s.runNow(created.id, "host", new Date("2026-06-02T10:00:00Z"))).outcome).toBe("run_now");
		expect((await threads(created.id)).length).toBe(2);
	});

	it("sends a message no agent got again in the same thread, at each of two due times in a row", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		const [first] = await threads(created.id);
		const id = first?.id as string;

		const reopened: { threads: Record<string, unknown>[]; jobs: Record<string, unknown>[] }[] = [];
		for (const day of ["03", "04"]) {
			await failUnsent(id);
			await s.evaluate(new Date(`2026-06-${day}T09:00:10Z`));
			reopened.push({
				threads: (await threads(created.id)).map((t) => ({
					id: t.id,
					status: t.status,
					error: t.error,
					endReason: t.endReason,
					completedAt: t.completedAt,
					cutTurnId: t.cutTurnId,
					cutCause: t.cutCause,
					cutLogin: t.cutLogin,
				})),
				jobs: (await prisma.job.findMany()).map((j) => ({
					threadId: j.threadId,
					kind: j.kind,
					status: j.status,
					priority: j.priority,
					attempts: j.attempts,
					claimedBy: j.claimedBy,
					claimedAt: j.claimedAt,
					heartbeatAt: j.heartbeatAt,
					finishedAt: j.finishedAt,
					lastError: j.lastError,
					payloadThread: JSON.parse(j.payload).threadId,
					chat: JSON.parse(j.payload).chat,
				})),
			});
		}

		const expected = {
			threads: [{ id, status: "pending", error: null, endReason: null, completedAt: null, cutTurnId: null, cutCause: null, cutLogin: null }],
			jobs: [
				{
					threadId: id,
					kind: "scheduled",
					status: "pending",
					priority: 5,
					attempts: 0,
					claimedBy: null,
					claimedAt: null,
					heartbeatAt: null,
					finishedAt: null,
					lastError: null,
					payloadThread: id,
					chat: { text: "Look at the last 12 hours." },
				},
			],
		};
		expect(reopened).toEqual([expected, expected]);
		expect((await ticks(created.id)).map((t) => [t.outcome, t.threadId])).toEqual([
			["started", id],
			["started", id],
			["started", id],
		]);
		expect(started).toEqual([id, id, id]);
	});

	it("starts a new thread with the new values when the schedule was edited since its message went unsent", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		const [first] = await threads(created.id);
		const id = first?.id as string;
		await failUnsent(id);
		const edited = await s.update(created.id, created.revision, input({ brief: "Look at the last hour." }), "host", new Date("2026-06-02T10:00:00Z"));

		await s.evaluate(new Date("2026-06-03T09:00:10Z"));

		const all = await threads(created.id);
		const second = all[1]?.id as string;
		expect(all.map((t) => [t.id, t.status, t.scheduleRevision])).toEqual([
			[id, "failed", created.revision],
			[second, "pending", edited.revision],
		]);
		expect((await ticks(created.id)).map((t) => [t.outcome, t.threadId])).toEqual([
			["started", id],
			["started", second],
		]);
		const job = await prisma.job.findUniqueOrThrow({ where: { threadId: second } });
		expect(JSON.parse(job.payload).chat).toEqual({ text: "Look at the last hour." });
	});

	it.each([
		["was delivered", { delivered: true }],
		["is a follow-up that was not delivered", { delivered: false, followUp: true }],
		["came through the queue and was not delivered", { delivered: false, messageId: "m-1" }],
	])("skips a due time when a person's message in the unsent thread %s", async (_how, mark) => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		const [first] = await threads(created.id);
		const id = first?.id as string;
		await failUnsent(id);
		await said(id, { kind: "operator_message", text: "Also check the pool.", mode: "queue", ...mark });

		await s.evaluate(new Date("2026-06-03T09:00:10Z"));

		expect((await ticks(created.id)).map((t) => [t.outcome, t.threadId])).toEqual([
			["started", id],
			["skipped_overlap", null],
		]);
		expect((await threads(created.id)).map((t) => [t.id, t.status])).toEqual([[id, "failed"]]);
		expect((await prisma.job.findUniqueOrThrow({ where: { threadId: id } })).status).toBe("failed");
	});

	it.each(["pending", "running"])(
		"waits while the thread reads failed and its job is still %s, and refuses run now",
		async (jobStatus) => {
			const s = scheduler();
			const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
			await s.evaluate(new Date("2026-06-02T09:00:10Z"));
			const [first] = await threads(created.id);
			const id = first?.id as string;
			await failUnsent(id);
			await prisma.job.update({ where: { threadId: id }, data: { status: jobStatus } });
			const before = await prisma.job.findMany();
			const logged = vi.spyOn(Logger.prototype, "error");

			try {
				await expect(s.evaluate(new Date("2026-06-03T09:00:10Z"))).resolves.toBeUndefined();
				expect(logged.mock.calls).toEqual([]);
			} finally {
				logged.mockRestore();
			}
			await expect(s.runNow(created.id, "host", new Date("2026-06-03T10:00:00Z"))).rejects.toMatchObject({
				code: "CONFLICT",
				message: "A run of this schedule is still going.",
			});

			expect((await ticks(created.id)).map((t) => [t.outcome, t.threadId])).toEqual([
				["started", id],
				["skipped_overlap", null],
			]);
			expect((await threads(created.id)).map((t) => [t.id, t.status])).toEqual([[id, "failed"]]);
			expect(await prisma.job.findMany()).toEqual(before);
			expect(started).toEqual([id]);
		},
	);

	it("runs now in a new thread though the last one's message went unsent", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		const [first] = await threads(created.id);
		const id = first?.id as string;
		await failUnsent(id);

		const tick = await s.runNow(created.id, "host", new Date("2026-06-02T10:00:00Z"));

		const all = await threads(created.id);
		const second = all[1]?.id as string;
		expect([tick.outcome, tick.run?.id]).toEqual(["run_now", second]);
		expect(all.map((t) => [t.id, t.status])).toEqual([
			[id, "failed"],
			[second, "pending"],
		]);
	});

	it("closing waits for the evaluation in flight, so none of it meets a closed database", async () => {
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const s = new SchedulesService(
			prisma,
			{ startAdmitted: () => {} } as never,
			{ ensureReady: ready } as never,
			lifecycle as never,
			{ process: () => held } as never,
		);
		const order: string[] = [];
		const evaluated = s.kick().then(() => order.push("evaluated"));
		const closed = Promise.resolve(s.onModuleDestroy()).then(() => order.push("closed"));
		await new Promise((r) => setTimeout(r, 20));
		release();
		await Promise.all([evaluated, closed]);
		expect(order).toEqual(["evaluated", "closed"]);
	});

	it("loses nothing and doubles nothing when it crashes while admitting a run", async () => {
		const created = await scheduler().create(input(), "host", new Date("2026-06-04T08:00:00Z"));
		const crash = vi.spyOn(PrismaJobStore.prototype, "enqueue").mockRejectedValueOnce(new Error("killed"));
		await scheduler().evaluate(new Date("2026-06-04T09:00:05Z"));
		crash.mockRestore();
		expect(await ticks(created.id)).toEqual([]);
		expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);

		// PrismaLens starts again: a fresh scheduler admits the slot exactly once.
		await scheduler().evaluate(new Date("2026-06-04T09:00:40Z"));
		await scheduler().evaluate(new Date("2026-06-04T09:01:10Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started"]);
		expect(await prisma.job.count({ where: { kind: "scheduled" } })).toBe(1);
	});

	it("never fires a decided slot again after a restart cuts its run off", async () => {
		const created = await scheduler().create(input(), "host", new Date("2026-06-05T08:00:00Z"));
		await scheduler().evaluate(new Date("2026-06-05T09:00:05Z"));
		const store = new PrismaJobStore(prisma.job as never);
		await prisma.job.updateMany({ data: { status: "running", claimedBy: "old-process" } });
		const failed = await store.failRunning("API restarted while the run was in flight");
		await prisma.thread.updateMany({ where: { id: { in: failed } }, data: { status: "failed" } });
		const [cut] = await threads(created.id);
		await promptOut(cut?.id as string);

		await scheduler().evaluate(new Date("2026-06-05T09:01:00Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started"]);

		await scheduler().evaluate(new Date("2026-06-06T09:00:05Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", "skipped_overlap"]);
	});

	/** A schedule for one time, an hour from now: a past one is refused against the real clock. */
	const onceSoon = async () => {
		const at = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 3_600_000);
		const created = await scheduler().create(
			input({ recurrence: { type: "once", at: at.toISOString() } }),
			"host",
		);
		return { at, created, after: (ms: number) => new Date(at.getTime() + ms) };
	};

	it("runs a one-time schedule once and never again, also after a restart", async () => {
		const { at, created, after } = await onceSoon();
		expect([created.description, created.shape, created.nextRunAt]).toEqual(["Once", "once", at.toISOString()]);
		const s = scheduler();

		await s.evaluate(after(5_000));

		expect((await ticks(created.id)).map((t) => [t.outcome, t.scheduledFor])).toEqual([["started", at]]);
		expect(await nextRunAt(created.id)).toBeNull();
		await setThreads(created.id, { status: "completed" });
		await s.evaluate(after(3_600_000));
		// PrismaLens starts again, with a fresh scheduler.
		await scheduler().evaluate(after(86_400_000));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started"]);
		expect(await prisma.job.count({ where: { kind: "scheduled" } })).toBe(1);
		expect((await threads(created.id)).length).toBe(1);
		expect(await nextRunAt(created.id)).toBeNull();
	});

	it("records a one-time schedule missed past its window, and leaves it no next time", async () => {
		const { at, created, after } = await onceSoon();

		await scheduler().evaluate(after(7 * 3_600_000));

		expect((await ticks(created.id)).map((t) => [t.outcome, t.scheduledFor])).toEqual([["missed_late", at]]);
		expect(await nextRunAt(created.id)).toBeNull();
		expect(await threads(created.id)).toEqual([]);
	});

	it("refuses a one-time schedule for a time that has passed", async () => {
		const at = new Date(Date.now() - 60_000).toISOString();
		await expect(scheduler().create(input({ recurrence: { type: "once", at } }), "host")).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "That time has passed. Pick a later one.",
		});
		expect(await prisma.schedule.findMany()).toEqual([]);
	});

	it("moves a run in the spring gap to the first valid time, and runs a repeated hour once", async () => {
		const s = scheduler();
		const spring = await s.create(
			input({ recurrence: { type: "cron", expr: "30 2 * * *", timezone: "America/New_York" } }),
			"host",
			new Date("2026-03-07T12:00:00Z"),
		);
		await s.evaluate(new Date("2026-03-08T07:00:20Z"));
		expect((await ticks(spring.id)).map((t) => t.scheduledFor.toISOString())).toEqual(["2026-03-08T07:00:00.000Z"]);

		const fall = await s.create(
			input({ recurrence: { type: "cron", expr: "30 1 * * *", timezone: "America/New_York" } }),
			"host",
			new Date("2026-10-31T12:00:00Z"),
		);
		for (const at of ["2026-11-01T05:30:20Z", "2026-11-01T06:30:20Z", "2026-11-01T07:00:00Z"]) {
			await prisma.thread.updateMany({ where: { scheduleId: fall.id }, data: { status: "completed" } });
			await s.evaluate(new Date(at));
		}
		expect((await ticks(fall.id)).map((t) => t.scheduledFor.toISOString())).toEqual(["2026-11-01T05:30:00.000Z"]);
	});

	it("makes the thread and its first message though the agent is not ready, on a tick and on run now", async () => {
		ready.mockResolvedValue({ ready: false, reason: "Claude Code: sign-in needed" } as never);
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-07-01T08:00:00Z"));
		await s.evaluate(new Date("2026-07-01T09:00:05Z"));
		await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "failed" } });
		await prisma.job.updateMany({ data: { status: "failed" } });
		await s.runNow(created.id, "host", new Date("2026-07-01T09:10:00Z"));

		expect((await ticks(created.id)).map((t) => [t.outcome, t.reason])).toEqual([
			["started", null],
			["run_now", null],
		]);
		const jobs = await prisma.job.findMany();
		expect(jobs.map((j) => JSON.parse(j.payload).chat)).toEqual([
			{ text: "Look at the last 12 hours." },
			{ text: "Look at the last 12 hours." },
		]);
	});

	const CURSOR_TERMS = "Cursor's terms don't allow automated use. Grok Build does.";

	it("refuses to create a schedule on Cursor, whose terms don't allow automated use", async () => {
		const s = scheduler();
		await expect(
			s.create(input({ harness: "cursor" }), "host", new Date("2026-07-02T08:00:00Z")),
		).rejects.toMatchObject({ code: "BAD_REQUEST", message: CURSOR_TERMS });
		expect(await prisma.schedule.count()).toBe(0);
	});

	it("skips a tick and refuses run now for a saved Cursor schedule, with the terms reason", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-07-02T08:00:00Z"));
		await prisma.schedule.update({ where: { id: created.id }, data: { harness: "cursor" } });
		await s.evaluate(new Date("2026-07-02T09:00:05Z"));
		expect((await ticks(created.id)).map((t) => [t.outcome, t.reason])).toEqual([
			["skipped_agent_not_ready", CURSOR_TERMS],
		]);
		await expect(
			s.runNow(created.id, "host", new Date("2026-07-02T09:10:00Z")),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: CURSOR_TERMS });
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_agent_not_ready"]);
		expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);
	});

	it("records a miss past the catch-up window, and starts the next time though the agent is not ready", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-07T08:00:00Z"));
		gaps.push({ kind: "off", from: new Date("2026-06-07T08:30:00Z"), to: new Date("2026-06-07T16:00:00Z") });
		await s.evaluate(new Date("2026-06-07T16:00:00Z"));
		ready.mockResolvedValue({ ready: false, reason: "Claude Code: sign-in needed" } as never);
		await s.evaluate(new Date("2026-06-08T09:00:05Z"));
		expect((await ticks(created.id)).map((t) => [t.outcome, t.reason])).toEqual([
			["missed_off", "off"],
			["started", null],
		]);
	});

	it("lets an edit that lands first win, and refuses a stale one", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-09T08:00:00Z"));
		await s.update(created.id, created.revision, input({ name: "Renamed" }), "host", new Date("2026-06-09T08:30:00Z"));
		await expect(s.update(created.id, created.revision, input(), "host")).rejects.toMatchObject({ code: "CONFLICT" });
		const events = await prisma.scheduleEvent.findMany({ where: { scheduleId: created.id }, orderBy: { createdAt: "asc" } });
		expect(events.map((e) => e.action)).toEqual(["created", "edited"]);
	});

	it("skips and pauses when the project's code location changed under the schedule", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-10T08:00:00Z"));
		await prisma.repository.update({ where: { id: checkoutId }, data: { subPath: "apps/moved" } });
		await s.evaluate(new Date("2026-06-10T09:00:05Z"));
		await prisma.repository.update({ where: { id: checkoutId }, data: { subPath: null } });
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
		const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
		expect(row.enabled).toBe(false);
		expect(row.pausedReason).toBe("The project's code location changed since this schedule was saved. Save it again to confirm.");
	});

	it("leaves a run waiting for a free slot however long, under the Skip policy too", async () => {
		const s = scheduler();
		const created = await s.create(input({ missedPolicy: "skip" }), "host", new Date("2026-06-11T08:00:00Z"));
		await s.evaluate(new Date("2026-06-11T09:00:05Z"));
		await s.evaluate(new Date("2026-06-11T09:16:00Z"));
		await s.evaluate(new Date("2026-06-12T08:00:00Z"));
		const [tick] = await ticks(created.id);
		expect(tick?.outcome).toBe("started");
		const run = await prisma.thread.findUniqueOrThrow({ where: { id: tick?.threadId as string } });
		expect(run.status).toBe("pending");
		const claimed = await new PrismaJobStore(prisma.job as never).claim("o", 1, new Date("2030-01-01T00:00:00Z"));
		expect(claimed.map((j) => j.threadId)).toEqual([run.id]);
	});

	it("runs now twice in one second without a server error", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-26T08:00:00Z"));
		await s.runNow(created.id, "host", new Date("2026-06-26T08:30:00.100Z"));
		await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "completed" } });
		await s.runNow(created.id, "host", new Date("2026-06-26T08:30:00.700Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["run_now", "run_now"]);
		await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "completed" } });
		await expect(s.runNow(created.id, "host", new Date("2026-06-26T08:30:00.700Z"))).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});

	it("freezes the revision it was admitted at (adversary OBJ-019)", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-24T08:00:00Z"));
		const edited = await s.update(created.id, created.revision, input({ name: "Renamed" }), "host", new Date("2026-06-24T08:10:00Z"));
		await s.evaluate(new Date("2026-06-24T09:00:05Z"));
		const run = await prisma.thread.findFirstOrThrow({ where: { scheduleId: created.id } });
		const job = await prisma.job.findUniqueOrThrow({ where: { threadId: run.id } });
		expect(run.scheduleRevision).toBe(edited.revision);
		expect(JSON.parse(run.configSnapshot as string).revision).toBe(edited.revision);
		expect(JSON.parse(job.payload).scheduled.revision).toBe(edited.revision);
	});

	it("stays switched on after three failed runs in a row, and starts the next one", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-12T08:00:00Z"));
		for (const day of ["12", "13", "14"]) {
			await s.evaluate(new Date(`2026-06-${day}T09:00:05Z`));
			await setThreads(created.id, { status: "failed", settledAt: new Date(`2026-06-${day}T10:00:00Z`) });
		}
		await s.evaluate(new Date("2026-06-15T09:00:05Z"));
		expect((await threads(created.id)).length).toBe(4);
		expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			enabled: true,
			pausedReason: null,
		});
	});

	it("ticks read a finished run unseen when it was opened before finishing or never, and limit reads resetsAt with pending wake or null without", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-15T08:00:00Z"));

		// Run 1: finished, never visited (lastVisitedAt = null), pending limit wake
		const inv1 = await prisma.thread.create({
			data: {
				scheduleId: created.id,
				status: "completed",
				title: "Run 1",
				triggerType: "scheduled",
				createdAt: new Date("2026-06-15T09:00:00Z"),
				startedAt: new Date("2026-06-15T09:01:00Z"),
				completedAt: new Date("2026-06-15T09:05:00Z"),
				lastVisitedAt: null,
				limitResetsAt: new Date("2026-06-15T12:00:00.000Z"),
			},
		});
		await prisma.threadWake.create({
			data: {
				threadId: inv1.id,
				kind: "limit",
				state: "pending",
				at: new Date("2026-06-15T12:00:00.000Z"),
				reason: "Usage limit reached",
			},
		});
		await prisma.scheduleTick.create({
			data: {
				scheduleId: created.id,
				scheduledFor: new Date("2026-06-15T09:00:00Z"),
				decidedAt: new Date("2026-06-15T09:00:05Z"),
				outcome: "started",
				reason: null,
				threadId: inv1.id,
				revision: created.revision,
			},
		});

		// Run 2: finished, opened before it finished (lastVisitedAt < completedAt), no limit wake
		const inv2 = await prisma.thread.create({
			data: {
				scheduleId: created.id,
				status: "completed",
				title: "Run 2",
				triggerType: "scheduled",
				createdAt: new Date("2026-06-16T09:00:00Z"),
				startedAt: new Date("2026-06-16T09:01:00Z"),
				completedAt: new Date("2026-06-16T09:05:00Z"),
				lastVisitedAt: new Date("2026-06-16T09:02:00Z"),
			},
		});
		await prisma.scheduleTick.create({
			data: {
				scheduleId: created.id,
				scheduledFor: new Date("2026-06-16T09:00:00Z"),
				decidedAt: new Date("2026-06-16T09:00:05Z"),
				outcome: "started",
				reason: null,
				threadId: inv2.id,
				revision: created.revision,
			},
		});

		// Run 3: finished, opened after it finished (lastVisitedAt >= completedAt), no limit wake
		const inv3 = await prisma.thread.create({
			data: {
				scheduleId: created.id,
				status: "completed",
				title: "Run 3",
				triggerType: "scheduled",
				createdAt: new Date("2026-06-17T09:00:00Z"),
				startedAt: new Date("2026-06-17T09:01:00Z"),
				completedAt: new Date("2026-06-17T09:05:00Z"),
				lastVisitedAt: new Date("2026-06-17T09:10:00Z"),
			},
		});
		await prisma.scheduleTick.create({
			data: {
				scheduleId: created.id,
				scheduledFor: new Date("2026-06-17T09:00:00Z"),
				decidedAt: new Date("2026-06-17T09:00:05Z"),
				outcome: "started",
				reason: null,
				threadId: inv3.id,
				revision: created.revision,
			},
		});

		const { ticks: tickList } = await s.get(created.id, undefined, 10);

		expect(tickList).toHaveLength(3);
		expect(tickList[0]?.run?.id).toBe(inv3.id);
		expect(tickList[0]?.run?.unseen).toBe(false);
		expect(tickList[0]?.run?.limit).toBeNull();

		expect(tickList[1]?.run?.id).toBe(inv2.id);
		expect(tickList[1]?.run?.unseen).toBe(true);
		expect(tickList[1]?.run?.limit).toBeNull();

		expect(tickList[2]?.run?.id).toBe(inv1.id);
		expect(tickList[2]?.run?.unseen).toBe(true);
		expect(tickList[2]?.run?.limit).toEqual({ resetsAt: "2026-06-15T12:00:00.000Z" });
	});

	describe("a project of several repositories", () => {
		/** A plain folder project on disk whose members are these folders. */
		async function grouped(names: string[]) {
			const top = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-grouped-")));
			const repo = await prisma.repository.create({
				data: { fullName: `plat-${randomUUID()}`, sourceKind: "folder", plain: true, url: top },
			});
			const add = async (name: string, position: number) => {
				const path = join(top, name);
				mkdirSync(path);
				return prisma.repository.update({
					where: { id: repo.id },
					data: { members: { create: { path, gitDir: join(path, ".git"), destination: name, position } } },
				});
			};
			for (const [i, name] of names.entries()) await add(name, i);
			const { members } = await prisma.repository.findUniqueOrThrow({
				where: { id: repo.id },
				include: { members: { orderBy: { position: "asc" } } },
			});
			return { top, id: repo.id, members, add };
		}
		const saved = async (scheduleId: string) =>
			(await prisma.scheduleRoot.findMany({ where: { scheduleId }, orderBy: { position: "asc" } })).map((r) => r.name);
		const jobRoots = async () =>
			(
				JSON.parse((await prisma.job.findFirstOrThrow()).payload) as {
					scheduled: { repos: { root: { name: string } }[] };
				}
			).scheduled.repos.map((r) => r.root.name);
		const made = (repositoryId: string) => scheduler().create(input({ repositoryId }) as never, null);

		it("saves its ScheduleRoots, and a repository discovered later changes nothing", async () => {
			const p = await grouped(["a", "b"]);
			try {
				const s = await made(p.id);
				expect(await saved(s.id)).toEqual(["a", "b"]);
				await p.add("c", 2);
				expect((await scheduler().runNow(s.id, null)).outcome).toBe("run_now");
				expect(await jobRoots()).toEqual(["a", "b"]);
				expect(await saved(s.id)).toEqual(["a", "b"]);
			} finally {
				rmSync(p.top, { recursive: true, force: true });
			}
		});

		it("a schedule paused for a moved repository resumes once that repository is located, and saves where it is now", async () => {
			const p = await grouped(["a", "b"]);
			try {
				const s = await made(p.id);
				const [, b] = p.members;
				const moved = join(p.top, "moved");
				renameSync(b?.path as string, moved);
				await scheduler().setEnabled(s.id, false, null);
				await expect(scheduler().setEnabled(s.id, true, null)).rejects.toMatchObject({ code: "BAD_REQUEST" });
				await prisma.repository.update({
					where: { id: p.id },
					data: {
						members: { update: { where: { id: b?.id }, data: { path: moved, gitDir: join(moved, ".git") } } },
					},
				});
				expect((await scheduler().setEnabled(s.id, true, null)).enabled).toBe(true);
				const now = await prisma.scheduleRoot.findMany({ where: { scheduleId: s.id }, orderBy: { position: "asc" } });
				expect(now.map((r) => r.path)).toEqual([p.members[0]?.path, moved]);
			} finally {
				rmSync(p.top, { recursive: true, force: true });
			}
		});

		it.each([
			["the project's own repository", ["", "nested"]],
			["another nested one", ["a", "b", "c"]],
		])("a schedule none of whose repositories is left never resumes on %s", async (_other, all) => {
			const p = await grouped(all.filter(Boolean));
			try {
				if (all.includes(""))
					await prisma.repository.update({
						where: { id: p.id },
						data: {
							plain: false,
							members: { create: { path: p.top, gitDir: join(p.top, ".git"), destination: "own", position: 9 } },
						},
					});
				const s = await made(p.id);
				const roots = await prisma.scheduleRoot.findMany({ where: { scheduleId: s.id }, orderBy: { position: "asc" } });
				expect(roots).toHaveLength(all.length);
				const keep = all.includes("") ? roots : roots.slice(0, 2);
				if (keep.length < roots.length)
					await prisma.scheduleRoot.deleteMany({ where: { scheduleId: s.id, position: { gte: keep.length } } });
				await prisma.repository.update({
					where: { id: p.id },
					data: {
						members: { updateMany: { where: { id: { in: keep.map((r) => r.memberId) } }, data: { ignored: true } } },
					},
				});
				await scheduler().setEnabled(s.id, false, null);
				await expect(scheduler().setEnabled(s.id, true, null)).rejects.toMatchObject({
					code: "BAD_REQUEST",
					message:
						"None of this schedule's repositories is in its project now. Use one again on the project's page, or start a thread with the ones you want and save a new schedule.",
				});
				expect(
					await prisma.scheduleRoot.findMany({ where: { scheduleId: s.id }, orderBy: { position: "asc" } }),
				).toEqual(keep);
				expect((await prisma.schedule.findUniqueOrThrow({ where: { id: s.id } })).enabled).toBe(false);
			} finally {
				rmSync(p.top, { recursive: true, force: true });
			}
		});

		it("a saved repository marked missing by a scan pauses the schedule before any run starts", async () => {
			const p = await grouped(["a", "b"]);
			try {
				const s = await made(p.id);
				const [, b] = p.members;
				rmSync(b?.path as string, { recursive: true, force: true });
				await prisma.repository.update({
					where: { id: p.id },
					data: { members: { update: { where: { id: b?.id }, data: { missingAt: new Date() } } } },
				});
				const at = new Date(Date.now() + 2 * 86_400_000);
				await prisma.schedule.update({ where: { id: s.id }, data: { nextRunAt: at } });
				await scheduler().evaluate(at);
				expect((await ticks(s.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
				expect((await prisma.schedule.findUniqueOrThrow({ where: { id: s.id } })).enabled).toBe(false);
				expect(await prisma.thread.count()).toBe(0);
				expect(started).toEqual([]);
			} finally {
				rmSync(p.top, { recursive: true, force: true });
			}
		});

		it.each([
			["a saved repository deleted from disk, no scan since", false],
			["the project's whole folder gone, its repositories marked missing", true],
		])("%s skips the due time and leaves the schedule on", async (_how, whole) => {
			const p = await grouped(["a", "b"]);
			try {
				const s = await made(p.id);
				const [, b] = p.members;
				rmSync(whole ? p.top : (b?.path as string), { recursive: true, force: true });
				if (whole)
					await prisma.repository.update({
						where: { id: p.id },
						data: { members: { updateMany: { where: {}, data: { missingAt: new Date() } } } },
					});
				const at = new Date(Date.now() + 2 * 86_400_000);
				await prisma.schedule.update({ where: { id: s.id }, data: { nextRunAt: at } });
				await scheduler().evaluate(at);
				expect((await ticks(s.id)).map((t) => t.outcome)).toEqual(["skipped_folder_missing"]);
				expect(await prisma.schedule.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({
					enabled: true,
					pausedReason: null,
				});
				expect(await prisma.thread.count()).toBe(0);
				expect(started).toEqual([]);
			} finally {
				rmSync(p.top, { recursive: true, force: true });
			}
		});
	});
});
