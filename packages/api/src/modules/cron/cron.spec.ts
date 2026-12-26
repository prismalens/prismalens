// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { CronService } from "./cron.service.js";

interface MemCronJob {
	id: string;
	investigationId: string;
	name: string;
	schedule: string;
	prompt: string;
	recurring: boolean;
	nextAt: Date | null;
	expiresAt: Date | null;
	pausedAt?: Date | null;
	pendingSince: Date | null;
	lastFiredAt: Date | null;
	skipped: number;
	createdAt: Date;
}

interface MemWake {
	id: string;
	investigationId: string;
	kind: string;
	at: Date;
	reason: string;
	payload: Record<string, unknown>;
	state: "pending" | "done" | "cancelled";
	doneAt?: Date;
}

function harness(now: Date = new Date("2026-11-11T12:00:00.000Z")) {
	let idSeq = 1;
	const jobs = new Map<string, MemCronJob>();
	const wakes: MemWake[] = [];
	const threads = new Map<string, { id: string; createdAt: Date; settledAt: Date | null; lastActivityAt: Date | null; updatedAt: Date; lastPersonMessageAt: Date | null }>();
	const events: Array<{ investigationId: string; seq: number; event: string }> = [];
	const settings = { value: null as string | null };

	const THREAD = "thread-1";
	threads.set(THREAD, {
		id: THREAD,
		createdAt: new Date(now.getTime() - 24 * 60 * 60_000),
		settledAt: null,
		lastActivityAt: null,
		updatedAt: now,
		lastPersonMessageAt: null,
	});

	const prisma = {
		investigation: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
				const t = threads.get(where.id);
				return t
					? { id: t.id, createdAt: t.createdAt, lastPersonMessageAt: t.lastPersonMessageAt }
					: null;
			}),
			updateMany: vi.fn(async ({ where, data }: { where: { id: string; lastPersonMessageAt?: null }; data: { lastPersonMessageAt?: Date } }) => {
				const t = threads.get(where.id);
				if (!t) return { count: 0 };
				if (where.lastPersonMessageAt === null && t.lastPersonMessageAt !== null) return { count: 0 };
				if (data.lastPersonMessageAt) t.lastPersonMessageAt = data.lastPersonMessageAt;
				return { count: 1 };
			}),
		},
		investigationEvent: {
			findMany: vi.fn(async ({ where }: { where: { investigationId: string } }) =>
				events.filter((e) => e.investigationId === where.investigationId),
			),
		},
		threadWake: {
			findMany: vi.fn(async ({ where }: { where: { investigationId: string } }) =>
				wakes.filter((w) => w.investigationId === where.investigationId).map((w) => ({ id: w.id })),
			),
			updateMany: vi.fn(async ({ where, data }: { where: { id?: string; state?: string }; data: { state?: "pending" | "done" | "cancelled"; doneAt?: Date } }) => {
				let count = 0;
				for (const w of wakes) {
					if (where.id && w.id !== where.id) continue;
					if (where.state && w.state !== where.state) continue;
					if (data.state) w.state = data.state;
					if (data.doneAt) w.doneAt = data.doneAt;
					count++;
				}
				return { count };
			}),
		},
		cronJob: {
			count: vi.fn(async ({ where }: { where: { investigationId: string } }) =>
				[...jobs.values()].filter((j) => j.investigationId === where.investigationId).length,
			),
			create: vi.fn(async ({ data }: { data: Omit<MemCronJob, "id" | "pendingSince" | "lastFiredAt" | "skipped" | "createdAt"> }) => {
				const row: MemCronJob = {
					id: `job-${idSeq++}`,
					pendingSince: null,
					lastFiredAt: null,
					skipped: 0,
					createdAt: now,
					...data,
				};
				jobs.set(row.id, row);
				return { ...row };
			}),
			findMany: vi.fn(async (args?: { where?: Record<string, unknown>; orderBy?: Record<string, unknown> | Record<string, unknown>[] }) => {
				let list = [...jobs.values()];
				const where = args?.where;
				if (where) {
					if (where.investigationId) list = list.filter((j) => j.investigationId === where.investigationId);
					if (where.nextAt && typeof where.nextAt === "object" && "lte" in where.nextAt) {
						const lte = where.nextAt.lte as Date;
						list = list.filter((j) => j.nextAt !== null && j.nextAt <= lte);
					}
					if (where.pendingSince && typeof where.pendingSince === "object" && "not" in where.pendingSince) {
						list = list.filter((j) => j.pendingSince !== null);
					}
					if (where.OR && Array.isArray(where.OR)) {
						list = list.filter((j) => j.pendingSince !== null || j.nextAt === null);
					}
				}
				const order = args?.orderBy ? [args.orderBy].flat() : [];
				list.sort((a, b) => {
					for (const by of order) {
						for (const [key, dir] of Object.entries(by)) {
							const value = (j: MemCronJob) => {
								const v = j[key as keyof MemCronJob];
								return v instanceof Date ? v.getTime() : (v ?? 0);
							};
							const x = value(a);
							const y = value(b);
							if (x !== y) return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
						}
					}
					return 0;
				});
				return list.map((j) => ({
					...j,
					investigation: {
						settledAt: threads.get(j.investigationId)?.settledAt ?? null,
						lastActivityAt: threads.get(j.investigationId)?.lastActivityAt ?? null,
						updatedAt: threads.get(j.investigationId)?.updatedAt ?? now,
						status: "completed",
					},
				}));
			}),
			updateMany: vi.fn(async ({ where, data }: { where: { id: string; nextAt?: Date | null; pendingSince?: Date | null }; data: Record<string, unknown> }) => {
				const j = jobs.get(where.id);
				if (!j) return { count: 0 };
				if ("nextAt" in where && where.nextAt !== undefined) {
					const matchTime = where.nextAt?.getTime() ?? null;
					const curTime = j.nextAt?.getTime() ?? null;
					if (matchTime !== curTime) return { count: 0 };
				}
				if ("pendingSince" in where && where.pendingSince !== undefined) {
					const matchTime = where.pendingSince?.getTime() ?? null;
					const curTime = j.pendingSince?.getTime() ?? null;
					if (matchTime !== curTime) return { count: 0 };
				}
				if ("nextAt" in data) j.nextAt = data.nextAt as Date | null;
				if ("pausedAt" in data) j.pausedAt = data.pausedAt as Date | null;
				if ("pendingSince" in data) j.pendingSince = data.pendingSince as Date | null;
				if ("lastFiredAt" in data) j.lastFiredAt = data.lastFiredAt as Date | null;
				if (data.skipped && typeof data.skipped === "object" && "increment" in data.skipped) {
					j.skipped += (data.skipped as { increment: number }).increment;
				}
				return { count: 1 };
			}),
			deleteMany: vi.fn(async ({ where }: { where: { id?: string; investigationId?: string; nextAt?: null; pendingSince?: null } }) => {
				let count = 0;
				for (const [id, j] of [...jobs.entries()]) {
					if (where.id && j.id !== where.id) continue;
					if (where.investigationId && j.investigationId !== where.investigationId) continue;
					if ("nextAt" in where && where.nextAt === null && j.nextAt !== null) continue;
					if ("pendingSince" in where && where.pendingSince === null && j.pendingSince !== null) continue;
					jobs.delete(id);
					count++;
				}
				return { count };
			}),
		},
		// The records are asserted on the real database (scheduled-jobs-fires.int.spec.ts).
		cronFire: {
			findMany: vi.fn(async () => []),
			updateMany: vi.fn(async () => ({ count: 0 })),
			upsert: vi.fn(async ({ create }: { create: unknown }) => create),
		},
		setting: {
			findUnique: vi.fn(async () => (settings.value === null ? null : { value: settings.value })),
		},
		$transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
	};

	let wakeSeq = 1;
	const wakesService = {
		latest: vi.fn(async (threadId: string, kind: string) => {
			const w = [...wakes].reverse().find((x) => x.investigationId === threadId && x.kind === kind);
			return w ? { ...w, payload: { ...w.payload } } : null;
		}),
		schedule: vi.fn(async (threadId: string, kind: string, at: Date, reason: string, payload: Record<string, unknown>) => {
			for (const w of wakes) {
				if (w.investigationId === threadId && w.kind === kind && w.state === "pending") {
					w.state = "cancelled";
				}
			}
			const row: MemWake = {
				id: `wake-${wakeSeq++}`,
				investigationId: threadId,
				kind,
				at,
				reason,
				payload: { ...payload },
				state: "pending",
			};
			wakes.push(row);
			return row.id;
		}),
	};

	const svc = new CronService(prisma as never, wakesService as never);
	return { svc, jobs, wakes, threads, events, THREAD, prisma, wakesService, now, settings };
}

