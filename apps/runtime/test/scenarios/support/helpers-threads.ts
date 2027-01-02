// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, ThreadStatusInfo } from "@prismalens/wire";
/**
 * What the thread, ask and agent-tool scenarios read and do past the API. A backend change that
 * moves one of these edits it here and leaves the scenarios as they are. App code is loaded inside
 * each helper, so the config is read only after the scenario workspace is set.
 */
import { threadPath } from "@prismalens/wire/thread-paths";
import { vi } from "vitest";
import type { Prisma } from "../../../src/store/index.js";
import type { ThreadCaller } from "../../../src/threads/tools/caller.js";
import { onlyWhenAsked } from "./held-loops.js";
import type { ScenarioApp } from "./scenario-app.js";

const db = (pl: ScenarioApp) => pl.prisma();

// ── Services of the running app ─────────────────────────────────────────────

function found<T>(pl: ScenarioApp, type: unknown, name: string): T {
	const service = pl.resolve<T>(type);
	if (!service) throw new Error(`no ${name}`);
	return service;
}
async function dispatchService(pl: ScenarioApp) {
	const { DispatchService } = await import(
		"../../../src/threads/dispatch/dispatch.service.js"
	);
	return found<InstanceType<typeof DispatchService>>(
		pl,
		DispatchService,
		"DispatchService",
	);
}
async function threadRunsService(pl: ScenarioApp) {
	const { ThreadRunsService } = await import(
		"../../../src/threads/runs/thread-runs.service.js"
	);
	return found<InstanceType<typeof ThreadRunsService>>(
		pl,
		ThreadRunsService,
		"ThreadRunsService",
	);
}
async function treeService(pl: ScenarioApp) {
	const { ThreadTreeService } = await import(
		"../../../src/threads/tree/thread-tree.service.js"
	);
	return found<InstanceType<typeof ThreadTreeService>>(
		pl,
		ThreadTreeService,
		"ThreadTreeService",
	);
}
async function toolsService(pl: ScenarioApp) {
	const { ThreadTools } = await import(
		"../../../src/threads/tools/thread-tools.service.js"
	);
	return found<InstanceType<typeof ThreadTools>>(
		pl,
		ThreadTools,
		"ThreadTools",
	);
}
async function actionsService(pl: ScenarioApp) {
	const { PendingActionsService } = await import(
		"../../../src/threads/tree/pending-actions.service.js"
	);
	return found<InstanceType<typeof PendingActionsService>>(
		pl,
		PendingActionsService,
		"PendingActionsService",
	);
}
async function cronService(pl: ScenarioApp) {
	const { CronService } = await import(
		"../../../src/automation/cron/cron.service.js"
	);
	return found<InstanceType<typeof CronService>>(
		pl,
		CronService,
		"CronService",
	);
}
async function lifecycleService(pl: ScenarioApp) {
	const { SessionLifecycleService } = await import(
		"../../../src/automation/wakes/session-lifecycle.service.js"
	);
	return found<InstanceType<typeof SessionLifecycleService>>(
		pl,
		SessionLifecycleService,
		"SessionLifecycleService",
	);
}
async function harnessService(pl: ScenarioApp) {
	const { HarnessService } = await import(
		"../../../src/agents/harness/harness.service.js"
	);
	return found<InstanceType<typeof HarnessService>>(
		pl,
		HarnessService,
		"HarnessService",
	);
}
async function modelsService(pl: ScenarioApp) {
	const { HarnessModelsService } = await import(
		"../../../src/agents/harness/harness-models.service.js"
	);
	return found<InstanceType<typeof HarnessModelsService>>(
		pl,
		HarnessModelsService,
		"HarnessModelsService",
	);
}
async function threadsService(pl: ScenarioApp) {
	const { ThreadsService } = await import(
		"../../../src/threads/threads.service.js"
	);
	return found<InstanceType<typeof ThreadsService>>(
		pl,
		ThreadsService,
		"ThreadsService",
	);
}
async function referencesService(pl: ScenarioApp) {
	const { ReferencesService } = await import(
		"../../../src/threads/references/references.service.js"
	);
	return found<InstanceType<typeof ReferencesService>>(
		pl,
		ReferencesService,
		"ReferencesService",
	);
}

// ── What the API already answers ────────────────────────────────────────────

/** Every event of a thread's record, in order. */
export async function readThreadEvents(
	pl: ScenarioApp,
	threadId: string,
): Promise<CanonicalEvent[]> {
	const all: CanonicalEvent[] = [];
	let cursor: number | null = null;
	do {
		const page: { events: CanonicalEvent[]; nextCursor: number | null } =
			await pl.api(
				`${threadPath(threadId)}/events?limit=200${cursor === null ? "" : `&cursor=${cursor}`}`,
			);
		all.push(...page.events);
		cursor = page.nextCursor;
	} while (cursor !== null);
	return all;
}
export const readThreadStatus = async (pl: ScenarioApp, threadId: string) =>
	(await pl.thread(threadId)).status;
export const readStatusInfo = async (
	pl: ScenarioApp,
	threadId: string,
): Promise<ThreadStatusInfo | undefined> =>
	(
		await pl.api<{ statuses: Record<string, ThreadStatusInfo> }>(
			"/threads/statuses",
			{
				method: "POST",
				body: { ids: [threadId] },
			},
		)
	).statuses[threadId];

