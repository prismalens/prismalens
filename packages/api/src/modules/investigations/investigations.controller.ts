// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Controller, Optional, UseGuards } from "@nestjs/common";
import {
	Implement,
	implement,
	ORPCError,
	type ORPCGlobalContext,
} from "@orpc/nest";
import type { Router } from "@orpc/server";
import { OPERATE_SCOPE } from "@prismalens/auth";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/config/harness";
import type {
	AnswerAskResult,
	InvestigationReport,
	LiveTurn,
	RootCauseCategory,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/contracts";
import {
	AccessLevelSchema,
	ASK_REFUSAL,
	continuableRun,
	EMPTY_MESSAGE,
	hasMessage,
	InvestigationReportSchema,
	investigationsContract,
	OverlaySchema,
	placeAttachments,
	RunEndReasonSchema,
	RunUsageSchema,
	type RunWorkspace,
	RunWorkspaceSchema,
	SCHEDULE_HOST_ONLY,
	toAskAnswer,
	turnCutOf,
} from "@prismalens/contracts";
import type { Investigation, Recommendation } from "@prismalens/database";
import { buildHandoff, RESTART_NOTE } from "@prismalens/engine";
import type { Request } from "express";
import {
	isOwner,
	requireOperate,
	requireOwner,
} from "../../core/auth/owner.js";
import {
	holdsRemoved,
	shownRepoUrl,
	UNSHOWN_REPO,
} from "../../core/harness/git-credential.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { HarnessSettingsError } from "../../core/harness/harness-settings-error.js";
import { sharedRead } from "../../core/live/shared-read.js";
import { ResetInProgressError } from "../../core/settings/settings.service.js";
import { TelemetryService } from "../../core/telemetry/telemetry.service.js";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import {
	DispatchService,
	FollowUpRefused,
	type FollowUpSession,
} from "../../infrastructure/dispatch/dispatch.service.js";
import type { RootCauseCategory as DtoRootCauseCategory } from "../../shared/enums/index.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { AskConflict, AskForbidden } from "../asks/asks.contract.js";
import { AskInvalid, AsksService } from "../asks/asks.service.js";
import { consumeAfterSend, DraftsService } from "../composer/drafts.service.js";
import { ReferencesService } from "../references/references.service.js";
import { compactCommandOf, registryFacts } from "../wakes/session.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { AttachmentsService } from "./attachments.service.js";
import type {
	InternalInvestigationResultDto,
	RecommendationDto,
} from "./dto/index.js";
import { EvidenceRequestRefused, readEvidenceBlob } from "./evidence-blob.js";

/** The row keeps the address a rebuild clones; an answer never carries a legacy credential (#938). */
export function shownWorkspace(ws: RunWorkspace | null): RunWorkspace | null {
	return ws
		? {
				...ws,
				repos: ws.repos.map((r, i) => {
					const url = shownRepoUrl(r.sourceKind, r.url);
					// A run before #938 named a folder from its raw address, nested path or query included.
					return url === UNSHOWN_REPO ||
						holdsRemoved(r.url, `${r.name}\0${r.dir}`)
						? { ...r, url, name: `repo-${i + 1}`, dir: UNSHOWN_REPO }
						: { ...r, url };
				}),
			}
		: null;
}

import * as clock from "../../core/clock.js";
import {
	agentSessionsOf,
	inheritedLevel,
	sessionKey,
	sessionsOf,
} from "./follow-up-route.js";
import {
	followUpBlockedReason,
	InvestigationsService,
	type InvestigationWithRelations,
	preRunDetailOf,
} from "./investigations.service.js";
import { reportFilename, reportToMarkdown } from "./report-markdown.js";
import { threadSubject } from "./run-scope.js";
import { readRunDiff, readRunTree } from "./run-views.js";
import { ThreadSearchService } from "./thread-window/thread-search.service.js";
import { ThreadWindowService } from "./thread-window/thread-window.service.js";
import { ToolAsksService } from "./tool-asks.service.js";
import { readWorktreeChanges } from "./worktree-changes.js";
import {
	readChangesFile,
	readChangesPatch,
	readScopedChanges,
	revertChanges,
	type ScopeContext,
} from "./worktree-scopes.js";

/** Statuses a run cannot be cancelled from — it has already stopped. */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
	"completed",
	"failed",
	"cancelled",
]);

/**
 * Grace between cancel-publish retries: long enough for a worker that just locked
 * the job to reach its cancel subscribe (milliseconds after lock), short enough
 * that the cancel request stays interactive.
 */
const CANCEL_PUBLISH_RETRY_MS = 250;

// Reads pass: a record view reads its run three ways, and a 429 left it "did not load".
@Controller()
@UseGuards(MutationThrottleGuard)
export class InvestigationsController {
	constructor(
		private readonly investigationsService: InvestigationsService,
		private readonly dispatchService: DispatchService,
		private readonly telemetry: TelemetryService,
		private readonly attachments: AttachmentsService,
		private readonly harnessService: HarnessService,
		private readonly asks: AsksService,
		private readonly drafts: DraftsService,
		private readonly references: ReferencesService,
		private readonly sessions: SessionLifecycleService,
		@Optional() private readonly toolAsks?: ToolAsksService,
		@Optional() private readonly window?: ThreadWindowService,
		@Optional() private readonly finder?: ThreadSearchService,
	) {
		// A refused message sent again carries the text its quotes and references add (#1334 L3-03).
		dispatchService.composeContext = (input, threadId) =>
			references.compose(input, { threadId });
	}

