// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** "Auto-settle: never", and a quiet thread that still owes work stays out of Settled (#1334 L2). */
import { randomUUID } from "node:crypto";
import type { SettleResponse, ThreadFeed } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { CronService } from "../cron/cron.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";

vi.setConfig({ testTimeout: 7_000 }); // 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();
const DAY = 24 * 60 * 60_000;

beforeAll(async () => {
	// These scenarios drive the passes that can consume their retired cron rows (#1334).
	using cron = vi.spyOn(CronService.prototype, "onModuleInit").mockImplementation(() => {});
	using settle = vi.spyOn(ThreadLifecycleService.prototype, "onModuleInit").mockImplementation(() => {});
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

beforeEach(async () => {
	const prisma = await pl.prisma();
	await prisma.investigation.deleteMany();
	await prisma.setting.deleteMany({ where: { key: "threads.list" } });
});

/** A finished chat thread, last active `days` ago. */
async function thread(title: string, days = 8, over: Record<string, unknown> = {}) {
	const at = new Date(Date.now() - days * DAY);
	const row = await (await pl.prisma()).investigation.create({
		data: {
			id: randomUUID(),
			kind: "chat",
			status: "completed",
			harness: "claude-code",
			title,
			lastTurnOutcome: "answered",
			createdAt: at,
			lastActivityAt: at,
			updatedAt: at,
			lastVisitedAt: new Date(),
			...over,
		},
	});
	return row.id;
}

const setMode = (id: string, mode: "never" | "default") =>
	pl.api<unknown>(`/threads/${id}/auto-settle`, { method: "PUT", body: { mode } });

const feed = () => pl.api<ThreadFeed>("/threads/feed?limit=100");

/** Title → the section it sits in. */
async function sections(): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const unit of (await feed()).units) for (const t of unit.threads) out[t.title ?? t.id] = unit.section;
	return out;
}

const rowOf = async (id: string) => (await feed()).units.flatMap((u) => u.threads).find((t) => t.id === id);

const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });

const cronNames = async (id: string) =>
	(await (await pl.prisma()).cronJob.findMany({ where: { investigationId: id } })).map((c) => c.name);

/** A cron row with nothing left to fire: it makes a thread a settle candidate without being work. */
async function retiredCron(threadId: string) {
	await (await pl.prisma()).cronJob.create({
		data: { investigationId: threadId, name: "spent", schedule: "0 * * * *", prompt: "done", recurring: false, nextAt: null },
	});
}

/** A wake a Stop holds: not outstanding work, and ended by a settle's teardown. */
const heldWake = async (threadId: string) =>
	(await pl.prisma()).threadWake.create({
		data: { investigationId: threadId, kind: "agent", at: new Date(Date.now() + DAY), reason: "held", payload: "{}", stoppedAt: new Date() },
	});
const heldState = async (id: string) =>
	(await (await pl.prisma()).threadWake.findUniqueOrThrow({ where: { id } })).state;

const lifecycle = () => pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;

describe("PUT /threads/{id}/auto-settle (#1334 L2)", () => {
	it("answers the thread's id and mode, the feed row carries it, and neither change moves the thread", async () => {
		const older = await thread("older", 3);
		const newer = await thread("newer", 2);
		const order = async () => (await feed()).units.flatMap((u) => u.threads.map((t) => t.id));
		const before = { order: await order(), updatedAt: (await row(older)).updatedAt };
		expect(before.order).toEqual([newer, older]);
		expect((await rowOf(older))?.autoSettle).toBe("default");

		expect(await setMode(older, "never")).toEqual({ id: older, autoSettle: "never" });
		expect((await rowOf(older))?.autoSettle).toBe("never");
		expect(await order()).toEqual(before.order);
		expect((await row(older)).updatedAt).toEqual(before.updatedAt);

		expect(await setMode(older, "default")).toEqual({ id: older, autoSettle: "default" });
		expect((await rowOf(older))?.autoSettle).toBe("default");
		expect(await order()).toEqual(before.order);
		expect((await row(older)).updatedAt).toEqual(before.updatedAt);
	});

	it("answers NOT_FOUND for an unknown thread", async () => {
		const res = await pl.fetchAs("PUT", `/threads/${randomUUID()}/auto-settle`, { mode: "never" });

		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ code: "NOT_FOUND", message: "Thread not found" });
	});
});

