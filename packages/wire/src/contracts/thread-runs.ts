// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
/**
 * Thread route contracts
 */
import { ASK_REFUSAL } from "../schemas/asks-values.js";
import {
	AnswerAskResultSchema,
	AnswerAskSchema,
	AnswerSecretResultSchema,
	AnswerSecretSchema,
	CancelEditSchema,
	CancelSubagentResultSchema,
	CancelSubagentSchema,
	CanonicalEventSchema,
	ChangesBasesQuerySchema,
	ChangesBasesSchema,
	CompactThreadSchema,
	EditQueuedMessageSchema,
	EventFullInputSchema,
	EventFullSchema,
	EvidenceBlobQuerySchema,
	EvidenceBlobSchema,
	GetThreadEventsSchema,
	HandoffPreviewQuerySchema,
	HandoffPreviewSchema,
	IdParamSchema,
	KeepEditSchema,
	MessageEditSchema,
	OpenEditSchema,
	OpenThreadInputSchema,
	OpenThreadSchema,
	paginatedResponseSchema,
	QueuedMessageChangeResultSchema,
	RestartSummarySchema,
	ResumeCutSchema,
	RevertChangesInputSchema,
	RevertChangesResultSchema,
	RunDiffQuerySchema,
	RunDiffSchema,
	RunTreeQuerySchema,
	RunTreeSchema,
	SearchEventsInputSchema,
	SearchEventsSchema,
	SendThreadMessageResultSchema,
	SendThreadMessageSchema,
	SetAutoResumeSchema,
	SetChangesBaseSchema,
	StopRequestSchema,
	SUBAGENT_EVENTS_MAX,
	SubagentEventsInputSchema,
	ThreadEventsPageSchema,
	ThreadIndexInputSchema,
	ThreadIndexSchema,
	ThreadLineSchema,
	ThreadPageInputSchema,
	ThreadPageSchema,
	ThreadRecordSchema,
	ThreadRunQuerySchema,
	ThreadRunStatusSchema,
	TurnInputQuerySchema,
	TurnInputSchema,
	UpdateThreadStatusSchema,
	WithdrawQueuedMessageSchema,
	WorktreeChangesQuerySchema,
	WorktreeChangesSchema,
	WorktreeFileContentSchema,
	WorktreeFileQuerySchema,
	WorktreePatchQuerySchema,
	WorktreePatchSchema,
} from "../schemas/index.js";
import { oc } from "./access.js";

const ALREADY_DELIVERED = {
	status: 409,
	message: "The agent already read the message, or it was never queued",
} as const;
const ALREADY_SETTLED = {
	status: 409,
	message: "This message was already sent again or dismissed",
} as const;
const EDIT_MOVED = {
	status: 409,
	message: "This message is being edited somewhere else now",
} as const;

