// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import type { HookResult } from "@prismalens/agent-host";
import { homeTree } from "@prismalens/config";
import {
	DEFAULT_ACCESS_LEVEL,
	GATEWAY_RUN_FILE,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	harnessTermsGate,
	type ModelSource,
	reopens,
	resolveAccess,
	resolveHarnessModel,
} from "@prismalens/config/harness";
import {
	harnessLaunch,
	type LaunchProbe,
} from "@prismalens/config/harness-selection";
import { renameSync, rmSync } from "@prismalens/config/held-files";
import { INVESTIGATION_DEFAULTS } from "@prismalens/config/investigation";
import {
	AccessLevelSchema,
	AttachmentRefSchema,
	type BorrowedCheckout,
	type CanonicalEvent,
	type CheckoutSkipped,
	correlatedAlertsContext,
	FIRST_MESSAGE_LOST,
	type FiringAlert,
	type IncidentContext,
	type InvestigationContext,
	type InvestigationJobData,
	InvestigationJobDataSchema,
	isWorkflowLive,
	type RunComparison,
	type RunWorkspace,
	type RunWorkspaceRepo,
	RunWorkspaceSchema,
	ServiceInvestigationMetadataSchema,
	type ThreadSubjectKind,
	type TurnOutcome,
	threadChatContext,
	toFiringAlert,
	type WorkflowStatus,
} from "@prismalens/contracts";
import type {
	ContextPack,
	HostStop,
	RunUsage,
} from "@prismalens/contracts/schemas";
import {
	heldSharedRevision,
	UNATTENDED_TURN_DEFAULT_MINUTES,
} from "@prismalens/contracts/schemas";
import {
	buildFreshSummary,
	buildHandoff,
	conductRun,
	floorFor,
	githubFor,
	HANDOFF_TRANSCRIPT_PATH,
	type HandoffInput,
	type InvestigationSink,
	newGatewayServerName,
	type PermissionPolicy,
	prismalensLaunchPolicy,
	type RunInvestigationOptions,
	type StartedBy,
	type SteerPort,
	withSender,
} from "@prismalens/engine";
import type { HarnessScope } from "@prismalens/integrations/harness";
import { enrichContext, Logger } from "@prismalens/logger";
import { runWithWideEvent } from "@prismalens/logger/standalone";
import * as clock from "../../core/clock.js";
import {
	AgentProgramChangingError,
	useAgentProgram,
} from "../../core/harness/agent-use.js";
import { gitEnv } from "../../core/harness/git-env.js";
import type { AgentRuntime } from "../../core/harness/harness.service.js";
import { displayNameFor } from "../../core/harness/repo-source.service.js";
import {
	bindRun,
	borrowedPaths,
	releaseWorktree,
	releaseWorktreesIn,
	runWorktreeDir,
	type SweepOptions,
	sweepRunWorktrees,
	unbindRun,
} from "../../core/harness/run-worktree.js";
import { ASK_DOCK } from "../../modules/gateway/tools/asks.js";
import { objectDirFor } from "../../modules/investigations/evidence-blob.js";
import {
	type AgentSession,
	agentSessionsOf,
	followUpRoute,
	inheritedLevel,
	rowKey,
	sessionKey,
} from "../../modules/investigations/follow-up-route.js";
import { compareFor } from "../../modules/investigations/run-views.js";
import {
	activeTurns,
	finishRevert,
} from "../../modules/investigations/turn-revert.js";
import { snapshotTurn } from "../../modules/investigations/worktree-scopes.js";
import { RUN_WARNING, recordRunWarning } from "../../run-warning.js";
import {
	CheckoutUnreadable,
	checkoutRoot,
	checkoutState,
	NO_FSMONITOR,
	sameCheckout,
} from "./checkout-lease.js";
import { checkoutStatus, readGit } from "./checkout-status.js";
import { isCanonical } from "./folder-lock.js";
import {
	clearReceipt,
	recordLeftovers,
	stampOf,
	watchReceipt,
	writeReceipt,
} from "./harness-receipt.js";
import {
	fromSystem,
	jobMessage,
	openingOrigin,
	senderOf,
} from "./message-origin.js";
import { createPrismaInvestigationStore } from "./prisma-investigation-store.js";
import {
	CONTINUE_TEXT,
	composeRestartMessage,
	NOT_RESUMED,
	type RestartFacts,
	type WorkspaceState,
} from "./restart-recovery.js";
import { forgetRoots, noteRoot } from "./root-progress.js";
import { isShutdown } from "./run-abort.js";
import type { IncidentRepo, RunPorts, RunSubject } from "./run-ports.js";
import { TurnSecretFiles } from "./secret-files.js";
import {
	goneReason,
	missingWorktrees,
	unreachableReason,
} from "./worktree-gone.js";

const logger = new Logger({ context: "InvestigationProcessor" });

/** Each pre-run database read races this; a late answer is dropped, the work itself is not cancelled (#848). */
export const ASSEMBLY_MS = 10_000;
/** Every checkout shares this budget; what is unfinished then is skipped and its git killed (#848). */
export const CHECKOUT_BUDGET_MS = 600_000;
const CHECKOUT_CONCURRENCY = 3;
/** Stops only pathological data: every repo below it is attempted (#848). */
export const WORKSPACE_REPOS_GUARD = 32;
const LATE = Symbol("late");

