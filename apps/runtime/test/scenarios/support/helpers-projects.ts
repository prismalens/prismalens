// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Where these scenarios reach past the API. A backend move changes this file, not the test bodies.
 * App code is imported inside each helper: a static import would load it into every scenario, before
 * the scenario names its workspace or replaces a module.
 */
import { vi } from "vitest";
import type { Runtime } from "../../../src/bootstrap/services.js";
import type { LaunchFailure } from "../../../src/host/browser/browser-engine.js";
import type { BrowserHostService } from "../../../src/host/browser/browser-host.service.js";
import type { DesktopChannel } from "../../../src/host/browser/desktop-browser.js";
import type { Prisma } from "../../../src/store/index.js";
import type { DispatchService } from "../../../src/threads/dispatch/dispatch.service.js";
import type { HttpRoute } from "../../../src/transport/http/app.js";
import type {
	ServerRef,
	SignIns,
} from "../../../src/transport/tool-servers/sign-ins.js";
import type { ScenarioApp } from "./scenario-app.js";

/** The running app's own service of this class. */
function serviceOf<T>(pl: ScenarioApp, type: unknown): T {
	const found = pl.resolve<T>(type);
	if (!found) throw new Error("the app does not provide it");
	return found;
}

const db = (pl: ScenarioApp) => pl.prisma();

// ---------------------------------------------------------------------------
// Stored rows. Each reaches into the database client.
// ---------------------------------------------------------------------------

type ThreadWhere = Prisma.ThreadWhereInput;

/** Database: the thread row; throws when there is none. */
export const readThreadRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).thread.findUniqueOrThrow({ where: { id } });

/** Database: the thread row, or null. */
export const findThreadRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).thread.findUnique({ where: { id } });

/** Database: how many threads are stored. */
export const countThreads = async (pl: ScenarioApp, where?: ThreadWhere) =>
	(await db(pl)).thread.count({ where });

/** Database: every thread row's id, in id order. */
export const readThreadIds = async (pl: ScenarioApp) =>
	(await db(pl)).thread.findMany({
		select: { id: true },
		orderBy: { id: "asc" },
	});

/** Database: a project's threads, by title. */
export const readProjectThreads = async (
	pl: ScenarioApp,
	repositoryId: string,
) =>
	(await db(pl)).thread.findMany({
		where: { repositoryId },
		orderBy: { title: "asc" },
	});

/** Database: writes a thread row as given. */
export const seedThread = async (
	pl: ScenarioApp,
	data: Prisma.ThreadUncheckedCreateInput,
) => (await db(pl)).thread.create({ data });

/** Database: changes a thread row. */
export const changeThreadRow = async (
	pl: ScenarioApp,
	id: string,
	data: Prisma.ThreadUncheckedUpdateInput,
) => (await db(pl)).thread.update({ where: { id }, data });

/** Database: how many jobs of this thread, or matching, are stored. */
export const countJobs = async (pl: ScenarioApp, where: Prisma.JobWhereInput) =>
	(await db(pl)).job.count({ where });

/** Database: the thread's job row, or null. */
export const readThreadJob = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).job.findUnique({ where: { threadId } });

/** Database: writes a job row as given. */
export const seedJob = async (
	pl: ScenarioApp,
	data: Prisma.JobUncheckedCreateInput,
) => (await db(pl)).job.create({ data });

/** Database: how many checkout leases the thread holds. */
export const countCheckoutLeases = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).checkoutLease.count({ where: { threadId } });

/** Database: writes one stored event. */
export const seedEvent = async (
	pl: ScenarioApp,
	data: Prisma.ThreadEventUncheckedCreateInput,
) => (await db(pl)).threadEvent.create({ data });

/** Database: writes a thread wake. */
export const seedWake = async (
	pl: ScenarioApp,
	data: Prisma.ThreadWakeUncheckedCreateInput,
) => (await db(pl)).threadWake.create({ data });

/** Database: marks a wake done. */
export const finishWake = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).threadWake.update({ where: { id }, data: { state: "done" } });

/** Database: writes a schedule row. */
export const seedSchedule = async (
	pl: ScenarioApp,
	data: Prisma.ScheduleUncheckedCreateInput,
) => (await db(pl)).schedule.create({ data });

/** Database: changes a schedule row. */
export const changeScheduleRow = async (
	pl: ScenarioApp,
	id: string,
	data: Prisma.ScheduleUncheckedUpdateInput,
) => (await db(pl)).schedule.update({ where: { id }, data });

/** Database: the schedule row, or null. */
export const findScheduleRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).schedule.findUnique({ where: { id } });