export const threadRunsContract = {
	/**
	 * List threads with filtering
	 * GET /thread-records
	 */
	list: oc
		.route({
			method: "GET",
			path: "/thread-records",
			summary: "List threads with optional filtering",
			tags: ["threadRuns"],
		})
		.input(ThreadRunQuerySchema)
		.output(paginatedResponseSchema(ThreadRecordSchema)),

	/**
	 * Get a single thread by ID
	 * GET /threads/:id
	 */
	get: oc
		.route({
			method: "GET",
			path: "/threads/{id}",
			summary: "Get thread by ID",
			tags: ["threadRuns"],
		})
		.input(IdParamSchema)
		.output(ThreadRecordSchema),

	/**
	 * Get thread status (includes job queue info)
	 * GET /threads/:id/status
	 */
	getStatus: oc
		.route({
			method: "GET",
			path: "/threads/{id}/status",
			summary: "Get thread status with job queue info",
			tags: ["threadRuns"],
		})
		.input(IdParamSchema)
		.output(ThreadRunStatusSchema),

	getEvents: oc
		.route({
			method: "GET",
			path: "/threads/{id}/events",
			summary: "Get the durable canonical event record (replay/history)",
			tags: ["threadRuns"],
		})
		.input(GetThreadEventsSchema)
		.output(ThreadEventsPageSchema),

	/** Open a thread in one round trip: its index, a page at a position, and its open state (#1101 cat 12). */
	openWindow: oc
		.route({
			method: "GET",
			path: "/threads/{id}/window",
			summary: "Open a thread's event record at a position",
			tags: ["threadRuns"],
		})
		.input(OpenThreadInputSchema)
		.output(OpenThreadSchema),

	/** A page before, after or around a position, or one turn whole. */
	windowPage: oc
		.route({
			method: "GET",
			path: "/threads/{id}/window/page",
			summary: "Read a page of a thread's event record",
			tags: ["threadRuns"],
		})
		.input(ThreadPageInputSchema)
		.output(ThreadPageSchema),

	/** The light whole-thread index the transcript rail draws (#1101 cat 14). */
	windowIndex: oc
		.route({
			method: "GET",
			path: "/threads/{id}/window/index",
			summary: "Read a thread's light event index",
			tags: ["threadRuns"],
		})
		.input(ThreadIndexInputSchema)
		.output(ThreadIndexSchema),

	/** One event whole, when its page carried it cut. */
	eventFull: oc
		.route({
			method: "GET",
			path: "/threads/{id}/window/event",
			summary: "Read one event of a thread whole",
			tags: ["threadRuns"],
		})
		.input(EventFullInputSchema)
		.output(EventFullSchema),

	/** What PrismaLens sent the agent in one prompt, redacted (#1166). */
	turnInput: oc
		.route({
			method: "GET",
			path: "/threads/{id}/turn-inputs/{inputId}",
			summary: "Read what one prompt sent the agent",
			tags: ["threadRuns"],
		})
		.input(TurnInputQuerySchema)
		.output(TurnInputSchema)
		.errors({ NOT_FOUND: { message: "No body was recorded for this prompt" } }),

	/** Find in a thread: every hit across the whole record, counted on the server (#1101 cat 13). */
	searchEvents: oc
		.route({
			method: "GET",
			path: "/threads/{id}/search",
			summary: "Find text in a thread's event record",
			tags: ["threadRuns"],
		})
		.input(SearchEventsInputSchema)
		.output(SearchEventsSchema),

	/**
	 * Cancel a thread; with `rootRequestId`, only while it is at that message, else a 409
	 * whose `disposition` is `superseded` or `settled` and nothing was touched.
	 * POST /threads/:id/cancel
	 */
	cancel: oc
		.route({
			method: "POST",
			path: "/threads/{id}/cancel",
			summary: "Cancel a running thread",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(StopRequestSchema))
		.output(ThreadRecordSchema),

	/**
	 * Send the operator's message to a live run (#743)
	 * POST /threads/:id/messages
	 */
	message: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages",
			summary: "Send a message to a running thread",
			tags: ["threadRuns"],
			successStatus: 202,
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(SendThreadMessageSchema))
		.output(SendThreadMessageResultSchema)
		.errors({
			CONFLICT: {
				message:
					"The run ended, or has not started, before the message reached it",
			},
		}),

	/**
	 * Change a queued message's text before the agent claims it (#1024)
	 * PATCH /threads/:id/messages/:messageId
	 */
	editMessage: oc
		.route({
			method: "PATCH",
			path: "/threads/{id}/messages/{messageId}",
			summary: "Edit a queued message before the agent reads it",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(EditQueuedMessageSchema))
		.output(QueuedMessageChangeResultSchema)
		.errors({ ALREADY_DELIVERED, EDIT_MOVED }),

	/**
	 * Open a waiting message in the message box; the line passes it by until the edit ends (#1334)
	 * POST /threads/:id/messages/:messageId/edit
	 */
	openEdit: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages/{messageId}/edit",
			summary: "Hold a waiting message to edit it",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(OpenEditSchema))
		.output(MessageEditSchema)
		.errors({ ALREADY_DELIVERED, EDIT_MOVED }),

	/**
	 * Keep the unfinished words of an open edit (#1334)
	 * PUT /threads/:id/messages/:messageId/edit
	 */
	keepEdit: oc
		.route({
			method: "PUT",
			path: "/threads/{id}/messages/{messageId}/edit",
			summary: "Store the unfinished words of an edit",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(KeepEditSchema))
		.output(z.object({ state: z.literal("kept") }))
		.errors({ ALREADY_DELIVERED, EDIT_MOVED }),

	/**
	 * End an edit without saving: the message waits on as it was (#1334)
	 * DELETE /threads/:id/messages/:messageId/edit
	 */
	cancelEdit: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/messages/{messageId}/edit",
			summary: "End an edit and leave the message as it was",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(CancelEditSchema))
		.output(z.object({ state: z.literal("queued") }))
		.errors({ ALREADY_DELIVERED, EDIT_MOVED }),

	/**
	 * Take back a queued message before the agent claims it (#1024)
	 * DELETE /threads/:id/messages/:messageId
	 */
	withdrawMessage: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/messages/{messageId}",
			summary: "Withdraw a queued message before the agent reads it",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(WithdrawQueuedMessageSchema))
		.output(QueuedMessageChangeResultSchema)
		.errors({ ALREADY_DELIVERED }),

	/**
	 * Put a withdrawn message back where it waited, for `undoMs` after (#1334)
	 * POST /threads/:id/messages/:messageId/restore
	 */
	restoreMessage: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages/{messageId}/restore",
			summary: "Put a message you just withdrew back in its place",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(WithdrawQueuedMessageSchema))
		.output(z.object({ state: z.literal("queued") }))
		.errors({
			UNDO_ENDED: {
				status: 409,
				message: "It was withdrawn too long ago to undo. Send it again.",
			},
		}),

	/**
	 * The messages that wait for the thread's agent, in the order they go (#1334)
	 * GET /threads/:id/line
	 */
	line: oc
		.route({
			method: "GET",
			path: "/threads/{id}/line",
			summary: "List the messages waiting in a thread, and what holds them",
			tags: ["threadRuns"],
		})
		.input(IdParamSchema.extend({ after: z.string().uuid().optional() }))
		.output(ThreadLineSchema),

	/**
	 * Send a waiting message before the others; a turn that takes no message is stopped, unless `keepWork` (#1334)
	 * POST /threads/:id/messages/:messageId/now
	 */
	sendMessageNow: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages/{messageId}/now",
			summary: "Send this waiting message now, before the others",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(
			IdParamSchema.merge(WithdrawQueuedMessageSchema).extend({
				keepWork: z.boolean().optional(),
			}),
		)
		.output(z.object({ state: z.literal("next") }))
		.errors({ ALREADY_DELIVERED }),

	/**
	 * Send a message again that its agent may not have read, or can't say it read; it goes first (#1334)
	 * POST /threads/:id/messages/:messageId/again
	 */
	sendMessageAgain: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages/{messageId}/again",
			summary: "Send a message again that the agent may not have read",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(WithdrawQueuedMessageSchema))
		.output(z.object({ messageId: z.string() }))
		.errors({ ALREADY_SETTLED }),

	/**
	 * Take a message the agent may not have read off the list; nothing is sent (#1334)
	 * POST /threads/:id/messages/:messageId/dismiss
	 */
	dismissMessage: oc
		.route({
			method: "POST",
			path: "/threads/{id}/messages/{messageId}/dismiss",
			summary: "Dismiss a message the agent may not have read",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(WithdrawQueuedMessageSchema))
		.output(z.object({ state: z.literal("dismissed") }))
		.errors({ ALREADY_SETTLED }),

	/**
	 * What a finished run's follow-up would carry to the chosen agent, and whether it can take it
	 * GET /threads/:id/handoff
	 */
	handoff: oc
		.route({
			method: "GET",
			path: "/threads/{id}/handoff",
			summary:
				"Preview a follow-up's route, carried context and recipient preflight",
			tags: ["threadRuns"],
		})
		.input(IdParamSchema.merge(HandoffPreviewQuerySchema))
		.output(HandoffPreviewSchema)
		.errors({
			CONFLICT: {
				message: "The run is live, or kept nothing to continue from",
			},
		}),

	/**
	 * Approve or deny the agent's permission ask on a live run (#673 w21)
	 * POST /threads/:id/asks/:askId
	 */
	answerAsk: oc
		.route({
			method: "POST",
			path: "/threads/{id}/asks/{askId}",
			summary: "Answer one of the run's asks: permission, question or input",
			tags: ["threadRuns"],
		})
		.meta({ access: "answer" })
		.input(IdParamSchema.merge(AnswerAskSchema))
		.output(AnswerAskResultSchema)
		.errors({
			CONFLICT: {
				message:
					"The ask is no longer waiting: it was answered, timed out, or the run ended",
			},
			FORBIDDEN: {
				message: "Only the owner can answer this ask",
			},
		}),

	/**
	 * Stop one sub-agent the agent started in its session (#1025). Host only, and
	 * only when the agent granted that sub-agent's cancel.
	 * POST /threads/:id/subagents/:sessionId/cancel
	 */
	cancelSubagent: oc
		.route({
			method: "POST",
			path: "/threads/{id}/subagents/{sessionId}/cancel",
			summary: "Stop one sub-agent, when its agent allows it",
			tags: ["threadRuns"],
		})
		.meta({ access: "owner", refusal: "Only the owner can stop a sub-agent." })
		.input(CancelSubagentSchema)
		.output(CancelSubagentResultSchema)
		.errors({
			CONFLICT: { message: "The sub-agent is not running, or its run ended" },
			FORBIDDEN: {
				message: "Only the owner can stop it, and only when its agent allows",
			},
		}),

	/**
	 * One sub-agent's steps from stored events, when the loaded window lacks them (#1176 D16)
	 * GET /threads/:id/subagents/:sessionId/events
	 */
	subagentEvents: oc
		.route({
			method: "GET",
			path: "/threads/{id}/subagents/{sessionId}/events",
			summary: "Read one sub-agent's stored steps",
			tags: ["threadRuns"],
		})
		.input(SubagentEventsInputSchema)
		.output(
			z.object({
				events: z.array(CanonicalEventSchema).max(SUBAGENT_EVENTS_MAX),
				capped: z.boolean(),
			}),
		),

	/**
	 * Hand a run the secret it asked for (#1024 spec B). Write-only and host only:
	 * nothing answers the value back, and no event, log or push carries it.
	 * POST /threads/:id/secrets/:requestId
	 */
	answerSecret: oc
		.route({
			method: "POST",
			path: "/threads/{id}/secrets/{requestId}",
			summary: "Give a run the secret it asked for, write-only",
			tags: ["threadRuns"],
		})
		.meta({ access: "owner", refusal: ASK_REFUSAL.secret })
		.input(AnswerSecretSchema)
		.output(AnswerSecretResultSchema)
		.errors({
			CONFLICT: { message: "The request is no longer waiting" },
			FORBIDDEN: { message: "Only the owner can answer this" },
		}),

	/**
	 * Update thread status (Worker)
	 * PATCH /threads/:id/status
	 */
	updateStatus: oc
		.route({
			method: "PATCH",
			path: "/threads/{id}/status",
			summary: "Update thread status",
			tags: ["threadRuns"],
		})
		.meta({ access: "owner" })
		.input(UpdateThreadStatusSchema)
		.output(ThreadRecordSchema),

	/**
	 * A file the run read, at the commit it recorded: read-only, tracked blobs only
	 * GET /threads/:id/blob?sha=&path=
	 */
	getBlob: oc
		.route({
			method: "GET",
			path: "/threads/{id}/blob",
			summary: "Read a file at the commit the run recorded",
			tags: ["threadRuns"],
		})
		.input(EvidenceBlobQuerySchema)
		.output(EvidenceBlobSchema),

	/**
	 * One directory of a commit the run recorded (#973)
	 * GET /threads/:id/tree?sha=&prefix=
	 */
	getTree: oc
		.route({
			method: "GET",
			path: "/threads/{id}/tree",
			summary: "List one directory at a commit the run recorded",
			tags: ["threadRuns"],
		})
		.input(RunTreeQuerySchema)
		.output(RunTreeSchema),

	/**
	 * The diff of a commit pair the run recorded when it started (#973)
	 * GET /threads/:id/diff?pair=&path=
	 */
	getDiff: oc
		.route({
			method: "GET",
			path: "/threads/{id}/diff",
			summary: "Diff a commit pair the run recorded",
			tags: ["threadRuns"],
		})
		.input(RunDiffQuerySchema)
		.output(RunDiffSchema),

	/**
	 * The run's live workspace against the last commit it shares with its base branch (#1020)
	 * GET /threads/:id/changes
	 */
	getChanges: oc
		.route({
			method: "GET",
			path: "/threads/{id}/changes",
			summary: "Diff a run's live workspace against its base branch",
			tags: ["threadRuns"],
		})
		.input(WorktreeChangesQuerySchema)
		.output(WorktreeChangesSchema),

	/**
	 * The branches the changes can be measured from
	 * GET /threads/:id/changes/bases?repo=&query=
	 */
	getChangesBases: oc
		.route({
			method: "GET",
			path: "/threads/{id}/changes/bases",
			summary: "List the branches a thread's changes can be measured from",
			tags: ["threadRuns"],
		})
		.input(ChangesBasesQuerySchema)
		.output(ChangesBasesSchema),

	/**
	 * Measure the thread's changes from another branch, kept with the thread
	 * PUT /threads/:id/changes/base
	 */
	setChangesBase: oc
		.route({
			method: "PUT",
			path: "/threads/{id}/changes/base",
			summary: "Choose the branch a thread's changes are measured from",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(SetChangesBaseSchema)
		.output(z.object({ branch: z.string().nullable() })),

	/**
	 * One file's text at a commit the Changes tab showed (#1101 category 16)
	 * GET /threads/:id/changes/file?repo=&commit=&path=
	 */
	getChangesFile: oc
		.route({
			method: "GET",
			path: "/threads/{id}/changes/file",
			summary: "Read one file at a commit of the thread's diff",
			tags: ["threadRuns"],
		})
		.input(WorktreeFileQuerySchema)
		.output(WorktreeFileContentSchema),

	/**
	 * One file's patch between a scoped diff's two commits; immutable, so cached (#1101 category 16)
	 * GET /threads/:id/changes/patch?repo=&from=&to=&path=
	 */
	getChangesPatch: oc
		.route({
			method: "GET",
			path: "/threads/{id}/changes/patch",
			summary: "Read one file's patch between two commits of the thread's diff",
			tags: ["threadRuns"],
		})
		.input(WorktreePatchQuerySchema)
		.output(WorktreePatchSchema),

	/**
	 * Revert a file, a hunk or a turn in the thread's own worktree, or undo a revert (#1101 category 16)
	 * POST /threads/:id/changes/revert
	 */
	revertChanges: oc
		.route({
			method: "POST",
			path: "/threads/{id}/changes/revert",
			summary: "Revert a file, hunk or turn in the thread's worktree",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(RevertChangesInputSchema)
		.output(RevertChangesResultSchema),

	/**
	 * Continue the turn an interruption cut, once (#981, #1334 L3)
	 * POST /threads/:id/resume
	 */
	resume: oc
		.route({
			method: "POST",
			path: "/threads/{id}/resume",
			summary: "Continue the turn an interruption cut",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(ResumeCutSchema))
		.output(ThreadRecordSchema)
		.errors({
			CONFLICT: {
				message:
					"No interrupted turn, or not this one: it is already resuming, or a later turn replaced it",
			},
		}),

	/**
	 * Compact a finished thread's session with its agent's own command (#1024)
	 * POST /threads/:id/compact
	 */
	compact: oc
		.route({
			method: "POST",
			path: "/threads/{id}/compact",
			summary: "Compact a finished thread's session",
			tags: ["threadRuns"],
			successStatus: 202,
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(CompactThreadSchema))
		.output(ThreadRecordSchema)
		.errors({
			CONFLICT: {
				message:
					"The thread is running, or its agent has no compact command or no session",
			},
		}),

	/**
	 * Turn the resume after a usage limit on or off for one thread (#1024)
	 * PUT /threads/:id/auto-resume
	 */
	setAutoResume: oc
		.route({
			method: "PUT",
			path: "/threads/{id}/auto-resume",
			summary: "Resume this thread when its usage limit resets",
			tags: ["threadRuns"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema.merge(SetAutoResumeSchema))
		.output(ThreadRecordSchema),

	/**
	 * Try a provider stop again now (#1101): a pending retry fires at once, and a
	 * Blocked or given-up stop resumes its interrupted turn once.
	 * POST /threads/:id/retry-now
	 */
	retryNow: oc
		.route({
			method: "POST",
			path: "/threads/{id}/retry-now",
			summary: "Try the turn a provider stopped again now",
			tags: ["threadRuns"],
			successStatus: 202,
		})
		.meta({ access: "operate" })
		.input(IdParamSchema)
		.output(ThreadRecordSchema)
		.errors({
			CONFLICT: {
				message: "The thread is running, or nothing waits to be tried again",
			},
		}),

	/**
	 * What the last start did with the runs a stop cut off (#981)
	 * GET /restart
	 */
	restartSummary: oc
		.route({
			method: "GET",
			path: "/restart",
			summary: "The runs the last start resumed and the ones it could not",
			tags: ["threadRuns"],
		})
		.input(z.object({}))
		.output(RestartSummarySchema),
};