describe("the feed's section for a quiet thread (#1334 L2)", () => {
	it("is settled past 7 days unless it is set to never or still owes work", async () => {
		const prisma = await pl.prisma();
		const later = new Date(Date.now() + DAY);

		await thread("quiet");
		await thread("six days quiet", 6);
		await setMode(await thread("never"), "never");

		const wake = await thread("pending wake");
		await prisma.threadWake.create({
			data: { investigationId: wake, kind: "agent", at: later, reason: "later", payload: "{}" },
		});

		const cron = async (title: string, nextAt: Date | null, pendingSince: Date | null) => {
			const id = await thread(title);
			await prisma.cronJob.create({
				data: { investigationId: id, name: title, schedule: "0 0 * * *", prompt: "p", recurring: false, nextAt, pendingSince },
			});
		};
		await cron("cron with a next fire", later, null);
		await cron("cron fire waiting", null, new Date());
		await cron("retired cron", null, null);

		for (const state of ["active", "disconnected", "ended"]) {
			const id = await thread(`subscription ${state}`);
			const url = `https://github.com/acme/shop/pull/${state.length}${state.charCodeAt(0)}`;
			const pr = await prisma.pullRequest.create({
				data: { investigationId: id, host: "github", url, repo: "acme/shop", number: state.charCodeAt(0), title: state, source: "branch", state: "open", headSha: "c1" },
			});
			await prisma.prSubscription.create({
				data: { investigationId: id, prId: pr.id, url, createdBy: "user", state, spec: "{}", since: new Date() },
			});
		}

		for (const state of ["pending", "approved", "executing", "cancelled"]) {
			const id = await thread(`ask ${state}`);
			await prisma.pendingAction.create({
				data: { callerId: id, rootId: id, tool: "pl_test", args: "{}", requestId: `req-${state}`, state },
			});
		}

		expect(await sections()).toEqual({
			quiet: "settled",
			"six days quiet": "active",
			never: "active",
			"pending wake": "active",
			"cron with a next fire": "active",
			"cron fire waiting": "active",
			"retired cron": "settled",
			"subscription active": "active",
			"subscription disconnected": "active",
			"subscription ended": "settled",
			"ask pending": "active",
			"ask approved": "active",
			"ask executing": "active",
			"ask cancelled": "settled",
		});
	});

	it("follows the settleAfterDays setting", async () => {
		await thread("eight days quiet");
		await pl.api("/threads/settings", { method: "PUT", body: { settleAfterDays: 9 } });
		expect(await sections()).toEqual({ "eight days quiet": "active" });

		await pl.api("/threads/settings", { method: "PUT", body: { settleAfterDays: 8 } });
		expect(await sections()).toEqual({ "eight days quiet": "settled" });
	});

	it("an explicit Settle still puts a never thread in settled, ends its wake once Undo's window closes and keeps its job", async () => {
		const id = await thread("never, settled by hand", 1);
		await setMode(id, "never");
		const prisma = await pl.prisma();
		const later = new Date(Date.now() + DAY);
		await prisma.cronJob.create({
			data: { investigationId: id, name: "scheduled", schedule: "0 * * * *", prompt: "run later", recurring: false, nextAt: later },
		});
		const wake = await prisma.threadWake.create({
			data: { investigationId: id, kind: "agent", at: later, reason: "later", payload: "{}" },
		});

		const { undoUntil } = await pl.api<SettleResponse>(`/threads/${id}/settle`, { method: "POST", body: { settled: true } });
		if (!undoUntil) throw new Error("Settle must return an Undo deadline");
		const deadline = new Date(undoUntil);
		const duringUndo = new Date(deadline.getTime() - 1);
		await pl.resolve<CronService>(CronService)!.tick(duringUndo);
		await lifecycle().teardownDue(duringUndo);
		expect(await sections()).toEqual({ "never, settled by hand": "settled" });
		expect(await cronNames(id)).toEqual(["scheduled"]);
		expect((await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } })).state).toBe("pending");

		await lifecycle().teardownDue(deadline);

		expect(await cronNames(id)).toEqual(["scheduled"]);
		expect((await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } })).state).toBe("cancelled");
	});
});

describe("the quiet auto-settle pass (#1334 L2)", () => {
	it("leaves a never thread's leftovers and ends a default thread's", async () => {
		const kept = await thread("kept");
		await setMode(kept, "never");
		await retiredCron(kept);
		const keptWake = await heldWake(kept);
		const ended = await thread("ended");
		await retiredCron(ended);
		const endedWake = await heldWake(ended);

		await lifecycle().tick(new Date());

		expect(await cronNames(kept)).toEqual(["spent"]);
		expect((await row(kept)).endedNote).toBeNull();
		expect([await heldState(keptWake.id), await heldState(endedWake.id)]).toEqual(["pending", "cancelled"]);
		expect(await cronNames(ended)).toEqual(["spent"]);
	});

	// Seam: `$transaction` is the one point after candidate selection and before the teardown commits.
	it("keeps a thread set to never after it was picked but before the teardown commits", async () => {
		const prisma = await pl.prisma();
		const id = await thread("flipped in the gap");
		await retiredCron(id);
		const held = await heldWake(id);
		const transaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
		let flips = 0;
		const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
			await prisma.investigation.update({ where: { id }, data: { autoSettle: "never" } });
			flips += 1;
			return transaction(...args);
		}) as never);

		await lifecycle().tick(new Date());
		spy.mockRestore();

		// 0 would mean no teardown transaction ran, so the race was never set up.
		expect(flips).toBe(1);
		expect([await cronNames(id), await heldState(held.id)]).toEqual([["spent"], "pending"]);
		expect((await row(id)).endedNote).toBeNull();
	});
});