/** Database: how many schedules are stored. */
export const countSchedules = async (pl: ScenarioApp) =>
	(await db(pl)).schedule.count();

/** Database: how many ticks a schedule has. */
export const countTicks = async (pl: ScenarioApp, scheduleId: string) =>
	(await db(pl)).scheduleTick.count({ where: { scheduleId } });

/** Database: writes a thread's cron job. */
export const seedCronJob = async (
	pl: ScenarioApp,
	data: Prisma.CronJobUncheckedCreateInput,
) => (await db(pl)).cronJob.create({ data });

/** Database: writes an attention event. */
export const seedAttention = async (
	pl: ScenarioApp,
	data: Prisma.AttentionEventUncheckedCreateInput,
) => (await db(pl)).attentionEvent.create({ data });

/** Database: the thread's attention row. */
export const readThreadAttention = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).threadAttention.findUniqueOrThrow({ where: { threadId } });

/** Database: writes a pull request row. */
export const seedPullRequest = async (
	pl: ScenarioApp,
	data: Prisma.PullRequestUncheckedCreateInput,
) => (await db(pl)).pullRequest.create({ data });

/** Database: how many pull request rows have this id. */
export const countPullRequests = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).pullRequest.count({ where: { id } });

/** Database: writes a pull request subscription. */
export const seedPrSubscription = async (
	pl: ScenarioApp,
	data: Prisma.PrSubscriptionUncheckedCreateInput,
) => (await db(pl)).prSubscription.create({ data });

/** Database: how many pushes still wait to be delivered. */
export const countUndeliveredPushes = async (pl: ScenarioApp) =>
	(await db(pl)).pushOutbox.count({ where: { deliveredAt: null } });

/** Database: writes a project row. */
export const seedProject = async (
	pl: ScenarioApp,
	data: Prisma.RepositoryUncheckedCreateInput,
) => (await db(pl)).repository.create({ data });

/** Database: the project row, or null, a removed one included. */
export const findProjectRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).repository.findUnique({ where: { id } });

/** Database: the project row; throws when there is none. */
export const readProjectRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).repository.findUniqueOrThrow({ where: { id } });

/** Database: when the project was removed, or null. */
export const readRemovedAt = async (pl: ScenarioApp, id: string) =>
	(
		await (
			await db(pl)
		).withRemoved.repository.findUniqueOrThrow({ where: { id } })
	).removedAt;

/** Database: every project row, in id order. */
export const readProjects = async (pl: ScenarioApp) =>
	(await db(pl)).repository.findMany({ orderBy: { id: "asc" } });

/** Database: the cards a thread filed, oldest first. */
export const readProposals = async (pl: ScenarioApp, threadId: string) =>
	(await db(pl)).proposal.findMany({
		where: { threadId },
		orderBy: { createdAt: "asc" },
	});

/** Database: deletes a login's row, leaving its folder. */
export const dropAgentInstanceRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).agentInstance.delete({ where: { id } });

/** Database: the reads a caller makes, and the same reads with removed projects' rows left in. */
export const hiddenRowReads = (pl: ScenarioApp) => db(pl);

/** Database: a paired host as stored. */
export const readPairedHostRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).pairedHost.findUniqueOrThrow({ where: { id } });

/** Database: a pairing link as stored. */
export const readPairingLinkRow = async (pl: ScenarioApp, id: string) =>
	(await db(pl)).pairingLink.findUniqueOrThrow({ where: { id } });

/** Database: a stored setting, or null. */
export const findSettingRow = async (pl: ScenarioApp, key: string) =>
	(await db(pl)).setting.findUnique({ where: { key } });

/** Database: a stored setting; throws when there is none. */
export const readSettingRow = async (pl: ScenarioApp, key: string) =>
	(await db(pl)).setting.findUniqueOrThrow({ where: { key } });

/** Database: every stored setting whose key starts so. */
export const readSettingRows = async (pl: ScenarioApp, prefix: string) =>
	(await db(pl)).setting.findMany({ where: { key: { startsWith: prefix } } });

/** Database: writes a new setting. */
export const seedSetting = async (
	pl: ScenarioApp,
	data: Prisma.SettingUncheckedCreateInput,
) => (await db(pl)).setting.create({ data });

/** Database: overwrites a setting's stored value. */
export const changeSettingValue = async (
	pl: ScenarioApp,
	key: string,
	value: string,
) => (await db(pl)).setting.update({ where: { key }, data: { value } });