// ── Threads ─────────────────────────────────────────────────────────────────

/** Reads the `threads` row. */
export const readThreadRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).thread.findUniqueOrThrow({ where: { id } });
/** Reads the `threads` rows with these ids. */
export const readThreadRows = async (pl: ScenarioApp, ids: string[]) =>
	(await db(pl)).thread.findMany({ where: { id: { in: ids } } });
/** Writes a `threads` row with no run behind it. */
export const storeThread = async (
	pl: ScenarioApp,
	data: Prisma.ThreadUncheckedCreateInput,
) => (await db(pl)).thread.create({ data });
/** Writes `threads` rows in bulk. */
export const storeThreads = async (
	pl: ScenarioApp,
	data: Prisma.ThreadCreateManyInput[],
) => (await db(pl)).thread.createMany({ data });
/** Writes columns of a `threads` row. */
export const updateThreadRow = async (
	pl: ScenarioApp,
	id: string,
	data: Prisma.ThreadUncheckedUpdateInput,
) => (await db(pl)).thread.update({ where: { id }, data });
/** Deletes a `threads` row. */
export const deleteThreadRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).thread.delete({ where: { id } });
/** Counts `threads` rows, all of them or one thread's children. */
export const countThreads = async (pl: ScenarioApp, parentId?: string) =>
	(await db(pl)).thread.count(parentId ? { where: { parentId } } : undefined);
/** Reads the first `threads` row with this parent. */
export const findStartedThread = async (pl: ScenarioApp, parentId: string) =>
	(await db(pl)).thread.findFirst({ where: { parentId } });
/** Deletes every `threads`, `thread_messages` and `tool_asks` row. */
export async function clearThreads(pl: ScenarioApp) {
	const prisma = await db(pl);
	await prisma.threadMessage.deleteMany();
	await prisma.toolAsk.deleteMany();
	await prisma.thread.updateMany({ data: { parentId: null } });
	await prisma.thread.deleteMany();
}
/** Calls ThreadRunsService.delete. */
export const deleteThread = async (pl: ScenarioApp, id: string) =>
	(await threadRunsService(pl)).delete(id);

/** Counts the `threads` and `jobs` rows. */
export async function readThreadAndJobCounts(pl: ScenarioApp) {
	const prisma = await db(pl);
	return {
		threadRuns: await prisma.thread.count(),
		jobs: await prisma.job.count(),
	};
}

// ── Events and sub-agents ───────────────────────────────────────────────────

/** Writes `thread_events` rows as a finished run leaves them. */
export const storeThreadEvents = async (
	pl: ScenarioApp,
	data: Prisma.ThreadEventCreateManyInput[],
) => (await db(pl)).threadEvent.createMany({ data });
/** Rewrites the stored `thread_events` rows that `rewrite` answers with a new event. */
export async function rewriteStoredEvents(
	pl: ScenarioApp,
	threadId: string,
	rewrite: (event: Record<string, unknown>) => object | undefined,
) {
	const prisma = await db(pl);
	for (const r of await prisma.threadEvent.findMany({ where: { threadId } })) {
		const event = rewrite(JSON.parse(r.event));
		if (!event) continue;
		await prisma.threadEvent.updateMany({
			where: { threadId, seq: r.seq, branchId: r.branchId },
			data: { event: JSON.stringify(event) },
		});
	}
}
/** Reads the `subagent_sessions` rows, which hold more than the API lists. */
export const readSubagentRows = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).subagentSession.findMany({
		where: { threadId },
		orderBy: { startedAt: "asc" },
	});
/** Writes `subagent_sessions` rows. */
export const storeSubagentRows = async (
	pl: ScenarioApp,
	data: Prisma.SubagentSessionCreateManyInput[],
) => (await db(pl)).subagentSession.createMany({ data });
/** Reads a thread's `threads`, `thread_events`, `subagent_sessions` and `jobs` rows whole. */
export async function readStoredThreadRecord(
	pl: ScenarioApp,
	threadId: string,
) {
	const prisma = await db(pl);
	return {
		thread: await readThreadRow(pl, threadId),
		events: await prisma.threadEvent.findMany({
			where: { threadId },
			orderBy: { seq: "asc" },
		}),
		subagents: await prisma.subagentSession.findMany({ where: { threadId } }),
		job: await prisma.job.findUnique({ where: { threadId } }),
	};
}

// ── Jobs and the queue ──────────────────────────────────────────────────────

/** Reads the thread's `jobs` row, if it has one. */
export const findThreadJob = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).job.findUnique({ where: { threadId } });
/** Reads the thread's `jobs` row. */
export const readThreadJob = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).job.findUniqueOrThrow({ where: { threadId } });
/** Reads the parsed `jobs.payload` of the thread. */
export const readJobPayload = async (pl: ScenarioApp, threadId: string) =>
	JSON.parse((await readThreadJob(pl, threadId)).payload);
/** Reads the `jobs` payloads of these threads. */
export const readJobPayloads = async (pl: ScenarioApp, threadIds: string[]) =>
	(await db(pl)).job.findMany({
		where: { threadId: { in: threadIds } },
		select: { threadId: true, payload: true },
	});
