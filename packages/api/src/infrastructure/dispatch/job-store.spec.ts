// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * JobStore contract tests: claim exclusivity and the terminal transitions
 * (one process, no heartbeat, no reclaim).
 *
 * These run against an in-memory delegate that models the ONE property the claim
 * algorithm depends on — a conditional UPDATE either matches its guard and writes, or
 * matches nothing and reports zero rows. That is what SQLite gives, and it is what makes
 * a claim exclusive without `SKIP LOCKED`.
 *
 * The delegate yields to the microtask queue inside every operation so two claimers
 * genuinely interleave. A sequential test would prove nothing: the guard would trivially
 * hold because there is no second writer in flight.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type EnqueueJobInput,
	FollowUpRefused,
	type JobDelegate,
	PrismaJobStore,
} from "./job-store.js";

type Row = Record<string, unknown>;

/**
 * A minimal in-memory stand-in for the Prisma `job` delegate.
 *
 * Only what the store uses is implemented — equality/`lte` filters, ordering, `take`, and
 * `{ increment }`. Every method awaits before mutating, so concurrent callers interleave
 * between their read and their write, which is exactly the window a claim race lives in.
 */
class FakeJobDelegate implements JobDelegate {
	rows: Row[] = [];
	private seq = 0;
	/** How many updateMany calls found no matching row (i.e. lost a race). */
	missedUpdates = 0;

	async create(args: unknown): Promise<{ id: string }> {
		await Promise.resolve();
		const data = (args as { data: Row }).data;
		if (this.rows.some((r) => r.investigationId === data.investigationId)) {
			throw new Error("Unique constraint failed on the fields: (`investigationId`)");
		}
		const id = `job-${++this.seq}`;
		this.rows.push({
			id,
			kind: "thread-run",
			priority: 3,
			status: "pending",
			attempts: 0,
			runAt: new Date(0),
			claimedBy: null,
			claimedAt: null,
			finishedAt: null,
			lastError: null,
			createdAt: new Date(this.seq),
			...data,
		});
		return { id };
	}

	async findMany(args: unknown): Promise<Row[]> {
		await Promise.resolve();
		const a = args as {
			where?: Row;
			orderBy?: Array<Record<string, "asc" | "desc">>;
			take?: number;
		};
		let out = this.rows.filter((r) => matches(r, a.where ?? {}));
		for (const clause of [...(a.orderBy ?? [])].reverse()) {
			const [key, dir] = Object.entries(clause)[0] as [string, "asc" | "desc"];
			out = [...out].sort((x, y) => cmp(x[key], y[key]) * (dir === "asc" ? 1 : -1));
		}
		return a.take != null ? out.slice(0, a.take) : out;
	}

	async findUnique(args: unknown): Promise<Row | null> {
		await Promise.resolve();
		const where = (args as { where: Row }).where;
		return this.rows.find((r) => matches(r, where)) ?? null;
	}

	async updateMany(args: unknown): Promise<{ count: number }> {
		// Yield BEFORE evaluating the guard: this is the interleaving point that lets a
		// competing claimer land its write between our read and ours.
		await Promise.resolve();
		const a = args as { where: Row; data: Row };
		const targets = this.rows.filter((r) => matches(r, a.where));
		if (targets.length === 0) {
			this.missedUpdates++;
			return { count: 0 };
		}
		for (const row of targets) {
			for (const [key, value] of Object.entries(a.data)) {
				if (
					value &&
					typeof value === "object" &&
					"increment" in (value as Row)
				) {
					row[key] = Number(row[key]) + Number((value as Row).increment);
				} else {
					row[key] = value;
				}
			}
		}
		return { count: targets.length };
	}
}

function matches(row: Row, where: Row): boolean {
	return Object.entries(where).every(([key, want]) => {
		const got = row[key];
		if (want && typeof want === "object" && !(want instanceof Date)) {
			const w = want as Record<string, unknown>;
			if ("lt" in w) return got != null && cmp(got, w.lt) < 0;
			if ("lte" in w) return got != null && cmp(got, w.lte) <= 0;
			if ("in" in w) return (w.in as unknown[]).includes(got);
		}
		return got === want || cmp(got, want) === 0;
	});
}

function cmp(a: unknown, b: unknown): number {
	if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
	if (typeof a === "number" && typeof b === "number") return a - b;
	if (a === b) return 0;
	return String(a) < String(b) ? -1 : 1;
}

/**
 * A time base comfortably AFTER the wall clock the store stamps `runAt` with, so a job
 * enqueued in this test is already claimable at `at(0)` and every later offset is
 * unambiguous.
 */
const T0 = new Date(Date.now() + 60_000);
const at = (offsetMs: number) => new Date(T0.getTime() + offsetMs);

function job(n: number, overrides: Partial<EnqueueJobInput> = {}) {
	return {
		investigationId: `inv-${n}`,
		incidentId: `inc-${n}`,
		payload: JSON.stringify({ threadId: `inv-${n}` }),
		priority: 3,
		...overrides,
	};
}