/** Database: every table's rows but the paired devices' own, as one string each. */
export async function readAllStoredRows(
	pl: ScenarioApp,
): Promise<Record<string, string>> {
	const { Prisma } = await import("../../../src/store/index.js");
	const client = await db(pl);
	const tables = await client.$queryRaw<{ name: string }[]>`
		SELECT name FROM sqlite_master
		WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'device_session'`;
	const out: Record<string, string> = {};
	for (const { name } of tables)
		out[name] = JSON.stringify(
			await client.$queryRaw(Prisma.raw(`SELECT * FROM "${name}"`)),
			(_, v) => (typeof v === "bigint" ? String(v) : v),
		);
	return out;
}

/** Database: fails the next save of this permission mode, as a full disk would. */
export async function failAgentModeSave(
	pl: ScenarioApp,
	agentMode: string,
	error: Error,
) {
	const { thread } = await db(pl);
	const write = thread.updateMany.bind(thread);
	return vi
		.spyOn(thread, "updateMany")
		.mockImplementation(((args: { data: { agentMode?: string } }) =>
			args.data.agentMode === agentMode
				? Promise.reject(error)
				: write(args as never)) as never);
}

// ---------------------------------------------------------------------------
// The database outside a ScenarioApp: a spec that forks or starts PrismaLens itself.
// ---------------------------------------------------------------------------

/** Database: the store's own client. */
const store = async () => (await import("../../../src/store/index.js")).prisma;

/** Database: closes the store's client. */
export const closeStore = async () => (await store()).$disconnect();

/** Auth internals: a pairing link written straight to the store. */
export async function pairingLinkInStore(
	label: string,
	scopes: readonly string[],
) {
	const { createPairingLink, prismaPairingStore } = await import(
		"../../../src/host/auth/index.js"
	);
	return createPairingLink(prismaPairingStore(await store()), {
		label,
		scopes: scopes as never,
	});
}

/** Auth internals: a pairing link of the running app. */
export async function pairingLink(
	pl: ScenarioApp,
	label: string,
	scopes: readonly string[],
) {
	const { createPairingLink, prismaPairingStore } = await import(
		"../../../src/host/auth/index.js"
	);
	return createPairingLink(prismaPairingStore(await db(pl)), {
		label,
		scopes: scopes as never,
	});
}

/** Auth module: the scope sets a device is paired with, and the name of its cookie. */
export const authNames = () => import("../../../src/host/auth/index.js");

/** Config module: the message a launcher sends to ask for a stop. */
export const launcherStopMessage = async () =>
	(await import("../../../src/host/config/index.js")).LAUNCHER_STOP_MESSAGE;

/** Config module: where a login's folder lives. */
export const agentInstanceFolder = async (id: string) =>
	(await import("../../../src/host/config/index.js"))
		.homePaths()
		.agentInstance(id);

// ---------------------------------------------------------------------------
// Modules replaced before the app loads them. Call at the top of the spec, before boot.
// ---------------------------------------------------------------------------

/** Module `host/browser/desktop-browser`: the desktop channel the app booted next is given. */
export function useDesktopChannel(wire: {
	channel: DesktopChannel | undefined;
}): void {
	vi.doMock(
		import("../../../src/host/browser/desktop-browser.js"),
		async (original) => {
			const real = await original();
			return {
				...real,
				DesktopBrowser: class extends real.DesktopBrowser {
					constructor() {
						super(wire.channel);
					}
				},
			};
		},
	);
}

/** Modules `threads/git-host-write` and `integrations/api/git-access`: the remote is reachable and pushes are recorded. */
export function fakeRemotePushes(
	pushed: { url: string; branch: string; sha: string }[],
	headSha: () => string,
): void {
	vi.doMock("../../../src/threads/git-host-write.js", async (actual) => ({
		...(await actual<
			typeof import("../../../src/threads/git-host-write.js")
		>()),
		fetchBranch: async () => headSha(),
		pushHead: async (
			_cwd: string,
			url: string,
			branch: string,
			sha: string,
		) => {
			pushed.push({ url, branch, sha });
			return branch;
		},
	}));
	vi.doMock("../../../src/integrations/api/git-access.js", async (actual) => ({
		...(await actual<
			typeof import("../../../src/integrations/api/git-access.js")
		>()),
		gitReach: async () => true,
	}));
}

/** Module `host/config/held-files`: deleting `held.folder` fails, as a file held open does on Windows. */
export async function holdFolderOpen(held: {
	folder: string | null;
}): Promise<void> {
	const { resolve } = await import("node:path");
	vi.doMock("../../../src/host/config/held-files.js", async (original) => {
		const real =
			await original<typeof import("../../../src/host/config/held-files.js")>();
		return {
			...real,
			rmSync: (...args: Parameters<typeof real.rmSync>) => {
				if (held.folder !== null && resolve(String(args[0])) === held.folder)
					throw new Error("EPERM: held open");
				return real.rmSync(...args);
			},
		};
	});
}

