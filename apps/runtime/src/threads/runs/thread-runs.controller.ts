// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type { Router } from "@orpc/server";
import { ORPCError } from "@orpc/server";
import type {
	AnswerAskResult,
	JobMessageContext,
	LiveTurn,
	RunChoice,
	SendThreadMessageResult,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/wire";
import {
	AccessLevelSchema,
	type AskAnswer,
	EMPTY_MESSAGE,
	hasMessage,
	placeAttachments,
	type Quote,
	type ReferenceRef,
	RunEndReasonSchema,
	RunUsageSchema,
	type RunWorkspace,
	RunWorkspaceSchema,
	type StopDisposition,
	threadRunsContract,
	toAskAnswer,
	turnCutOf,
} from "@prismalens/wire";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import type { Request } from "express";
import { buildHandoff, RESTART_NOTE } from "../../agents/engine/index.js";
import {
	hiddenWorkspaceRepo,
	shownRepoUrl,
	UNSHOWN_REPO,
} from "../../agents/harness/git-credential.js";
import type { HarnessService } from "../../agents/harness/harness.service.js";
import { HarnessSettingsError } from "../../agents/harness/harness-settings-error.js";
import {
	compactCommandOf,
	registryFacts,
} from "../../automation/wakes/session.js";
import type { SessionLifecycleService } from "../../automation/wakes/session-lifecycle.service.js";
import {
	isOwner,
	requireOperate,
	requireOwner,
} from "../../host/access/owner.js";
import { OPERATE_SCOPE } from "../../host/auth/index.js";
import type { TelemetryService } from "../../host/telemetry/telemetry.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import type { Thread } from "../../store/index.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { sharedRead } from "../../transport/live/shared-read.js";
import type { AllowancesService } from "../asks/allowances.service.js";
import { AskConflict, AskForbidden } from "../asks/asks.contract.js";
import { AskInvalid, type AsksService } from "../asks/asks.service.js";
import {
	consumeAfterSend,
	type DraftsService,
} from "../composer/drafts.service.js";
import {
	type DispatchService,
	FollowUpRefused,
	type FollowUpSession,
	THREAD_DELETED,
} from "../dispatch/dispatch.service.js";
import { fromPerson } from "../dispatch/message-origin.js";
import type { ItemWords } from "../queue/thread-queue.js";
import type { ReferencesService } from "../references/references.service.js";
import type { AttachmentsService } from "./attachments.service.js";
import { EvidenceRequestRefused, readEvidenceBlob } from "./evidence-blob.js";
import { STOPPED_QUEUED, STOPPED_UNHELD } from "./stopped-by.js";

/** The row keeps the address a rebuild clones; an answer never carries a legacy credential (#938). */
/** Branches one read of the base picker lists; typing narrows the rest. */
const CHANGES_BASES_SHOWN = 100;

export function shownWorkspace(ws: RunWorkspace | null): RunWorkspace | null {
	return ws
		? {
				...ws,
				repos: ws.repos.map((r, i) => {
					const url = shownRepoUrl(r.sourceKind, r.url);
					// A run before #938 named a folder from its raw address, nested path or query included.
					return hiddenWorkspaceRepo(r)
						? { ...r, url, name: `repo-${i + 1}`, dir: UNSHOWN_REPO }
						: { ...r, url };
				}),
			}
		: null;
}

import * as clock from "../../host/clock.js";
import { type HttpContext, implement } from "../../shared/utils/implement.js";
import { canMeasureFrom, changesBases } from "./changes-base.js";
import {
	agentSessionsOf,
	inheritedLevel,
	namesDefaultModel,
	sessionKey,
	sessionsOf,
} from "./follow-up-route.js";
import { threadSubject } from "./run-scope.js";
import { readRunDiff, readRunTree } from "./run-views.js";
import { CANCEL_PUBLISH_RETRY_MS, stopThread } from "./stop-thread.js";
import {
	followUpBlockedReason,
	type ThreadRunsService,
	type ThreadWithRelations,
} from "./thread-runs.service.js";
import type { ThreadSearchService } from "./thread-window/thread-search.service.js";
import type { ThreadWindowService } from "./thread-window/thread-window.service.js";
import type { ToolAsksService } from "./tool-asks.service.js";
import {
	baseEnv,
	changesRoots,
	readWorktreeChanges,
	recordedRoot,
} from "./worktree-changes.js";
import {
	readChangesFile,
	readChangesPatch,
	readScopedChanges,
	revertChanges,
	type ScopeContext,
} from "./worktree-scopes.js";

/** A Stop that named a message whose turn is over: nothing was touched. */
const alreadyFinished = (
	disposition: Extract<StopDisposition, "superseded" | "settled">,
) =>
	new ORPCError("CONFLICT", {
		message: "That message has already finished.",
		data: { disposition },
	});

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

// Reads pass: a record view reads its run three ways, and a 429 left it "did not load".
export class ThreadRunsController {
	static readonly http: HttpFace<ThreadRunsController> = {
		routes: { threadRuns: contract },
	};

	constructor(
		private readonly threadRunsService: ThreadRunsService,
		private readonly dispatchService: DispatchService,
		private readonly telemetry: TelemetryService,
		private readonly attachments: AttachmentsService,
		private readonly harnessService: HarnessService,
		private readonly asks: AsksService,
		private readonly drafts: DraftsService,
		private readonly references: ReferencesService,
		private readonly sessions: SessionLifecycleService,
		private readonly toolAsks?: ToolAsksService,
		private readonly window?: ThreadWindowService,
		private readonly finder?: ThreadSearchService,
		private readonly allowances?: AllowancesService,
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

	/** "Always allow" on a plain command's ask: kept for the ask's project, and the ask answered once. */
	private async standingYes(
		threadId: string,
		askId: string,
		answer: AskAnswer,
	) {
		if (
			!this.allowances ||
			answer.kind !== "permission" ||
			answer.scope !== "always" ||
			answer.decision !== "approve"
		)
			return null;
		const ask = (await this.asks.get(askId))?.ask;
		const permission = ask?.threadId === threadId ? ask.permission : undefined;
		if (!permission?.allow) return null;
		if (!permission.options.some((o) => o.kind === "allow_once")) return null;
		return {
			answer: { ...answer, scope: "once" as const },
			undo: await this.allowances.add({
				threadId,
				askId,
				allow: permission.allow,
			}),
		};
	}

	/** The thread a queued message waits in. */
	private async mustExist(id: string): Promise<void> {
		if (!(await this.threadRunsService.findById(id)))
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
	}

	/** Sends in progress, by message. */
	private static readonly sending = new Map<
		string,
		{
			id: string;
			mode?: string;
			answer: Promise<SendThreadMessageResult>;
		}
	>();

	/** A message sent again with its own id answers what became of the first, and sends nothing. */
	private oncePerMessage<
		A extends {
			input: { id: string; messageId?: string; mode?: string };
			context: { request?: unknown };
		},
	>(
		send: (a: A & { messageId: string }) => Promise<SendThreadMessageResult>,
	): (a: A) => Promise<SendThreadMessageResult> {
		return async (a) => {
			const request = a.context.request as Request | undefined;
			requireOperate(request);
			const { id, messageId, mode } = a.input;
			if (!messageId) return send({ ...a, messageId: randomUUID() });
			await this.mustExist(id);
			const { sending } = ThreadRunsController;
			for (
				let first = sending.get(messageId);
				first;
				first = sending.get(messageId)
			) {
				if (first.id === id && first.mode === mode) return first.answer;
				// Send now on a message still being added counts once that is done; another thread's may not take its id.
				await first.answer.catch(() => null);
			}
			const answer = (async () => {
				const before = await this.dispatchService.sentBefore(id, messageId);
				if (before === "elsewhere")
					throw new ORPCError("CONFLICT", {
						message: "Another thread already has a message with this id.",
					});
				if (before === "removed")
					throw new ORPCError("CONFLICT", {
						message: "This message was removed before the agent got it.",
					});
				if (!before) {
					const taken = { messageId, ...(await send({ ...a, messageId })) };
					this.dispatchService.tookMessage(id, messageId);
					return taken;
				}
				if (before === "queued" && mode === "now")
					await this.dispatchService.sendNow(id, messageId, { kind: "person" });
				return { state: before, messageId };
			})().finally(() => sending.delete(messageId));
			sending.set(messageId, { id, mode, answer });
			return answer;
		};
	}

	/** What an edit holds: its files are the thread's own, each where its chip sat. */
	private async editedWords(
		id: string,
		input: {
			text: string;
			attachments?: string[];
			attachmentsAt?: number[];
			quotes?: Quote[];
			references?: ReferenceRef[];
		},
	): Promise<ItemWords> {
		const files = input.attachments?.length
			? await this.attachments.forRun(id, input.attachments)
			: [];
		return {
			text: input.text,
			attachments: placeAttachments(
				files,
				input.attachments,
				input.attachmentsAt,
			).map(({ path: _path, ...file }) => file),
			quotes: input.quotes ?? [],
			references: input.references ?? [],
		};
	}

	// Named: the inferred router type is too long for declaration emit (TS7056).
	threadRuns(): Router<typeof threadRunsContract, HttpContext> {
		return {
			// GET /thread-records - List threads with filtering
			list: implement(threadRunsContract.list).handler(async ({ input }) => {
				const { data, total } = await this.threadRunsService.findAll({
					status: input.status,
					limit: input.limit,
					offset: input.offset,
				});
				const limit = input.limit;
				const offset = input.offset;
				return {
					data: await Promise.all(
						data.map((i) => this.serializeThreadWithRelations(i)),
					),
					pagination: {
						total,
						limit,
						offset,
						hasMore: offset + data.length < total,
					},
				};
			}),

			// GET /threads/:id - Get a single thread
			get: implement(threadRunsContract.get).handler(({ input, context }) =>
				sharedRead(
					"threadRuns.get",
					input.id,
					() => this.getOne(input.id),
					context?.request,
				),
			),

			// GET /threads/:id/status - Get thread status with job info
			getStatus: implement(threadRunsContract.getStatus).handler(
				async ({ input }) => {
					const thread = await this.threadRunsService.findById(input.id);
					const jobStatus = await this.dispatchService.getJobStatus(input.id);

					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}

					return {
						thread: await this.serializeThread(thread),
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
			getEvents: implement(threadRunsContract.getEvents).handler(
				async ({ input }) => {
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					return this.threadRunsService.getEvents(
						input.id,
						input.cursor,
						input.limit,
					);
				},
			),

			// GET /threads/:id/window - A thread opened at a position in one round trip (#1101 cat 12)
			openWindow: implement(threadRunsContract.openWindow).handler(
				({ input }) => this.windowed().window.open(input),
			),

			// GET /threads/:id/window/page - A page before, after or around a position
			windowPage: implement(threadRunsContract.windowPage).handler(
				({ input }) => this.windowed().window.readPage(input),
			),

			// GET /threads/:id/window/index - The rail's light whole-thread index (#1101 cat 14)
			windowIndex: implement(threadRunsContract.windowIndex).handler(
				({ input }) => this.windowed().window.readIndex(input.id),
			),

			// GET /threads/:id/window/event - One event whole, when its page cut it
			eventFull: implement(threadRunsContract.eventFull).handler(({ input }) =>
				this.windowed().window.eventFull(input.id, input.gen, input.key),
			),

			// GET /threads/:id/turn-inputs/:inputId - What one prompt sent the agent (#1166)
			turnInput: implement(threadRunsContract.turnInput).handler(
				async ({ input }) => {
					const found = await this.threadRunsService.turnInput(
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
			searchEvents: implement(threadRunsContract.searchEvents).handler(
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
			resume: implement(threadRunsContract.resume).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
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
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					return this.serializeThread(thread);
				},
			),

			compact: implement(threadRunsContract.compact).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.threadRunsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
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

			setAutoResume: implement(threadRunsContract.setAutoResume).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.threadRunsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					await this.sessions.setAutoResume(input.id, input.on, input.message);
					return this.withSession(input.id);
				},
			),

			retryNow: implement(threadRunsContract.retryNow).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const found = await this.threadRunsService.findById(input.id);
					if (!found)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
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

			restartSummary: implement(threadRunsContract.restartSummary).handler(() =>
				this.dispatchService.restartSummary(),
			),

			cancel: implement(threadRunsContract.cancel).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					// Reject cancel for a run that already reached a terminal state — there
					// is nothing to stop, and a stale cancel must not resurrect/relabel it.
					if (TERMINAL_STATUSES.has(thread.status)) {
						if (input.rootRequestId) throw alreadyFinished("settled");
						throw new ORPCError("CONFLICT", {
							message: `Thread ${input.id} is already ${thread.status}`,
						});
					}
					const stopped = await stopThread(
						this.threadRunsService,
						this.dispatchService,
						thread,
						null,
						input.rootRequestId,
					);
					if (!stopped.asked && stopped.missed)
						throw alreadyFinished("superseded");
					// Refused or put back: the row ended on its own meanwhile; say what it is now (#804 OBJ-025).
					const now =
						(!stopped.asked && stopped.row) ||
						(await this.threadRunsService.findById(input.id)) ||
						thread;
					return {
						...(await this.serializeThread(now)),
						rootRequestId: await this.stopNames(now),
					};
				},
			),

			// POST /threads/:id/messages - Operator message to a live run (#743).
			// The run holder answers on the bus; a pending run may not be held yet, so
			// retry like cancel before refusing. On a finished run it is a follow-up
			// in the same agent session (#747).
			// GET /threads/:id/handoff - What a follow-up would carry, before it is sent.
			handoff: implement(threadRunsContract.handoff).handler(
				async ({ input }) => {
					const inv = await this.threadRunsService.findById(input.id);
					if (!inv)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					if (!TERMINAL_STATUSES.has(inv.status))
						throw new ORPCError("CONFLICT", {
							message: "The run is live; message it instead.",
						});
					const blocked = await this.blockedReason(inv);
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
					const level = this.dispatchService.followUpLevel(inv);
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
						events: await this.threadRunsService.allEvents(inv.id),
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
			answerAsk: implement(threadRunsContract.answerAsk).handler(
				async ({ input, context }) => {
					const request = context?.request as Request | undefined;
					const answer = toAskAnswer(input);
					if (!answer)
						throw new ORPCError("BAD_REQUEST", {
							message: "Send an answer, or a decision.",
						});
					const run = await this.threadRunsService.findById(input.id);
					const rememberForSchedule = !input.answer && input.always === true;
					// It allows the same act in every later run, unasked: the owner's to give.
					if (rememberForSchedule) requireOwner(request);
					if (
						rememberForSchedule &&
						(input.decision !== "approve" || !run?.scheduleId)
					)
						throw new ORPCError("BAD_REQUEST", {
							message: "Always allow is for a schedule's runs.",
						});
					const host = isOwner(request);
					const standing = rememberForSchedule
						? null
						: await this.standingYes(input.id, input.askId, answer);
					const closed = await this.asks
						.answer(
							input.id,
							input.askId,
							rememberForSchedule && answer.kind === "permission"
								? { ...answer, scope: "once" }
								: (standing?.answer ?? answer),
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
						.catch(async (e: unknown) => {
							await standing?.undo();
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
						(await this.threadRunsService.rememberAsk(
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
			cancelSubagent: implement(threadRunsContract.cancelSubagent).handler(
				async ({ input, context }) => {
					const request = context?.request as Request | undefined;
					requireOwner(request, "Only the owner can stop a sub-agent.");
					const row = await this.threadRunsService.subagent(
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
			subagentEvents: implement(threadRunsContract.subagentEvents).handler(
				async ({ input }) => {
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread)
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					return this.threadRunsService.subagentEvents(
						input.id,
						input.sessionId,
					);
				},
			),

			// POST /threads/:id/secrets/:requestId - Write-only: the value is never answered back (#1024 spec B).
			answerSecret: implement(threadRunsContract.answerSecret).handler(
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
			editMessage: implement(threadRunsContract.editMessage).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					if (!hasMessage(input))
						throw new ORPCError("BAD_REQUEST", { message: EMPTY_MESSAGE });
					if (!input.editId && !input.now) {
						// Without an open edit only the text changes, so files alone are no message.
						if (!input.text.trim())
							throw new ORPCError("BAD_REQUEST", { message: EMPTY_MESSAGE });
						const state = await this.dispatchService.changeQueued(
							input.id,
							input.messageId,
							input.text,
						);
						if (!state) throw errors.ALREADY_DELIVERED();
						if (state === "moved") throw errors.EDIT_MOVED();
						return { state };
					}
					const words = await this.editedWords(input.id, input);
					const context_ = await this.references.compose(input, {
						threadId: input.id,
					});
					const saved = await this.dispatchService.saveEdit(
						input.id,
						input.messageId,
						{
							editId: input.editId ?? null,
							words: { ...words, addendum: context_?.addendum ?? null },
							...(input.now ? { now: true } : {}),
						},
					);
					if (saved === "gone") throw errors.ALREADY_DELIVERED();
					if (saved === "moved") throw errors.EDIT_MOVED();
					await this.references.cite(input.id, input);
					return { state: "edited" as const };
				},
			),

			// POST /threads/:id/messages/:messageId/edit - Hold a waiting message to edit it (#1334).
			openEdit: implement(threadRunsContract.openEdit).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const edit = await this.dispatchService.openEdit(
						input.id,
						input.messageId,
						input.replaces,
					);
					if (edit === "gone") throw errors.ALREADY_DELIVERED();
					if (edit === "moved") throw errors.EDIT_MOVED();
					return edit;
				},
			),

			// PUT /threads/:id/messages/:messageId/edit - Keep an edit's unfinished words (#1334).
			keepEdit: implement(threadRunsContract.keepEdit).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const state = await this.dispatchService.keepEdit(
						input.id,
						input.messageId,
						input.editId,
						await this.editedWords(input.id, input),
					);
					if (state === "gone") throw errors.ALREADY_DELIVERED();
					if (state === "moved") throw errors.EDIT_MOVED();
					return { state };
				},
			),

			// DELETE /threads/:id/messages/:messageId/edit - End an edit without saving (#1334).
			cancelEdit: implement(threadRunsContract.cancelEdit).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const state = await this.dispatchService.cancelEdit(
						input.id,
						input.messageId,
						input.editId,
					);
					if (state === "gone") throw errors.ALREADY_DELIVERED();
					if (state === "moved") throw errors.EDIT_MOVED();
					return { state };
				},
			),

			// DELETE /threads/:id/messages/:messageId - Withdraw a queued message (#1024).
			withdrawMessage: implement(threadRunsContract.withdrawMessage).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const state = await this.dispatchService.changeQueued(
						input.id,
						input.messageId,
						null,
					);
					// Asked again by a sender that lost the first answer: it is removed, as asked.
					const removed =
						state ??
						((await this.dispatchService.sentBefore(
							input.id,
							input.messageId,
						)) === "removed"
							? ("withdrawn" as const)
							: null);
					if (!removed || removed === "moved") throw errors.ALREADY_DELIVERED();
					const undoMs = await this.dispatchService.undoTime(input.messageId);
					return { state: removed, ...(undoMs ? { undoMs } : {}) };
				},
			),

			// POST /threads/:id/messages/:messageId/restore - Undo a withdrawal (#1334).
			restoreMessage: implement(threadRunsContract.restoreMessage).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const back = await this.dispatchService.restoreQueued(
						input.id,
						input.messageId,
					);
					if (!back) throw errors.UNDO_ENDED();
					return { state: "queued" as const };
				},
			),

			// GET /threads/:id/line - What waits for the agent (#1334).
			line: implement(threadRunsContract.line).handler(async ({ input }) => {
				const thread = await this.threadRunsService.findById(input.id);
				if (!thread)
					throw new ORPCError("NOT_FOUND", {
						message: `Thread ${input.id} not found`,
					});
				return this.dispatchService.line(thread, input.after);
			}),

			// POST /threads/:id/messages/:messageId/now - Send a waiting message next (#1334).
			sendMessageNow: implement(threadRunsContract.sendMessageNow).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const sent = await this.dispatchService.sendNow(
						input.id,
						input.messageId,
						{ kind: "person" },
						input.keepWork,
					);
					if (!sent) throw errors.ALREADY_DELIVERED();
					return { state: "next" as const };
				},
			),

			// POST /threads/:id/messages/:messageId/again - Send one the agent may not have read (#1334).
			sendMessageAgain: implement(threadRunsContract.sendMessageAgain).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					const messageId = await this.dispatchService.sendAgain(
						input.id,
						input.messageId,
					);
					if (!messageId) throw errors.ALREADY_SETTLED();
					await this.threadRunsService.personSpoke(input.id);
					return { messageId };
				},
			),

			// POST /threads/:id/messages/:messageId/dismiss - Take that one off the list (#1334).
			dismissMessage: implement(threadRunsContract.dismissMessage).handler(
				async ({ input, context, errors }) => {
					requireOperate(context.request);
					await this.mustExist(input.id);
					if (!(await this.dispatchService.dismiss(input.id, input.messageId)))
						throw errors.ALREADY_SETTLED();
					return { state: "dismissed" as const };
				},
			),

			message: implement(threadRunsContract.message).handler(
				this.oncePerMessage(async ({ input, context, messageId }) => {
					requireOperate(context.request);
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					if (thread.deleteAt)
						throw new ORPCError("CONFLICT", { message: THREAD_DELETED });
					const refuse = () =>
						new ORPCError("CONFLICT", {
							message: "The run ended before your message reached it.",
						});
					if (!hasMessage(input))
						throw new ORPCError("BAD_REQUEST", { message: EMPTY_MESSAGE });
					const attachments = placeAttachments(
						input.attachments?.length
							? await this.attachments.forRun(thread.id, input.attachments)
							: [],
						input.attachments,
						input.attachmentsAt,
					);
					const messageContext = await this.references.compose(input, {
						threadId: thread.id,
					});
					// A thread never moves between the user's checkout and a worktree (#1024).
					if (input.workIn) {
						const borrowed = (
							await this.dispatchService.recordedCheckouts(input.id)
						).length;
						if ((input.workIn === "checkout") !== borrowed > 0)
							throw new ORPCError("CONFLICT", {
								message: borrowed
									? "This thread works in your checkout. Start a new thread to work in a new worktree."
									: "This thread works in its own worktree. Start a new thread to work in your checkout.",
							});
					}
					const followUp = async (thread: Thread) => {
						const reason = await this.blockedReason(thread);
						if (reason) throw new ORPCError("CONFLICT", { message: reason });
						const chosen = await this.followUpSession(thread, input);
						const model = await this.askedModel(thread, input);
						const to = {
							...(input.acceptRating ? { acceptRating: true } : {}),
							...(input.harness ? { harness: input.harness } : {}),
							...(input.agentInstance
								? { agentInstance: input.agentInstance }
								: {}),
							...(model !== undefined ? { model } : {}),
							...(input.effort !== undefined ? { effort: input.effort } : {}),
							...(input.fast !== undefined ? { fast: input.fast } : {}),
							...(input.accessLevel ? { accessLevel: input.accessLevel } : {}),
						};
						const refused = (e: unknown) => {
							if (e instanceof FollowUpRefused)
								throw new ORPCError("CONFLICT", { message: e.message });
							if (e instanceof HarnessSettingsError)
								throw new ORPCError("PRECONDITION_FAILED", {
									message: e.message,
								});
							throw e;
						};
						const again = input.retry
							? await this.dispatchService
									.retryWaiting(input.id, { ...chosen, to })
									.catch(refused)
							: null;
						const resumed =
							again !== null ||
							(await this.dispatchService
								.resumeThread(
									input.id,
									fromPerson(input.text),
									input.mode,
									attachments,
									to,
									messageContext ?? undefined,
									{
										...chosen,
										pressed: true,
										messageId,
										...(input.retry ? { retry: true } : {}),
									},
								)
								.catch(refused));
						if (!resumed)
							throw new ORPCError("CONFLICT", {
								message: "A follow-up is already running.",
							});
						await this.references.cite(thread.id, input);
						await consumeAfterSend(
							this.drafts,
							input.draftScope,
							input.draftRev,
						);
						await this.threadRunsService.personSpoke(input.id);
						const goes = again ?? messageId;
						return (await this.dispatchService.waitsBehind(input.id, goes))
							? { state: "queued" as const, messageId: goes }
							: {
									state: "resumed" as const,
									...(again ? { messageId: again } : {}),
								};
					};
					if (TERMINAL_STATUSES.has(thread.status)) return followUp(thread);
					if (input.retry)
						throw new ORPCError("CONFLICT", {
							message: "It is already running again.",
						});
					// Only a message with quotes or references passes one on.
					const withContext: [JobMessageContext?, { keepWork: true }?] =
						input.keepWork
							? [messageContext ?? undefined, { keepWork: true }]
							: messageContext
								? [messageContext]
								: [];
					// The kind rides with every send, retries included: the turn that receives it checks it.
					const send = () =>
						this.dispatchService
							.sendMessage(
								input.id,
								fromPerson(input.text),
								input.mode,
								attachments,
								messageId,
								...withContext,
							)
							.catch((e: unknown) => {
								if (e instanceof FollowUpRefused)
									throw new ORPCError("CONFLICT", { message: e.message });
								throw e;
							});
					let state = await send();
					for (let attempt = 0; state === null && attempt < 2; attempt++) {
						await clock.sleep(CANCEL_PUBLISH_RETRY_MS);
						state = await send();
					}
					if (state === null) {
						// It ended while the message was on its way, as right after Stop: nothing took it, so it carries on.
						const ended = await this.threadRunsService.findById(input.id);
						if (ended && TERMINAL_STATUSES.has(ended.status))
							return followUp(ended);
						// A pending run has no holder until the dispatcher claims it.
						if (thread.status === "pending") {
							throw new ORPCError("CONFLICT", {
								message: "The run has not started yet; try again shortly.",
							});
						}
						throw refuse();
					}
					await this.references.cite(thread.id, input);
					await consumeAfterSend(this.drafts, input.draftScope, input.draftRev);
					await this.threadRunsService.personSpoke(input.id);
					return state === "queued" ? { state, messageId } : { state };
				}),
			),

			// PATCH /threads/:id/status - Update status (Worker)
			updateStatus: implement(threadRunsContract.updateStatus).handler(
				async ({ input, context }) => {
					requireOwner(context.request);
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					const updated = await this.threadRunsService.updateStatusInternal(
						input.id,
						input.status,
						undefined,
						input.error,
						input.harnessThreadId,
					);
					return this.serializeThread(updated || thread);
				},
			),

			// GET /threads/:id/blob - A file the run read, at its recorded commit
			getBlob: implement(threadRunsContract.getBlob).handler(
				async ({ input }) => {
					const thread = await this.threadRunsService.findById(input.id);
					if (!thread) {
						throw new ORPCError("NOT_FOUND", {
							message: `Thread ${input.id} not found`,
						});
					}
					try {
						return await readEvidenceBlob(
							this.parseWorkspace(thread.workspace),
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
			getTree: implement(threadRunsContract.getTree).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readRunTree(ws, input.sha, input.prefix, {
							recursive: input.recursive === "true",
						}),
					),
			),

			// GET /threads/:id/diff - A commit pair recorded at run start (#973)
			getDiff: implement(threadRunsContract.getDiff).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readRunDiff(ws, input.pair, input.path),
					),
			),

			// GET /threads/:id/changes - The live workspace against its start (#1020)
			getChanges: implement(threadRunsContract.getChanges).handler(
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

			// GET /threads/:id/changes/bases - What the changes can be measured from
			getChangesBases: implement(threadRunsContract.getChangesBases).handler(
				async ({ input }) =>
					this.runView(input.id, async (ws) => {
						const { root, repo } = await this.changesRepo(ws, input.repo);
						return changesBases(
							root,
							repo,
							baseEnv(),
							input.query ?? "",
							CHANGES_BASES_SHOWN,
						);
					}),
			),

			// PUT /threads/:id/changes/base - Measure the changes from another branch
			setChangesBase: implement(threadRunsContract.setChangesBase).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const { branch } = input;
					await this.runView(input.id, async (ws) => {
						const { root, repo } = await this.changesRepo(ws, input.repo);
						if (branch && !(await canMeasureFrom(root, branch, baseEnv())))
							throw new ORPCError("BAD_REQUEST", {
								message: `There is no branch ${branch} here that this thread shares a commit with.`,
							});
						await this.threadRunsService.setChangesBase(
							input.id,
							repo.name,
							branch,
						);
					});
					return { branch };
				},
			),

			// GET /threads/:id/changes/patch - One file's patch of a scoped diff (#1101)
			getChangesPatch: implement(threadRunsContract.getChangesPatch).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) => readChangesPatch(ws, input.id, input)),
			),

			// GET /threads/:id/changes/file - One file at a commit of the diff (#1101)
			getChangesFile: implement(threadRunsContract.getChangesFile).handler(
				async ({ input }) =>
					this.runView(input.id, (ws) =>
						readChangesFile(ws, input.id, input.repo, input.commit, input.path),
					),
			),

			// POST /threads/:id/changes/revert - Revert in the thread's own worktree (#1101)
			revertChanges: implement(threadRunsContract.revertChanges).handler(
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
		};
	}

	private parseUsage(raw: Thread["usage"]) {
		const parsed = RunUsageSchema.safeParse(safeParseJsonObject(raw));
		return parsed.success ? parsed.data : null;
	}

	/** A read of the run's recorded commits; a request outside them is a 400. */
	/** Whether this device may change the thread's files, and whether a turn runs. */
	private scopeContext(
		runId: string,
		row: Thread,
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
		read: (ws: RunWorkspace | null, row: Thread) => Promise<T>,
	): Promise<T> {
		const thread = await this.threadRunsService.findById(id);
		if (!thread)
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		try {
			return await read(this.parseWorkspace(thread.workspace), thread);
		} catch (error) {
			if (error instanceof EvidenceRequestRefused)
				throw new ORPCError("BAD_REQUEST", { message: error.message });
			throw error;
		}
	}

	/** The checkout of the repository a page calls `name`, found the way the changes are read. */
	private async changesRepo(ws: RunWorkspace | null, name: string) {
		const i = shownWorkspace(ws)?.repos.findIndex((r) => r.name === name) ?? -1;
		const repo = ws?.layout === "folder" ? undefined : ws?.repos[i];
		const root =
			ws && repo ? await recordedRoot(repo.dir, changesRoots(ws)) : null;
		if (!repo || !root)
			throw new ORPCError("NOT_FOUND", {
				message: "This thread's folder isn't here to compare.",
			});
		return { root, repo };
	}

	private parseWorkspace(raw: Thread["workspace"]) {
		const parsed = RunWorkspaceSchema.safeParse(safeParseJsonObject(raw));
		return parsed.success ? parsed.data : null;
	}

	/**
	 * Puts a stopped follow-up's standing back; false when the job was a first
	 * run. It is retried once and never falls back to cancelling the row: a
	 * row it cannot reach stays live for boot to settle (#804 OBJ-031).
	 */

	/** The model the message asks for; its agent's default by name where the open session would keep another. */
	private async askedModel(
		thread: Thread,
		input: RunChoice & { fresh?: boolean },
	): Promise<string | null | undefined> {
		const target = input.fresh ? null : namesDefaultModel(thread, input);
		if (!target) return input.model;
		const model = await this.harnessService.defaultModelOf(
			target.harness,
			target.agentInstance,
		);
		if (!model)
			throw new ORPCError("CONFLICT", {
				message: `${HARNESS_REGISTRY[target.harness].label} does not say which model is its default, so this thread would stay on ${thread.model}. Pick a model, or start fresh.`,
			});
		return model;
	}

	/** The cold-session prompt's choice, as the follow-up's trailing argument; none when it made none (#1024). */
	private async followUpSession(
		thread: Thread,
		input: { compact?: boolean; fresh?: boolean },
	): Promise<FollowUpSession> {
		if (input.fresh) return { fresh: true };
		if (!input.compact) return {};
		const command = compactCommandOf(registryFacts(thread.harness));
		if (!command)
			throw new ORPCError("CONFLICT", {
				message:
					"This agent has no compact command; send as is or start fresh.",
			});
		return { compact: { command } };
	}

	private async withSession(id: string) {
		const now = await this.threadRunsService.findById(id);
		if (!now)
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		return {
			...(await this.serializeThread(now)),
			rootRequestId: await this.stopNames(now),
			session: await this.sessions.sessionOf(now),
		};
	}

	/** A thread that has not started yet has no workspace: its first message makes one. */
	private async blockedReason(inv: Thread): Promise<string | null> {
		const reason = followUpBlockedReason(inv);
		if (!reason || inv.startedAt || inv.status !== "completed") return reason;
		// A status set over the API can leave any run looking like this; only the stored job tells them apart.
		return (await this.dispatchService.holdsThreadJob(inv.id)) ? null : reason;
	}

	/** Only a finished run can take a follow-up; a live one takes messages (#747). */
	private async resumeState(thread: Thread) {
		if (!TERMINAL_STATUSES.has(thread.status))
			return {
				resumable: false,
				resumeBlockedReason: null,
			};
		const reason = await this.blockedReason(thread);
		return {
			resumable: reason === null,
			resumeBlockedReason: reason,
		};
	}

	/** What the page's Stop sends back, so a late press never reaches the next message. */
	private async stopNames(thread: Thread): Promise<string | null> {
		return TERMINAL_STATUSES.has(thread.status)
			? null
			: this.dispatchService.rootNow(thread.id);
	}

	private async serializeThread(thread: Thread) {
		return {
			id: thread.id,
			scheduleId: thread.scheduleId ?? null,
			repositoryId: thread.repositoryId ?? null,
			subject: threadSubject(thread),
			status: thread.status as WorkflowStatus,
			agentMode: thread.agentMode ?? null,
			accessLevel: AccessLevelSchema.safeParse(thread.accessLevel).data ?? null,
			title: thread.title ?? null,
			startedAt: thread.startedAt?.toISOString() ?? null,
			completedAt: thread.completedAt?.toISOString() ?? null,
			summary: thread.summary ?? null,
			error: thread.error ?? null,
			harness: thread.harness ?? null,
			agentInstance: thread.agentInstance ?? null,
			model: thread.model ?? null,
			effort: thread.effort ?? null,
			fast: thread.fast ?? null,
			usage: this.parseUsage(thread.usage),
			stopRequestedAt: thread.stopRequestedAt?.toISOString() ?? null,
			awaitingApprovalAt: thread.awaitingApprovalAt?.toISOString() ?? null,
			triggerType: thread.triggerType ?? null,
			liveTurn: (thread.liveTurn as LiveTurn | null) ?? null,
			lastTurnOutcome: (thread.lastTurnOutcome as TurnOutcome | null) ?? null,
			endReason:
				thread.status === "failed"
					? (RunEndReasonSchema.safeParse(thread.endReason).data ?? null)
					: null,
			cut: turnCutOf(thread),
			acpSessionId: thread.acpSessionId ?? null,
			sessions: sessionsOf(thread),
			workspace: shownWorkspace(this.parseWorkspace(thread.workspace)),
			...(await this.resumeState(thread)),
			createdAt: thread.createdAt.toISOString(),
			updatedAt: thread.updatedAt.toISOString(),
		};
	}

	/** One thread's row with its session, as its page shows it. */
	private async getOne(id: string) {
		const thread = await this.threadRunsService.findById(id);
		if (!thread) {
			throw new ORPCError("NOT_FOUND", {
				message: `Thread ${id} not found`,
			});
		}
		const base = await this.serializeThreadWithRelations(thread);
		const agentMode = base.agentMode ?? null;
		return {
			...base,
			rootRequestId: await this.stopNames(thread),
			session: await this.sessions.sessionOf(thread),
			agentMode,
			agentModeName: this.harnessService.modeName(
				thread.harness ?? null,
				agentMode,
			),
		};
	}

	private async serializeThreadWithRelations(thread: ThreadWithRelations) {
		return this.serializeThread(thread);
	}
}