/** `work`, or `LATE` once `ms` pass first. */
async function within<T>(
	ms: number,
	work: Promise<T>,
): Promise<T | typeof LATE> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<typeof LATE>((r) => {
		timer = clock.setTimeout(() => r(LATE), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clock.clearTimeout(timer);
	}
}

/** A pre-run read that never fails the run: `fallback` when it throws or is late. */
async function assembled<T>(
	what: string,
	work: () => Promise<T>,
	fallback: T,
	ms = ASSEMBLY_MS,
): Promise<T> {
	try {
		const got = await within(ms, Promise.resolve().then(work));
		if (got !== LATE) return got;
		logger.warn(
			`${what} did not load in ${ms / 1000} s; the run goes on without it`,
		);
	} catch (e) {
		logger.warn(`Could not load ${what}; the run goes on without it`, e);
	}
	return fallback;
}

/** A service check names its service in the values it was admitted with; an incident run in its incident (#979). */
/** A project thread takes the global workspace policy, never a same-named service's (#1020). */
function policyService(
	data: InvestigationJobData,
	name: string | undefined,
): string | null {
	return onProject(data) ? null : (name ?? null);
}

/** A project's thread or a project's schedule: its repo names no service (#1020). */
function onProject(data: InvestigationJobData): boolean {
	return (
		data.thread?.subject === "project" ||
		(!!data.scheduled && data.scheduled.subject === "project")
	);
}

function serviceIdOf(
	incident: Record<string, unknown> | null,
	data?: InvestigationJobData,
): string | undefined {
	if (data?.scheduled && !data.incidentId)
		return data.scheduled.serviceId ?? undefined;
	if (data?.thread && !data.incidentId)
		return data.thread.serviceId ?? undefined;
	return typeof incident?.serviceId === "string"
		? incident.serviceId
		: undefined;
}

/** A thread with no incident: its subject picks the PrismaLens tools it is offered (#1020). */
/** What a run is about, for its gateway tools (#1020). */
function toolScope(data: InvestigationJobData, agent?: string): HarnessScope {
	// A schedule with no code gets what a no-subject thread gets (#1020).
	const subject: ThreadSubjectKind | undefined = data.incidentId
		? "incident"
		: data.scheduled
			? data.scheduled.subject === "none"
				? "none"
				: "schedule"
			: data.thread?.subject;
	return {
		subject,
		// An alert's or schedule's run nobody waits on has no one to ask (#1024 spec B).
		attended: !(data.unattended || data.scheduled) || !!data.waitForAsks,
		dock: ASK_DOCK.shipped,
		...(agent ? { agent } : {}),
	};
}

/** What the pre-run reads are keyed by: the incident, else the service a check is about (#979). */
function subjectOf(data: InvestigationJobData): RunSubject | null {
	if (data.incidentId) return data.incidentId;
	if (data.thread?.serviceId) return { serviceId: data.thread.serviceId };
	return data.scheduled?.serviceId
		? { serviceId: data.scheduled.serviceId }
		: null;
}

export interface InvestigationResult {
	success: boolean;
	investigationId: string;
	incidentId: string | null;
	findings: { rootCause?: string; summary?: string };
	error?: string;
	errorType?: string;
}

export interface JobIo {
	emit(event: CanonicalEvent): void | Promise<void>;
	streamDone(): void | Promise<void>;
	signal: AbortSignal;
	steer?: SteerPort;
	/** Answers the agent's asks; the operator's Approve or Deny (#673 w21). */
	permission?: PermissionPolicy;
	/** Questions, inputs and PrismaLens tools' asks, and the agent's commands (#1024). */
	asks?: Pick<RunInvestigationOptions, "elicit">;
	/** Stops one sub-agent when the user asks and the agent allows (#1025). */
	subagents?: RunInvestigationOptions["subagents"];
}

/** The question window from Settings, and where the agent's advertised commands are kept (#1024). */
async function askOptions(
	ports: RunPorts,
	runId: string,
	harness: HarnessId,
): Promise<Pick<RunInvestigationOptions, "onCommands" | "questionTimeoutMs">> {
	const questionTimeoutMs = await ports.questionTimeoutMs?.();
	return {
		...(questionTimeoutMs ? { questionTimeoutMs } : {}),
		...(ports.recordAgentCommands
			? {
					onCommands: (commands) => {
						ports
							.recordAgentCommands?.(runId, harness, commands)
							.catch((e) =>
								logger.warn("Could not keep the agent's commands", e),
							);
					},
				}
			: {}),
	};
}

/** The run-scoped folder a too-big attachment is copied to (#1024); kept at teardown, with the transcript. */
export function runAttachmentsDir(runId: string): string {
	return join(dataRunDirFor(runId), "attachments");
}

/** The agent's side of the wire for a run, beside its attachments in `data/runs/<id>`. */
export function runTranscriptFile(runId: string): string {
	return join(dataRunDirFor(runId), "transcript.jsonl");
}

export interface JobContext {
	id: string;
	investigationId: string;
	attempts: number;
}

export default async function runInvestigationJob(
	job: JobContext,
	rawData: InvestigationJobData,
	io: JobIo,
	ports: RunPorts,
): Promise<InvestigationResult> {
	const unvalidated = rawData as Partial<InvestigationJobData> | undefined;
	return runWithWideEvent(
		`job-${job.id}`,
		async () => runJobInternal(job, rawData, io, ports),
		{
			context: {
				job_id: job.id,
				investigation_id: unvalidated?.threadId,
				incident_id: unvalidated?.incidentId,
			},
		},
	);
}

async function runJobInternal(
	job: JobContext,
	rawPayload: InvestigationJobData,
	io: JobIo,
	ports: RunPorts,
): Promise<InvestigationResult> {
	const unvalidated = rawPayload as Partial<InvestigationJobData> | undefined;
	if (unvalidated?.resume) return runFollowUp(rawPayload, io, ports);
	const files = new TurnSecretFiles();
	let releaseProgram: (() => void) | undefined;
	try {
		const data = InvestigationJobDataSchema.parse(rawPayload);
		logger.info(`Processing job ${job.id} for investigation ${data.threadId}`);
		enrichContext({
			context: {
				alert_count: data.alerts?.length ?? 0,
				priority: data.priority,
			},
		});

		try {
			const current = await within(
				ASSEMBLY_MS,
				ports.findInvestigation(data.threadId),
			);
			if (current === LATE)
				logger.warn(
					`Investigation status did not load in ${ASSEMBLY_MS / 1000} s; cancellation will not be honoured`,
				);
			else if (current?.status === "cancelled") {
				logger.info(
					`Job ${job.id} skipped — investigation ${data.threadId} already cancelled`,
				);
				return cancelledResult(data);
			}
		} catch (e) {
			logger.warn(
				"Could not check investigation status before run — cancellation will not be honoured",
				e,
			);
		}
		if (job.attempts > 1) {
			try {
				await ports.clearEvents(data.threadId);
			} catch (e) {
				logger.error("Failed to clear stale durable events on retry", e);
			}
		}

		const consent = ratingConsent(data);
		const resolved = await ports.resolveHarness({
			...consent,
			...(data.harness ? { harness: data.harness } : {}),
			...(data.model !== undefined ? { model: data.model } : {}),
			...(data.effort !== undefined ? { effort: data.effort } : {}),
			...(data.agentInstance ? { agentInstance: data.agentInstance } : {}),
		});
		const { selection, model, modelSource, effort, customModel } = resolved;
		if (!selection.runnable) throw new Error(selection.reason);
		ports.startedOn?.(data.threadId, selection.harness);
		const instance = data.agentInstance ?? null;
		releaseProgram = useAgentProgram(selection.harness);
		const runtime = await ports.agentRuntime(
			selection.harness,
			instance,
			...(consent ? ([consent] as const) : []),
		);
		const secrets = await secretOptions(ports, data.threadId, runtime, files);
		refuseByTerms(
			selection.harness,
			runtime,
			secrets,
			data.unattended || (data.thread?.byAgent && data.startedBy !== "person")
				? "alert"
				: startedByOf(data),
		);
		// Off the run's path: a slow or failing title never delays it (#1101).
		const alert = data.alerts?.[0];
		const firstText =
			data.chat?.text ??
			(alert ? (alert.annotations.summary ?? alert.alertname) : undefined);
		if (job.attempts <= 1 && !data.toolFree && firstText)
			ports.nameThread?.(data.threadId, selection.harness, firstText);
		// The run's own chip, else Settings and the agent's default as resolved (#673 w21).
		const accessLevel =
			data.accessLevel ?? resolved.accessLevel ?? DEFAULT_ACCESS_LEVEL;
		// A mode the composer picked that no level maps to wins; the level still answers PrismaLens's asks.
		const agentMode =
			data.agentMode ??
			resolveAccess(selection.harness, accessLevel).mode ??
			null;
		logger.info(
			`harness: ${selection.harness} (${selection.auto ? "auto" : `pinned by ${selection.pinnedBy ?? "env"}`}), model: ${model ?? "harness default"} (${modelSource ?? "unknown"})`,
		);

		const subject = subjectOf(data);
		const incident = data.incidentId
			? await assembled(
					"the incident",
					() => ports.getIncident(data.incidentId as string),
					null,
				)
			: null;
		const contextPack = subject
			? await assembled(
					"the context pack",
					() => ports.contextPack(subject),
					null,
				)
			: null;
		const context = await assembleInvestigationContext(
			incident,
			data,
			contextPack,
		);
		const checkout = await resolveWorkspace(data, ports, io.signal);
		openWorktrees(data.threadId, checkout);
		const workspace = {
			...checkout,
			toolsServer: newGatewayServerName(),
			// The user's own checkout gets no deploy pairs: its git is read only through checkout-lease (#1024).
			compare:
				checkout.layout === "in_place"
					? []
					: await comparisonsFor(checkout.repos, io.signal),
		};
		await recordWorkspace(data, workspace, ports);
		// A rerun of a first job (#1334 L3) finds its first attempt's events: it counts on past them.
		const afterSetup =
			(await logAllBorrowed(
				data.threadId,
				io,
				ports,
				workspace,
				await logWorkspaceSetup(data.threadId, io, ports),
			)) ?? (await ports.lastEventSeq(data.threadId)) + 1;
		const multi = workspaceContext(workspace);
		if (multi) context.workspace = multi;

		const runId = data.threadId;
		const runDir = runDirFor(runId);
		mkdirSync(runDir, { recursive: true });
		mkdirSync(dataRunDirFor(runId), { recursive: true });
		const sink: InvestigationSink = async (event) => {
			await io.emit(event);
		};
		const store = createPrismaInvestigationStore(ports, {
			investigationId: data.threadId,
			incidentId: data.incidentId,
			runId,
			harness: selection.harness,
			agentInstance: instance,
			...(model ? { model } : {}),
			...(effort ? { effort } : {}),
			workspace: JSON.stringify(toRunWorkspace(workspace)),
			...(agentMode ? { agentMode } : {}),
			accessLevel,
			...(data.chat ? { chat: true } : {}),
		});
		const harness = selection.harness;
		// A chat run's message is its whole first turn, with its own files (#673).
		const brief = data.chat?.text;
		const attachments = data.chat?.attachments;
		// A gateway that cannot lease leaves the run without PrismaLens tools, never stops it.
		// A side question gets no PrismaLens tools: it answers from what it was given.
		const gateway = await (data.toolFree ? undefined : ports.gateway)
			?.lease(
				runId,
				workspace.toolsServer,
				harness,
				undefined,
				toolScope(data, harness),
				turnLimitMsOf(data, runtime),
				workspace.repos,
				io.signal,
			)
			.catch((e) => {
				logger.warn(
					"Could not lease the MCP gateway; the run has no PrismaLens tools",
					e,
				);
				return null;
			});
		const usage = usageWriter(ports, runId);
		const shared = await sharedOf(ports, selection.harness, workspace.cwd);
		const outcome = await conductRun(
			{
				runId,
				...(gateway ? { gateway } : {}),
				context,
				harness: selection.harness,
				cwd: workspace.cwd,
				roots: rootsOf(workspace),
				runDir,
				...(model ? { model } : {}),
				...(modelSource ? { modelSource } : {}),
				...(customModel ? { customModel } : {}),
				...(effort ? { effort } : {}),
				accessLevel,
				...(data.agentMode ? { agentMode: data.agentMode } : {}),
				...(data.unattended ? { unattended: true } : {}),
				...(data.waitForAsks ? { waitForAsks: true } : {}),
				...(data.toolFree ? { toolFree: true } : {}),
				...(data.scheduled?.alwaysAllow?.length
					? { alwaysAllow: data.scheduled.alwaysAllow }
					: {}),
				onSpawn: (pid) => keepReceipt(runDir, pid),
				...(attachments?.length ? { attachments } : {}),
				kind: "chat",
				// Never process.env: the launcher's allowlist plus this agent's provider keys and Settings rows, never PRISMALENS_* (#907).
				...runOptionsOf(runtime, data),
				...secrets,
				...(shared ? { shared } : {}),
				...turnInputPort(ports, runId),
				...deliveredPort(ports, runId, harness, instance),
				seqStart: afterSetup,
				initTimeoutMs: INVESTIGATION_DEFAULTS.harnessInitTimeoutMs,
				onHarnessStderr: (chunk) => {
					const line = chunk.trimEnd();
					if (line) logger.debug(`harness stderr: ${line}`);
				},
				onPolicyWarning: (message) => logger.warn(message),
				onHarnessDrift: (message) => logger.warn(message),
				afterTurn: (turnId, safe) => finishRevert(runId, turnId, safe),
				onTurn: (phase, turnId, signal) => {
					if (phase === "end") files.clear();
					else
						activeTurns.set(runId, { ws: toRunWorkspace(workspace), turnId });
					return snapshotTurn(
						toRunWorkspace(workspace),
						runId,
						phase,
						turnId,
						signal,
					);
				},
				onUsage: usage.onUsage,
				signal: io.signal,
				...(io.steer ? { steer: io.steer } : {}),
				...(io.permission ? { permission: io.permission } : {}),
				...io.asks,
				...(io.subagents ? { subagents: io.subagents } : {}),
				...(await askOptions(ports, runId, harness)),
				...turnLimitsOf(data, runtime),
				attachmentsDir: runAttachmentsDir(runId),
				transcriptFile: runTranscriptFile(runId),
				...(data.chat?.context ? { messageContext: data.chat.context } : {}),
				...(brief ? { brief, origin: openingOrigin(data) } : {}),
				onSession: (s) => keepSession(ports, runId, harness, s),
			},
			{ sink, store },
		);
		await usage.flush();
		await io.streamDone();

		if (outcome.failureKind === "cancelled") {
			if (isShutdown(io.signal)) return interruptedResult(data);
			logger.info(`Job ${job.id} cancelled`);
			try {
				await persistCancelled(data, ports);
			} catch (e) {
				logger.error("Failed to persist cancelled status", e);
			}
			return cancelledResult(data);
		}
		const owned = store.refused()
			? await ownTheEnd(data, ports, {
					stop: () => persistCancelled(data, ports),
					reject: (why) => persistRejected(data, ports, why),
					own: outcome.error,
				})
			: null;
		if (owned) return owned;
		if (outcome.error) return failureResult(data, outcome.error);
		logger.info(`Job ${job.id} chat ended`);
		return chatResult(data);
	} catch (error: unknown) {
		// A cancel that lands before the harness starts (during the clone) is still a cancel (#605 edge 23).
		const parsed = InvestigationJobDataSchema.safeParse(rawPayload);
		if (isShutdown(io.signal) && parsed.success)
			return interruptedResult(parsed.data);
		if (io.signal.aborted && parsed.success) {
			logger.info(`Job ${job.id} cancelled before the harness started`);
			try {
				await persistCancelled(parsed.data, ports);
			} catch (e) {
				logger.error("Failed to persist cancelled status", e);
			}
			return cancelledResult(parsed.data);
		}
		const errorMessage = error instanceof Error ? error.message : String(error);
		logger.error(`Job failed: ${errorMessage}`, error);
		const investigationId = unvalidated?.threadId;
		const incidentId = unvalidated?.incidentId;
		if (investigationId) {
			let failure = errorMessage;
			if (parsed.success && parsed.data.chat) {
				const { text, attachments, context } = parsed.data.chat;
				try {
					const events = await ports.events(investigationId);
					if (!events.some((e) => e.kind === "operator_message")) {
						const message: CanonicalEvent = {
							kind: "operator_message",
							runId: investigationId,
							branchId: "run",
							path: [],
							seq: (await ports.lastEventSeq(investigationId)) + 1,
							ts: clock.date().toISOString(),
							mode: "queue",
							delivered: false,
							text,
							origin: openingOrigin(parsed.data),
							attachments: attachments?.map((a) =>
								AttachmentRefSchema.parse(a),
							),
							quotes: context?.quotes,
							references: context?.references,
						};
						await ports.appendEvents(investigationId, [message]);
						try {
							await io.emit(message);
						} catch (e) {
							logger.warn("Could not broadcast the saved first message", e);
						}
					}
				} catch (e) {
					failure = `${FIRST_MESSAGE_LOST} ${errorMessage}`;
					logger.warn(
						"Could not record the first message after startup failed",
						e,
					);
				}
			}
			try {
				const applied = await ports.updateStatus(investigationId, {
					status: "failed",
					error: failure,
					...(error instanceof HostStopError ? { endReason: error.host } : {}),
				});
				// Stop was asked for: the run can only end cancelled (#673 w59).
				if (!applied && parsed.success) {
					const owned = await ownTheEnd(parsed.data, ports, {
						stop: () => persistCancelled(parsed.data, ports),
						reject: async () => {},
					});
					if (owned?.errorType === "cancelled") return owned;
				}
				if (applied && incidentId) {
					await ports.createTimelineEntry({
						incidentId,
						type: "investigation_completed",
						title: "Chat error",
						description: errorMessage,
						source: "ai_worker",
						metadata: { investigationId, error: errorMessage },
					});
				}
			} catch (e) {
				logger.error("Failed to update failure status", e);
			}
		}
		throw error;
	} finally {
		files.clear();
		releaseProgram?.();
		// A full clone per run fills the disk; the workspace note keeps source and HEAD, the transcript stays (#637 N3).
		// The harness's per-run home and the packages it installs under its config dir go too:
		// 125 MB per OpenCode run in #337 run e (G18). The config files themselves stay.
		if (unvalidated?.threadId) {
			activeTurns.delete(unvalidated.threadId);
			ports.gateway?.revoke(unvalidated.threadId);
			// A run PrismaLens's own exit cut off keeps its workspace and pid for auto-resume (#981).
			const gone = await settleRun(
				ports,
				unvalidated.threadId,
				isShutdown(io.signal),
			);
			forgetRoots(unvalidated.threadId);
			if (gone)
				await ports
					.worktreeGone?.(unvalidated.threadId, gone)
					.catch((e) => logger.warn("Could not record the missing folder", e));
		}
	}
}

/** The cwds an agent session sees: the run's cwd, and the primary checkout when several repos sit under it (#922). */
export function sessionCwds(ws: RunWorkspace): string[] {
	const first = ws.repos[0];
	return ws.layout === "multi" && first
		? [ws.cwd, inside(first.dir, first.subPath)]
		: [ws.cwd];
}

/**
 * The handoff transcript, in every cwd the agent may start in (#918), with a `.gitignore`
 * so the snapshot's `git status` stays clean.
 */
export function writeHandoffTranscript(ws: RunWorkspace, text: string): void {
	if (ws.layout === "folder" || ws.layout === "in_place") {
		writeInFolder(ws.cwd, text);
		return;
	}
	for (const cwd of sessionCwds(ws)) {
		const file = join(cwd, HANDOFF_TRANSCRIPT_PATH);
		const dir = dirname(file);
		// The checkout is untrusted: a committed symlink here must not redirect the write.
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".gitignore"), "*\n", { flag: "wx" });
		writeFileSync(file, text, { flag: "wx" });
	}
}

/**
 * The user's own folder or checkout: nothing of theirs is removed. A folder PrismaLens made on an
 * earlier handoff (only its `.gitignore` and transcript) gets the new transcript; any other
 * folder of that name is the user's, and means no transcript.
 */
function writeInFolder(cwd: string, text: string): void {
	const file = join(cwd, HANDOFF_TRANSCRIPT_PATH);
	const dir = dirname(file);
	try {
		mkdirSync(dir);
	} catch (e) {
		if (!refreshOwnTranscript(dir, file, text))
			logger.warn(`No handoff transcript in the folder: ${messageOf(e)}`);
		return;
	}
	writeFileSync(join(dir, ".gitignore"), "*\n", { flag: "wx" });
	writeFileSync(file, text, { flag: "wx" });
}

/**
 * Replaces the transcript an earlier handoff left, and only that: `dir` must be a real folder
 * (not a link) holding PrismaLens's own `.gitignore` and at most a regular transcript file,
 * and the text goes in by rename, so no link is followed and no other file is written.
 */
function refreshOwnTranscript(
	dir: string,
	file: string,
	text: string,
): boolean {
	try {
		if (!lstatSync(dir).isDirectory()) return false;
		const ignore = join(dir, ".gitignore");
		const names = readdirSync(dir);
		if (
			!names.includes(".gitignore") ||
			!lstatSync(ignore).isFile() ||
			readFileSync(ignore, "utf8") !== "*\n" ||
			names.some((n) => n !== ".gitignore" && n !== basename(file))
		)
			return false;
		if (names.includes(basename(file)) && !lstatSync(file).isFile())
			return false;
		const next = join(dir, `.${basename(file)}.new`);
		writeFileSync(next, text, { flag: "wx" });
		renameSync(next, file);
		return true;
	} catch {
		return false;
	}
}

const USAGE_WRITE_EVERY_MS = 5_000;

/**
 * The harness sends a usage_update on most turns; the row takes the latest at
 * most every few seconds, and `flush` writes what the throttle held back.
 */
function usageWriter(
	ports: RunPorts,
	id: string,
	after: () => Promise<void> = () => Promise.resolve(),
) {
	let latest: RunUsage | null = null;
	let written: RunUsage | null = null;
	let at = 0;
	const write = () => {
		if (!latest || latest === written) return Promise.resolve();
		written = latest;
		at = clock.now();
		const usage = latest;
		return after()
			.then(() => ports.recordUsage(id, usage))
			.catch((e) => logger.warn("Failed to keep the run's usage", e));
	};
	return {
		onUsage: (usage: RunUsage) => {
			latest = usage;
			if (clock.now() - at >= USAGE_WRITE_EVERY_MS) void write();
		},
		flush: write,
	};
}

/** The context the agent last reported, from the row's stored usage. */
function contextOf(raw: string | null | undefined): number | undefined {
	if (!raw) return undefined;
	try {
		const used = (JSON.parse(raw) as { used?: unknown }).used;
		return typeof used === "number" ? used : undefined;
	} catch {
		return undefined;
	}
}

/** Only a session the harness can load again is worth keeping (#747). */
function keepSession(
	ports: RunPorts,
	id: string,
	harness: HarnessId,
	s: { sessionId: string; loadSession: boolean },
): void {
	if (!s.loadSession || !reopens(HARNESS_REGISTRY[harness])) return;
	ports
		.recordSession(id, s.sessionId)
		.catch((e) => logger.warn("Failed to keep the harness session id", e));
}

/**
 * A message on a finished run: the same harness session loaded again in the
 * first run's workspace, rebuilt at the same path and commits (#747). An Ask
 * never touches the report, the incident or deliveries; how it ends is
 * settled by {@link followUpEnd}. A `continue` on a reportless investigation
 * is the run again (R4.4): its store writes the end as a run's would.
 */