/** Module `transport/tool-servers/switch`: tool server sign-in follows `app.on`. */
export function switchToolSignIn(app: { on: boolean }): void {
	vi.doMock("../../../src/transport/tool-servers/switch.js", () => ({
		get TOOL_SIGN_IN() {
			return app.on;
		},
	}));
}

// ---------------------------------------------------------------------------
// The browser. Reaches into BrowserHostService and the browser engine.
// ---------------------------------------------------------------------------

/** Service `BrowserHostService`: the running app's browser, as a run and the person use it. */
export async function threadBrowser(
	pl: ScenarioApp,
): Promise<BrowserHostService> {
	const { BrowserHostService } = await import(
		"../../../src/host/browser/browser-host.service.js"
	);
	return serviceOf(pl, BrowserHostService);
}

/** Private field `BrowserHostService.engine`: closes the host's own engine under it. */
export async function closeHostEngine(host: BrowserHostService): Promise<void> {
	const engine = (
		host as unknown as {
			engine: { context: { close(): Promise<void> } } | null;
		}
	).engine;
	await engine?.context.close();
}

/** Module `host/browser/browser-engine`: starts an engine and closes it; false when this machine has none. */
export async function probeBrowserEngine(
	dir: string,
	failures: LaunchFailure[],
	timeoutMs: number,
) {
	const { launchEngine } = await import(
		"../../../src/host/browser/browser-engine.js"
	);
	const probe = await launchEngine(dir, failures, timeoutMs);
	await probe?.context.close();
	return !!probe;
}

/** Module `host/browser/browser-frame`: a frame's own width and height. */
export const frameSizeReader = async () =>
	(await import("../../../src/host/browser/browser-frame.js")).jpegSize;

/** Module `host/clock`: holds back the wait the desktop browser arms for a tab, and no other work's. */
export const holdDesktopTabWait = (held: Array<() => void>) =>
	holdTimers(10_000, held, (stack) => stack.includes("desktop-browser.ts"));

/** Module `host/clock`: holds back the app's timers of `ms` until the test fires them. Restore with `null`. */
export async function holdTimers(
	ms: number | null,
	held: Array<() => void> = [],
	only: (stack: string) => boolean = () => true,
): Promise<void> {
	const clock = await import("../../../src/host/clock.js");
	if (ms === null) return clock.useTimers(null);
	clock.useTimers({
		setTimeout: ((fn: () => void, wait?: number) =>
			wait === ms && only(new Error().stack ?? "")
				? held.push(fn)
				: setTimeout(fn, wait)) as typeof setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
	});
}

// ---------------------------------------------------------------------------
// Running services.
// ---------------------------------------------------------------------------

/** Service of asks: what a thread waits on. */
export const pendingAsks = async (pl: ScenarioApp, threadId: string) =>
	(await pl.asks()).pending(threadId);

/** Gateway service: a run's own address and token for its tools; a second lease replaces the token. */
export async function leaseRunGateway(pl: ScenarioApp, runId: string) {
	const lease = await (await pl.gateway()).lease(
		runId,
		"prismalens-preview",
		undefined,
		{
			subject: "none",
		},
	);
	if (!lease) throw new Error("no gateway lease");
	return lease;
}

/** Service `DispatchService`: what a run started with these choices would get. */
export async function resolveRunDefaults(
	pl: ScenarioApp,
	choices: Parameters<DispatchService["resolveHarness"]>[0],
) {
	const { DispatchService } = await import(
		"../../../src/threads/dispatch/dispatch.service.js"
	);
	return serviceOf<DispatchService>(pl, DispatchService).resolveHarness(
		choices,
	);
}

/** Method `HarnessModelsService.checked`: the agent and one of its logins list only these modes, whatever their last check found. */
export async function listAgentModes(
	pl: ScenarioApp,
	agent: string,
	login: string,
	modes: string[],
) {
	const { HarnessModelsService } = await import(
		"../../../src/agents/harness/harness-models.service.js"
	);
	const models = serviceOf<InstanceType<typeof HarnessModelsService>>(
		pl,
		HarnessModelsService,
	);
	const checked = models.checked.bind(models);
	const listed = modes.map((id) => ({ id, name: id }));
	return vi.spyOn(models, "checked").mockImplementation((id, runtime) => {
		const found = checked(id, runtime) ?? checked(agent);
		return found && (id === agent || id === login)
			? { ...found, modes: listed }
			: checked(id, runtime);
	});
}

