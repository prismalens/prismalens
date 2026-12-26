// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { WakeKind } from "@prismalens/contracts";
import type { OutgoingMessage } from "@prismalens/engine";
import { describe, expect, it, vi } from "vitest";
import { SessionLifecycleService } from "./session-lifecycle.service.js";
import { WakesService } from "./wakes.service.js";

interface MemInvestigation {
	id: string;
	status: string;
	kind: string;
	harness: string | null;
	usage: string | null;
	workspace: string | null;
	endReason: string | null;
	error: string | null;
	lastActivityAt: Date | null;
	updatedAt: Date;
	completedAt: Date | null;
	limitResetsAt: Date | null;
	autoResume: boolean | null;
	settledAt: Date | null;
	teardownAt: Date | null;
	autoPause: string | null;
	unitsReleasedAt: Date | null;
}

interface MemThreadWake {
	id: string;
	investigationId: string;
	kind: string;
	at: Date;
	reason: string;
	payload: string;
	state: "pending" | "done" | "cancelled" | "skipped";
	attempts: number;
	doneAt: Date | null;
	createdAt: Date;
}

interface MemCronJob {
	id: string;
	investigationId: string;
	name: string;
}

function harness(baseNow: Date = new Date("2026-11-11T12:00:00.000Z"), inboxStub?: unknown) {
	let wakeSeq = 1;
	const now = new Date(baseNow);
	const investigations = new Map<string, MemInvestigation>();
	const wakes = new Map<string, MemThreadWake>();
	const cronJobs = new Map<string, MemCronJob>();
	const events: Array<{ investigationId: string; body: Record<string, unknown> }> = [];

	const prisma = {
		investigation: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
				const inv = investigations.get(where.id);
				return inv ? { ...inv } : null;
			}),
			updateMany: vi.fn(
				async ({
					where,
					data,
				}: {
					where: {
						id?: string;
						autoPause?: string | null | { contains: string };
						OR?: Array<{ unitsReleasedAt: null } | { unitsReleasedAt: { lt: Date } }>;
					};
					data: Partial<MemInvestigation>;
				}) => {
					let count = 0;
					for (const inv of investigations.values()) {
						if (where.id && inv.id !== where.id) continue;
						if (where.autoPause !== undefined) {
							if (typeof where.autoPause === "string" || where.autoPause === null) {
								if (inv.autoPause !== where.autoPause) continue;
							} else if (
								typeof where.autoPause === "object" &&
								"contains" in where.autoPause
							) {
								if (!inv.autoPause?.includes(where.autoPause.contains)) continue;
							}
						}
						if (where.OR) {
							const matched = where.OR.some((cond) => {
								if ("unitsReleasedAt" in cond) {
									if (cond.unitsReleasedAt === null) return inv.unitsReleasedAt === null;
									if (
										typeof cond.unitsReleasedAt === "object" &&
										cond.unitsReleasedAt !== null &&
										"lt" in cond.unitsReleasedAt
									) {
										return (
											inv.unitsReleasedAt !== null &&
											inv.unitsReleasedAt < cond.unitsReleasedAt.lt
										);
									}
								}
								return false;
							});
							if (!matched) continue;
						}
						Object.assign(inv, data);
						count++;
					}
					return { count };
				},
			),
		},
		threadWake: {
			findMany: vi.fn(async (args?: {
				where?: Record<string, unknown>;
				orderBy?: Array<{ at?: "asc" | "desc"; id?: "asc" | "desc" }> | { at?: "asc"; id?: "asc" };
				take?: number;
			}) => {
				let list = [...wakes.values()];
				const w = args?.where;
				if (w) {
					if (w.investigationId) list = list.filter((x) => x.investigationId === w.investigationId);
					if (w.kind && typeof w.kind === "object" && "in" in (w.kind as { in: string[] })) {
						const allowed = (w.kind as { in: string[] }).in;
						list = list.filter((x) => allowed.includes(x.kind));
					} else if (typeof w.kind === "string") {
						list = list.filter((x) => x.kind === w.kind);
					}
					if (w.state) list = list.filter((x) => x.state === w.state);
					if (w.at && typeof w.at === "object" && "lte" in (w.at as { lte: Date })) {
						const lte = (w.at as { lte: Date }).lte;
						list = list.filter((x) => x.at <= lte);
					}
					if (Array.isArray(w.OR)) {
						const branches = w.OR as Array<Record<string, unknown>>;
						list = list.filter((x) =>
							branches.some((branch) => {
								if (branch.state && x.state !== branch.state) return false;
								if (branch.doneAt && typeof branch.doneAt === "object" && "gte" in (branch.doneAt as { gte: Date })) {
									const gte = (branch.doneAt as { gte: Date }).gte;
									if (!x.doneAt || x.doneAt < gte) return false;
								}
								if (branch.at && typeof branch.at === "object" && "gt" in (branch.at as { gt: Date })) {
									const gt = (branch.at as { gt: Date }).gt;
									if (x.at <= gt) return false;
								}
								if (branch.at && branch.at instanceof Date && branch.id && typeof branch.id === "object" && "gt" in (branch.id as { gt: string })) {
									const gt = (branch.id as { gt: string }).gt;
									if (x.at.getTime() !== (branch.at as Date).getTime() || x.id <= gt) return false;
								}
								return true;
							}),
						);
					}
				}
				list.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
				if (args?.take) list = list.slice(0, args.take);
				return list.map((x) => ({ ...x }));
			}),
			findFirst: vi.fn(async ({ where, orderBy }: { where?: { investigationId?: string; kind?: string }; orderBy?: { createdAt: "desc" } }) => {
				let list = [...wakes.values()];
				if (where?.investigationId) list = list.filter((w) => w.investigationId === where.investigationId);
				if (where?.kind) list = list.filter((w) => w.kind === where.kind);
				if (orderBy?.createdAt === "desc") {
					list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
				}
				const first = list[0];
				return first ? { ...first } : null;
			}),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
				const row = wakes.get(where.id);
				return row ? { ...row } : null;
			}),
			create: vi.fn(async ({ data }: { data: Omit<MemThreadWake, "id" | "doneAt" | "createdAt"> }) => {
				const id = `wake-${wakeSeq++}`;
				const row: MemThreadWake = {
					id,
					doneAt: null,
					createdAt: now,
					...data,
				};
				wakes.set(id, row);
				return { ...row };
			}),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MemThreadWake> }) => {
				const w = wakes.get(where.id);
				if (!w) throw new Error(`Wake ${where.id} not found`);
				Object.assign(w, data);
				return { ...w };
			}),
			updateMany: vi.fn(async ({ where, data }: { where: { investigationId?: string; kind?: string; state?: string; id?: string }; data: Partial<MemThreadWake> }) => {
				let count = 0;
				for (const w of wakes.values()) {
					if (where.investigationId && w.investigationId !== where.investigationId) continue;
					if (where.kind && w.kind !== where.kind) continue;
					if (where.state && w.state !== where.state) continue;
					if (where.id && w.id !== where.id) continue;
					Object.assign(w, data);
					count++;
				}
				return { count };
			}),
		},
		cronJob: {
			create: vi.fn(async ({ data }: { data: { investigationId: string; name: string } }) => {
				const id = `cron-${cronJobs.size + 1}`;
				const job: MemCronJob = { id, ...data };
				cronJobs.set(id, job);
				return job;
			}),
			deleteMany: vi.fn(async ({ where }: { where: { investigationId?: string } }) => {
				let count = 0;
				for (const [id, j] of cronJobs.entries()) {
					if (!where.investigationId || j.investigationId === where.investigationId) {
						cronJobs.delete(id);
						count++;
					}
				}
				return { count };
			}),
		},
		setting: {
			findUnique: vi.fn(async () => null),
		},
		investigationEvent: {
			findFirst: vi.fn(async () => null),
		},
		job: {
			findUnique: vi.fn(async () => null),
		},
		$transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
	};

	const wakesSvc = new WakesService(prisma as never);

	const dispatch = {
		sendMessage: vi.fn((_threadId: string, _said: OutgoingMessage, _mode: string, _files: unknown, _u: unknown, _wakeId: string) => "queued"),
		cutByLimit: vi.fn(async () => null),
		cameFromQueue: vi.fn(async () => false),
		wakeLine: vi.fn(async () => false),
		wakeLines: vi.fn(async () => {}),
		inLine: vi.fn(async () => false),
		removedFromLine: vi.fn(async () => false),
		waitInLine: vi.fn(async () => false),
		providerStopped: async () => false,
		resumeInvestigation: vi.fn(async (_threadId: string, _said: OutgoingMessage, _mode: string, _kind: string, _files: unknown, _opts: unknown, _u: unknown, session?: { wakeId?: string; wakeDoneAt?: Date }) => {
			if (session?.wakeId) {
				await wakesSvc.finish(session.wakeId, "done", undefined, session.wakeDoneAt ?? now);
			}
			return true;
		}),
		requireAppStillIn: vi.fn(async () => {}),
	};

	const harnessSettings: {
		autoResume: boolean;
		compactIdle: boolean;
		off?: string[];
	} = { autoResume: true, compactIdle: false };
	const harnessMock = {
		getSettings: vi.fn(async () => harnessSettings),
	};

	const investigationsSvc = {
		lastEventSeq: vi.fn(async (id: string) => {
			return events.filter((e) => e.investigationId === id).length;
		}),
		appendEvents: vi.fn(async (id: string, evts: Array<Record<string, unknown>>) => {
			for (const e of evts) {
				events.push({ investigationId: id, body: e });
			}
		}),
		allEvents: vi.fn(async (id: string) =>
			events
				.filter((e) => e.investigationId === id)
				.map((e, idx) => ({ seq: idx + 1, ts: now.toISOString(), ...e.body })),
		),
		recordEvent: vi.fn(async (id: string, body: Record<string, unknown>) => {
			events.push({ investigationId: id, body });
		}),
	};

	const svc = new SessionLifecycleService(
		prisma as never,
		wakesSvc,
		dispatch as never,
		harnessMock as never,
		investigationsSvc as never,
		inboxStub as never,
	);
	svc.now = () => now;

	return {
		svc,
		wakesSvc,
		prisma,
		dispatch,
		harnessMock,
		harnessSettings,
		investigationsSvc,
		investigations,
		wakes,
		cronJobs,
		events,
		now,
		seedThread: (id: string, over: Partial<MemInvestigation> = {}) => {
			const thread: MemInvestigation = {
				id,
				status: "completed",
				kind: "chat",
				harness: "mock",
				usage: null,
				workspace: null,
				endReason: null,
				error: null,
				lastActivityAt: now,
				updatedAt: now,
				completedAt: now,
				limitResetsAt: null,
				autoResume: true,
				settledAt: null,
				teardownAt: null,
				autoPause: null,
				unitsReleasedAt: null,
				...over,
			};
			investigations.set(id, thread);
			return thread;
		},
		personSpoke: async (id: string) => {
			await prisma.investigation.updateMany({
				where: { id, autoPause: { contains: '"reason":"ceiling"' } },
				data: { autoPause: null, unitsReleasedAt: new Date(now) },
			});
		},
		seedWake: async (
			threadId: string,
			kind: WakeKind,
			over: {
				at?: Date;
				reason?: string;
				payload?: Record<string, unknown>;
				state?: "pending" | "done" | "cancelled" | "skipped";
				doneAt?: Date | null;
				createdAt?: Date;
			} = {},
		) => {
			const id = `wake-${wakeSeq++}`;
			const row: MemThreadWake = {
				id,
				investigationId: threadId,
				kind,
				at: over.at ?? now,
				reason: over.reason ?? `wake ${kind}`,
				payload: JSON.stringify(over.payload ?? {}),
				state: over.state ?? "pending",
				attempts: 1,
				doneAt: over.doneAt !== undefined ? over.doneAt : (over.state === "done" ? now : null),
				createdAt: over.createdAt ?? new Date(now.getTime() + wakeSeq * 1000),
			};
			wakes.set(id, row);
			return row;
		},
	};
}