async function runFollowUp(
	rawPayload: InvestigationJobData,
	io: JobIo,
	ports: RunPorts,
): Promise<InvestigationResult> {
	const data = InvestigationJobDataSchema.parse(rawPayload);
	const resume = data.resume as NonNullable<InvestigationJobData["resume"]>;
	const said = jobMessage(resume);
	const files = new TurnSecretFiles();
	let releaseProgram: (() => void) | undefined;
	const id = data.threadId;
	const runDir = runDirFor(id);
	// The prompt reached the agent; before that every end puts the standing back (X1, #804 OBJ-026).
	let delivered: () => boolean = () => false;
	let end: { outcome: TurnOutcome; sentence: string | null };
	let preserveRecovery = false;
	let goneNow: string | null = null;
	let seqStart = 0;
	try {
		seqStart = (await ports.lastEventSeq(id)) + 1;
		const inv = await ports.findInvestigation(id);
		const own = HARNESS_IDS.find((h) => h === inv?.harness);
		const harness = resume.to?.harness ?? own;
		// A named instance wins; naming only an agent means its own login; naming neither keeps the thread's (#1398).
		const instance =
			resume.to?.agentInstance ??
			(resume.to?.harness ? null : (inv?.agentInstance ?? null));
		const switched =
			!harness || !inv || sessionKey(harness, instance) !== rowKey(inv);
		// The route is the thread's when the job runs, never the one planned at send (#1168);
		// a planned load that cannot load is refused below, not turned into a handoff.
		const planned =
			inv && harness
				? followUpRoute(inv, resume.to?.harness, resume.to ?? {})
				: null;
		// A rewind never takes the thread's saved sessions: a fork names its source, else a handoff (#1193 R2).
		const fork = resume.rewind?.fork ?? resume.setAside?.fork ?? undefined;
		const route =
			resume.rewind || resume.setAside
				? fork
					? "fork"
					: "handoff"
				: resume.fresh
					? "handoff"
					: planned && (switched || planned.noReturn)
						? planned.route
						: resume.handoff
							? "handoff"
							: "load";
		const handoff = route === "handoff";
		const returning = route === "return";
		const entry = harness
			? agentSessionsOf(inv?.agentSessions)[sessionKey(harness, instance)]
			: undefined;
		const sessionId =
			handoff || fork
				? undefined
				: returning
					? (entry?.acpSessionId ?? undefined)
					: inv?.acpSessionId;
		const blocked = !inv
			? "the investigation is gone"
			: !harness
				? "it names no agent"
				: !handoff && !sessionId && !fork
					? "its agent kept no session to reopen"
					: !inv.workspace
						? "its working copy was not kept"
						: null;
		if (blocked || !inv?.workspace || !harness)
			throw new Error(`This run cannot be continued: ${blocked}.`);
		const row = HARNESS_REGISTRY[harness];
		if (!handoff && !reopens(row))
			throw new Error(
				`${row.label} can't reopen a finished session, so a new session starts from the thread's record.`,
			);
		const consent = ratingConsent(data);
		releaseProgram = useAgentProgram(harness);
		const runtime = await ports.agentRuntime(
			harness,
			instance,
			...(consent ? ([consent] as const) : []),
		);
		const secrets = await secretOptions(ports, id, runtime, files);
		// A follow-up is a person's message; an alert run, or any run a restart recovers, is its starter's.
		refuseByTerms(
			harness,
			runtime,
			secrets,
			// A wake is refused even on a person's thread: the vendor's terms ask for a person (#1549).
			resume.wakeId || data.unattended
				? "alert"
				: resume.restart || said.origin.kind !== "person"
					? startedByOf(data)
					: "person",
		);
		if (!runtime.launch && !harnessLaunch(row, launchProbeOfRuntime(runtime)))
			throw new Error(`${row.label} is no longer installed.`);
		const recorded = RunWorkspaceSchema.parse(JSON.parse(inv.workspace));
		// Before the rebuild: a workspace still on disk is taken up as is, a missing one is rebuilt (#981).
		const existed = new Map(
			recorded.repos.map((r) => [r.dir, existsSync(r.dir)]),
		);
		const incident = data.incidentId
			? await assembled(
					"the incident",
					() => ports.getIncident(data.incidentId as string),
					null,
				)
			: null;
		// The recorded service name goes stale on a rename; the id does not.
		const serviceId =
			data.thread?.subject === "project" ? null : serviceIdOf(incident, data);
		await bindRun(id, {
			incidentId: data.incidentId,
			serviceName: policyService(data, recorded.repos[0]?.services[0]),
			...(serviceId !== undefined ? { serviceId } : {}),
			recorded: recorded.cwd,
			project: data.thread?.name ?? null,
			projectId: data.thread?.repositoryId ?? data.scheduled?.repositoryId,
		});
		// The run keeps the pinned commit; the agent is told when a newer run saw others (#673 w27).
		const newer = await ports.newerRun(id).catch(() => null);
		const moved = newer?.heads.some(
			(h) => recorded.repos.find((r) => r.name === h.name)?.head !== h.head,
		)
			? newer
			: null;
		// Nothing is made again in silence: the person, or the unattended run's reader, is told first.
		const { gone, unreachable } = await missingWorktrees(
			recorded,
			(await ports.keptWorktrees?.(id)) ?? [],
		);
		if (unreachable.length) {
			const reason = unreachableReason(unreachable);
			// A recovery that cannot reach its folder is still waiting for it.
			throw resume.recreate
				? new HostStopError("folder_gone", reason)
				: new Error(reason);
		}
		// Only the ones the person was shown are theirs to make again.
		const unasked = gone.filter(
			(g) => !resume.recreate?.some((r) => r.dir === g.dir),
		);
		if (unasked.length)
			throw new HostStopError("folder_gone", goneReason(unasked));
		const workspace = {
			...(await rebuildWorkspace(
				recorded,
				id,
				row.label,
				ports,
				io.signal,
				handoff,
				recorded.layout === "in_place"
					? (data.thread?.repos.find((r) => !r.plain)?.url ?? null)
					: (data.thread?.repos.find((r) => r.plain)?.url ?? null),
				resume.recreate,
			)),
			// Every run, an older one's follow-up too, serves as `prismalens` now (#1101).
			toolsServer: newGatewayServerName(),
			...(recorded.compare ? { compare: recorded.compare } : {}),
		};
		openWorktrees(id, workspace);
		seqStart = (await logWorkspaceSetup(id, io, ports)) ?? seqStart;

		const context = await assembleInvestigationContext(incident, data);
		const multi = workspaceContext(workspace);
		if (multi) context.workspace = multi;

		mkdirSync(runDir, { recursive: true });
		mkdirSync(dataRunDirFor(id), { recursive: true });
		const base = createPrismaInvestigationStore(ports, {
			investigationId: id,
			incidentId: data.incidentId,
			runId: id,
			workspace: JSON.stringify(toRunWorkspace(workspace)),
			resume: { note: workspace.note },
			chat: true,
		});
		delivered = base.delivered;
		const store = base;
		const asked = resume.to?.model !== undefined ? resume.to.model : undefined;
		const pick = handoff
			? await ports.resolveHarness({
					...consent,
					harness,
					...(instance ? { agentInstance: instance } : {}),
					...(asked !== undefined
						? { model: asked }
						: !switched
							? { model: inv.model }
							: {}),
					...(resume.to?.effort !== undefined
						? { effort: resume.to.effort }
						: !switched
							? { effort: inv.effort ?? null }
							: {}),
				})
			: null;
		// A return asks for what its own session ran, unless the chips name another (#1168).
		const back = returning
			? {
					model: asked !== undefined ? asked : (entry?.model ?? null),
					effort:
						resume.to?.effort !== undefined
							? resume.to.effort
							: (entry?.effort ?? null),
				}
			: null;
		// The chips were checked at send; the agent or model may have gone since, or been switched Off.
		const checked =
			pick ??
			(back
				? await ports.resolveHarness({
						...consent,
						harness,
						...back,
						...(instance ? { agentInstance: instance } : {}),
					})
				: null);
		if (checked && !checked.selection.runnable)
			throw new Error(
				`This run cannot be continued: ${checked.selection.reason}`,
			);
		const model = pick
			? (pick.model ?? null)
			: back
				? back.model
				: asked !== undefined
					? asked
					: inv.model;
		const effort = pick
			? (pick.effort ?? null)
			: back
				? back.effort
				: resume.to?.effort !== undefined
					? resume.to.effort
					: (inv.effort ?? null);
		const modelBefore = back ? (entry?.model ?? null) : inv.model;
		const modelSource = pick
			? pick.modelSource
			: // A reopened session keeps its own model: one the env names must still be set on it.
				model && asked !== undefined && asked !== modelBefore
				? "operator"
				: followUpModelSource(harness, model, runtime.env);
		// A reloaded session takes an added model the same way the run did (#673 w57).
		const gateway = await ports.gateway
			?.lease(
				id,
				workspace.toolsServer,
				harness,
				clock.date(),
				toolScope(data, harness),
				turnLimitMsOf(data, runtime),
				workspace.repos,
				io.signal,
			)
			.catch((e) => {
				logger.warn(
					"Could not lease the MCP gateway; the follow-up has no PrismaLens tools",
					e,
				);
				return null;
			});
		const customModel = pick
			? !!pick.customModel
			: modelSource === "operator" &&
				!!(await ports
					.resolveHarness({ harness, model, ...consent })
					.then((r) => r.customModel)
					.catch(() => false));
		// A recovery's job names no level: the run's own stands, or a resumed agent runs unasked (#1334).
		const runLevel =
			data.accessLevel ?? AccessLevelSchema.safeParse(inv.accessLevel).data;
		// A handoff or a return keeps the run's level, never more.
		const accessLevel =
			handoff || returning ? inheritedLevel(runLevel) : runLevel;
		// "Start fresh with a summary" seeds the new session with the record's summary, never the whole handoff (#1024).
		const seed = !handoff
			? null
			: resume.fresh
				? buildFreshSummary({
						events: await ports.events(id),
						from: own ? HARNESS_REGISTRY[own].label : null,
					})
				: buildHandoff({
						events: await ports.events(id),
						accessLevel: inheritedLevel(runLevel),
						from: own ? HARNESS_REGISTRY[own].label : null,
						afterRestart: !!resume.afterRestart,
					});
		if (seed) writeHandoffTranscript(workspace, seed.transcript);
		const missed = sessionId
			? await missedSince(entry, sessionId, harness, own, ports, id, {
					accessLevel: inheritedLevel(runLevel),
					afterRestart: !!resume.afterRestart,
				})
			: null;
		if (missed?.full) writeHandoffTranscript(workspace, missed.transcript);
		const restartAt = clock.date();
		// A provider-refused prompt with no tool run goes again as it was, never inside a note.
		const restartText =
			resume.restart &&
			(resume.restart.cause !== "provider" || resume.restart.toolRan)
				? composeRestartMessage(
						restartFacts(
							resume,
							restartAt,
							await ports.events(id),
							await observeWorkspace(workspace.repos, existed),
						),
					)
				: null;
		// The new session's first usage lands after the old one is cleared (ruling 13).
		let handedOff: Promise<void> = Promise.resolve();
		const usage = usageWriter(ports, id, () => handedOff);
		const shared = await sharedOf(ports, harness, workspace.cwd, id);
		const outcome = await conductRun(
			{
				runId: id,
				...(gateway ? { gateway } : {}),
				context,
				harness,
				cwd: workspace.cwd,
				roots: rootsOf(workspace),
				runDir,
				...(model ? { model } : {}),
				...(modelSource ? { modelSource } : {}),
				...(customModel ? { customModel } : {}),
				...(effort ? { effort } : {}),
				...(accessLevel ? { accessLevel } : {}),
				// A recovered alert-started run is still nobody's to answer (#818, #981).
				...(data.unattended ? { unattended: true } : {}),
				onSpawn: (pid) => keepReceipt(runDir, pid),
				...runOptionsOf(runtime, data),
				...secrets,
				...(shared ? { shared } : {}),
				...turnInputPort(ports, id),
				...deliveredPort(ports, id, harness, instance),
				sessionCause: resume.restart
					? "restart"
					: (resume.cause ?? "follow_up"),
				initTimeoutMs: INVESTIGATION_DEFAULTS.harnessInitTimeoutMs,
				onHarnessStderr: (chunk) => {
					const line = chunk.trimEnd();
					if (line) logger.debug(`harness stderr: ${line}`);
				},
				onPolicyWarning: (message) => logger.warn(message),
				onHarnessDrift: (message) => logger.warn(message),
				afterTurn: (turnId, safe) => finishRevert(id, turnId, safe),
				onTurn: (phase, turnId, signal) => {
					if (phase === "end") files.clear();
					else activeTurns.set(id, { ws: toRunWorkspace(workspace), turnId });
					return snapshotTurn(
						toRunWorkspace(workspace),
						id,
						phase,
						turnId,
						signal,
					);
				},
				onUsage: usage.onUsage,
				signal: io.signal,
				...(io.steer ? { steer: io.steer } : {}),
				...(io.permission ? { permission: io.permission } : {}),
				...io.asks,
				...(io.subagents ? { subagents: io.subagents } : {}),
				...(await askOptions(ports, id, harness)),
				...turnLimitsOf(data, runtime),
				attachmentsDir: runAttachmentsDir(id),
				transcriptFile: runTranscriptFile(id),
				...(seed || sessionId || fork
					? {
							// A load the agent replaced with a fresh session records it as a handoff does (#942).
							onSession: (s: { sessionId: string; loadSession: boolean }) => {
								if (!seed && s.sessionId === sessionId) {
									if (returning)
										handedOff =
											ports
												.recordReturn?.(id, harness, instance)
												.catch((e) =>
													logger.warn("Failed to record the return", e),
												) ?? Promise.resolve();
									return;
								}
								handedOff = ports
									.recordHandoff(id, {
										harness,
										agentInstance: instance,
										model,
										effort,
										acpSessionId:
											s.loadSession && reopens(row) ? s.sessionId : null,
									})
									.catch((e) =>
										logger.warn("Failed to record the handoff's session", e),
									);
							},
						}
					: {}),
				kind: "chat",
				resume: {
					...(resume.rewind && !fork && resume.rewind.why
						? { rewindWhy: resume.rewind.why }
						: {}),
					...(fork
						? {
								fork,
								// The fork was refused or its tail did not match: a fresh session with the record (R1).
								fresh: async () => {
									const fresh = buildHandoff({
										events: await ports.events(id),
										accessLevel: inheritedLevel(runLevel),
										from: row.label,
										afterRestart: !!resume.afterRestart,
									});
									writeHandoffTranscript(workspace, fresh.transcript);
									return {
										text: fresh.text,
										from: harness,
										carried: fresh.carried,
										omitted: fresh.omitted,
									};
								},
							}
						: {}),
					...(sessionId
						? {
								sessionId,
								known: async () =>
									(await ports.events(id)).flatMap((e) =>
										e.kind === "agent_step"
											? e.toolCalls.map((c) => c.toolCallId)
											: e.kind === "tool_result"
												? [e.result.toolCallId]
												: [],
									),
								// The agent's load is known broken (#942): the stored conversation seeds a new session.
								fresh: async () => {
									const fresh = buildHandoff({
										events: await ports.events(id),
										accessLevel: inheritedLevel(runLevel),
										from: returning ? (missed?.from ?? null) : row.label,
										afterRestart: !!resume.afterRestart,
									});
									writeHandoffTranscript(workspace, fresh.transcript);
									return {
										text: fresh.text,
										from: harness,
										carried: fresh.carried,
										omitted: fresh.omitted,
									};
								},
							}
						: {}),
					...(seed
						? {
								handoff: seed.text,
								seed: {
									by: resume.fresh
										? ("summary" as const)
										: ("handoff" as const),
									from: own ?? null,
									carried: seed.carried,
									...(contextOf(inv.usage) !== undefined
										? { before: contextOf(inv.usage) }
										: {}),
								},
							}
						: {}),
					...(!handoff && asked !== undefined && asked !== modelBefore
						? { modelFrom: modelBefore }
						: {}),
					...(missed || returning
						? {
								back: {
									from: missed?.from ?? null,
									...(missed?.delta ? { delta: missed.delta } : {}),
									...(missed?.full ? { full: missed.full } : {}),
									...(returning
										? {
												returning: true,
												onTripped: async () => {
													await ports.recordNoReturn?.(id, harness, instance);
												},
											}
										: {}),
								},
							}
						: {}),
					...(resume.afterRestart && !restartText
						? { afterRestart: true }
						: {}),
					via: {
						harness,
						model,
						accessLevel: accessLevel ?? null,
						// A rewind's edited message is the sender's own words, never PrismaLens's line.
						...(resume.cause && resume.cause !== "rewind"
							? { cause: resume.cause }
							: {}),
						...(resume.restart
							? {
									restart: {
										stoppedAt: resume.restart.stoppedAt,
										resumedAt: restartAt.toISOString(),
										by: resume.restart.by,
										...(resume.restart.cause
											? { cause: resume.restart.cause }
											: {}),
									},
								}
							: {}),
						...(seed
							? {
									handoff: {
										from: own ?? null,
										carried: seed.carried,
										omitted: seed.omitted,
									},
								}
							: {}),
					},
					...(restartText
						? fromSystem(restartText)
						: { text: said.text, ...senderOf(said) }),
					mode: resume.mode,
					heads: workspace.repos.map((r) => ({ name: r.name, head: r.head })),
					// Offsets index the user's text; a note in its place would take the file mid-sentence.
					...(resume.attachments?.length
						? {
								attachments: restartText
									? resume.attachments.map(({ at: _at, ...f }) => f)
									: resume.attachments,
							}
						: {}),
					...(resume.context ? { context: resume.context } : {}),
					...(moved ? { newer: moved } : {}),
					...(resume.messageId ? { messageId: resume.messageId } : {}),
					...(resume.delivers?.length ? { delivers: resume.delivers } : {}),
					...(resume.compact
						? {
								compact: {
									...resume.compact,
									...(contextOf(inv.usage) !== undefined
										? { before: contextOf(inv.usage) }
										: {}),
								},
							}
						: {}),
				},
				seqStart,
			},
			{
				sink: async (event) => {
					// The model the session opened on is the thread's model from now on (#1166).
					if (
						event.kind === "session_opened" ||
						event.kind === "session_config"
					)
						await handedOff;
					// A return keeps what its agent accepted, not what its entry held before (#1168).
					const accepted = !returning
						? null
						: event.kind === "session_config" &&
								event.option === "effort" &&
								event.accepted
							? { effort: event.value }
							: event.kind === "session_opened" && event.model
								? { model: event.model }
								: null;
					if (accepted)
						await ports
							.recordAccepted?.(id, harness, accepted, instance)
							.catch((e) =>
								logger.warn("Failed to record the return's settings", e),
							);
					else if (
						!returning &&
						event.kind === "session_opened" &&
						event.model &&
						event.model !== inv.model
					)
						await ports
							.recordModel?.(id, event.model)
							.catch((e) =>
								logger.warn("Failed to record the model switch", e),
							);
					await io.emit(event);
				},
				store,
			},
		);
		await usage.flush();
		await io.streamDone();
		end =
			outcome.failureKind === "cancelled"
				? { outcome: "stopped", sentence: null }
				: outcome.error
					? { outcome: "error", sentence: outcome.error }
					: { outcome: "answered", sentence: null };
	} catch (error: unknown) {
		preserveRecovery =
			!!resume.restart && error instanceof AgentProgramChangingError;
		if (error instanceof HostStopError && error.host === "folder_gone")
			goneNow = error.message;
		const message = io.signal.aborted
			? "investigation cancelled"
			: error instanceof Error
				? error.message
				: String(error);
		logger.error(`Follow-up failed: ${message}`, error);
		await sayInConversation(id, seqStart, resume, message, io, ports);
		end = {
			outcome: io.signal.aborted ? "stopped" : "error",
			sentence: message,
		};
	} finally {
		files.clear();
		releaseProgram?.();
		activeTurns.delete(id);
		ports.gateway?.revoke(id);
		goneNow =
			(await settleRun(ports, id, isShutdown(io.signal) || preserveRecovery)) ??
			goneNow;
	}
	// PrismaLens is closing: no end is written, so boot reads this turn as interrupted (#981).
	if (isShutdown(io.signal)) return interruptedResult(data);

	const ran = delivered();
	const settle = async (
		outcome: TurnOutcome,
		sentence: string | null,
	): Promise<boolean> => {
		// A recovery that never reached its agent ends saying why it didn't resume (#981 OBJ-020).
		const unprepared =
			!!resume.restart &&
			!ran &&
			outcome === "error" &&
			resume.restore.status === "failed";
		const to = followUpEnd(
			ran,
			unprepared
				? {
						...resume.restore,
						error: `${NOT_RESUMED}${sentence ?? "it could not be prepared."}`,
					}
				: resume.restore,
			outcome,
			sentence,
		);
		// A write that threw is not applied (#804 OBJ-024): one retry, then the run owns the end.
		let applied = false;
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				applied = await ports.settleFollowUp(id, to.row, {
					stopped: outcome === "stopped",
				});
				break;
			} catch (e) {
				logger.error("Failed to settle the follow-up", e);
			}
		}
		if (applied && to.timeline)
			await ports
				.createTimelineEntry({
					incidentId: data.incidentId,
					type: "investigation_completed",
					...to.timeline,
					source: "ai_worker",
					metadata: { investigationId: id },
				})
				.catch((e) => logger.warn("Failed to record the follow-up's end", e));
		return applied;
	};
	const refused = !(await settle(end.outcome, end.sentence));
	const owned = refused
		? await ownTheEnd(data, ports, {
				stop: () => settle("stopped", null),
				reject: (why) => settle("error", why),
				own: end.outcome === "error" ? end.sentence : null,
			})
		: null;
	if (goneNow)
		await ports
			.worktreeGone?.(id, goneNow)
			.catch((e) => logger.warn("Could not record the missing folder", e));
	if (owned) return owned;
	if (end.outcome === "stopped") return cancelledResult(data);
	if (end.outcome === "error")
		return failureResult(data, end.sentence ?? "the follow-up failed");
	return chatResult(data);
}

