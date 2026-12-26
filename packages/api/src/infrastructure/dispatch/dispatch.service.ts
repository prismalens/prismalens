// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
	BeforeApplicationShutdown,
	Inject,
	Injectable,
	Logger,
	OnModuleInit,
	Optional,
} from "@nestjs/common";
import { getConfig } from "@prismalens/config";
import {
	type AccessLevel,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	type ModelSource,
	resolveHarnessModel,
} from "@prismalens/config/harness";
import { INVESTIGATION_DEFAULTS } from "@prismalens/config/investigation";
import type {
	AskAnswer,
	CanonicalEvent,
	FollowUpKind,
	FollowUpRoute,
	InterruptCause,
	InvestigationJobData,
	JobAttachment,
	JobMessageContext,
	OperatorMessageMode,
	ReopenRefusalKind,
	RestartRecovery,
	RestartSummary,
	ResumeCause,
	RunChoice,
	ThreadLine,
	ThreadMessageChange,
	ThreadRun,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/contracts";
import {
	AccessLevelSchema,
	agentSignedOut,
	asksLeftOpen,
	type CustomModel,
	customModelsOf,
	DISPATCH_CONCURRENCY_DEFAULT,
	effectiveAccess,
	FOLLOW_UP_CUT,
	HelperPlaceSchema,
	InvestigationJobDataSchema,
	isWorkflowLive,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	MAX_WAITING_MESSAGES,
	type MessageEdit,
	type MessageOrigin,
	type MessageOriginKind,
	type MessagePart,
	parseEventRows,
	partsOf,
	questionTimeoutFrom,
	queuedLeftWaiting,
	type RunWorkspace,
	RunWorkspaceSchema,
	ScheduledRunSchema,
	SEND_REFUSALS,
	systemWritten,
} from "@prismalens/contracts";
import type { Investigation, Prisma, QueueItem } from "@prismalens/database";
import {
	type AskResult,
	classifyFailure,
	commandOf,
	type OutgoingMessage,
	reapLiveHarnesses,
	type SteerLine,
} from "@prismalens/engine";
import { missingInstance } from "../../core/harness/agent-instance.service.js";
import {
	AgentSetupService,
	type SetRun,
} from "../../core/harness/agent-setup.service.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { RepoSourceService } from "../../core/harness/repo-source.service.js";
import { ThreadNamerService } from "../../core/harness/thread-namer.service.js";
import { AdmissionService } from "../../core/lifecycle/admission.service.js";
import { RuntimeLifecycleService } from "../../core/lifecycle/runtime-lifecycle.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	TelemetryService,
	triggerFor,
} from "../../core/telemetry/telemetry.service.js";
import { GatewayService } from "../../modules/gateway/gateway.service.js";
import { CredentialsService } from "../../modules/integrations/crypto/credentials.service.js";
import {
	GitCredentialService,
	pickOf,
} from "../../modules/integrations/git-credential.service.js";
import { attachmentsDir } from "../../modules/investigations/attachments.service.js";
import type { InternalInvestigationResultDto } from "../../modules/investigations/dto/index.js";
import {
	type AgentSessions,
	agentSessionsOf,
	followUpRoute,
	handoffPreflight,
	rowKey,
	sessionKey,
} from "../../modules/investigations/follow-up-route.js";
import { forkSource } from "../../modules/investigations/fork-source.js";
import {
	InvestigationsService,
	isForeignKeyViolation,
} from "../../modules/investigations/investigations.service.js";
import {
	runScope,
	runScopeKey,
	sharesAdmission,
} from "../../modules/investigations/run-scope.js";
import { StreamRelayService } from "../../modules/investigations/stream-relay.service.js";
import { agentCommandsKey } from "../../modules/references/references.service.js";
import { shownFullName } from "../../modules/repositories/serialize-repository.js";
import {
	interruptedRunIds,
	RunWorkspacesService,
} from "../../modules/run-workspaces/run-workspaces.service.js";
import { endedNote } from "../../modules/threads/settled.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import {
	busyReason,
	CHECKOUT_BUSY,
	CheckoutUnreadable,
	checkoutRoot,
	releaseIfGone,
	releaseLease,
	sameCheckout,
} from "./checkout-lease.js";
import {
	Dispatcher,
	type DispatchLimits,
	type RunOutcome,
} from "./dispatcher.js";
import {
	EVENT_BUS,
	type EventBus,
	type MessageState,
	type RunAskRequest,
	type RunInterruptRequest,
	type RunMessageRequest,
	type RunQueueRequest,
	type RunSubagentRequest,
	runAgentTopic,
	runAskTopic,
	runCancelTopic,
	runInterruptTopic,
	runMessageTopic,
	runQueueTopic,
	runSubagentTopic,
	threadLineTopic,
} from "./event-bus.js";
import { FOLDER_BUSY, FOLDER_TX, folderBusy } from "./folder-lock.js";
import {
	appOf,
	batchOf,
	fromSystem,
	jobMessage,
	labelOf,
	type OpeningJob,
	openingOrigin,
	pressedByPerson,
	senderOf,
} from "./message-origin.js";

/** Settings → Agent → "Questions from agents wait for", in minutes (#1024). */
export const QUESTION_TIMEOUT_SETTING = "agents.questionTimeoutMinutes";

import * as clock from "../../core/clock.js";
import { readPreview } from "../../core/previews/preview-state.js";
import {
	handedView,
	lineView,
	unreadView,
	unsureView,
} from "../queue/line-view.js";
import {
	extrasOf,
	type ItemExtras,
	type ItemOpening,
	lineOf,
	midTurnFit,
	originOf,
	type PromptNote,
	runQueue,
} from "../queue/run-queue.js";
import {
	type EditRefusal,
	type ItemWords,
	KEPT_ASK,
	QUEUE_PREVIEW,
	ThreadQueue,
	UNDO_TAKE_BACK_MS,
} from "../queue/thread-queue.js";
import {
	type Containment,
	containPrevious,
	machineRestarted,
	receiptAt,
} from "./harness-receipt.js";
import { createInProcessRunner } from "./in-process-runner.js";
import {
	checkoutGoneReason,
	followUpNotDelivered,
	runDirFor,
	sweepRunWorkspaces,
} from "./investigation-run.js";
import {
	type ClaimedJob,
	FollowUpRefused,
	type JobDelegate,
	PrismaJobStore,
	SCHEDULED_KIND,
	STILL_FINISHING,
} from "./job-store.js";
import {
	APP_TURN_CUT,
	BOOT_LOOP_MS,
	CONTINUE_TEXT,
	NOT_RESUMED,
	notResumedReason,
	RESTART_ATTEMPT_CAP,
} from "./restart-recovery.js";
import type { RequestedSecrets, RunPorts } from "./run-ports.js";
import { sweepSecretFiles } from "./secret-files.js";
import {
	movedCheckout,
	recordedCheckouts,
	takeLeases,
	worktreePorts,
	worktreeRefusal,
} from "./thread-worktrees.js";

export type { InvestigationJobData };

/** What boot reads before it writes anything, to decide which cut-off runs resume (#981). */
interface BootContext {
	now: Date;
	/** When PrismaLens was last alive before this start. */
	stoppedAt: Date;
	bootLoop: boolean;
	enabled: boolean;
	activity: Map<string, Date>;
	/** The agent's own newest event, null when it left none. */
	agentSeen: Map<string, Date | null>;
	/** The run's agent from before the stop is proven gone. */
	contained: Map<string, boolean>;
	/** Workspaces the boot sweep must leave: resumed runs, and runs whose agent may live. */
	keep: Set<string>;
	resumed: string[];
	skipped: { id: string; reason: string }[];
}

const RESTART_SUMMARY_KEY = "runtime.lastRecovery";
/** How often a boot that could not check its recoveries tries again. */
const RECHECK_MS = 10_000;
/** A held recovery's runAt: no dispatch reaches it; a later boot's check re-arms it. */
const HELD_UNTIL = new Date("9999-01-01T00:00:00Z");
/** Events only the agent produces: the evidence a run was still working (#981 OBJ-006). */
const AGENT_KINDS = [
	"agent_step",
	"tool_result",
	"permission_ask",
	"branch_done",
] as const;

/** A follow-up the run's state rules out; the controller answers CONFLICT with it. */
export { FollowUpRefused };
/** A deleted thread takes nothing new while Undo can still bring it back. */
export const THREAD_DELETED = "This thread was deleted. Undo that first.";

/** How long a Send now that landed between two turns looks for the one to stop. */
const NEXT_TURN_MS = 2_000;
const NEXT_TURN_EVERY_MS = 50;

/** A second try sooner than this is a double click, not an answer to the refusal. */
const READ_MS = 1_000;

/** The thread's checkout is gone or moved (#1024): retrying never admits it, unlike a held lease. */
export class CheckoutGone extends FollowUpRefused {}

export const APP_GONE = "The app that asked for this was disconnected.";

/** The app that asked for the turn may not have it run any more: PrismaLens never continues it by itself. */
export class AppGone extends FollowUpRefused {}

export type FollowUpBefore = Pick<
	Investigation,
	"cutTurnId" | "cutCause" | "error" | "endedNote" | "updatedAt"
>;

/** How a follow-up treats the session (#1024): compact it first, or start fresh from a summary. */
export interface FollowUpSession {
	/** The person pressed Send for this very message: only that press may answer a refusal they just read. */
	pressed?: boolean;
	compact?: { command: string; instructions?: string; only?: boolean };
	fresh?: boolean;
	/** A wake's follow-up: admitting it consumes the pending wake in the same transaction, or nothing is admitted. */
	wakeId?: string;
	/** When the wake is taken; the wake's own clock, so its retries count in one time base. */
	wakeDoneAt?: Date;
	/** Queued messages the follow-up's text carries. */
	delivers?: string[];
	/** Tree messages the text carries: admitting takes each while still queued, or nothing is admitted. */
	claims?: string[];
	/** Why PrismaLens itself resumes the session; its divider says so (#1166). */
	cause?: ResumeCause;
	/** A rewind's edited message (#1193): never the saved session; a fork names its source. */
	rewind?: NonNullable<NonNullable<InvestigationJobData["resume"]>["rewind"]>;
	/** A provider-refused turn set aside (#1334 L3-03): as a rewind, without folding or files. */
	setAside?: NonNullable<
		NonNullable<InvestigationJobData["resume"]>["setAside"]
	>;
	/** With `setAside`: the cut turn whose `turn_set_aside` marker commits with the admission. */
	setAsideTurn?: string;
	/**
	 * Runs as the last step of the admission's transaction, with the level the turn gets and what
	 * the admission clears from the row; a throw admits nothing.
	 */
	admit?: (
		tx: Prisma.TransactionClient,
		level: AccessLevel | undefined,
		before: FollowUpBefore,
	) => Promise<void>;
	/** The queued message the text sends again. */
	again?: string;
	/** The id the sender gave a new message. */
	messageId?: string;
	/** The person pressed Retry on a failed turn: it goes first, and that failure's hold ends. */
	retry?: boolean;
	/** The run opens with the thread's next waiting message, picked right before the agent is called. */
	fromQueue?: string;
	/** Deleted worktrees the person chose to make again. */
	recreate?: NonNullable<InvestigationJobData["resume"]>["recreate"];
}

/** A wake's admission found it already consumed; its transaction rolls back. */
class WakeTaken extends Error {}

/** Told when a run's job settles, with how it ended (#1024). */
export type RunSettledListener = (
	investigationId: string,
	outcome: { outcome: "succeeded" | "failed" | "cancelled"; error?: string },
) => void | Promise<void>;

/** Priority ordering for the claim. Lower claims first. NOT a fairness key. */
const PRIORITY_ORDER: Record<string, number> = {
	critical: 1,
	high: 2,
	normal: 3,
	low: 4,
};

function jobInput(data: InvestigationJobData) {
	return {
		investigationId: data.threadId,
		payload: JSON.stringify(data),
		priority: PRIORITY_ORDER[data.priority ?? "normal"] ?? 3,
	};
}

/** The reason recorded on every job a restart abandoned mid-flight. */
const RESTART_REASON = "API restarted while the run was in flight";
const UNQUEUED_REASON = "PrismaLens restarted before the run was queued";

/** The job payload's follow-up, or undefined for a first run or a payload that does not parse. */
function jobResume(payload: string): InvestigationJobData["resume"] {
	try {
		return InvestigationJobDataSchema.parse(JSON.parse(payload)).resume;
	} catch {
		return undefined;
	}
}

/** The engine's words for an agent process that died (acp-client, `thread-stops-values.ts`). */
const AGENT_EXIT = /^harness exited early/;

/**
 * What the dock says of a turn whose agent would not reopen its stored session, and the
 * cause the cut records; null for a refusal that leaves no cut (#1334 L3-04).
 */
export function reopenRefusalCut(
	kind: ReopenRefusalKind,
	agent: string,
	said: string,
): { cause: InterruptCause; text: string } | null {
	switch (kind) {
		case "auth":
			return {
				cause: "sign_in",
				text: `${agent} needs you to sign in again before it can reopen this thread's conversation.`,
			};
		case "timeout":
			return {
				cause: "reopen",
				text: `${agent} did not answer within ${Math.round(INVESTIGATION_DEFAULTS.harnessInitTimeoutMs / 1000)}s when asked to reopen this thread's conversation. Resume tries again.`,
			};
		case "unclassified":
			return {
				cause: "reopen",
				text: `${agent} could not reopen this thread's conversation ("${said.slice(0, 200).replace(/[\s.!?]+$/, "")}"). Resume tries again.`,
			};
		default:
			// A missing session already continued fresh; a provider stop and an exit have their own paths.
			return null;
	}
}
const NO_CUT = "Only an interrupted turn can be resumed.";
const SKIP_NOTE =
	"Your previous request failed at the model provider and was set aside; it is not part of this conversation. Reply in one line that you are ready.";
const SKIP_FIRST_PROMPT =
	"Nothing came before this message to carry on with. Resume sends it again.";
const SKIP_NOT_PROVIDER =
	"Only a turn the provider refused can be resumed without it.";
const STALE_CUT =
	"That turn is no longer the one to resume. Reload the thread.";
const RESUMING_CUT = "This turn is already resuming.";

/** The turn a job's payload runs; a payload from before turn ids gets one fixed per run (#1334 L3). */
export function turnIdOf(payload: string, id: string): string {
	try {
		const turn = (JSON.parse(payload) as { turn?: { id?: unknown } }).turn;
		if (typeof turn?.id === "string") return turn.id;
	} catch {
		// An unreadable payload is a legacy one.
	}
	return `legacy-${id}`;
}

/** The cut turn a continuation's job came from, else its own turn. */
function fromTurnOf(payload: string): string | null {
	try {
		const turn = (
			JSON.parse(payload) as { turn?: { id?: unknown; from?: unknown } }
		).turn;
		if (typeof turn?.from === "string") return turn.from;
		if (typeof turn?.id === "string") return turn.id;
	} catch {}
	return null;
}

/** An unlinked check's frozen subject from its stored snapshot, for its follow-up job (#979). */
function serviceCheckOf(
	snapshot: string | null,
): Pick<InvestigationJobData, "scheduled"> {
	try {
		const scheduled = ScheduledRunSchema.safeParse(
			JSON.parse(snapshot ?? "null"),
		);
		return scheduled.success ? { scheduled: scheduled.data } : {};
	} catch {
		return {};
	}
}

/**
 * The model a run asks for and where it came from. A harness that cannot take
 * a model never gets here with one set: the selection refused it first
 * (`refuseModel`, #639 rec 4), and it never claims a `modelSource`.
 */
/** PrismaLens started the run on its own (a schedule); a person's is `manual` or none. */
function startedByPrismaLens(triggerType: string | null): boolean {
	return !!triggerType && triggerType !== "manual";
}

function agentLabel(harness: string | null): string {
	const id = HARNESS_IDS.find((h) => h === harness);
	return id ? HARNESS_REGISTRY[id].label : "The agent";
}

type Resumed = NonNullable<InvestigationJobData["resume"]>;

/** A thread's standing from before the turn that is taken back. */
const restedAs = ({ restore }: Resumed) => ({
	status: restore.status,
	completedAt: restore.completedAt ? new Date(restore.completedAt) : null,
	liveTurn: null,
	stopRequestedAt: null,
});

/** A continuation that never ran: the turn stays cut, so Resume is still offered for it (#1334 L3-01). */
const refusedRecovery = (
	id: string,
	resume: Resumed,
	reason: string,
	payload: string,
) => {
	const failed = resume.restore.status === "failed";
	return {
		...restedAs(resume),
		error: failed ? `${NOT_RESUMED}${reason}` : resume.restore.error,
		lastTurnOutcome: "error",
		...(failed ? { endReason: "interrupted" } : {}),
		cutTurnId: turnIdOf(payload, id),
		cutCause: resume.restart?.cause ?? "restart",
	};
};

/** The app whose turn a stored job is, or null. */
function jobApp(payload: string): string | null {
	const data = InvestigationJobDataSchema.safeParse(safeJson(payload));
	return data.success ? appOf(data.data) : null;
}

function safeJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/**
 * The interrupted job again, as a follow-up of the same turn: its pins (agent,
 * model, level, `unattended`) are the job's own, never a person's (#981, #818).
 */
export function recoveryPayload(
	original: InvestigationJobData,
	plan: {
		route: FollowUpRoute;
		harness: HarnessId;
		agentInstance?: string | null;
	},
	restart: RestartRecovery,
	ownSession = false,
): InvestigationJobData {
	const { resume: prev, ...rest } = original;
	// The question is asked again in the agent's own words (#1334 L3-03).
	const question = prev ? prev.text : original.chat?.text;
	const said: OutgoingMessage =
		question === undefined
			? fromSystem(CONTINUE_TEXT)
			: prev
				? jobMessage(prev)
				: { text: question, origin: openingOrigin(original) };
	// The note quotes the message, so an inline file's place in it no longer holds.
	const unplaced = (files: JobAttachment[]) =>
		files.map(({ at: _at, ...f }) => f);
	return {
		...rest,
		resume: {
			text: said.text,
			...senderOf(said),
			mode: "queue",
			restore: prev?.restore ?? {
				status: "failed",
				completedAt: null,
				error: RESTART_REASON,
			},
			to: {
				...(prev?.to ?? {}),
				harness: plan.harness,
				agentInstance: plan.agentInstance ?? undefined,
			},
			// A replayed rewind or fresh start must not resume the saved session it abandoned (#1193);
			// once the job opened its own session, that session is the one to load.
			...(plan.route === "handoff" ||
			(!ownSession && (prev?.handoff || (prev?.rewind && !prev.rewind.fork)))
				? { handoff: true }
				: {}),
			...(prev?.rewind && !ownSession ? { rewind: prev.rewind } : {}),
			...(prev?.setAside && !ownSession ? { setAside: prev.setAside } : {}),
			// The previous text keeps its identity, so its receipt names the wake it carried (#1179 D6).
			// A first message has its attachments and context on `chat`, not `resume`.
			...(!prev && original.chat
				? {
						...(original.chat.attachments?.length
							? { attachments: unplaced(original.chat.attachments) }
							: {}),
						...(original.chat.context
							? { context: original.chat.context }
							: {}),
					}
				: {}),
			...(question !== undefined && prev
				? {
						// The message whole: a fresh session has only this payload to read it from.
						...(prev.attachments?.length
							? { attachments: unplaced(prev.attachments) }
							: {}),
						...(prev.context ? { context: prev.context } : {}),
						...(prev.wakeId ? { wakeId: prev.wakeId } : {}),
						...(prev.messageId ? { messageId: prev.messageId } : {}),
						...(prev.delivers?.length ? { delivers: prev.delivers } : {}),
					}
				: {}),
			restart,
		},
	};
}

/**
 * A job that went on to messages of the queue, as a job for `next`: the one whose turn was cut, or
 * the queue's next one once that turn had ended. Its pins stay, and its continuations count anew.
 */
export function jobFrom(
	job: InvestigationJobData,
	next: { cut: SteerLine } | { overAt: Date; origin: MessageOrigin },
): InvestigationJobData {
	const {
		fromQueue: _q,
		opensWith: _o,
		again: _a,
		resume: prev,
		...rest
	} = job;
	const kept = {
		mode: "queue" as const,
		...(prev?.to ? { to: prev.to } : {}),
		...(prev?.handoff ? { handoff: true } : {}),
		...(prev?.rewind ? { rewind: prev.rewind } : {}),
		...(prev?.setAside ? { setAside: prev.setAside } : {}),
		...(prev?.afterRestart ? { afterRestart: true } : {}),
	};
	if ("overAt" in next)
		return {
			...rest,
			fromQueue: true,
			resume: {
				...kept,
				text: "",
				origin: next.origin,
				// The turn before the cut stands as it ended.
				restore: {
					status: "completed",
					completedAt: next.overAt.toISOString(),
					error: null,
				},
			},
		};
	const { cut } = next;
	return {
		...rest,
		resume: {
			...kept,
			text: cut.text,
			...senderOf(cut),
			...(cut.id ? { messageId: cut.id } : {}),
			...(cut.attachments?.length ? { attachments: cut.attachments } : {}),
			...(cut.context ? { context: cut.context } : {}),
			restore: prev?.restore ?? {
				status: "failed",
				completedAt: null,
				error: RESTART_REASON,
			},
		},
	};
}

/** Whose message can start a run itself. */
const STARTERS: readonly MessageOriginKind[] = ["person", "thread", "child"];