describe("SessionLifecycleService autonomous turns and holds (#1334 L10)", () => {
	it("admits 13 pr_status and cron wakes in a day, and writes no autoPause and no auto_paused event", async () => {
		const h = harness();
		const threadId = "thread-no-ceiling";
		h.seedThread(threadId, { status: "completed" });
		const states: string[] = [];
		for (let i = 1; i <= 13; i++) {
			const kind = i % 2 === 0 ? "cron" : "pr_status";
			const wake = await h.seedWake(threadId, kind, {
				at: h.now,
				state: "pending",
				payload: { units: 1 },
			});
			await h.svc.process(h.now);
			states.push(h.wakes.get(wake.id)?.state ?? "missing");
		}
		expect(states).toEqual([
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
		]);
		expect(h.investigations.get(threadId)?.autoPause).toBeNull();
		expect(
			h.events.filter(
				(e) => e.investigationId === threadId && e.body.kind === "auto_paused",
			),
		).toEqual([]);
	});

	it("two process() calls started together admit each wake exactly once", async () => {
		const h = harness();
		const threadId = "thread-concurrent";
		h.seedThread(threadId, { status: "completed" });
		const wakeA = await h.seedWake(threadId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		const wakeB = await h.seedWake(threadId, "cron", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await Promise.all([h.svc.process(h.now), h.svc.process(h.now)]);
		expect(h.dispatch.resumeInvestigation.mock.calls.map((c) => c[7]?.wakeId).sort()).toEqual([wakeA.id, wakeB.id].sort());
		expect([
			h.wakes.get(wakeA.id)?.state,
			h.wakes.get(wakeB.id)?.state,
		]).toEqual(["done", "done"]);
		expect(h.investigations.get(threadId)?.autoPause).toBeNull();
		expect(h.events.filter((e) => e.body.kind === "auto_paused")).toEqual([]);
	});

	it("a stored ceiling pause does not hold a due wake, and a loop_guard pause does not either", async () => {
		const h = harness();
		const pausedAt = new Date(h.now.getTime() - 30 * 60_000);
		const ceilingPause = JSON.stringify({
			reason: "ceiling",
			since: pausedAt.toISOString(),
		});
		const ceilingId = "thread-ceiling-stored";
		h.seedThread(ceilingId, { status: "completed", autoPause: ceilingPause });
		const ceilingWake = await h.seedWake(ceilingId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await h.svc.process(h.now);
		expect(h.wakes.get(ceilingWake.id)?.state).toBe("done");
		expect(h.investigations.get(ceilingId)?.autoPause).toBe(ceilingPause);
		expect(h.events.filter((e) => e.body.kind === "auto_paused")).toEqual([]);

		const loopPause = JSON.stringify({
			reason: "loop_guard",
			prId: "pr-1",
			since: pausedAt.toISOString(),
		});
		const loopId = "thread-loop-guard";
		h.seedThread(loopId, { status: "completed", autoPause: loopPause });
		const loopWake = await h.seedWake(loopId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await h.svc.process(h.now);
		expect(h.wakes.get(loopWake.id)?.state).toBe("done");
		expect(h.investigations.get(loopId)?.autoPause).toBe(loopPause);
	});

	it("A thread with a pending limit wake, or a skipped one with gaveUp: true, admits no pr_status or cron turn while it is not running (wake stays pending), with auto-resume on and off; once the limit wake is cancelled (a turn succeeded) the held wake is admitted", async () => {
		const h = harness();
		const threadId = "thread-limit-hold";
		h.seedThread(threadId, { status: "completed", autoResume: true });

		// 1. Pending limit wake with autoResume: true
		const limitWake = await h.seedWake(threadId, "limit", { state: "pending", at: new Date(h.now.getTime() + 60_000) });
		const prWake = await h.seedWake(threadId, "pr_status", { state: "pending", at: h.now, payload: { units: 1 } });

		await h.svc.process(h.now);
		expect(h.wakes.get(prWake.id)?.state).toBe("pending");

		// 2. Pending limit wake with autoResume: false
		h.investigations.get(threadId)!.autoResume = false;
		await h.svc.process(h.now);
		expect(h.wakes.get(prWake.id)?.state).toBe("pending");

		// 3. Skipped limit wake with gaveUp: true
		h.wakes.get(limitWake.id)!.state = "skipped";
		h.wakes.get(limitWake.id)!.payload = JSON.stringify({ noTime: true, gaveUp: true });
		await h.svc.process(h.now);
		expect(h.wakes.get(prWake.id)?.state).toBe("pending");

		// 4. Once limit wake is cancelled (turn succeeded), held wake is admitted
		h.wakes.get(limitWake.id)!.state = "pending";
		await h.svc.onSettled(threadId, { outcome: "succeeded" });
		expect(h.wakes.get(limitWake.id)?.state).toBe("cancelled");

		await h.svc.process(h.now);
		expect(h.wakes.get(prWake.id)?.state).toBe("done");
	});

	it("A settled thread with teardownAt set: no wake of any kind fires (all stay pending)", async () => {
		const h = harness();
		const threadId = "thread-settled-window";
		const settledAt = new Date(h.now.getTime() - 60_000);
		const lastActivityAt = new Date(h.now.getTime() - 120_000);
		const teardownAt = new Date(h.now.getTime() + 60_000);

		h.seedThread(threadId, {
			status: "completed",
			settledAt,
			lastActivityAt,
			updatedAt: lastActivityAt,
			teardownAt,
		});

		const kinds: WakeKind[] = ["agent", "pr_watch", "pr_status", "cron", "limit"];
		const createdIds: string[] = [];
		for (const kind of kinds) {
			const w = await h.seedWake(threadId, kind, { at: h.now, state: "pending" });
			createdIds.push(w.id);
		}

		await h.svc.process(h.now);

		// All wakes stay pending
		for (const id of createdIds) {
			expect(h.wakes.get(id)?.state).toBe("pending");
		}
	});

	it("a due agent wake on a failed thread under a limit stays pending and dispatch.resumeInvestigation is not called", async () => {
		const inbox = {
			providerStop: vi.fn(async () => ({ mode: "usage_limit" as const })),
			arrived: vi.fn(async () => {}),
			failed: vi.fn(async () => {}),
		};
		const h = harness(undefined, inbox);
		const threadId = "thread-agent-limited";
		h.seedThread(threadId, { status: "failed" });
		const agentWake = await h.seedWake(threadId, "agent", {
			state: "pending",
			at: h.now,
		});

		await h.svc.process(h.now);

		expect(h.wakes.get(agentWake.id)?.state).toBe("pending");
		expect(h.dispatch.resumeInvestigation).not.toHaveBeenCalled();
	});

	it("a report the limited turn left unread and queued again is sent once by the limit's resume, before one that came later", async () => {
		const unread = { id: "t1", text: "one", origin: { kind: "child" } };
		const later = { id: "t2", text: "two", origin: { kind: "child" } };
		const h = harness(undefined, {
			queuedTree: vi.fn(async () => [unread, later]),
			providerStop: vi.fn(async () => null),
			arrived: vi.fn(async () => {}),
		});
		const threadId = "thread-limit-unread";
		h.seedThread(threadId, { status: "failed", autoResume: true });
		h.events.push({
			investigationId: threadId,
			body: {
				kind: "operator_message",
				text: unread.text,
				origin: unread.origin,
				mode: "queue",
				delivered: false,
				messageId: unread.id,
			},
		});
		await h.seedWake(threadId, "limit", {
			state: "pending",
			at: h.now,
			payload: { mode: "usage_limit" },
		});

		await h.svc.process(h.now);

		expect(h.dispatch.resumeInvestigation).toHaveBeenCalledTimes(1);
		const call = h.dispatch.resumeInvestigation.mock.calls[0];
		expect(call[1].text.split("\n\n").slice(1)).toEqual([
			unread.text,
			later.text,
		]);
		expect(call[7]).toMatchObject({
			claims: ["t1", "t2"],
			delivers: ["t1", "t2"],
		});
	});

	it("a due limit wake with two queued tree messages calls resumeInvestigation whose text ends with those two lines in order and session has claims and delivers containing both", async () => {
		const queued = [
			{ id: "t1", text: "[FROM db #2] result: one", origin: { kind: "child" } },
			{ id: "t2", text: "[FROM api #3] result: two", origin: { kind: "child" } },
		];
		const inbox = {
			queuedTree: vi.fn(async () => queued),
			providerStop: vi.fn(async () => null),
			arrived: vi.fn(async () => {}),
		};
		const h = harness(undefined, inbox);
		const threadId = "thread-limit-tree";
		h.seedThread(threadId, { status: "failed", autoResume: true });
		await h.seedWake(threadId, "limit", {
			state: "pending",
			at: h.now,
			payload: { mode: "usage_limit" },
		});

		await h.svc.process(h.now);

		expect(h.dispatch.resumeInvestigation).toHaveBeenCalledTimes(1);
		const call = h.dispatch.resumeInvestigation.mock.calls[0];
		const text = call[1].text;
		const session = call[7] as { claims?: string[]; delivers?: string[] };
		expect(
			text.endsWith(
				"[FROM db #2] result: one\n\n[FROM api #3] result: two",
			),
		).toBe(true);
		expect(session.claims).toEqual(["t1", "t2"]);
		expect(session.delivers).toContain("t1");
		expect(session.delivers).toContain("t2");
	});

	// An off agent's pending resume ends at once (#1171)
	it("a due pending limit wake on a thread whose harness is in harnessSettings.off ends skipped without resuming and appends gaveUp event", async () => {
		const h = harness();
		h.harnessSettings.off = ["claude-code"];
		const threadId = "thread-off-agent";
		h.seedThread(threadId, {
			status: "failed",
			harness: "claude-code",
			autoResume: true,
		});
		const wake = await h.seedWake(threadId, "limit", {
			state: "pending",
			at: h.now,
			payload: { mode: "usage_limit" },
		});

		await h.svc.process(h.now);

		const row = h.wakes.get(wake.id);
		expect(row?.state).toBe("skipped");
		const payload = JSON.parse(row?.payload ?? "{}") as { skipped?: string };
		expect(payload.skipped).toBe(
			"Claude Code is off. Turn it on in Settings → Agents.",
		);
		expect(h.dispatch.resumeInvestigation).not.toHaveBeenCalled();

		const scheduled = h.events.filter(
			(e) =>
				e.investigationId === threadId && e.body.kind === "resume_scheduled",
		);
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0].body.at).toBeNull();
		expect(scheduled[0].body.gaveUp).toBe(true);
	});

	it.each(["agent", "cron"] as const)("a due %s wake on an idle thread whose agent is off ends skipped and never joins its line", async (kind) => {
		const h = harness();
		h.harnessSettings.off = ["claude-code"];
		h.dispatch.waitInLine.mockResolvedValue(true);
		h.seedThread("thread-off-line", { status: "completed", harness: "claude-code" });
		const wake = await h.seedWake("thread-off-line", kind, { state: "pending", at: h.now, payload: {} });

		await h.svc.process(h.now);

		const row = h.wakes.get(wake.id);
		expect([row?.state, (JSON.parse(row?.payload ?? "{}") as { skipped?: string }).skipped]).toEqual([
			"skipped",
			"Claude Code is off. Turn it on in Settings → Agents.",
		]);
		expect(h.dispatch.waitInLine).not.toHaveBeenCalled();
	});

	it("a due pending limit wake on an off agent's thread with auto-resume off ends skipped too, so turning the agent on later does not send it", async () => {
		const prev = process.env.PRISMALENS_HARNESS;
		delete process.env.PRISMALENS_HARNESS;
		try {
			const h = harness();
			h.harnessSettings.off = ["claude-code"];
			const threadId = "thread-off-agent-no-auto-resume";
			h.seedThread(threadId, {
				status: "failed",
				harness: "claude-code",
				autoResume: false,
			});
			const wake = await h.seedWake(threadId, "limit", {
				state: "pending",
				at: h.now,
				payload: { mode: "usage_limit" },
			});

			await h.svc.process(h.now);

			expect(h.wakes.get(wake.id)?.state).toBe("skipped");
			expect(h.dispatch.resumeInvestigation).not.toHaveBeenCalled();

			// Turned back on, with auto-resume on: the ended wake stays ended.
			h.harnessSettings.off = [];
			h.investigations.get(threadId)!.autoResume = true;
			await h.svc.process(h.now);

			expect(h.wakes.get(wake.id)?.state).toBe("skipped");
			expect(h.dispatch.resumeInvestigation).not.toHaveBeenCalled();
		} finally {
			if (prev === undefined) delete process.env.PRISMALENS_HARNESS;
			else process.env.PRISMALENS_HARNESS = prev;
		}
	});

	it("a due pending limit wake on a thread whose harness is in harnessSettings.off resumes when PRISMALENS_HARNESS names it", async () => {
		const prev = process.env.PRISMALENS_HARNESS;
		process.env.PRISMALENS_HARNESS = "claude-code";
		try {
			const h = harness();
			h.harnessSettings.off = ["claude-code"];
			const threadId = "thread-off-env-override";
			h.seedThread(threadId, {
				status: "failed",
				harness: "claude-code",
				autoResume: true,
			});
			const wake = await h.seedWake(threadId, "limit", {
				state: "pending",
				at: h.now,
				payload: { mode: "usage_limit" },
			});

			await h.svc.process(h.now);

			expect(h.dispatch.resumeInvestigation).toHaveBeenCalledTimes(1);
			const gaveUpEvents = h.events.filter(
				(e) => e.investigationId === threadId && e.body.gaveUp === true,
			);
			expect(gaveUpEvents).toHaveLength(0);
		} finally {
			if (prev !== undefined) {
				process.env.PRISMALENS_HARNESS = prev;
			} else {
				delete process.env.PRISMALENS_HARNESS;
			}
		}
	});

	it("a due pending limit wake on a thread whose harness is not off resumes normally", async () => {
		const h = harness();
		h.harnessSettings.off = [];
		const threadId = "thread-not-off";
		h.seedThread(threadId, {
			status: "failed",
			harness: "claude-code",
			autoResume: true,
		});
		const wake = await h.seedWake(threadId, "limit", {
			state: "pending",
			at: h.now,
			payload: { mode: "usage_limit" },
		});

		await h.svc.process(h.now);

		expect(h.dispatch.resumeInvestigation).toHaveBeenCalledTimes(1);
		const gaveUpEvents = h.events.filter(
			(e) => e.investigationId === threadId && e.body.gaveUp === true,
		);
		expect(gaveUpEvents).toHaveLength(0);
	});


	describe("recordLimit's reset from the agent's own wait", () => {
		const limited = async (failure: Record<string, unknown>) => {
			const h = harness();
			h.seedThread("t1", { status: "failed", harness: "opencode" });
			const row = await h.svc.thread("t1");
			if (!row) throw new Error("no thread");
			await h.svc.recordLimit(row, "Free usage exceeded", { mode: "usage_limit", ...failure });
			const [wake] = [...h.wakes.values()];
			return { h, resetsAt: h.investigations.get("t1")?.limitResetsAt ?? null, wake };
		};

		it("takes the time the agent gave, not its wait counted again from when the turn settled", async () => {
			const { h, resetsAt, wake } = await limited({ retryAfterSeconds: 4363, retryAt: "2026-11-11T13:12:33.000Z" });
			expect(h.now.toISOString()).toBe("2026-11-11T12:00:00.000Z");
			expect(resetsAt?.toISOString()).toBe("2026-11-11T13:12:33.000Z");
			expect(wake?.at.toISOString()).toBe("2026-11-11T13:14:33.000Z");
		});

		it("counts a wait that came without a time from now", async () => {
			const { h, resetsAt } = await limited({ retryAfterSeconds: 4363 });
			expect(resetsAt?.getTime()).toBe(h.now.getTime() + 4_363_000);
		});

		it.each([1e18, 400 * 24 * 60 * 60])("tries again in 30 minutes, with no reset, on a wait of %s seconds", async (retryAfterSeconds) => {
			const { h, resetsAt, wake } = await limited({ retryAfterSeconds });
			expect(resetsAt).toBeNull();
			expect(wake).toMatchObject({ kind: "limit", attempts: 1, at: new Date(h.now.getTime() + 30 * 60_000) });
			expect(JSON.parse(wake?.payload ?? "{}")).toMatchObject({ noTime: true });
		});
	});
});