export type ThreadKind = "chat";

/**
 * How a follow-up ends the row: the settlement table, DESIGN §3.3 (#673 w59).
 * A chat's standing is its latest outcome (C1-C3); a follow-up whose agent
 * never ran puts the standing back (X1).
 */
export function followUpEnd(
	ran: boolean,
	restore: NonNullable<InvestigationJobData["resume"]>["restore"],
	outcome: TurnOutcome,
	sentence: string | null,
	now: Date = clock.date(),
): {
	row: {
		status: WorkflowStatus;
		completedAt: Date | null;
		error: string | null;
		lastTurnOutcome: TurnOutcome;
	};
	timeline: { title: string; description: string } | null;
} {
	const kept = {
		status: restore.status,
		completedAt: restore.completedAt ? new Date(restore.completedAt) : null,
		error: restore.error,
		lastTurnOutcome: outcome,
	};
	if (!ran) return { row: kept, timeline: null };
	const said = sentence ?? "The agent stopped without saying why.";
	if (outcome === "answered")
		return {
			row: {
				status: "completed",
				completedAt: now,
				error: null,
				lastTurnOutcome: outcome,
			},
			timeline: {
				title: "Chat ended",
				description: "The agent answered; the conversation holds it.",
			},
		};
	if (outcome === "stopped")
		return {
			row: {
				status: "cancelled",
				completedAt: now,
				error: "Chat stopped",
				lastTurnOutcome: outcome,
			},
			timeline: {
				title: "Chat stopped",
				description: "You stopped the agent before it answered.",
			},
		};
	return {
		row: {
			status: "failed",
			completedAt: now,
			error: said,
			lastTurnOutcome: outcome,
		},
		timeline: { title: "Chat error", description: said },
	};
}

/**
 * The run owns its row's end (#673 w59, OBJ-010): a row still live after its terminal write ends
 * cancelled when Stop was asked for, else failed for the run's `own` reason; no refusal leaves a
 * row live without a Stop, so that write threw (a transaction that could not start in time).
 */
async function ownTheEnd(
	data: InvestigationJobData,
	ports: RunPorts,
	end: {
		stop: () => Promise<unknown>;
		reject: (why: string) => Promise<unknown>;
		own?: string | null;
	},
): Promise<InvestigationResult | null> {
	let row: Awaited<ReturnType<RunPorts["findInvestigation"]>>;
	try {
		row = await ports.findInvestigation(data.threadId);
	} catch (e) {
		// Unconfirmed is not success: boot reconciliation settles the row (#804 OBJ-024).
		logger.warn("Could not read the run's row back after its end", e);
		return failureResult(data, "the run's end could not be saved");
	}
	if (!row || !isWorkflowLive(row.status)) return null;
	if (row.stopRequestedAt) {
		await end
			.stop()
			.catch((e) => logger.error("Failed to end the run as stopped", e));
		return cancelledResult(data);
	}
	const why =
		end.own ?? "terminal write rejected: the row did not take the run's end";
	await end.reject(why).catch((e) => logger.error("Failed to end the run", e));
	return failureResult(data, why);
}

/**
 * The row keeps the model, not where it came from: the env or the product default
 * when they still name it, else the operator's pick, which the agent must take (R4.2).
 */
export function followUpModelSource(
	harness: HarnessId,
	model: string | null,
	agentEnv: Record<string, string> = {},
): ModelSource | undefined {
	if (!model) return undefined;
	const now = resolveHarnessModel(harness, undefined, {
		...process.env,
		...agentEnv,
	});
	return now.model === model ? now.source : "operator";
}

/** Throws, before the agent starts, when the sign-in the run's env (secrets included) uses bars this starter (#1252). */
function refuseByTerms(
	harness: HarnessId,
	runtime: AgentRuntime,
	secrets: Pick<RunInvestigationOptions, "env">,
	startedBy: StartedBy,
): void {
	const gate = harnessTermsGate(
		harness,
		{ ...process.env, ...runtime.env, ...secrets.env },
		startedBy,
	);
	if (gate) throw new Error(gate.refuse);
}

/** How long an alert's or a schedule's turn may run, or null for a person's thread (#1334). */
export function turnLimitMsOf(
	data: InvestigationJobData,
	runtime: Pick<AgentRuntime, "unattendedTurnLimitMs">,
): number | null {
	if (startedByOf(data) === "person") return null;
	return (
		runtime.unattendedTurnLimitMs ?? UNATTENDED_TURN_DEFAULT_MINUTES * 60_000
	);
}

/**
 * A person's thread has no turn clock and its asks wait until answered or
 * stopped; nobody can Stop an alert's or a schedule's turn, so it keeps one.
 */
function turnLimitsOf(
	data: InvestigationJobData,
	runtime: Pick<AgentRuntime, "unattendedTurnLimitMs">,
): Pick<
	RunInvestigationOptions,
	"limits" | "promptTimeoutMs" | "askTimeoutMs" | "questionTimeoutMs"
> {
	const ms = turnLimitMsOf(data, runtime);
	return ms === null
		? { askTimeoutMs: null, questionTimeoutMs: null }
		: { limits: { wallClockMs: ms }, promptTimeoutMs: ms };
}

// A reply keeps the thread's schedule metadata. Only the new message can carry consent.
function ratingConsent(data: InvestigationJobData) {
	const { resume } = data;
	if (data.unattended || resume?.restart || resume?.wakeId) return;
	const accepted = resume
		? resume.to?.acceptRating
		: !data.scheduled && startedByOf(data) === "person" && data.acceptRating;
	return accepted ? ({ acceptRating: true } as const) : undefined;
}

/** Who started the thread; a job from before #1020 says it by `scheduled` or `unattended`. */
export function startedByOf(data: InvestigationJobData): StartedBy {
	return (
		data.startedBy ??
		(data.scheduled ? "schedule" : data.unattended ? "alert" : "person")
	);
}

function runOptionsOf(runtime: AgentRuntime, data: InvestigationJobData) {
	const policy = runtime.policy ?? prismalensLaunchPolicy();
	const startedBy = startedByOf(data);
	const github = githubFor(startedBy, runtime.unattendedGithub === true);
	return {
		env: runtime.env,
		// R41: an alert's or a schedule's run gets no GitHub token unless the host allows it (#1020).
		policy: {
			...policy,
			github,
			floor:
				startedBy === "person"
					? policy.floor
					: floorFor(startedBy, true, github),
		},
		...(runtime.binaryPath ? { binaryPath: runtime.binaryPath } : {}),
		...(runtime.launch ? { launch: runtime.launch } : {}),
		...(runtime.launchArgs ? { launchArgs: runtime.launchArgs } : {}),
		...(runtime.note ? { runtimeNote: runtime.note } : {}),
		...(runtime.agentInstance ? { agentInstance: runtime.agentInstance } : {}),
		...(runtime.instanceHome ? { instanceHome: runtime.instanceHome } : {}),
		...(runtime.subagentLimits
			? { subagentLimits: runtime.subagentLimits }
			: {}),
		...(runtime.cleanProfile ? { cleanProfile: runtime.cleanProfile } : {}),
	};
}

/** What a prompt the agent answered tells the thread: the last event that agent has seen (#1168). */
function deliveredPort(
	ports: RunPorts,
	runId: string,
	harness: HarnessId,
	agentInstance: string | null,
): Pick<RunInvestigationOptions, "onDelivered"> {
	const record = ports.recordSeen;
	if (!record) return {};
	return {
		onDelivered: (d) =>
			record.call(ports, runId, { harness, agentInstance, ...d }),
	};
}

/**
 * What a reopened session missed (#1168): its seed in full when that never landed,
 * else what came after its last answered prompt once another agent opened a
 * session here, with the full handoff ready in case its reload lost the context.
 */
async function missedSince(
	entry: AgentSession | undefined,
	sessionId: string,
	harness: HarnessId,
	own: HarnessId | undefined,
	ports: RunPorts,
	id: string,
	input: Pick<HandoffInput, "accessLevel" | "afterRestart">,
): Promise<{
	from: string | null;
	delta?: NonNullable<
		NonNullable<RunInvestigationOptions["resume"]>["back"]
	>["delta"];
	full?: { text: string; carried: string };
	transcript: string;
} | null> {
	if (!entry || entry.acpSessionId !== sessionId) return null;
	const events = await ports.events(id);
	const since = entry.seenSeq;
	const others = events.filter(
		(e) =>
			e.kind === "session_opened" &&
			e.harness !== harness &&
			(since === null || e.seq > since),
	);
	if (since !== null && !others.length) return null;
	const other = others.at(-1);
	const fromId = HARNESS_IDS.find(
		(h) => h === (other?.kind === "session_opened" ? other.harness : own),
	);
	const from =
		fromId && fromId !== harness ? HARNESS_REGISTRY[fromId].label : null;
	const full = buildHandoff({ events, from, ownSession: true, ...input });
	const delta =
		since === null ? null : buildHandoff({ events, from, since, ...input });
	return {
		from,
		...(delta && since !== null
			? {
					delta: {
						text: delta.text,
						since,
						carried: delta.carried,
						checkpoint: entry.checkpoint,
						receipts: entry.receipts,
					},
				}
			: {}),
		full: { text: full.text, carried: full.carried },
		transcript: full.transcript,
	};
}