describe("CronService (#1024 surface F)", () => {
	it("refuses a schedule under 5 minutes and accepts one 30 minutes apart", async () => {
		const h = harness();
		const tight = await h.svc.create(h.THREAD, {
			schedule: "*/4 * * * *",
			prompt: "Check deployment status",
			recurring: true,
		}, h.now);
		expect(tight).toEqual({
			error: "Times must be at least 5 minutes apart.",
			code: "invalid_input",
			next: "Pass five cron fields in the host's time zone, at least 5 minutes apart.",
		});
		const halfHour = await h.svc.create(h.THREAD, {
			schedule: "*/30 * * * *",
			prompt: "Check deployment status",
			recurring: true,
		}, h.now);
		expect(halfHour).toMatchObject({ name: "Check deployment status" });
		expect("id" in halfHour && halfHour.id).toBe("job-1");
	});

	it("refuses job 51 with limit_reached, and a recurring job expires 30 days after it is created", async () => {
		const h = harness();
		expect(await h.svc.limits()).toEqual({ jobs: 50, minGapMinutes: 5, expiresDays: 30 });
		// 49 rows already stored: computing 50 schedules would overrun the small tier's second.
		for (let i = 1; i <= 49; i++)
			await h.prisma.cronJob.create({
				data: {
					investigationId: h.THREAD,
					name: `Task ${i}`,
					schedule: "0 4 * * *",
					prompt: `Task ${i}`,
					recurring: true,
					nextAt: h.now,
					expiresAt: null,
				},
			});
		const fiftieth = await h.svc.create(h.THREAD, {
			schedule: "0 4 * * *",
			prompt: "Task 50",
			recurring: true,
		}, h.now);
		if (!("id" in fiftieth)) throw new Error(`job 50 was refused: ${fiftieth.error}`);
		expect(h.jobs.get(fiftieth.id)?.expiresAt?.toISOString()).toBe(
			new Date(h.now.getTime() + 30 * 24 * 60 * 60_000).toISOString(),
		);
		const fiftyFirst = await h.svc.create(h.THREAD, {
			schedule: "0 10 * * *",
			prompt: "Task 51",
			recurring: true,
		}, h.now);
		expect(fiftyFirst).toEqual({
			error: "This thread already has 50 schedules, its limit.",
			code: "limit_reached",
			next: "Delete one with `pl_cron_delete`.",
		});
		expect(h.jobs.size).toBe(50);
	});

	it("applies changed cron settings on the next create", async () => {
		const h = harness();
		const make = (schedule: string, prompt: string, recurring = true) =>
			h.svc.create(h.THREAD, { schedule, prompt, recurring }, h.now);
		const lived = (id: string) => h.jobs.get(id)?.expiresAt?.toISOString();
		const after = (days: number) => new Date(h.now.getTime() + days * 24 * 60 * 60_000).toISOString();
		const before = await make("*/5 * * * *", "Defaults");
		if (!("id" in before)) throw new Error(`the first job was refused: ${before.error}`);
		expect(lived(before.id)).toBe(after(30));

		h.settings.value = JSON.stringify({
			settleAfterDays: 7,
			cron: { jobs: 3, minGapMinutes: 10, expiresDays: 2 },
		});

		expect(await make("*/5 * * * *", "Too close")).toEqual({
			error: "Times must be at least 10 minutes apart.",
			code: "invalid_input",
			next: "Pass five cron fields in the host's time zone, at least 10 minutes apart.",
		});
		const kept = await make("0 4 * * *", "Kept");
		if (!("id" in kept)) throw new Error(`the second job was refused: ${kept.error}`);
		expect(lived(kept.id)).toBe(after(2));
		expect(await make("0 5 * * *", "Third", false)).toMatchObject({ name: "Third" });
		expect(await make("0 6 * * *", "Fourth")).toEqual({
			error: "This thread already has 3 schedules, its limit.",
			code: "limit_reached",
			next: "Delete one with `pl_cron_delete`.",
		});
	});

	it("refuses with disabled when last non-wake operator_message is 8 days old", async () => {
		const t0 = new Date("2026-11-11T12:00:00.000Z");
		const h = harness(t0);
		const thread = h.threads.get(h.THREAD)!;
		thread.createdAt = new Date(t0.getTime() - 10 * 24 * 60 * 60_000);
		h.events.push({
			investigationId: h.THREAD,
			seq: 1,
			event: JSON.stringify({
				kind: "operator_message",
				ts: new Date(t0.getTime() - 8 * 24 * 60 * 60_000).toISOString(),
			}),
		});

		const res = await h.svc.create(
			h.THREAD,
			{ schedule: "0 14 * * *", prompt: "Status check", recurring: true },
			t0,
		);
		expect(res).toEqual({
			error: "The user has not written in this thread for 7 days.",
			code: "disabled",
			next: "Ask the user to keep this running.",
		});
	});

	it("two jobs on the same schedule both become pending in one tick and ride one cron wake with units 2", async () => {
		const t0 = new Date("2026-11-11T10:00:00.000Z");
		const h = harness(t0);
		const job1 = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Run backup", recurring: true }, t0);
		const job2 = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Check health", recurring: true }, t0);
		expect("next" in job1 && "next" in job2).toBe(true);
		if (!("next" in job1 && "next" in job2)) throw new Error("Jobs not created");

		const due = new Date(job1.next);
		await h.svc.tick(due);

		const wake = h.wakes.find((w) => w.kind === "cron" && w.state === "pending");
		expect(wake).toBeDefined();
		expect(wake?.payload.units).toBe(2);
		expect(wake?.payload.from).toBe("cron");
		const carried = wake?.payload.jobs as Array<{ id: string; since: string }>;
		expect(carried.map((j) => j.id).sort()).toEqual(["job-1", "job-2"]);
	});

	it("job A wake sealed, job B comes due, A wake marked done, next sync puts B and only B in a new wake", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const jobA = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Job A", recurring: true }, t0);
		expect("next" in jobA).toBe(true);
		if (!("next" in jobA)) throw new Error("Job A not created");

		const dueA = new Date(jobA.next);
		await h.svc.tick(dueA);

		const wakeA = h.wakes.find((w) => w.kind === "cron" && w.state === "pending")!;
		expect(wakeA.payload.units).toBe(1);
		expect((wakeA.payload.jobs as Array<{ id: string }>)[0]?.id).toBe("job-1");

		wakeA.payload.sentTo = "agent-session-1";

		const dueB = new Date(dueA.getTime() + 60 * 60_000);
		const jobB = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Job B", recurring: true }, dueA);
		expect("id" in jobB).toBe(true);

		await h.svc.tick(dueB);
		expect(h.wakes.filter((w) => w.kind === "cron" && w.state === "pending")).toHaveLength(1);

		wakeA.state = "done";
		wakeA.doneAt = dueB;

		await h.svc.sync(h.THREAD, dueB);

		const pendingWakes = h.wakes.filter((w) => w.kind === "cron" && w.state === "pending");
		expect(pendingWakes).toHaveLength(1);
		const wakeB = pendingWakes[0]!;
		expect(wakeB.id).not.toBe(wakeA.id);
		expect(wakeB.payload.units).toBe(1);
		const jobsInWakeB = wakeB.payload.jobs as Array<{ id: string }>;
		expect(jobsInWakeB).toEqual([{ id: "job-2", since: dueB.toISOString() }]);
	});

	it("a one-shot job is deleted after its wake is done", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const res = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "One shot report", recurring: false }, t0);
		expect("id" in res).toBe(true);
		if (!("id" in res)) throw new Error("Job not created");

		const due = new Date(res.next);
		await h.svc.tick(due);

		const wake = h.wakes.find((w) => w.kind === "cron" && w.state === "pending")!;
		wake.state = "done";
		wake.doneAt = due;

		await h.svc.sync(h.THREAD, due);
		const remaining = await h.svc.list(h.THREAD);
		expect(remaining).toEqual([]);
	});

	it("an agent's recurring job gets its last fire before expiresAt, then switches itself off and stays", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const res = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Expiring recurring", recurring: true }, t0);
		expect("id" in res).toBe(true);
		if (!("id" in res)) throw new Error("Job not created");

		const job = h.jobs.get(res.id)!;
		const due = new Date(res.next);
		job.expiresAt = new Date(due.getTime() + 30 * 60_000);

		await h.svc.tick(due);

		expect(job.pendingSince).toEqual(due);

		const wake = h.wakes.find((w) => w.kind === "cron" && w.state === "pending")!;
		wake.state = "done";
		wake.doneAt = due;

		await h.svc.sync(h.THREAD, due);
		const remaining = await h.svc.list(h.THREAD);
		expect(remaining.map((j) => [j.id, j.paused, j.next, j.pending])).toEqual([[res.id, "paused", null, false]]);
	});

	it("a job whose stored nextAt lies past its expiresAt switches off without a fire and stays", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const res = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Monthly check", recurring: true }, t0);
		if (!("id" in res)) throw new Error("Job not created");
		const job = h.jobs.get(res.id)!;
		const due = new Date(t0.getTime() + 60 * 60_000);
		job.nextAt = due;
		job.expiresAt = new Date(due.getTime() - 30 * 60_000);

		await h.svc.tick(due);

		expect(job.pendingSince).toBeNull();
		expect(h.wakes.filter((w) => w.kind === "cron")).toEqual([]);
		expect((await h.svc.list(h.THREAD)).map((j) => [j.id, j.paused, j.next])).toEqual([[res.id, "paused", null]]);
	});

	it("removing a job returns whether it existed, and removing the only pending one cancels its unsent wake", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const res = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Hourly check", recurring: true }, t0);
		if (!("id" in res)) throw new Error("Job not created");
		await h.svc.tick(new Date(res.next));
		expect(h.wakes.filter((w) => w.kind === "cron").map((w) => w.state)).toEqual(["pending"]);

		expect(await h.svc.remove(h.THREAD, "no-such-job")).toBe(false);
		expect(await h.svc.remove(h.THREAD, res.id)).toBe(true);

		expect(h.wakes.filter((w) => w.kind === "cron").map((w) => w.state)).toEqual(["cancelled"]);
		expect(await h.svc.list(h.THREAD)).toEqual([]);
	});

	it("a job whose nextAt is 5 hours in the past fires once and its next nextAt is after now", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		const res = await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Hourly job", recurring: true }, t0);
		expect("id" in res).toBe(true);
		if (!("id" in res)) throw new Error("Job not created");

		const job = h.jobs.get(res.id)!;
		const fiveHoursAgo = new Date(t0.getTime() - 5 * 60 * 60_000);
		job.nextAt = fiveHoursAgo;

		await h.svc.tick(t0);

		expect(job.pendingSince).toEqual(t0);
		expect(job.lastFiredAt).toEqual(t0);
		expect(job.nextAt).not.toBeNull();
		expect(job.nextAt!.getTime()).toBeGreaterThan(t0.getTime());
	});

	it("a due job that is already pending increments skipped by 1", async () => {
		const t0 = new Date("2026-11-11T08:00:00.000Z");
		const h = harness(t0);
		await h.svc.create(h.THREAD, { schedule: "0 * * * *", prompt: "Skipped job", recurring: true }, t0);

		const job = h.jobs.get("job-1")!;
		job.pendingSince = new Date("2026-11-11T08:00:00.000Z");
		job.nextAt = new Date("2026-11-11T09:00:00.000Z");
		expect(job.skipped).toBe(0);

		const t9 = new Date("2026-11-11T09:00:00.000Z");
		await h.svc.tick(t9);

		expect(job.skipped).toBe(1);
	});
});