/** Method `DispatchService.withAdmission`: runs `before` for each admission of a thread, then admits. */
export async function gateAdmissions(
	pl: ScenarioApp,
	before: (threadId: string) => Promise<void>,
) {
	const { DispatchService } = await import(
		"../../../src/threads/dispatch/dispatch.service.js"
	);
	const dispatch = serviceOf<DispatchService>(pl, DispatchService);
	const admit = dispatch.withAdmission.bind(dispatch);
	return vi
		.spyOn(dispatch, "withAdmission")
		.mockImplementation(async (thread, work) => {
			await before(thread);
			return admit(thread, work);
		});
}

/** Service `ThreadLifecycleService`: what stops and ends a thread's runs. */
async function threadLifecycle(pl: ScenarioApp) {
	const { ThreadLifecycleService } = await import(
		"../../../src/threads/thread-lifecycle.service.js"
	);
	return serviceOf<InstanceType<typeof ThreadLifecycleService>>(
		pl,
		ThreadLifecycleService,
	);
}

type Stopping = "stopRunning" | "endProcesses";

/** `ThreadLifecycleService.stopRunning` / `endProcesses`: runs `around` in place of one, handing it the real one. */
export async function aroundStopping<M extends Stopping>(
	pl: ScenarioApp,
	method: M,
	around: (
		ids: string[],
		real: (ids: string[]) => Promise<unknown>,
	) => Promise<unknown>,
) {
	const life = await threadLifecycle(pl);
	const real = (life[method] as (ids: string[]) => Promise<unknown>).bind(life);
	return vi
		.spyOn(life, method as Stopping)
		.mockImplementation(((ids: string[]) => around(ids, real)) as never);
}

/** `ThreadLifecycleService.stopRunning`: the next stop fails. */
export const failNextStop = async (pl: ScenarioApp, error: Error) =>
	vi
		.spyOn(await threadLifecycle(pl), "stopRunning")
		.mockRejectedValueOnce(error);

/** `ThreadLifecycleService.endProcesses`: whether processes were ended. */
export const watchProcessEnds = async (pl: ScenarioApp) =>
	vi.spyOn(await threadLifecycle(pl), "endProcesses");

/** Method `ThreadLifecycleService.teardownDue`: one teardown pass as of `at`. */
export const runTeardownPass = async (pl: ScenarioApp, at: Date) =>
	(await threadLifecycle(pl)).teardownDue(at);

/** Method `ThreadTreeService.drain`: holds off the pass that delivers messages between threads. */
export async function holdMessageDelivery(pl: ScenarioApp) {
	const { ThreadTreeService } = await import(
		"../../../src/threads/tree/thread-tree.service.js"
	);
	return vi
		.spyOn(
			serviceOf<InstanceType<typeof ThreadTreeService>>(pl, ThreadTreeService),
			"drain",
		)
		.mockResolvedValue(undefined);
}

/** Session service: one wake pass as of `at`. */
export const runWakePass = async (pl: ScenarioApp, at: Date) =>
	(await pl.sessions()).process(at);

/** Method `RepositoriesService.findById`: the project as the app itself finds it. */
export async function findProject(pl: ScenarioApp, id: string) {
	const { RepositoriesService } = await import(
		"../../../src/projects/repositories/repositories.service.js"
	);
	return serviceOf<InstanceType<typeof RepositoriesService>>(
		pl,
		RepositoriesService,
	).findById(id);
}

/** Private method `SchedulesService.freeze`, and `evaluate`: the scheduler's own pass. */
export async function scheduler(pl: ScenarioApp) {
	const { SchedulesService } = await import(
		"../../../src/automation/schedules/schedules.service.js"
	);
	const service = serviceOf<InstanceType<typeof SchedulesService>>(
		pl,
		SchedulesService,
	);
	const client = await db(pl);
	const { freeze } = service as unknown as {
		freeze: (database: unknown, schedule: unknown) => Promise<{ hash: string }>;
	};
	return {
		/** Makes a schedule due with the bindings the scheduler itself would hash, so its tick starts a run. */
		async makeDue(id: string, due: Date): Promise<void> {
			const row = await client.withRemoved.schedule.findUniqueOrThrow({
				where: { id },
			});
			const { hash } = await freeze.call(service, client, row);
			await client.schedule.update({
				where: { id },
				data: { nextRunAt: due, bindingsHash: hash },
			});
		},
		evaluate: (at: Date) => service.evaluate(at),
	};
}