/** Counts the thread's `jobs` rows. */
export const countThreadJobs = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).job.count({ where: { threadId } });
/** Writes a `jobs` row. */
export const storeJob = async (
	pl: ScenarioApp,
	data: Prisma.JobUncheckedCreateInput,
) => (await db(pl)).job.create({ data });
/** Writes columns of the thread's `jobs` row. */
export const updateThreadJob = async (
	pl: ScenarioApp,
	threadId: string,
	data: Prisma.JobUncheckedUpdateInput,
) => (await db(pl)).job.update({ where: { threadId }, data });
/** Writes the running `jobs` row that names a thread's turn. */
export async function storeRunningTurn(
	pl: ScenarioApp,
	threadId: string,
	turnId: string,
) {
	const payload = JSON.stringify({ threadId, turn: { id: turnId } });
	await (await db(pl)).job.upsert({
		where: { threadId },
		create: { threadId, payload, status: "running", claimedAt: new Date() },
		update: { payload },
	});
}
/** Moves the thread's pending `jobs` row to now and runs a dispatch pass. */
export async function runPendingJobNow(pl: ScenarioApp, threadId: string) {
	await (await db(pl)).job.updateMany({
		where: { threadId, status: "pending" },
		data: { runAt: new Date() },
	});
	await pl.tick();
}
/** Counts the thread's `queue_items` rows. */
export const countQueued = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).queueItem.count({ where: { threadId } });
/** Writes a `queue_items` row. */
export const storeQueueItem = async (
	pl: ScenarioApp,
	data: Prisma.QueueItemUncheckedCreateInput,
) => (await db(pl)).queueItem.create({ data });
/** Deletes the thread's `queue_items` rows. */
export const clearQueue = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).queueItem.deleteMany({ where: { threadId } });
/** Drains dispatch's admission, so no job is claimed. */
export const pauseDispatch = async (pl: ScenarioApp) =>
	(await pl.admission()).drain();
/** Restores dispatch's admission. */
export const resumeDispatch = async (pl: ScenarioApp) =>
	(await pl.admission()).restore();

// ── Messages between threads ────────────────────────────────────────────────

/** Reads `thread_messages` rows. */
export const readThreadMessages = async (
	pl: ScenarioApp,
	where: Prisma.ThreadMessageWhereInput,
) => (await db(pl)).threadMessage.findMany({ where });
export const readThreadMessage = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).threadMessage.findUniqueOrThrow({ where: { id } });
export const countThreadMessages = async (
	pl: ScenarioApp,
	where: Prisma.ThreadMessageWhereInput,
) => (await db(pl)).threadMessage.count({ where });
/** Reads what a sender's `thread_messages` rows were stored as, by request. */
export const readSentMessages = async (pl: ScenarioApp, fromId: string) =>
	(await db(pl)).threadMessage.findMany({
		where: { fromId },
		orderBy: { requestId: "asc" },
		select: {
			toId: true,
			text: true,
			mode: true,
			requestId: true,
			state: true,
		},
	});
/** Writes a `thread_messages` row. */
export const storeThreadMessage = async (
	pl: ScenarioApp,
	data: Prisma.ThreadMessageUncheckedCreateInput,
) => (await db(pl)).threadMessage.create({ data });

/** Reads where each report to `threadId` is: its rows, the starter's and its children's `jobs`. */
export async function readReportTrail(pl: ScenarioApp, threadId: string) {
	const prisma = await db(pl);
	const run = {
		id: true,
		status: true,
		error: true,
		lastTurnOutcome: true,
		cutCause: true,
		stopRequestedAt: true,
	} as const;
	const job = (of: string) =>
		prisma.job.findUnique({
			where: { threadId: of },
			select: { status: true, attempts: true, lastError: true },
		});
	const children = await prisma.thread.findMany({
		where: { parentId: threadId },
		select: run,
	});
	return {
		starter: {
			...(await prisma.thread.findUnique({
				where: { id: threadId },
				select: run,
			})),
			job: await job(threadId),
		},
		messages: await prisma.threadMessage.findMany({
			where: { toId: threadId },
			select: {
				id: true,
				fromId: true,
				state: true,
				createdAt: true,
				deliveredAt: true,
			},
		}),
		started: await Promise.all(
			children.map(async (t) => ({
				...t,
				job: await job(t.id),
				said: (await readThreadEvents(pl, t.id)).flatMap((e) =>
					e.kind === "agent_step" ? [e.text] : [],
				),
			})),
		),
	};
}

/** What the daily cap counts in `threads` and `thread_messages`: agent starts, and delivered or waiting messages. */
export async function readTurnsUsedToday(pl: ScenarioApp) {
	const prisma = await db(pl);
	const since = new Date(Date.now() - 24 * 60 * 60_000);
	const starts = await prisma.thread.count({
		where: {
			parentId: { not: null },
			createdAt: { gte: since },
			OR: [{ role: null }, { role: { notIn: ["fork", "side_question"] } }],
		},
	});
	const messages = await prisma.threadMessage.count({
		where: {
			createdAt: { gte: since },
			state: { not: "held" },
			type: "message",
		},
	});
	return starts + messages;
}