describe("A cron job whose prompt is a slash command takes a wake of its own", () => {
	const t0 = new Date("2026-11-11T12:00:00.000Z");
	const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

	/** A job already pending since `since`, created at `created`; its next fire is far off. */
	async function pending(h: ReturnType<typeof harness>, prompt: string, since: Date, created: Date = since) {
		const row = await h.prisma.cronJob.create({
			data: {
				investigationId: h.THREAD,
				name: `name of ${prompt}`,
				schedule: "0 4 * * *",
				prompt,
				recurring: true,
				nextAt: at(86_400),
				expiresAt: null,
			},
		});
		Object.assign(h.jobs.get(row.id)!, { pendingSince: since, createdAt: created });
		return row.id;
	}

	const part = (id: string, prompt: string) => ({
		origin: { kind: "schedule", id, name: `name of ${prompt}` },
		text: prompt,
	});

	/** Delivers each pending cron wake in turn and returns what every one of them carried. */
	async function drain(h: ReturnType<typeof harness>, now: Date) {
		const carried: Array<{ jobs: string[]; parts: unknown; units: unknown }> = [];
		// Bounded, so a wake that keeps coming back ends the test instead of hanging it.
		while (carried.length < 6) {
			const open = h.wakes.filter((w) => w.kind === "cron" && w.state === "pending");
			if (open.length === 0) break;
			if (open.length > 1) throw new Error(`${open.length} cron wakes pending at once`);
			const wake = open[0]!;
			carried.push({
				jobs: (wake.payload.jobs as Array<{ id: string }>).map((j) => j.id),
				parts: wake.payload.parts,
				units: wake.payload.units,
			});
			wake.state = "done";
			wake.doneAt = now;
			await h.svc.tick(now);
		}
		return carried;
	}

	it("pending text, /compact, text go as three wakes, oldest first, each with its own job", async () => {
		const h = harness(t0);
		const after = await pending(h, "read the errors", at(3));
		const command = await pending(h, "/compact", at(2));
		const before = await pending(h, "read the rates", at(1));

		await h.svc.sync(h.THREAD, at(10));

		expect(await drain(h, at(10))).toEqual([
			{ jobs: [before], parts: [part(before, "read the rates")], units: 1 },
			{ jobs: [command], parts: [part(command, "/compact")], units: 1 },
			{ jobs: [after], parts: [part(after, "read the errors")], units: 1 },
		]);
	});

	it("two pending commands go as two wakes", async () => {
		const h = harness(t0);
		const first = await pending(h, "/compact", at(1));
		const second = await pending(h, "/review", at(2));

		await h.svc.sync(h.THREAD, at(10));

		expect(await drain(h, at(10))).toEqual([
			{ jobs: [first], parts: [part(first, "/compact")], units: 1 },
			{ jobs: [second], parts: [part(second, "/review")], units: 1 },
		]);
	});

	it("a job that comes due again while it waits behind a command is skipped once and goes in one wake", async () => {
		const h = harness(t0);
		const command = await pending(h, "/compact", at(1));
		const waiting = await pending(h, "read the rates", at(2));
		await h.svc.sync(h.THREAD, at(10));
		h.jobs.get(waiting)!.nextAt = at(60);

		await h.svc.tick(at(60));

		expect(h.jobs.get(waiting)!.skipped).toBe(1);
		expect(h.jobs.get(waiting)!.pendingSince).toEqual(at(2));
		expect((await drain(h, at(60))).map((w) => w.jobs)).toEqual([[command], [waiting]]);
		expect(h.jobs.get(waiting)!.skipped).toBe(1);
	});

	it("jobs due in the same tick go in the order they were created", async () => {
		const h = harness(t0);
		// Stored newest first, so only the creation time can put them right.
		const fifth = await pending(h, "fifth", at(5), at(-1));
		const fourth = await pending(h, "fourth", at(5), at(-2));
		const command = await pending(h, "/compact", at(5), at(-3));
		const second = await pending(h, "second", at(5), at(-4));
		const first = await pending(h, "first", at(5), at(-5));

		await h.svc.sync(h.THREAD, at(10));

		expect((await drain(h, at(10))).map((w) => w.jobs)).toEqual([
			[first, second],
			[command],
			[fourth, fifth],
		]);
	});
});