/** Modules `threads/dispatch/thread-run` and `harness-receipt`: the record of a thread's agent process. */
export async function agentProcessRecords() {
	const { runDirFor } = await import(
		"../../../src/threads/dispatch/thread-run.js"
	);
	const receipts = await import(
		"../../../src/threads/dispatch/harness-receipt.js"
	);
	return { runDirFor, ...receipts };
}

/** Module `threads/settled`: whether a thread row reads as settled. */
export const settledReader = async () =>
	(await import("../../../src/threads/settled.js")).isSettled;

/** Module `automation/wakes/session`: what the agent is told when its limit has reset. */
export const limitResetNote = async () =>
	(await import("../../../src/automation/wakes/session.js")).LIMIT_RESET_NOTE;

/** Module `threads/dispatch/checkout-lease`: records the git commands run in a checkout. */
export async function recordCheckoutGit(seen: string[][]): Promise<void> {
	const { NO_FSMONITOR, setCheckoutGit } = await import(
		"../../../src/threads/dispatch/checkout-lease.js"
	);
	const { spawnGit } = await import("../../../src/agents/harness/git-spawn.js");
	setCheckoutGit((args, opts) => {
		seen.push(args.slice(NO_FSMONITOR.length));
		return spawnGit(args, opts);
	});
}

/** Module `threads/dispatch/checkout-lease`: puts the real git back. */
export async function restoreCheckoutGit(): Promise<void> {
	const { setCheckoutGit } = await import(
		"../../../src/threads/dispatch/checkout-lease.js"
	);
	setCheckoutGit(null);
}

/** Module `agents/harness/repo-source.service`: where a git address is mirrored. */
export const mirrorPathReader = async () =>
	(await import("../../../src/agents/harness/repo-source.service.js"))
		.mirrorPathFor;

/** Fixture under `src/threads`: a recorded GitHub answer. */
export const githubFixtures = async () =>
	(await import("../../../src/threads/__fixtures__/fake-host.js")).hostFixture;

// ---------------------------------------------------------------------------
// Previews and route access.
// ---------------------------------------------------------------------------

/** Class `AttentionController`: puts the attention routes behind this preview. */
export async function gateAttentionRoutes(preview: never): Promise<void> {
	const { AttentionController } = await import(
		"../../../src/threads/attention/attention.controller.js"
	);
	AttentionController.http.preview = preview;
}

/** Service `PreviewsService`: what a preview keeps running starts and stops with its switch. */
export async function followPreview(
	pl: ScenarioApp,
	id: never,
	running: { start: () => void; stop: () => void },
): Promise<void> {
	const { PreviewsService } = await import(
		"../../../src/host/previews/previews.service.js"
	);
	const service = serviceOf<InstanceType<typeof PreviewsService>>(
		pl,
		PreviewsService,
	);
	service.follow(id, running);
	await service.reconcile();
}

/** Class `Logger`: keeps the app's error lines for the test to read. */
export async function captureErrorLog() {
	const { Logger } = await import("../../../src/host/logger/index.js");
	return vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
}

/** Module `host/access/route-access`: what a level grants and refuses. */
export const routeAccess = () =>
	import("../../../src/host/access/route-access.js");

/** Module `transport/http/app`: every route the running app's controllers declare. */
export async function declaredRoutes(pl: ScenarioApp): Promise<HttpRoute[]> {
	const { httpRoutes } = await import("../../../src/transport/http/app.js");
	return httpRoutes(pl.running().controllers);
}

/** Modules `transport/http/route` and `app`: the contract a route is built from, and how one is read. */
export async function routeDefinitions() {
	const { contract } = await import("../../../src/transport/http/route.js");
	const { routesOf } = await import("../../../src/transport/http/app.js");
	return { contract, routesOf };
}

/** Class `AuthGuard`: its answer for a route, to a device holding these scopes. */
export async function askGuard(route: HttpRoute, scopes: readonly string[]) {
	const { AuthGuard } = await import("../../../src/host/access/auth.guard.js");
	const guard = new AuthGuard({
		resolveWithReason: async () => ({
			operator: { via: "device", device: { id: "device-1", scopes } },
		}),
	} as never);
	return guard.admit(route, {} as never);
}

/** The Express app's private router: what the server registered. */
export const expressLayers = <T>(pl: ScenarioApp) =>
	(pl.express as unknown as { router: { stack: T[] } }).router.stack;