/**
 * Wraps `prisma.thread.findUniqueOrThrow`: the start's read of its caller's level, past its cap
 * check, waits until `release` (or 2 s, when the other call waits for the start).
 */
export async function holdStartBeforeItsWrite(
	pl: ScenarioApp,
	callerId: string,
) {
	const delegate = (await db(pl)).thread;
	const { findUniqueOrThrow } = delegate;
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let reached = () => {};
	const atWrite = new Promise<void>((resolve) => {
		reached = resolve;
	});
	delegate.findUniqueOrThrow = (async (args: {
		where: { id?: string };
		select?: { accessLevel?: boolean };
	}) => {
		const row = await findUniqueOrThrow.call(delegate, args as never);
		if (args.where.id === callerId && args.select?.accessLevel) {
			reached();
			await Promise.race([released, new Promise((r) => setTimeout(r, 2_000))]);
		}
		return row;
	}) as unknown as typeof findUniqueOrThrow;
	return {
		release: () => release(),
		atWrite,
		restore: () => Object.assign(delegate, { findUniqueOrThrow }),
	};
}

/**
 * Wraps `prisma.threadMessage`: the second daily count waits until the first row is written (or
 * 2 s, for a send that counts and writes without this delegate).
 */
export async function holdSecondCountUntilFirstSend(pl: ScenarioApp) {
	const delegate = (await db(pl)).threadMessage;
	const { count, create } = delegate;
	let written = () => {};
	const firstRow = new Promise<void>((resolve) => {
		written = resolve;
		setTimeout(resolve, 2_000);
	});
	let dayCounts = 0;
	delegate.count = (async (args: { where?: { state?: unknown } }) => {
		if (args?.where?.state && ++dayCounts === 2) await firstRow;
		return count.call(delegate, args as never);
	}) as unknown as typeof count;
	delegate.create = (async (args: never) => {
		const row = await create.call(delegate, args);
		written();
		return row;
	}) as unknown as typeof create;
	return { restore: () => Object.assign(delegate, { count, create }) };
}

// ── Asks, approvals, settings, pull requests ────────────────────────────────

/** Opens a tool's ask through the asks service. */
export const openToolAsk = async (
	pl: ScenarioApp,
	threadId: string,
	ask: Parameters<Awaited<ReturnType<ScenarioApp["asks"]>>["open"]>[1],
) => (await pl.asks()).open(threadId, ask);
/** Reads an ask through the asks service. */
export const readAsk = async (pl: ScenarioApp, askId: string) =>
	(await pl.asks()).get(askId);
/** Answers an ask through the asks service, as a run's bearer. */
export const answerAskAsRun = async (
	pl: ScenarioApp,
	threadId: string,
	askId: string,
	answer: Parameters<Awaited<ReturnType<ScenarioApp["asks"]>>["answer"]>[2],
) =>
	(await pl.asks()).answer(threadId, askId, answer, { host: true, via: "run" });
/** The error class the asks service refuses with. */
export const askForbiddenError = async () =>
	(await import("../../../src/threads/asks/asks.contract.js")).AskForbidden;
/** Writes an open `tool_asks` question, as `pl_ask_user` leaves one. */
export async function storeOpenQuestion(
	pl: ScenarioApp,
	threadId: string,
	askId: string,
	openedAt: Date,
) {
	await (await db(pl)).toolAsk.create({
		data: {
			askId,
			threadId,
			status: "open",
			openedAt,
			ask: JSON.stringify({
				askId,
				threadId,
				kind: "question",
				title: "Which pool?",
				openedAt: openedAt.toISOString(),
				source: { kind: "tool", tool: "pl_ask_user", requestId: "q-1" },
				requiresHost: false,
				questions: [
					{
						id: "q",
						prompt: "Which pool?",
						multiSelect: false,
						allowOther: false,
						options: [
							{ id: "a", label: "Primary" },
							{ id: "b", label: "Replica" },
						],
					},
				],
			}),
		},
	});
}
/** Reads the stored `tool_asks.ask` JSON. */
export const readStoredAsk = async (
	pl: ScenarioApp,
	askId: string,
): Promise<string> =>
	(await (await db(pl)).toolAsk.findUniqueOrThrow({ where: { askId } })).ask;
/** Deletes a `tool_asks` row. */
export const deleteStoredAsk = async (pl: ScenarioApp, askId: string) =>
	(await db(pl)).toolAsk.delete({ where: { askId } });
/** Reads the `secret_requested` row, which holds the encrypted value. */
export const readSecretRequest = async (pl: ScenarioApp, requestId: string) =>
	(await db(pl)).secretRequested.findUnique({ where: { requestId } });

/** Reads `pending_actions` rows, oldest first. */
export const readPendingActions = async (
	pl: ScenarioApp,
	callerId: string,
	tool?: string,
) =>
	(await db(pl)).pendingAction.findMany({
		where: { callerId, ...(tool ? { tool } : {}) },
		orderBy: { createdAt: "asc" },
	});
export const findPendingAction = async (
	pl: ScenarioApp,
	where: Prisma.PendingActionWhereInput,
) => (await db(pl)).pendingAction.findFirst({ where });
export const readPendingAction = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).pendingAction.findUniqueOrThrow({ where: { id } });
/** Writes a `pending_actions` row back to `executing`, as a crash mid-run leaves it. */
export const markActionExecuting = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).pendingAction.update({
		where: { id },
		data: { state: "executing" },
	});