/** A message someone sends now that starts the run itself: no resume, no job of PrismaLens's own. */
const startsRun = (said: OutgoingMessage, s: FollowUpSession): boolean =>
	STARTERS.includes(said.origin.kind) &&
	!s.fromQueue &&
	!s.again &&
	!s.wakeId &&
	!s.cause &&
	!s.recreate &&
	!s.setAside &&
	!s.admit &&
	!s.compact?.only;

/** What goes with a message's text, as the queue stores it. */
const withMessage = (
	said: OutgoingMessage,
	{
		attachments,
		context,
	}: { attachments: JobAttachment[]; context?: JobMessageContext },
): ItemExtras => ({
	...(attachments.length
		? { attachments: attachments.map(({ path: _p, ...file }) => file) }
		: {}),
	...(context?.quotes?.length ? { quotes: context.quotes } : {}),
	...(context?.references?.length ? { references: context.references } : {}),
	...(context?.addendum ? { addendum: context.addendum } : {}),
	...(said.parts?.length ? { parts: said.parts } : {}),
	...(said.asSent ? { asSent: true } : {}),
});

export function resolveHarnessRunModel(
	harnessId: HarnessId,
	operatorModel: string | undefined,
	agentEnv: Record<string, string> = {},
): { model?: string; modelSource?: ModelSource } {
	if (HARNESS_REGISTRY[harnessId].modelVia === "unsupported") return {};
	const resolved = resolveHarnessModel(harnessId, operatorModel, {
		...process.env,
		...agentEnv,
	});
	return {
		...(resolved.model ? { model: resolved.model } : {}),
		modelSource: resolved.source,
	};
}

/** The run's model is one the operator added in Settings, Agent (#673 w57). */
export function isCustomModel(
	model: { model?: string; modelSource?: ModelSource },
	custom: readonly (string | CustomModel)[] | undefined,
): boolean {
	return (
		model.modelSource === "operator" &&
		!!model.model &&
		customModelsOf(custom).some((m) => m.id === model.model)
	);
}

const LEASE_RETRY_MS = 60_000;

/** What let a thread's line go on. */
interface LineCause {
	person?: boolean;
	typed?: boolean;
	resumed?: boolean;
	failed?: boolean;
	/** They pressed Retry on a failed run, so the hold that failure put on the line ends. */
	retry?: boolean;
}

const madeBy = (origin: MessageOrigin, mode: OperatorMessageMode): LineCause =>
	origin.kind !== "person"
		? {}
		: mode === "now"
			? { person: true }
			: { typed: true };

/** A provider's limit cut the last run and PrismaLens takes it up again by itself. */
export const limitResumes = async (
	tx: Prisma.TransactionClient,
	id: string,
): Promise<boolean> =>
	!!(await tx.threadWake.count({
		where: {
			investigationId: id,
			kind: "limit",
			state: "pending",
			investigation: { status: "failed" },
		},
	}));

type PromptNoteSource = (id: string) => Promise<PromptNote | null>;

type ThreadMessageListener = (
	item: QueueItem,
	change: ThreadMessageChange,
) => Promise<void>;

/** `turn`: the one that runs, or earlier messages. `cut_in`: a turn another agent's Send now started. */
export type LineWait = "paused" | "question" | "next_step" | "cut_in" | "turn";