/** A body that cannot be stored counts as a lost event, so the record says it is incomplete (#1166). */
function turnInputPort(
	ports: RunPorts,
	runId: string,
): Pick<RunInvestigationOptions, "onTurnInput"> {
	if (!ports.recordTurnInput) return {};
	return {
		onTurnInput: async (input) => {
			try {
				await ports.recordTurnInput?.(runId, input);
			} catch (e) {
				await ports.recordLostEvents?.(runId, 1).catch(() => undefined);
				throw e;
			}
		},
	};
}

/** The PrismaLens set this run's session gets; a set that cannot be read never stops a run (#1180). */
export async function sharedOf(
	ports: RunPorts,
	harness: HarnessId,
	cwd: string,
	/** A follow-up's thread: its session keeps the revision it holds (§3.3). */
	threadId?: string,
): Promise<RunInvestigationOptions["shared"] | null> {
	const shared =
		(await ports.sharedSet?.(harness, cwd).catch((e) => {
			logger.warn("Could not read the PrismaLens set", e);
			return null;
		})) ?? null;
	if (!shared || !threadId) return shared;
	// The session a follow-up reopens is `harness`'s own, so only its events say what it holds.
	const held = await ports
		.events(threadId)
		.then((events) => heldSharedRevision(events, harness))
		.catch(() => null);
	return { ...shared, held };
}

async function secretOptions(
	ports: RunPorts,
	runId: string,
	runtime: AgentRuntime,
	files: TurnSecretFiles,
): Promise<Pick<RunInvestigationOptions, "env" | "secrets">> {
	const given = await ports.requestedSecrets?.(runId);
	if (!given?.redactions.length) return {};
	const env = { ...runtime.env };
	for (const [name, secret] of Object.entries(given.deliveries)) {
		env[name] =
			typeof secret === "string"
				? secret
				: files.write(secret.requestId, secret.value);
	}
	return { env, secrets: given.redactions };
}

function launchProbeOfRuntime(runtime: AgentRuntime): LaunchProbe {
	return {
		...(runtime.binaryPath ? { binaryPath: runtime.binaryPath } : {}),
		...(runtime.launchArgs ? { launchArgs: runtime.launchArgs } : {}),
	};
}

/** The follow-up's message, not delivered, and why: what the conversation shows when it never ran. */
export function followUpNotDelivered(
	runId: string,
	seq: number,
	resume: NonNullable<InvestigationJobData["resume"]>,
	message: string,
): CanonicalEvent[] {
	const base = {
		runId,
		branchId: "run",
		path: [],
		ts: clock.date().toISOString(),
	};
	// A recovery's text is PrismaLens's, or a question already in the conversation: never a new user line (#981 OBJ-009).
	if (resume.restart) return [{ kind: "error", ...base, seq, message }];
	return [
		{
			kind: "operator_message",
			...base,
			seq,
			text: resume.text,
			...(resume.origin ? { origin: resume.origin } : {}),
			...(resume.parts?.length ? { parts: resume.parts } : {}),
			mode: resume.mode,
			delivered: false,
			// A wake's message stays tied to its incoming row, never a user line (#1101 category 10).
			...(resume.messageId ? { messageId: resume.messageId } : {}),
			...(resume.delivers?.length ? { delivers: resume.delivers } : {}),
		},
		{ kind: "error", ...base, seq: seq + 1, message },
	];
}

/** A follow-up that never reached the harness still answers in the conversation. */
async function sayInConversation(
	runId: string,
	seq: number,
	resume: NonNullable<InvestigationJobData["resume"]>,
	message: string,
	io: JobIo,
	ports: RunPorts,
): Promise<void> {
	const events = followUpNotDelivered(runId, seq, resume, message);
	try {
		for (const event of events) await io.emit(event);
		await ports.appendEvents(runId, events);
	} catch (e) {
		logger.warn("Could not record the failed follow-up in the conversation", e);
	}
}

const RUN_WORKSPACE = ["repo", "repos", "unmapped", "home", "config", "gh"];

const SETUP_OUTPUT_TAIL = 64 * 1024;

const setups = new Map<string, { name: string; result: HookResult }[]>();

function noteSetup(runId: string, name: string, result: HookResult): void {
	setups.set(runId, [...(setups.get(runId) ?? []), { name, result }]);
}

const SETUP_WORDS: Record<HookResult["status"], string> = {
	ok: "finished",
	failed: "failed",
	silent: "was cancelled after 5 minutes without output",
	capped: "was cut off",
	aborted: "was stopped",
};

/**
 * The workspace setup commands' output, in the run's log (#925). Answers the seq the agent's
 * events start at after them, so a poller's cursor never passes over one; null when none ran.
 */
export async function logWorkspaceSetup(
	runId: string,
	io: JobIo,
	ports: RunPorts,
): Promise<number | null> {
	const ran = setups.get(runId);
	setups.delete(runId);
	if (!ran?.length) return null;
	// Past every setup seq even when storing them fails part way: the agent's events never reuse one.
	let seq: number | null = null;
	try {
		seq = (await ports.lastEventSeq(runId)) + 1;
		const first = seq;
		const events: CanonicalEvent[] = ran.map(({ name, result }, i) => {
			const ok = result.status === "ok";
			const words = `Workspace setup in ${name} ${SETUP_WORDS[result.status]}${result.exitCode !== null && !ok ? ` (exit ${result.exitCode})` : ""}`;
			return {
				kind: "tool_result",
				runId,
				branchId: "workspace",
				path: [],
				seq: first + i,
				ts: clock.date().toISOString(),
				result: {
					name: "workspace_setup",
					toolCallId: `workspace-setup-${name}`,
					source: words,
					ok,
					error: ok ? null : words,
					preview: result.output.slice(-8000),
				},
			};
		});
		seq = first + events.length;
		for (const event of events) await io.emit(event);
		await ports.appendEvents(runId, events);
	} catch (e) {
		logger.warn("Could not record the workspace setup in the run's log", e);
	}
	return seq;
}

/**
 * `workspace_borrowed` in the run's log (#1024): the checkout's path, HEAD, branch and change
 * counts before the first turn. Answers the seq the agent's events start at, like the setup log;
 * throws, ending the run before its agent starts, when the record cannot be written.
 */
export async function logBorrowed(
	runId: string,
	io: JobIo,
	ports: RunPorts,
	borrowed: BorrowedCheckout | undefined,
	after: number | null,
	/** Tells several checkouts' records apart. */
	key = "",
): Promise<number | null> {
	if (!borrowed) return after;
	let seq = after;
	try {
		seq = after ?? (await ports.lastEventSeq(runId)) + 1;
		const { staged, unstaged, untracked } = borrowed.dirty;
		const event: CanonicalEvent = {
			kind: "tool_result",
			runId,
			branchId: "workspace",
			path: [],
			seq,
			ts: clock.date().toISOString(),
			result: {
				name: "workspace_borrowed",
				toolCallId: `workspace-borrowed${key}`,
				source: `Working in your checkout ${borrowed.path}`,
				ok: true,
				error: null,
				preview: JSON.stringify({
					path: borrowed.path,
					head: borrowed.head,
					branch: borrowed.branch ?? null,
					dirty: { staged, unstaged, untracked },
				}),
			},
		};
		seq += 1;
		await io.emit(event);
		await ports.appendEvents(runId, [event]);
	} catch (e) {
		// The record is what shows later what the run found in the user's checkout: no record, no run.
		throw new Error(
			`Did not start: PrismaLens could not record the state of your checkout ${borrowed.path} (${messageOf(e)}). Nothing in it was changed.`,
		);
	}
	return seq;
}

/** One record per borrowed checkout, in the thread's order. */
async function logAllBorrowed(
	runId: string,
	io: JobIo,
	ports: RunPorts,
	ws: RunWorkspace,
	after: number | null,
): Promise<number | null> {
	const several = ws.repos.filter((r) => r.borrowed);
	if (!several.length) return logBorrowed(runId, io, ports, ws.borrowed, after);
	let seq = after;
	for (const r of several)
		seq = await logBorrowed(
			runId,
			io,
			ports,
			r.borrowed,
			seq,
			`-${r.memberId}`,
		);
	return seq;
}

async function clearRunWorkspace(runId: string): Promise<void> {
	const runDir = runDirFor(runId);
	for (const dir of [
		runWorktreeDir(runId),
		join(runDir, "repo"),
		join(runDir, "repos"),
	]) {
		try {
			await releaseWorktreesIn(dir);
		} catch (e) {
			logger.warn(`Failed to release the worktrees in ${dir}`, e);
		}
	}
	for (const rel of RUN_WORKSPACE) {
		// repo and repos were released above, which removes what no rule or guard kept.
		if (rel === "repo" || rel === "repos") continue;
		try {
			rmSync(join(runDir, rel), { recursive: true, force: true });
		} catch (e) {
			logger.warn(`Failed to remove the run's ${rel}`, e);
		}
	}
	setups.delete(runId);
	unbindRun(runId);
}

/**
 * A settled thread's workspace, once its teardown runs (#1024 surface F): the same
 * release a finished run gets, so its retention rule and guards decide what stays.
 */
export async function releaseSettledWorkspace(runId: string): Promise<void> {
	await clearRunWorkspace(runId);
}

/**
 * Called at boot, when nothing is running: a process that died mid-run never
 * reached the run's `finally`, so its clone, worktree and harness home are still on disk.
 * A run named by `isInterrupted` keeps all of it until it is resumed (#981); one named by
 * `isLive` (a follow-up left pending) keeps it whatever its retention says.
 */