/** Calls PendingActionsService.execute. */
export async function executeAction(pl: ScenarioApp, id: string) {
	await harnessTools();
	return (await actionsService(pl)).execute(id);
}
/** Spies on PendingActionsService.cancelFor to fail once. */
export const failNextActionCancel = async (pl: ScenarioApp, error: Error) =>
	vi.spyOn(await actionsService(pl), "cancelFor").mockRejectedValueOnce(error);

/** Writes the stored `threads.tree` setting; the API takes only the whole object within its ranges. */
export async function storeTreeSettings(
	pl: ScenarioApp,
	settings: Record<string, unknown>,
) {
	const value = JSON.stringify(settings);
	await (await db(pl)).setting.upsert({
		where: { key: "threads.tree" },
		create: { key: "threads.tree", value },
		update: { value },
	});
}

/** Reads the `pull_requests` rows; the API would ask the host for their state. */
export const readPullRequestRows = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).pullRequest.findMany({ where: { threadId } });
/** Writes a `pull_requests` row. */
export const storePullRequest = async (
	pl: ScenarioApp,
	data: Prisma.PullRequestUncheckedCreateInput,
) => (await db(pl)).pullRequest.create({ data });
/** Writes a `pr_subscriptions` row with an agent's default spec. */
export const storePrSubscription = async (
	pl: ScenarioApp,
	data: Prisma.PrSubscriptionUncheckedCreateInput,
) => (await db(pl)).prSubscription.create({ data });
/** Writes a `repositories` row for a folder with no git. */
export const storePlainFolder = async (pl: ScenarioApp, url: string) =>
	(
		await (
			await db(pl)
		).repository.create({
			data: { sourceKind: "folder", fullName: "notes", url, plain: true },
		})
	).id;

/** Writes an allowed app to `tool_clients` and answers the caller it is (OutsideCallers.of). */
export async function connectApp(
	pl: ScenarioApp,
	name: string,
	signInId: string,
	allowedAt: Date,
) {
	const made = await (await db(pl)).toolClient.create({
		data: {
			name,
			claimedName: name,
			kind: "claude-code",
			address: "local",
			scope: "work",
			level: "full-access",
			signInId,
			allowedAt,
		},
	});
	const { OutsideCallers } = await import(
		"../../../src/transport/tool-clients/outside-callers.service.js"
	);
	const callers = found<InstanceType<typeof OutsideCallers>>(
		pl,
		OutsideCallers,
		"OutsideCallers",
	);
	return {
		id: made.id,
		caller: callers.of(
			{ clientId: made.id, signInId } as never,
			"http://localhost:3000",
		),
	};
}
/** Writes columns of a `tool_clients` row. */
export const updateConnectedApp = async (
	pl: ScenarioApp,
	id: string,
	data: Prisma.ToolClientUncheckedUpdateInput,
) => (await db(pl)).toolClient.update({ where: { id }, data });

/** Writes and counts `thread_batches` rows through the store's own client. */
export async function storeThreadBatch(action: string, items: string) {
	const { prisma } = await import("../../../src/store/index.js");
	await prisma.threadBatch.create({ data: { action, items } });
}
export async function countThreadBatches() {
	const { prisma } = await import("../../../src/store/index.js");
	return prisma.threadBatch.count();
}

// ── Waits, wakes and schedules ──────────────────────────────────────────────

/** Deletes every `thread_waits` row. */
export const clearThreadWaits = async (pl: ScenarioApp) =>
	(await db(pl)).threadWait.deleteMany();
/** Reads the targets of a thread's `thread_waits` rows. */
export const readWaitTargets = async (pl: ScenarioApp, waiterId: string) =>
	(await (await db(pl)).threadWait.findMany({ where: { waiterId } })).map(
		(w) => w.targetId,
	);
/** Writes `thread_waits` rows. */
export const storeThreadWaits = async (
	pl: ScenarioApp,
	data: Prisma.ThreadWaitUncheckedCreateInput[],
) => {
	const prisma = await db(pl);
	for (const one of data) await prisma.threadWait.create({ data: one });
};
/** Runs one ThreadTreeService tick. */
export const runThreadTick = async (pl: ScenarioApp) =>
	(await treeService(pl)).tick();

/** Writes a `thread_wakes` row. */
export const storeWake = async (
	pl: ScenarioApp,
	data: Prisma.ThreadWakeUncheckedCreateInput,
) => (await db(pl)).threadWake.create({ data });
/** Reads the thread's cron `thread_wakes` rows, oldest first. */
export const readCronWakeRows = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).threadWake.findMany({
		where: { threadId, kind: "cron" },
		orderBy: { createdAt: "asc" },
	});
/** Writes a `cron_jobs` row. */
export const storeCronJob = async (
	pl: ScenarioApp,
	data: Prisma.CronJobUncheckedCreateInput,
) => (await db(pl)).cronJob.create({ data });
/** Reads the thread's `cron_jobs` rows, oldest first. */
export const readCronJobRows = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).cronJob.findMany({
		where: { threadId },
		orderBy: { createdAt: "asc" },
	});