/** Module `host/previews/preview-state` and the database: turns these previews on before a request. */
export async function storePreviewsOn(
	pl: ScenarioApp,
	ids: string[],
): Promise<void> {
	const client = await db(pl);
	const { previewKey } = await import(
		"../../../src/host/previews/preview-state.js"
	);
	for (const id of ids) {
		const row = { value: "true", type: "boolean", category: "previews" };
		await client.setting.upsert({
			where: { key: previewKey(id as never) },
			create: { key: previewKey(id as never), ...row },
			update: row,
		});
	}
}

// ---------------------------------------------------------------------------
// Tool servers.
// ---------------------------------------------------------------------------

/** Method `AgentSetupService.forRun`: how often, and with what, a run asked for its setup. */
export async function watchRunSetup() {
	const { AgentSetupService } = await import(
		"../../../src/agents/harness/agent-setup.service.js"
	);
	return vi.spyOn(AgentSetupService.prototype, "forRun");
}

/** Service `ToolServersService`: its sign-ins and a server by name. */
export async function toolServers(pl: ScenarioApp) {
	const { ToolServersService } = await import(
		"../../../src/transport/tool-servers/tool-servers.service.js"
	);
	return serviceOf<{
		signIns: SignIns;
		server(name: string): Promise<ServerRef>;
	}>(pl, ToolServersService);
}

/** Method `SignIns.read`: nothing can be read until the spy is restored. */
export const failSignInReads = async (pl: ScenarioApp, error: Error) =>
	vi.spyOn((await toolServers(pl)).signIns, "read").mockRejectedValue(error);

/** Object `liveChanges`: the topics open pages are told changed. */
export async function watchPageNotices() {
	const { liveChanges } = await import(
		"../../../src/transport/live/live-changes.js"
	);
	return vi.spyOn(liveChanges, "noteTopic");
}

/** Private method `AgentSetupService.saveServers`: stores the server list as before servers had ids. */
export async function saveServersWithoutIds(pl: ScenarioApp): Promise<void> {
	const { AgentSetupService } = await import(
		"../../../src/agents/harness/agent-setup.service.js"
	);
	const setup = serviceOf<InstanceType<typeof AgentSetupService>>(
		pl,
		AgentSetupService,
	);
	const stored = (await setup.storedServers()) ?? [];
	await (
		setup as unknown as { saveServers(s: unknown[]): Promise<void> }
	).saveServers(stored.map(({ id: _i, unattended: _u, ...s }) => s));
}

/** Service `CredentialsService`: a value sealed as the app seals what it stores. */
export async function sealAsStored(
	pl: ScenarioApp,
	value: object,
): Promise<string> {
	const { CredentialsService } = await import(
		"../../../src/integrations/api/crypto/credentials.service.js"
	);
	return serviceOf<InstanceType<typeof CredentialsService>>(
		pl,
		CredentialsService,
	).encryptToBase64(value as never);
}

// ---------------------------------------------------------------------------
// Connected apps. The fixtures live under `src/transport/tool-clients/__fixtures__`.
// ---------------------------------------------------------------------------

/** Fixture: the owner's routes and the app they run on. */
export const ownerFixtures = () =>
	import("../../../src/transport/tool-clients/__fixtures__/owner.js");

/** Fixture: what a connected app calls, and its ports. */
export const outsideAppsFixtures = () =>
	import("../../../src/transport/tool-clients/__fixtures__/outside-apps.js");

/** Fixture: starting and sending as a connected app. */
export const admissionFixtures = () =>
	import("../../../src/transport/tool-clients/__fixtures__/admission.js");

const appsClient = async () => (await outsideAppsFixtures()).prisma;

/** Database: one thread's job, through the fixtures' own client. */
export const readAppThreadJob = async (threadId: string) =>
	(await appsClient()).job.findUnique({ where: { threadId } });

/** Database: one thread's stored events, through the fixtures' own client. */
export const readAppThreadEvents = async (threadId: string) =>
	(
		await (
			await appsClient()
		).threadEvent.findMany({ where: { threadId }, orderBy: { seq: "asc" } })
	).map((e) => JSON.parse(e.event) as Record<string, unknown>);

/** Database: writes a thread row. */
export const seedAppThread = async (data: Prisma.ThreadUncheckedCreateInput) =>
	(await appsClient()).thread.create({ data });

/** Database: changes a thread row. */
export const changeAppThread = async (
	id: string,
	data: Prisma.ThreadUncheckedUpdateInput,
) => (await appsClient()).thread.update({ where: { id }, data });

/** Database: queues messages between threads. */
export const seedAppThreadMessages = async (
	data: Prisma.ThreadMessageCreateManyInput[],
) => (await appsClient()).threadMessage.createMany({ data });