export async function sweepRunWorkspaces(
	opts: Pick<SweepOptions, "isLive" | "isInterrupted" | "hasRun"> = {},
): Promise<number> {
	const swept = new Set(await sweepRunWorktrees(opts));
	const runs = homeTree.stateRuns();
	if (
		!lstatSync(dirname(runs), { throwIfNoEntry: false })?.isDirectory() ||
		!lstatSync(runs, { throwIfNoEntry: false })?.isDirectory()
	)
		return swept.size;
	for (const entry of readdirSync(runs, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		if (opts.isLive?.(entry.name) || opts.isInterrupted?.(entry.name)) {
			// A kept run's file goes too: each run writes its own again at start (§3.3).
			try {
				rmSync(join(runs, entry.name, "config", GATEWAY_RUN_FILE), {
					force: true,
				});
			} catch (e) {
				logger.warn(`Could not remove the run file of ${entry.name}`, e);
			}
			continue;
		}
		const dir = join(runs, entry.name);
		if (
			existsSync(join(dir, "harness.pid")) ||
			existsSync(join(dir, "harness.left"))
		)
			continue;
		if (RUN_WORKSPACE.some((rel) => existsSync(join(dir, rel)))) {
			if (opts.hasRun && !(await opts.hasRun(entry.name))) continue;
			try {
				await clearRunWorkspace(entry.name);
				swept.add(entry.name);
			} catch (e) {
				logger.warn(`Could not sweep the run dir ${entry.name}`, e);
			}
		}
	}
	return swept.size;
}

/** `state/runs/<id>` for a job id: the run's workspace, agent config and receipts. */
export function runDirFor(investigationId: string): string {
	return runFolder(homeTree.stateRuns(), investigationId);
}

/** `data/runs/<id>`: the transcript and attachment copies, kept as long as the thread. */
export function dataRunDirFor(investigationId: string): string {
	return runFolder(homeTree.dataRuns(), investigationId);
}

/** Refuses an id that would resolve outside `runs` (it is joined, then deleted from). */
function runFolder(runs: string, investigationId: string): string {
	const dir = resolve(runs, investigationId);
	if (!/^[A-Za-z0-9_-]+$/.test(investigationId) || dirname(dir) !== runs)
		throw new Error(
			`Invalid investigation id for a run directory: ${investigationId}`,
		);
	return dir;
}

export interface Workspace extends RunWorkspace {
	note: string;
}

const COMPARE_MS = 15_000;

/**
 * The panel's diff pairs, one per repo, recorded before the agent starts so
 * the diff endpoint never takes a commit from the caller (#973). A repo that
 * cannot be read is skipped; this never fails the run.
 */
export async function comparisonsFor(
	repos: RunWorkspace["repos"],
	cancel: AbortSignal,
	deadlineMs = COMPARE_MS,
): Promise<RunComparison[]> {
	// One deadline for every repo, and Stop still stops: this runs before the agent starts (#975 OBJ-014).
	const signal = AbortSignal.any([cancel, AbortSignal.timeout(deadlineMs)]);
	const pairs: RunComparison[] = [];
	for (const repo of repos) {
		if (signal.aborted) break;
		const dir = objectDirFor(repo);
		if (!dir) continue;
		try {
			const pair = await compareFor(dir, repo.name, repo.head, signal);
			if (pair) pairs.push(pair);
		} catch (error) {
			logger.warn(
				`No comparison recorded for ${repo.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	return pairs;
}

function toRunWorkspace({ note: _note, ...ws }: Workspace): RunWorkspace {
	return ws;
}

const severalRoots = (ws: RunWorkspace) =>
	ws.layout === "multi" || (ws.layout === "in_place" && ws.repos.length > 1);

/** The prompt lists each repo only when there are several (#747), and any that was not opened. */
function workspaceContext(
	ws: RunWorkspace,
): InvestigationContext["workspace"] | undefined {
	const skipped = ws.skipped ?? [];
	if (!severalRoots(ws) && !skipped.length) return undefined;
	return {
		repos: severalRoots(ws)
			? ws.repos.map((r) => ({
					path: r.dir,
					services: r.services,
					subPath: r.subPath,
					head: r.head,
				}))
			: [],
		...(skipped.length ? { skipped } : {}),
	};
}

/**
 * Several repos: an agent that takes `additionalDirectories` starts in the primary
 * repo with the rest beside it, so each repo keeps its own trust root (#918).
 */
function rootsOf(
	ws: RunWorkspace,
): { cwd: string; additional: string[] } | undefined {
	const [primary, ...rest] = ws.repos;
	if (!severalRoots(ws) || !primary) return undefined;
	return {
		cwd: inside(primary.dir, primary.subPath),
		additional: rest.map((r) => r.dir),
	};
}

/** One entry per `(sourceKind, url)`, with every service that links it; the first sub-path wins. */
function dedupeRepos(repos: IncidentRepo[]): {
	repo: IncidentRepo;
	services: string[];
}[] {
	const byKey = new Map<string, { repo: IncidentRepo; services: string[] }>();
	for (const repo of repos) {
		const key = `${repo.sourceKind}\0${repo.url}`;
		const seen = byKey.get(key);
		if (!seen) byKey.set(key, { repo, services: [repo.serviceName] });
		else if (!seen.services.includes(repo.serviceName))
			seen.services.push(repo.serviceName);
	}
	return [...byKey.values()];
}

/** The folder a repo gets under `repos/`: the last segment of its display name, unique, never dot-led (`repos/.gemini` would be the cwd's own agent config). */
function folderNames(repos: IncidentRepo[]): string[] {
	const used = new Set<string>();
	return repos.map((repo) => {
		const base =
			(displayNameFor(repo.sourceKind, repo.url).split("/").pop() ?? "")
				.replace(/[^A-Za-z0-9._-]/g, "_")
				.replace(/^\.+$/, "_")
				.replace(/^\./, "_") || "repo";
		let name = base;
		for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
		used.add(name);
		return name;
	});
}

/** `sub` resolved inside `root`, refusing a path that climbs out. */
function inside(root: string, sub: string | null): string {
	const dir = sub ? resolve(root, sub) : root;
	const rel = relative(root, dir);
	// Across Windows drives `relative` stays absolute, so `..` alone is not the test.
	if (rel.startsWith("..") || isAbsolute(rel) || resolve(root, rel) !== dir)
		throw new Error(`Repository sub-path escapes the snapshot: ${sub}`);
	return dir;
}

/** `dir` as it is on disk, never created: an existing folder whose real path stays inside real `root` (#848). */
function onDisk(root: string, dir: string, name: string): string {
	let real = "";
	try {
		real = realpathSync(dir);
	} catch {}
	if (!real || !statSync(real).isDirectory())
		throw new Error(`the sub-path ${name} is not in the repository`);
	const rel = relative(realpathSync(root), real);
	if (rel.startsWith("..") || isAbsolute(rel))
		throw new Error(`Repository sub-path escapes the snapshot: ${name}`);
	return dir;
}

function inCheckout(runId: string, snap: string, sub: string | null): string {
	const dir = inside(snap, sub);
	const root = ownerOf(runId, snap);
	onDisk(root, snap, relative(root, snap));
	const found = onDisk(snap, dir, sub ?? ".");
	// A committed link on the way down, even one inside the repo, starts the agent elsewhere (#1020).
	let at = snap;
	for (const part of relative(snap, dir).split(/[\\/]/).filter(Boolean)) {
		at = join(at, part);
		if (lstatSync(at).isSymbolicLink())
			throw new Error(`the sub-path ${sub} goes through a link`);
	}
	return found;
}

/** The run's own dir that lexically holds `path`: its worktree dir (#918) or its run dir. */
function ownerOf(runId: string, path: string): string {
	const roots = [runWorktreeDir(runId), runDirFor(runId)];
	return (
		roots.find((r) => {
			const rel = relative(r, path);
			return !rel.startsWith("..") && !isAbsolute(rel);
		}) ?? runDirFor(runId)
	);
}

function unmappedDir(runDir: string): string {
	const dir = join(runDir, "unmapped");
	mkdirSync(dir, { recursive: true });
	return onDisk(runDir, dir, "unmapped");
}

function whereFrom(repo: {
	sourceKind: string;
	url: string;
	subPath: string | null;
}): string {
	const from = repo.sourceKind === "folder" ? "folder" : "URL";
	return `${from} ${repo.url}${repo.subPath ? `/${repo.subPath}` : ""}`;
}

const DISK_FULL = /no space left on device|ENOSPC/i;

/** The host stopped the run before its agent started; the run ends Blocked with `host` as its reason (#1101). */
export class HostStopError extends Error {
	constructor(
		readonly host: HostStop,
		message: string,
	) {
		super(message);
		this.name = "HostStopError";
	}
}

/**
 * Fresh snapshots of the incident's repos: one repo is the workspace
 * `<location>/pl-<run>` (#918), of its folder or of a URL's mirror (#925); several go under
 * `<location>/pl-<run>/<name>/` (#747). A repo not checked out in the budget is skipped
 * and named; with none, the run goes on (#848).
 */
export async function resolveWorkspace(
	data: InvestigationJobData,
	ports: RunPorts,
	signal?: AbortSignal,
): Promise<Workspace> {
	const runDir = runDirFor(data.threadId);
	let listed: IncidentRepo[] = [];
	let unlisted: string | null = null;
	if (data.scheduled) {
		// The repositories the schedule was admitted with, never the service's live bindings (#979, OBJ-003).
		listed = data.scheduled.repos;
	} else if (data.thread) {
		listed = data.thread.repos;
	} else if (data.incidentId) {
		try {
			const got = await within(
				ASSEMBLY_MS,
				ports.incidentRepos(data.incidentId),
			);
			if (got === LATE) {
				unlisted = `the repository list did not load in ${ASSEMBLY_MS / 1000} s`;
				logger.warn(`Ran without code: ${unlisted}`);
			} else listed = got;
		} catch (e) {
			logger.warn("Could not list the incident's repos", e);
		}
	}
	const runId = data.threadId;
	const roots = listed.flatMap((r) => (r.root ? [{ ...r, root: r.root }] : []));
	if (roots.length)
		return personStarted(data) && roots.every((r) => r.root.checkout)
			? borrowedRoots(runId, roots, data.thread?.skipped ?? [], ports)
			: openRoots(
					data,
					roots,
					(data.scheduled ?? data.thread)?.skipped ?? [],
					ports,
					signal,
				);
	// A project has no service: its display name never selects a service's policy (#1020).
	const deduped = dedupeRepos(listed).map((r) =>
		onProject(data) ? { ...r, services: [] } : r,
	);
	// A plain folder, or a checkout a person chose (#1024), runs in place only in a thread a person started on its project (#1020).
	const personal = personStarted(data);
	const inPlace = personal ? deduped.find((r) => r.repo.plain) : undefined;
	if (inPlace) return folderWorkspace(runDir, inPlace.repo.url);
	const borrowing =
		personal && data.thread?.checkout
			? deduped.find((r) => r.repo.sourceKind === "folder" && !r.repo.plain)
			: undefined;
	if (borrowing && data.thread?.checkout)
		return borrowedWorkspace(runDir, data.thread.checkout, borrowing.repo);
	const all = deduped.filter((r) => !r.repo.plain);
	const repos = all.slice(0, WORKSPACE_REPOS_GUARD);
	const guarded: Skip[] = [
		...deduped
			.filter((r) => r.repo.plain)
			.map(({ repo }) => ({
				repo,
				reason: "a folder with no git runs only in a thread you start",
			})),
		...all.slice(WORKSPACE_REPOS_GUARD).map(({ repo }) => ({
			repo,
			reason: `over the ${WORKSPACE_REPOS_GUARD}-repository guard`,
		})),
	];
	if (repos.length === 0)
		return unmappedWorkspace(
			runDir,
			unlisted
				? `Ran without code: ${unlisted}.`
				: guarded.length
					? `Ran without code: ${guarded.map((k) => `${whereFrom(k.repo)} (${k.reason})`).join("; ")}.`
					: data.thread
						? "Ran without code: this thread has no project linked."
						: data.scheduled?.subject === "none"
							? "Ran without code: this schedule has no project."
							: data.scheduled
								? "Ran UNMAPPED: this service has no repository linked. Set the Repository field on the service to a folder path or git URL; findings below cannot describe its code."
								: "Ran UNMAPPED: this incident's service has no repository linked. Set the Repository field on the service to a folder path or git URL; findings below cannot describe the code that alerted.",
		);
	await bindRun(runId, {
		incidentId: data.incidentId,
		serviceName: policyService(data, repos[0]?.services[0]),
		project: data.thread?.name ?? data.scheduled?.projectName ?? null,
		projectId: data.thread?.repositoryId ?? data.scheduled?.repositoryId,
	});
	const multi = repos.length > 1;
	const names = multi ? folderNames(repos.map((r) => r.repo)) : ["repo"];
	// A budget abort throws the hook's result away; what it printed so far is kept for the run log (#925).
	const printed: string[] = repos.map(() => "");
	const outcomes = await checkoutAll(
		repos.length,
		(i, repoSignal) => {
			const { repo } = repos[i] as (typeof repos)[number];
			const name = names[i] as string;
			return ports.snapshotWith(
				{
					sourceKind: repo.sourceKind,
					url: repo.url,
					connectionId: repo.connectionId,
					defaultBranch: repo.defaultBranch,
				},
				multi ? join(runWorktreeDir(runId), name) : runWorktreeDir(runId),
				repoSignal,
				repo.at,
				runId,
				(chunk) => {
					printed[i] = (printed[i] + chunk).slice(-SETUP_OUTPUT_TAIL);
				},
			);
		},
		signal,
		releaseLate,
	);
	const taken: RunWorkspaceRepo[] = [];
	const skipped: Skip[] = [];
	for (const [i, outcome] of outcomes.entries()) {
		const { repo, services } = repos[i] as (typeof repos)[number];
		if (!outcome.ok) {
			if (printed[i])
				noteSetup(runId, names[i] as string, {
					status: "aborted",
					exitCode: null,
					output: printed[i] as string,
				});
			skipped.push({ repo, reason: outcome.reason });
			continue;
		}
		const { snap, credential } = outcome.value;
		if (snap.setup) noteSetup(runId, names[i] as string, snap.setup);
		try {
			inCheckout(runId, snap.path, repo.subPath);
		} catch (e) {
			skipped.push({ repo, reason: messageOf(e) });
			continue;
		}
		taken.push({
			name: names[i] as string,
			dir: snap.path,
			sourceKind: repo.sourceKind,
			url: repo.url,
			subPath: repo.subPath,
			connectionId: repo.connectionId,
			head: snap.head,
			branch: snap.branch,
			...(snap.from ? { from: snap.from } : {}),
			services,
			credential,
		});
		logger.info(`Checked out ${whereFrom(repo)} with ${credential.label}`);
	}
	skipped.push(...guarded);
	for (const k of skipped)
		logger.warn(`Skipped ${whereFrom(k.repo)}: ${k.reason}`);
	const listedSkips = skipped
		.map((k) => `${whereFrom(k.repo)} (${k.reason})`)
		.join("; ");
	// Never a run without its code for want of disk: it would only fail later, and silently.
	const full = skipped.find((k) => DISK_FULL.test(k.reason));
	if (full)
		throw new HostStopError(
			"disk_full",
			`No disk space left to check out ${whereFrom(full.repo)}. Free some space, then send the message again.`,
		);
	if (taken.length === 0)
		return unmappedWorkspace(
			runDir,
			`Ran without code: no repository could be checked out: ${listedSkips}.`,
		);
	const omitted = skipped.length
		? `Not included, because it could not be copied: ${listedSkips}.`
		: "";
	// The primary's own failure leads, so the reader sees first that the run is not on its code.
	const primaryFailed =
		!outcomes[0]?.ok || taken[0]?.url !== repos[0]?.repo.url;
	const noted = (body: string) =>
		!omitted
			? body
			: primaryFailed
				? `${omitted} ${body}`
				: `${body} ${omitted}`;
	if (taken.length === 1) {
		const [only] = taken as [RunWorkspaceRepo];
		return {
			layout: "single",
			cwd: inside(only.dir, only.subPath),
			repos: taken,
			note: noted(
				`Investigating a snapshot of ${whereFrom(only)} at ${only.branch ? `${only.branch} ` : ""}${only.head.slice(0, 12)}. Uncommitted changes are not included.`,
			),
		};
	}
	const listing = taken
		.map(
			(r) =>
				`${r.name} (${whereFrom(r)}) at ${r.branch ? `${r.branch} ` : ""}${r.head.slice(0, 7)}`,
		)
		.join(", ");
	return {
		layout: "multi",
		cwd: runWorktreeDir(runId),
		repos: taken,
		note: noted(
			`Investigating snapshots of ${taken.length} repositories: ${listing}. Uncommitted changes are not included.`,
		),
	};
}

type RootRepo = IncidentRepo & { root: NonNullable<IncidentRepo["root"]> };

/** Repositories one after another in the log's and the person's words. */
const rootList = (repos: readonly RunWorkspaceRepo[]) =>
	repos
		.map(
			(r) =>
				`${r.name} at ${r.branch ? `${r.branch} ` : ""}${r.head.slice(0, 7)}`,
		)
		.join(", ");

const leftOut = (skipped: readonly CheckoutSkipped[]) =>
	skipped.length
		? ` Not opened: ${skipped.map((s) => `${s.repo} (${s.reason})`).join("; ")}.`
		: "";

/** One repository stops the start: none is left half open, and the thread says which and why. */
async function rootStopped(
	ports: RunPorts,
	threadId: string,
	root: RootRepo["root"],
	reason: string,
): Promise<HostStopError> {
	noteRoot(threadId, root.memberId, "failed");
	await ports
		.rootFailed?.(threadId, { memberId: root.memberId, reason })
		.catch((e) => logger.warn("Could not record the failed repository", e));
	return DISK_FULL.test(reason)
		? new HostStopError(
				"disk_full",
				`No disk space left to open ${root.name}. Free some space, then send the message again.`,
			)
		: new HostStopError("repo_failed", `Couldn't open ${root.name}: ${reason}`);
}

/**
 * The project's chosen repositories, each in its own worktree at its place in the thread's folder.
 * All of them open or the thread does not start: a new worktree with no change in it is removed
 * again, and an agent never works beside a repository that silently isn't there.
 */
async function openRoots(
	data: InvestigationJobData,
	repos: RootRepo[],
	skipped: CheckoutSkipped[],
	ports: RunPorts,
	signal?: AbortSignal,
): Promise<Workspace> {
	const runId = data.threadId;
	await ports.rootFailed?.(runId, null);
	await bindRun(runId, {
		incidentId: null,
		project: data.thread?.name ?? data.scheduled?.projectName ?? null,
		projectId: data.thread?.repositoryId ?? data.scheduled?.repositoryId,
	});
	const top = runWorktreeDir(runId);
	for (const { root } of repos) noteRoot(runId, root.memberId, "waiting");
	const made: { dir: string; lock?: string }[] = [];
	const printed: string[] = repos.map(() => "");
	const stop = new AbortController();
	let failed: { root: RootRepo["root"]; reason: string } | null = null;
	const cancel = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
	const undo = (dir: string, lock?: string) =>
		releaseWorktree(dir, lock, "if-clean").catch((e) =>
			logger.warn(`Could not release ${dir} after a start that failed`, e),
		);
	const open = async (i: number, own: AbortSignal) => {
		const repo = repos[i] as RootRepo;
		noteRoot(runId, repo.root.memberId, "opening");
		try {
			const at = repo.at ? await commitOf(repo.url, repo.at) : undefined;
			const got = await ports.snapshotWith(
				{
					sourceKind: repo.sourceKind,
					url: repo.url,
					connectionId: repo.connectionId,
					defaultBranch: repo.defaultBranch,
				},
				join(top, ...repo.root.destination.split("/")),
				own,
				at,
				runId,
				(chunk) => {
					printed[i] = (printed[i] + chunk).slice(-SETUP_OUTPUT_TAIL);
				},
			);
			if (own.aborted) return got;
			made.push({
				dir: got.snap.path,
				...(got.snap.lock ? { lock: got.snap.lock } : {}),
			});
			inCheckout(runId, got.snap.path, repo.subPath);
			noteRoot(runId, repo.root.memberId, "open");
			return got;
		} catch (e) {
			if (!own.aborted && !failed) {
				failed = { root: repo.root, reason: messageOf(e) };
				stop.abort(new Error("another repository could not be opened"));
			}
			throw e;
		}
	};
	let outcomes: Awaited<ReturnType<typeof checkoutAll<Opened>>>;
	try {
		outcomes = await checkoutAll(repos.length, open, cancel, ({ snap }) => {
			void undo(snap.path, snap.lock);
		});
	} catch (e) {
		for (const m of made) await undo(m.dir, m.lock);
		if (signal?.aborted || !failed) throw e;
		const { root, reason } = failed as {
			root: RootRepo["root"];
			reason: string;
		};
		throw await rootStopped(ports, runId, root, reason);
	}
	const taken: RunWorkspaceRepo[] = [];
	for (const [i, outcome] of outcomes.entries()) {
		const repo = repos[i] as RootRepo;
		const { root } = repo;
		if (!outcome.ok) {
			if (printed[i])
				noteSetup(runId, root.name, {
					status: "aborted",
					exitCode: null,
					output: printed[i] as string,
				});
			for (const m of made) await undo(m.dir, m.lock);
			throw await rootStopped(ports, runId, root, outcome.reason);
		}
		const { snap, credential } = outcome.value;
		if (snap.setup) noteSetup(runId, root.name, snap.setup);
		taken.push({
			name: root.name,
			dir: snap.path,
			sourceKind: repo.sourceKind,
			url: repo.url,
			subPath: repo.subPath,
			connectionId: repo.connectionId,
			head: snap.head,
			branch: snap.branch,
			...(snap.from ? { from: snap.from } : {}),
			services: [],
			credential,
			memberId: root.memberId,
		});
	}
	return {
		layout: "multi",
		cwd: top,
		repos: taken,
		...(skipped.length ? { skipped } : {}),
		note: `Working in new worktrees: ${rootList(taken)}. Uncommitted changes are not included.${leftOut(skipped)}`,
	};
}

type Opened = Awaited<ReturnType<RunPorts["snapshotWith"]>>;

/** A branch or tag as the commit it names now, so every later rebuild starts at the same one. */
async function commitOf(repo: string, ref: string): Promise<string> {
	if (/^[0-9a-f]{40,64}$/i.test(ref)) return ref;
	const commit = await gitIn(repo, [
		"rev-parse",
		"--verify",
		"--quiet",
		`${ref}^{commit}`,
	]).catch((e: unknown) => {
		// Exit 1 is git's quiet "no such ref"; anything else is a repository it could not read.
		if ((e as { code?: unknown }).code === 1) return null;
		throw e;
	});
	if (!commit?.trim()) throw new Error(`it has no branch or commit ${ref}`);
	return commit.trim();
}

/** The person's own checkouts, each as it stands: nothing is set up, copied or reset in them. */
async function borrowedRoots(
	runId: string,
	repos: RootRepo[],
	skipped: CheckoutSkipped[],
	ports: RunPorts,
): Promise<Workspace> {
	await ports.rootFailed?.(runId, null);
	const taken: RunWorkspaceRepo[] = [];
	for (const repo of repos) {
		const path = repo.root.checkout as string;
		noteRoot(runId, repo.root.memberId, "opening");
		try {
			const now = await checkoutRoot(repo.url);
			if (!now || !sameCheckout(now, path))
				throw new Error("it is gone or is now somewhere else");
			const borrowed = await checkoutState(path);
			onDisk(path, inside(path, repo.subPath), repo.subPath ?? ".");
			taken.push({
				name: repo.root.name,
				dir: path,
				sourceKind: "folder",
				url: repo.url,
				subPath: repo.subPath,
				connectionId: null,
				head: borrowed.head,
				branch: borrowed.branch ?? null,
				services: [],
				memberId: repo.root.memberId,
				borrowed,
			});
		} catch (e) {
			throw await rootStopped(ports, runId, repo.root, messageOf(e));
		}
		noteRoot(runId, repo.root.memberId, "open");
	}
	const first = taken[0] as RunWorkspaceRepo;
	return {
		layout: "in_place",
		cwd: inside(first.dir, first.subPath),
		repos: taken,
		...(first.borrowed ? { borrowed: first.borrowed } : {}),
		...(skipped.length ? { skipped } : {}),
		note: `Working in your checkouts: ${rootList(taken)}. PrismaLens cannot undo changes made there.${leftOut(skipped)}`,
	};
}

/**
 * A follow-up reopens in the same checkout (#1024): no workspace is rebuilt, and one that
 * is gone or now resolves elsewhere is refused, never replaced.
 */
async function reopenCheckout(
	ws: RunWorkspace,
	folder?: string | null,
): Promise<Workspace> {
	const several = ws.repos.filter((r) => r.borrowed);
	if (several.length) {
		for (const r of several) {
			const now = await checkoutRoot(r.url);
			if (!now || !sameCheckout(now, r.dir))
				throw new Error(checkoutGoneReason(r.dir));
		}
		const first = several[0] as RunWorkspaceRepo;
		onDisk(first.dir, ws.cwd, relative(first.dir, ws.cwd));
		return {
			...ws,
			note: `Continuing in your checkouts: ${rootList(several)}. PrismaLens cannot undo changes made there.`,
		};
	}
	const root = ws.borrowed?.path;
	const now = folder ? await checkoutRoot(folder) : null;
	if (!root || !now || !sameCheckout(now, root))
		throw new Error(checkoutGoneReason(root ?? ws.cwd));
	onDisk(root, ws.cwd, relative(root, ws.cwd));
	return {
		...ws,
		note: `Continuing in your checkout ${root}. PrismaLens cannot undo changes made there.`,
	};
}

export const checkoutGoneReason = (root: string) =>
	`Your checkout ${root} is gone or is now somewhere else. Start a new thread in a new worktree.`;

/** Refuses a recorded path outside the run's dir and its worktree dir. */
function ownedBy(runId: string): (path: string) => void {
	const roots = [runDirFor(runId), runWorktreeDir(runId)];
	return (path) => {
		const ok = roots.some((r) => {
			try {
				inside(r, relative(r, path));
				return true;
			} catch {
				return false;
			}
		});
		if (!ok)
			throw new Error(`Repository sub-path escapes the snapshot: ${path}`);
	};
}

interface Skip {
	repo: IncidentRepo;
	reason: string;
}

/** A thread a person started on its project; never an incident's, a schedule's or an unattended run (#1020, #1024). */
export function personStarted(data: InvestigationJobData): boolean {
	return (
		data.thread?.subject === "project" &&
		!data.thread.byAgent &&
		!data.scheduled &&
		!data.incidentId &&
		!data.unattended &&
		(data.startedBy === undefined || data.startedBy === "person")
	);
}

/**
 * The user's own checkout, borrowed (#1024): its state is recorded before the first turn and
 * nothing in it is ever reset. A checkout that moved since the thread started runs no code.
 */
async function borrowedWorkspace(
	runDir: string,
	root: string,
	repo: IncidentRepo,
): Promise<Workspace> {
	let now: string | null;
	try {
		now = await checkoutRoot(repo.url);
	} catch (e) {
		if (!(e instanceof CheckoutUnreadable)) throw e;
		return unmappedWorkspace(
			runDir,
			`Ran without code: your checkout ${root} could not be read (${e.message}).`,
		);
	}
	if (!now || !sameCheckout(now, root))
		return unmappedWorkspace(
			runDir,
			`Ran without code: your checkout ${root} is gone or is now somewhere else.`,
		);
	let borrowed: BorrowedCheckout;
	let cwd: string;
	try {
		borrowed = await checkoutState(root);
		cwd = onDisk(root, inside(root, repo.subPath), repo.subPath ?? ".");
	} catch (e) {
		return unmappedWorkspace(
			runDir,
			`Ran without code: your checkout ${root} could not be read (${messageOf(e)}).`,
		);
	}
	return {
		layout: "in_place",
		cwd,
		repos: [
			{
				name: "repo",
				dir: root,
				sourceKind: "folder",
				url: repo.url,
				subPath: repo.subPath,
				connectionId: null,
				head: borrowed.head,
				branch: borrowed.branch ?? null,
				services: [],
			},
		],
		borrowed,
		note: `Working in your checkout ${root}${borrowed.branch ? ` on ${borrowed.branch}` : ""} at ${borrowed.head.slice(0, 12)}. PrismaLens cannot undo changes made there.`,
	};
}

/** The plain folder itself (#1020): no snapshot, no branch and no diff base, so nothing to undo. */
async function folderWorkspace(
	runDir: string,
	dir: string,
): Promise<Workspace> {
	const st = lstatSync(dir, { throwIfNoEntry: false });
	if (!st?.isDirectory() || st.isSymbolicLink() || !(await isCanonical(dir)))
		return unmappedWorkspace(
			runDir,
			`Ran without code: the folder ${dir} is gone or is a link.`,
		);
	return {
		layout: "folder",
		cwd: dir,
		repos: [],
		note: `Working in the folder ${dir} itself. Changes there are not undone.`,
	};
}

function unmappedWorkspace(runDir: string, note: string): Workspace {
	const cwd = unmappedDir(runDir);
	return { layout: "unmapped", cwd, repos: [], note };
}

type CheckoutOutcome<T> =
	{ ok: true; value: T } | { ok: false; reason: string };

const OUT_OF_TIME = "the time for checkouts ran out";

/**
 * Runs `count` checkouts, three at a time, under one budget. Each has its own
 * controller, aborted when the budget ends; a cancel of the run throws.
 */
async function checkoutAll<T>(
	count: number,
	run: (i: number, signal: AbortSignal) => Promise<T>,
	cancel?: AbortSignal,
	onLate?: (late: NoInfer<T>) => void,
): Promise<CheckoutOutcome<T>[]> {
	const controllers = Array.from(
		{ length: count },
		() => new AbortController(),
	);
	const outcomes: CheckoutOutcome<T>[] = [];
	let over = false;
	const budget = clock.setTimeout(() => {
		over = true;
		for (const c of controllers) c.abort(new Error(OUT_OF_TIME));
	}, CHECKOUT_BUDGET_MS);
	const onCancel = () => {
		for (const c of controllers) c.abort(cancel?.reason);
	};
	if (cancel?.aborted) onCancel();
	else cancel?.addEventListener("abort", onCancel, { once: true });
	let next = 0;
	const worker = async () => {
		while (next < count) {
			const i = next++;
			const signal = (controllers[i] as AbortController).signal;
			if (signal.aborted) {
				outcomes[i] = { ok: false, reason: OUT_OF_TIME };
				continue;
			}
			try {
				outcomes[i] = {
					ok: true,
					value: await untilAborted(run(i, signal), signal, onLate),
				};
			} catch (e) {
				outcomes[i] =
					over && signal.aborted
						? { ok: false, reason: OUT_OF_TIME }
						: { ok: false, reason: messageOf(e) };
			}
		}
	};
	try {
		await Promise.all(
			Array.from({ length: Math.min(CHECKOUT_CONCURRENCY, count) }, worker),
		);
	} finally {
		clock.clearTimeout(budget);
		cancel?.removeEventListener("abort", onCancel);
	}
	if (cancel?.aborted)
		throw cancel.reason instanceof Error
			? cancel.reason
			: new Error("the run was stopped");
	return outcomes;
}

/**
 * `work`, rejected as soon as `signal` aborts: a port that never settles is dropped, not awaited.
 * `onLate` gets what a dropped `work` still yields, so nothing it made outlives the run (#918).
 */
function untilAborted<T>(
	work: Promise<T>,
	signal: AbortSignal,
	onLate?: (late: NoInfer<T>) => void,
): Promise<T> {
	let onAbort = () => {};
	const aborted = new Promise<never>((_, reject) => {
		onAbort = () => reject(signal.reason);
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	});
	const raced = Promise.race([work, aborted]);
	if (onLate) raced.catch(() => work.then(onLate, () => {}));
	return raced.finally(() => signal.removeEventListener("abort", onAbort));
}

/**
 * A worktree that finished after the run stopped waiting is unlocked and removed now, unless a
 * later attempt re-added that path.
 */
function releaseLate({
	snap,
}: {
	snap: { path: string; lock?: string };
}): void {
	if (!snap.lock) return;
	releaseWorktreesIn(snap.path, snap.lock).catch((e) =>
		logger.warn(`Could not release the late checkout ${snap.path}`, e),
	);
}

const BRANCH_IN_USE = /already (checked out|used by worktree)/i;

function messageOf(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/**
 * The first run's workspace again, at the same paths and commits: harness
 * session stores are keyed by directory (anthropics/claude-code#58591, #747).
 * Each repo carries the credential this rebuild used, which may differ from the first run's (#673).
 */
export async function rebuildWorkspace(
	ws: RunWorkspace,
	investigationId: string,
	harnessLabel: string,
	ports: RunPorts,
	signal?: AbortSignal,
	handoff = false,
	folder?: string | null,
	recreate: NonNullable<
		NonNullable<InvestigationJobData["resume"]>["recreate"]
	> = [],
): Promise<Workspace> {
	if (ws.layout === "folder") {
		// Only the project's plain folder as it stands now; Start git there ends in-place runs.
		if (!folder || folder !== ws.cwd)
			throw new Error(
				"This folder project changed since the thread started. Start a new thread.",
			);
		const again = await folderWorkspace(runDirFor(investigationId), ws.cwd);
		if (again.layout !== "folder") throw new Error(again.note);
		return { ...again, toolsServer: newGatewayServerName() };
	}
	if (ws.layout === "in_place") return reopenCheckout(ws, folder);
	// Paths come back from the row; nothing outside this run's own dirs is ever replaced.
	const owned = ownedBy(investigationId);
	owned(ws.cwd);
	const repos: RunWorkspaceRepo[] = [];
	const budget = AbortSignal.timeout(CHECKOUT_BUDGET_MS);
	const bounded = signal ? AbortSignal.any([signal, budget]) : budget;
	for (const repo of ws.repos) {
		owned(repo.dir);
		if (!/^[0-9a-f]{7,64}$/i.test(repo.head))
			throw new Error(`Recorded commit is not a commit id: ${repo.head}`);
		const asked = recreate.find((r) => r.dir === repo.dir);
		const again = asked ?? repo.recovered;
		const take = (branch?: string) =>
			untilAborted(
				ports.snapshotWith(
					{
						sourceKind: repo.sourceKind,
						url: repo.url,
						connectionId: repo.connectionId,
						...(branch ? { branch } : {}),
					},
					repo.dir,
					bounded,
					again?.head ?? repo.head,
					investigationId,
				),
				bounded,
				releaseLate,
			);
		const { snap, credential } = await take(again?.branch ?? undefined).catch(
			(e) => {
				// The branch moved on to another checkout: its commit is still the work to continue from.
				if (
					again?.branch &&
					!bounded.aborted &&
					BRANCH_IN_USE.test(messageOf(e))
				)
					return take();
				throw e;
			},
		);
		if (snap.setup) noteSetup(investigationId, repo.name, snap.setup);
		inCheckout(investigationId, repo.dir, repo.subPath);
		repos.push({
			...repo,
			credential,
			...(asked ? { recovered: { head: snap.head, branch: snap.branch } } : {}),
		});
	}
	const runDir = runDirFor(investigationId);
	if (ws.layout === "unmapped") unmappedDir(runDir);
	const root =
		(ws.layout === "single" && ws.repos[0]?.dir) ||
		ownerOf(investigationId, ws.cwd);
	onDisk(root, ws.cwd, relative(root, ws.cwd));
	const pinned =
		ws.repos.length === 1
			? (ws.repos[0] as RunWorkspaceRepo).head.slice(0, 7)
			: ws.repos.map((r) => `${r.name}@${r.head.slice(0, 7)}`).join(", ");
	const how = handoff
		? `Handing off to a fresh ${harnessLabel} session`
		: `Continuing the same ${harnessLabel} session`;
	return {
		...ws,
		repos,
		note: ws.repos.length
			? `${how} in a fresh workspace pinned to ${pinned}.`
			: `${how}; this run had no repository.`,
	};
}

async function recordWorkspace(
	data: InvestigationJobData,
	ws: Workspace,
	ports: RunPorts,
): Promise<void> {
	const only = ws.repos[0];
	try {
		await ports.createTimelineEntry({
			incidentId: data.incidentId,
			type: "investigation_started",
			title:
				ws.layout === "multi"
					? "Investigating the service's repositories"
					: ws.layout === "single"
						? "Investigating the service's repository"
						: "No repository linked: the agent read no code",
			description: ws.note,
			source: "ai_worker",
			metadata: {
				investigationId: data.threadId,
				cwd: ws.cwd,
				mapped: ws.layout !== "unmapped",
				...(ws.layout === "single" && only
					? { repo: only.url, head: only.head }
					: {}),
				repos: ws.repos.map((r) => ({
					name: r.name,
					url: r.url,
					head: r.head,
				})),
			},
		});
	} catch (e) {
		logger.error("Failed to record the investigation workspace", e);
	}
}

/** A stop ends the row cancelled, in the thread's own words (#673 w59). */
async function persistCancelled(
	data: InvestigationJobData,
	ports: RunPorts,
	lastTurnOutcome?: TurnOutcome,
): Promise<boolean> {
	const applied = await ports.updateStatus(data.threadId, {
		status: "cancelled",
		error: "Chat stopped",
		...(lastTurnOutcome ? { lastTurnOutcome } : {}),
	});
	if (!applied) return false;
	await ports.createTimelineEntry({
		incidentId: data.incidentId,
		type: "investigation_completed",
		title: "Chat stopped",
		description: "You stopped the agent before it answered.",
		source: "ai_worker",
		metadata: { investigationId: data.threadId },
	});
	return true;
}

/** A run whose end the row refused, with no Stop asked for, ends failed (#673 w59). */
async function persistRejected(
	data: InvestigationJobData,
	ports: RunPorts,
	why: string,
	lastTurnOutcome?: TurnOutcome,
): Promise<void> {
	const applied = await ports.updateStatus(data.threadId, {
		status: "failed",
		error: why,
		...(lastTurnOutcome ? { lastTurnOutcome } : {}),
	});
	if (!applied) return;
	await ports.createTimelineEntry({
		incidentId: data.incidentId,
		type: "investigation_completed",
		title: "Chat error",
		description: why,
		source: "ai_worker",
		metadata: { investigationId: data.threadId, error: why },
	});
}

async function assembleInvestigationContext(
	incident: Record<string, unknown> | null,
	data: InvestigationJobData,
	contextPack: ContextPack | null = null,
): Promise<InvestigationContext> {
	if (data.thread && !data.incidentId) {
		// A coding chat: never an alert made up from nothing (#1020, OBJ-003).
		const name = data.thread.name ?? undefined;
		const place = data.thread.place ?? undefined;
		return threadChatContext(
			{
				subject: data.thread.subject,
				...(name ? { name } : {}),
				...(place ? { place } : {}),
			},
			{
				...(data.thread.subject === "service" && name
					? { service: { name } }
					: {}),
				...(contextPack ? { contextPack } : {}),
			},
		);
	}
	if (data.scheduled && !data.incidentId) {
		const subject = data.scheduled.subject ?? "service";
		const project = data.scheduled.projectName ?? undefined;
		// The saved text opens a chat about the schedule's subject (#1020).
		const name = subject === "service" ? data.scheduled.serviceName : project;
		return threadChatContext(
			{ subject, ...(name ? { name } : {}) },
			{
				...(subject === "service" && name ? { service: { name } } : {}),
				...(contextPack ? { contextPack } : {}),
			},
		);
	}
	const rawAlerts = (
		data.alerts && data.alerts.length > 0
			? data.alerts
			: Array.isArray(incident?.alerts) && incident.alerts.length > 0
				? incident.alerts
				: null
	) as Record<string, unknown>[] | null;
	const firingAlerts: FiringAlert[] = rawAlerts
		? rawAlerts.map((a) => toFiringAlert(a as Record<string, unknown>))
		: [incidentAsAlert(incident)];
	const service = incident?.service as
		| { name?: string; tier?: string; metadata?: unknown }
		| null
		| undefined;
	const notes = serviceNotes(service?.metadata);
	return correlatedAlertsContext(firingAlerts, {
		incident: incident ? incidentMeta(incident) : undefined,
		...(service?.name
			? {
					service: {
						name: service.name,
						...(service.tier ? { tier: service.tier } : {}),
						...(notes ? { notes } : {}),
					},
				}
			: {}),
		...(contextPack ? { contextPack } : {}),
	});
}

/** The service's `metadata.investigation.notes`, stored as JSON text or an object; null when absent or empty. */
export function serviceNotes(metadata: unknown): string | null {
	let value: unknown = metadata;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	const parsed = ServiceInvestigationMetadataSchema.safeParse(
		(value as { investigation?: unknown } | null)?.investigation,
	);
	return parsed.success ? parsed.data.notes?.trim() || null : null;
}

function toIsoString(value: unknown): string | null {
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "string") return value;
	return null;
}

/** Degenerate no-alerts case (hand-authored incident): the incident itself is the alert. */
function incidentAsAlert(
	incident: Record<string, unknown> | null,
): FiringAlert {
	const title = incident?.title ? String(incident.title) : "Incident";
	return {
		alertname: title,
		severity: incident?.severity ? String(incident.severity) : "unknown",
		labels: {},
		annotations: incident?.description
			? { description: String(incident.description) }
			: {},
		startsAt: toIsoString(incident?.triggeredAt),
	};
}

function incidentMeta(incident: Record<string, unknown>): IncidentContext {
	const startedAt = toIsoString(incident.triggeredAt);
	return {
		...(incident.title ? { title: String(incident.title) } : {}),
		...(incident.description
			? { description: String(incident.description) }
			: {}),
		...(incident.severity ? { severity: String(incident.severity) } : {}),
		...(startedAt ? { startedAt } : {}),
	};
}

/** A chat ended its turn: success, and nothing to report (#673). */
function chatResult(data: InvestigationJobData): InvestigationResult {
	return {
		success: true,
		investigationId: data.threadId,
		incidentId: data.incidentId,
		findings: {},
	};
}

function failureResult(
	data: InvestigationJobData,
	error: string,
): InvestigationResult {
	return {
		success: false,
		investigationId: data.threadId,
		incidentId: data.incidentId,
		findings: {},
		error,
	};
}

/** Each run dir's tree watch, stopped when its receipt is dropped. */
const receiptWatches = new Map<string, () => void>();

function keepReceipt(runDir: string, pid: number | undefined): void {
	if (!pid) return;
	try {
		mkdirSync(runDir, { recursive: true });
		writeReceipt(runDir, pid, clock.now(), stampOf(pid));
		receiptWatches.get(runDir)?.();
		receiptWatches.set(runDir, watchReceipt(runDir));
	} catch (e) {
		logger.warn("Could not record the harness pid", e);
	}
}

/**
 * The run's agent has exited: its workspace, checkout lease and receipt go. Shutdown and a refused restart
 * keep all three. A lease the release missed keeps the receipt, so `previousGone` can still prove the agent gone (#1024).
 */
export async function settleRun(
	ports: Partial<
		Pick<
			RunPorts,
			"releaseLease" | "findInvestigation" | "keptWorktrees" | "worktreesKept"
		>
	>,
	runId: string,
	keepWorkspace: boolean,
): Promise<string | null> {
	if (keepWorkspace) {
		openedWorktrees.delete(runId);
		dropReceipt(runId, true);
		return null;
	}
	// Looked at before PrismaLens's own release, which may remove one by its rule.
	await keepWorktrees(ports, runId);
	const gone = await deletedWorktrees(ports, runId);
	// Not awaited: Windows' listing can take its full timeout on a loaded machine, and the turn's end waits on this.
	void recordLeftovers(runDirFor(runId)).catch(() => {
		recordRunWarning();
		logger.warn(RUN_WARNING);
	});
	await clearRunWorkspace(runId);
	dropReceipt(runId, !(await freeLease(ports, runId)));
	return gone.length ? goneReason(gone) : null;
}

/** The thread's worktrees deleted outside PrismaLens; a read that failed never holds up the settle. */
async function deletedWorktrees(
	ports: Partial<Pick<RunPorts, "findInvestigation" | "keptWorktrees">>,
	runId: string,
): Promise<RunWorkspaceRepo[]> {
	try {
		const ws = ports.keptWorktrees && (await recordedWorkspace(ports, runId));
		if (!ws) return [];
		const kept = (await ports.keptWorktrees?.(runId)) ?? [];
		return (await missingWorktrees(ws, kept)).gone;
	} catch (e) {
		logger.warn("Could not look for the thread's worktrees", e);
		return [];
	}
}

/** The worktrees each running turn opened. */
const openedWorktrees = new Map<string, string[]>();

function openWorktrees(id: string, ws: Workspace): void {
	if (ws.layout === "single" || ws.layout === "multi")
		openedWorktrees.set(
			id,
			ws.repos.map((r) => r.dir),
		);
}

/** Stored as the turn ends, never as it opens: a run cut off by a restart rebuilds its worktrees. */
async function keepWorktrees(
	ports: Partial<Pick<RunPorts, "worktreesKept">>,
	id: string,
): Promise<void> {
	const dirs = openedWorktrees.get(id);
	openedWorktrees.delete(id);
	if (dirs)
		await ports
			.worktreesKept?.(id, dirs)
			.catch((e) => logger.warn("Could not record the thread's worktrees", e));
}

async function recordedWorkspace(
	ports: Partial<Pick<RunPorts, "findInvestigation">>,
	runId: string,
): Promise<RunWorkspace | null> {
	try {
		const row = await ports.findInvestigation?.(runId);
		return row?.workspace
			? (RunWorkspaceSchema.safeParse(JSON.parse(row.workspace)).data ?? null)
			: null;
	} catch {
		return null;
	}
}

/** True once the lease is gone; one retry, since a missed release blocks the checkout until boot. */
async function freeLease(
	ports: Pick<RunPorts, "releaseLease">,
	runId: string,
): Promise<boolean> {
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			await ports.releaseLease?.(runId);
			return true;
		} catch (e) {
			logger.warn(
				`Could not release the checkout lease of run ${runId} (attempt ${attempt})`,
				e,
			);
		}
	}
	return false;
}

/** Stops the tree watch; `keepFile` leaves the receipt for the next boot's containment check. */
function dropReceipt(runId: string, keepFile = false): void {
	const runDir = runDirFor(runId);
	receiptWatches.get(runDir)?.();
	receiptWatches.delete(runDir);
	if (keepFile) return;
	try {
		clearReceipt(runDir);
	} catch {
		// The run dir is already gone.
	}
}

/** Each repo as git shows it now, against what the run recorded; never more than git said (#981 OBJ-011). */
export async function observeWorkspace(
	repos: readonly { name: string; dir: string; head: string }[],
	existed: ReadonlyMap<string, boolean>,
	git: (
		dir: string,
		args: string[],
	) => string | null | Promise<string | null> = gitIn,
): Promise<WorkspaceState[]> {
	const many = repos.length > 1;
	const out: WorkspaceState[] = [];
	for (const r of repos) {
		const repo = many ? r.name : null;
		let head: string;
		let changed: number | null;
		try {
			const current = await git(r.dir, ["rev-parse", "HEAD"]);
			if (current === null) continue;
			head = current.trim();
			const status = await git(r.dir, ["status", "--porcelain"]);
			changed =
				status === null
					? null
					: status.split(/\r?\n/).filter((l) => l.trim()).length;
		} catch {
			continue;
		}
		if (!existed.get(r.dir)) out.push({ repo, state: "rebuilt", head });
		else if (!r.head.startsWith(head.slice(0, 7)) && !head.startsWith(r.head))
			out.push({ repo, state: "moved", head, recorded: r.head });
		else if (changed === null) out.push({ repo, state: "unchecked", head });
		else if (changed > 0) out.push({ repo, state: "changed", head, changed });
		else out.push({ repo, state: "as-was", head });
	}
	return out;
}

async function gitIn(dir: string, args: string[]): Promise<string | null> {
	const status = args[0] === "status" ? await checkoutStatus(dir) : null;
	try {
		if (status?.hasFilters) return null;
		// A status never refreshes the index: an in-place run's is the user's own (#1024).
		return await readGit(
			["--no-optional-locks", ...NO_FSMONITOR, "-C", dir, ...args],
			{ cwd: dir, env: { ...gitEnv({ source: "none" }), ...status?.env } },
		);
	} finally {
		status?.close();
	}
}

function restartFacts(
	resume: NonNullable<InvestigationJobData["resume"]>,
	resumedAt: Date,
	events: readonly CanonicalEvent[],
	workspace: WorkspaceState[],
): RestartFacts {
	const restart = resume.restart as NonNullable<typeof resume.restart>;
	const stoppedAt = new Date(restart.stoppedAt);
	const asks = new Map<string, string>();
	const denied: string[] = [];
	for (const e of events) {
		if (e.kind === "permission_ask") asks.set(e.askId, e.title);
		else if (e.kind === "permission_answer" && e.outcome === "restarted")
			denied.push(
				(asks.get(e.askId) ?? e.title ?? "run a tool").replace(/^./, (c) =>
					c.toLowerCase(),
				),
			);
	}
	return {
		...(restart.cause && restart.cause !== "restart"
			? { cause: restart.cause }
			: {}),
		stoppedAt,
		resumedAt,
		turn: "answer",
		// A provider note never quotes the message (#1334 OBJ-013).
		...(restart.cause !== "provider" && resume.text !== CONTINUE_TEXT
			? { question: withSender(resume.text, jobMessage(resume)) }
			: {}),
		deniedAsks: [...new Set(denied)],
		workspace,
	};
}

/** PrismaLens's own exit cut the run off; nothing was written, boot settles it. */
function interruptedResult(
	data: Pick<InvestigationJobData, "threadId" | "incidentId">,
): InvestigationResult {
	return {
		success: false,
		investigationId: data.threadId,
		incidentId: data.incidentId,
		findings: {},
		error: "PrismaLens stopped while the run was working",
		errorType: "interrupted",
	};
}

function cancelledResult(data: InvestigationJobData): InvestigationResult {
	return {
		success: false,
		investigationId: data.threadId,
		incidentId: data.incidentId,
		findings: {},
		error: "Investigation cancelled",
		errorType: "cancelled",
	};
}