/** Runs one CronService tick. */
export const runCronPass = async (pl: ScenarioApp, now: Date) =>
	(await cronService(pl)).tick(now);
/** Calls CronService.sync. */
export const syncCronJobs = async (
	pl: ScenarioApp,
	threadId: string,
	now: Date,
) => (await cronService(pl)).sync(threadId, now);
/** Leaves CronService.tick to the test, once the pass under way has ended. */
export async function holdCronPasses(pl: ScenarioApp) {
	const cron = await cronService(pl);
	onlyWhenAsked(cron, "tick");
	await cron.idle();
}
/** Runs one SessionLifecycleService wake pass. */
export const runWakePass = async (pl: ScenarioApp, now: Date) =>
	(await lifecycleService(pl)).process(now);

// ── Dispatch and runs ───────────────────────────────────────────────────────

type Dispatch = Awaited<ReturnType<typeof dispatchService>>;
type ThreadRuns = Awaited<ReturnType<typeof threadRunsService>>;

/** Calls DispatchService.resumeThread. */
export const sendAsPrismaLens = async (
	pl: ScenarioApp,
	...args: Parameters<Dispatch["resumeThread"]>
) => (await dispatchService(pl)).resumeThread(...args);
/** Calls DispatchService.sendMessage. */
export const sendThreadMessage = async (
	pl: ScenarioApp,
	...args: Parameters<Dispatch["sendMessage"]>
) => (await dispatchService(pl)).sendMessage(...args);
/** Spies on DispatchService.sendMessage; also answers the spy already in place. */
export async function interceptSentMessages(
	pl: ScenarioApp,
	send: Dispatch["sendMessage"],
) {
	vi.spyOn(await dispatchService(pl), "sendMessage").mockImplementation(send);
}
export const sentMessagesSpy = async (pl: ScenarioApp) =>
	vi.mocked((await dispatchService(pl)).sendMessage);
/** Spies on DispatchService.resumeThread, answering that the thread reopened. */
export const spyOnReopen = async (pl: ScenarioApp) =>
	vi.spyOn(await dispatchService(pl), "resumeThread").mockResolvedValue(true);
/** Spies on DispatchService.requestCancel: a run hears the stop. */
export const runsHearStops = async (
	pl: ScenarioApp,
	heard: Dispatch["requestCancel"] = () => true,
) =>
	vi
		.spyOn(await dispatchService(pl), "requestCancel")
		.mockImplementation(heard);
export const restoreFollowUp = async (
	pl: ScenarioApp,
	...args: Parameters<Dispatch["restoreFollowUp"]>
) => (await dispatchService(pl)).restoreFollowUp(...args);
export const withdrawQueued = async (
	pl: ScenarioApp,
	...args: Parameters<Dispatch["withdrawQueued"]>
) => (await dispatchService(pl)).withdrawQueued(...args);
/** Calls the private DispatchService.rearmHeld. */
export const rearmHeldTurn = async (pl: ScenarioApp, ...args: unknown[]) =>
	(
		(await dispatchService(pl)) as unknown as {
			rearmHeld: (...a: unknown[]) => Promise<boolean>;
		}
	).rearmHeld(...args);
/** Calls the private DispatchService.refuseRecovery. */
export const refuseRecovery = async (pl: ScenarioApp, ...args: unknown[]) =>
	(
		(await dispatchService(pl)) as unknown as {
			refuseRecovery: (...a: unknown[]) => Promise<void>;
		}
	).refuseRecovery(...args);
/** Settles a follow-up as its own run does when the agent never had it (followUpEnd, settleFollowUp). */
export async function endFollowUpUndelivered(
	pl: ScenarioApp,
	threadId: string,
	payload: string,
	error: string,
) {
	const { followUpEnd } = await import(
		"../../../src/threads/dispatch/thread-run.js"
	);
	const end = followUpEnd(
		false,
		JSON.parse(payload).resume.restore,
		"error",
		error,
	);
	return (await threadRunsService(pl)).settleFollowUp(threadId, end.row, {
		stopped: false,
	});
}
export const appendRunEvents = async (
	pl: ScenarioApp,
	...args: Parameters<ThreadRuns["appendEvents"]>
) => (await threadRunsService(pl)).appendEvents(...args);
export const cancelPendingRun = async (
	pl: ScenarioApp,
	...args: Parameters<ThreadRuns["cancelPending"]>
) => (await threadRunsService(pl)).cancelPending(...args);
export const markStopRequested = async (
	pl: ScenarioApp,
	...args: Parameters<ThreadRuns["markStopRequested"]>
) => (await threadRunsService(pl)).markStopRequested(...args);

// ── Starting a thread, readiness and the agent's models ─────────────────────

type Threads = Awaited<ReturnType<typeof threadsService>>;
type References = Awaited<ReturnType<typeof referencesService>>;

/** Calls ThreadsService.start, as the route does. */
export const startThreadDirectly = async (
	pl: ScenarioApp,
	body: Parameters<Threads["start"]>[0],
	signal: AbortSignal,
) => (await threadsService(pl)).start(body, undefined, signal);
/** Spies on ThreadsService.start. */
export const spyOnThreadStart = async (pl: ScenarioApp) =>
	vi.spyOn(await threadsService(pl), "start");
