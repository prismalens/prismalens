// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where the schedule, limit, clock and script scenarios reach past the API. Each helper is named
 * for what a test means; one that still reaches into internals says what it reaches.
 * App code is imported late: at import time the config is not yet the scenario's.
 */
import type {
	CanonicalEvent,
	CronJob,
	ScheduleDetail,
	ThreadEventsPage,
} from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { vi } from "vitest";
import type { Prisma } from "../../../src/store/index.js";
import { eventually, type ScenarioApp } from "./scenario-app.js";
import { appModules } from "./scheduled.js";

function service<T>(pl: ScenarioApp, type: unknown): T {
	const found = pl.resolve<T>(type);
	if (!found) {
		throw new Error(`the app provides no ${(type as { name: string }).name}`);
	}
	return found;
}

// --- the API ---

/** A GET's body, waiting out the contract's shared throttle. */
async function get<T>(pl: ScenarioApp, path: string): Promise<T> {
	for (;;) {
		const res = await pl.fetchRaw(path);
		if (res.status === 429) {
			await new Promise((r) => setTimeout(r, 300));
			continue;
		}
		const text = await res.text();
		if (!res.ok) {
			throw new Error(`GET ${path} → ${res.status}: ${text.slice(0, 300)}`);
		}
		return JSON.parse(text) as T;
	}
}

type ThreadRecord = {
	status: string;
	liveTurn?: unknown;
	accessLevel?: string | null;
	harness?: string | null;
};
const threadRecord = (pl: ScenarioApp, id: string) =>
	get<ThreadRecord>(pl, threadPath(id));

/** The thread's whole event record, every page of it. */
export async function readThreadEvents(
	pl: ScenarioApp,
	id: string,
): Promise<CanonicalEvent[]> {
	const all: CanonicalEvent[] = [];
	let cursor: number | null = null;
	do {
		const page: ThreadEventsPage = await get<ThreadEventsPage>(
			pl,
			`${threadPath(id)}/events?limit=200${cursor === null ? "" : `&cursor=${cursor}`}`,
		);
		all.push(...page.events);
		cursor = page.nextCursor;
	} while (cursor !== null);
	return all;
}

export const waitForTurnEnd = (pl: ScenarioApp, id: string) =>
	eventually(
		() => threadRecord(pl, id),
		(r) => !["pending", "running"].includes(r.status) && !r.liveTurn,
		"the turn to end",
		30_000,
	);

export const readThreadAccessLevel = async (pl: ScenarioApp, id: string) =>
	(await threadRecord(pl, id)).accessLevel;

export const readThreadHarness = async (pl: ScenarioApp, id: string) =>
	(await threadRecord(pl, id)).harness;

const cronJobs = async (pl: ScenarioApp, threadId: string) =>
	(await get<{ jobs: CronJob[] }>(pl, `/threads/${threadId}/cron`)).jobs;

export const countCronJobs = async (pl: ScenarioApp, threadId: string) =>
	(await cronJobs(pl, threadId)).length;

