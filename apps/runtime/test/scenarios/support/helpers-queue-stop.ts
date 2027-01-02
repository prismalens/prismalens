// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What the queue, stop and restart scenarios do past the API, named for what each means.
 * App code is imported late: a static import would read the config before a spec has set its home.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CanonicalEvent } from "@prismalens/wire";
import Database from "better-sqlite3";
import { vi } from "vitest";
import { redeem } from "./device.js";
import type { ScenarioApp } from "./scenario-app.js";

type Services = ReturnType<ScenarioApp["running"]>;
type Dispatch = Services["dispatch"];
type ThreadRuns = Services["threadRuns"];
type Said = Parameters<Dispatch["sendMessage"]>[1];
type Sender = Parameters<Dispatch["sendNow"]>[2];

// Reaches into: ScenarioApp's lookup of a built service.
function built<T>(pl: ScenarioApp, type: unknown): T {
	const service = pl.resolve<T>(type);
	if (!service) throw new Error("PrismaLens builds no such service");
	return service;
}

// Reaches into: the dispatch service.
const dispatchOf = (pl: ScenarioApp) => pl.running().dispatch;

// ---- Rows as stored ----

/** Reaches into: the `threads` table. */
export const readThreadRow = async (pl: ScenarioApp, id: string) =>
	(await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });

/** Reaches into: the `jobs` table. */
export const readJob = async (pl: ScenarioApp, threadId: string) =>
	(await pl.prisma()).job.findUniqueOrThrow({ where: { threadId } });

/** Reaches into: the `jobs` table. */
export const findJob = async (pl: ScenarioApp, threadId: string) =>
	(await pl.prisma()).job.findUnique({ where: { threadId } });

/** Reaches into: the `jobs` table. */
export const readJobStatuses = async (pl: ScenarioApp, threadId: string) =>
	(
		await (
			await pl.prisma()
		).job.findMany({ where: { threadId }, select: { status: true } })
	).map((j) => j.status);