	/** The windowed record's services; a test that builds this controller by hand may leave them out. */
	private windowed(): {
		window: ThreadWindowService;
		finder: ThreadSearchService;
	} {
		if (!this.window || !this.finder)
			throw new ORPCError("NOT_IMPLEMENTED", { message: "No thread window" });
		return { window: this.window, finder: this.finder };
	}

	/** A queued message is the session's to change: a schedule's only on the host (#1024). */
	private async queuedOwner(id: string, request: Request | undefined) {
		const run = await this.investigationsService.findById(id);
		if (!run)
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		scheduledRunHostOnly(run, request);
		return run;
	}

	@Implement(investigationsContract)
	// Named: the inferred router type is too long for declaration emit (TS7056).
	investigations(): Router<typeof investigationsContract, ORPCGlobalContext> {
		return {
			// POST /thread-records - Create a new investigation
			create: implement(investigationsContract.create).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					try {
						const { investigation } =
							await this.investigationsService.startOrGet(input);
						return this.serializeInvestigation(investigation);
					} catch (error) {
						if (error instanceof ResetInProgressError) {
							throw new ORPCError("CONFLICT", { message: error.message });
						}
						throw error;
					}
				},
			),

			// GET /thread-records - List investigations with filtering
			list: implement(investigationsContract.list).handler(
				async ({ input }) => {
					const { data, total } = await this.investigationsService.findAll({
						incidentId: input.incidentId,
						status: input.status,
						limit: input.limit,
						offset: input.offset,
					});
					const limit = input.limit;
					const offset = input.offset;
					return {
						data: data.map((i) => this.serializeInvestigationWithRelations(i)),
						pagination: {
							total,
							limit,
							offset,
							hasMore: offset + data.length < total,
						},
					};
				},
			),

			// GET /threads/:id - Get a single investigation
			get: implement(investigationsContract.get).handler(({ input, context }) =>
				sharedRead(
					"investigations.get",
					input.id,
					() => this.getOne(input.id),
					context?.request,
				),
			),