/** Spies on ThreadsService.start and wraps its next call around the real one. */
export async function wrapNextThreadStart(
	pl: ScenarioApp,
	around: (
		real: Threads["start"],
		...args: Parameters<Threads["start"]>
	) => ReturnType<Threads["start"]>,
) {
	const threads = await threadsService(pl);
	const real = threads.start.bind(threads);
	return vi
		.spyOn(threads, "start")
		.mockImplementationOnce((...args) => around(real, ...args));
}
/** Spies on HarnessService.ensureReady. */
export const spyOnReadiness = async (pl: ScenarioApp) =>
	vi.spyOn(await harnessService(pl), "ensureReady");
/** Reads HarnessService.getStatus. */
export const readHarnessStatus = async (pl: ScenarioApp) =>
	(await harnessService(pl)).getStatus();
/** Spies on ReferencesService.compose: `during` runs in place of the next call. */
export const onNextCompose = async (
	pl: ScenarioApp,
	during: () => Promise<Awaited<ReturnType<References["compose"]>>>,
) =>
	vi
		.spyOn(await referencesService(pl), "compose")
		.mockImplementationOnce(during);
/** Spies on DispatchService.enqueueThreadJob: `after` runs once the next job is written. */
export async function afterNextEnqueue(pl: ScenarioApp, after: () => void) {
	const dispatch = await dispatchService(pl);
	const real = dispatch.enqueueThreadJob.bind(dispatch);
	return vi
		.spyOn(dispatch, "enqueueThreadJob")
		.mockImplementationOnce(async (data, tx) => {
			const jobId = await real(data, tx);
			after();
			return jobId;
		});
}
/** The fixture that logs and holds a fake agent's ACP launches. */
export const COUNT_ACP_SPAWNS = new URL(
	"../../../src/agents/harness/__fixtures__/count-acp-spawns.mjs",
	import.meta.url,
);

/** Drops HarnessModelsService's remembered check. */
export const forgetModelCheck = async (
	pl: ScenarioApp,
	harness: "claude-code",
) => (await modelsService(pl)).forget(harness);
/** Rewrites HarnessModelsService's remembered check to name no default model. */
export async function forgetDefaultModel(
	pl: ScenarioApp,
	harness: "claude-code",
) {
	const models = await modelsService(pl);
	const remembered = models.checked(harness);
	if (!remembered) throw new Error("no remembered check to alter");
	models.rememberCheck(harness, { ...remembered, servedModel: null });
}

/** Spies on Logger.prototype.error and answers the list it fills. */
export async function captureLoggedErrors(): Promise<string[]> {
	const { Logger } = await import("../../../src/host/logger/index.js");
	const logged: string[] = [];
	vi.spyOn(Logger.prototype, "error").mockImplementation((message) => {
		logged.push(String(message));
	});
	return logged;
}
/** Spies on GitCredentialService.projectAccess to fail. */
export async function failProjectAccess(pl: ScenarioApp, error: Error) {
	const { GitCredentialService } = await import(
		"../../../src/integrations/api/git-credential.service.js"
	);
	const git = found<InstanceType<typeof GitCredentialService>>(
		pl,
		GitCredentialService,
		"GitCredentialService",
	);
	vi.spyOn(git, "projectAccess").mockRejectedValue(error);
}

/** A pairing link's token for a device without `admin:access`, made in the pairing store. */
export async function createDevicePairingToken(
	pl: ScenarioApp,
	label: string,
): Promise<string> {
	const { createPairingLink, DEVICE_SCOPES, prismaPairingStore } = await import(
		"../../../src/host/auth/index.js"
	);
	const link = await createPairingLink(prismaPairingStore(await db(pl)), {
		label,
		scopes: DEVICE_SCOPES,
	});
	return link.token;
}

/** The code host's recorded routes. */
export const codeHostFixture = async () =>
	(await import("../../../src/threads/__fixtures__/fake-host.js")).hostFixture;

// ── Agent tools ─────────────────────────────────────────────────────────────

type Harness = typeof import("../../../src/integrations/harness/index.js");
let harness: Harness | undefined;
const harnessTools = async () => {
	harness ??= await import("../../../src/integrations/harness/index.js");
	return harness;
};
/** Whether a tool's answer is a refusal. Only for an answer one of the helpers below gave. */
export const isToolFailure: Harness["isFailure"] = ((
	r: Parameters<Harness["isFailure"]>[0],
) => {
	if (!harness) throw new Error("no tool has run");
	return harness.isFailure(r);
}) as Harness["isFailure"];