/** Reaches into: the `thread_events` table. */
export async function readStoredEvents(
	pl: ScenarioApp,
	threadId: string,
): Promise<CanonicalEvent[]> {
	const rows = await (await pl.prisma()).threadEvent.findMany({
		where: { threadId },
		orderBy: { seq: "asc" },
	});
	return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

/** Read from the database file, whichever process is writing it. Reaches into: config and `thread_events`. */
export async function readEventsFromDisk(
	threadId: string,
): Promise<CanonicalEvent[]> {
	const { getConfig } = await import("../../../src/host/config/index.js");
	const db = new DatabaseSync(
		getConfig().PRISMALENS_DB_URL.replace(/^file:/, ""),
		{ readOnly: true },
	);
	try {
		return db
			.prepare(
				"SELECT event FROM thread_events WHERE threadId = ? ORDER BY seq",
			)
			.all(threadId)
			.map((r) => JSON.parse(r.event as string) as CanonicalEvent);
	} finally {
		db.close();
	}
}

/** Reaches into: the `thread_wakes` table. */
export const readWake = async (pl: ScenarioApp, id: string) =>
	(await pl.prisma()).threadWake.findUniqueOrThrow({ where: { id } });

/** Reaches into: the `thread_wakes` table. */
export const findPrWake = async (
	pl: ScenarioApp,
	threadId: string,
	after?: string,
) =>
	(await pl.prisma()).threadWake.findFirst({
		where: {
			threadId,
			kind: "pr_status",
			state: "pending",
			...(after ? { id: { not: after } } : {}),
		},
	});

/** Reaches into: the `thread_wakes` table. */
export const readPendingLimitWake = async (pl: ScenarioApp, threadId: string) =>
	(await pl.prisma()).threadWake.findFirstOrThrow({
		where: { threadId, kind: "limit", state: "pending" },
	});

/** Reaches into: the `cron_jobs` table. */
export const scheduleIsHeld = async (pl: ScenarioApp, id: string) =>
	(await (await pl.prisma()).cronJob.findUniqueOrThrow({ where: { id } }))
		.stoppedAt !== null;

/** Reaches into: the `queue_items` table. */
export const readWaitingRows = async (pl: ScenarioApp, threadId: string) =>
	(await pl.prisma()).queueItem.findMany({
		where: { threadId, state: "waiting" },
	});

/** Reaches into: the `thread_waits` table. */
export const readWaitsOf = async (pl: ScenarioApp, waiterId: string) =>
	(await pl.prisma()).threadWait.findMany({ where: { waiterId } });

// ---- State written straight to the database ----

/** Reaches into: the `settings` table, past what the settings route accepts. */
export async function allowAgentsToStartThreads(
	pl: ScenarioApp,
): Promise<void> {
	const value = JSON.stringify({
		agentsStartThreads: "allow",
		children: 20,
		perTree: 50,
		turnsPerDay: 10_000,
		pairPerDay: 1_000,
	});
	await (await pl.prisma()).setting.upsert({
		where: { key: "threads.tree" },
		create: { key: "threads.tree", value },
		update: { value },
	});
}

/** `from` has had a message from `to`, so it may send to it. Reaches into: `thread_messages`. */
export async function recordMessageHeard(
	pl: ScenarioApp,
	from: string,
	to: string,
): Promise<void> {
	await (await pl.prisma()).threadMessage.create({
		data: {
			rootId: from,
			fromId: to,
			toId: from,
			type: "message",
			text: "hello",
			mode: "queue",
			requestId: randomUUID(),
			state: "delivered",
		},
	});
}

/** Reaches into: `thread_messages`. */
export async function queueThreadMessage(
	pl: ScenarioApp,
	to: string,
	text: string,
): Promise<void> {
	await (await pl.prisma()).threadMessage.create({
		data: {
			rootId: to,
			fromId: randomUUID(),
			toId: to,
			type: "message",
			text,
			state: "queued",
			requestId: randomUUID(),
		},
	});
}

/** Reaches into: `queue_items`. */
export async function ageWaitingMessages(
	pl: ScenarioApp,
	threadId: string,
	ms: number,
): Promise<void> {
	await (await pl.prisma()).queueItem.updateMany({
		where: { threadId },
		data: { createdAt: new Date(Date.now() - ms) },
	});
}

/** A wake the thread's agent set. Reaches into: `thread_wakes`. */
export async function addAgentWake(
	pl: ScenarioApp,
	threadId: string,
	at: string,
): Promise<string> {
	const wake = await (await pl.prisma()).threadWake.create({
		data: { threadId, kind: "agent", at: new Date(at), reason: "later" },
	});
	return wake.id;
}

/** A schedule on the thread, not due for years. Reaches into: `cron_jobs`. */
export async function addFarSchedule(
	pl: ScenarioApp,
	threadId: string,
): Promise<string> {
	const job = await (await pl.prisma()).cronJob.create({
		data: {
			threadId,
			name: "rates",
			prompt: "read the rates",
			schedule: "0 0 1 1 *",
			nextAt: new Date("2099-01-01T00:00:00Z"),
		},
	});
	return job.id;
}

/** Reaches into: `cron_jobs`. */
export async function addDueSchedule(
	pl: ScenarioApp,
	threadId: string,
	prompt: string,
): Promise<void> {
	await (await pl.prisma()).cronJob.create({
		data: {
			threadId,
			name: "nightly",
			prompt,
			schedule: "0 * * * *",
			recurring: true,
			nextAt: new Date(Date.now() - 1_000),
		},
	});
}

/** Makes the thread a scheduled run's. Reaches into: `schedules` and `threads`. */
export async function makeScheduledRun(
	pl: ScenarioApp,
	threadId: string,
): Promise<void> {
	const db = await pl.prisma();
	const schedule = await db.schedule.create({
		data: {
			name: "nightly",
			brief: "Look.",
			recurrence: "{}",
			harness: "opencode",
			bindingsHash: "h",
			enabled: false,
		},
	});
	await db.thread.update({
		where: { id: threadId },
		data: { scheduleId: schedule.id },
	});
}

/** The agent went on working: `count` more steps on the record. Reaches into: `thread_events`. */
export async function appendStoredSteps(
	pl: ScenarioApp,
	id: string,
	count: number,
): Promise<void> {
	const db = await pl.prisma();
	const last = await db.threadEvent.findFirstOrThrow({
		where: { threadId: id },
		orderBy: { ordinal: "desc" },
	});
	const step = {
		kind: "agent_step",
		runId: id,
		branchId: last.branchId,
		path: [],
		label: null,
	};
	await db.threadEvent.createMany({
		data: Array.from({ length: count }, (_, n) => {
			const seq = last.seq + 1 + n;
			const event = {
				...step,
				seq,
				ts: new Date().toISOString(),
				text: `step ${n}`,
			};
			return {
				threadId: id,
				branchId: last.branchId,
				seq,
				event: JSON.stringify(event),
			};
		}),
	});
}

/** A failed thread whose Send now was stored and not yet acted on. Reaches into: `threads` and `queue_items`. */
export async function storeSendNowOnFailedThread(
	pl: ScenarioApp,
	threadId: string,
	messageId: string,
): Promise<void> {
	const db = await pl.prisma();
	await db.thread.update({
		where: { id: threadId },
		data: { status: "failed", endReason: "interrupted" },
	});
	await db.queueItem.update({
		where: { id: messageId },
		data: {
			how: "interrupt",
			nowOrder: 1,
			nowBy: JSON.stringify({ kind: "person" }),
			passesHold: true,
		},
	});
}

/** Reaches into: `threads`. */
export async function pauseLine(
	pl: ScenarioApp,
	threadId: string,
): Promise<void> {
	await (await pl.prisma()).thread.update({
		where: { id: threadId },
		data: { pausedAt: new Date(), pausedCause: "stop" },
	});
}

/** Ties the stored line holding `text` to a queued message. Reaches into: `thread_events`. */
export async function linkStoredLineToMessage(
	pl: ScenarioApp,
	threadId: string,
	text: string,
	messageId: string,
) {
	const db = await pl.prisma();
	const line = await db.threadEvent.findFirstOrThrow({
		where: { threadId, event: { contains: `"text":"${text}"` } },
	});
	await db.threadEvent.update({
		where: { id: line.id },
		data: { event: JSON.stringify({ ...JSON.parse(line.event), messageId }) },
	});
}

/** Reaches into: `thread_wakes`. */
export async function draftOnWake(
	pl: ScenarioApp,
	wake: { id: string; payload: string | null },
	message: string,
) {
	await (await pl.prisma()).threadWake.update({
		where: { id: wake.id },
		data: {
			payload: JSON.stringify({ ...JSON.parse(wake.payload ?? "{}"), message }),
		},
	});
}

/** A finished thread on a pull request's branch, subscribed to it. Reaches into: repository, thread and PR tables. */
export async function seedPrSubscribedThread(pl: ScenarioApp, now: Date) {
	const { defaultSpec } = await import("@prismalens/wire");
	const prisma = await pl.prisma();
	await prisma.repository.create({
		data: {
			id: "repo-shop",
			fullName: "acme/shop",
			sourceKind: "url",
			url: "https://github.com/acme/shop.git",
		},
	});
	const thread = await prisma.thread.create({
		data: {
			status: "completed",
			harness: "claude-code",
			title: "PR test thread",
			lastTurnOutcome: "answered",
			workspace: JSON.stringify({
				layout: "single",
				cwd: pl.workspace,
				repos: [
					{
						name: "repo",
						dir: pl.workspace,
						sourceKind: "url",
						url: "https://github.com/acme/shop.git",
						subPath: null,
						connectionId: null,
						head: "c111111",
						branch: "fix-bug",
						services: [],
					},
				],
			}),
		},
	});
	const pr = await prisma.pullRequest.create({
		data: {
			threadId: thread.id,
			repositoryId: "repo-shop",
			host: "github",
			url: "https://github.com/acme/shop/pull/123",
			repo: "acme/shop",
			number: 123,
			title: "Fix bug",
			source: "branch",
			state: "open",
			headSha: "c111111",
		},
	});
	await prisma.prSubscription.create({
		data: {
			threadId: thread.id,
			prId: pr.id,
			url: pr.url,
			createdBy: "user",
			state: "active",
			spec: JSON.stringify(defaultSpec("user")),
			since: new Date(now.getTime() - 10_000),
		},
	});
	await prisma.prPoll.create({
		data: {
			url: pr.url,
			nextPollAt: now,
			cursor: JSON.stringify({ v: 1, parts: ["checks", "threads"] }),
		},
	});
	return thread;
}

/** The job that names the turn a thread runs now. Reaches into: `jobs`. */
export async function setRunningTurn(
	pl: ScenarioApp,
	id: string,
	turnId: string,
	status = "running",
): Promise<void> {
	const payload = JSON.stringify({ threadId: id, turn: { id: turnId } });
	const claimedAt = status === "running" ? new Date() : null;
	await (await pl.prisma()).job.upsert({
		where: { threadId: id },
		create: { threadId: id, payload, status, claimedAt },
		update: { payload, status, claimedAt },
	});
}

// ---- Dispatch, wakes and restarts ----

/** Makes this process read as long-running, so its stop is not a boot loop. Reaches into: the runtime lifecycle. */
export const countAsLongRunning = (pl: ScenarioApp) =>
	pl.ranSince(new Date(Date.now() - 10 * 60_000));

/** One dispatch pass. Reaches into: the dispatcher. */
export const runDispatchPass = (pl: ScenarioApp) => pl.tick();

/** Dispatch takes nothing until `restore`. Reaches into: dispatch's admission. */
export async function pauseDispatch(pl: ScenarioApp) {
	const admission = await pl.admission();
	admission.drain();
	return { restore: () => admission.restore() };
}

/** Lets dispatch take work again. Reaches into: dispatch's admission. */
export const resumeDispatch = async (pl: ScenarioApp) =>
	(await pl.admission()).restore();

/** Moves the thread's jobs to `at`. Reaches into: `jobs`. */
export async function setJobsDueAt(
	pl: ScenarioApp,
	threadId: string,
	at: Date,
): Promise<void> {
	await (await pl.prisma()).job.updateMany({
		where: { threadId },
		data: { runAt: at },
	});
}

/** Runs the thread's pending job now, without its catch-up wait. Reaches into: `jobs` and the dispatcher. */
export async function runPendingJobNow(
	pl: ScenarioApp,
	threadId: string,
): Promise<void> {
	await (await pl.prisma()).job.updateMany({
		where: { threadId, status: "pending" },
		data: { runAt: new Date() },
	});
	await pl.tick();
}

/** One wake pass as of `at`. Reaches into: the session lifecycle. */
export const runWakePass = async (pl: ScenarioApp, at: Date) =>
	(await pl.sessions()).process(at);

/** Reaches into: the thread tree's drain. */
export const deliverThreadMessages = (pl: ScenarioApp) =>
	pl.running().threadTree.drain();

/** Reaches into: the thread tree's tick. */
export const runThreadTreePass = (pl: ScenarioApp) =>
	pl.running().threadTree.tick();

/** One poll of the subscribed pull requests, with remotes read again. Reaches into: both PR services. */
export async function pollPullRequests(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	const { PrSubscriptionsService } = await import(
		"../../../src/threads/pr-subscriptions/pr-subscriptions.service.js"
	);
	const { PullRequestsService } = await import(
		"../../../src/threads/pull-requests.service.js"
	);
	built<InstanceType<typeof PullRequestsService>>(
		pl,
		PullRequestsService,
	).forgetRemotes();
	await built<InstanceType<typeof PrSubscriptionsService>>(
		pl,
		PrSubscriptionsService,
	).tick(at);
}

// ---- The message queue ----

/** A message from a sender that is not this request's person. Reaches into: dispatch. */
export const queueMessageFrom = (
	pl: ScenarioApp,
	threadId: string,
	said: Said,
) => dispatchOf(pl).sendMessage(threadId, said, "queue");

/** Send now on behalf of `sender`. Reaches into: dispatch. */
export const sendNowAs = (
	pl: ScenarioApp,
	threadId: string,
	messageId: string,
	sender: Sender,
) => dispatchOf(pl).sendNow(threadId, messageId, sender);

// Reaches into: the thread queue service.
async function queueService(pl: ScenarioApp) {
	const { ThreadQueue } = await import(
		"../../../src/threads/queue/thread-queue.js"
	);
	return built<InstanceType<typeof ThreadQueue>>(pl, ThreadQueue);
}
type Queue = Awaited<ReturnType<typeof queueService>>;

/** Puts a message straight into the stored line. Reaches into: the thread queue and a database transaction. */
export async function addToLine(
	pl: ScenarioApp,
	message: Parameters<Queue["add"]>[1],
) {
	const queue = await queueService(pl);
	return (await pl.prisma()).$transaction((tx) => queue.add(tx, message));
}

/** Reaches into: the thread queue. */
export const claimQueued = async (
	pl: ScenarioApp,
	...args: Parameters<Queue["claim"]>
) => (await queueService(pl)).claim(...args);

/** Reaches into: the thread queue. */
export const endQueuedTurn = async (
	pl: ScenarioApp,
	...args: Parameters<Queue["ended"]>
) => (await queueService(pl)).ended(...args);

/** Reaches into: the thread queue. */
export const readQueuedMessage = async (pl: ScenarioApp, id: string) =>
	(await queueService(pl)).item(id);

/** Reaches into: the attachments folder. */
export async function storeAttachmentFile(
	id: string,
	content: string,
): Promise<void> {
	const { attachmentsDir } = await import(
		"../../../src/threads/runs/attachments.service.js"
	);
	mkdirSync(attachmentsDir(), { recursive: true });
	writeFileSync(join(attachmentsDir(), id), content);
}

/** Counts the reads of the queue's rows. Reaches into: the database client. */
export async function spyOnQueueReads(pl: ScenarioApp) {
	const { queueItem } = await pl.prisma();
	return (["groupBy", "findMany"] as const).map((name) =>
		vi.spyOn(queueItem, name),
	);
}

// ---- Holding the app at one step ----

/** Runs `around` in place of the next time a thread's line is held. Reaches into: dispatch. */
export function aroundNextLineHold(
	pl: ScenarioApp,
	around: (
		hold: () => ReturnType<Dispatch["holdLine"]>,
	) => ReturnType<Dispatch["holdLine"]>,
) {
	const dispatch = dispatchOf(pl);
	const holdLine = dispatch.holdLine.bind(dispatch);
	return vi
		.spyOn(dispatch, "holdLine")
		.mockImplementationOnce((...args) => around(() => holdLine(...args)));
}

/** Runs `around` in place of the next time a Stop is marked. Reaches into: the thread runs service. */
export function aroundNextStopMark(
	pl: ScenarioApp,
	around: (
		mark: () => ReturnType<ThreadRuns["markStopRequested"]>,
	) => ReturnType<ThreadRuns["markStopRequested"]>,
) {
	const { threadRuns } = pl.running();
	const mark = threadRuns.markStopRequested.bind(threadRuns);
	return vi
		.spyOn(threadRuns, "markStopRequested")
		.mockImplementationOnce((...args) => around(() => mark(...args)));
}

/** Runs `before` ahead of the next message dispatch is handed. Reaches into: dispatch. */
export function beforeNextSend(pl: ScenarioApp, before: () => Promise<void>) {
	const dispatch = dispatchOf(pl);
	const sendMessage = dispatch.sendMessage.bind(dispatch);
	return vi
		.spyOn(dispatch, "sendMessage")
		.mockImplementationOnce(async (...args) => {
			await before();
			return sendMessage(...args);
		});
}

/** Records what dispatch is asked to send, and sends none of it. Reaches into: dispatch. */
export const captureSends = (pl: ScenarioApp) =>
	vi.spyOn(dispatchOf(pl), "sendMessage").mockResolvedValue("queued");

/** A cancel reads as reaching a running turn, with no agent behind it. Reaches into: dispatch. */
export const pretendCancelReaches = (pl: ScenarioApp) =>
	vi.spyOn(dispatchOf(pl), "requestCancel").mockReturnValue(true);

/** Runs `after` once the next read of other threads returns. Reaches into: the thread facts service. */
export function afterNextThreadRead(
	pl: ScenarioApp,
	after: () => Promise<unknown>,
) {
	const facts = pl.running().threadFacts;
	const byIds = facts.byIds.bind(facts);
	return vi.spyOn(facts, "byIds").mockImplementationOnce(async (...args) => {
		const got = await byIds(...args);
		await after();
		return got;
	});
}

/** Runs `around` in place of each write that settles a follow-up. Reaches into: the thread runs service. */
export function aroundFollowUpSettle(
	pl: ScenarioApp,
	around: (
		threadId: string,
		settle: () => ReturnType<ThreadRuns["settleFollowUp"]>,
	) => ReturnType<ThreadRuns["settleFollowUp"]>,
) {
	const { threadRuns } = pl.running();
	const settle = threadRuns.settleFollowUp.bind(threadRuns);
	return vi
		.spyOn(threadRuns, "settleFollowUp")
		.mockImplementation((...args) => around(args[0], () => settle(...args)));
}

/** Runs `seen` inside the write that asks whether a thread's line goes on; answers its undo. Reaches into: thread runs. */
export function duringLineCheck(
	pl: ScenarioApp,
	seen: (threadId: string) => void,
) {
	const { threadRuns } = pl.running();
	const { lineGoesOn } = threadRuns;
	threadRuns.lineGoesOn = async (tx, thread) => {
		seen(thread);
		return lineGoesOn(tx, thread);
	};
	return () => {
		threadRuns.lineGoesOn = lineGoesOn;
	};
}

/** Runs `after` once each of a run's own writes lands. Reaches into: the thread runs service. */
export function afterEachRunWrite(
	pl: ScenarioApp,
	after: (threadId: unknown) => Promise<void>,
) {
	const { threadRuns } = pl.running();
	return (
		[
			"writeResultWithRelations",
			"updateStatusInternal",
			"settleFollowUp",
		] as const
	).map((name) => {
		const write = (
			threadRuns[name] as (...args: unknown[]) => Promise<unknown>
		).bind(threadRuns);
		return vi.spyOn(threadRuns, name).mockImplementation((async (
			...args: unknown[]
		) => {
			const written = await write(...args);
			await after(args[0]);
			return written;
		}) as never);
	});
}

/** Runs `before` while dispatch works out what a sent message waits for. Reaches into: dispatch. */
export function beforeWaitNote(
	pl: ScenarioApp,
	before: (threadId: string) => Promise<void>,
) {
	const dispatch = dispatchOf(pl);
	const waitsFor = dispatch.waitsFor.bind(dispatch);
	return vi.spyOn(dispatch, "waitsFor").mockImplementation(async (id) => {
		await before(id);
		return waitsFor(id);
	});
}

/** The next read of this queued message says it still waits. Reaches into: dispatch's private queue. */
export async function readAsStillWaitingOnce(
	pl: ScenarioApp,
	id: string,
): Promise<void> {
	const queue = dispatchOf(pl)["queue"];
	if (!queue) throw new Error("no thread queue");
	const row = await queue.item(id);
	vi.spyOn(queue, "item").mockResolvedValueOnce(
		row && { ...row, state: "waiting" },
	);
}

/** The next turn is refused before it starts. Reaches into: dispatch and its refusal type. */
export async function refuseNextTurn(pl: ScenarioApp, why: string) {
	const { FollowUpRefused } = await import(
		"../../../src/threads/dispatch/job-store.js"
	);
	return vi
		.spyOn(dispatchOf(pl), "borrowedCheckouts")
		.mockRejectedValueOnce(new FollowUpRefused(why));
}

/** Runs `gate` before each admission goes in. Reaches into: dispatch. */
export function gateAdmission(
	pl: ScenarioApp,
	gate: (threadId: string) => Promise<void>,
) {
	const dispatch = dispatchOf(pl);
	const admit = dispatch.withAdmission.bind(dispatch);
	return vi
		.spyOn(dispatch, "withAdmission")
		.mockImplementation(async (id, work) => {
			await gate(id);
			return admit(id, work);
		});
}

/** The next resume dies before its admission. Reaches into: dispatch. */
export const failNextResume = (pl: ScenarioApp, why: string) =>
	vi
		.spyOn(dispatchOf(pl), "resumeThread")
		.mockRejectedValueOnce(new Error(why));

/** The next job enqueue throws. Reaches into: the job store. */
export async function failNextJobEnqueue(why: string) {
	const { PrismaJobStore } = await import(
		"../../../src/threads/dispatch/job-store.js"
	);
	return vi
		.spyOn(PrismaJobStore.prototype, "enqueue")
		.mockRejectedValueOnce(new Error(why));
}

/** Every delete of stored events throws. Reaches into: the database client. */
export async function failEventCleanup(pl: ScenarioApp, why: string) {
	return vi
		.spyOn((await pl.prisma()).threadEvent, "deleteMany")
		.mockRejectedValue(new Error(why));
}

/** The first terminal write of this job waits for `gate`. Reaches into: the job store. */
export async function holdJobCompletion(
	jobId: string,
	gate: Promise<void>,
	onHeld: () => void,
) {
	const { PrismaJobStore } = await import(
		"../../../src/threads/dispatch/job-store.js"
	);
	const complete = PrismaJobStore.prototype.complete;
	let held = false;
	return vi
		.spyOn(PrismaJobStore.prototype, "complete")
		.mockImplementation(async function (
			this: InstanceType<typeof PrismaJobStore>,
			...args: Parameters<typeof complete>
		) {
			if (args[0] === jobId && !held) {
				held = true;
				onHeld();
				await gate;
			}
			return complete.apply(this, args);
		});
}

/** Calls `seen` with the status each read of the thread's job finds. Reaches into: the live-change notes. */
export async function watchJobReads(
	threadId: string,
	seen: (status: string | undefined) => void,
) {
	const { liveChanges } = await import(
		"../../../src/transport/live/live-changes.js"
	);
	const noteWrite = liveChanges.noteWrite.bind(liveChanges);
	return vi.spyOn(liveChanges, "noteWrite").mockImplementation((...args) => {
		const [model, operation, query, result] = args;
		if (
			model === "Job" &&
			operation.startsWith("find") &&
			(query as { where?: { threadId?: string } }).where?.threadId === threadId
		)
			seen((result as { status?: string } | null)?.status);
		return noteWrite(...args);
	});
}

// ---- Constants and pure functions the app owns ----

/** The words a wake's resume opens with. Reaches into: the wake service's constants. */
export const wakeNotes = () =>
	import("../../../src/automation/wakes/session.js");

/** Reaches into: the engine's reset-time parser. */
export async function parseResetTime(
	raw: string,
	at: Date,
	harness: "claude-code",
) {
	const { parseReset } = await import("../../../src/agents/engine/index.js");
	return parseReset(raw, at, harness);
}

/** Reaches into: the engine's retry note. */
export const providerRetryNote = async () =>
	(await import("../../../src/agents/engine/run/provider-failure.js"))
		.PROVIDER_RETRY_NOTE;

// ---- A database that fails or is watched ----

const dataDir = (pl: ScenarioApp) => join(pl.workspace, "data", "data");

/** The production database worker, preloaded so a test can fail its statements. Reaches into: a store fixture. */
export function workerThreadsThatCanFail(
	actual: typeof import("node:worker_threads"),
) {
	const faults = new URL(
		"../../../src/store/__fixtures__/sqlite-faults.mjs",
		import.meta.url,
	);
	class Worker extends actual.Worker {
		constructor(
			file: string | URL,
			options?: ConstructorParameters<typeof actual.Worker>[1],
		) {
			super(
				file,
				String(file).includes("sqlite")
					? { ...options, execArgv: ["--import", faults.href] }
					: options,
			);
		}
	}
	return { ...actual, Worker };
}

// Reaches into: the fault file that fixture reads.
export const faultFile = (pl: ScenarioApp) => join(dataDir(pl), "faults");
export const failNextStatement = (pl: ScenarioApp, statement: "ROLLBACK") =>
	writeFileSync(faultFile(pl), statement);

/** Opens a transaction, runs `behind` while it is open, and leaves its COMMIT to be refused. Reaches into: the database client. */
export function transactionWithRefusedCommit<T>(
	pl: ScenarioApp,
	behind: () => Promise<T>,
) {
	let waited: Promise<T> | undefined;
	const transaction = pl.running().prisma.$transaction(async (tx) => {
		await tx.$executeRaw`PRAGMA defer_foreign_keys = ON`;
		await tx.turnInput.create({
			data: {
				id: randomUUID(),
				threadId: randomUUID(),
				seq: 1,
				attempt: 1,
				parts: "[]",
				chars: 0,
			},
		});
		waited = behind();
		// The press is on its way: its first query now waits for this transaction.
		await new Promise((done) => setTimeout(done, 250));
	});
	return { transaction, pressed: () => waited };
}

/** Reaches into: the database client's connection. */
export async function reconnectDatabase(pl: ScenarioApp): Promise<void> {
	const { prisma } = pl.running();
	await prisma.$disconnect();
	await prisma.$connect();
}

/** The Stop as stored, read from the file itself: an uncommitted write does not show. Reaches into: `threads`. */
export function stopIsStored(pl: ScenarioApp, id: string): boolean {
	// The app's own SQLite: a second copy in one process ignores its locks and can crash it on Linux.
	// https://sqlite.org/howtocorrupt.html#multiple_copies_of_sqlite_linked_into_the_same_application
	const file = new Database(join(dataDir(pl), "prismalens.db"), {
		readonly: true,
	});
	try {
		const stop = file.prepare<[string], { at: number | string | null }>(
			"SELECT stopRequestedAt AS at FROM threads WHERE id = ?",
		);
		return (stop.get(id)?.at ?? null) !== null;
	} finally {
		file.close();
	}
}

/** Whether the thread record holds `text` exactly once, read from the file itself. Reaches into: `thread_events`. */
export function textStoredOnce(pl: ScenarioApp, text: string): boolean {
	// The app's own SQLite, for the reason above.
	const file = new Database(join(dataDir(pl), "prismalens.db"), {
		readonly: true,
	});
	try {
		return (
			file
				.prepare("select 1 from thread_events where instr(event, ?) > 0")
				.all(`"text":"${text}"`).length === 1
		);
	} finally {
		file.close();
	}
}

/** A write-ahead log means something has the database open. Reaches into: the database's files. */
export const databaseWalExists = (pl: ScenarioApp) =>
	existsSync(join(dataDir(pl), "prismalens.db-wal"));

/** Reaches into: `thread_events` in the closed database file. */
export function lastStoredEventRow(pl: ScenarioApp, threadId: string) {
	const file = new DatabaseSync(join(dataDir(pl), "prismalens.db"), {
		readOnly: true,
	});
	try {
		return file
			.prepare(
				"select event from thread_events where threadId = ? order by seq desc limit 1",
			)
			.get(threadId);
	} finally {
		file.close();
	}
}

/** Calls `seen` with each round trip to the database worker. Reaches into: the store's observer. */
export async function watchDatabaseCalls(
	seen: (kind: string) => void,
): Promise<void> {
	const { observeSqliteCalls } = await import("../../../src/store/index.js");
	observeSqliteCalls(seen);
}

/** A database a late query reopened would look connected to the next start. Reaches into: the store's client. */
export async function disconnectDatabase(): Promise<void> {
	const { prisma } = await import("../../../src/store/index.js");
	await prisma.$disconnect();
}

/** Appends events as a run does. Reaches into: the thread runs service. */
export const appendRunEvents = (
	pl: ScenarioApp,
	threadId: string,
	events: CanonicalEvent[],
) => pl.running().threadRuns.appendEvents(threadId, events);

/** Reaches into: the thread runs service's listeners. */
export const onRunEvents = (
	pl: ScenarioApp,
	listen: Parameters<ThreadRuns["onEventsAppended"]>[0],
) => pl.running().threadRuns.onEventsAppended(listen);

/** Holds the running app's database client, to ask it again once the app has stopped. Reaches into: the client. */
export function holdDatabaseClient(pl: ScenarioApp) {
	const { prisma } = pl.running();
	return {
		countThreads: () => prisma.thread.count(),
		countThreadsInTransaction: () =>
			prisma.$transaction((tx) => tx.thread.count()),
	};
}

/** Spies on the server's close; `closed` settles once it has. Reaches into: the HTTP server service. */
export function watchServerClose(pl: ScenarioApp) {
	const { http } = pl.running();
	const close = http.close.bind(http);
	let done = () => {};
	const closed = new Promise<void>((r) => {
		done = r;
	});
	const spy = vi.spyOn(http, "close").mockImplementation(async () => {
		await close();
		done();
	});
	return { spy, closed };
}

// Reaches into: ScenarioApp's private handle on the running app.
export const appIsRunning = (pl: ScenarioApp) => Boolean(pl["app"]);
export function closeRunningApp(pl: ScenarioApp) {
	const app = pl["app"];
	if (!app) throw new Error("PrismaLens is not running");
	return { ended: app.close(), again: () => app.close() };
}
export function forgetClosedApp(pl: ScenarioApp): void {
	pl["app"] = null;
}

/** Passes the app's warnings and errors to the test as well. Reaches into: the logger. */
export async function watchLogs(
	onWarn: (message: string) => void,
	onError: (message: string) => void,
): Promise<void> {
	const { Logger } = await import("../../../src/host/logger/index.js");
	const { warn, error } = Logger.prototype;
	vi.spyOn(Logger.prototype, "warn").mockImplementation(function (
		this: InstanceType<typeof Logger>,
		...args
	) {
		onWarn(String(args[0]));
		return warn.apply(this, args);
	});
	vi.spyOn(Logger.prototype, "error").mockImplementation(function (
		this: InstanceType<typeof Logger>,
		...args
	) {
		onError(String(args[0]));
		return error.apply(this, args);
	});
}

/** Runs `onClose` as the database starts closing. Reaches into: the database client. */
export async function onDatabaseClose(
	pl: ScenarioApp,
	onClose: () => void,
): Promise<void> {
	const prisma = await pl.prisma();
	const close = prisma.disconnect.bind(prisma);
	vi.spyOn(prisma, "disconnect").mockImplementation(() => {
		onClose();
		return close();
	});
}

/**
 * Tells `asked` of each query before it is sent, and parks the first read of a table in `hold.tables`.
 * Reaches into: the SQLite worker adapter, from before the app boots.
 */
export async function watchQueries(
	hold: { tables: Set<string>; waiting: Map<string, () => void> },
	asked: (sql: string) => void,
) {
	const { SqliteWorkerAdapter } = await import(
		"../../../src/store/sqlite-worker-adapter.js"
	);
	const connect = SqliteWorkerAdapter.prototype.connect;
	const spy = vi
		.spyOn(SqliteWorkerAdapter.prototype, "connect")
		.mockImplementation(async function (
			this: InstanceType<typeof SqliteWorkerAdapter>,
		) {
			const adapter = await connect.call(this);
			const { queryRaw, executeRaw, executeScript, startTransaction } = adapter;
			adapter.queryRaw = async (query) => {
				const table = /FROM `main`\.`(\w+)`/.exec(query.sql)?.[1];
				if (table && hold.tables.delete(table))
					await new Promise<void>((go) => hold.waiting.set(table, go));
				asked(query.sql);
				return queryRaw(query);
			};
			adapter.executeRaw = (query) => {
				asked(query.sql);
				return executeRaw(query);
			};
			adapter.executeScript = (script) => {
				asked(script);
				return executeScript(script);
			};
			adapter.startTransaction = async (level) => {
				asked("BEGIN");
				const tx = await startTransaction(level);
				const inside = { queryRaw: tx.queryRaw, executeRaw: tx.executeRaw };
				tx.queryRaw = (query) => {
					asked(query.sql);
					return inside.queryRaw(query);
				};
				tx.executeRaw = (query) => {
					asked(query.sql);
					return inside.executeRaw(query);
				};
				return tx;
			};
			return adapter;
		});
	return { connections: () => spy.mock.calls.length };
}

/** Reaches into: the runtime lifecycle service. */
export async function previousStopWasClean(
	pl: ScenarioApp,
): Promise<boolean | undefined> {
	const { RuntimeLifecycleService } = await import(
		"../../../src/bootstrap/lifecycle/runtime-lifecycle.service.js"
	);
	return pl
		.resolve<InstanceType<typeof RuntimeLifecycleService>>(
			RuntimeLifecycleService,
		)
		?.lastRestart()?.previous?.stoppedCleanly;
}

// ---- Background loops ----

/** Each server loop's service class. Reaches into: every one of them. */
const LOOP_SERVICES = {
	threadTree: async () =>
		(await import("../../../src/threads/tree/thread-tree.service.js"))
			.ThreadTreeService,
	cron: async () =>
		(await import("../../../src/automation/cron/cron.service.js")).CronService,
	threadLifecycle: async () =>
		(await import("../../../src/threads/thread-lifecycle.service.js"))
			.ThreadLifecycleService,
	schedules: async () =>
		(await import("../../../src/automation/schedules/schedules.service.js"))
			.SchedulesService,
	prSubscriptions: async () =>
		(
			await import(
				"../../../src/threads/pr-subscriptions/pr-subscriptions.service.js"
			)
		).PrSubscriptionsService,
	runWorkspaces: async () =>
		(
			await import(
				"../../../src/projects/run-workspaces/run-workspaces.service.js"
			)
		).RunWorkspacesService,
	telemetry: async () =>
		(await import("../../../src/host/telemetry/telemetry.service.js"))
			.TelemetryService,
	attention: async () =>
		(await import("../../../src/threads/attention/attention.service.js"))
			.AttentionService,
	runtimeLifecycle: async () =>
		(
			await import(
				"../../../src/bootstrap/lifecycle/runtime-lifecycle.service.js"
			)
		).RuntimeLifecycleService,
	tokenRefresh: async () =>
		(await import("../../../src/integrations/api/token-refresh.processor.js"))
			.TokenRefreshProcessor,
	remoteBranches: async () =>
		(await import("../../../src/threads/remote-branches.service.js"))
			.RemoteBranchesService,
	push: async () =>
		(await import("../../../src/host/push/push.service.js")).PushService,
	drafts: async () =>
		(await import("../../../src/threads/composer/drafts.service.js"))
			.DraftsService,
};

/** The next pass of a loop runs `instead`; `start` runs a loop that has no timer of its own. */
export async function replaceNextPass(
	pl: ScenarioApp,
	loop: keyof typeof LOOP_SERVICES,
	step: string,
	instead: () => Promise<void>,
) {
	type Pass = (...args: unknown[]) => Promise<unknown>;
	const service = built<Record<string, Pass>>(pl, await LOOP_SERVICES[loop]());
	vi.spyOn(service, step).mockImplementationOnce(instead);
	return { start: (method: string) => (service[method] as Pass)() };
}

// ---- Starting the services with no scenario app ----

/** Points the logger and config at what the environment says now. Reaches into: both singletons. */
export async function resetAppLogging(): Promise<void> {
	const { Logger } = await import("../../../src/host/logger/index.js");
	const { resetConfig } = await import("../../../src/host/config/index.js");
	Logger.resetInstance();
	resetConfig();
}

/** One start of the services as `main.ts` opens them. Reaches into: the migrator and the runtime. */
export async function startServices() {
	const { runMigrations } = await import(
		"../../../src/store/migrator/index.js"
	);
	await runMigrations({ log: () => {} });
	const { buildRuntime } = await import("../../../src/bootstrap/services.js");
	const app = await buildRuntime();
	await app.start();
	return app;
}

/** Reaches into: the logger. */
export async function logWarning(
	context: string,
	message: string,
): Promise<void> {
	const { Logger } = await import("../../../src/host/logger/index.js");
	new Logger(context).warn(message);
}

// ---- A built API as its own process ----

/** The message a launcher sends to stop the API. Reaches into: the host config's constant. */
export async function launcherStopMessage(): Promise<string> {
	return (await import("../../../src/host/config/index.js"))
		.LAUNCHER_STOP_MESSAGE;
}

const homeDatabase = (home: string) => join(home, "data", "prismalens.db");
function sql<T>(home: string, statement: string, ...values: string[]): T[] {
	const db = new DatabaseSync(homeDatabase(home), { timeout: 10_000 });
	try {
		return db.prepare(statement).all(...values) as T[];
	} finally {
		db.close();
	}
}

/** Reaches into: the `settings` table. */
export function readLifecycleRecord(home: string): string {
	const [row] = sql<{ value: string }>(
		home,
		"SELECT value FROM settings WHERE key = 'runtime.lifecycle'",
	);
	return row?.value as string;
}

/** Reaches into: the `jobs` table. */
export const readJobClaims = (home: string, threadId: string) =>
	sql(
		home,
		"SELECT status, claimedBy IS NOT NULL AS claimed FROM jobs WHERE threadId = ?",
		threadId,
	);

/** Reaches into: the `thread_events` table. */
export const readEventKinds = (home: string, threadId: string) =>
	sql<{ kind: string }>(
		home,
		"SELECT json_extract(event, '$.kind') AS kind FROM thread_events WHERE threadId = ?",
		threadId,
	);

/** Reaches into: the `schedules` table. */
export function makeScheduleDue(home: string, scheduleId: string): void {
	sql(
		home,
		"UPDATE schedules SET nextRunAt = createdAt WHERE id = ?",
		scheduleId,
	);
}

/** Reaches into: the `schedule_ticks` table. */
export const countScheduleTicks = (home: string, scheduleId: string) =>
	sql<{ n: number }>(
		home,
		"SELECT count(*) AS n FROM schedule_ticks WHERE scheduleId = ?",
		scheduleId,
	)[0]?.n;

/** Holds the database's one write lock, as a slow writer would. Reaches into: the database file. */
export function holdWriteLock(home: string) {
	const writer = new DatabaseSync(homeDatabase(home), { timeout: 10_000 });
	return {
		take: () => writer.exec("BEGIN IMMEDIATE"),
		release: () => writer.exec("ROLLBACK"),
		close: () => writer.close(),
	};
}

// ---- A paired device with its own scopes ----

/** Reaches into: the pairing store. */
export async function pairDevice(
	pl: ScenarioApp,
	label: string,
	scopes: string[],
) {
	const { createPairingLink, prismaPairingStore } = await import(
		"../../../src/host/auth/index.js"
	);
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label,
		scopes: scopes as never,
	});
	return redeem(pl.url, link.token, label);
}