/** What each of a thread's jobs was asked to do, by name. */
export const readCronJobDefinitions = async (
	pl: ScenarioApp,
	threadId: string,
) =>
	(await cronJobs(pl, threadId))
		.map(({ name, schedule, prompt, recurring }) => ({
			name,
			schedule,
			prompt,
			recurring,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));

export async function readScheduleNextRun(
	pl: ScenarioApp,
	id: string,
): Promise<Date | null> {
	const { schedule } = await get<ScheduleDetail>(pl, `/schedules/${id}`);
	return schedule.nextRunAt ? new Date(schedule.nextRunAt) : null;
}

// --- the app's passes and services ---

/** Reaches SessionLifecycleService.process: one wake pass. */
export async function runWakePass(pl: ScenarioApp, at?: Date): Promise<void> {
	const sessions = await pl.sessions();
	await (at ? sessions.process(at) : sessions.process());
}

/** Reaches CronService.tick: one cron pass. */
export async function runCronPass(pl: ScenarioApp, at: Date): Promise<void> {
	const { CronService } = await appModules();
	await service<InstanceType<typeof CronService>>(pl, CronService).tick(at);
}

/** Reaches CronService.sync: settles a thread's jobs against what its wakes recorded. */
export async function reconcileCronFires(
	pl: ScenarioApp,
	threadId: string,
	since: Date,
): Promise<void> {
	const { CronService } = await appModules();
	await service<InstanceType<typeof CronService>>(pl, CronService).sync(
		threadId,
		since,
	);
}

/** Reaches CronService.create, the service behind `pl_cron_create`. */
export async function agentCreatesCron(
	pl: ScenarioApp,
	threadId: string,
	input: { schedule: string; prompt: string; recurring: boolean },
) {
	const { CronService } = await appModules();
	return service<InstanceType<typeof CronService>>(pl, CronService).create(
		threadId,
		input,
	);
}

/** Reaches ThreadWatchesService.wakeup, the service behind `pl_wakeup_schedule`. */
export async function agentSchedulesWakeup(
	pl: ScenarioApp,
	threadId: string,
	seconds: number,
	reason: string,
) {
	const { ThreadWatchesService } = await import(
		"../../../src/threads/thread-watches.service.js"
	);
	return service<InstanceType<typeof ThreadWatchesService>>(
		pl,
		ThreadWatchesService,
	).wakeup(threadId, seconds, reason);
}

/** Reaches CronService.pass and .idle, and SchedulesService.kick: a cron pass held open. */
export async function holdCronPass(pl: ScenarioApp) {
	const { CronService, SchedulesService } = await appModules();
	const cron = service<InstanceType<typeof CronService>>(pl, CronService);
	const schedules = service<InstanceType<typeof SchedulesService>>(
		pl,
		SchedulesService,
	);
	// The app ticks on its own too, and a tick under way would swallow the test's.
	await cron.idle();
	const inner = cron as unknown as Record<"pass", (now: Date) => Promise<void>>;
	const pass = inner.pass.bind(cron);
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	const slow = vi.spyOn(inner, "pass").mockImplementation(async (now) => {
		await held;
		await pass(now);
	});
	const idle = vi.spyOn(cron, "idle");
	return {
		tick: () => cron.tick(),
		kick: () => schedules.kick(),
		release: () => release(),
		/** Watches for a pass waiting on the one under way. */
		idle,
		restore: () => {
			release();
			slow.mockRestore();
			idle.mockRestore();
		},
	};
}

/** Reaches ThreadRunsService.appendEvents: the record of a removed message fails to write. */
export async function failRecordingRemovals(
	pl: ScenarioApp,
): Promise<() => void> {
	const { ThreadRunsService } = await import(
		"../../../src/threads/runs/thread-runs.service.js"
	);
	const store = service<InstanceType<typeof ThreadRunsService>>(
		pl,
		ThreadRunsService,
	);
	const append = store.appendEvents.bind(store);
	const broken = vi
		.spyOn(store, "appendEvents")
		.mockImplementation(async (thread, batch) => {
			if (
				batch.some((e) => e.kind === "message_inbound" && e.cause === "removed")
			)
				throw new Error("disk full");
			return append(thread, batch);
		});
	return () => broken.mockRestore();
}

/**
 * Reaches SessionLifecycleService.onSettled and its private `wakes.finish`: nothing after a
 * wake's admission runs, neither the wake's end nor the run's settle hook.
 */
export async function crashAfterWakeAdmission(
	pl: ScenarioApp,
): Promise<() => void> {
	const sessions = await pl.sessions();
	const { wakes } = sessions as unknown as {
		wakes: { finish: (...a: unknown[]) => Promise<boolean> };
	};
	const crash = vi
		.spyOn(wakes, "finish")
		.mockRejectedValue(new Error("crashed after admission"));
	const unsettled = vi.spyOn(sessions, "onSettled").mockResolvedValue();
	return () => {
		crash.mockRestore();
		unsettled.mockRestore();
	};
}

/** Reaches SchedulesService.evaluate: one pass over the schedules due at `at`. */
export async function evaluateSchedules(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	const { SchedulesService } = await appModules();
	await service<InstanceType<typeof SchedulesService>>(
		pl,
		SchedulesService,
	).evaluate(at);
}

const lifecycle = async (pl: ScenarioApp) => {
	const { ThreadLifecycleService } = await appModules();
	return service<InstanceType<typeof ThreadLifecycleService>>(
		pl,
		ThreadLifecycleService,
	);
};

/** Reaches ThreadLifecycleService.teardownDue: ends what settled threads held, as of `at`. */
export async function runTeardownPass(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	await (await lifecycle(pl)).teardownDue(at);
}

/** Reaches ThreadLifecycleService.autoSettle: the quiet pass. */
export async function runQuietSettlePass(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	await (await lifecycle(pl)).autoSettle(at);
}

/** Reaches ThreadLifecycleService.tick: the whole lifecycle pass. */
export async function runLifecyclePass(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	await (await lifecycle(pl)).tick(at);
}

/** Reaches PrSubscriptionsService.tick: one pull request poll. */
export async function runPullRequestPass(
	pl: ScenarioApp,
	at: Date,
): Promise<void> {
	const { PrSubscriptionsService } = await appModules();
	await service<InstanceType<typeof PrSubscriptionsService>>(
		pl,
		PrSubscriptionsService,
	).tick(at);
}

/** Reaches PullRequestsService.forgetRemotes: seeded projects are read again. */
export async function forgetCachedRemotes(pl: ScenarioApp): Promise<void> {
	const { PullRequestsService } = await appModules();
	service<InstanceType<typeof PullRequestsService>>(
		pl,
		PullRequestsService,
	).forgetRemotes();
}

/** Reaches ThreadTreeService.tick: one delivery pass between threads. */
export async function runThreadTreePass(pl: ScenarioApp): Promise<void> {
	const { ThreadTreeService } = await import(
		"../../../src/threads/tree/thread-tree.service.js"
	);
	await service<InstanceType<typeof ThreadTreeService>>(
		pl,
		ThreadTreeService,
	).tick();
}

/** Reaches the stop-pause module: the hold a Stop writes over a thread's schedules. */
export async function holdSchedulesForStop(
	pl: ScenarioApp,
	threadId: string,
): Promise<void> {
	const { pauseForStop } = await import(
		"../../../src/automation/wakes/stop-pause.js"
	);
	await (await pl.prisma()).$transaction((tx) => pauseForStop(tx, threadId));
}

/** Reaches the stop-pause module: what runs when a stopped turn ends. */
export async function endStoppedTurn(
	pl: ScenarioApp,
	threadId: string,
): Promise<void> {
	const { turnEnded } = await import(
		"../../../src/automation/wakes/stop-pause.js"
	);
	await turnEnded(await pl.prisma(), threadId, true);
}

/** Reaches the gateway: the address and token a run's agent calls its tools with. */
export async function leaseAgentTools(pl: ScenarioApp, threadId: string) {
	const leased = await (await pl.gateway()).lease(
		threadId,
		"prismalens-access",
		undefined,
		{ subject: "none", attended: true },
	);
	if (!leased) throw new Error("no gateway lease");
	return leased;
}

// --- app modules a test stands on ---

/** Reaches the host clock: the door the app arms its own timers through. */
export async function appTimers() {
	const { setTimeout } = await import("../../../src/host/clock.js");
	return { setTimeout };
}

/** Reaches the code-host fixture: a fake GitHub. */
export async function fakeCodeHost() {
	const { FakeCodeHost } = await import(
		"../../../src/threads/code-hosts/__fixtures__/fake-code-host.js"
	);
	return new FakeCodeHost();
}

/** Reaches the access module: what a view-only device is told. */
export const viewOnlyRefusal = () =>
	import("../../../src/host/access/owner.js");

/** Reaches the auth store: a pairing link for a device that is not the owner's. */
export async function createPairingToken(
	pl: ScenarioApp,
	label: string,
	kind: "viewer" | "device",
) {
	const { createPairingLink, prismaPairingStore, READ_SCOPE, DEVICE_SCOPES } =
		await import("../../../src/host/auth/index.js");
	return createPairingLink(prismaPairingStore(await pl.prisma()), {
		label,
		scopes: kind === "viewer" ? [READ_SCOPE] : DEVICE_SCOPES,
	});
}

/**
 * Wraps `@prismalens/agent-host`'s createWorkspace: the app has no setting for how long a silent
 * script is given, so a spec's module mock shortens it where the worktree is made.
 */
export function withScriptSilence<
	M extends typeof import("@prismalens/agent-host"),
>(real: M, setupSilenceMs: number): M {
	return {
		...real,
		createWorkspace: (input: Parameters<M["createWorkspace"]>[0]) =>
			real.createWorkspace({ setupSilenceMs, ...input }),
	};
}

// --- threads: database ---

/** Reaches the threads table: a thread written without an agent turn. */
export async function seedThread(
	pl: ScenarioApp,
	data: Prisma.ThreadUncheckedCreateInput,
) {
	return (await pl.prisma()).thread.create({ data });
}

/** Reaches the threads table: facts the thread's own answer leaves out. */
export async function readThreadRow(pl: ScenarioApp, id: string) {
	return (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
}

/** Reaches the threads table: puts a thread in a state no route can. */
export async function forceThread(
	pl: ScenarioApp,
	id: string,
	data: Prisma.ThreadUncheckedUpdateInput,
) {
	await (await pl.prisma()).thread.update({ where: { id }, data });
}

/** Reaches the threads table: a thread gone for good, with no Undo. */
export async function purgeThread(pl: ScenarioApp, id: string) {
	await (await pl.prisma()).thread.delete({ where: { id } });
}

/** Reaches the threads table: the threads a schedule started. */
export async function readScheduleThreads(pl: ScenarioApp, scheduleId: string) {
	return (await pl.prisma()).thread.findMany({
		where: { scheduleId },
		select: { id: true },
	});
}

/** Reaches the jobs table: the dispatch job of a thread's turn. */
export async function readRunJob(pl: ScenarioApp, threadId: string) {
	return (await pl.prisma()).job.findUnique({ where: { threadId } });
}

/** Reaches the thread_events table: when the newest event was stored. */
export async function readLastEventStoredAt(pl: ScenarioApp, threadId: string) {
	const row = await (await pl.prisma()).threadEvent.findFirstOrThrow({
		where: { threadId },
		orderBy: { seq: "desc" },
	});
	return row.createdAt;
}

/** Reaches the thread_events table: every time the thread was auto-paused, with no paging. */
export async function countAutoPauses(pl: ScenarioApp, threadId: string) {
	return (await pl.prisma()).threadEvent.count({
		where: { threadId, event: { contains: '"kind":"auto_paused"' } },
	});
}

/**
 * Reaches the thread_events table: the messages that reached the agent, over a record too long to
 * page through the throttled route.
 */
export async function readStoredOperatorMessages(
	pl: ScenarioApp,
	threadId: string,
): Promise<Extract<CanonicalEvent, { kind: "operator_message" }>[]> {
	const rows = await (await pl.prisma()).threadEvent.findMany({
		where: { threadId, event: { contains: '"kind":"operator_message"' } },
		select: { event: true },
	});
	return rows.map((e) => JSON.parse(e.event));
}

/** Reaches the thread_messages table: what other threads sent this one. */
export async function readThreadInbox(pl: ScenarioApp, toId: string) {
	return (await pl.prisma()).threadMessage.findMany({
		where: { toId },
		orderBy: { createdAt: "asc" },
	});
}

/** Reaches the queue_items table: a removed message's Undo window is over. */
export async function endRemovalUndoWindow(pl: ScenarioApp, id: string) {
	await (await pl.prisma()).queueItem.update({
		where: { id },
		data: { endedAt: new Date(Date.now() - 60_000) },
	});
}

/** Reaches the queue_items table: how a queued message stands. */
export async function readQueuedMessageState(pl: ScenarioApp, id: string) {
	return (await (await pl.prisma()).queueItem.findUnique({ where: { id } }))
		?.state;
}

// --- cron jobs and wakes: database ---

/** Reaches the cron_jobs table: a job with fields the route would not take. */
export async function seedCronJob(
	pl: ScenarioApp,
	data: Prisma.CronJobUncheckedCreateInput,
) {
	return (await pl.prisma()).cronJob.create({ data });
}

/** Reaches the cron_jobs table: the stored row, or null. */
export async function readCronJob(pl: ScenarioApp, id: string) {
	return (await pl.prisma()).cronJob.findUnique({ where: { id } });
}

/** Reaches the cron_jobs table: a thread's stored rows, oldest first. */
export async function readCronJobRows(pl: ScenarioApp, threadId: string) {
	return (await pl.prisma()).cronJob.findMany({
		where: { threadId },
		orderBy: { createdAt: "asc" },
	});
}

/** Reaches the cron_jobs table: the rows of several threads or ids, by name. */
export async function readCronJobRowsByName(
	pl: ScenarioApp,
	where: { ids: string[] } | { threadIds: string[] },
) {
	return (await pl.prisma()).cronJob.findMany({
		where:
			"ids" in where
				? { id: { in: where.ids } }
				: { threadId: { in: where.threadIds } },
		orderBy: { name: "asc" },
	});
}

/** Reaches the cron_jobs table: moves a job's times, as time passing would. */
export async function forceCronJob(
	pl: ScenarioApp,
	id: string,
	data: Prisma.CronJobUncheckedUpdateInput,
) {
	await (await pl.prisma()).cronJob.update({ where: { id }, data });
}

/** Reaches the cron_jobs table: moves the Stop's time on all of a thread's jobs. */
export async function backdateCronStops(
	pl: ScenarioApp,
	threadId: string,
	stoppedAt: Date,
) {
	await (await pl.prisma()).cronJob.updateMany({
		where: { threadId },
		data: { stoppedAt },
	});
}

/** Reaches the cron_jobs table: a job gone with no record of its removal. */
export async function purgeCronJob(pl: ScenarioApp, id: string) {
	await (await pl.prisma()).cronJob.delete({ where: { id } });
}

/** Reaches the cron_fires table: a history too long to make by firing. */
export async function seedCronFires(
	pl: ScenarioApp,
	data: Prisma.CronFireCreateManyInput[],
) {
	await (await pl.prisma()).cronFire.createMany({ data });
}

/** Reaches the thread_wakes table: a wake written as the app would hold it. */
export async function seedWake(
	pl: ScenarioApp,
	data: Prisma.ThreadWakeUncheckedCreateInput,
) {
	return (await pl.prisma()).threadWake.create({ data });
}

/** Reaches the thread_wakes table: one wake, or null. */
export async function readWake(pl: ScenarioApp, id: string) {
	return (await pl.prisma()).threadWake.findUnique({ where: { id } });
}

/** Reaches the thread_wakes table: a thread's wakes that match, in stored order. */
export async function readWakes(
	pl: ScenarioApp,
	threadId: string,
	where: Prisma.ThreadWakeWhereInput = {},
) {
	return (await pl.prisma()).threadWake.findMany({
		where: { ...where, threadId },
	});
}

/** Reaches the thread_wakes table: moves a wake's times. */
export async function forceWake(
	pl: ScenarioApp,
	id: string,
	data: Prisma.ThreadWakeUncheckedUpdateInput,
) {
	await (await pl.prisma()).threadWake.update({ where: { id }, data });
}

/** Reaches the thread_wakes table: how many of a thread's wakes stand in each kind and state. */
export async function countWakesByState(pl: ScenarioApp, threadId: string) {
	return (await pl.prisma()).threadWake.groupBy({
		by: ["kind", "state"],
		where: { threadId },
		_count: true,
	});
}

// --- schedules, pull requests, projects, settings: database ---

/** Reaches the schedules table: moves a schedule's next time. */
export async function setScheduleNextRun(
	pl: ScenarioApp,
	id: string,
	nextRunAt: Date,
) {
	await (await pl.prisma()).schedule.update({
		where: { id },
		data: { nextRunAt },
	});
}

/** Reaches the schedules table: every stored schedule, counted. */
export async function countSchedules(pl: ScenarioApp) {
	return (await pl.prisma()).schedule.count();
}

/** Reaches the pull_requests table: a pull request linked with no code host. */
export async function seedPullRequest(
	pl: ScenarioApp,
	data: Prisma.PullRequestUncheckedCreateInput,
) {
	return (await pl.prisma()).pullRequest.create({ data });
}

/** Reaches the pr_subscriptions table: a subscription written directly. */
export async function seedPrSubscription(
	pl: ScenarioApp,
	data: Prisma.PrSubscriptionUncheckedCreateInput,
) {
	return (await pl.prisma()).prSubscription.create({ data });
}

/** Reaches the pr_polls table: where a pull request's polling stands. */
export async function seedPrPoll(
	pl: ScenarioApp,
	data: Prisma.PrPollUncheckedCreateInput,
) {
	await (await pl.prisma()).prPoll.create({ data });
}

/** Reaches the pr_subscriptions table: one subscription. */
export async function readPrSubscription(pl: ScenarioApp, id: string) {
	return (await pl.prisma()).prSubscription.findUniqueOrThrow({
		where: { id },
	});
}

/** Reaches the pr_deliveries table: which host events the thread was given. */
export async function readPrDeliveries(pl: ScenarioApp, threadId: string) {
	return (await pl.prisma()).prDelivery.findMany({
		where: { threadId },
		select: { dedupeKey: true, state: true },
		orderBy: { dedupeKey: "asc" },
	});
}

/** Reaches the database with a trigger: a Stop cannot write its hold on subscriptions. */
export async function refuseSubscriptionHolds() {
	const { prisma } = await import("../../../src/store/index.js");
	await prisma.$executeRawUnsafe(
		"CREATE TRIGGER refuse_hold BEFORE UPDATE OF stoppedAt ON pr_subscriptions BEGIN SELECT RAISE(ABORT, 'write refused'); END",
	);
	return async () => {
		await prisma.$executeRawUnsafe("DROP TRIGGER refuse_hold");
	};
}

/** Reaches the repositories table: a project on a remote that is never cloned. */
export async function seedRepository(
	pl: ScenarioApp,
	data: Prisma.RepositoryUncheckedCreateInput,
) {
	await (await pl.prisma()).repository.create({ data });
}

/** Reaches the repositories table: everything a project write would change. */
export async function readStoredProject(pl: ScenarioApp, id: string) {
	return (await pl.prisma()).repository.findUniqueOrThrow({ where: { id } });
}

/** Reaches the repositories table: saved commands no route would accept. */
export async function corruptProjectCommands(
	pl: ScenarioApp,
	id: string,
	overrides: string,
) {
	await (await pl.prisma()).repository.update({
		where: { id },
		data: { overrides },
	});
}

/** Reaches the settings table: a thread list setting, until `restore`. */
export async function overrideThreadSettings(pl: ScenarioApp, value: string) {
	const { setting } = await pl.prisma();
	const key = "threads.list";
	const before = await setting.findUnique({ where: { key } });
	await setting.upsert({
		where: { key },
		create: { key, value },
		update: { value },
	});
	return async () => {
		if (before)
			await setting.update({ where: { key }, data: { value: before.value } });
		else await setting.delete({ where: { key } });
	};
}

/** Reaches the settings table: the row holding the default permission levels. */
export async function readStoredAccessLevels(pl: ScenarioApp) {
	return (await pl.prisma()).setting.findFirstOrThrow({
		where: { value: { contains: '"accessLevels"' } },
	});
}

/** Reaches the settings table: one row's stored text. */
export async function readStoredSetting(pl: ScenarioApp, key: string) {
	return (await pl.prisma()).setting.findUnique({ where: { key } });
}

/** Reaches the settings table: stored text no route would accept. */
export async function writeStoredSetting(
	pl: ScenarioApp,
	key: string,
	value: string,
) {
	await (await pl.prisma()).setting.update({ where: { key }, data: { value } });
}

/** Reaches the settings table: the first row whose text names `part`. */
export async function readStoredSettingHolding(pl: ScenarioApp, part: string) {
	const rows = await (await pl.prisma()).setting.findMany({
		where: { value: { contains: part } },
	});
	return rows[0];
}

/**
 * Reaches the database client: a row written in a transaction that waits on `wait`, which is
 * started inside it.
 */
export async function writeSettingInTransaction(
	pl: ScenarioApp,
	key: string,
	value: string,
	wait: () => Promise<void>,
) {
	return (await pl.prisma()).$transaction(async (tx) => {
		await wait();
		return tx.setting.create({ data: { key, value } });
	});
}