const idle = () => new AbortController().signal;
async function gatewayTool(pl: ScenarioApp, name: string) {
	const tool = (await pl.gateway()).tools.find((t) => t.name === name);
	if (!tool) throw new Error(`no ${name}`);
	return tool;
}
/** Runs a gateway tool in a thread's run, with no lease, as its own `run`. */
export async function runThreadTool(
	pl: ScenarioApp,
	runId: string,
	name: string,
	args: unknown,
) {
	await harnessTools();
	const tool = await gatewayTool(pl, name);
	return tool.run(tool.input.parse(args), { runId, signal: idle() });
}
/** Runs a gateway tool through `executeTool`, answering what the agent reads. */
export async function executeThreadTool(
	pl: ScenarioApp,
	runId: string,
	name: string,
	args: unknown,
) {
	const { executeTool } = await harnessTools();
	return executeTool(await gatewayTool(pl, name), args, {
		runId,
		signal: idle(),
	});
}
/** Runs a thread tool as a connected app (ThreadTools.outside). */
export async function callAsApp(
	pl: ScenarioApp,
	caller: ThreadCaller,
	name: string,
	args: unknown,
	signal: AbortSignal = idle(),
) {
	const { executeTool } = await harnessTools();
	const tool = (await toolsService(pl))
		.outside(caller)
		.find((t) => t.name === name);
	return executeTool(tool as never, args, { runId: "", signal });
}
/** The names of the tools the gateway serves a thread of this subject. */
export async function offeredTools(
	pl: ScenarioApp,
	subject: Parameters<Harness["servedTo"]>[1],
) {
	const { servedTo } = await harnessTools();
	return servedTo((await pl.gateway()).tools, subject).map((t) => t.name);
}
/** What a searching agent sees of those tools (runView), and how a call through search resolves. */
export async function searchableTools(
	pl: ScenarioApp,
	subject: Parameters<Harness["servedTo"]>[1],
) {
	const { executeTool, resolveCall, runView, servedTo } = await harnessTools();
	const view = runView(servedTo((await pl.gateway()).tools, subject), {
		search: true,
	});
	const resolve = (name: string, args: object) =>
		resolveCall(view, "pl_tools_call", { name, arguments: args });
	return {
		direct: view.direct.map((t) => t.name),
		resolvedName: (name: string, args: object) =>
			resolve(name, args)?.tool.name,
		run: async (name: string, args: object, runId: string) => {
			const call = resolve(name, args);
			return (
				await executeTool(call?.tool as never, call?.args, {
					runId,
					signal: idle(),
				})
			).output;
		},
	};
}
/** Takes a gateway lease for a thread. */
export const leaseThreadTools = async (
	pl: ScenarioApp,
	...args: Parameters<Awaited<ReturnType<ScenarioApp["gateway"]>>["lease"]>
) => (await pl.gateway()).lease(...args);
export const revokeThreadTools = async (pl: ScenarioApp, threadId: string) =>
	(await pl.gateway()).revoke(threadId);
/** The subject the run scope reads from the thread's row. */
export async function readThreadSubject(pl: ScenarioApp, threadId: string) {
	const { threadSubject } = await import(
		"../../../src/threads/runs/run-scope.js"
	);
	return threadSubject(await readThreadRow(pl, threadId));
}

// ── The engine, and an update's trial ───────────────────────────────────────

/** Runs the engine's `runThread` with no app around it. */
export async function* runEngineThread(
	options: Parameters<
		typeof import("../../../src/agents/engine/index.js")["runThread"]
	>[0],
) {
	const { runThread } = await import("../../../src/agents/engine/index.js");
	yield* runThread(options);
}

/** What `pl upgrade`, the home's lock and the migrator offer a test of an update. */
export async function upgradeInternals() {
	// Named, not spread: the migrator has a `completePendingRestore` of its own.
	const { readShippedMigrations, resolveMigrationsDir, runMigrations } =
		await import("../../../src/store/migrator/index.js");
	return {
		readShippedMigrations,
		resolveMigrationsDir,
		runMigrations,
		...(await import("../../../src/cli/upgrade-trial.js")),
		...(await import("../../../src/cli/upgrade.js")),
		...(await import("../../../src/host/config/index.js")),
		...(await import("../../../src/shared/utils/service-version.js")),
	};
}
/** Writes a due schedule and a thread cut mid-turn into a database no app has open. */
export async function storeDueScheduleAndCutRun(
	databaseFile: string,
	due: Date,
) {
	const { PrismaClient } = await import(
		"../../../src/store/generated/client.js"
	);
	const { SqliteWorkerAdapter } = await import(
		"../../../src/store/sqlite-worker-adapter.js"
	);
	const prisma = new PrismaClient({
		adapter: new SqliteWorkerAdapter({
			url: `file:${databaseFile}`,
			readonly: false,
			fileMustExist: true,
			timeout: 10_000,
		}),
	});
	try {
		await prisma.schedule.create({
			data: {
				id: "due",
				name: "due",
				brief: "x",
				recurrence: JSON.stringify({
					type: "cron",
					expr: "0 9 1 1 *",
					timezone: "UTC",
				}),
				harness: "claude-code",
				missedPolicy: "skip",
				catchUpMinutes: 1,
				bindingsHash: "",
				nextRunAt: due,
			},
		});
		await prisma.thread.create({
			data: {
				id: "cut",
				status: "running",
				harness: "claude-code",
				liveTurn: "answer",
				startedAt: due,
			},
		});
		await prisma.job.create({
			data: {
				id: "cut-job",
				threadId: "cut",
				payload: JSON.stringify({ threadId: "cut", turn: { id: "cut-turn" } }),
				status: "running",
				attempts: 1,
				claimedBy: "gone",
				claimedAt: due,
				heartbeatAt: due,
			},
		});
	} finally {
		await prisma.$disconnect();
	}
}