/** Database: the messages sent to a thread, by request id. */
export const readAppMessagesTo = async (toId: string) =>
	(await appsClient()).threadMessage.findMany({
		where: { toId },
		orderBy: { requestId: "asc" },
	});

/** Database: the states of a thread's usage-limit wakes, oldest first. */
export const readAppLimitWakeStates = async (threadId: string) =>
	(
		await (
			await appsClient()
		).threadWake.findMany({
			where: { threadId, kind: "limit" },
			orderBy: { createdAt: "asc" },
		})
	).map((w) => w.state);

/** Database: makes a thread's queued job due now. */
export const appJobDueNow = async (threadId: string) =>
	(await appsClient()).job.updateMany({
		where: { threadId, status: "pending" },
		data: { runAt: new Date() },
	});

/** Database: a connected app's row. */
export const readConnectedApp = async (id: string) =>
	(await appsClient()).toolClient.findUniqueOrThrow({ where: { id } });

/** Database: the connected app allowed last. */
export const readNewestConnectedApp = async () =>
	(await appsClient()).toolClient.findFirstOrThrow({
		orderBy: { allowedAt: "desc" },
	});

/** Database: renames a connected app past the route that would clean the name. */
export const storeAppName = async (id: string, name: string) =>
	(await appsClient()).toolClient.update({ where: { id }, data: { name } });

/** Database: every connected app, sign-in record and app event. */
export async function readConnectedAppRows() {
	const client = await appsClient();
	const records = await (await store()).toolClientRecord.findMany({});
	return {
		clients: await client.toolClient.findMany({ orderBy: { id: "asc" } }),
		records: records.map((r) => `${r.kind} ${r.hash} ${r.payload}`).sort(),
		events: await client.toolClientEvent.findMany({ orderBy: { id: "asc" } }),
	};
}

/** Database: a stored setting, through the fixtures' own client. */
export const readAppSettingRow = async (key: string) =>
	(await appsClient()).setting.findUniqueOrThrow({ where: { key } });

/** Database: writes a new setting, through the fixtures' own client. */
export const seedAppSetting = async (
	data: Prisma.SettingUncheckedCreateInput,
) => (await appsClient()).setting.create({ data });

/** Database: closes the fixtures' client. */
export const closeAppsClient = async () => (await appsClient()).$disconnect();

/** Database trigger: refuses this write, as a full disk would, until `allowWrites`. */
export const refuseWrite = async (on: string, when: string) =>
	(await store()).$executeRawUnsafe(
		`CREATE TRIGGER refuse_write BEFORE ${on} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'write refused'); END`,
	);

/** Database trigger: lets the refused write through again. */
export const allowWrites = async () =>
	(await store()).$executeRawUnsafe("DROP TRIGGER IF EXISTS refuse_write");

/** Service `OutsideAdmission`: what a connected app has running, and taking back what it queued. */
export const outsideAdmission = async () =>
	(await admissionFixtures()).admission();

/** Method `OutsideAdmission.cancelQueued`: as when the app is killed before it takes queued turns back. */
export const skipTakingBackQueued = async () =>
	vi
		.spyOn(await outsideAdmission(), "cancelQueued")
		.mockResolvedValue(undefined);

/** Service `ToolClientsService`: connects an app while no PrismaLens runs. */
export async function connectAppInStore(
	request: Parameters<
		InstanceType<
			typeof import("../../../src/transport/tool-clients/tool-clients.service.js").ToolClientsService
		>["connect"]
	>[0],
) {
	const { ToolClientsService } = await import(
		"../../../src/transport/tool-clients/tool-clients.service.js"
	);
	return new ToolClientsService(await appsClient()).connect(request);
}

/** Entry point `bootstrap/main`: starts the app as a person's `pl up` does. */
export const startAsMainDoes = async (): Promise<Runtime> =>
	(await import("../../../src/bootstrap/main.js")).startup;

/** Service `OutsideAppsService`: whether outside apps are off or open. */
export async function outsideAppsService(pl: ScenarioApp) {
	const { OutsideAppsService } = await import(
		"../../../src/transport/tool-clients/outside-apps.service.js"
	);
	return serviceOf<InstanceType<typeof OutsideAppsService>>(
		pl,
		OutsideAppsService,
	);
}

/** Module `transport/tool-clients/outside-ports`: the ports open for outside apps. */
export const listeningOutsidePorts = async () =>
	(
		await import("../../../src/transport/tool-clients/outside-ports.js")
	).outsidePorts();
