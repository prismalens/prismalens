// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { type PendingAsk, ThreadAsksSchema } from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { AsksService } from "../asks/asks.service.js";
import { ThreadStatusService } from "./thread-status.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 185 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

async function createThread(title = "test thread", status = "completed", over: Record<string, unknown> = {}): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status,
			title,
			lastTurnOutcome: "answered",
			...over,
		},
	});
	return row.id;
}

describe("ThreadStatusService (#1101)", () => {
	it("an open tool ask (tool_asks row, status open) makes a completed thread 'approval'", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("completed with tool ask", "completed");
		const now = new Date();
		const askId = randomUUID();

		const askPayload = {
			askId,
			threadId,
			kind: "permission",
			title: "Tool Permission Ask",
			openedAt: now.toISOString(),
			source: { kind: "tool", tool: "test-tool", requestId: "req-1" },
			requiresHost: true,
			permission: {
				toolKind: "execute",
				options: [
					{
						optionId: "opt-1",
						name: "Allow once",
						kind: "allow_once",
					},
				],
			},
		};

		await prisma.toolAsk.create({
			data: {
				askId,
				threadId,
				ask: JSON.stringify(askPayload),
				status: "open",
				openedAt: now,
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({ status: "approval" });
	});

	it("an old ThreadWait row makes nothing wait on a thread (#1101 cat 2, 561805422)", async () => {
		const prisma = await pl.prisma();
		const targetId = await createThread("Target Worker", "running");
		const waiterId = await createThread("Waiter Thread", "completed");
		const now = new Date();
		await prisma.threadWait.create({ data: { waiterId, targetId } });

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: waiterId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(waiterId)).toEqual({ status: "done" });
	});
	it("a PrSubscription gives kind 'pr' with the PR number", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("pr watching thread", "completed");
		const now = new Date();

		const prNumber = 1234;
		const pr = await prisma.pullRequest.create({
			data: {
				investigationId: threadId,
				host: "github",
				url: `https://github.com/acme/repo/pull/${prNumber}`,
				repo: "acme/repo",
				number: prNumber,
				title: "Feature PR",
				source: "branch",
				state: "open",
				headSha: "head123",
			},
		});

		await prisma.prSubscription.create({
			data: {
				investigationId: threadId,
				prId: pr.id,
				url: pr.url,
				createdBy: "user",
				state: "active",
				spec: JSON.stringify({}),
				since: now,
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({
			status: "waiting",
			waitingOn: {
				kind: "pr",
				number: 1234,
				until: "events",
			},
		});
	});

	it("a done thread whose newest PR is open with failing checks reads failed with that PR's number, and a merged one with failing checks stays done (#1193)", async () => {
		const prisma = await pl.prisma();
		const failing = await createThread("pr with failing checks", "completed");
		const merged = await createThread("merged pr with failing checks", "completed");
		const checks = JSON.stringify({ state: "failing", total: 3, failed: 1, pending: 0 });
		const passing = JSON.stringify({ state: "passing", total: 3, failed: 0, pending: 0 });
		const pr = (investigationId: string, number: number, state: string, createdAt: Date, prChecks = checks) =>
			prisma.pullRequest.create({
				data: {
					investigationId,
					host: "github",
					url: `https://github.com/acme/repo/pull/${number}`,
					repo: "acme/repo",
					number,
					source: "branch",
					state,
					headSha: "head123",
					checks: prChecks,
					createdAt,
				},
			});
		// Each thread's older PR reads the other way, so picking the oldest gives the wrong status.
		const older = new Date(Date.now() - 60_000);
		const newer = new Date(Date.now() - 1_000);
		await pr(failing, 76, "merged", older, passing);
		await pr(failing, 77, "open", newer);
		await pr(merged, 79, "open", older);
		await pr(merged, 78, "merged", newer);
		const now = new Date();
		const row = (id: string) => ({ id, status: "completed", awaitingApprovalAt: null, autoPause: null, lastActivityAt: now });

		const statuses = await pl.resolve<ThreadStatusService>(ThreadStatusService)!.statuses([row(failing), row(merged)], now);

		expect([statuses.get(failing), statuses.get(merged)?.status]).toEqual([{ status: "failed", checks: { number: 77 } }, "done"]);
	});

	it("a migrated watch keeps the wait condition it was set with", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("migrated pr watch", "completed");
		const now = new Date();
		const pr = await prisma.pullRequest.create({
			data: {
				investigationId: threadId,
				host: "github",
				url: "https://github.com/acme/repo/pull/1236",
				repo: "acme/repo",
				number: 1236,
				title: "Migrated PR",
				source: "branch",
				state: "open",
			},
		});
		await prisma.prSubscription.create({
			data: {
				investigationId: threadId,
				prId: pr.id,
				url: pr.url,
				createdBy: "agent",
				state: "active",
				spec: JSON.stringify({}),
				legacyUntil: "merged",
				since: new Date(now.getTime() - 3_600_000),
			},
		});
		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses(
			[
				{
					id: threadId,
					status: "completed",
					awaitingApprovalAt: null,
					autoPause: null,
					lastActivityAt: now,
				},
			],
			now,
		);
		expect(statuses.get(threadId)?.waitingOn).toMatchObject({
			kind: "pr",
			number: 1236,
			until: "merged",
		});
	});

	it("a PrSubscription past its expiresAt is no wait, though the expiry pass has not ended it yet", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("expired pr subscription", "completed");
		const now = new Date();
		const pr = await prisma.pullRequest.create({
			data: {
				investigationId: threadId,
				host: "github",
				url: "https://github.com/acme/repo/pull/1235",
				repo: "acme/repo",
				number: 1235,
				title: "Feature PR",
				source: "branch",
				state: "open",
			},
		});
		await prisma.prSubscription.create({
			data: {
				investigationId: threadId,
				prId: pr.id,
				url: pr.url,
				createdBy: "agent",
				state: "active",
				spec: JSON.stringify({}),
				since: new Date(now.getTime() - 13 * 3_600_000),
				expiresAt: new Date(now.getTime() - 60_000),
			},
		});
		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);
		expect(statuses.get(threadId)?.waitingOn).toBeUndefined();
	});

	it("a pending agent ThreadWake gives kind 'wake'", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("agent wake thread", "completed");
		const now = new Date();
		const wakeAt = new Date(now.getTime() + 300_000);

		await prisma.threadWake.create({
			data: {
				investigationId: threadId,
				kind: "agent",
				at: wakeAt,
				reason: "periodic check",
				state: "pending",
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({
			status: "waiting",
			waitingOn: {
				kind: "wake",
				at: wakeAt.toISOString(),
			},
		});
	});

	it("a CronJob gives kind 'cron'", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("cron thread", "completed");
		const now = new Date();
		const nextAt = new Date(now.getTime() + 1800_000);

		await prisma.cronJob.create({
			data: {
				investigationId: threadId,
				name: "test-cron",
				prompt: "run every 30 mins",
				schedule: "*/30 * * * *",
				nextAt,
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "completed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({
			status: "waiting",
			waitingOn: {
				kind: "cron",
				schedule: "*/30 * * * *",
				nextAt: nextAt.toISOString(),
			},
		});
	});

	it("a pending limit wake on a failed thread gives 'limited'", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("limit wake thread", "failed");
		const now = new Date();

		await prisma.threadWake.create({
			data: {
				investigationId: threadId,
				kind: "limit",
				at: now,
				reason: "rate limit reached",
				state: "pending",
				payload: JSON.stringify({ mode: "rate_limited" }),
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "failed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({
			status: "limited",
			mode: "rate_limited",
		});
	});

	it("a thread deleted while its limit wakes are read leaves every other thread's status intact (an attention scan threw on it)", async () => {
		const prisma = await pl.prisma();
		const now = new Date();
		const [gone, kept] = [await createThread("deleted mid-read", "failed"), await createThread("kept", "failed")];
		for (const id of [gone, kept])
			await prisma.threadWake.create({
				data: { investigationId: id, kind: "limit", at: now, reason: "rate limit reached", state: "pending", payload: JSON.stringify({ mode: "rate_limited" }) },
			});
		// Prisma reads a nested relation with a second query; a delete between the two returns it as null.
		const wakes = prisma.threadWake;
		const read = wakes.findMany.bind(wakes);
		let limitReads = 0;
		const spy = vi.spyOn(wakes, "findMany").mockImplementation((async (args: Parameters<typeof read>[0] & { where?: { kind?: unknown; investigationId?: { in?: string[] } } }) => {
			const rows = (await read(args)) as Record<string, unknown>[];
			// A background scan reads the limit wakes too; only this test's own read is the one to cut.
			if (args?.where?.kind !== "limit" || args.where.investigationId?.in?.join() !== [gone, kept].join()) return rows;
			limitReads += 1;
			await prisma.investigation.delete({ where: { id: gone } });
			return rows.map((r) => (r.investigationId === gone && "investigation" in r ? { ...r, investigation: null } : r));
		}) as never);
		try {
			const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
			const statuses = await service.statuses(
				[gone, kept].map((id) => ({ id, status: "failed", awaitingApprovalAt: null, autoPause: null, lastActivityAt: now })),
				now,
			);
			expect(limitReads).toBe(1);
			expect(statuses.get(kept)).toEqual({ status: "limited", mode: "rate_limited" });
		} finally {
			spy.mockRestore();
		}
	});

	it("a skipped limit wake with payload {blocked:true,mode:'key_rejected'} gives 'blocked'", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("blocked limit wake thread", "failed");
		const now = new Date();

		await prisma.threadWake.create({
			data: {
				investigationId: threadId,
				kind: "limit",
				at: now,
				reason: "key rejected",
				state: "skipped",
				payload: JSON.stringify({ blocked: true, mode: "key_rejected" }),
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const statuses = await service.statuses([
			{
				id: threadId,
				status: "failed",
				awaitingApprovalAt: null,
				autoPause: null,
				lastActivityAt: now,
			},
		], now);

		expect(statuses.get(threadId)).toEqual({
			status: "blocked",
			mode: "key_rejected",
		});
	});

	it("openAsks returns the tool ask with ended:false", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("tool ask open thread", "completed");
		const now = new Date();
		const askId = randomUUID();

		const askPayload = {
			askId,
			threadId,
			kind: "permission",
			title: "Tool Permission Ask",
			openedAt: now.toISOString(),
			source: { kind: "tool", tool: "test-tool", requestId: "req-open" },
			requiresHost: true,
			permission: {
				toolKind: "execute",
				options: [
					{
						optionId: "opt-1",
						name: "Allow once",
						kind: "allow_once",
					},
				],
			},
		};

		await prisma.toolAsk.create({
			data: {
				askId,
				threadId,
				ask: JSON.stringify(askPayload),
				status: "open",
				openedAt: now,
			},
		});

		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const threadAsks = await service.openAsks();
		const item = threadAsks.asks.find((a: any) => a.ask.askId === askId);

		expect(item?.ended).toBe(false);
	});

	it("GET /threads/asks lists a thread waiting on a 528-character title, whole, beside one waiting on a short title", async () => {
		const prisma = await pl.prisma();
		const waiting = async (title: string) => {
			const threadId = await createThread("waiting on a permission", "running", {
				awaitingApprovalAt: new Date(),
			});
			const askId = randomUUID();
			await prisma.investigationEvent.create({
				data: {
					investigationId: threadId,
					seq: 1,
					branchId: "run",
					event: JSON.stringify({
						runId: threadId,
						branchId: "run",
						path: [],
						label: null,
						ts: new Date().toISOString(),
						seq: 1,
						kind: "permission_ask",
						askId,
						title,
						detail: null,
						toolKind: "execute",
					}),
				},
			});
			return { askId, title };
		};
		const long = await waiting(`kubectl -n prod get pods -o json | ${"x".repeat(493)}`);
		const short = await waiting("ls");
		expect(long.title).toHaveLength(528);

		const res = await pl.fetchRaw("/threads/asks");
		const body = await res.text();

		expect([res.status, res.status === 200 ? "" : body]).toEqual([200, ""]);
		const listed = ThreadAsksSchema.parse(JSON.parse(body)).asks.map((a) => a.ask);
		for (const { askId, title } of [long, short])
			expect(listed.filter((a) => a.askId === askId).map((a) => a.title)).toEqual([title]);
	});

	describe("one ask the list cannot serve", () => {
		// Each refused ask is logged once, by whichever reads it first: the list or a background scan.
		let warned: string[] = [];
		let warn: { mockRestore(): void };
		beforeEach(() => {
			warned = [];
			warn = vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
				warned.push(String(message));
			});
		});
		afterEach(() => warn.mockRestore());

		const SECRET = "deploy --token hunter2";
		const toolAsk = async (threadId: string, over: Record<string, unknown> = {}) => {
			const askId = randomUUID();
			await (await pl.prisma()).toolAsk.create({
				data: {
					askId,
					threadId,
					ask: JSON.stringify({
						askId,
						threadId,
						kind: "permission",
						title: "Start a thread",
						openedAt: new Date().toISOString(),
						source: { kind: "tool", tool: "pl_thread_start", requestId: "req" },
						requiresHost: true,
						permission: { toolKind: "execute", options: [] },
						...over,
					}),
					status: "open",
				},
			});
			return askId;
		};
		const UNSHOWN = "This request couldn't be shown. Deny it to close it.";
		/** The list over HTTP, cut to `ids`. */
		async function listed(ids: string[]) {
			const res = await pl.fetchRaw("/threads/asks");
			const body = await res.text();
			expect([res.status, res.status === 200 ? "" : body]).toEqual([200, ""]);
			const asks = ThreadAsksSchema.parse(JSON.parse(body)).asks.map((a) => a.ask);
			return Object.fromEntries(asks.filter((a) => ids.includes(a.askId)).map((a) => [a.askId, a.title]));
		}
		const answer = (threadId: string, askId: string, decision: "approve" | "deny") =>
			pl.api<{ outcome: string }>(`/threads/${threadId}/asks/${askId}`, {
				method: "POST",
				body: { askId, answer: { kind: "permission", decision, scope: "once" } },
			});
		const statusOf = async (threadId: string) =>
			(await pl.resolve<ThreadStatusService>(ThreadStatusService)!.byIds([threadId])).statuses[threadId];

		it("a stored tool ask of a refused shape is listed as one that couldn't be shown and named in the log, beside its thread's and another thread's asks", async () => {
			const threadId = await createThread("two tool asks");
			const bad = await toolAsk(threadId, { title: { text: SECRET } });
			const beside = await toolAsk(threadId);
			const elsewhere = await toolAsk(await createThread("one tool ask"));

			const titles = await listed([bad, beside, elsewhere]);

			expect(titles).toEqual({ [bad]: UNSHOWN, [beside]: "Start a thread", [elsewhere]: "Start a thread" });
			expect(warned).toEqual([`Ask ${bad} of thread ${threadId} cannot be shown: title (invalid_type)`]);
		});

		it("an ask the route's contract refuses is listed as one that couldn't be shown and named in the log, beside another thread's ask", async () => {
			const threadId = await createThread("a refused ask");
			const bad = await toolAsk(threadId);
			const good = await toolAsk(await createThread("a good ask"));
			const service = pl.resolve<AsksService>(AsksService)!;
			const real = service.pending.bind(service);
			const pending = vi.spyOn(service, "pending").mockImplementation(async (id, known) => {
				const asks = await real(id, known);
				return id === threadId ? asks.map((a) => ({ ...a, openedAt: SECRET }) as PendingAsk) : asks;
			});

			const titles = await listed([bad, good]).finally(() => pending.mockRestore());

			expect(titles).toEqual({ [bad]: UNSHOWN, [good]: "Start a thread" });
			expect(warned).toEqual([`Ask ${bad} of thread ${threadId} cannot be shown: openedAt (invalid_format)`]);
		});

		it("an ask that couldn't be shown keeps its finished thread waiting, refuses Allow, and Deny closes it", async () => {
			const threadId = await createThread("only a refused ask");
			const bad = await toolAsk(threadId, { kind: "riddle" });
			expect(await statusOf(threadId)).toEqual({ status: "approval" });

			await expect(answer(threadId, bad, "approve")).rejects.toThrow("This request couldn't be shown, so it can only be denied.");
			expect(await statusOf(threadId)).toEqual({ status: "approval" });

			expect(await answer(threadId, bad, "deny")).toEqual({ outcome: "denied" });
			const row = await (await pl.prisma()).toolAsk.findUniqueOrThrow({ where: { askId: bad } });
			expect([row.status, row.outcome]).toEqual(["closed", "denied"]);
			expect(await statusOf(threadId)).toEqual({ status: "done" });
		});
	});
});

describe("a new turn is not quiet from the turn before", () => {
	const min = (n: number) => new Date(Date.parse("2026-03-01T12:00:00Z") - n * 60_000);
	const now = min(0);
	const quietFor13 = { status: "working", quietSince: min(13).toISOString() };

	/** A live thread whose last event is `last` minutes old, with its turn's job. */
	async function read(last: number, job: { status: string; runAt: Date; claimedAt: Date | null }) {
		const status = job.status === "running" ? "running" : "pending";
		const id = await createThread("next turn", status);
		const prisma = await pl.prisma();
		await prisma.job.create({ data: { investigationId: id, payload: "{}", ...job } });
		const service = pl.resolve<ThreadStatusService>(ThreadStatusService)!;
		const rows = [{ id, status, awaitingApprovalAt: null, autoPause: null, lastActivityAt: min(last) }];
		return (await service.statuses(rows, now)).get(id);
	}

	it("a message just queued, or a turn just taken after a long wait, counts from that", async () => {
		expect(await read(13, { status: "pending", runAt: min(0), claimedAt: null })).toEqual({ status: "working" });
		expect(await read(30, { status: "running", runAt: min(20), claimedAt: min(1) })).toEqual({ status: "working" });
	});

	it("a turn with nothing for 13 min since it started is quiet for 13 min", async () => {
		expect(await read(40, { status: "pending", runAt: min(13), claimedAt: null })).toEqual(quietFor13);
		expect(await read(40, { status: "running", runAt: min(20), claimedAt: min(13) })).toEqual(quietFor13);
		expect(await read(13, { status: "running", runAt: min(40), claimedAt: min(30) })).toEqual(quietFor13);
	});

	it("a job held for a later time, or one that already ended, does not move the count", async () => {
		expect(await read(13, { status: "pending", runAt: min(-60), claimedAt: null })).toEqual(quietFor13);
		expect(await read(13, { status: "succeeded", runAt: min(0), claimedAt: min(0) })).toEqual(quietFor13);
	});
});