@Injectable()
export class DispatchService
	implements OnModuleInit, BeforeApplicationShutdown
{
	private readonly logger = new Logger(DispatchService.name);
	private readonly store: PrismaJobStore;
	private readonly dispatcher: Dispatcher;
	private readonly turnListeners: ((threadId: string) => void)[] = [];
	private recheckTimer: ReturnType<typeof setInterval> | undefined;
	private leaseRetry?: ReturnType<typeof setTimeout>;
	/** Lines another module adds to a thread's next follow-up prompt, such as its started threads' status. */
	private readonly messageListeners: ThreadMessageListener[] = [];
	private readonly promptNotes: {
		note: PromptNoteSource;
		everyTurn: boolean;
	}[] = [];

	/** Recomposes a message's quote and reference text; set by the module that owns references. */
	composeContext?: (
		input: Pick<JobMessageContext, "quotes" | "references">,
		threadId: string,
	) => Promise<JobMessageContext | undefined>;

	/** Hears of each change the user made to another thread's waiting message. */
	onThreadMessageChanged(listener: ThreadMessageListener): void {
		this.messageListeners.push(listener);
	}

	private async tellThreads(
		messageId: string,
		change: ThreadMessageChange,
	): Promise<void> {
		const item = await this.queue?.item(messageId);
		if (item?.senderKind !== "thread" && item?.senderKind !== "child") return;
		for (const tell of this.messageListeners)
			await tell(item, change).catch((e) =>
				this.logger.warn(`Telling ${item.senderId} of a change failed: ${e}`),
			);
	}

	/**
	 * Adds a line source for every follow-up prompt; it answers null when it has nothing new.
	 * `everyTurn`: also for each queued message a running agent gets.
	 */
	addPromptNote(
		note: PromptNoteSource,
		{ everyTurn = false }: { everyTurn?: boolean } = {},
	): void {
		this.promptNotes.push({ note, everyTurn });
	}

	private async notesFor(id: string, inRun = false): Promise<PromptNote[]> {
		const notes: PromptNote[] = [];
		for (const { note, everyTurn } of this.promptNotes) {
			if (inRun && !everyTurn) continue;
			const said = await note(id).catch(() => null);
			if (said) notes.push(said);
		}
		return notes;
	}

	constructor(
		@Inject(EVENT_BUS) private readonly bus: EventBus,
		private readonly streamRelay: StreamRelayService,
		private readonly investigationsService: InvestigationsService,
		private readonly harnessService: HarnessService,
		private readonly repoSource: RepoSourceService,
		private readonly prisma: PrismaService,
		private readonly gitCredentials: GitCredentialService,
		private readonly telemetry: TelemetryService,
		@Optional() private readonly gateway?: GatewayService,
		@Optional() private readonly runWorkspaces?: RunWorkspacesService,
		@Optional() private readonly lifecycle?: RuntimeLifecycleService,
		@Optional() admission?: AdmissionService,
		@Optional() private readonly credentials?: CredentialsService,
		@Optional() private readonly threadNamer?: ThreadNamerService,
		@Optional() private readonly agentSetup?: AgentSetupService,
		@Optional() private readonly queue?: ThreadQueue,
	) {
		// The store takes the delegate structurally (narrowed to the calls it
		// makes), so it stays testable without a database. `PrismaService` forwards
		// each model explicitly — `job` must be one of them or this is undefined at
		// runtime while typechecking clean.
		this.store = new PrismaJobStore(this.prisma.job as unknown as JobDelegate);

		if (this.queue) {
			const line = this.queue;
			this.investigationsService.lineGoesOn = async (tx, id) =>
				(await line.next(tx, id, { running: false })) !== null;
		}
		const ports: RunPorts = {
			...(this.queue
				? {
						queue: (run) =>
							runQueue(this.queue as ThreadQueue, {
								...run,
								compose: async (input, threadId) =>
									this.composeContext?.(input, threadId),
								onLine: (changed) =>
									this.bus.subscribe(threadLineTopic(run.threadId), changed)
										.unsubscribe,
								// A slash command only runs as its exact text.
								notes: async (item) =>
									commandOf({ text: item.text, origin: originOf(item) })
										? []
										: this.notesFor(run.threadId, true),
							}),
					}
				: {}),
			releaseLease: (id) => releaseLease(this.prisma, id),
			findInvestigation: async (id) => {
				const investigation = await this.investigationsService.findById(id);
				return investigation
					? {
							id: investigation.id,
							status: investigation.status,
							harness: investigation.harness ?? null,
							agentInstance: investigation.agentInstance ?? null,
							model: investigation.model ?? null,
							effort: investigation.effort ?? null,
							fast: investigation.fast ?? null,
							acpSessionId: investigation.acpSessionId ?? null,
							workspace: investigation.workspace ?? null,
							kind: investigation.kind,
							stopRequestedAt: investigation.stopRequestedAt ?? null,
							usage: investigation.usage ?? null,
							agentSessions: investigation.agentSessions ?? null,
							accessLevel: investigation.accessLevel ?? null,
						}
					: null;
			},
			events: (id) => this.investigationsService.allEvents(id),
			recordModel: async (id, model) => {
				await this.prisma.investigation.updateMany({
					where: { id },
					data: { model },
				});
			},
			recordHandoff: (id, to) =>
				this.editSessions(id, (sessions) => {
					// A new session's seed counts only once it is answered (#1168).
					sessions[sessionKey(to.harness, to.agentInstance)] = {
						harness: to.harness,
						acpSessionId: to.acpSessionId,
						seenSeq: null,
						receipts: 0,
						checkpoint: null,
						model: to.model,
						effort: to.effort,
						fast: to.fast ?? null,
					};
					return {
						harness: to.harness,
						agentInstance: to.agentInstance ?? null,
						model: to.model,
						effort: to.effort,
						fast: to.fast ?? null,
						acpSessionId: to.acpSessionId,
						usage: null,
					};
				}),
			recordReturn: (id, harness, instance) =>
				this.editSessions(id, (sessions) => {
					const own = sessions[sessionKey(harness, instance)];
					return own
						? {
								harness,
								agentInstance: instance ?? null,
								model: own.model,
								effort: own.effort,
								fast: own.fast ?? null,
								acpSessionId: own.acpSessionId,
								usage: null,
							}
						: null;
				}),
			recordAccepted: (id, harness, accepted, instance) =>
				this.editSessions(id, (sessions, row) => {
					const key = sessionKey(harness, instance);
					if (rowKey(row) !== key) return null;
					const own = sessions[key];
					if (own && own.acpSessionId === row.acpSessionId)
						sessions[key] = { ...own, ...accepted };
					return { ...accepted };
				}),
			recordSeen: (id, seen) =>
				this.editSessions(id, (sessions, row) => {
					const key = sessionKey(seen.harness, seen.agentInstance);
					const current =
						rowKey(row) === key && row.acpSessionId === seen.sessionId;
					const own =
						sessions[key] ??
						(current
							? {
									harness: seen.harness,
									acpSessionId: seen.sessionId,
									seenSeq: null,
									receipts: 0,
									checkpoint: null,
									model: row.model,
									effort: row.effort,
									fast: row.fast,
								}
							: null);
					// A session the agent has since left keeps no cursor of the new one.
					if (own?.acpSessionId !== seen.sessionId) return null;
					sessions[key] = {
						...own,
						seenSeq: Math.max(own.seenSeq ?? seen.seq, seen.seq),
						receipts: own.receipts + 1,
						checkpoint: seen.checkpoint,
						...(current
							? { model: row.model, effort: row.effort, fast: row.fast }
							: {}),
					};
					return {};
				}),
			recordNoReturn: (id, harness, instance) =>
				this.editSessions(id, (sessions) => {
					const key = sessionKey(harness, instance);
					const own = sessions[key];
					if (!own) return null;
					sessions[key] = { ...own, noReturn: true };
					return {};
				}),
			updateStatus: async (id, dto) => {
				const written = await this.investigationsService.updateStatusInternal(
					id,
					dto.status,
					dto.startedAt,
					dto.error,
					dto.harnessThreadId,
					{
						harness: dto.harness,
						agentInstance: dto.agentInstance,
						model: dto.model,
						effort: dto.effort,
						fast: dto.fast,
						acpSessionId: dto.acpSessionId,
						workspace: dto.workspace,
						agentMode: dto.agentMode,
						accessLevel: dto.accessLevel,
						lastTurnOutcome: dto.lastTurnOutcome,
						endReason: dto.endReason,
					},
				);
				// A refused write delivers nothing and counts nothing (#673 w59).
				if (!written) return false;
				await this.reportStatus(id, dto.status);
				return true;
			},
			initLiveTurn: (id, turn) =>
				this.investigationsService.initLiveTurn(id, turn),
			settleFollowUp: (id, end, opts) =>
				this.investigationsService.settleFollowUp(id, end, opts),
			followUpStatus: async (id, state) => {
				await this.prisma.investigation.update({
					where: { id },
					data: {
						status: state.status,
						...(state.completedAt !== undefined
							? { completedAt: state.completedAt }
							: {}),
						...(state.error !== undefined ? { error: state.error } : {}),
						...(state.workspace !== undefined
							? { workspace: state.workspace }
							: {}),
						...(state.startedAt ? { startedAt: state.startedAt } : {}),
					},
				});
			},
			recordSession: async (id, acpSessionId) => {
				await this.prisma.investigation.update({
					where: { id },
					data: { acpSessionId },
				});
			},
			recordUsage: async (id, usage) => {
				await this.prisma.investigation.updateMany({
					where: { id },
					data: { usage: JSON.stringify(usage), lastActivityAt: clock.date() },
				});
			},
			markAwaitingApproval: async (id, since) => {
				await this.prisma.investigation.updateMany({
					where: { id },
					data: { awaitingApprovalAt: since },
				});
			},
			recordAgentCommands: async (id, harness, commands) => {
				const value = JSON.stringify(commands);
				await this.prisma.investigation.updateMany({
					where: { id },
					data: { agentCommands: value },
				});
				// New thread offers this list before a session exists, marked "from the last run".
				await this.prisma.setting.upsert({
					where: { key: agentCommandsKey(harness) },
					create: {
						key: agentCommandsKey(harness),
						value,
						type: "json",
						category: "ai",
					},
					update: { value },
				});
			},
			...(this.agentSetup
				? {
						sharedSet: (harness: HarnessId, cwd: string, run: SetRun) =>
							this.agentSetup?.forRun(harness, cwd, run) ??
							Promise.resolve(null),
					}
				: {}),
			requestedSecrets: async (runId) => {
				const rows = await this.prisma.secretRequested.findMany({
					where: { investigationId: runId, valueEnc: { not: null } },
					orderBy: { answeredAt: "asc" },
				});
				const out: RequestedSecrets = { redactions: [], deliveries: {} };
				for (const row of rows) {
					if (!row.valueEnc || !this.credentials) continue;
					const value = this.credentials.decryptFromBase64<string>(
						row.valueEnc,
					);
					out.redactions.push(value);
					if (row.consumedAt) continue;
					if (row.fileDelivery) {
						const claimed = await this.prisma.secretRequested.updateMany({
							where: { id: row.id, consumedAt: null },
							data: { consumedAt: clock.date() },
						});
						if (!claimed.count) continue;
					}
					out.deliveries[row.name] = row.fileDelivery
						? { requestId: row.requestId, value }
						: value;
				}
				return out;
			},
			questionTimeoutMs: async () => {
				const row = await this.prisma.setting.findUnique({
					where: { key: QUESTION_TIMEOUT_SETTING },
				});
				return questionTimeoutFrom(row?.value);
			},
			newerRun: async (id) => {
				const self = await this.prisma.investigation.findUnique({
					where: { id },
					select: {
						id: true,
						scheduleId: true,
						createdAt: true,
					},
				});
				if (!self) return null;
				const newer = await this.prisma.investigation.findFirst({
					where: {
						...runScope(self),
						createdAt: { gt: self.createdAt },
						workspace: { not: null },
					},
					orderBy: { createdAt: "desc" },
					select: { createdAt: true, workspace: true },
				});
				const ws = newer?.workspace
					? RunWorkspaceSchema.safeParse(JSON.parse(newer.workspace))
					: null;
				if (!newer || !ws?.success || ws.data.repos.length === 0) return null;
				const number = await this.prisma.investigation.count({
					where: {
						...runScope(self),
						createdAt: { lte: newer.createdAt },
					},
				});
				return {
					number,
					heads: ws.data.repos.map((r) => ({ name: r.name, head: r.head })),
				};
			},
			lastEventSeq: (id) => this.investigationsService.lastEventSeq(id),
			signed: (id, event) => this.investigationsService.signed(id, event),
			appendEvents: async (id, events) => {
				await this.investigationsService.appendEvents(id, events);
			},
			clearEvents: async (id) => {
				await this.investigationsService.clearEvents(id);
			},
			recordLostEvents: (id, count) =>
				this.investigationsService.recordLostEvents(id, count),
			recordTurnInput: (id, input) =>
				this.investigationsService.recordTurnInput(id, input),
			writeResult: async (id, dto: InternalInvestigationResultDto) => {
				const written =
					await this.investigationsService.writeResultWithRelations(id, dto);
				if (!written) return false;
				await this.reportStatus(id, dto.status);
				return true;
			},
			resolveHarness: (requested) => this.resolveHarness(requested),
			startedOn: (id, harness) =>
				this.bus.publish<string>(runAgentTopic(id), harness),
			agentRuntime: (...args) => this.harnessService.runtimeFor(...args),
			nameThread: (id, harness, first) => {
				void this.threadNamer?.nameOnce(id, harness, first);
			},
			snapshotWith: async (ref, dest, signal, at, runId, onOutput) => {
				signal?.throwIfAborted();
				const row =
					ref.sourceKind === "url"
						? await this.prisma.repository.findFirst({
								where: { url: ref.url },
								select: { metadata: true },
							})
						: null;
				const { result: snap, credential } =
					await this.gitCredentials.withAccess(
						{
							sourceKind: ref.sourceKind,
							url: ref.url,
							connectionId: ref.connectionId,
							pick: pickOf(row?.metadata),
						},
						(cred) =>
							this.repoSource.snapshot(
								{
									kind: ref.sourceKind,
									source: ref.url,
									defaultBranch: ref.defaultBranch,
									...(ref.branch ? { branch: ref.branch } : {}),
									credential: cred,
								},
								dest,
								signal,
								at,
								runId,
								onOutput,
							),
						signal,
					);
				const { problem: _problem, ...run } = credential;
				return { snap, credential: run };
			},
			...(this.gateway ? { gateway: this.gateway } : {}),
			...worktreePorts(this.prisma),
		};

		this.dispatcher = new Dispatcher(
			this.store,
			this.bus,
			createInProcessRunner(ports),
			{
				concurrency:
					getConfig().PRISMALENS_DISPATCH_CONCURRENCY ??
					DISPATCH_CONCURRENCY_DEFAULT,
				limits: () => this.dispatchLimits(),
				mayStart: (job) => this.appMayStart(job),
				// A claim still races the stream controller's own subscribe, so
				// attaching the relay here (before the run's first event) stays
				// correct even though there is no reclaim any more to re-attach for.
				onClaim: (job) => this.streamRelay.attach(job.investigationId),
				// A claimed job waits out a rewind of its thread before it starts (#1193 R8).
				beforeStart: (job) =>
					this.withAdmission(job.investigationId, async () => {}),
				onTurn: (threadId) => {
					for (const listener of this.turnListeners) listener(threadId);
				},
				onSettled: (job, outcome) => {
					this.logger.log(`Job ${job.id} settled (${job.investigationId})`);
					// Tracked with the listeners, so shutdown waits for its cut before the database closes.
					const exiting = this.afterAgentExit(job, outcome)
						.then(() => this.afterReopenRefused(job, outcome))
						.then(() => this.afterPromptRefused(job, outcome))
						.catch((e) =>
							this.logger.warn(
								`Could not continue run ${job.investigationId} after its agent exited: ${(e as Error).message}`,
							),
						)
						.finally(() => this.settling.delete(exiting));
					this.settling.add(exiting);
					// After the cut step, so a listener's effect means the cut decision is final.
					for (const listener of this.settledListeners) {
						const settling = exiting
							.then(() => listener(job.investigationId, outcome))
							.catch((e) =>
								this.logger.warn(
									`A run-settled listener failed: ${(e as Error).message}`,
								),
							)
							.finally(() => this.settling.delete(settling));
						this.settling.add(settling);
					}
				},
				log: {
					info: (m) => this.logger.log(m),
					warn: (m) => this.logger.warn(m),
					error: (m, e) => this.logger.error(m, e),
				},
			},
		);
		admission?.attach({
			drain: (on) => this.dispatcher.drain(on),
			running: () => this.dispatcher.running,
		});
	}

	/**
	 * The run's agent, model and effort: each the request's when it named one, else
	 * Settings' for that agent (#673 w52). `null` asks for the agent's own default.
	 */
	/**
	 * Runs at once (#1334 L10): `PRISMALENS_DISPATCH_CONCURRENCY` when set, else the setting.
	 * A job's agent is the one resolution would start: the env pin, its own, else the default.
	 */
	async dispatchLimits(): Promise<DispatchLimits> {
		const env = getConfig().PRISMALENS_DISPATCH_CONCURRENCY;
		// Unreadable settings keep the env cap: the pass runs at the default only when none is set.
		const set = await this.harnessService
			.getSettings()
			.then((s) => s.concurrency)
			.catch(() => undefined);
		const total = env ?? set?.total ?? DISPATCH_CONCURRENCY_DEFAULT;
		const perAgent = set?.perAgent ?? {};
		const pinned = process.env.PRISMALENS_HARNESS?.trim() || null;
		// Resolving Auto scans PATH, about a second on Windows: only a capped pass meeting a job that
		// names no agent pays it, once. Uncapped, each live run reports its agent (`runAgentTopic`).
		const capped = Object.keys(perAgent).length > 0;
		let auto: Promise<string | null> | undefined;
		const fallback = (): Promise<string | null> | null => {
			if (!capped) return null;
			auto ??= this.harnessService
				.resolveSelection({})
				.then((sel) => sel.harness ?? null)
				.catch(() => null);
			return auto;
		};
		const threadAgent =
			pinned || !capped ? new Map() : await this.pendingThreadAgents();
		return {
			total,
			perAgent,
			agentOf: (job) => {
				if (pinned) return pinned;
				const data = InvestigationJobDataSchema.safeParse(
					safeParseJsonObject(job.payload),
				).data;
				// A resume runs where the runner starts it: its target, else the thread's own agent.
				if (data?.resume)
					return (
						data.resume.to?.harness ??
						threadAgent.get(job.investigationId) ??
						fallback()
					);
				return data?.harness ?? fallback();
			},
			// Only under per-agent caps: a run that names no agent starts where it was counted.
			...(Object.keys(perAgent).length && !pinned
				? {
						pin: (job, agent) => {
							const data = safeParseJsonObject(job.payload);
							if (!data || data.harness || data.resume) return job;
							return {
								...job,
								payload: JSON.stringify({ ...data, harness: agent }),
							};
						},
					}
				: {}),
		};
	}

	/** The stored agent of each thread with a pending job. */
	private async pendingThreadAgents(): Promise<Map<string, string>> {
		const pending = await this.prisma.job.findMany({
			where: { status: "pending" },
			select: { investigationId: true },
		});
		if (!pending.length) return new Map();
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: pending.map((j) => j.investigationId) } },
			select: { id: true, harness: true },
		});
		return new Map(
			rows.flatMap((r) => (r.harness ? [[r.id, r.harness] as const] : [])),
		);
	}

	async resolveHarness(
		requested: RunChoice = {},
	): ReturnType<RunPorts["resolveHarness"]> {
		const [selection, settings] = await Promise.all([
			this.harnessService.resolveSelection(requested),
			this.harnessService.getSettings(),
		]);
		if (!selection.runnable) return { selection };
		const h = selection.harness;
		const pick = (asked: string | null | undefined, stored?: string) =>
			asked === undefined ? stored : (asked ?? undefined);
		const effort = pick(requested.effort, settings.efforts?.[h]);
		const runtime = await this.harnessService.runtimeFor(
			h,
			requested.agentInstance,
			...(requested.acceptRating ? ([{ acceptRating: true }] as const) : []),
		);
		const local = this.harnessService.localDefaultOf(h, runtime.env);
		const model = resolveHarnessRunModel(
			h,
			pick(
				requested.model,
				settings.models?.[h] ??
					this.harnessService.runModelOverride(h, requested.agentInstance) ??
					undefined,
			),
			runtime.env,
		);
		return {
			selection,
			...model,
			...(effort ? { effort } : {}),
			accessLevel: effectiveAccess(settings, h, local.permission).level,
			...(isCustomModel(model, settings.customModels?.[h])
				? { customModel: true }
				: {}),
		};
	}

	/** Opt-in telemetry (#602): a run starting, and its one terminal state. */
	private async reportStatus(id: string, status: string): Promise<void> {
		if (status !== "running" && !isWorkflowTerminal(status)) return;
		// The harness lookup scans PATH and the row read is an extra query, so
		// neither happens unless something would actually be sent.
		if (!(await this.telemetry.isEnabled())) return;

		const investigation = await this.investigationsService
			.findById(id)
			.catch(() => null);

		if (status === "running") {
			// The run's own agent, which its chip may have changed from Settings' (#673 w52).
			const ran = HARNESS_IDS.find((h) => h === investigation?.harness);
			const selection = ran
				? null
				: await this.harnessService.resolveSelection().catch(() => null);
			await this.telemetry.capture("run_started", {
				harness: ran ?? (selection?.runnable ? selection.harness : null),
				trigger: triggerFor(investigation?.triggerType, investigation?.kind),
			});
			return;
		}
		// `startedAt` becomes a bucket and `error` becomes a class inside the
		// service; neither the duration nor the message leaves this process.
		await this.telemetry.captureFinished(
			id,
			status as "completed" | "failed" | "cancelled",
			{ startedAt: investigation?.startedAt, error: investigation?.error },
		);
	}

	private readonly settledListeners: RunSettledListener[] = [];
	/** Listeners still writing a run's end; shutdown waits for them before the database closes. */
	private readonly settling = new Set<Promise<void>>();

	/** Session lifecycle reads each run's end here, so a usage limit becomes a resume (#1024). */
	onRunSettled(listener: RunSettledListener): void {
		this.settledListeners.push(listener);
	}

	private readonly bootHooks: (() => Promise<void>)[] = [];
	/** Per-thread admission (#1193 R8): a rewind, an admission and a re-arm never interleave. */
	private readonly admissions = new Map<string, Promise<unknown>>();

	/** Why the app that set off this thread's turn may not have it run now, by its sign-in and limits; null when it may. */
	appRefusal: (
		tx: Prisma.TransactionClient,
		clientId: string,
		threadId: string,
	) => Promise<string | null> = async () => APP_GONE;

	/** Takes back the queued turns of apps that may not have them run any more. */
	takeBackQueued: () => Promise<void> = async () => {};

	/** A turn left queued because taking it back failed never reaches an agent; it is taken back again. */
	private async appMayStart(job: ClaimedJob): Promise<boolean> {
		const app = jobApp(job.payload);
		if (!app || pressedByPerson(jobResume(job.payload))) return true;
		const id = job.investigationId;
		const refused = await this.prisma
			.$transaction((tx) => this.appRefusal(tx, app, id))
			.catch((e: Error) => {
				this.logger.warn(
					`Could not check the app that queued ${id}; it waits: ${e.message}`,
				);
				return undefined;
			});
		if (refused)
			void this.takeBackQueued().catch((e: Error) =>
				this.logger.warn(`Could not take back ${id}: ${e.message}`),
			);
		return refused === null;
	}

	/** Runs before anything else at boot, before any run can start: a rewind marks what a stop cut off (#1193). */
	onBoot(hook: () => Promise<void>): void {
		this.bootHooks.push(hook);
	}

	/** One admission at a time per thread; in-process, as the event bus is (single process). */
	withAdmission<T>(id: string, work: () => Promise<T>): Promise<T> {
		const next = (this.admissions.get(id) ?? Promise.resolve())
			.catch(() => {})
			.then(work);
		const tail = next.catch(() => {});
		this.admissions.set(id, tail);
		void tail.then(() => {
			if (this.admissions.get(id) === tail) this.admissions.delete(id);
		});
		return next;
	}

	async onModuleInit(): Promise<void> {
		sweepSecretFiles();
		for (const hook of this.bootHooks)
			await hook().catch((e) =>
				this.logger.warn(`A boot hook failed: ${(e as Error).message}`),
			);
		// Read before any boot write: what each cut-off run last did, and whether its agent is gone (#981).
		const boot = await this.bootContext().catch((e) => {
			this.logger.warn(
				`Could not read the runs a stop cut off: ${(e as Error).message}`,
			);
			return null;
		});
		// An API restart abandons whatever was `running`. Each cut-off run is taken
		// up again or settled against its job before the loop starts (#981).
		await this.denyAsksLeftWaiting().catch((e) =>
			this.logger.warn(
				`Could not settle asks left waiting at boot: ${(e as Error).message}`,
			),
		);
		await this.queue
			?.dropStrayCuts()
			.catch((e) =>
				this.logger.warn(
					`Could not drop messages no limit resumes: ${(e as Error).message}`,
				),
			);
		await this.markQueuedLeftWaiting().catch((e) =>
			this.logger.warn(
				`Could not settle messages left queued at boot: ${(e as Error).message}`,
			),
		);
		const ids = await this.store.failRunning(RESTART_REASON);
		if (ids.length > 0) {
			this.logger.warn(
				`Failed ${ids.length} investigation(s) left running by a previous process: ${ids.join(", ")}`,
			);
		}
		await this.reconcileLiveRows(new Set(ids), boot).catch((e) =>
			this.logger.warn(
				`Could not reconcile live runs at boot: ${(e as Error).message}`,
			),
		);
		const checked = boot ? await this.checkRecoveries(boot) : true;
		// After every boot write: a lease frees its checkout once its run ended and its agent is proven gone (#1024).
		await this.releaseEndedLeases(boot);
		// The boot sweep applies each workspace's own retention rule, so the settings load first.
		await this.runWorkspaces?.ready();
		try {
			const interrupted = await interruptedRunIds(this.prisma);
			// A follow-up resumeInvestigation left pending reuses its run's workspace.
			const live = await this.prisma.investigation.findMany({
				where: {
					OR: [
						{ status: { in: ["pending", "running"] } },
						{ commands: { some: { state: "running" } } },
					],
				},
				select: { id: true },
			});
			const liveIds = new Set(live.map((r) => r.id));
			const swept = await sweepRunWorkspaces({
				hasRun: async (id) =>
					!!(await this.prisma.investigation.findUnique({
						where: { id },
						select: { id: true },
					})),
				isLive: (id) => liveIds.has(id) || !!boot?.keep.has(id),
				isInterrupted: (id) => interrupted.has(id),
			});
			if (swept > 0)
				this.logger.warn(`Removed the leftover workspaces of ${swept} run(s)`);
		} catch (e) {
			this.logger.warn("Could not sweep leftover run workspaces", e);
		}
		if (boot)
			await this.writeRestartSummary(boot).catch((e) =>
				this.logger.warn(
					`Could not record what this start resumed: ${(e as Error).message}`,
				),
			);
		// Fail closed: with recoveries neither checked nor parked, nothing is claimed until a check succeeds (#981 OBJ-013).
		if (!checked && boot) {
			this.dispatcher.hold();
			this.recheckTimer = clock
				.setInterval(() => {
					void this.checkRecoveries(boot).then((ok) => {
						if (!ok) return;
						clock.clearInterval(this.recheckTimer);
						this.dispatcher.unhold();
					});
				}, RECHECK_MS)
				.unref();
		}
		this.dispatcher.start();
		if (process.env.PRISMALENS_DESKTOP_SMOKE_CONTROL)
			performance.mark("dispatch-started");
		this.logger.debug(
			`Dispatch loop started, concurrency cap ${getConfig().PRISMALENS_DISPATCH_CONCURRENCY ?? "from settings"}, owner ${this.dispatcher.ownerToken}`,
		);
	}

	/** Stopping runs writes their ends, so it finishes before the database closes (PrismaService). */
	async beforeApplicationShutdown(): Promise<void> {
		clock.clearInterval(this.recheckTimer);
		clock.clearTimeout(this.leaseRetry);
		await this.dispatcher.stop();
		// Aborting a run only asks the harness to stop; its own process group
		// never saw the terminal's signal, so kill it before the API exits.
		reapLiveHarnesses();
		while (this.settling.size > 0) await Promise.all(this.settling);
	}

	/** Wake the relay and dispatcher only after the caller's transaction commits. */
	startAdmitted(investigationId: string): void {
		this.streamRelay.attach(investigationId);
		void this.dispatcher.tick();
	}

	/** Waits, up to a limit, for the job of a run that already shows as ended; queueing refuses it until then. */
	waitForFinish(id: string): Promise<void> {
		return this.store.waitForFinish(id);
	}

	async enqueueThreadJob(
		data: OpeningJob,
		tx: Prisma.TransactionClient,
	): Promise<string> {
		const { chat } = data;
		const origin = openingOrigin(data);
		const messageId =
			chat && STARTERS.includes(origin.kind)
				? (chat.messageId ?? randomUUID())
				: undefined;
		const jobId = await new PrismaJobStore(
			tx.job as unknown as JobDelegate,
		).enqueue(
			jobInput(
				messageId && chat ? { ...data, chat: { ...chat, messageId } } : data,
			),
		);
		if (messageId && chat)
			await this.recordStart(tx, data.threadId, jobId, messageId, {
				said: { text: chat.text, origin },
				attachments: chat.attachments ?? [],
				...(chat.context ? { context: chat.context } : {}),
			});
		return jobId;
	}

	/** The run an idle thread's first message starts, kept as a finished job: nothing claims it. */
	async holdThreadJob(
		data: InvestigationJobData,
		tx: Prisma.TransactionClient,
	): Promise<void> {
		const { investigationId, payload, priority } = jobInput(data);
		await tx.job.create({
			data: {
				kind: "thread-run",
				investigationId,
				payload,
				priority,
				status: "succeeded",
				finishedAt: clock.date(),
			},
		});
	}

	/** Whether this thread opened from another's work and waits for its first message. */
	async holdsThreadJob(id: string): Promise<boolean> {
		return !!(await this.heldThread(id));
	}

	/** What {@link holdThreadJob} kept for a thread that has not started; its repositories stay as they were pinned. */
	private async heldThread(id: string): Promise<ThreadRun | null> {
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { payload: true },
		});
		const data = InvestigationJobDataSchema.safeParse(
			safeParseJsonObject(job?.payload ?? null),
		).data;
		return data?.thread?.carry === undefined ? null : data.thread;
	}

	async addInvestigationJob(data: OpeningJob): Promise<string | null> {
		try {
			const jobId = await this.store.enqueue(jobInput(data));
			// Attach the relay at enqueue time, exactly as the Redis subscription used to
			// be opened here: the buffer must exist before the run's first event.
			this.streamRelay.attach(data.threadId);
			this.logger.log(
				`Enqueued investigation job ${jobId} for thread ${data.threadId}`,
			);
			// Don't wait for the next tick to notice work that just arrived.
			void this.dispatcher.tick();
			return jobId;
		} catch (error) {
			this.logger.error(
				`Failed to enqueue investigation ${data.threadId}`,
				error,
			);
			return null;
		}
	}

	/**
	 * Boot reconciliation (#673 w59, DESIGN §3.4): every row left live is
	 * settled against its job. A pending job stays to be claimed; anything
	 * else ends the row, and a recorded Stop always ends it as a stop.
	 */
	private async reconcileLiveRows(
		wasRunning: Set<string>,
		boot: BootContext | null = null,
	): Promise<void> {
		await this.settleJobsOfEndedRows(wasRunning);
		const rows = await this.prisma.investigation.findMany({
			where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
			select: {
				id: true,
				status: true,
				scheduleId: true,
				kind: true,
				stopRequestedAt: true,
				createdAt: true,
			},
			orderBy: { createdAt: "asc" },
		});
		const waiting: typeof rows = [];
		for (const row of rows) {
			const job = await this.prisma.job.findUnique({
				where: { investigationId: row.id },
				select: { status: true, payload: true, claimedAt: true },
			});
			if (job?.status === "pending") {
				waiting.push(row);
				continue;
			}
			// Its last turn was over and a message waits: the line goes on, nothing was cut.
			if (
				row.status === "pending" &&
				!row.stopRequestedAt &&
				job &&
				(await this.finishedTurn(row.id, job.claimedAt)) &&
				(await this.queue?.waits(row.id))
			)
				continue;
			const stopped =
				!!row.stopRequestedAt ||
				(!wasRunning.has(row.id) && job?.status === "cancelled");
			if (!stopped && job)
				await this.markInterrupted(row.id, turnIdOf(job.payload, row.id)).catch(
					(e) =>
						this.logger.warn(
							`Could not mark run ${row.id} interrupted: ${(e as Error).message}`,
						),
				);
			if (!stopped && job && boot) {
				const verdict = await this.tryRecover(row.id, boot).catch(
					(e: Error) => `it could not be prepared: ${e.message}`,
				);
				if (verdict === true) {
					waiting.push(row);
					continue;
				}
				if (verdict !== null) {
					boot.skipped.push({ id: row.id, reason: verdict });
					boot.keep.add(row.id);
					await this.endAtBoot(row, job, false, undefined, verdict).catch((e) =>
						this.logger.warn(
							`Could not settle run ${row.id} at boot: ${(e as Error).message}`,
						),
					);
					continue;
				}
			}
			await this.endAtBoot(row, job, stopped).catch((e) =>
				this.logger.warn(
					`Could not settle run ${row.id} at boot: ${(e as Error).message}`,
				),
			);
		}
		// Old data can hold two live rows on one schedule: the newest keeps its claim.
		const byScope = new Map<string, typeof rows>();
		for (const row of waiting) {
			const key = runScopeKey(row);
			byScope.set(key, [...(byScope.get(key) ?? []), row]);
		}
		for (const [scope, live] of byScope) {
			if (live.length < 2) continue;
			this.logger.warn(
				`${scope} had ${live.length} live runs; keeping the newest`,
			);
			for (const row of live.slice(0, -1)) {
				await this.cancelPendingJob(row.id);
				const job = await this.prisma.job.findUnique({
					where: { investigationId: row.id },
					select: { status: true, payload: true, claimedAt: true },
				});
				await this.endAtBoot(row, job, false, RESTART_REASON).catch((e) =>
					this.logger.warn(
						`Could not settle run ${row.id} at boot: ${(e as Error).message}`,
					),
				);
			}
		}
	}

	/**
	 * An ask whose agent died with the last process is denied (#673 w21): the
	 * conversation says so and the row stops waiting, before the run itself is settled.
	 */
	private async denyAsksLeftWaiting(): Promise<void> {
		// A shutdown clears awaitingApprovalAt as it closes the asks, so live rows are read too (#820).
		const rows = await this.prisma.investigation.findMany({
			where: {
				OR: [
					{ awaitingApprovalAt: { not: null } },
					{ status: { in: [...LIVE_WORKFLOW_STATUSES] } },
				],
			},
			select: { id: true, awaitingApprovalAt: true },
		});
		let denied = 0;
		for (const { id, awaitingApprovalAt } of rows) {
			const events = await this.prisma.investigationEvent.findMany({
				where: {
					investigationId: id,
					foldedBy: null,
					OR: [
						{ event: { contains: '"kind":"permission_' } },
						{ event: { contains: '"kind":"ask_' } },
					],
				},
				orderBy: { seq: "asc" },
				select: { event: true },
			});
			const { legacy, asks } = asksLeftOpen(parseEventRows(events));
			if (legacy.length + asks.length === 0 && !awaitingApprovalAt) continue;
			if (legacy.length + asks.length > 0) denied++;
			let seq = (await this.investigationsService.lastEventSeq(id)) + 1;
			const ts = clock.date().toISOString();
			const at = (branchId: string) => ({
				runId: id,
				branchId,
				path: [],
				seq: seq++,
				label: null,
				ts,
			});
			await this.investigationsService.appendEvents(id, [
				...legacy.map(({ askId, branchId }) => ({
					kind: "permission_answer" as const,
					...at(branchId),
					askId,
					outcome: "restarted" as const,
				})),
				...asks.map(({ askId, branchId }) => ({
					kind: "ask_closed" as const,
					...at(branchId),
					askId,
					outcome: "restarted" as const,
				})),
			]);
			await this.prisma.investigation.update({
				where: { id },
				data: { awaitingApprovalAt: null },
			});
		}
		if (denied)
			this.logger.warn(
				`Denied the asks of ${denied} run(s) left waiting by a previous process`,
			);
	}

	/**
	 * A message queued on a run the last process held never reached it (#820):
	 * the conversation says it was not delivered instead of showing it waiting.
	 */
	private async markQueuedLeftWaiting(): Promise<void> {
		const rows = await this.prisma.investigation.findMany({
			where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
			select: { id: true },
		});
		for (const { id } of rows) {
			const events = await this.prisma.investigationEvent.findMany({
				where: {
					investigationId: id,
					foldedBy: null,
					event: { contains: '"messageId"' },
				},
				orderBy: { seq: "asc" },
				select: { event: true },
			});
			const left = queuedLeftWaiting(parseEventRows(events));
			// The stored queue still sends what it holds.
			const held = await this.queue?.holds(left.map((q) => q.messageId));
			const open = left.filter((q) => !held?.has(q.messageId));
			if (open.length === 0) continue;
			let seq = (await this.investigationsService.lastEventSeq(id)) + 1;
			const ts = clock.date().toISOString();
			await this.investigationsService.appendEvents(
				id,
				open.map((q) => ({
					kind: "operator_message" as const,
					runId: id,
					branchId: q.branchId,
					path: [],
					seq: seq++,
					label: null,
					ts,
					text: q.text,
					...(q.origin ? { origin: q.origin } : {}),
					...(q.parts?.length ? { parts: q.parts } : {}),
					mode: "queue" as const,
					delivered: false,
					messageId: q.messageId,
					...(q.attachments?.length ? { attachments: q.attachments } : {}),
					...(q.quotes?.length ? { quotes: q.quotes } : {}),
					...(q.references?.length ? { references: q.references } : {}),
				})),
			);
		}
	}

	/**
	 * A run that wrote its row's end and died before its job did: the job
	 * failRunning just failed takes the row's outcome (#804 OBJ-027).
	 */
	private async settleJobsOfEndedRows(wasRunning: Set<string>): Promise<void> {
		if (wasRunning.size === 0) return;
		const ended = await this.prisma.investigation.findMany({
			where: {
				id: { in: [...wasRunning] },
				status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
			},
			select: { id: true, status: true, lastTurnOutcome: true },
		});
		for (const row of ended) {
			const job = await this.prisma.job.findUnique({
				where: { investigationId: row.id },
				select: { payload: true },
			});
			const followUp = !!job && !!jobResume(job.payload);
			const outcome = followUp
				? row.lastTurnOutcome === "stopped"
					? "cancelled"
					: row.lastTurnOutcome === "answered"
						? "succeeded"
						: "failed"
				: row.status === "cancelled"
					? "cancelled"
					: row.status === "completed"
						? "succeeded"
						: "failed";
			if (outcome === "failed") continue;
			await this.prisma.job.updateMany({
				where: { investigationId: row.id, status: "failed" },
				data: {
					status: outcome,
					lastError:
						outcome === "cancelled"
							? "Stopped before PrismaLens restarted"
							: null,
				},
			});
		}
	}

	/** The rail's "Interrupted by restart" mark (#1101): once, even when a boot is cut off and runs again. */
	private async markInterrupted(
		id: string,
		turnId: string,
		reason: InterruptCause = "restart",
		fromSeq?: number,
	): Promise<void> {
		const last = await this.prisma.investigationEvent.findFirst({
			where: { investigationId: id, foldedBy: null },
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		// A boot cut off and run again marks its turn once; another turn's mark is not this one.
		const prev = last
			? (safeJson(last.event) as {
					kind?: unknown;
					turnId?: unknown;
					reason?: unknown;
				} | null)
			: null;
		if (
			prev?.kind === "run_interrupted" &&
			prev.turnId === turnId &&
			(prev.reason ?? "restart") === reason
		)
			return;
		const seq = (await this.investigationsService.lastEventSeq(id)) + 1;
		await this.investigationsService.appendEvents(id, [
			{
				kind: "run_interrupted",
				runId: id,
				branchId: "run",
				path: [],
				seq,
				label: null,
				ts: clock.date().toISOString(),
				reason,
				turnId,
				...(fromSeq !== undefined ? { fromSeq } : {}),
			},
		]);
	}

	private async endAtBoot(
		row: { id: string; kind: string },
		job: { status: string; payload: string; claimedAt?: Date | null } | null,
		stopped: boolean,
		reason = job ? RESTART_REASON : UNQUEUED_REASON,
		notResumed?: string,
	): Promise<void> {
		await this.queue?.cutAtStart(row.id, stopped);
		// The cut turn is the one Resume continues; a follow-up put back keeps its standing (#1334 L3).
		// Written before the end, so a crash between them leaves a live row the next boot ends again.
		// A turn that recorded its end is not cut: Resume would run it again.
		if (
			!stopped &&
			job &&
			!(await this.finishedTurn(row.id, job.claimedAt ?? null))
		)
			await this.prisma.investigation.updateMany({
				where: { id: row.id },
				data: { cutTurnId: turnIdOf(job.payload, row.id), cutCause: "restart" },
			});
		if (job && jobResume(job.payload)) {
			await this.restoreFollowUp(
				row.id,
				notResumed
					? `${FOLLOW_UP_CUT} ${NOT_RESUMED}${notResumed}`
					: FOLLOW_UP_CUT,
				stopped ? "stopped" : "error",
			);
			// A recovery that fell back to the interrupted standing says why it went no further.
			if (notResumed)
				await this.prisma.investigation.updateMany({
					where: { id: row.id, status: "failed", endReason: "interrupted" },
					data: { error: `${NOT_RESUMED}${notResumed}` },
				});
		} else {
			const chat = row.kind === "chat";
			await this.investigationsService.updateStatusInternal(
				row.id,
				stopped ? "cancelled" : "failed",
				undefined,
				stopped
					? chat
						? "Chat stopped"
						: "Investigation cancelled"
					: notResumed
						? `${NOT_RESUMED}${notResumed}`
						: reason,
				undefined,
				stopped || !job ? undefined : { endReason: "interrupted" },
			);
		}
		// The job follows the row: a stop is a cancelled job, not the restart's failure (#804 OBJ-027).
		if (stopped && job && job.status !== "cancelled")
			await this.prisma.job.updateMany({
				where: { investigationId: row.id },
				data: {
					status: "cancelled",
					claimedBy: null,
					finishedAt: clock.date(),
					lastError: "Stopped before PrismaLens restarted",
				},
			});
	}

	/**
	 * Reopen a finished run for one follow-up message (#747). The live check,
	 * the compare-and-set and the job rearm are one transaction (#673 w59): two
	 * racing sends admit one, and a refused rearm leaves the row as it was.
	 * Returns false when a follow-up already holds it.
	 */
	async resumeInvestigation(
		id: string,
		said: OutgoingMessage,
		mode: OperatorMessageMode,
		kind: FollowUpKind = "chat",
		attachments: JobAttachment[] = [],
		to: RunChoice = {},
		context?: JobMessageContext,
		session: FollowUpSession = {},
	): Promise<boolean> {
		// A resume of PrismaLens's own, a recreated folder or an app's checked send is no new message in line.
		const plain =
			!session.wakeId && !session.recreate && !session.admit && !session.cause;
		const joined = async () => {
			if (!plain) return false;
			const { fresh, compact } = session;
			const opens = {
				...(Object.keys(to).length ? { to } : {}),
				...(fresh ? { fresh } : {}),
				...(compact && !compact.only ? { compact } : {}),
			};
			const how = session.retry ? "now" : mode;
			const item = await this.joinLine(id, said, how, {
				attachments,
				...(context ? { context } : {}),
				...(session.messageId ? { id: session.messageId } : {}),
				...(session.delivers?.length === 1 ? { id: session.delivers[0] } : {}),
				...(Object.keys(opens).length ? { opens } : {}),
			});
			if (!item) return false;
			await this.wakeLine(id, {
				...madeBy(said.origin, how),
				...(session.retry ? { retry: true } : {}),
			});
			return true;
		};
		if (await joined()) return true;
		const started = await this.withAdmission(id, () =>
			this.admitHeld(id, said, mode, kind, attachments, to, context, session),
		);
		// Another message started the thread first, so it has a line to wait in now.
		return started || (await joined());
	}

	/** {@link resumeInvestigation}'s body, for a caller already inside `withAdmission` (a rewind). */
	async admitHeld(
		id: string,
		said: OutgoingMessage,
		mode: OperatorMessageMode,
		kind: FollowUpKind = "chat",
		attachments: JobAttachment[] = [],
		to: RunChoice = {},
		context?: JobMessageContext,
		session: FollowUpSession = {},
	): Promise<boolean> {
		// What the sender wrote, before PrismaLens adds its notes.
		const asSaid = { said, context };
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				scheduleId: true,
				repositoryId: true,
				configSnapshot: true,
				status: true,
				completedAt: true,
				error: true,
				stoppedBy: true,
				accessLevel: true,
				kind: true,
				triggerType: true,
				harness: true,
				agentInstance: true,
				model: true,
				acpSessionId: true,
				agentSessions: true,
				endReason: true,
				endedNote: true,
				cutCause: true,
				cutTurnId: true,
				workspace: true,
				deleteAt: true,
				updatedAt: true,
			},
		});
		if (!row || !(session.fromQueue || isWorkflowTerminal(row.status)))
			return false;
		if (row.deleteAt) throw new FollowUpRefused(THREAD_DELETED);
		const held = row.workspace ? null : await this.heldThread(id);
		// What a settle ended rides this turn once, fenced, so the agent can re-arm it (#1024 surface F).
		// A slash command only runs as its exact text, so the note waits for the next message.
		const noted = !!row.endedNote && !commandOf(said);
		// The text of a queued message is read later, so what PrismaLens adds rides beside it.
		if (noted && session.fromQueue)
			context = {
				...context,
				addendum: [context?.addendum, endedNote(row.endedNote as string)]
					.filter(Boolean)
					.join("\n\n"),
			};
		// A wake may carry the user's own words again, but nobody sent it now.
		const person = said.origin.kind === "person" && !session.wakeId;
		if (row.endedNote && noted && !session.fromQueue) {
			const note = endedNote(row.endedNote);
			const { parts = [{ origin: said.origin, text: said.text }] } = said;
			said = {
				text: `${note}\n\n${said.text}`,
				origin: said.origin,
				...(person && !said.parts
					? {}
					: { parts: [{ origin: { kind: "system" }, text: note }, ...parts] }),
			};
		}
		// Notes reach the agent with the prompt, never the user's own message line.
		const notes = await this.notesFor(id);
		if (notes.length)
			context = {
				...context,
				addendum: [context?.addendum, ...notes.map((n) => n.text)]
					.filter(Boolean)
					.join("\n\n"),
			};
		if (held?.carry)
			context = {
				...context,
				addendum: [context?.addendum, held.carry].filter(Boolean).join("\n\n"),
			};
		const plan = await this.planFollowUp(row, to);
		if (!plan) throw new FollowUpRefused("Pick an agent to continue in.");
		// A named instance that is gone is refused before anything is queued (#1398).
		if (plan.agentInstance)
			await this.harnessService.resolveInstance(
				plan.harness,
				plan.agentInstance,
			);
		if (plan.preflight)
			throw new FollowUpRefused(
				`${plan.preflight.problem} ${plan.preflight.fix}`,
			);
		// A turn's teardown clears its receipt, so one still here was cut off. A turn this process is ending ends its own agent.
		if (
			row.cutCause === "restart" ||
			(!this.turn(id) && receiptAt(runDirFor(id)) !== "missing")
		)
			await this.requireGone(
				id,
				row,
				agentLabel(plan.harness),
				"Send",
				session.pressed
					? "person"
					: said.origin.kind === "app"
						? "app"
						: "prismalens",
			);
		const checkouts = await this.borrowedCheckouts(id, row.repositoryId);
		if (!session.recreate) await this.requireWorktrees(id);
		for (const path of checkouts) await this.freeCheckout(path);
		const accessLevel =
			!person && startedByPrismaLens(row.triggerType)
				? (AccessLevelSchema.safeParse(row.accessLevel).data ?? "auto")
				: (to.accessLevel ?? (await this.followUpLevel(row)));
		const restore = {
			// A thread whose folder was made again is not failed any more.
			...(session.recreate
				? { status: "completed" as const }
				: isWorkflowTerminal(row.status)
					? { status: row.status as WorkflowStatus }
					: { status: "completed" as const }),
			completedAt:
				(
					row.completedAt ??
					(isWorkflowTerminal(row.status) ? null : clock.date())
				)?.toISOString() ?? null,
			// The admission clears the cut, so the cut's own "Not resumed" line goes with it.
			error:
				session.recreate || row.error?.startsWith(NOT_RESUMED)
					? null
					: row.error,
			...(row.stoppedBy ? { stoppedBy: row.stoppedBy } : {}),
		};
		const data: InvestigationJobData = {
			threadId: id,
			// A person's message on a schedule's thread: still no GitHub token (#1020 R41).
			startedBy: startedByPrismaLens(row.triggerType) ? "schedule" : "person",
			...serviceCheckOf(row.configSnapshot),
			...(row.scheduleId
				? {}
				: { thread: held ?? (await this.threadRunOf(row)) }),
			...(accessLevel ? { accessLevel } : {}),
			// A skip names the cut turn, so a second tab's skip reads as already resuming.
			...(session.setAsideTurn
				? {
						turn: { id: randomUUID(), retries: 0, from: session.setAsideTurn },
					}
				: {}),
			...(session.fromQueue
				? { fromQueue: true, opensWith: session.fromQueue }
				: {}),
			resume: {
				// The queue holds the text; a job that opens from it carries none.
				text: session.fromQueue ? "" : said.text,
				...senderOf(said),
				mode,
				restore,
				...(attachments.length ? { attachments } : {}),
				...(context ? { context } : {}),
				to: {
					...to,
					harness: plan.harness,
					agentInstance: plan.agentInstance ?? undefined,
				},
				...(plan.route === "handoff" ||
				session.fresh ||
				(session.rewind && !session.rewind.fork) ||
				(session.setAside && !session.setAside.fork)
					? { handoff: true }
					: {}),
				...(session.rewind ? { rewind: session.rewind } : {}),
				...(session.setAside ? { setAside: session.setAside } : {}),
				...(session.fresh ? { fresh: true } : {}),
				...(session.recreate ? { recreate: session.recreate } : {}),
				...(session.compact && !session.fresh
					? { compact: session.compact }
					: {}),
				...(session.wakeId
					? { wakeId: session.wakeId, messageId: session.wakeId }
					: {}),
				...(session.again || session.messageId
					? { messageId: session.again ?? session.messageId }
					: {}),
				...(session.delivers?.length ? { delivers: session.delivers } : {}),
				...(session.cause ? { cause: session.cause } : {}),
				...((await this.afterRestart(id, row.endReason))
					? { afterRestart: true }
					: {}),
			},
		};
		await this.store.waitForFinish(id);
		const admitted = await this.prisma
			.$transaction(async (tx) => {
				const gone = await missingInstance(tx, plan.agentInstance);
				if (gone) throw new FollowUpRefused(gone);
				const other = sharesAdmission(row)
					? await tx.investigation.findFirst({
							where: {
								...runScope(row),
								id: { not: id },
								status: { in: [...LIVE_WORKFLOW_STATUSES] },
							},
							orderBy: { createdAt: "desc" },
							select: { createdAt: true },
						})
					: null;
				if (row.repositoryId && (await folderBusy(tx, row.repositoryId, id)))
					throw new FollowUpRefused(FOLDER_BUSY);
				await this.leaseIn(tx, checkouts, id);
				if (other) {
					const n = await tx.investigation.count({
						where: {
							...runScope(row),
							createdAt: { lte: other.createdAt },
						},
					});
					throw new FollowUpRefused(
						`Run #${n} is working; message it or stop it.`,
					);
				}
				const { count } = await tx.investigation.updateMany({
					where: {
						id,
						status: row.status,
						// A Stop that landed since has settled the missing folder.
						...(session.recreate ? { endReason: "folder_gone" } : {}),
					},
					data: {
						status: "pending",
						completedAt: null,
						reportedAt: null,
						error: null,
						...(session.recreate ? { endReason: null } : {}),
						stopRequestedAt: null,
						stoppedBy: null,
						liveTurn: "answer",
						...(noted ? { endedNote: null } : {}),
						// A new message supersedes a cut turn: a later Resume of it is stale (#1334 L3).
						cutTurnId: null,
						cutCause: null,
						// A picked level is the thread's from this turn on; the run sets the mode it maps to.
						...(to.accessLevel
							? { accessLevel: to.accessLevel, agentMode: null }
							: {}),
						// So are a picked effort and speed; a move to another session records its own.
						...(plan.route === "load" && to.effort !== undefined
							? { effort: to.effort }
							: {}),
						...(plan.route === "load" && to.fast !== undefined
							? { fast: to.fast }
							: {}),
						// A person's message inside a settle's Undo window keeps the thread's jobs.
						...(person ? { teardownAt: null } : {}),
					},
				});
				if (count === 0) return false;
				if (!session.again)
					await this.queue?.dropOpen(tx, id, session.delivers);
				if (session.retry) await this.queue?.endFailedHold(tx, id);
				if (person && !session.fromQueue && !session.again)
					await this.queue?.endEmptyHold(tx, id);
				if (session.wakeId) {
					const taken = await tx.threadWake.updateMany({
						where: { id: session.wakeId, state: "pending" },
						data: { state: "done", doneAt: session.wakeDoneAt ?? clock.date() },
					});
					// Another pass took this wake already: roll the admission back.
					if (taken.count === 0) throw new WakeTaken();
				}
				if (session.claims?.length) {
					const taken = await tx.threadMessage.updateMany({
						where: { id: { in: session.claims }, toId: id, state: "queued" },
						data: { state: "delivered", deliveredAt: clock.date() },
					});
					// A drain delivered one meanwhile: the next pass carries what is left.
					if (taken.count !== session.claims.length) throw new WakeTaken();
					const from = await tx.threadMessage.findMany({
						where: { id: { in: session.claims }, type: "result" },
						select: { fromId: true },
					});
					await tx.threadWait.deleteMany({
						where: {
							waiterId: id,
							targetId: { in: from.map((m) => m.fromId) },
						},
					});
				}
				if (session.setAside && session.setAsideTurn) {
					const last = await tx.investigationEvent.aggregate({
						where: { investigationId: id },
						_max: { seq: true },
					});
					const marker: CanonicalEvent = {
						kind: "turn_set_aside",
						runId: id,
						branchId: "run",
						path: [],
						seq: (last._max.seq ?? 0) + 1,
						label: null,
						ts: clock.date().toISOString(),
						fromSeq: session.setAside.fromSeq,
						throughSeq: session.setAside.throughSeq,
						turnId: session.setAsideTurn,
					};
					await tx.investigationEvent.create({
						data: {
							investigationId: id,
							seq: marker.seq,
							branchId: marker.branchId,
							event: JSON.stringify(marker),
						},
					});
				}
				await session.admit?.(tx, accessLevel, row);
				const app =
					session.cause === "limit" ? await this.continuedApp(tx, id) : null;
				const jobId = await new PrismaJobStore(
					tx.job as unknown as JobDelegate,
				).enqueue({
					investigationId: id,
					payload: JSON.stringify(app ? { ...data, app } : data),
					priority: PRIORITY_ORDER.normal ?? 3,
				});
				if (session.messageId && startsRun(asSaid.said, session))
					await this.recordStart(tx, id, jobId, session.messageId, {
						...asSaid,
						attachments,
					});
				return true;
			}, FOLDER_TX)
			.catch((e: unknown) => {
				if (e instanceof WakeTaken) return false;
				throw e;
			});
		if (!admitted) return false;
		for (const note of notes) note.told?.();
		this.streamRelay.attach(id);
		void this.dispatcher.tick();
		return true;
	}

	/** A message that starts the run itself, stored beside its job so what became of it can be told. */
	private async recordStart(
		tx: Prisma.TransactionClient,
		threadId: string,
		jobId: string,
		id: string,
		sent: {
			said: OutgoingMessage;
			attachments: JobAttachment[];
			context?: JobMessageContext;
		},
	): Promise<void> {
		if (!this.queue || (await readPreview(tx, QUEUE_PREVIEW)) !== "on") return;
		if (await tx.queueItem.count({ where: { id } })) return;
		const { said } = sent;
		await this.queue.record(tx, {
			id,
			threadId,
			jobId,
			text: said.text,
			sender: said.origin,
			label: labelOf(said),
			extras: withMessage(said, sent),
		});
	}

	/**
	 * The user's checkouts this thread works in (#1024), none for any other thread. Throws
	 * CheckoutGone when one no longer resolves to the path the thread borrowed.
	 */
	async borrowedCheckouts(
		id: string,
		repositoryId: string | null,
	): Promise<string[]> {
		const paths = await this.recordedCheckouts(id);
		const [recorded] = paths;
		if (!recorded) return [];
		// A thread that opened a project's repositories borrowed theirs, never the project's own folder.
		if (await this.prisma.threadRoot.count({ where: { threadId: id } })) {
			const moved = await movedCheckout(paths).catch((e: unknown) => {
				if (e instanceof CheckoutUnreadable)
					throw new FollowUpRefused(e.message);
				throw e;
			});
			if (moved) throw new CheckoutGone(checkoutGoneReason(moved));
			return paths;
		}
		const repo = repositoryId
			? await this.prisma.repository.findUnique({
					where: { id: repositoryId },
					select: { url: true },
				})
			: null;
		const now = repo
			? await checkoutRoot(repo.url).catch((e: unknown) => {
					// Retryable, unlike a checkout that is gone: a wake tries again.
					if (e instanceof CheckoutUnreadable)
						throw new FollowUpRefused(e.message);
					throw e;
				})
			: null;
		if (!now || !sameCheckout(now, recorded))
			throw new CheckoutGone(checkoutGoneReason(recorded));
		return paths;
	}

	/** Refuses a turn whose worktree was deleted, or is on a drive that does not answer. */
	private async requireWorktrees(id: string): Promise<void> {
		const refusal = await worktreeRefusal(this.prisma, id);
		if (refusal?.gone) throw new CheckoutGone(refusal.message);
		if (refusal) throw new FollowUpRefused(refusal.message);
	}

	/** A turn put back as completed is Blocked again if a folder it was to make is still missing. */
	private async noteMissingWorktrees(
		id: string,
		recovering = false,
	): Promise<void> {
		try {
			const refusal = await worktreeRefusal(this.prisma, id);
			if (recovering && refusal && !refusal.gone)
				await worktreePorts(this.prisma).worktreeGone(id, refusal.message);
		} catch (e) {
			this.logger.warn(`Could not look for the thread's worktrees: ${e}`);
		}
	}

	/** The checkouts the thread borrowed (#1024): from its workspace, else its first turn's leases. */
	recordedCheckouts(id: string): Promise<string[]> {
		return recordedCheckouts(this.prisma, id);
	}

	/**
	 * An admission died before a job was stored: the run ends failed and its lease goes, or the
	 * checkout stays blocked until a restart. A stored job keeps both; it runs or is reconciled (#1024).
	 */
	async abandonUnstarted(
		investigationId: string,
		error: string,
	): Promise<void> {
		if (await this.store.findByInvestigation(investigationId)) return;
		await this.prisma.investigation.updateMany({
			where: {
				id: investigationId,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
			data: { status: "failed", error, completedAt: clock.date() },
		});
		await releaseLease(this.prisma, investigationId);
	}

	/**
	 * Releases ended runs' leases; one that fails is retried each minute, so a
	 * failed release at boot never leaves a checkout busy for good.
	 */
	private async releaseEndedLeases(
		boot: { contained: Map<string, boolean> } | null,
	): Promise<void> {
		const { released, failed } = await releaseIfGone(
			this.prisma,
			async (id, session, signal) =>
				boot?.contained.get(id) ?? this.previousGone(id, session, signal),
		).catch((e) => {
			this.logger.warn(
				`Could not release ended checkout leases: ${(e as Error).message}`,
			);
			return { released: 0, failed: 1 };
		});
		if (released > 0)
			this.logger.log(`Released ${released} checkout lease(s) of ended runs`);
		if (failed > 0) {
			this.logger.warn(
				`Could not release ${failed} checkout lease(s); retrying in a minute`,
			);
			clock.clearTimeout(this.leaseRetry);
			this.leaseRetry = clock.setTimeout(
				() => void this.releaseEndedLeases(null),
				LEASE_RETRY_MS,
			);
			this.leaseRetry.unref?.();
		}
	}

	/** Before an admission: a lease on `path` whose run ended and whose agent is proven gone is released (#1024). */
	async freeCheckout(path: string): Promise<void> {
		await releaseIfGone(
			this.prisma,
			(id, session, signal) => this.previousGone(id, session, signal),
			path,
		);
	}

	/** Takes the checkouts' leases again for this thread, or refuses while another run holds one. */
	private async leaseIn(
		tx: Parameters<typeof takeLeases>[0],
		checkouts: readonly string[],
		id: string,
	): Promise<void> {
		const busy = await takeLeases(tx, checkouts, id);
		if (busy) throw new FollowUpRefused(await busyReason(tx, busy, id));
	}

	/** A project or no-subject thread's subject and code as they stand now (#1020). */
	async threadRunOf(
		row: {
			repositoryId: string | null;
			helperPlace?: string | null;
		},
		db: PrismaService | Prisma.TransactionClient = this.prisma,
		project?: Prisma.RepositoryWhereUniqueInput | null,
	): Promise<ThreadRun> {
		const repoFields = {
			sourceKind: true,
			url: true,
			defaultBranch: true,
			connectionId: true,
			fullName: true,
			subPath: true,
			plain: true,
		} as const;
		const ref = (
			r: {
				sourceKind: string;
				url: string;
				defaultBranch: string;
				connectionId: string | null;
			},
			subPath: string | null,
		) => ({
			sourceKind:
				r.sourceKind === "folder" ? ("folder" as const) : ("url" as const),
			url: r.url,
			defaultBranch: r.defaultBranch,
			subPath,
			connectionId: r.connectionId,
		});
		if (row.repositoryId) {
			const repo = await db.repository.findUnique({
				where: project ?? { id: row.repositoryId },
				select: repoFields,
			});
			if (repo) {
				// Agent-facing: a legacy name may hold its address's credential (#1020).
				const name = shownFullName(repo);
				return {
					subject: "project",
					repositoryId: row.repositoryId,
					name,
					repos: [
						{
							...ref(repo, repo.subPath),
							...(repo.plain ? { plain: true } : {}),
						},
					],
				};
			}
		}
		const place = HelperPlaceSchema.safeParse(row.helperPlace).data;
		return {
			subject: "none",
			repositoryId: null,
			name: null,
			repos: [],
			...(place ? { place } : {}),
		};
	}

	/**
	 * The run keeps the level it asked for; a row from before levels keeps the session's mode (#673 w21).
	 * A person's follow-up on a schedule's run takes the person's level, not its Auto (#818).
	 */
	async followUpLevel(row: {
		triggerType: string | null;
		harness: string | null;
		agentInstance?: string | null;
		accessLevel: string | null;
	}): Promise<AccessLevel | undefined> {
		const unattendedHarness =
			startedByPrismaLens(row.triggerType) &&
			HARNESS_IDS.find((h) => h === row.harness);
		return unattendedHarness
			? (
					await this.harnessService.effectiveChoice(
						unattendedHarness,
						false,
						row.agentInstance,
					)
				).accessLevel
			: AccessLevelSchema.safeParse(row.accessLevel).data;
	}

	/** A restart cut the run off and no follow-up has run since, so the agent must be told. */
	async afterRestart(id: string, endReason: string | null): Promise<boolean> {
		if (endReason !== "interrupted") return false;
		const followUps = await this.prisma.investigationEvent.count({
			where: { investigationId: id, event: { contains: '"resumed":[' } },
		});
		return followUps === 0;
	}

	/**
	 * One read-modify-write of the thread's agent sessions (#1168): `edit` changes
	 * the map in place and returns the row's other fields, or null to write nothing.
	 */
	private async editSessions(
		id: string,
		edit: (
			sessions: AgentSessions,
			row: {
				harness: string | null;
				agentInstance: string | null;
				acpSessionId: string | null;
				model: string | null;
				effort: string | null;
				fast: boolean | null;
			},
		) => {
			harness?: string;
			agentInstance?: string | null;
			model?: string | null;
			effort?: string | null;
			fast?: boolean | null;
			acpSessionId?: string | null;
			usage?: null;
		} | null,
	): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const row = await tx.investigation.findUnique({
				where: { id },
				select: {
					harness: true,
					agentInstance: true,
					acpSessionId: true,
					model: true,
					effort: true,
					fast: true,
					agentSessions: true,
				},
			});
			if (!row) return;
			const sessions = agentSessionsOf(row.agentSessions);
			const data = edit(sessions, row);
			if (!data) return;
			await tx.investigation.update({
				where: { id },
				data: { ...data, agentSessions: JSON.stringify(sessions) },
			});
		});
	}

	/**
	 * Where a finished run's follow-up goes and whether the recipient can take
	 * it: installed, signed in where the last check says, and the model accepted.
	 */
	async planFollowUp(
		row: {
			harness: string | null;
			agentInstance?: string | null;
			acpSessionId: string | null;
			model: string | null;
			agentSessions?: string | null;
		},
		to: RunChoice,
	): Promise<{
		route: FollowUpRoute;
		harness: HarnessId;
		agentInstance?: string;
		noReturn?: "autonomous" | "default";
		preflight: { problem: string; fix: string } | null;
	} | null> {
		const plan = followUpRoute(row, to.harness, to);
		if (!plan) return null;
		const key = sessionKey(plan.harness, plan.agentInstance);
		// A return is checked on the model its own session ran, so an agent switched Off is refused too.
		const model =
			to.model !== undefined
				? to.model
				: key === rowKey(row)
					? row.model
					: plan.route === "return"
						? (agentSessionsOf(row.agentSessions)[key]?.model ?? null)
						: undefined;
		const selection = await this.harnessService.resolveSelection({
			harness: plan.harness,
			...(model !== undefined ? { model } : {}),
		});
		return {
			...plan,
			preflight: handoffPreflight(
				plan.harness,
				selection,
				this.harnessService.checkedOutcome(key),
			),
		};
	}

	/**
	 * Every sender's way to a thread that works or has a line (#1334): the message waits in the stored
	 * line, or, with the preview off and nothing in line, goes to the live run. Null when neither takes it.
	 */
	async sendMessage(
		investigationId: string,
		said: OutgoingMessage,
		mode: "queue" | "now",
		attachments: JobAttachment[] = [],
		kind?: FollowUpKind,
		id?: string,
		context?: JobMessageContext,
		{ keepWork, ...opts }: { waitForRun?: true; keepWork?: boolean } = {},
	): Promise<MessageState> {
		// Read first: a turn that starts after the message is stored is never the one it stops.
		const turnId =
			mode === "now" ? this.askTurn(investigationId)?.turnId : null;
		const item = await this.joinLine(investigationId, said, mode, {
			attachments,
			...(context ? { context } : {}),
			...(id ? { id } : {}),
			...opts,
		});
		if (item) {
			if (mode === "now" && item.state === "waiting") {
				const cut = await this.cutIn(
					investigationId,
					item,
					said.origin,
					turnId,
					keepWork,
				);
				if (cut) return "sent";
			}
			await this.wakeLine(investigationId, madeBy(said.origin, mode));
			return "queued";
		}
		return this.tellRun(
			investigationId,
			said,
			mode,
			attachments,
			kind,
			id,
			context,
		);
	}

	/** Stores the message when the thread's line takes it, and says whether it did; it never reaches a run without one. */
	async waitInLine(
		investigationId: string,
		said: OutgoingMessage,
		id: string,
	): Promise<boolean> {
		const item = await this.joinLine(investigationId, said, "queue", {
			attachments: [],
			id,
		});
		if (item) await this.wakeLine(investigationId);
		return !!item;
	}

	/** The one decision for each send: a stored item, or null when the thread's line doesn't take it. */
	private async joinLine(
		id: string,
		said: OutgoingMessage,
		mode: OperatorMessageMode,
		with_: {
			attachments: JobAttachment[];
			context?: JobMessageContext;
			id?: string;
			opens?: ItemOpening;
			waitForRun?: true;
		},
	): Promise<QueueItem | null> {
		const queue = this.queue;
		if (!queue) return null;
		const { attachments, context, opens, waitForRun } = with_;
		const { origin } = said;
		const extras: ItemExtras = {
			...withMessage(said, { attachments, context }),
			...(opens ? { opens } : {}),
			...(waitForRun ? { waitForRun } : {}),
		};
		return this.prisma.$transaction(async (tx) => {
			const held = with_.id
				? await tx.queueItem.findUnique({ where: { id: with_.id } })
				: null;
			// Sent again by a sender that lost track of it: the line still has it.
			if (held)
				return held.state === "waiting" || held.state === "handed_over"
					? held
					: null;
			const on = (await readPreview(tx, QUEUE_PREVIEW)) === "on";
			if (
				!(await queue.takes(tx, id, on, origin.kind)) &&
				!(on && mode === "queue" && (await limitResumes(tx, id)))
			)
				return null;
			if (["person", "thread", "app"].includes(origin.kind)) {
				const n = await tx.queueItem.count({
					where: { investigationId: id, state: "waiting" },
				});
				if (n >= MAX_WAITING_MESSAGES)
					throw new FollowUpRefused(SEND_REFUSALS.queue_full());
			}
			const { item } = await queue.add(tx, {
				...(with_.id ? { id: with_.id } : {}),
				threadId: id,
				text: said.text,
				sender: origin,
				label: labelOf(said),
				...(mode === "now" ? { how: "interrupt" as const } : {}),
				...(Object.keys(extras).length ? { extras } : {}),
			});
			return item;
		});
	}

	/** The run's turn as it stands now, and with `stop` that turn ended for a Send now; null when nothing runs. */
	private askTurn(
		id: string,
		stop?: { turnId: number },
	): Parameters<RunInterruptRequest["reply"]>[0] | null {
		let state: Parameters<RunInterruptRequest["reply"]>[0] | null = null;
		this.bus.publish<RunInterruptRequest>(runInterruptTopic(id), {
			...stop,
			reply: (s) => {
				state = s;
			},
		});
		return state;
	}

	/**
	 * Stops the turn a Send now was asked for, so its message goes next. A turn that takes messages goes on
	 * instead, and gets it at its next step. It waits first in line while a question is open, and an
	 * agent's also when the line is held or another agent's Send now started the turn.
	 */
	private async cutIn(
		id: string,
		item: QueueItem,
		by: MessageOrigin,
		turnId: number | null | undefined,
		/** The person was told the work goes on: a turn that takes no message is never stopped instead. */
		keepWork = false,
	): Promise<boolean> {
		const queue = this.queue as ThreadQueue;
		const byPerson = by.kind === "person";
		if (
			!byPerson &&
			((await queue.pauseOf(id)) || (await queue.inAgentCutIn(id, this.prisma)))
		)
			return false;
		const until = clock.now() + NEXT_TURN_MS;
		let target = turnId ?? null;
		// Asked between two turns: the one that starts may have been picked before this message was stored.
		while (target === null) {
			const now = this.askTurn(id);
			if (!now || clock.now() > until) return false;
			if ((await queue.item(item.id))?.state !== "waiting") return false;
			target = now.turnId;
			if (target === null) await clock.sleep(NEXT_TURN_EVERY_MS);
		}
		const takes = this.askTurn(id)?.takes;
		const goesOn = takes ? midTurnFit(item, takes) !== "stops" : keepWork;
		if (goesOn) return false;
		return this.askTurn(id, { turnId: target })?.stopped ?? false;
	}

	/** A person's or its sender's choice on a message that waits: it goes before the line. False when it no longer waits. */
	async sendNow(
		id: string,
		itemId: string,
		by: MessageOrigin,
		keepWork = false,
	): Promise<boolean> {
		const turnId = this.askTurn(id)?.turnId;
		const item = await this.queue?.item(itemId);
		if (!item || !(await this.queue?.sendNow(id, itemId, by))) return false;
		await this.cutIn(id, item, by, turnId, keepWork);
		await this.wakeLine(id, { person: by.kind === "person" });
		return true;
	}

	/** What a stored message waits for, told to the thread that sent it; null once it no longer waits. */
	async waitsFor(itemId: string): Promise<LineWait | null> {
		const queue = this.queue;
		const item = await queue?.item(itemId);
		if (!queue || item?.state !== "waiting") return null;
		const id = item.investigationId;
		if (await queue.pauseOf(id)) return "paused";
		if (item.nowOrder === null) return "turn";
		const turn = this.askTurn(id);
		if (turn?.asking) return "question";
		if (turn?.takes && midTurnFit(item, turn.takes) === "joins")
			return "next_step";
		return (await queue.inAgentCutIn(id, this.prisma)) ? "cut_in" : "turn";
	}

	/** Whether a message just sent waits in line, rather than opening the run that starts now. */
	async waitsBehind(threadId: string, messageId: string): Promise<boolean> {
		if ((await this.queue?.item(messageId))?.state !== "waiting") return false;
		const row = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: { status: true },
		});
		if (!row || isWorkflowTerminal(row.status)) return true;
		const next = await this.prisma.$transaction(async (tx) =>
			this.queue?.next(tx, threadId, { running: false }),
		);
		return next?.id !== messageId;
	}

	/**
	 * Sends a copy of a message its agent may not have read, before what waits, also past a hold; for one
	 * its agent kept, a line asking for it. The new message's id; null when it was dealt with already.
	 */
	async sendAgain(
		id: string,
		messageId: string,
		opens?: ItemOpening,
	): Promise<string | null> {
		const copy = await this.queue?.sendAgain(id, messageId, opens);
		if (!copy) return null;
		await this.wakeLine(id, {
			person: true,
			...(opens ? { retry: true } : {}),
		});
		return copy;
	}

	/** Takes a message its agent may not have read off the thread's list; false when it was dealt with already. */
	async dismiss(id: string, messageId: string): Promise<boolean> {
		return (await this.queue?.dismiss(id, messageId)) ?? false;
	}

	/**
	 * Retry on a run that failed before its agent took the message it was for, or gave no sign of reading
	 * it: that message goes again, first, instead of a second one. The id it goes with, or null when the
	 * agent had it.
	 */
	async retryWaiting(
		id: string,
		{ to, fresh, compact }: { to: RunChoice } & FollowUpSession,
	): Promise<string | null> {
		const { queue } = this;
		const sends = await this.retryOf(id);
		if (!queue || !sends) return null;
		if (sends.what === "waiting" && sends.first.editId !== null)
			throw new FollowUpRefused(
				"This message is being edited. Save or cancel the edit first.",
			);
		const opens: ItemOpening = {
			...(Object.keys(to).length ? { to } : {}),
			...(fresh ? { fresh } : {}),
			...(compact && !compact.only ? { compact } : {}),
		};
		if (sends.what === "unread") {
			const unread = await queue.unreadOf(id, sends.jobId);
			return unread && this.sendAgain(id, unread, opens);
		}
		const { first } = sends;
		if (Object.keys(opens).length) await queue.reopen(first.id, opens);
		if (!(await queue.sendNow(id, first.id, { kind: "person" }))) return null;
		await this.wakeLine(id, { person: true, retry: true });
		return first.id;
	}

	/** What Retry on a run that is over sends, instead of "Try that again."; null for that. */
	async retryOf(
		id: string,
	): Promise<
		| { what: "unread"; jobId: string; item: QueueItem & { handedAt: Date } }
		| { what: "waiting"; first: QueueItem }
		| null
	> {
		const { queue } = this;
		if (!queue) return null;
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { id: true, payload: true, claimedAt: true },
		});
		if (!job) return null;
		const data = InvestigationJobDataSchema.safeParse(safeJson(job.payload));
		if (
			!data.success ||
			!data.data.fromQueue ||
			(job.claimedAt && (await queue.lastHandOver(job.id, job.claimedAt)))
		) {
			const item = await queue.unreadItem(id, job.id);
			return item && { what: "unread", jobId: job.id, item };
		}
		// The message this run was started for, never the next in line.
		const first = data.data.opensWith
			? await queue.item(data.data.opensWith)
			: null;
		return first?.state === "waiting" ? { what: "waiting", first } : null;
	}

	/** Whether the preview sends new messages through the stored line. */
	async usesLine(): Promise<boolean> {
		return (
			!!this.queue && (await readPreview(this.prisma, QUEUE_PREVIEW)) === "on"
		);
	}

	/** Whether a provider stop holds the thread: only its own resume or a person starts it. */
	providerStopped: (id: string) => Promise<boolean> = async () => false;

	/**
	 * Starts an idle thread whose line can go on. `person`: they sent a message now, which goes past a
	 * provider stop. `typed`: they added one to the line. `resumed`: they pressed Continue, which goes past
	 * a failed run. `failed`: its run just failed, so the line waits for a person.
	 */
	async wakeLine(id: string, by: LineCause = {}): Promise<boolean> {
		const queue = this.queue;
		if (!queue) return false;
		this.bus.publish(threadLineTopic(id), null);
		if (!(await queue.waits(id))) {
			await this.endBetweenRuns(id);
			return false;
		}
		return this.withAdmission(id, async () => {
			const row = await this.prisma.investigation.findUnique({
				where: { id },
				select: { status: true },
			});
			if (!row) return false;
			const between = row.status === "pending" && (await this.jobEnded(id));
			if (!between && !isWorkflowTerminal(row.status)) return false;
			if (!by.person && (await this.providerStopped(id))) return false;
			const first = await this.prisma.$transaction((tx) =>
				queue.next(tx, id, { running: false }),
			);
			if (!first) {
				if (between) await this.finishThread(id);
				return false;
			}
			// Nobody is told more by starting a failed thread again: it waits for a person.
			if ((row.status === "failed" || by.failed) && !by.person && !by.resumed) {
				await queue.pause(id, { kind: "system" }, "failed_run");
				return false;
			}
			const line = await queue.waiting(id);
			const picked = line
				.map((i) => extrasOf(i).opens)
				.filter((o) => o !== undefined)
				.at(-1);
			// What was picked with Retry is newer than what the messages behind it were sent with.
			const opens = (by.retry && extrasOf(first).opens) || picked;
			try {
				return await this.admitHeld(
					id,
					{ text: first.text, origin: originOf(first) },
					"queue",
					"chat",
					[],
					opens?.to ?? {},
					undefined,
					{
						fromQueue: first.id,
						...(by.person || by.typed || by.resumed ? { pressed: true } : {}),
						...(by.retry ? { retry: true } : {}),
						...(opens?.fresh ? { fresh: true } : {}),
						...(opens?.compact ? { compact: opens.compact } : {}),
					},
				);
			} catch (e) {
				if (!(e instanceof FollowUpRefused)) throw e;
				this.logger.warn(`The line of ${id} waits: ${e.message}`);
				// These clear by themselves; anything else needs a person.
				if ([FOLDER_BUSY, CHECKOUT_BUSY, STILL_FINISHING].includes(e.message))
					return false;
				await queue.pause(id, { kind: "system" }, "failed_run");
				if (between)
					await this.investigationsService.updateStatusInternal(
						id,
						"failed",
						undefined,
						e.message,
					);
				return false;
			}
		});
	}

	/** A thread kept live between two runs for a message that no longer goes: it finished with its last run. */
	private async endBetweenRuns(id: string): Promise<void> {
		const pending = () =>
			this.prisma.investigation.count({ where: { id, status: "pending" } });
		if (!(await pending())) return;
		await this.withAdmission(id, async () => {
			if ((await pending()) && !(await this.queue?.waits(id)))
				await this.finishThread(id);
		});
	}

	private async finishThread(id: string): Promise<void> {
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { status: true, finishedAt: true },
		});
		// A new thread is pending too, before its first job is stored.
		if (job?.status === "succeeded")
			await this.investigationsService.updateStatusInternal(
				id,
				"completed",
				undefined,
				undefined,
				undefined,
				job.finishedAt ? { completedAt: job.finishedAt } : undefined,
			);
	}

	/** No job of this thread runs or is about to. */
	private async jobEnded(id: string): Promise<boolean> {
		return !(await this.prisma.job.count({
			where: { investigationId: id, status: { in: ["pending", "running"] } },
		}));
	}

	/** Start-up and each beat: a line that nothing else took up goes on. */
	async wakeLines(): Promise<void> {
		for (const id of (await this.queue?.idleWithItems()) ?? [])
			await this.wakeLine(id).catch((e) =>
				this.logger.warn(
					`Could not go on with the line of ${id}: ${(e as Error).message}`,
				),
			);
	}

	/** The thread's line for its screen; empty for a thread that has none. */
	async line(thread: {
		id: string;
		status: string;
		harness: string | null;
	}): Promise<ThreadLine> {
		if (!this.queue) return { paused: null, messages: [] };
		const agent = thread.harness ? agentLabel(thread.harness) : "The agent";
		const sends =
			thread.status === "failed" ? await this.retryOf(thread.id) : null;
		// The line that asks for a kept message shows as that message, which Retry then sends again.
		const again =
			sends?.what === "unread"
				? sends.item
				: sends?.first.kind === KEPT_ASK
					? { ...sends.first, handedAt: sends.first.createdAt }
					: null;
		const resent = again && {
			...(await this.queue.shownAs(again)),
			handedAt: again.handedAt,
		};
		const sentAgain = await this.queue.sentAgain(thread.id);
		const unsure = {
			...(sentAgain.length ? { sentAgain } : {}),
			...(await unsureView(this.queue, thread.id, agent)),
			...(await handedView(this.queue, thread.id)),
			...(sends ? { retrySends: resent ? "unread" : sends.what } : {}),
			...(resent ? { resends: unreadView(resent, agent) } : {}),
		};
		// Off and empty, the screen is as before the preview: a hold shows once a message waits under it.
		if (
			!(await this.queue.waits(thread.id)) &&
			(await readPreview(this.prisma, QUEUE_PREVIEW)) !== "on"
		)
			return { paused: null, messages: [], ...unsure };
		const line = await lineView(
			this.queue,
			{ id: thread.id, status: thread.status, agent },
			!isWorkflowLive(thread.status) && (await this.providerStopped(thread.id)),
			isWorkflowLive(thread.status) ? this.askTurn(thread.id)?.takes : null,
		);
		return { ...line, ...unsure };
	}

	/** The thread each message this process took went to: a run may not have recorded it yet. */
	private readonly taken = new Map<string, string>();
	/** The message ids each thread's record held when first asked: one long read per thread and start. */
	private readonly recorded = new Map<string, Promise<Set<string>>>();

	/** A send with this id was accepted, so the same id again sends nothing. */
	tookMessage(threadId: string, messageId: string): void {
		this.taken.set(messageId, threadId);
	}

	private recordedIds(threadId: string): Promise<Set<string>> {
		const known = this.recorded.get(threadId);
		if (known) return known;
		const read = this.prisma.$queryRaw<{ id: string | null }[]>`
			SELECT DISTINCT json_extract("event", '$.messageId') AS "id"
			FROM "thread_events"
			WHERE "threadId" = ${threadId} AND instr("event", '"messageId":"') > 0`.then(
			(rows) => new Set(rows.flatMap((r) => r.id ?? [])),
		);
		this.recorded.set(threadId, read);
		read.catch(() => this.recorded.delete(threadId));
		return read;
	}

	/** What became of a message sent with this id before; null for one never taken. */
	async sentBefore(
		threadId: string,
		messageId: string,
	): Promise<"queued" | "sent" | "removed" | "elsewhere" | null> {
		const item = await this.queue?.item(messageId);
		if (item) {
			if (item.investigationId !== threadId) return "elsewhere";
			if (item.state === "taken_back") return "removed";
			return item.state === "waiting" ? "queued" : "sent";
		}
		const name = `"messageId":"${messageId}"`;
		if (
			await this.prisma.job.count({
				where: { investigationId: threadId, payload: { contains: name } },
			})
		)
			return "sent";
		const at = this.taken.get(messageId);
		if (at) return at === threadId ? "sent" : "elsewhere";
		return (await this.recordedIds(threadId)).has(messageId) ? "sent" : null;
	}

	/** Whether the thread's line still has this message, its agent has it now, or its removal can still be undone. */
	async inLine(itemId: string): Promise<boolean> {
		return (
			!!(await this.queue?.holds([itemId]))?.has(itemId) ||
			(await this.queue?.removal(itemId)) === "undoable"
		);
	}

	/** Whether the message was removed from the thread's line for good. */
	async removedFromLine(itemId: string): Promise<boolean> {
		return (await this.queue?.removal(itemId)) === "final";
	}

	/** Hand a live run an operator message; null when nothing holds the run or it stopped listening. */
	private tellRun(
		investigationId: string,
		said: OutgoingMessage,
		mode: "queue" | "now",
		attachments: JobAttachment[] = [],
		kind?: FollowUpKind,
		id?: string,
		context?: JobMessageContext,
	): MessageState {
		let state: MessageState = null;
		this.bus.publish<RunMessageRequest>(runMessageTopic(investigationId), {
			said,
			mode,
			attachments,
			...(context ? { context } : {}),
			...(kind ? { kind } : {}),
			...(id ? { id } : {}),
			reply: (s) => {
				state = s;
			},
		});
		return state;
	}

	/** The operator's answer to a live run's ask (#673 w21, #1024); null when it no longer waits. */
	answerAsk(
		investigationId: string,
		askId: string,
		answer: AskAnswer,
	): AskResult | "invalid" | null {
		let result: AskResult | "invalid" | null = null;
		this.bus.publish<RunAskRequest>(runAskTopic(investigationId), {
			askId,
			answer,
			reply: (r) => {
				result = r;
			},
		});
		return result;
	}

	/** Stop one sub-agent of a live run (#1025): false when its agent refused, null when nothing holds the run. */
	cancelSubagent(investigationId: string, sessionId: string): boolean | null {
		let result: boolean | null = null;
		this.bus.publish<RunSubagentRequest>(runSubagentTopic(investigationId), {
			sessionId,
			reply: (r) => {
				result = r;
			},
		});
		return result;
	}

	/** Edit (`text`) or withdraw (`null`) a queued message; `moved` while it is edited elsewhere, null once the run claimed it (#1024). */
	async changeQueued(
		investigationId: string,
		messageId: string,
		text: string | null,
	): Promise<"edited" | "withdrawn" | "moved" | null> {
		if (this.queue && (await this.queue.item(messageId))) {
			if (text === null) {
				if (!(await this.queue.takeBack(investigationId, messageId)))
					return null;
				await this.tellThreads(messageId, "removed");
				await this.endBetweenRuns(investigationId);
				return "withdrawn";
			}
			const saved = await this.saveEdit(investigationId, messageId, {
				editId: null,
				words: { text },
			});
			if (saved === "moved") return saved;
			return saved === "saved" ? "edited" : null;
		}
		let state: "edited" | "withdrawn" | null = null;
		this.bus.publish<RunQueueRequest>(runQueueTopic(investigationId), {
			messageId,
			text,
			reply: (s) => {
				state = s;
			},
		});
		return state;
	}

	/** PrismaLens's own waiting message gets new text, or with null goes; false once the agent has it. */
	async rewriteQueued(
		id: string,
		messageId: string,
		text: string | null,
	): Promise<boolean> {
		if (text !== null && (await this.queue?.item(messageId)))
			return !!(await this.queue?.rewrite(id, messageId, text));
		return !!(await this.changeQueued(id, messageId, text));
	}

	/** Opens a waiting message for editing: the line passes it by until the edit is saved or ended. */
	async openEdit(
		id: string,
		messageId: string,
		replaces: string | null,
	): Promise<MessageEdit | EditRefusal> {
		const item = await this.queue?.openEdit(id, messageId, replaces);
		if (!item || typeof item === "string") return item ?? "gone";
		const words = item.editDraft
			? (JSON.parse(item.editDraft) as ItemWords)
			: { ...extrasOf(item), text: item.text };
		return {
			editId: item.editId as string,
			text: words.text,
			attachments: words.attachments ?? [],
			quotes: words.quotes ?? [],
			references: words.references ?? [],
		};
	}

	/** Stores an open edit's unfinished words. */
	async keepEdit(
		id: string,
		messageId: string,
		editId: string,
		words: ItemWords,
	): Promise<"kept" | EditRefusal> {
		const item = await this.queue?.keepEdit(id, messageId, editId, words);
		return !item || typeof item === "string" ? (item ?? "gone") : "kept";
	}

	/** Ends an edit; with nothing before it on a free thread, the message goes at once. */
	async cancelEdit(
		id: string,
		messageId: string,
		editId: string,
	): Promise<"queued" | EditRefusal> {
		const item = await this.queue?.cancelEdit(id, messageId, editId);
		if (!item || typeof item === "string") return item ?? "gone";
		await this.wakeLine(id, { typed: true });
		return "queued";
	}

	/** Stores a person's edit in the message's own place; `now` also sends it, as Send now does. */
	async saveEdit(
		id: string,
		messageId: string,
		edit: {
			editId: string | null;
			words: Pick<ItemWords, "text"> & Partial<ItemWords>;
			now?: boolean;
		},
	): Promise<"saved" | EditRefusal> {
		const { editId, words, now } = edit;
		const item = await this.queue?.saveEdit(id, messageId, editId, words);
		if (!item || typeof item === "string") return item ?? "gone";
		await this.tellThreads(messageId, "edited");
		if (now) await this.sendNow(id, messageId, { kind: "person" });
		else await this.wakeLine(id, { typed: true });
		return "saved";
	}

	/** How long a message just withdrawn can be put back; null for one the stored line never held. */
	async undoTime(messageId: string): Promise<number | null> {
		return (await this.queue?.item(messageId)) ? UNDO_TAKE_BACK_MS : null;
	}

	/** Puts a message just withdrawn back where it waited; false once the time for it has passed. */
	async restoreQueued(id: string, messageId: string): Promise<boolean> {
		if (!(await this.queue?.undoTakeBack(id, messageId))) return false;
		await this.tellThreads(messageId, "restored");
		await this.wakeLine(id, { typed: true });
		return true;
	}

	/** Runs this process holds, until each one's terminal write is done: the job row can say cancelled sooner. */
	runsInFlight(): number {
		return this.dispatcher.running;
	}

	turn(threadId: string): Promise<void> | null {
		return this.dispatcher.turn(threadId);
	}

	onTurn(listener: (threadId: string) => void): void {
		this.turnListeners.push(listener);
	}

	workingCount(): number {
		return this.dispatcher.working;
	}

	/**
	 * Ask a running investigation to stop. Returns how many receivers took the request: 0 means nobody
	 * holds the run or will ever write its terminal state, so the caller must.
	 */
	async requestCancel(investigationId: string): Promise<number> {
		const receivers = this.bus.publish(runCancelTopic(investigationId), {
			kind: "cancel",
		});
		this.logger.log(
			`Published cancel for investigation ${investigationId} (${receivers} receiver(s))`,
		);
		return receivers;
	}

	/**
	 * A follow-up that ends without its run (cancelled unclaimed, or cut off by a
	 * restart) puts back the finished investigation it reopened (#752), and says so in
	 * the conversation. False when the investigation's job was not a follow-up.
	 */
	/** The boot's view of the cut-off runs, read before any boot write (#981 OBJ-006, OBJ-010). */
	private async bootContext(): Promise<BootContext> {
		const now = clock.date();
		const live = await this.prisma.investigation.findMany({
			where: { status: { in: [...LIVE_WORKFLOW_STATUSES] } },
			select: { id: true, acpSessionId: true },
		});
		const activity = new Map<string, Date>();
		const agentSeen = new Map<string, Date | null>();
		const contained = new Map<string, boolean>();
		const keep = new Set<string>();
		for (const { id, acpSessionId } of live) {
			const seen = await this.lastActivity(id);
			activity.set(id, seen.at);
			agentSeen.set(id, seen.agent);
			const gone = await this.previousGone(id, acpSessionId);
			contained.set(id, gone);
			if (!gone) keep.add(id);
		}
		const prev = this.lifecycle?.lastRestart()?.previous ?? null;
		const last = await this.restartSummary().catch(() => null);
		const bootLoop =
			!!prev &&
			prev.lastAliveAt.getTime() - prev.startedAt.getTime() < BOOT_LOOP_MS &&
			!!last &&
			last.resumed.length > 0 &&
			Date.parse(last.at) >= prev.startedAt.getTime() - 5_000;
		const latest = Math.max(
			0,
			...[...activity.values()].map((d) => d.getTime()),
		);
		return {
			now,
			stoppedAt: prev?.lastAliveAt ?? (latest ? new Date(latest) : now),
			bootLoop,
			enabled: await this.harnessService.resumeAfterRestart().catch(() => true),
			activity,
			agentSeen,
			contained,
			keep,
			resumed: [],
			skipped: [],
		};
	}

	/** The threads whose person was told PrismaLens can't tell if the old agent stopped, for which turn and when. */
	private readonly toldOfDoubt = new Map<
		string,
		{ turn: string | null; at: number }
	>();

	/** Whether the agent a stop left behind is provably gone, killing what is left of it first. */
	async previousGone(
		id: string,
		acpSessionId: string | null,
		signal?: AbortSignal,
	): Promise<boolean> {
		const verdict = await this.containment(id, acpSessionId, signal);
		if (!verdict.gone)
			this.logger.warn(
				`The agent of run ${id} is not proven gone: ${verdict.why}`,
			);
		return verdict.gone;
	}

	/**
	 * Refuses while the agent from before a restart may still work in the thread's folder. With its
	 * record lost, nothing here can ever tell, so the person's next try goes ahead once they were told.
	 */
	private async requireGone(
		id: string,
		row: {
			acpSessionId: string | null;
			cutTurnId: string | null;
		},
		agent: string,
		then: "Send" | "Resume",
		by: "person" | "app" | "prismalens",
	): Promise<void> {
		if (await this.previousGone(id, row.acpSessionId)) return;
		if (typeof receiptAt(runDirFor(id)) !== "string")
			throw new FollowUpRefused(
				`${agent} from before the restart may still be running. ${then} ${then === "Send" ? "again " : ""}once it has stopped.`,
			);
		const person = by === "person";
		const told = this.toldOfDoubt.get(id);
		const known = told?.turn === row.cutTurnId;
		if (person && known && clock.now() - told.at >= READ_MS) {
			this.toldOfDoubt.delete(id);
			return;
		}
		if (person && !known)
			this.toldOfDoubt.set(id, { turn: row.cutTurnId, at: clock.now() });
		throw new FollowUpRefused(
			`PrismaLens can't tell whether ${agent} from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. ${by === "app" ? "Only the user can go ahead: ask them to send a message in this thread in PrismaLens." : `${then} again to go ahead.`}`,
		);
	}

	private async containment(
		id: string,
		acpSessionId: string | null,
		signal?: AbortSignal,
	): Promise<Containment> {
		const receipt = receiptAt(runDirFor(id));
		// A session means an agent was spawned; with no receipt for it nothing proves it gone (#981 OBJ-010).
		if (typeof receipt === "string")
			return acpSessionId && !machineRestarted(runDirFor(id))
				? {
						gone: false,
						why: receipt === "missing" ? "no-receipt" : "unreadable-receipt",
					}
				: { gone: true };
		return containPrevious(receipt, undefined, signal).catch(
			(): Containment => ({ gone: false, why: "listing-failed" }),
		);
	}

	/** The job opened its own session: a recovery loads it, never the fork or handoff it came from. */
	private async ownSession(id: string): Promise<boolean> {
		const [inv, job] = await Promise.all([
			this.prisma.investigation.findUnique({
				where: { id },
				select: { acpSessionId: true },
			}),
			this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { claimedAt: true },
			}),
		]);
		if (!inv?.acpSessionId || !job?.claimedAt) return false;
		const prompted = await this.prisma.investigationEvent.count({
			where: {
				investigationId: id,
				createdAt: { gte: job.claimedAt },
				event: { contains: '"kind":"turn_input"' },
			},
		});
		return prompted > 0;
	}

	/**
	 * When the run's agent last did something: its newest step, tool result, ask or
	 * report. PrismaLens's own lines (a restart message, a refusal) never count; with
	 * none, when its job was claimed or the run was made, never the boot clock (#981 OBJ-006).
	 */
	private async lastActivity(
		id: string,
	): Promise<{ agent: Date | null; at: Date }> {
		const last = await this.prisma.investigationEvent.findFirst({
			where: {
				investigationId: id,
				foldedBy: null,
				OR: AGENT_KINDS.map((k) => ({ event: { contains: `"kind":"${k}"` } })),
			},
			orderBy: { createdAt: "desc" },
			select: { createdAt: true },
		});
		const [job, inv] = await Promise.all([
			this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { claimedAt: true },
			}),
			this.prisma.investigation.findUnique({
				where: { id },
				select: { createdAt: true },
			}),
		]);
		const agent = last?.createdAt ?? null;
		return {
			agent,
			at: agent ?? job?.claimedAt ?? inv?.createdAt ?? new Date(0),
		};
	}

	/**
	 * Takes up a cut-off run in one transaction with ending its turn (#981 OBJ-001):
	 * true when re-armed, the reason when it is left for the operator, null when its
	 * turn had already finished and it is settled as before.
	 */
	private async tryRecover(
		id: string,
		boot: BootContext,
	): Promise<true | string | null> {
		const found = await this.recoverable(id);
		if (!found) return null;
		const { inv, job, original, turn } = found;
		if (await this.finishedTurn(id, job.claimedAt)) return null;
		if (appOf(original)) return APP_TURN_CUT;
		const prior = original.resume?.restart;
		// A recovery's age runs from the agent's last own event; a new claim never resets it (#981 OBJ-006).
		const lastActivityAt = prior
			? new Date(
					Math.max(
						Date.parse(prior.lastActivityAt),
						boot.agentSeen.get(id)?.getTime() ?? 0,
					),
				)
			: (boot.activity.get(id) ?? boot.now);
		// No prompt went out: nothing took effect and the message is on no event yet, so the turn runs
		// again as it was. A note would hold the person's words only as a quote.
		const unsent = !prior && !(await this.promptSent(id));
		const retries = original.turn?.retries ?? 0;
		const attempt = (unsent ? retries : (prior?.attempt ?? 0)) + 1;
		// An interrupted switch still goes to the agent its job chose (#1168).
		const plan = await this.planFollowUp(inv, original.resume?.to ?? {});
		const reason = notResumedReason({
			enabled: boot.enabled,
			now: boot.now,
			lastActivityAt,
			attempt,
			bootLoop: boot.bootLoop,
			contained: boot.contained.get(id) ?? true,
			agent: agentLabel(plan?.harness ?? inv.harness),
			preflight: !plan
				? "it names no agent to resume in."
				: plan.preflight
					? `${plan.preflight.problem} ${plan.preflight.fix}`
					: null,
		});
		if (reason || !plan) return reason ?? "it names no agent to resume in.";
		const data: InvestigationJobData = unsent
			? {
					...original,
					turn: {
						...original.turn,
						id: turnIdOf(job.payload, id),
						retries: attempt,
					},
				}
			: recoveryPayload(
					original,
					plan,
					{
						attempt,
						// A crash's last heartbeat can be a minute early; the run's own last event bounds the stop (#981).
						stoppedAt: new Date(
							Math.max(boot.stoppedAt.getTime(), lastActivityAt.getTime()),
						).toISOString(),
						lastActivityAt: lastActivityAt.toISOString(),
						by: "auto",
					},
					await this.ownSession(id),
				);
		const admitted = await this.rearm(id, turn, data, boot.now, "live");
		if (!admitted) return "it changed while PrismaLens was starting.";
		boot.keep.add(id);
		boot.resumed.push(id);
		this.streamRelay.attach(id);
		return true;
	}

	/** Refuses, before anything is said of it, to continue the turn of an app that may not have it run any more. */
	async requireAppStillIn(id: string): Promise<void> {
		await this.prisma.$transaction((tx) => this.continuedApp(tx, id));
	}

	/** The app whose turn the thread's last job was; throws when PrismaLens may not continue it by itself. */
	private async continuedApp(
		tx: Prisma.TransactionClient,
		id: string,
	): Promise<string | null> {
		const job = await tx.job.findUnique({
			where: { investigationId: id },
			select: { payload: true },
		});
		const app = job && jobApp(job.payload);
		const refused = app && (await this.appRefusal(tx, app, id));
		if (refused) throw new AppGone(refused);
		return app;
	}

	/** The run, its job and the turn the job was running; null when there is nothing to take up. */
	private async recoverable(id: string) {
		const inv = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				kind: true,
				harness: true,
				agentInstance: true,
				model: true,
				acpSessionId: true,
				agentSessions: true,
				status: true,
				endReason: true,
				cutTurnId: true,
			},
		});
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { id: true, payload: true, claimedAt: true, priority: true },
		});
		if (!inv || !job) return null;
		const parsed = InvestigationJobDataSchema.safeParse(safeJson(job.payload));
		if (!parsed.success) return null;
		const stored = parsed.data;
		const turn = "answer" as const;
		const last = job.claimedAt
			? await this.queue?.lastHandOver(job.id, job.claimedAt)
			: null;
		if (!last) return { inv, job, stored, original: stored, cut: null, turn };
		const overAt = last.overAt ?? (await this.settleReceived(id, job.id, last));
		if (overAt) {
			const direct = await this.cutDirect(id, last.turnSeq, stored);
			if (direct)
				return { inv, job, stored, original: direct, cut: null, turn };
			const [next] = (await this.queue?.waiting(id)) ?? [];
			const original = jobFrom(stored, {
				overAt,
				origin: next ? originOf(next) : { kind: "system" },
			});
			return { inv, job, stored, original, cut: null, turn };
		}
		const cut = last.item.id;
		// The job already sends this one, with whatever went with it: a note, a draft.
		const original =
			stored.resume?.messageId === cut
				? stored
				: jobFrom(stored, { cut: await this.lineOfItem(last.item) });
		return { inv, job, stored, original, cut, turn };
	}

	/**
	 * The agent's receipt of a message is stored before the queue's record of the turn's end. A stop
	 * between them left the message open though the agent read it: its turn ends here.
	 */
	private async settleReceived(
		id: string,
		jobId: string,
		last: { item: QueueItem; turnSeq: number | null },
	): Promise<Date | null> {
		const { turnSeq } = last;
		if (turnSeq === null) return null;
		const receipt = (
			await this.investigationsService.allEvents(id, ["message_received"])
		).find(
			(e) =>
				e.kind === "message_received" &&
				e.seq > turnSeq &&
				e.messageIds.includes(last.item.id),
		);
		if (!receipt) return null;
		await this.queue?.ended({ jobId, turnSeq }, "done");
		return new Date(receipt.ts);
	}

	/**
	 * The job as it sends again what the agent was given past the queue, once the queue's own turn
	 * `since` had ended; null when nothing was, or the agent's receipt of it is stored.
	 */
	private async cutDirect(
		id: string,
		since: number | null,
		stored: InvestigationJobData,
	): Promise<InvestigationJobData | null> {
		const sent = since === null ? null : await this.refusedPrompt(id);
		if (since === null || !sent?.carried.length) return null;
		const { events, input, carried } = sent;
		const later = events.some(
			(e) => e.kind === "turn_input" && e.seq >= since && e.seq < input.seq,
		);
		const read = events.some(
			(e) => e.kind === "message_received" && e.seq > input.seq,
		);
		const ids = carried.flatMap((m) => m.messageId ?? []);
		if (!later || read || (await this.cameFromQueue(ids))) return null;
		const base = jobFrom(stored, { cut: fromSystem("") });
		if (!base.resume) return null;
		const resume = await this.resendRefused(id, base.resume, sent, base);
		return {
			...base,
			resume: {
				...resume,
				...(ids.length === 1 ? { messageId: ids[0] } : {}),
				...(ids.length > 1 ? { delivers: ids } : {}),
			},
		};
	}

	private lineOfItem(item: QueueItem): Promise<SteerLine> {
		return lineOf(item, async (input, id) => this.composeContext?.(input, id));
	}

	/** The queued message a usage limit cut on this thread, as it goes again; null when none is. */
	async cutByLimit(id: string): Promise<SteerLine | null> {
		const item = await this.queue?.cutByLimit(id);
		return item ? this.lineOfItem(item) : null;
	}

	/** Whether the thread's queue once held one of these messages; one that started its run itself never waited there. */
	async cameFromQueue(ids: string[]): Promise<boolean> {
		if (!ids.length) return false;
		return (
			(await this.prisma.queueItem.count({
				where: { id: { in: ids }, kind: "message" },
			})) > 0
		);
	}

	/** A turn whose end the run had already recorded before the stop is not re-run (#981 OBJ-004). */
	private async finishedTurn(id: string, since: Date | null): Promise<boolean> {
		if (!since) return false;
		const ends = await this.prisma.investigationEvent.count({
			where: {
				investigationId: id,
				createdAt: { gte: since },
				event: { contains: '"kind":"branch_done"' },
			},
		});
		return ends > 0;
	}

	/** Whether the agent took this turn's message: the run records it delivered as it sends it. */
	private async messageTaken(id: string, since: Date | null): Promise<boolean> {
		if (!since) return false;
		const taken = await this.prisma.investigationEvent.count({
			where: {
				investigationId: id,
				createdAt: { gte: since },
				AND: [
					{ event: { contains: '"kind":"operator_message"' } },
					{ event: { contains: '"delivered":true' } },
				],
			},
		});
		return taken > 0;
	}

	/**
	 * The row goes pending and its job is re-armed in one transaction, so a crash
	 * between them leaves either the cut-off run or a pending recovery, never neither.
	 */
	private async rearm(
		id: string,
		turn: "answer",
		data: InvestigationJobData,
		runAt: Date,
		from: "live" | { cut: string; auto?: boolean },
	): Promise<boolean> {
		return this.withAdmission(id, () =>
			this.rearmHeld(id, turn, data, runAt, from),
		);
	}

	private async rearmHeld(
		id: string,
		turn: "answer",
		data: InvestigationJobData,
		runAt: Date,
		from: "live" | { cut: string; auto?: boolean },
	): Promise<boolean> {
		const eligible =
			from === "live"
				? { id, status: { in: [...LIVE_WORKFLOW_STATUSES] } }
				: {
						id,
						cutTurnId: from.cut,
						status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
					};
		const current = await this.prisma.investigation.findUnique({
			where: eligible,
			select: { repositoryId: true },
		});
		if (!current) return false;
		const checkouts = await this.borrowedCheckouts(id, current.repositoryId);
		await this.requireWorktrees(id);
		for (const path of checkouts) await this.freeCheckout(path);
		await this.store.waitForFinish(id);
		return this.prisma.$transaction(async (tx) => {
			const own = await tx.investigation.findUnique({
				where: { id },
				select: {
					id: true,
					repositoryId: true,
					scheduleId: true,
					agentInstance: true,
				},
			});
			const to = data.resume?.to;
			const gone = await missingInstance(
				tx,
				to?.harness || to?.agentInstance
					? to.agentInstance
					: own?.agentInstance,
			);
			if (gone) throw new FollowUpRefused(gone);
			if (own?.repositoryId && (await folderBusy(tx, own.repositoryId, id)))
				throw new FollowUpRefused(FOLDER_BUSY);
			if (from !== "live" && from.auto) await this.continuedApp(tx, id);
			// A cut on an ended row admits like a new message: one live run per schedule.
			if (from !== "live" && own && sharesAdmission(own)) {
				const other = await tx.investigation.findFirst({
					where: {
						...runScope(own),
						id: { not: id },
						status: { in: [...LIVE_WORKFLOW_STATUSES] },
					},
					orderBy: { createdAt: "desc" },
					select: { createdAt: true },
				});
				if (other) {
					const n = await tx.investigation.count({
						where: { ...runScope(own), createdAt: { lte: other.createdAt } },
					});
					throw new FollowUpRefused(
						`Run #${n} is working; message it or stop it.`,
					);
				}
			}
			const { count } = await tx.investigation.updateMany({
				where: eligible,
				data: {
					status: "pending",
					completedAt: null,
					error: null,
					stopRequestedAt: null,
					stoppedBy: null,
					endReason: "interrupted",
					liveTurn: turn,
					cutTurnId: null,
					cutCause: null,
				},
			});
			if (count === 0) return false;
			// After the compare-and-set, so a refused Resume commits no lease.
			await this.leaseIn(tx, checkouts, id);
			// The cut turn runs again, so the hold its end put on the line is over; a Stop's stays.
			if (from !== "live" && !from.auto)
				await this.queue?.endFailedHold(tx, id);
			// A scheduled job stays one, so it still counts against the scheduled slot.
			const prev = await tx.job.findUnique({
				where: { investigationId: id },
				select: { kind: true, priority: true },
			});
			const scheduled = prev?.kind === SCHEDULED_KIND;
			await new PrismaJobStore(tx.job as unknown as JobDelegate).enqueue({
				investigationId: id,
				payload: JSON.stringify(data),
				priority: scheduled
					? prev.priority
					: (PRIORITY_ORDER[data.priority ?? "normal"] ?? 3),
				runAt,
				...(scheduled ? { kind: SCHEDULED_KIND } : {}),
			});
			return true;
		}, FOLDER_TX);
	}

	/**
	 * A recovery an earlier boot re-armed but never started is checked again against
	 * this boot's rules before it may run (#981 OBJ-013).
	 */
	/** True once every pending recovery is checked, refused or parked; false leaves dispatch held. */
	private async checkRecoveries(boot: BootContext): Promise<boolean> {
		try {
			return await this.revalidateRecoveries(boot);
		} catch (e) {
			this.logger.warn(
				`Could not re-check recoveries left pending; holding them for the next start: ${(e as Error).message}`,
			);
			return this.holdRecoveries({ except: boot.resumed }).then(
				() => true,
				() => false,
			);
		}
	}

	private async revalidateRecoveries(boot: BootContext): Promise<boolean> {
		let settled = true;
		const pending = await this.prisma.job.findMany({
			where: { status: "pending" },
			select: { investigationId: true, payload: true },
		});
		for (const job of pending) {
			const id = job.investigationId;
			const resume = jobResume(job.payload);
			const restart = resume?.restart;
			if (!resume || !restart || boot.resumed.includes(id)) continue;
			if (boot.skipped.some((s) => s.id === id)) continue;
			// Fail closed: a check that cannot run refuses the recovery (#981 OBJ-013).
			const reason =
				restart.by === "auto" && jobApp(job.payload)
					? APP_TURN_CUT
					: await this.recheck(id, restart, boot, resume.to).catch(
							(e: Error) =>
								`the check before resuming could not run: ${e.message}`,
						);
			if (reason === null) {
				await this.prisma.job.updateMany({
					where: { investigationId: id, status: "pending" },
					data: { runAt: boot.now },
				});
				boot.keep.add(id);
				boot.resumed.push(id);
				this.streamRelay.attach(id);
				continue;
			}
			boot.keep.add(id);
			const landed = await this.refuseRecovery(
				id,
				resume,
				reason,
				job.payload,
			).then(
				() => true,
				(e: Error) => {
					this.logger.warn(
						`Could not refuse recovery ${id}; holding it for the next start: ${e.message}`,
					);
					return this.holdRecoveries({ id }).then(
						() => true,
						() => false,
					);
				},
			);
			// Handled only once its refusal or parking is written; a retry checks it again (#981 OBJ-013).
			if (landed) boot.skipped.push({ id, reason });
			else settled = false;
		}
		return settled;
	}

	/**
	 * A recovery this boot could not check is parked, never run: its job waits past any
	 * real time, and the next start checks it again (#981 OBJ-013).
	 */
	private async holdRecoveries(
		only: { id: string } | { except: string[] },
	): Promise<void> {
		await this.prisma.job.updateMany({
			where: {
				status: "pending",
				payload: { contains: '"restart":{' },
				investigationId: "id" in only ? only.id : { notIn: only.except },
			},
			data: { runAt: HELD_UNTIL },
		});
	}

	/** Null when a recovery re-armed by an earlier boot may still run; else why not. */
	private async recheck(
		id: string,
		restart: RestartRecovery,
		boot: BootContext,
		to: RunChoice = {},
	): Promise<string | null> {
		const inv = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				harness: true,
				agentInstance: true,
				model: true,
				acpSessionId: true,
				agentSessions: true,
				status: true,
			},
		});
		if (!inv || !LIVE_WORKFLOW_STATUSES.includes(inv.status as never))
			return "the run had already ended.";
		// An interrupted switch still goes to the agent its job chose (#1168).
		const plan = await this.planFollowUp(inv, to);
		return notResumedReason({
			now: boot.now,
			// The activity carried from the boot that re-armed it; a refusal's own writes never refresh it.
			// The day limit is for automatic recovery: a Resume the user clicked has no age.
			lastActivityAt:
				restart.by === "operator" ? boot.now : new Date(restart.lastActivityAt),
			// The setting and the cap stop automatic continuations; one the user clicked is theirs to start.
			enabled: boot.enabled || restart.by === "operator",
			attempt: restart.by === "operator" ? 1 : restart.attempt,
			bootLoop: boot.bootLoop,
			contained: boot.contained.get(id) ?? true,
			agent: agentLabel(plan?.harness ?? inv.harness),
			preflight: !plan
				? "it names no agent to resume in."
				: plan.preflight
					? `${plan.preflight.problem} ${plan.preflight.fix}`
					: null,
		});
	}

	/** The row's standing and its job end together, so a crash between them cannot run it (#981 OBJ-013). */
	private async refuseRecovery(
		id: string,
		resume: NonNullable<InvestigationJobData["resume"]>,
		reason: string,
		payload: string,
	): Promise<void> {
		const failed = resume.restore.status === "failed";
		await this.prisma.$transaction(async (tx) => {
			await this.investigationsService.putBackStopper(
				id,
				resume.restore.stoppedBy,
				tx,
			);
			await tx.investigation.updateMany({
				where: { id, status: { in: [...LIVE_WORKFLOW_STATUSES] } },
				data: refusedRecovery(id, resume, reason, payload),
			});
			await new PrismaJobStore(
				tx.job as unknown as JobDelegate,
			).cancelIfPending(id);
		});
		// A cut-off recovery may have left its folder still missing.
		if (!failed) await this.noteMissingWorktrees(id);
		try {
			const seq = (await this.investigationsService.lastEventSeq(id)) + 1;
			await this.investigationsService.appendEvents(
				id,
				followUpNotDelivered(
					id,
					seq,
					resume,
					`${FOLLOW_UP_CUT} ${NOT_RESUMED}${reason}`,
				),
			);
		} catch (e) {
			this.logger.warn(
				`Could not record the refused recovery in the conversation: ${(e as Error).message}`,
			);
		}
	}

	private async writeRestartSummary(boot: BootContext): Promise<void> {
		const ids = [...boot.resumed, ...boot.skipped.map((s) => s.id)];
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: ids } },
			select: { id: true, title: true },
		});
		const ref = (id: string) => {
			const r = rows.find((x) => x.id === id);
			return {
				investigationId: id,
				title: r?.title ?? "",
			};
		};
		const summary: NonNullable<RestartSummary> = {
			at: boot.now.toISOString(),
			stoppedAt: this.lifecycle?.lastRestart()?.previous
				? boot.stoppedAt.toISOString()
				: null,
			resumed: boot.resumed.map(ref),
			skipped: boot.skipped.map((s) => ({ ...ref(s.id), reason: s.reason })),
		};
		await this.prisma.setting.upsert({
			where: { key: RESTART_SUMMARY_KEY },
			update: { value: JSON.stringify(summary), type: "json" },
			create: {
				key: RESTART_SUMMARY_KEY,
				value: JSON.stringify(summary),
				type: "json",
				category: "general",
			},
		});
	}

	/** What the last start did with the runs a stop cut off (#981). */
	async restartSummary(): Promise<RestartSummary> {
		const row = await this.prisma.setting.findUnique({
			where: { key: RESTART_SUMMARY_KEY },
		});
		if (!row) return null;
		try {
			return JSON.parse(row.value) as RestartSummary;
		} catch {
			return null;
		}
	}

	/** Resume, pressed on a run a restart cut off that PrismaLens left for the operator (#981). */
	/** Resume, pressed on a turn an interruption cut (#981, #1334 L3). */
	async resumeInterrupted(
		id: string,
		turnId: string,
		skip = false,
	): Promise<void> {
		const stored = (
			await this.prisma.investigation.findUnique({
				where: { id },
				select: { cutCause: true },
			})
		)?.cutCause;
		if (skip && stored !== "provider")
			throw new FollowUpRefused(SKIP_NOT_PROVIDER);
		if (skip) return this.skipCut(id, turnId);
		// Its prompt never went out (a session that never reopened, a sign-in refused before it):
		// the turn runs again as it was. A sign-in that lapsed after it continues instead.
		if (
			stored === "reopen" ||
			(stored === "sign_in" && !(await this.promptSent(id)))
		)
			return this.rerunCut(id, turnId);
		if ((stored ?? "restart") === "restart" && !(await this.promptSent(id))) {
			const found = await this.recoverable(id);
			// A cut recovery keeps its note: its message is on the turn it continues.
			if (found && !found.original.resume?.restart) {
				await this.requireGone(
					id,
					found.inv,
					agentLabel(found.inv.harness),
					"Resume",
					"person",
				);
				return this.rerunCut(id, turnId);
			}
		}
		// A refused job's own first message, with no tool run, runs again as it was (#1334 L3-03).
		// A thread's first message so reruns in a new session, never the saved one: that holds
		// only the refusal, and a refusal is answered with a context reset.
		if (stored === "provider") {
			const refused = await this.refusedPrompt(id);
			if (!refused || (!refused.later && !refused.toolRan))
				return this.rerunCut(id, turnId);
		}
		const cause =
			stored === "agent_exit" || stored === "provider" || stored === "sign_in"
				? stored
				: "restart";
		// A Resume of an agent exit authorizes one continuation: it counts on from the turn's
		// last attempt, so a capped turn is not continued again on its own after that click.
		await this.continueCut(id, turnId, {
			by: "operator",
			cause,
			attempt: cause === "agent_exit" ? "next" : 1,
		});
	}

	/** Whether the run's last claim sent a prompt; with no claim on record it counts as sent. */
	private async promptSent(id: string): Promise<boolean> {
		const [job, inv] = await Promise.all([
			this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { claimedAt: true },
			}),
			this.prisma.investigation.findUnique({
				where: { id },
				select: { eventsLost: true },
			}),
		]);
		// Lost events may include its turn_input: a warned continuation is safe, a bare resend may repeat it.
		if (!job?.claimedAt || inv?.eventsLost) return true;
		const stored = (...kinds: string[]) =>
			this.prisma.investigationEvent.count({
				where: {
					investigationId: id,
					createdAt: { gte: job.claimedAt as Date },
					AND: kinds.map((k) => ({ event: { contains: k } })),
				},
			});
		if ((await stored('"kind":"turn_input"')) > 0) return true;
		// A run that ended in order says so itself: its message is stored as not delivered.
		if ((await stored('"kind":"operator_message"', '"delivered":false')) > 0)
			return false;
		// The body is stored before the prompt goes out; a kill may lose the event that follows it.
		return (
			(await this.prisma.turnInput.count({
				where: { investigationId: id, createdAt: { gte: job.claimedAt } },
			})) > 0
		);
	}

	/** Continues the cut turn `turnId` once: the compare-and-set in `rearm` admits one caller. */
	private async continueCut(
		id: string,
		turnId: string,
		how: Pick<RestartRecovery, "by"> & {
			cause: "restart" | "agent_exit" | "provider" | "sign_in";
			attempt: number | "next";
		},
	): Promise<void> {
		const found = await this.recoverable(id);
		if (!found || found.inv.cutTurnId !== turnId)
			throw new FollowUpRefused(await this.cutRefusal(id, turnId));
		const { inv, original, cut, turn } = found;
		const plan = await this.planFollowUp(inv, original.resume?.to ?? {});
		if (!plan) throw new FollowUpRefused("Pick an agent to continue in.");
		// An agent that exited on its own ended its run, and the run's teardown ended its tree.
		if (how.cause === "restart")
			await this.requireGone(
				id,
				inv,
				agentLabel(plan.harness),
				"Resume",
				how.by === "operator" ? "person" : "prismalens",
			);
		if (plan.preflight)
			throw new FollowUpRefused(
				`${plan.preflight.problem} ${plan.preflight.fix}`,
			);
		const now = clock.date();
		const last = (await this.lastActivity(id)).at;
		const data = recoveryPayload(
			original,
			plan,
			{
				attempt:
					how.attempt === "next"
						? (original.resume?.restart?.attempt ?? 0) + 1
						: how.attempt,
				stoppedAt: (how.cause === "agent_exit" ? now : last).toISOString(),
				lastActivityAt: last.toISOString(),
				by: how.by,
				...(how.cause !== "restart" ? { cause: how.cause } : {}),
			},
			await this.ownSession(id),
		);
		// A later refused prompt goes again as it was sent; after a tool ran, a note carries on
		// without it, since the prompt may have taken effect (#1334 OBJ-013).
		if (how.cause === "provider" && data.resume) {
			const refused = await this.refusedPrompt(id);
			if (refused?.toolRan) {
				const {
					messageId: _m,
					wakeId: _w,
					delivers: _d,
					attachments: _a,
					context: _c,
					parts: _p,
					asSent: _s,
					restart,
					...kept
				} = data.resume;
				data.resume = {
					...kept,
					text: CONTINUE_TEXT,
					origin: { kind: "system" },
					// Still that message's turn, so a limit met now finds it.
					...(cut ? { messageId: cut } : {}),
					...(restart ? { restart: { ...restart, toolRan: true } } : {}),
				};
			} else if (refused && !cut)
				data.resume = await this.resendRefused(
					id,
					data.resume,
					refused,
					original,
				);
		}
		// The note quotes the message whose prompt the lapse ended, not the job's first one.
		if (how.cause === "sign_in" && data.resume && !cut) {
			const refused = await this.refusedPrompt(id);
			if (refused?.later)
				data.resume = await this.resendRefused(
					id,
					data.resume,
					refused,
					original,
				);
		}
		// A fresh id, so a later cut of it never matches a stale tab; `from` tells a duplicate click.
		data.turn = { id: randomUUID(), retries: 0, from: turnId };
		const auto = how.by === "auto";
		if (!(await this.rearm(id, turn, data, now, { cut: turnId, auto })))
			throw new FollowUpRefused(await this.cutRefusal(id, turnId));
		this.streamRelay.attach(id);
		void this.dispatcher.tick();
	}

	/**
	 * An agent that exited mid-turn (#1334 L3-05): a turn whose prompt was never sent is
	 * retried in place; any other is cut and continued once more with the #1334 warning,
	 * up to RESTART_ATTEMPT_CAP continuations of that turn.
	 */
	private async afterAgentExit(
		claimed: ClaimedJob,
		outcome: RunOutcome,
	): Promise<void> {
		const id = claimed.investigationId;
		if (outcome.outcome !== "failed" || !AGENT_EXIT.test(outcome.error ?? ""))
			return;
		// An agent that exits on its provider's refusal (a rejected key, a spent limit) or on its own
		// sign-in would only meet it again; `afterPromptRefused` cuts the sign-in for Resume.
		if (classifyFailure(outcome.error) || agentSignedOut(outcome.error)) return;
		const parsed = InvestigationJobDataSchema.safeParse(
			safeJson(claimed.payload),
		);
		if (!parsed.success) return;
		const original = parsed.data;
		const turnId = turnIdOf(claimed.payload, id);
		const retries = original.turn?.retries ?? 0;
		const agent = agentLabel(
			(original.resume?.to?.harness ??
				original.harness ??
				"opencode") as HarnessId,
		);
		// Serialized with a new message's admission: the cut and its marker are written only
		// while this claim's turn is still the run's last one.
		const cut = await this.withAdmission(id, async () => {
			const row = await this.prisma.investigation.findUnique({
				where: { id },
				select: { status: true, stopRequestedAt: true },
			});
			const job = await this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { id: true, status: true, payload: true, claimedAt: true },
			});
			if (
				!row ||
				row.stopRequestedAt ||
				isWorkflowLive(row.status as WorkflowStatus) ||
				job?.id !== claimed.id ||
				job.status === "pending" ||
				job.status === "running" ||
				turnIdOf(job.payload, id) !== turnId
			)
				return null;
			const prompted = job.claimedAt
				? await this.prisma.investigationEvent.count({
						where: {
							investigationId: id,
							createdAt: { gte: job.claimedAt },
							event: { contains: '"kind":"turn_input"' },
						},
					})
				: 1;
			const attempt = (original.resume?.restart?.attempt ?? 0) + 1;
			const capped =
				prompted === 0
					? retries >= RESTART_ATTEMPT_CAP
					: attempt > RESTART_ATTEMPT_CAP;
			const { count } = await this.prisma.investigation.updateMany({
				where: { id, status: { notIn: [...LIVE_WORKFLOW_STATUSES] } },
				data: {
					cutTurnId: turnId,
					cutCause: "agent_exit",
					...(capped
						? {
								error:
									prompted === 0
										? `${NOT_RESUMED}${agent} exited while opening its session ${RESTART_ATTEMPT_CAP + 1} times, so PrismaLens stopped trying.`
										: `${NOT_RESUMED}${agent} exited during each of the last ${RESTART_ATTEMPT_CAP} continuations of this turn, so PrismaLens stopped trying.`,
							}
						: {}),
				},
			});
			if (count === 0) return null;
			if (prompted > 0 && !capped)
				await this.markInterrupted(id, turnId, "agent_exit");
			return { prompted, attempt, capped };
		});
		// Closing: the cut stands for Resume, and no agent starts after dispatch stops.
		if (!cut || cut.capped || this.dispatcher.isStopped) return;
		// No prompt went out: nothing can have taken effect, so the same turn runs again as it was.
		if (cut.prompted === 0) {
			const found = await this.recoverable(id);
			if (!found) return;
			const data = {
				...original,
				turn: { ...original.turn, id: turnId, retries: retries + 1 },
			};
			if (
				await this.rearm(id, found.turn, data, clock.date(), {
					cut: turnId,
					auto: true,
				}).catch((e: unknown) => {
					if (e instanceof AppGone) return false;
					throw e;
				})
			) {
				this.streamRelay.attach(id);
				void this.dispatcher.tick();
			}
			return;
		}
		await this.continueCut(id, turnId, {
			by: "auto",
			cause: "agent_exit",
			attempt: cut.attempt,
		}).catch((e: unknown) => {
			if (!(e instanceof FollowUpRefused)) throw e;
			this.logger.warn(
				`Did not continue run ${id} after its agent exited: ${e.message}`,
			);
		});
	}

	/**
	 * Sets a provider-refused turn aside (#1334 L3-03) and carries on without it: a fork just
	 * before its message where the agent offers one, else a fresh handoff over what came
	 * before it. Its rows stay in the transcript, and no file is reverted.
	 */
	private async skipCut(id: string, turnId: string): Promise<void> {
		await this.withAdmission(id, async () => {
			const found = await this.recoverable(id);
			if (found?.inv.cutTurnId !== turnId)
				throw new FollowUpRefused(await this.cutRefusal(id, turnId));
			const { inv } = found;
			const refused = await this.refusedPrompt(id);
			const through = refused?.events.at(-1);
			if (!refused || !through) throw new FollowUpRefused(NO_CUT);
			if (refused.first) throw new FollowUpRefused(SKIP_FIRST_PROMPT);
			const fromSeq = refused.setAsideFrom;
			const source = refused.events.find((e) => e.seq === fromSeq);
			const at =
				source?.kind === "operator_message"
					? forkSource(inv, refused.events, source.seq, source.branchId)
					: { fork: null };
			// The marker commits with the admission (`setAsideTurn`): every later seed leaves the range out.
			const ok = await this.admitHeld(
				id,
				fromSystem(SKIP_NOTE),
				"queue",
				"chat",
				[],
				{},
				undefined,
				{
					setAside: { fromSeq, throughSeq: through.seq, fork: at.fork },
					setAsideTurn: turnId,
					cause: "skip",
				},
			);
			if (ok) {
				this.investigationsService.notifyCommit(id);
				return;
			}
			throw new FollowUpRefused(await this.cutRefusal(id, turnId));
		});
		this.streamRelay.attach(id);
		void this.dispatcher.tick();
	}

	/**
	 * The last prompt sent (#1334 L3-03): its input row, the delivered messages recorded
	 * for it since the prompt before, and whether the job had sent an earlier prompt.
	 */
	private async refusedPrompt(id: string) {
		const rows = await this.prisma.investigationEvent.findMany({
			where: { investigationId: id, foldedBy: null },
			select: { event: true },
			orderBy: { seq: "asc" },
		});
		const events = parseEventRows(rows);
		const inputs = events.filter((e) => e.kind === "turn_input");
		// Each retry of one prompt (a short rate limit, then the refusal) records an input: it starts at attempt 1.
		let at = inputs.length - 1;
		while (at > 0 && (inputs[at]?.attempt ?? 1) > 1) at--;
		const input = inputs[at];
		if (!input) return null;
		const after = inputs[at - 1]?.seq ?? -1;
		const carried = events.filter(
			(e): e is Extract<CanonicalEvent, { kind: "operator_message" }> =>
				e.kind === "operator_message" &&
				e.delivered &&
				!e.midTurn &&
				e.seq > after &&
				e.seq < input.seq,
		);
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { claimedAt: true, payload: true },
		});
		const claimed = job?.claimedAt
			? await this.prisma.investigationEvent.findFirst({
					where: { investigationId: id, createdAt: { gte: job.claimedAt } },
					orderBy: { seq: "asc" },
					select: { seq: true },
				})
			: null;
		const from = claimed?.seq ?? Number.POSITIVE_INFINITY;
		// The job sent an earlier prompt of its own: this one is not the job's first message.
		const later = inputs
			.slice(0, at)
			.some((e) => e.seq >= from && e.attempt === 1);
		const toolRan = events.some(
			(e) => e.kind === "tool_result" && e.seq > input.seq,
		);
		// A skip sets aside the whole refused message: a chain of Resumes of one cut counts from
		// the first cut, and a command turn after its lead from the job's own command line.
		const prior = job && !later ? fromTurnOf(job.payload) : undefined;
		const inherited = prior
			? events.findLast(
					(e) =>
						e.kind === "run_interrupted" &&
						e.turnId === prior &&
						e.reason === "provider",
				)
			: undefined;
		const own = events.find(
			(e) => e.kind === "operator_message" && e.seq >= from,
		);
		const said = carried.some((m) => !systemWritten(m));
		const starts = [
			carried[0]?.seq ?? input.seq,
			inherited?.kind === "run_interrupted" ? inherited.fromSeq : undefined,
			later &&
			!said &&
			own?.kind === "operator_message" &&
			own.text.trimStart().startsWith("/")
				? own.seq
				: undefined,
		].filter((n): n is number => n !== undefined);
		const setAsideFrom = Math.min(...starts);
		return {
			events,
			input,
			carried,
			later,
			toolRan,
			// Across its Resume chain: no prompt went out before this message.
			first: !inputs.some((e) => e.seq < setAsideFrom),
			setAsideFrom,
		};
	}

	/**
	 * A refused prompt as it goes again (#1334 L3-03): messages it carried with their own
	 * files and quote text; else (an investigation's first prompt, a report repair) its body.
	 */
	private async resendRefused(
		id: string,
		resume: NonNullable<InvestigationJobData["resume"]>,
		refused: NonNullable<Awaited<ReturnType<DispatchService["refusedPrompt"]>>>,
		original: InvestigationJobData,
	): Promise<NonNullable<InvestigationJobData["resume"]>> {
		const said = refused.carried.filter((m) => !systemWritten(m));
		// The job's own message is not what went out: those fields would carry it again.
		const {
			messageId: _m,
			wakeId: _w,
			delivers: _d,
			attachments: _a,
			context: _c,
			parts: _p,
			asSent: _s,
			...kept
		} = resume;
		if (said.length) {
			// Each message with its own quote text after it, as the batch first went: one message's
			// cap holds per message, never for the batch.
			const contexts = await Promise.all(
				said.map((m) =>
					m.quotes?.length || m.references?.length
						? this.composeContext?.(
								{ quotes: m.quotes ?? [], references: m.references ?? [] },
								id,
							)
						: undefined,
				),
			);
			const one = said.length === 1 ? contexts[0] : undefined;
			const files: JobAttachment[] = [];
			const parts: MessagePart[] = [];
			let text = "";
			for (const [i, m] of said.entries()) {
				if (text) text += "\n\n";
				for (const a of m.attachments ?? [])
					files.push({
						...a,
						path: join(attachmentsDir(), a.id),
						...(a.at !== undefined ? { at: a.at + text.length } : {}),
					});
				const own = partsOf(m).map((p) => ({ ...p }));
				const addendum = said.length > 1 ? contexts[i]?.addendum : undefined;
				const last = own.at(-1);
				if (addendum && last) last.text += `\n\n${addendum}`;
				text += own.map((p) => p.text).join("\n\n");
				parts.push(...own);
			}
			const whole = batchOf(
				parts,
				parts.some((p) => p.origin.kind === "person") ? "person" : "system",
			);
			return {
				...kept,
				text: whole.text,
				...senderOf(whole),
				...(files.length ? { attachments: files } : {}),
				...(one ? { context: one } : {}),
			};
		}
		// A prompt PrismaLens wrote (a report repair, a command turn) goes again as stored.
		const body = await this.investigationsService.turnInput(
			id,
			refused.input.inputId,
		);
		const text = body?.parts
			.flatMap((p) => (p.type === "text" ? [p.text] : []))
			.join("\n\n");
		// The body holds each sender's line already; a later prompt of the job is PrismaLens's own.
		const origin: MessageOrigin = refused.later
			? { kind: "system" }
			: original.resume
				? jobMessage(original.resume).origin
				: openingOrigin(original);
		return text ? { ...kept, text, origin, asSent: true } : resume;
	}

	/** Runs a cut turn whose prompt never went out again as it was, under a new turn id. */
	private async rerunCut(id: string, turnId: string): Promise<void> {
		const found = await this.recoverable(id);
		if (!found || found.inv.cutTurnId !== turnId)
			throw new FollowUpRefused(await this.cutRefusal(id, turnId));
		const { stored, cut, original } = found;
		// The job as it was: one that opened from the queue opens with the same message again.
		const again = !cut
			? original
			: stored.fromQueue
				? { ...stored, again: cut }
				: stored;
		const data = {
			...again,
			turn: { id: randomUUID(), retries: 0, from: turnId },
		};
		if (
			!(await this.rearm(id, found.turn, data, clock.date(), { cut: turnId }))
		)
			throw new FollowUpRefused(await this.cutRefusal(id, turnId));
		this.streamRelay.attach(id);
		void this.dispatcher.tick();
	}

	/**
	 * A turn whose agent refused to reopen its stored session (#1334 L3-04): no prompt went
	 * out, so the turn is cut with the refusal's exact reason and waits for Resume.
	 */
	private async afterReopenRefused(
		claimed: ClaimedJob,
		outcome: RunOutcome,
	): Promise<void> {
		if (outcome.outcome !== "failed") return;
		const id = claimed.investigationId;
		const turnId = turnIdOf(claimed.payload, id);
		const parsed = InvestigationJobDataSchema.safeParse(
			safeJson(claimed.payload),
		);
		if (!parsed.success) return;
		const agent = agentLabel(
			(parsed.data.resume?.to?.harness ??
				parsed.data.harness ??
				"opencode") as HarnessId,
		);
		await this.withAdmission(id, async () => {
			const job = await this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { id: true, status: true, payload: true, claimedAt: true },
			});
			if (
				!job?.claimedAt ||
				job.id !== claimed.id ||
				job.status === "pending" ||
				job.status === "running" ||
				turnIdOf(job.payload, id) !== turnId
			)
				return;
			const since = await this.prisma.investigationEvent.findMany({
				where: { investigationId: id, createdAt: { gte: job.claimedAt } },
				select: { event: true },
				orderBy: { seq: "asc" },
			});
			const events = since.map(
				(e) => safeJson(e.event) as CanonicalEvent | null,
			);
			if (events.some((e) => e?.kind === "turn_input")) return;
			const refused = events.findLast((e) => e?.kind === "error" && !!e.reopen);
			if (refused?.kind !== "error" || !refused.reopen) return;
			// A rejected key stays the Blocked stop with Update key, never a sign-in cut (login.expired).
			if (refused.failure?.mode === "key_rejected") return;
			const { reopen } = refused;
			const cut = reopenRefusalCut(reopen.kind, agent, reopen.said);
			if (!cut) return;
			const { count } = await this.prisma.investigation.updateMany({
				where: {
					id,
					stopRequestedAt: null,
					status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
				},
				data: {
					cutTurnId: turnId,
					cutCause: cut.cause,
					cutLogin: switchedLogin(parsed.data),
					error: `${NOT_RESUMED}${cut.text}`,
				},
			});
			if (count > 0) await this.markInterrupted(id, turnId, cut.cause);
		});
	}

	/**
	 * A turn whose message the model provider refused (#1334 L3-03): the prompt went out and
	 * came back as an error no provider rule names, so the turn is cut for Resume or a skip.
	 * An agent that lost its sign-in, by its answer or its exit, is cut as `sign_in` (L6).
	 */
	private async afterPromptRefused(
		claimed: ClaimedJob,
		outcome: RunOutcome,
	): Promise<void> {
		if (outcome.outcome !== "failed") return;
		const id = claimed.investigationId;
		const turnId = turnIdOf(claimed.payload, id);
		const parsed = InvestigationJobDataSchema.safeParse(
			safeJson(claimed.payload),
		);
		if (!parsed.success) return;
		const agent = agentLabel(
			(parsed.data.resume?.to?.harness ??
				parsed.data.harness ??
				"opencode") as HarnessId,
		);
		await this.withAdmission(id, async () => {
			const job = await this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { id: true, status: true, payload: true, claimedAt: true },
			});
			if (
				!job?.claimedAt ||
				job.id !== claimed.id ||
				job.status === "pending" ||
				job.status === "running" ||
				turnIdOf(job.payload, id) !== turnId
			)
				return;
			const since = await this.prisma.investigationEvent.findMany({
				where: { investigationId: id, createdAt: { gte: job.claimedAt } },
				select: { event: true },
				orderBy: { seq: "asc" },
			});
			const events = since.map(
				(e) => safeJson(e.event) as CanonicalEvent | null,
			);
			const last = events.findLast((e) => e?.kind === "error");
			if (last?.kind !== "error") return;
			const prompted = events.some((e) => e?.kind === "turn_input");
			// A rejected API key or another provider stop keeps its own route, never a sign-in cut.
			const signedOut =
				!last.failure &&
				!last.reopen &&
				(prompted || AGENT_EXIT.test(last.message)) &&
				agentSignedOut(last.message) &&
				!classifyFailure(last.message);
			if (signedOut) {
				const { count } = await this.prisma.investigation.updateMany({
					where: {
						id,
						stopRequestedAt: null,
						status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
					},
					data: {
						cutTurnId: turnId,
						cutCause: "sign_in",
						cutLogin: switchedLogin(parsed.data),
						endReason: "interrupted",
						error: prompted
							? `${NOT_RESUMED}${agent}'s sign-in expired during this turn. Sign in, then Resume carries on from the last step.`
							: `${NOT_RESUMED}${agent} needs you to sign in before it can start this turn. Sign in, then Resume sends it.`,
					},
				});
				if (count > 0) await this.markInterrupted(id, turnId, "sign_in");
				return;
			}
			if (!last.refused) return;
			const said = last.message.slice(0, 200).replace(/[\s.!?]+$/, "");
			const refused = await this.refusedPrompt(id);
			const { count } = await this.prisma.investigation.updateMany({
				where: {
					id,
					stopRequestedAt: null,
					status: { notIn: [...LIVE_WORKFLOW_STATUSES] },
				},
				data: {
					cutTurnId: turnId,
					cutCause: "provider",
					endReason: "interrupted",
					error: refused?.toolRan
						? `${NOT_RESUMED}${agent}'s model provider refused to go on ("${said}"). Resume carries on from the last step, or carry on without it.`
						: `${NOT_RESUMED}${agent}'s model provider refused the message ("${said}"). Resume sends it again, or carry on without it.`,
				},
			});
			if (count > 0)
				await this.markInterrupted(
					id,
					turnId,
					"provider",
					refused?.setAsideFrom,
				);
		});
	}

	/** Why a Resume of a cut turn found nothing to continue (#1334 L3). */
	private async cutRefusal(id: string, turnId: string): Promise<string> {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: { status: true, cutTurnId: true },
		});
		if (row && isWorkflowLive(row.status) && !row.cutTurnId) {
			// Live on this turn is a duplicate click; live on a newer one means this tab is stale.
			const job = await this.prisma.job.findUnique({
				where: { investigationId: id },
				select: { payload: true },
			});
			return job && fromTurnOf(job.payload) === turnId
				? RESUMING_CUT
				: STALE_CUT;
		}
		return row?.cutTurnId ? STALE_CUT : NO_CUT;
	}

	/**
	 * Takes back a queued turn no agent has: its job ends, the conversation says so and its thread
	 * rests as before, all in one transaction with `put`, for what else goes back. False: an agent has it, or nothing was queued.
	 */
	async withdrawQueued(
		id: string,
		reason: string,
		put?: (tx: Prisma.TransactionClient) => Promise<void>,
	): Promise<boolean> {
		const taken = await this.prisma.$transaction(async (tx) => {
			const store = new PrismaJobStore(tx.job as unknown as JobDelegate);
			if (!(await store.cancelIfPending(id))) return false;
			const { payload } = await tx.job.findUniqueOrThrow({
				where: { investigationId: id },
				select: { payload: true },
			});
			const resume = jobResume(payload);
			const now = clock.date();
			await this.investigationsService.putBackStopper(
				id,
				resume?.restore.stoppedBy,
				tx,
			);
			await tx.investigation.updateMany({
				where: { id, status: { in: [...LIVE_WORKFLOW_STATUSES] } },
				data: !resume
					? {
							status: "cancelled",
							completedAt: now,
							liveTurn: null,
							stopRequestedAt: null,
							updatedAt: now,
						}
					: resume.restart
						? refusedRecovery(id, resume, reason, payload)
						: {
								...restedAs(resume),
								error: resume.restore.error,
								lastTurnOutcome: "stopped",
								updatedAt: now,
							},
			});
			if (resume) {
				const last = await tx.investigationEvent.aggregate({
					where: { investigationId: id },
					_max: { seq: true },
				});
				const seq = (last._max.seq ?? -1) + 1;
				for (const event of followUpNotDelivered(id, seq, resume, reason))
					await tx.investigationEvent.create({
						data: {
							investigationId: id,
							seq: event.seq,
							branchId: event.branchId,
							event: JSON.stringify(event),
						},
					});
				await tx.investigation.update({
					where: { id },
					data: { lastActivityAt: now, updatedAt: now },
				});
			}
			await put?.(tx);
			return true;
		}, FOLDER_TX);
		if (taken) this.investigationsService.notifyCommit(id);
		return taken;
	}

	async restoreFollowUp(
		investigationId: string,
		reason: string,
		outcome: Extract<TurnOutcome, "stopped" | "error">,
	): Promise<boolean> {
		const job = await this.prisma.job.findUnique({
			where: { investigationId },
			select: { payload: true, claimedAt: true },
		});
		const resume = job ? jobResume(job.payload) : undefined;
		if (!resume) return false;
		// Only a live row is put back; one that already ended keeps its end (#804 OBJ-025).
		const applied = await this.investigationsService.settleFollowUp(
			investigationId,
			{
				status: resume.restore.status,
				completedAt: resume.restore.completedAt
					? new Date(resume.restore.completedAt)
					: null,
				error: resume.restore.error,
				lastTurnOutcome: outcome,
				stoppedBy: resume.restore.stoppedBy,
			},
			{ stopped: true },
		);
		if (!applied) return true;
		if (resume.recreate) await this.noteMissingWorktrees(investigationId, true);
		// The conversation line is best-effort; the standing is written first (#804 OBJ-031).
		try {
			const seq =
				(await this.investigationsService.lastEventSeq(investigationId)) + 1;
			await this.investigationsService.appendEvents(
				investigationId,
				followUpNotDelivered(
					investigationId,
					seq,
					resume,
					reason,
					await this.messageTaken(investigationId, job?.claimedAt ?? null),
				),
			);
		} catch (e) {
			this.logger.warn(
				`Could not record the ended follow-up in the conversation: ${(e as Error).message}`,
			);
		}
		return true;
	}

	/**
	 * Cancel a job that has not been claimed yet. Returns false when a claimer won the
	 * race — the caller then falls through to {@link requestCancel} and the live run owns
	 * the terminal write.
	 */
	async cancelPendingJob(investigationId: string): Promise<boolean> {
		try {
			const cancelled = await this.store.cancelIfPending(investigationId);
			if (cancelled) {
				this.logger.log(
					`Cancelled unclaimed investigation job for ${investigationId}`,
				);
			}
			return cancelled;
		} catch (error) {
			this.logger.warn(
				`Could not cancel pending job for ${investigationId}: ${(error as Error).message}`,
			);
			return false;
		}
	}

	/**
	 * Cancel the job row of a run nobody holds, after {@link requestCancel} found zero
	 * receivers on every attempt. Without this the row stays `running` until the next
	 * restart, when the boot-time sweep marks it failed rather than the cancellation the
	 * user asked for. Returns whether a running row was cancelled.
	 */
	async cancelOrphanedRun(investigationId: string): Promise<boolean> {
		try {
			const cancelled = await this.store.cancelOrphanedRun(investigationId);
			if (cancelled) {
				this.logger.log(
					`Cancelled the orphaned investigation job for ${investigationId}`,
				);
			}
			return cancelled;
		} catch (error) {
			this.logger.warn(
				`Could not cancel the orphaned job for ${investigationId}: ${(error as Error).message}`,
			);
			return false;
		}
	}

	/** Status of the job behind an investigation, or null when there is none. */
	async getJobStatus(investigationId: string): Promise<{
		id: string;
		status: string;
		attempts: number;
		error: string | null;
	} | null> {
		const job = await this.store.findByInvestigation(investigationId);
		if (!job) return null;
		return {
			id: job.id,
			status: job.status,
			attempts: job.attempts,
			error: job.lastError,
		};
	}
}

/** The login a follow-up switched to, as `turnCutOf` reads it; null when it named none. */
function switchedLogin(data: InvestigationJobData): string | null {
	const to = data.resume?.to;
	if (!to?.harness && !to?.agentInstance) return null;
	return JSON.stringify({
		harness: to.harness,
		agentInstance: to.agentInstance,
	});
}