describe("PrismaJobStore", () => {
	let delegate: FakeJobDelegate;
	let store: PrismaJobStore;

	beforeEach(() => {
		delegate = new FakeJobDelegate();
		store = new PrismaJobStore(delegate);
	});

	it("stores thread-run as the default job kind", async () => {
		await store.enqueue(job(1));
		expect(delegate.rows[0]?.kind).toBe("thread-run");
	});

	describe("claim exclusivity", () => {
		it("two CONCURRENT claimers never receive the same job", async () => {
			for (let n = 1; n <= 6; n++) await store.enqueue(job(n));
			delegate.missedUpdates = 0;

			// Both claimers ask for every job at once, so their candidate reads overlap
			// completely. Only the guard can keep them apart.
			const [a, b] = await Promise.all([
				store.claim("owner-a", 6),
				store.claim("owner-b", 6),
			]);

			const idsA = a.map((j) => j.id);
			const idsB = b.map((j) => j.id);
			const overlap = idsA.filter((id) => idsB.includes(id));

			expect(overlap).toEqual([]);
			expect(new Set([...idsA, ...idsB]).size).toBe(idsA.length + idsB.length);
			// Every job goes to exactly one owner, and all six are claimed.
			expect(idsA.length + idsB.length).toBe(6);
			// The loser's guard actually fired — proof the race was exercised, not dodged.
			expect(delegate.missedUpdates).toBeGreaterThan(0);
			for (const row of delegate.rows) {
				expect(row.status).toBe("running");
				expect(row.attempts).toBe(1);
			}
		});

		it("five concurrent claimers still partition the pool exactly once", async () => {
			for (let n = 1; n <= 10; n++) await store.enqueue(job(n));

			const results = await Promise.all(
				["a", "b", "c", "d", "e"].map((o) => store.claim(`owner-${o}`, 10)),
			);

			const all = results.flat().map((j) => j.id);
			expect(all).toHaveLength(10);
			expect(new Set(all).size).toBe(10);
		});

		it("claims in priority order, and never beyond the requested limit", async () => {
			await store.enqueue(job(1, { priority: 4 }));
			await store.enqueue(job(2, { priority: 1 }));
			await store.enqueue(job(3, { priority: 2 }));

			const claimed = await store.claim("owner", 2);

			expect(claimed).toHaveLength(2);
			expect(claimed.map((j) => j.investigationId)).toEqual(["inv-2", "inv-3"]);
		});
	});

	describe("terminal transitions", () => {
		it("cancelIfPending cancels an unclaimed job", async () => {
			await store.enqueue(job(1));

			expect(await store.cancelIfPending("inv-1")).toBe(true);
			expect(delegate.rows[0].status).toBe("cancelled");
		});

		it("cancelIfPending refuses a job that was already claimed", async () => {
			await store.enqueue(job(1));
			await store.claim("owner-a", 1);

			expect(await store.cancelIfPending("inv-1")).toBe(false);
			expect(delegate.rows[0].status).toBe("running");
		});

		it("cancelOrphanedRun cancels a claimed job whose holder is gone", async () => {
			await store.enqueue(job(1));
			await store.claim("owner-a", 1, at(0));

			expect(await store.cancelOrphanedRun("inv-1")).toBe(true);
			expect(delegate.rows[0].status).toBe("cancelled");
		});

		it("cancelOrphanedRun leaves an unclaimed job alone", async () => {
			await store.enqueue(job(1));

			expect(await store.cancelOrphanedRun("inv-1")).toBe(false);
			expect(delegate.rows[0].status).toBe("pending");
		});

		it("complete records the terminal status and releases the claim", async () => {
			const id = await store.enqueue(job(1));
			await store.claim("owner-a", 1);

			expect(await store.complete(id, "succeeded")).toBe(true);

			expect(delegate.rows[0].status).toBe("succeeded");
			expect(delegate.rows[0].claimedBy).toBeNull();
		});

		it("complete refuses a job that is not running", async () => {
			const id = await store.enqueue(job(1));

			expect(await store.complete(id, "succeeded")).toBe(false);
			expect(delegate.rows[0].status).toBe("pending");
		});
	});

	describe("follow-up on a finished run", () => {
		it.each(["succeeded", "failed", "cancelled"] as const)(
			"re-arms the %s run's own job row instead of inserting a second one, as a new turn",
			async (finished) => {
				const id = await store.enqueue(job(1));
				const [claimed] = await store.claim("owner-a", 1, at(0));
				const first = JSON.parse(String(claimed?.payload)).turn;
				expect(first).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), retries: 0 });
				await store.complete(id, finished, "boom");

				const again = await store.enqueue(
					job(1, { payload: JSON.stringify({ followUp: "why?" }) }),
				);

				expect(again).toBe(id);
				expect(delegate.rows).toHaveLength(1);
				expect(delegate.rows[0]).toMatchObject({
					status: "pending",
					attempts: 0,
					claimedBy: null,
					finishedAt: null,
					lastError: null,
				});
				// Each enqueue is a turn of its own: Resume names the one a cut stopped (#1334 L3).
				const reclaimed = await store.claim("owner-b", 1, at(0));
				expect(reclaimed).toHaveLength(1);
				const payload = JSON.parse(String(reclaimed[0]?.payload));
				expect(payload).toEqual({
					followUp: "why?",
					turn: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), retries: 0 },
				});
				expect(payload.turn.id).not.toBe(first.id);
			},
		);

		it.each(["pending", "running"] as const)(
			"refuses a follow-up while the run's job is %s and leaves that job unchanged",
			async (live) => {
				await store.enqueue(job(1));
				if (live === "running") await store.claim("owner-a", 1, at(0));
				const before = structuredClone(delegate.rows);
				expect(before.map((row) => row.status)).toEqual([live]);

				vi.useFakeTimers();
				try {
					const outcome = store
						.enqueue(job(1, { payload: JSON.stringify({ followUp: "why?" }) }))
						.then(
							() => null,
							(error: unknown) => error,
						);
					await vi.advanceTimersByTimeAsync(31_000);
					const refused = await outcome;

					expect(refused).toMatchObject({
						message: "The previous run is still finishing. Try again.",
					});
					expect(refused).toBeInstanceOf(FollowUpRefused);
					expect(delegate.rows).toEqual(before);
				} finally {
					vi.useRealTimers();
				}
			},
		);
	});

	describe("failRunning", () => {
		it("fails every running row with the given reason and returns their investigation ids", async () => {
			await store.enqueue(job(1));
			await store.enqueue(job(2));
			await store.enqueue(job(3));
			await store.claim("owner-a", 2); // job-1 and job-2 go running; job-3 stays pending

			const failed = await store.failRunning("API restarted while the run was in flight");

			expect(failed.sort()).toEqual(["inv-1", "inv-2"]);
			expect(delegate.rows[0].status).toBe("failed");
			expect(delegate.rows[1].status).toBe("failed");
			expect(delegate.rows[0].claimedBy).toBeNull();
			expect(String(delegate.rows[0].lastError)).toContain("restarted");
			// The still-pending job is untouched.
			expect(delegate.rows[2].status).toBe("pending");
		});

		it("returns an empty array when nothing is running", async () => {
			await store.enqueue(job(1));

			expect(await store.failRunning("reason")).toEqual([]);
			expect(delegate.rows[0].status).toBe("pending");
		});
	});

	describe("scheduled jobs (#979)", () => {
		const sched = (n: number, startBy: Date | null) =>
			job(n, { kind: "scheduled", incidentId: null, startBy, priority: 5 });

		it("clears a scheduled deadline when a person re-arms the row (adversary OBJ-012)", async () => {
			await store.enqueue(sched(1, at(1_000)));
			const [claimed] = await store.claim("o", 1, at(0));
			await store.complete(claimed?.id as string, "succeeded");
			await store.enqueue(job(1, { incidentId: null }));
			expect(delegate.rows[0]?.startBy).toBeNull();
			expect((await store.claim("o", 1, at(60_000))).map((j) => j.investigationId)).toEqual(["inv-1"]);
		});

		it("never claims a scheduled job past its deadline, and expires it", async () => {
			await store.enqueue(sched(1, at(1_000)));
			expect(await store.claim("o", 1, at(2_000))).toEqual([]);
			expect(await store.expireScheduled(at(2_000))).toEqual(["inv-1"]);
			expect(delegate.rows[0]).toMatchObject({ status: "cancelled", lastError: "host_busy" });
			expect(await store.expireScheduled(at(3_000))).toEqual([]);
		});

		it("leaves a row a person re-armed after the expiry read (adversary OBJ-012)", async () => {
			await store.enqueue(sched(1, at(1_000)));
			const [stale] = await store.scheduledPastDeadline(at(2_000));
			const [claimed] = await store.claim("o", 1, at(500));
			await store.complete(claimed?.id as string, "succeeded");
			await store.enqueue(job(1, { incidentId: null }));
			expect(await store.expireScheduledJob(stale?.id as string, at(2_000))).toBe(false);
			expect(delegate.rows[0]).toMatchObject({ status: "pending", kind: "thread-run", startBy: null });
		});

		it("runs one scheduled job at a time without holding back other runs", async () => {
			for (const n of [1, 2, 3]) await store.enqueue(sched(n, at(600_000)));
			await store.enqueue(job(4, { priority: 3 }));
			const first = await store.claim("o", 3, at(0));
			expect(first.map((j) => j.investigationId).sort()).toEqual(["inv-1", "inv-4"]);
			expect(await store.claim("o", 3, at(0))).toEqual([]);
			await store.complete(first.find((j) => j.investigationId === "inv-1")?.id as string, "succeeded");
			expect((await store.claim("o", 3, at(0))).map((j) => j.investigationId)).toEqual(["inv-2"]);
		});

		it("keeps a null incident null", async () => {
			await store.enqueue(sched(1, null));
			const [claimed] = await store.claim("o", 1, at(0));
			expect(claimed?.incidentId).toBeNull();
		});
	});
});

