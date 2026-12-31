// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The scheduler over a temp SQLite database (#979): what the operator asked to see proven.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAsk } from "./allowed-asks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 815 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-schedules-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const folderRead = vi.hoisted(() => ({ busy: false }));
vi.mock("../../threads/dispatch/folder-lock.js", async (orig) => {
	const real = await orig<typeof import("../../threads/dispatch/folder-lock.js")>();
	return {
		...real,
		canonical: (...args: Parameters<typeof real.canonical>) => {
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
	const levelToKeep = vi.fn(async (): Promise<string | null> => "auto-edits");
	const started: string[] = [];

	function scheduler() {
		return new SchedulesService(
			prisma,
			{
				startAdmitted: (id: string) => started.push(id),
			} as never,
			{ ensureReady: ready, levelToKeep } as never,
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
		await prisma.thread.deleteMany();
		await prisma.schedule.deleteMany();
		gaps.length = 0;
		started.length = 0;
		lifecycle.observe.mockClear();
		ready.mockResolvedValue({ ready: true });
		levelToKeep.mockReset().mockResolvedValue("auto-edits");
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
					levelToKeep,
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

	describe("the level a save keeps", () => {
		const at = new Date("2026-07-11T08:00:00Z");
		const saved = async (id: string) => (await prisma.schedule.findUniqueOrThrow({ where: { id } })).accessLevel;

		it("an edit that names no level keeps the stored one while the login stays, and takes the new login's when it changes", async () => {
			const s = scheduler();
			const created = await s.create(input(), "host", at);
			expect(levelToKeep.mock.calls).toEqual([["claude-code", undefined]]);
			levelToKeep.mockResolvedValue("full-access");

			const renamed = await s.update(created.id, created.revision, input({ name: "Renamed" }), "host", at);
			expect([renamed.name, renamed.accessLevel]).toEqual(["Renamed", "auto-edits"]);
			const moved = await s.update(created.id, renamed.revision, input({ harness: "codex" }), "host", at);
			expect(moved.accessLevel).toBe("full-access");
			const chosen = await s.update(created.id, moved.revision, input({ harness: "codex", accessLevel: "supervised" }), "host", at);
			expect(chosen.accessLevel).toBe("supervised");
		});

		const unread = {
			code: "BAD_REQUEST",
			message: "Your default permissions can't be read. Pick a permission level for this schedule.",
		};

		it("refuses a new schedule that names no level while the default can't be read, and takes one that names it", async () => {
			levelToKeep.mockResolvedValue(null);
			const s = scheduler();
			await expect(s.create(input(), "host", at)).rejects.toMatchObject(unread);
			expect(await prisma.schedule.count()).toBe(0);

			const chosen = await s.create(input({ accessLevel: "supervised" }), "host", at);
			expect(await saved(chosen.id)).toBe("supervised");
		});

		it("keeps the stored level through an edit while the default can't be read, and refuses a new login without one", async () => {
			const s = scheduler();
			const created = await s.create(input({ accessLevel: "auto" }), "host", at);
			levelToKeep.mockResolvedValue(null);

			const renamed = await s.update(created.id, created.revision, input({ name: "Again" }), "host", at);
			expect([renamed.name, renamed.accessLevel]).toEqual(["Again", "auto"]);
			await expect(
				s.update(created.id, renamed.revision, input({ harness: "codex" }), "host", at),
			).rejects.toMatchObject(unread);
			const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
			expect([row.harness, row.accessLevel, row.revision]).toEqual(["claude-code", "auto", renamed.revision]);
		});
	});

	describe("built-in jobs (#1215)", () => {
		const builtInIds = async () => (await scheduler().list()).builtIns.map((b) => b.id);

		it("lists only the workspace sweep", async () => {
			expect(await builtInIds()).toEqual(["workspace-sweep"]);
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
			expect(row.pausedReason).toMatch(/^The project's code location changed/);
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

		it("refuses a Folder project on save, on resume and at its time", async () => {
			const folder = await project({ sourceKind: "folder", url: `/tmp/${randomUUID()}`, plain: true, subPath: null });
			const s = scheduler();
			await expect(s.create(input({ repositoryId: folder.id }), "host")).rejects.toMatchObject({ code: "BAD_REQUEST" });
			const repo = await project({ subPath: null });
			const created = await s.create(input({ repositoryId: repo.id }), "host", new Date("2026-07-07T08:00:00Z"));
			await prisma.repository.update({ where: { id: repo.id }, data: { plain: true } });
			await s.evaluate(new Date("2026-07-07T09:00:05Z"));
			expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["skipped_bindings_changed"]);
			expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(0);
			await expect(s.setEnabled(created.id, true, "host")).rejects.toMatchObject({ code: "BAD_REQUEST" });
			await expect(s.runNow(created.id, "host")).rejects.toMatchObject({ code: "CONFLICT" });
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
				expect(row.pausedReason).toMatch(/^The project's folder is not where it was saved/);
				await expect(s.setEnabled(created.id, true, "host")).rejects.toMatchObject({ code: "BAD_REQUEST" });
			} finally {
				rmSync(base, { recursive: true, force: true });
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
		expect(job.startBy).toEqual(new Date("2026-06-01T15:00:00Z"));
		const payload = JSON.parse(job.payload);
		// No level chosen: the save kept the person's default of that moment.
		expect(payload.accessLevel).toBe("auto-edits");
		expect(started).toEqual([tick?.threadId]);
		const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
		expect(row.nextRunAt).toEqual(new Date("2026-06-02T09:00:00Z"));
	});

	it("skips a tick while the last run is still going, and never runs two at once", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-02T08:00:00Z"));
		await s.evaluate(new Date("2026-06-02T09:00:10Z"));
		const [first] = await ticks(created.id);
		await prisma.job.updateMany({ data: { status: "running", claimedBy: "o" } });
		await prisma.thread.update({ where: { id: first?.threadId as string }, data: { status: "running" } });

		await s.evaluate(new Date("2026-06-03T09:00:10Z"));

		const all = await ticks(created.id);
		expect(all.map((t) => t.outcome)).toEqual(["started", "skipped_overlap"]);
		expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(1);
		await expect(s.runNow(created.id, "host", new Date("2026-06-03T10:00:00Z"))).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});

	it("closing waits for the evaluation in flight, so none of it meets a closed database", async () => {
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const s = new SchedulesService(
			prisma,
			{ startAdmitted: () => {} } as never,
			{ ensureReady: ready, levelToKeep } as never,
			lifecycle as never,
			{ process: () => held } as never,
		);
		const order: string[] = [];
		await startService(s);
		const evaluated = s.kick().then(() => order.push("evaluated"));
		const closed = stopService(s).then(() => order.push("closed"));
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

		await scheduler().evaluate(new Date("2026-06-05T09:01:00Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started"]);

		await scheduler().evaluate(new Date("2026-06-06T09:00:05Z"));
		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual(["started", "started"]);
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

	it("checks readiness for the schedule's own model, on a tick and on run now", async () => {
		// Ready only for the schedule's model, not for the agent's global model.
		ready.mockImplementation((async (_id: string, model?: string | null) =>
			model === "google/gemini-4-neon"
				? { ready: true }
				: { ready: false, reason: "not ready for the global model" }) as never);
		const s = scheduler();
		const created = await s.create(
			input({ model: "google/gemini-4-neon" }),
			"host",
			new Date("2026-06-30T08:00:00Z"),
		);
		await s.evaluate(new Date("2026-06-30T09:00:05Z"));
		await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "completed" } });
		await s.runNow(created.id, "host", new Date("2026-06-30T09:10:00Z"));

		expect((await ticks(created.id)).map((t) => t.outcome)).toEqual([
			"started",
			"run_now",
		]);
		expect((ready.mock.calls as unknown as [string, string | null][]).map((c) => c[1])).toEqual([
			"google/gemini-4-neon",
			"google/gemini-4-neon",
		]);
	});

	it("refuses a tick and run now whose own model is not ready while the global model is", async () => {
		ready.mockImplementation((async (_id: string, model?: string | null) =>
			model === "google/gemini-4-neon"
				? { ready: false, reason: "not ready for the schedule's model" }
				: { ready: true }) as never);
		const s = scheduler();
		const created = await s.create(
			input({ model: "google/gemini-4-neon" }),
			"host",
			new Date("2026-07-01T08:00:00Z"),
		);
		await s.evaluate(new Date("2026-07-01T09:00:05Z"));
		await expect(
			s.runNow(created.id, "host", new Date("2026-07-01T09:10:00Z")),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: "not ready for the schedule's model",
		});

		expect((await ticks(created.id)).map((t) => [t.outcome, t.reason])).toEqual([
			["skipped_agent_not_ready", "not ready for the schedule's model"],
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

	it("records a miss past the catch-up window, and skips an agent that cannot run", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-07T08:00:00Z"));
		gaps.push({ kind: "off", from: new Date("2026-06-07T08:30:00Z"), to: new Date("2026-06-07T16:00:00Z") });
		await s.evaluate(new Date("2026-06-07T16:00:00Z"));
		ready.mockResolvedValue({ ready: false, reason: "Claude Code: sign-in needed" } as never);
		await s.evaluate(new Date("2026-06-08T09:00:05Z"));
		expect((await ticks(created.id)).map((t) => [t.outcome, t.reason])).toEqual([
			["missed_off", "off"],
			["skipped_agent_not_ready", "Claude Code: sign-in needed"],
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
		expect(row.pausedReason).toMatch(/project's code location changed/);
	});

	it("expires a run no slot took before its deadline, as host-busy", async () => {
		const s = scheduler();
		const created = await s.create(input({ missedPolicy: "skip" }), "host", new Date("2026-06-11T08:00:00Z"));
		await s.evaluate(new Date("2026-06-11T09:00:05Z"));
		await s.evaluate(new Date("2026-06-11T09:16:00Z"));
		const [tick] = await ticks(created.id);
		expect(tick?.outcome).toBe("expired_host_busy");
		const run = await prisma.thread.findUniqueOrThrow({ where: { id: tick?.threadId as string } });
		expect(run.status).toBe("cancelled");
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

	it("pauses on three failures before admitting the next due slot (adversary OBJ-015)", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-20T08:00:00Z"));
		for (const day of ["20", "21", "22"]) {
			await s.evaluate(new Date(`2026-06-${day}T09:00:05Z`));
			await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "failed" } });
		}
		await s.evaluate(new Date("2026-06-23T09:00:05Z"));
		expect(await prisma.thread.count({ where: { scheduleId: created.id } })).toBe(3);
		const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
		expect(row.enabled).toBe(false);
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

	it("pauses after three failed runs in a row at the current revision", async () => {
		const s = scheduler();
		const created = await s.create(input(), "host", new Date("2026-06-12T08:00:00Z"));
		for (const day of ["12", "13", "14"]) {
			await s.evaluate(new Date(`2026-06-${day}T09:00:05Z`));
			await prisma.thread.updateMany({ where: { scheduleId: created.id }, data: { status: "failed" } });
		}
		await s.evaluate(new Date("2026-06-14T09:30:00Z"));
		const row = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
		expect(row).toMatchObject({ enabled: false, pausedReason: "Paused after three failed runs in a row." });
	});

	it("unreadRuns counts finished run threads opened before finishing or never, ticks read unseen accordingly, and limit reads resetsAt with pending wake or null without", async () => {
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

		const { schedule, ticks: tickList } = await s.get(created.id, undefined, 10);
		expect(schedule.unreadRuns).toBe(2);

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

		it.each([
			["marked missing by a scan", true],
			["deleted from disk, no scan since", false],
		])("a saved repository %s pauses the schedule before any run starts", async (_how, scanned) => {
			const p = await grouped(["a", "b"]);
			try {
				const s = await made(p.id);
				const [, b] = p.members;
				rmSync(b?.path as string, { recursive: true, force: true });
				if (scanned)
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
	});
});