			// GET /threads/:id/status - Get investigation status with job info
			getStatus: implement(investigationsContract.getStatus).handler(
				async ({ input }) => {
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					const jobStatus = await this.dispatchService.getJobStatus(input.id);

					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}

					return {
						investigation: this.serializeInvestigation(investigation),
						job: jobStatus
							? {
									id: jobStatus.id,
									state: jobStatus.status,
									// The JobStore records attempts and outcomes, not a progress
									// percentage — the durable event record is the progress surface.
									progress: null,
									attemptsMade: jobStatus.attempts,
									failedReason: jobStatus.error,
								}
							: null,
					};
				},
			),

			// GET /threads/:id/events - Durable canonical event record (replay)
			getEvents: implement(investigationsContract.getEvents).handler(
				async ({ input }) => {
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					return this.investigationsService.getEvents(
						input.id,
						input.cursor,
						input.limit,
					);
				},
			),

			// GET /threads/:id/window - A thread opened at a position in one round trip (#1101 cat 12)
			openWindow: implement(investigationsContract.openWindow).handler(
				({ input }) => this.windowed().window.open(input),
			),

			// GET /threads/:id/window/page - A page before, after or around a position
			windowPage: implement(investigationsContract.windowPage).handler(
				({ input }) => this.windowed().window.readPage(input),
			),

			// GET /threads/:id/window/index - The rail's light whole-thread index (#1101 cat 14)
			windowIndex: implement(investigationsContract.windowIndex).handler(
				({ input }) => this.windowed().window.readIndex(input.id),
			),

			// GET /threads/:id/window/event - One event whole, when its page cut it
			eventFull: implement(investigationsContract.eventFull).handler(
				({ input }) =>
					this.windowed().window.eventFull(input.id, input.gen, input.key),
			),

			// GET /threads/:id/turn-inputs/:inputId - What one prompt sent the agent (#1166)
			turnInput: implement(investigationsContract.turnInput).handler(
				async ({ input }) => {
					const found = await this.investigationsService.turnInput(
						input.id,
						input.inputId,
					);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: "No body was recorded for this prompt",
						});
					return found;
				},
			),

			// GET /threads/:id/search - Find across the whole thread, counted here (#1101 cat 13)
			searchEvents: implement(investigationsContract.searchEvents).handler(
				({ input, signal }) => this.windowed().finder.search(input, signal),
			),

			// POST /threads/:id/cancel - Request cancellation of a run.
			// Two terminal-write owners (CANCEL slice), by run state:
			//   - RUNNING: publish on the run's EventBus cancel topic. The dispatch loop
			//     that holds the claim forwards it to the run's child, which aborts, tears
			//     down the harness, and owns the terminal "cancelled" write. The
			//     bus has no retention, so the publish is only a cancel if someone RECEIVED
			//     it — zero receivers after the grace retries means nobody holds the run
			//     (a crashed child, a stuck record) and nobody else will ever write the
			//     terminal state, so the API writes it here. A run that somehow still
			//     finishes later is blocked by the cancelled-is-sticky rule in the status
			//     writers.
			//   - PENDING (unclaimed): nothing is subscribed yet — cancel the job row
			//     directly and write the terminal "cancelled" record HERE. If the row was
			//     already claimed (a dispatcher won the race), fall through to the publish
			//     path; the grace retries cover the claim→subscribe window.
			resume: implement(investigationsContract.resume).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					// A missing run still gets resumeInterrupted's own CONFLICT.
					const run = await this.investigationsService.findById(input.id);
					if (run)
						scheduledRunHostOnly(run, context?.request as Request | undefined);
					try {
						await this.dispatchService.resumeInterrupted(
							input.id,
							input.turnId,
							input.skip,
						);
					} catch (error) {
						if (error instanceof FollowUpRefused)
							throw new ORPCError("CONFLICT", { message: error.message });
						throw error;
					}
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					return this.serializeInvestigation(investigation);
				},
			),

			compact: implement(investigationsContract.compact).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.investigationsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					scheduledRunHostOnly(found, context?.request as Request | undefined);
					const admitted = await this.sessions
						.compact(input.id, input.instructions)
						.catch((e: unknown) => {
							if (e instanceof FollowUpRefused)
								throw new ORPCError("CONFLICT", { message: e.message });
							throw e;
						});
					if (!admitted)
						throw new ORPCError("CONFLICT", {
							message: "A follow-up is already running.",
						});
					return this.withSession(input.id);
				},
			),

			setAutoResume: implement(investigationsContract.setAutoResume).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.investigationsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					scheduledRunHostOnly(found, context?.request as Request | undefined);
					await this.sessions.setAutoResume(input.id, input.on, input.message);
					return this.withSession(input.id);
				},
			),

			retryNow: implement(investigationsContract.retryNow).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.investigationsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					scheduledRunHostOnly(found, context?.request as Request | undefined);
					const fired = await this.sessions
						.retryNow(input.id)
						.catch((e: unknown) => {
							if (e instanceof FollowUpRefused)
								throw new ORPCError("CONFLICT", { message: e.message });
							throw e;
						});
					if (!fired)
						throw new ORPCError("CONFLICT", {
							message: "Nothing is waiting to be tried again on this thread.",
						});
					return this.withSession(input.id);
				},
			),

			restartSummary: implement(investigationsContract.restartSummary).handler(
				() => this.dispatchService.restartSummary(),
			),

			cancel: implement(investigationsContract.cancel).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					// Reject cancel for a run that already reached a terminal state — there
					// is nothing to stop, and a stale cancel must not resurrect/relabel it.
					if (TERMINAL_STATUSES.has(investigation.status)) {
						throw new ORPCError("CONFLICT", {
							message: `Investigation ${input.id} is already ${investigation.status}`,
						});
					}
					// A stop ends what the agent asked for too: its own wakes and PR watches (#1024 spec B).
					await this.investigationsService.endAgentWakes(input.id);
					if (investigation.status === "pending") {
						const cancelledJob = await this.dispatchService.cancelPendingJob(
							input.id,
						);
						if (cancelledJob) {
							// A follow-up is put back, never cancelled as a first run (#804 OBJ-031).
							const restoredFollowUp = await this.restoreStoppedFollowUp(
								input.id,
								"Stopped before the follow-up started. The report is unchanged.",
							);
							if (restoredFollowUp) {
								const restored = await this.investigationsService.findById(
									input.id,
								);
								return this.serializeInvestigation(restored ?? investigation);
							}
							const cancelled = await this.investigationsService.cancelPending(
								input.id,
								investigation.incidentId,
							);
							// Refused: the row ended on its own meanwhile; say what it is now (#804 OBJ-025).
							return this.serializeInvestigation(
								cancelled ??
									(await this.investigationsService.findById(input.id)) ??
									investigation,
							);
						}
						// Lost the race — a dispatcher claimed the job. Fall through to publish
						// so the run that holds it owns the terminal write.
					}
					await this.investigationsService.markStopRequested(input.id);
					let receivers = await this.dispatchService.requestCancel(input.id);
					for (let attempt = 0; receivers === 0 && attempt < 2; attempt++) {
						await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
						receivers = await this.dispatchService.requestCancel(input.id);
					}
					if (receivers === 0) {
						// Nobody holds the run, so the job row is orphaned too. Cancel it
						// before writing the investigation record: a row left `running` would
						// otherwise sit there until the next restart, when `failRunning`
						// marks it failed instead of the cancellation the user asked for.
						await this.dispatchService.cancelOrphanedRun(input.id);
						// An orphaned follow-up puts its thread's standing back, as a stop (#673 w59).
						const restored = await this.restoreStoppedFollowUp(
							input.id,
							"Stopped; no run held the follow-up.",
						);
						if (restored) {
							const after = await this.investigationsService.findById(input.id);
							return this.serializeInvestigation(after ?? investigation);
						}
						const cancelled = await this.investigationsService.cancelPending(
							input.id,
							investigation.incidentId,
							"The investigation was cancelled; no run held it.",
						);
						// Refused: the row ended on its own meanwhile; say what it is now (#804 OBJ-025).
						return this.serializeInvestigation(
							cancelled ??
								(await this.investigationsService.findById(input.id)) ??
								investigation,
						);
					}
					// The run heard the cancel; return the still-running investigation
					// unchanged — the terminal "cancelled" state arrives from the run + the
					// SSE stream's terminal event (the UI refetches on completion).
					return this.serializeInvestigation(investigation);
				},
			),

			// POST /threads/:id/messages - Operator message to a live run (#743).
			// The run holder answers on the bus; a pending run may not be held yet, so
			// retry like cancel before refusing. On a finished run it is a follow-up
			// in the same agent session (#747).
			// GET /threads/:id/handoff - What a follow-up would carry, before it is sent.
			handoff: implement(investigationsContract.handoff).handler(
				async ({ input }) => {
					const inv = await this.investigationsService.findById(input.id);
					if (!inv)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					if (!TERMINAL_STATUSES.has(inv.status))
						throw new ORPCError("CONFLICT", {
							message: "The run is live; message it instead.",
						});
					const blocked = followUpBlockedReason(inv);
					if (blocked) throw new ORPCError("CONFLICT", { message: blocked });
					const plan = await this.dispatchService.planFollowUp(inv, {
						...(input.harness ? { harness: input.harness } : {}),
						...(input.agentInstance
							? { agentInstance: input.agentInstance }
							: {}),
						...(input.defaultModel
							? { model: null }
							: input.model
								? { model: input.model }
								: {}),
						...(input.defaultEffort
							? { effort: null }
							: input.effort
								? { effort: input.effort }
								: {}),
					});
					if (!plan)
						throw new ORPCError("CONFLICT", {
							message: "Pick an agent to continue in.",
						});
					const level = await this.dispatchService.followUpLevel(inv);
					const afterRestart = await this.dispatchService.afterRestart(
						inv.id,
						inv.endReason,
					);
					const note = afterRestart ? RESTART_NOTE : null;
					if (plan.route === "load")
						return {
							route: plan.route,
							harness: plan.harness,
							agentInstance: plan.agentInstance,
							carried: "the agent's own session",
							omitted: null,
							accessLevel: level ?? null,
							preflight: plan.preflight,
							note,
						};
					const own = HARNESS_IDS.find((h) => h === inv.harness);
					// A return carries what its own session missed since its last answered prompt (#1168).
					const since =
						plan.route === "return"
							? (agentSessionsOf(inv.agentSessions)[
									sessionKey(plan.harness, plan.agentInstance)
								]?.seenSeq ?? undefined)
							: undefined;
					const seed = buildHandoff({
						events: await this.investigationsService.allEvents(inv.id),
						report:
							(safeParseJsonObject(inv.report) as InvestigationReport | null) ??
							null,
						accessLevel: inheritedLevel(level),
						from: own ? HARNESS_REGISTRY[own].label : null,
						afterRestart,
						...(since !== undefined ? { since } : {}),
					});
					return {
						route: plan.route,
						harness: plan.harness,
						agentInstance: plan.agentInstance,
						carried: seed.carried,
						omitted: seed.omitted,
						accessLevel: inheritedLevel(level),
						preflight: plan.preflight,
						note,
						noReturn: plan.noReturn ?? null,
					};
				},
			),

			// POST /threads/:id/asks/:askId - Answer a permission, question or input ask (#673 w21, #1024).
			answerAsk: implement(investigationsContract.answerAsk).handler(
				async ({ input, context }) => {
					const request = context?.request as Request | undefined;
					const answer = toAskAnswer(input);
					if (!answer)
						throw new ORPCError("BAD_REQUEST", {
							message: "Send an answer, or a decision.",
						});
					const run = await this.investigationsService.findById(input.id);
					// An ask names its own refusal; never a schedule's words (#1101 cat 5).
					if (run && startedByPrismaLens(run))
						requireOwner(request, ASK_REFUSAL.startedByPrismaLens);
					const rememberForSchedule = !input.answer && input.always === true;
					if (
						rememberForSchedule &&
						(input.decision !== "approve" || !run?.scheduleId)
					)
						throw new ORPCError("BAD_REQUEST", {
							message: "Always allow is for a schedule's runs.",
						});
					const host = isOwner(request);
					const closed = await this.asks
						.answer(
							input.id,
							input.askId,
							rememberForSchedule && answer.kind === "permission"
								? { ...answer, scope: "once" }
								: answer,
							{
								host,
								via: "device",
								...(rememberForSchedule && run?.scheduleId
									? {
											schedule: {
												id: run.scheduleId,
												revision: run.scheduleRevision,
											},
										}
									: {}),
							},
						)
						.catch((e: unknown) => {
							if (e instanceof AskForbidden)
								throw new ORPCError("FORBIDDEN", { message: e.message });
							if (e instanceof AskInvalid)
								throw new ORPCError("BAD_REQUEST", { message: e.message });
							if (e instanceof AskConflict)
								throw new ORPCError("CONFLICT", {
									message: rememberForSchedule
										? e.message
										: "This ask is no longer waiting: it was answered, timed out, or the run ended.",
								});
							throw e;
						});
					const outcome = closed.outcome as AnswerAskResult["outcome"];
					if (
						rememberForSchedule &&
						outcome === "approved" &&
						(await this.investigationsService.rememberAsk(
							input.id,
							input.askId,
						)) === "stale"
					)
						throw new ORPCError("CONFLICT", {
							message:
								"Approved once. The schedule changed, so the grant was not saved.",
						});
					return { outcome };
				},
			),

			// POST /threads/:id/subagents/:sessionId/cancel - Stop one sub-agent (#1025).
			cancelSubagent: implement(investigationsContract.cancelSubagent).handler(
				async ({ input, context }) => {
					const request = context?.request as Request | undefined;
					requireOwner(request, "Only the owner can stop a sub-agent.");
					const row = await this.investigationsService.subagent(
						input.id,
						input.sessionId,
					);
					if (!row || row.state !== "running")
						throw new ORPCError("CONFLICT", {
							message: "That sub-agent is not running.",
						});
					if (!row.canCancel)
						throw new ORPCError("FORBIDDEN", {
							message: "Its agent does not let PrismaLens stop this sub-agent.",
						});
					const result = this.dispatchService.cancelSubagent(
						input.id,
						input.sessionId,
					);
					if (result === null)
						throw new ORPCError("CONFLICT", {
							message: "The run ended; its sub-agents ended with it.",
						});
					if (!result)
						throw new ORPCError("FORBIDDEN", {
							message: "Its agent does not let PrismaLens stop this sub-agent.",
						});
					return { state: "cancelling" as const };
				},
			),

			// GET /threads/:id/subagents/:sessionId/events - One sub-agent's stored steps (#1176 D16).
			subagentEvents: implement(investigationsContract.subagentEvents).handler(
				async ({ input }) => {
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					return this.investigationsService.subagentEvents(
						input.id,
						input.sessionId,
					);
				},
			),

			// POST /threads/:id/secrets/:requestId - Write-only: the value is never answered back (#1024 spec B).
			answerSecret: implement(investigationsContract.answerSecret).handler(
				async ({ input, context }) => {
					const request = context?.request as Request | undefined;
					const host = isOwner(request);
					if (!this.toolAsks)
						throw new ORPCError("CONFLICT", {
							message: "This request is no longer waiting.",
						});
					await this.toolAsks
						.answerSecret(input.id, input.requestId, input.value, host)
						.catch((e: unknown) => {
							if (e instanceof AskForbidden)
								throw new ORPCError("FORBIDDEN", { message: e.message });
							if (e instanceof AskConflict)
								throw new ORPCError("CONFLICT", { message: e.message });
							throw e;
						});
					return { outcome: "answered" as const };
				},
			),

			// PATCH /threads/:id/messages/:messageId - Edit a queued message (#1024).
			editMessage: implement(investigationsContract.editMessage).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.queuedOwner(
						input.id,
						context?.request as Request | undefined,
					);
					const state = this.dispatchService.changeQueued(
						input.id,
						input.messageId,
						input.text,
					);
					if (!state) throw errors.ALREADY_DELIVERED();
					return { state };
				},
			),

			// DELETE /threads/:id/messages/:messageId - Withdraw a queued message (#1024).
			withdrawMessage: implement(
				investigationsContract.withdrawMessage,
			).handler(async ({ input, context, errors }) => {
				requireOperate(context.request);
				await this.queuedOwner(
					input.id,
					context?.request as Request | undefined,
				);
				const state = this.dispatchService.changeQueued(
					input.id,
					input.messageId,
					null,
				);
				if (!state) throw errors.ALREADY_DELIVERED();
				return { state };
			}),

			message: implement(investigationsContract.message).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					scheduledRunHostOnly(
						investigation,
						context?.request as Request | undefined,
					);
					const refuse = () =>
						new ORPCError("CONFLICT", {
							message: "The run ended before your message reached it.",
						});
					if (!hasMessage(input))
						throw new ORPCError("BAD_REQUEST", { message: EMPTY_MESSAGE });
					if (
						input.attachments?.length &&
						!investigation.incidentId &&
						investigation.scheduleId
					)
						throw new ORPCError("BAD_REQUEST", {
							message:
								"Files attach to an incident, and this run has none yet.",
						});
					// A thread's files are its run's own, never matched through a null incident (#1020).
					const attachments = placeAttachments(
						!input.attachments?.length
							? []
							: investigation.incidentId
								? await this.attachments.forJob(
										investigation.incidentId,
										input.attachments,
									)
								: await this.attachments.forRun(
										investigation.id,
										input.attachments,
									),
						input.attachments,
						input.attachmentsAt,
					);
					const messageContext = await this.references.compose(input, {
						threadId: investigation.id,
					});
					// Only a message with quotes or references passes one on.
					const withContext = messageContext ? [messageContext] : [];
					// A thread never moves between the user's checkout and a worktree (#1024).
					if (input.workIn) {
						const borrowed = await this.dispatchService.recordedCheckout(
							input.id,
						);
						if ((input.workIn === "checkout") !== !!borrowed)
							throw new ORPCError("CONFLICT", {
								message: borrowed
									? "This thread works in your checkout. Start a new thread to work in a new worktree."
									: "This thread works in its own worktree. Start a new thread to work in your checkout.",
							});
					}
					if (TERMINAL_STATUSES.has(investigation.status)) {
						const reason = followUpBlockedReason(investigation);
						if (reason) throw new ORPCError("CONFLICT", { message: reason });
						const chosen = await this.followUpSession(investigation, input);
						const kind =
							input.kind ??
							(this.resumeState(investigation).continuable
								? "continue"
								: "chat");
						const resumed = await this.dispatchService
							.resumeInvestigation(
								input.id,
								input.text,
								input.mode,
								kind,
								attachments,
								{
									...(input.acceptRating ? { acceptRating: true } : {}),
									...(input.harness ? { harness: input.harness } : {}),
									...(input.agentInstance
										? { agentInstance: input.agentInstance }
										: {}),
									...(input.model !== undefined ? { model: input.model } : {}),
									...(input.effort !== undefined
										? { effort: input.effort }
										: {}),
									...(input.accessLevel
										? { accessLevel: input.accessLevel }
										: {}),
								},
								// The message context keeps its place; the cold-session choice follows it.
								...((chosen.length
									? [messageContext, ...chosen]
									: withContext) as [typeof messageContext?, FollowUpSession?]),
							)
							.catch((e: unknown) => {
								if (e instanceof FollowUpRefused)
									throw new ORPCError("CONFLICT", { message: e.message });
								if (e instanceof HarnessSettingsError)
									throw new ORPCError("PRECONDITION_FAILED", {
										message: e.message,
									});
								throw e;
							});
						if (!resumed)
							throw new ORPCError("CONFLICT", {
								message: "A follow-up is already running.",
							});
						await this.references.cite(investigation.id, input);
						await consumeAfterSend(
							this.drafts,
							input.draftScope,
							input.draftRev,
						);
						await this.investigationsService.personSpoke(input.id);
						return { state: "resumed" as const };
					}
					// A message that says what it asks for must match the live turn (#673 w59, OBJ-004).
					if (input.kind) {
						const refusal = await this.investigationsService.liveKindRefusal(
							investigation,
							input.kind,
						);
						if (refusal) throw new ORPCError("CONFLICT", { message: refusal });
					}
					// The kind rides with every send, retries included: the turn that receives it checks it.
					const messageId = randomUUID();
					let state = this.dispatchService.sendMessage(
						input.id,
						input.text,
						input.mode,
						attachments,
						input.kind,
						messageId,
						...withContext,
					);
					for (let attempt = 0; state === null && attempt < 2; attempt++) {
						await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
						state = this.dispatchService.sendMessage(
							input.id,
							input.text,
							input.mode,
							attachments,
							input.kind,
							messageId,
							...withContext,
						);
					}
					if (state === "conflict") {
						const now = await this.investigationsService.findById(input.id);
						throw new ORPCError("CONFLICT", {
							message:
								(now && input.kind
									? await this.investigationsService.liveKindRefusal(
											now,
											input.kind,
										)
									: null) ??
								"The run is working on something else now; wait or stop it",
						});
					}
					if (state === null) {
						// A pending run has no holder until the dispatcher claims it.
						if (investigation.status === "pending") {
							throw new ORPCError("CONFLICT", {
								message: "The run has not started yet; try again shortly.",
							});
						}
						throw refuse();
					}
					await this.references.cite(investigation.id, input);
					await consumeAfterSend(this.drafts, input.draftScope, input.draftRev);
					await this.investigationsService.personSpoke(input.id);
					return state === "queued" ? { state, messageId } : { state };
				},
			),

			// PATCH /threads/:id/status - Update status (Worker)
			updateStatus: implement(investigationsContract.updateStatus).handler(
				async ({ input, context }) => {
					requireOwner(context.request);
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					scheduledRunHostOnly(
						investigation,
						context?.request as Request | undefined,
					);
					const updated = await this.investigationsService.updateStatusInternal(
						input.id,
						input.status,
						undefined,
						input.error,
						input.harnessThreadId,
					);
					return this.serializeInvestigation(updated || investigation);
				},
			),

			// GET /threads/:id/report.md - Report as Markdown (#606)
			exportMarkdown: implement(investigationsContract.exportMarkdown).handler(
				async ({ input }) => {
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (investigation && !investigation.incident)
						throw new ORPCError("NOT_FOUND", {
							message:
								"This run has no incident yet; its report is on the schedule's page.",
						});
					// Validated, not cast: a persisted report that no longer matches
					// the schema must read as "no report", not throw inside the
					// renderer when it reaches hypotheses or coverage.
					const parsed = InvestigationReportSchema.safeParse(
						safeParseJsonObject(investigation?.report),
					);
					const report = parsed.success ? parsed.data : null;
					if (!investigation?.incident || !report) {
						throw new ORPCError("NOT_FOUND", {
							message: `Investigation ${input.id} has no report`,
						});
					}
					// That a report left the app, and by which route. No filename,
					// no incident number, no content (#602).
					await this.telemetry.capture("report_exported", {
						target: "markdown",
					});
					return {
						filename: reportFilename(investigation.incident.number),
						markdown: reportToMarkdown({
							incident: investigation.incident,
							report,
							completedAt: investigation.completedAt,
						}),
					};
				},
			),

			// GET /threads/:id/blob - A file the run read, at its recorded commit
			getBlob: implement(investigationsContract.getBlob).handler(
				async ({ input }) => {
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					try {
						return await readEvidenceBlob(
							this.parseWorkspace(investigation.workspace),
							input.sha,
							input.path,
						);
					} catch (error) {
						if (error instanceof EvidenceRequestRefused)
							throw new ORPCError("BAD_REQUEST", { message: error.message });
						throw error;
					}
				},
			),

			// GET /threads/:id/tree - One directory at a recorded commit (#973)
			getTree: implement(investigationsContract.getTree).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readRunTree(ws, input.sha, input.prefix, {
							recursive: input.recursive === "true",
						}),
					),
			),

			// GET /threads/:id/diff - A commit pair recorded at run start (#973)
			getDiff: implement(investigationsContract.getDiff).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readRunDiff(ws, input.pair, input.path),
					),
			),

			// GET /threads/:id/changes - The live workspace against its start (#1020)
			getChanges: implement(investigationsContract.getChanges).handler(
				async ({ input, context }) =>
					this.runView(input.id, async (ws, row) => {
						const turn =
							input.turn === undefined ? undefined : Number(input.turn);
						const ctx = () =>
							this.scopeContext(input.id, row, context?.request);
						const out = input.scope
							? input.patch
								? await readScopedChanges(ws, input.scope, turn, ctx(), {
										patch: input.patch,
									})
								: await readScopedChanges(ws, input.scope, turn, ctx())
							: input.patch
								? await readWorktreeChanges(ws, { patch: input.patch })
								: await readWorktreeChanges(ws);
						// Results keep the workspace's repo order; each takes the name shownWorkspace gives (#1020).
						const shown = shownWorkspace(ws);
						return {
							repos: out.repos.map((r, i) => ({
								...r,
								repo: shown?.repos[i]?.name ?? r.repo,
							})),
						};
					}),
			),

			// GET /threads/:id/changes/patch - One file's patch of a scoped diff (#1101)
			getChangesPatch: implement(
				investigationsContract.getChangesPatch,
			).handler(async ({ input }) =>
				this.runView(input.id, (ws) => readChangesPatch(ws, input.id, input)),
			),

			// GET /threads/:id/changes/file - One file at a commit of the diff (#1101)
			getChangesFile: implement(investigationsContract.getChangesFile).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readChangesFile(ws, input.id, input.repo, input.commit, input.path),
					),
			),

			// POST /threads/:id/changes/revert - Revert in the thread's own worktree (#1101)
			revertChanges: implement(investigationsContract.revertChanges).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					return this.runView(input.id, (ws, row) =>
						revertChanges(
							ws,
							input,
							this.scopeContext(input.id, row, context.request),
						),
					);
				},
			),

			// POST /threads/:id/result - Write result (Worker)
			writeResult: implement(investigationsContract.writeResult).handler(
				async ({ input, context }) => {
					requireOwner(context.request);
					const investigation = await this.investigationsService.findById(
						input.id,
					);
					if (!investigation) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					scheduledRunHostOnly(
						investigation,
						context?.request as Request | undefined,
					);

					// Map input to InternalInvestigationResultDto structure
					// Note: The input is already validated by Zod schema in contract
					const resultDto: InternalInvestigationResultDto = {
						status: input.status as "completed" | "failed",
						incidentId: investigation.incidentId,
						summary: input.summary,
						rootCause: input.rootCause,
						rootCauseCategory: input.rootCauseCategory as
							| DtoRootCauseCategory
							| undefined,
						report: input.report,
						error: input.error,
						recommendations: input.recommendations as
							| RecommendationDto[]
							| undefined,
					};

					const updated =
						await this.investigationsService.writeResultWithRelations(
							input.id,
							resultDto,
						);
					return this.serializeInvestigationWithRelations(
						updated || investigation,
					);
				},
			),
		};
	}

	/**
	 * An overlay degrades section by section, not all at once.
	 *
	 * `similarIncidents` changed shape in #338 (`score`/`factors` became
	 * `rank`/`matchedOn`/`actualCause`), so every overlay written by an earlier
	 * build fails `OverlaySchema`. Returning null for the whole object would
	 * also drop `matchedChanges` and `serviceProximity`, which did not change —
	 * and nothing would bring them back, because `computeOverlay` runs only when
	 * an investigation *completes*. An investigation that finished before the
	 * upgrade never completes again, so its Analysis tab would be permanently
	 * empty rather than briefly stale. 0.5.0 is published, so those rows exist.
	 *
	 * Dropping just the stale section keeps the rest and lets the similar list
	 * fill in on the next investigation that computes one.
	 */
	private parseOverlay(raw: Investigation["overlay"]) {
		const obj = safeParseJsonObject(raw);
		if (!obj) return null;
		const parsed = OverlaySchema.safeParse(obj);
		if (parsed.success) return parsed.data;
		const withoutSimilar = OverlaySchema.safeParse({
			...obj,
			similarIncidents: [],
		});
		return withoutSimilar.success ? withoutSimilar.data : null;
	}

	private parseUsage(raw: Investigation["usage"]) {
		const parsed = RunUsageSchema.safeParse(safeParseJsonObject(raw));
		return parsed.success ? parsed.data : null;
	}

	/** A read of the run's recorded commits; a request outside them is a 400. */
	/** Whether this device may change the thread's files, and whether a turn runs. */
	private scopeContext(
		runId: string,
		row: Investigation,
		request: unknown,
	): ScopeContext {
		const scopes = (request as Request | undefined)?.operator?.device.scopes;
		return {
			runId,
			running: row.status === "running" || row.status === "pending",
			canWrite: !!scopes?.includes(OPERATE_SCOPE),
		};
	}

	private async runView<T>(
		id: string,
		read: (ws: RunWorkspace | null, row: Investigation) => Promise<T>,
	): Promise<T> {
		const investigation = await this.investigationsService.findById(id);
		if (!investigation)
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		try {
			return await read(
				this.parseWorkspace(investigation.workspace),
				investigation,
			);
		} catch (error) {
			if (error instanceof EvidenceRequestRefused)
				throw new ORPCError("BAD_REQUEST", { message: error.message });
			throw error;
		}
	}

	private parseWorkspace(raw: Investigation["workspace"]) {
		const parsed = RunWorkspaceSchema.safeParse(safeParseJsonObject(raw));
		return parsed.success ? parsed.data : null;
	}

	/**
	 * Puts a stopped follow-up's standing back; false when the job was a first
	 * run. It is retried once and never falls back to cancelling the row: a
	 * row it cannot reach stays live for boot to settle (#804 OBJ-031).
	 */
	private async restoreStoppedFollowUp(
		id: string,
		reason: string,
	): Promise<boolean> {
		try {
			return await this.dispatchService.restoreFollowUp(id, reason, "stopped");
		} catch {
			return this.dispatchService.restoreFollowUp(id, reason, "stopped");
		}
	}

	/** Only a finished run can take a follow-up; a live one takes messages (#747). */
	/** The cold-session prompt's choice, as the follow-up's trailing argument; none when it made none (#1024). */
	private async followUpSession(
		investigation: Investigation,
		input: { compact?: boolean; fresh?: boolean },
	): Promise<[] | [FollowUpSession]> {
		if (input.fresh) return [{ fresh: true }];
		if (!input.compact) return [];
		const command = compactCommandOf(registryFacts(investigation.harness));
		if (!command)
			throw new ORPCError("CONFLICT", {
				message:
					"This agent has no compact command; send as is or start fresh.",
			});
		return [{ compact: { command } }];
	}

	private async withSession(id: string) {
		const now = await this.investigationsService.findById(id);
		if (!now)
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		return {
			...this.serializeInvestigation(now),
			session: await this.sessions.sessionOf(now),
		};
	}

	private resumeState(investigation: Investigation) {
		if (!TERMINAL_STATUSES.has(investigation.status))
			return {
				resumable: false,
				resumeBlockedReason: null,
				continuable: false,
			};
		const reason = followUpBlockedReason(investigation);
		return {
			resumable: reason === null,
			resumeBlockedReason: reason,
			continuable: continuableRun({
				kind: investigation.kind,
				status: investigation.status,
				hasReport: investigation.report !== null,
				sessionKept: reason === null,
			}),
		};
	}

	private serializeInvestigation(investigation: Investigation) {
		return {
			id: investigation.id,
			incidentId: investigation.incidentId,
			serviceId: investigation.serviceId ?? null,
			scheduleId: investigation.scheduleId ?? null,
			repositoryId: investigation.repositoryId ?? null,
			subject: threadSubject(investigation),
			status: investigation.status as WorkflowStatus,
			kind:
				investigation.kind === "chat" ? ("chat" as const) : ("report" as const),
			agentMode: investigation.agentMode ?? null,
			accessLevel:
				AccessLevelSchema.safeParse(investigation.accessLevel).data ?? null,
			title: investigation.title ?? null,
			hasReport: investigation.report !== null,
			startedAt: investigation.startedAt?.toISOString() ?? null,
			completedAt: investigation.completedAt?.toISOString() ?? null,
			summary: investigation.summary ?? null,
			rootCause: investigation.rootCause ?? null,
			rootCauseCategory:
				(investigation.rootCauseCategory as RootCauseCategory | null) ?? null,
			report:
				(safeParseJsonObject(
					investigation.report,
				) as InvestigationReport | null) ?? null,
			// Reduce overlay — parsed through OverlaySchema so a
			// malformed/absent blob degrades to null rather than corrupting the payload.
			overlay: this.parseOverlay(investigation.overlay),
			error: investigation.error ?? null,
			harness: investigation.harness ?? null,
			agentInstance: investigation.agentInstance ?? null,
			model: investigation.model ?? null,
			effort: investigation.effort ?? null,
			usage: this.parseUsage(investigation.usage),
			stopRequestedAt: investigation.stopRequestedAt?.toISOString() ?? null,
			awaitingApprovalAt:
				investigation.awaitingApprovalAt?.toISOString() ?? null,
			triggerType: investigation.triggerType ?? null,
			liveTurn: (investigation.liveTurn as LiveTurn | null) ?? null,
			lastTurnOutcome:
				(investigation.lastTurnOutcome as TurnOutcome | null) ?? null,
			endReason:
				investigation.status === "failed"
					? (RunEndReasonSchema.safeParse(investigation.endReason).data ?? null)
					: null,
			cut: turnCutOf(investigation),
			acpSessionId: investigation.acpSessionId ?? null,
			sessions: sessionsOf(investigation),
			workspace: shownWorkspace(this.parseWorkspace(investigation.workspace)),
			...this.resumeState(investigation),
			createdAt: investigation.createdAt.toISOString(),
			updatedAt: investigation.updatedAt.toISOString(),
		};
	}

	/** One thread's row with its session, as its page shows it. */
	private async getOne(id: string) {
		const investigation = await this.investigationsService.findById(id);
		if (!investigation) {
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		}
		// The report page polls this route, so the event is deduplicated per
		// investigation rather than sent per request, and only once a report
		// actually exists to look at.
		if (investigation.report) {
			await this.telemetry.captureReportViewed(investigation.id);
		}
		const base = this.serializeInvestigationWithRelations(investigation);
		const agentMode = base.report?.fidelity?.mode ?? base.agentMode ?? null;
		return {
			...base,
			session: await this.sessions.sessionOf(investigation),
			preRun: preRunDetailOf(investigation.preRun),
			agentMode,
			agentModeName: this.harnessService.modeName(
				investigation.harness ?? null,
				agentMode,
			),
		};
	}

	private serializeInvestigationWithRelations(
		investigation: InvestigationWithRelations,
	) {
		const base = this.serializeInvestigation(investigation);

		return {
			...base,
			incidentNumber: investigation.incident?.number ?? null,
			recommendations: investigation.recommendations
				? investigation.recommendations.map((r: Recommendation) => ({
						id: r.id,
						title: r.title,
						priority: r.priority,
						status: r.status,
					}))
				: undefined,
		};
	}
}

/**
 * A scheduled run is a standing permission the host granted, so only the host's session may
 * message it, rewrite its status or write its result; Stop stays open to every device (#979, #982).
 */
/**
 * A run PrismaLens started (a schedule or an alert) waits on the host's answers only: a paired
 * device never approves what nobody on this machine asked for (#1020 R33).
 */
function startedByPrismaLens(run: {
	scheduleId?: string | null;
	triggerType?: string | null;
}): boolean {
	return (
		!!run.scheduleId || (!!run.triggerType && run.triggerType !== "manual")
	);
}

function scheduledRunHostOnly(
	run: { scheduleId?: string | null },
	request: Request | undefined,
): void {
	if (run.scheduleId) requireOwner(request, SCHEDULE_HOST_ONLY);
}
