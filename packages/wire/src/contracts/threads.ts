// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	AttachmentSchema,
	AutoSettleResponseSchema,
	ContinueSubagentSchema,
	CountThreadBatchSchema,
	CreateCronJobSchema,
	CronFirePageSchema,
	CronFireSchema,
	CronJobSchema,
	DeleteCronJobSchema,
	FixPreviewSchema,
	FixThreadInputSchema,
	ForkPreviewSchema,
	ForkThreadResponseSchema,
	ForkThreadSchema,
	GetAttachmentSchema,
	GitCommandSchema,
	GitResultSchema,
	IssueLinkSchema,
	LinkIssueSchema,
	LinkPullRequestSchema,
	ListCronFiresSchema,
	ListCronMessagesSchema,
	OpenedThreadSchema,
	PrCheckFullLogSchema,
	PrCheckLogInputSchema,
	PrCheckLogSchema,
	PrFilesSchema,
	PrFinishInputSchema,
	PrFinishResultSchema,
	ProjectActivitiesSchema,
	PrRerunInputSchema,
	PrRerunResultSchema,
	PrReviewReplyInputSchema,
	PrReviewReplySchema,
	PullRequestSchema,
	RenameThreadSchema,
	ResolvedLinksSchema,
	ResolveLinksSchema,
	RewindFoldedInputSchema,
	RewindInputSchema,
	RewindPreviewInputSchema,
	RewindPreviewSchema,
	RewindRestoreInputSchema,
	RewindRestorePreviewSchema,
	RewindRestoreQuerySchema,
	RewindRestoreResultSchema,
	RewindResultSchema,
	RewindUndoInputSchema,
	RewindUndoResultSchema,
	ScheduleMessagePageSchema,
	SearchMessagesInputSchema,
	SearchMessagesSchema,
	ServedAttachmentSchema,
	SetAutoSettleSchema,
	SettlePreviewSchema,
	SettleRefusalSchema,
	SettleResponseSchema,
	SettleThreadSchema,
	StartAgainSchema,
	StartFixThreadResponseSchema,
	StartFixThreadSchema,
	StartThreadResponseSchema,
	StartThreadSchema,
	StopThreadCommandSchema,
	ThreadAsksSchema,
	ThreadBatchCountSchema,
	ThreadBatchIdSchema,
	ThreadBatchResultSchema,
	ThreadCommandsSchema,
	ThreadContextSchema,
	ThreadCronSchema,
	ThreadFeedQuerySchema,
	ThreadFeedSchema,
	ThreadFlagResponseSchema,
	ThreadFlagSchema,
	ThreadIdSchema,
	ThreadIssuesSchema,
	ThreadListQuerySchema,
	ThreadListSchema,
	ThreadPullRequestsSchema,
	ThreadRefusalSchema,
	ThreadRootsSchema,
	ThreadScheduledSchema,
	ThreadSettingsSchema,
	ThreadStatusesInputSchema,
	ThreadStatusesSchema,
	UndoableBatchesSchema,
	UndoThreadBatchResultSchema,
	UnlinkIssueSchema,
	UnlinkPullRequestSchema,
	UpdateCronJobSchema,
	UploadDraftAttachmentSchema,
	UploadThreadAttachmentSchema,
	WatchPullRequestSchema,
} from "../schemas/index.js";
/**
 * Thread route contracts (#1020): project, service and no-subject threads.
 */
import { oc } from "./access.js";

export const threadsContract = {
	workingCount: oc
		.route({
			method: "GET",
			path: "/threads/working-count",
			summary: "Count running turns that are not waiting for an answer",
			tags: ["threads"],
		})
		.output(z.object({ count: z.number().int().nonnegative() })),

	/**
	 * Start a thread: its first message is the run's first turn
	 * POST /threads
	 */
	start: oc
		.route({
			method: "POST",
			path: "/threads",
			summary: "Start a project, service or no-subject thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(StartThreadSchema)
		.output(StartThreadResponseSchema)
		.errors({
			PRECONDITION_FAILED: {
				data: ThreadRefusalSchema,
				message: "The thread cannot be started",
			},
		}),

	/** The repositories the thread opens, and its worktrees that are missing from disk. */
	roots: oc
		.route({
			method: "GET",
			path: "/threads/{id}/roots",
			summary: "Read a thread's repositories and missing worktrees",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ThreadRootsSchema),

	/** A first message whose repositories did not open, sent again in the same thread. */
	startAgain: oc
		.route({
			method: "POST",
			path: "/threads/{id}/start-again",
			summary: "Start a thread again after its repositories did not open",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(StartAgainSchema)
		.output(z.object({ ok: z.literal(true) })),

	/** Makes each deleted worktree again at its path and tells the agent. */
	continueInNewWorktree: oc
		.route({
			method: "POST",
			path: "/threads/{id}/new-worktree",
			summary: "Continue a thread whose worktree was deleted in a new one",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(z.object({ ok: z.literal(true) })),

	/** Leaves a thread whose worktree was deleted stopped. */
	stopGone: oc
		.route({
			method: "POST",
			path: "/threads/{id}/stop-gone",
			summary: "Stop a thread whose worktree was deleted",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(z.object({ ok: z.literal(true) })),

	/** Fix and count the threads one action would touch (#1334 L16) */
	countBatch: oc
		.route({
			method: "POST",
			path: "/threads/batch/count",
			summary:
				"Count the threads a stop, settle, archive or delete would touch",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(CountThreadBatchSchema)
		.output(ThreadBatchCountSchema),

	/** Apply a counted batch: each thread gets its own outcome */
	applyBatch: oc
		.route({
			method: "POST",
			path: "/threads/batch/{batchId}/apply",
			summary: "Stop, settle, archive or delete the threads a count fixed",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadBatchIdSchema)
		.output(ThreadBatchResultSchema),

	/** Put back what a settle, archive or delete did, until its deadline */
	undoBatch: oc
		.route({
			method: "POST",
			path: "/threads/batch/{batchId}/undo",
			summary: "Undo a settle, archive or delete within its window",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadBatchIdSchema)
		.output(UndoThreadBatchResultSchema),

	/** Agents' batches a person can still undo */
	undoableBatches: oc
		.route({
			method: "GET",
			path: "/threads/batch/undoable",
			summary: "List the bulk changes agents made that can still be undone",
			tags: ["threads"],
		})
		.output(UndoableBatchesSchema),

	/** Message text across threads, newest activity first; `next` walks on past them (#1101 cat 13). */
	searchMessages: oc
		.route({
			method: "GET",
			path: "/threads/search-messages",
			summary: "Find message text across threads",
			tags: ["threads"],
		})
		.input(SearchMessagesInputSchema)
		.output(SearchMessagesSchema),

	/**
	 * A project's threads, newest first
	 * GET /threads
	 */
	list: oc
		.route({
			method: "GET",
			path: "/threads",
			summary: "List threads on a project",
			tags: ["threads"],
		})
		.input(ThreadListQuerySchema)
		.output(ThreadListSchema),

	/**
	 * Every thread in sections
	 * GET /threads/feed
	 */
	feed: oc
		.route({
			method: "GET",
			path: "/threads/feed",
			summary: "List every thread in its section",
			tags: ["threads"],
		})
		.input(ThreadFeedQuerySchema)
		.output(ThreadFeedSchema),

	/**
	 * What each project's threads are doing, for the project list
	 * GET /threads/projects
	 */
	byProject: oc
		.route({
			method: "GET",
			path: "/threads/projects",
			summary: "What each project's threads are doing",
			tags: ["threads"],
		})
		.output(ProjectActivitiesSchema),

	/**
	 * Every open ask across threads, for answering from the list (#1101 category 8)
	 * GET /threads/asks
	 */
	asks: oc
		.route({
			method: "GET",
			path: "/threads/asks",
			summary: "List open asks across threads",
			tags: ["threads"],
		})
		.output(ThreadAsksSchema),

	/**
	 * The status of each named thread: the header, the panel roster and schedule runs read it
	 * POST /threads/statuses
	 */
	statuses: oc
		.route({
			method: "POST",
			path: "/threads/statuses",
			summary: "Read the status of each named thread",
			tags: ["threads"],
		})
		.meta({ access: "view" })
		.input(ThreadStatusesInputSchema)
		.output(ThreadStatusesSchema),

	/**
	 * Pin or unpin a thread
	 * POST /threads/:id/pin
	 */
	pin: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pin",
			summary: "Pin or unpin a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadFlagSchema)
		.output(ThreadFlagResponseSchema),

	/**
	 * Archive or unarchive a thread: archived threads leave the list
	 * POST /threads/:id/archive
	 */
	archive: oc
		.route({
			method: "POST",
			path: "/threads/{id}/archive",
			summary: "Archive or unarchive a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadFlagSchema)
		.output(ThreadFlagResponseSchema)
		.errors({
			CONFLICT: { message: "A running thread cannot be archived" },
		}),

	/**
	 * Fork here or ask a side question: a child thread that reads this one
	 * POST /threads/:id/fork
	 */
	fork: oc
		.route({
			method: "POST",
			path: "/threads/{id}/fork",
			summary: "Start a child thread from this one",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ForkThreadSchema)
		.output(ForkThreadResponseSchema)
		.errors({
			PRECONDITION_FAILED: {
				data: ThreadRefusalSchema,
				message: "The child thread cannot be started",
			},
		}),

	/**
	 * What a fork or side question carries from this thread, in a few words (#1176 D13)
	 * GET /threads/:id/fork-preview
	 */
	forkPreview: oc
		.route({
			method: "GET",
			path: "/threads/{id}/fork-preview",
			summary: "Say what a fork of this thread carries",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ForkPreviewSchema),

	/**
	 * Keep as thread: a side question becomes a fork, listed in the tree
	 * POST /threads/:id/keep
	 */
	keep: oc
		.route({
			method: "POST",
			path: "/threads/{id}/keep",
			summary: "Keep a side question as a forked thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(z.object({ id: z.string() }))
		.errors({
			NOT_FOUND: { message: "No side question with that id" },
		}),

	/**
	 * The operator opened the thread: its outcome counts as seen
	 * POST /threads/:id/visit
	 */
	visit: oc
		.route({
			method: "POST",
			path: "/threads/{id}/visit",
			summary: "Mark a thread seen",
			tags: ["threads"],
		})
		.meta({ access: "view" })
		.input(ThreadIdSchema)
		.output(z.object({ lastVisitedAt: z.string() })),

	/**
	 * Settle a thread, or undo it
	 * POST /threads/:id/settle
	 */
	settle: oc
		.route({
			method: "POST",
			path: "/threads/{id}/settle",
			summary: "Settle or unsettle a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(SettleThreadSchema)
		.output(SettleResponseSchema)
		.errors({
			CONFLICT: {
				data: SettleRefusalSchema,
				message: "The thread cannot be settled as asked",
			},
		}),

	/**
	 * A new idle thread holding a sub-agent's task, steps and result (#1334 L8)
	 * POST /threads/:id/subagents/:sessionId/continue
	 */
	continueSubagent: oc
		.route({
			method: "POST",
			path: "/threads/{id}/subagents/{sessionId}/continue",
			summary: "Continue a sub-agent as a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ContinueSubagentSchema)
		.output(OpenedThreadSchema)
		.errors({
			NOT_FOUND: { message: "No such sub-agent" },
		}),

	/**
	 * Auto-settle: never, or back to the default, for one thread (#1334 L2)
	 * PUT /threads/:id/auto-settle
	 */
	setAutoSettle: oc
		.route({
			method: "PUT",
			path: "/threads/{id}/auto-settle",
			summary: "Keep a quiet thread out of Settled, or follow the default",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(SetAutoSettleSchema)
		.output(AutoSettleResponseSchema)
		.errors({ NOT_FOUND: { message: "No such thread" } }),

	/**
	 * What settling would end: wakes, watches, cron jobs, children, runs, worktrees
	 * GET /threads/:id/settle-preview
	 */
	settlePreview: oc
		.route({
			method: "GET",
			path: "/threads/{id}/settle-preview",
			summary: "Preview what settling a thread would end",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(SettlePreviewSchema),

	/**
	 * Name a thread; the agent never renames it after this
	 * POST /threads/:id/title
	 */
	rename: oc
		.route({
			method: "POST",
			path: "/threads/{id}/title",
			summary: "Rename a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(RenameThreadSchema)
		.output(z.object({ id: z.string(), title: z.string() })),

	/**
	 * "Name it again": a small model names the thread from its first message (#1101)
	 * POST /threads/:id/title/regenerate
	 */
	regenerateTitle: oc
		.route({
			method: "POST",
			path: "/threads/{id}/title/regenerate",
			summary: "Name a thread again",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(
			z.object({
				outcome: z.enum([
					"named",
					"off",
					"no-model",
					"kept",
					"empty",
					"failed",
				]),
			}),
		),

	/**
	 * When quiet threads settle on their own
	 * GET /threads/settings
	 */
	getSettings: oc
		.route({
			method: "GET",
			path: "/threads/settings",
			summary: "Read the thread list settings",
			tags: ["threads"],
		})
		.output(ThreadSettingsSchema),

	/**
	 * PUT /threads/settings
	 */
	updateSettings: oc
		.route({
			method: "PUT",
			path: "/threads/settings",
			summary: "Change the thread list settings",
			tags: ["threads"],
		})
		.meta({
			access: "owner",
			refusal: "Only the owner can change thread settings.",
		})
		.input(ThreadSettingsSchema)
		.output(ThreadSettingsSchema),

	/**
	 * A file for a thread that does not exist yet; its start claims it
	 * POST /threads/drafts/:draftKey/attachments
	 */
	uploadDraftAttachment: oc
		.route({
			method: "POST",
			path: "/threads/drafts/{draftKey}/attachments",
			summary: "Attach a file before the thread starts",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(UploadDraftAttachmentSchema)
		.output(AttachmentSchema),

	/**
	 * A file for a thread's next message
	 * POST /threads/:id/attachments
	 */
	uploadAttachment: oc
		.route({
			method: "POST",
			path: "/threads/{id}/attachments",
			summary: "Attach a file to a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(UploadThreadAttachmentSchema)
		.output(AttachmentSchema),

	/**
	 * The attached file's bytes
	 * GET /threads/:id/attachments/:attachmentId
	 */
	attachment: oc
		.route({
			method: "GET",
			path: "/threads/{id}/attachments/{attachmentId}",
			summary: "Download a thread's attached file",
			tags: ["threads"],
			outputStructure: "detailed",
		})
		.input(GetAttachmentSchema)
		.output(ServedAttachmentSchema),

	/**
	 * What the right panel shows for this kind of thread (#1024)
	 * GET /threads/:id/context
	 */
	context: oc
		.route({
			method: "GET",
			path: "/threads/{id}/context",
			summary: "Read what a thread is about: machine, code, PRs or schedule",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ThreadContextSchema),

	inboundOriginal: oc
		.route({
			method: "GET",
			path: "/threads/{id}/inbound/{messageId}",
			summary: "Read an incoming message for resend",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(z.object({ id: z.string().min(1), messageId: z.string().min(1) }))
		.output(z.object({ text: z.string().nullable() })),
	gitAction: oc
		.route({
			method: "POST",
			path: "/threads/{id}/git",
			summary: "Review or submit Git changes",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(
			z.object({
				id: z.string().min(1),
				repository: z.string().optional(),
				command: GitCommandSchema,
			}),
		)
		.output(GitResultSchema),

	/**
	 * The thread's pull requests, refreshed from the host when older than 60 s
	 * GET /threads/:id/pull-requests
	 */
	pullRequests: oc
		.route({
			method: "GET",
			path: "/threads/{id}/pull-requests",
			summary: "List a thread's pull requests with their state and checks",
			tags: ["threads"],
		})
		// Keeps what the host answered; a merge it learns of settles the thread, as the background read does.
		.meta({ access: "view" })
		.input(ThreadIdSchema)
		.output(ThreadPullRequestsSchema),

	/**
	 * Link a pull request URL the user pasted
	 * POST /threads/:id/pull-requests
	 */
	linkPullRequest: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests",
			summary: "Link a pull request to a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(LinkPullRequestSchema)
		.output(PullRequestSchema),

	/**
	 * DELETE /threads/:id/pull-requests/:prId
	 */
	unlinkPullRequest: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/pull-requests/{prId}",
			summary: "Unlink a pull request from a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(UnlinkPullRequestSchema)
		.output(z.object({ removed: z.boolean() })),

	/**
	 * Watch a linked PR: its status changes reach the agent (#1024 surface F)
	 * POST /threads/:id/pull-requests/:prId/watch
	 */
	watchPullRequest: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/watch",
			summary: "Watch a pull request for status changes",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(WatchPullRequestSchema)
		.output(PullRequestSchema),

	/**
	 * DELETE /threads/:id/pull-requests/:prId/watch
	 */
	unwatchPullRequest: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/pull-requests/{prId}/watch",
			summary: "Stop watching a pull request",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(WatchPullRequestSchema)
		.output(PullRequestSchema),

	/**
	 * One check's log tail, read from the host once per head commit (#1101 category 15)
	 * GET /threads/:id/pull-requests/:prId/checks/:runId/log
	 */
	prCheckLog: oc
		.route({
			method: "GET",
			path: "/threads/{id}/pull-requests/{prId}/checks/{runId}/log",
			summary: "Read a pull request check's log tail",
			tags: ["threads"],
		})
		// Keeps the log it read.
		.meta({ access: "view" })
		.input(PrCheckLogInputSchema)
		.output(PrCheckLogSchema),

	/**
	 * One check's whole log, read from the host on each ask (#1101 parity)
	 * GET /threads/:id/pull-requests/:prId/checks/:runId/log/full
	 */
	prCheckLogFull: oc
		.route({
			method: "GET",
			path: "/threads/{id}/pull-requests/{prId}/checks/{runId}/log/full",
			summary: "Read a pull request check's whole log",
			tags: ["threads"],
		})
		.input(PrCheckLogInputSchema)
		.output(PrCheckFullLogSchema),

	prFinish: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/finish",
			summary: "Confirm a pull request action on its current revision",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(PrFinishInputSchema)
		.output(PrFinishResultSchema),
	/**
	 * Re-run one failing check on the code host, at most once per confirm (#1176 D9)
	 * POST /threads/:id/pull-requests/:prId/checks/:runId/rerun
	 */
	prCheckRerun: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/checks/{runId}/rerun",
			summary: "Re-run a pull request check on the host",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(PrRerunInputSchema)
		.output(PrRerunResultSchema),

	/**
	 * The files a pull request changes, read live from the host (#1176 D14)
	 * GET /threads/:id/pull-requests/:prId/files
	 */
	prFiles: oc
		.route({
			method: "GET",
			path: "/threads/{id}/pull-requests/{prId}/files",
			summary: "Read the files a pull request changes",
			tags: ["threads"],
		})
		.input(UnlinkPullRequestSchema)
		.output(PrFilesSchema),

	/**
	 * Everything a fix thread will send and where it will run, before it starts (#1176 D4)
	 * POST /threads/:id/pull-requests/:prId/fix-preview
	 */
	fixPreview: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/fix-preview",
			summary: "Preview a thread that fixes checks or review comments",
			tags: ["threads"],
		})
		.meta({ access: "view" })
		.input(FixThreadInputSchema)
		.output(FixPreviewSchema),

	/**
	 * Start the previewed fix thread, exactly as previewed (#1176 D7)
	 * POST /threads/:id/pull-requests/:prId/fix-thread
	 */
	fixStart: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/fix-thread",
			summary: "Start a thread that fixes checks or review comments",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(StartFixThreadSchema)
		.output(StartFixThreadResponseSchema)
		.errors({
			CONFLICT: { message: "It changed; review again" },
			PRECONDITION_FAILED: {
				data: ThreadRefusalSchema,
				message: "The thread cannot be started",
			},
		}),

	prReviewResolve: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/review-threads/{threadId}/resolution",
			summary: "Resolve or reopen a review conversation",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(
			PrReviewReplyInputSchema.pick({
				id: true,
				prId: true,
				threadId: true,
				account: true,
			}).extend({ resolved: z.boolean() }),
		)
		.output(z.object({ resolved: z.boolean() })),

	/**
	 * A person's reply to a review thread, posted on the code host as them (#1101 category 15)
	 * POST /threads/:id/pull-requests/:prId/review-threads/:threadId/replies
	 */
	prReviewReply: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/{prId}/review-threads/{threadId}/replies",
			summary: "Reply to a pull request review thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(PrReviewReplyInputSchema)
		.output(PrReviewReplySchema),

	/**
	 * The thread's cron jobs, for its Scheduled section (#1024 surface F)
	 * GET /threads/:id/cron
	 */
	cron: oc
		.route({
			method: "GET",
			path: "/threads/{id}/cron",
			summary: "List a thread's cron jobs",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ThreadCronSchema),

	/**
	 * DELETE /threads/:id/cron/:jobId
	 */
	deleteCron: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/cron/{jobId}",
			summary: "Delete one of a thread's cron jobs",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(DeleteCronJobSchema)
		.output(z.object({ removed: z.boolean() })),

	/**
	 * A cron job the person adds
	 * POST /threads/{id}/cron
	 */
	createCron: oc
		.route({
			method: "POST",
			path: "/threads/{id}/cron",
			summary: "Add a cron job to a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(CreateCronJobSchema)
		.output(CronJobSchema),

	/**
	 * Changes only the fields given
	 * PATCH /threads/{id}/cron/{jobId}
	 */
	updateCron: oc
		.route({
			method: "PATCH",
			path: "/threads/{id}/cron/{jobId}",
			summary: "Change one of a thread's cron jobs",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(UpdateCronJobSchema)
		.output(CronJobSchema),

	/**
	 * One extra fire now; the job's own times stay
	 * POST /threads/{id}/cron/{jobId}/run
	 */
	runCron: oc
		.route({
			method: "POST",
			path: "/threads/{id}/cron/{jobId}/run",
			summary: "Fire a cron job now",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(DeleteCronJobSchema)
		.output(CronFireSchema),

	/**
	 * A job's last fires, newest first
	 * GET /threads/{id}/cron/{jobId}/fires
	 */
	cronFires: oc
		.route({
			method: "GET",
			path: "/threads/{id}/cron/{jobId}/fires",
			summary: "List what became of a cron job's fires",
			tags: ["threads"],
		})
		.input(ListCronFiresSchema)
		.output(CronFirePageSchema),

	/**
	 * A job's messages the thread or its queue still holds, newest first
	 * GET /threads/{id}/cron/{jobId}/messages
	 */
	cronMessages: oc
		.route({
			method: "GET",
			path: "/threads/{id}/cron/{jobId}/messages",
			summary: "List the messages a cron job sent",
			tags: ["threads"],
		})
		.input(ListCronMessagesSchema)
		.output(ScheduleMessagePageSchema),

	/**
	 * Cron jobs, wakes and pull request subscriptions, soonest first
	 * GET /threads/{id}/scheduled
	 */
	scheduled: oc
		.route({
			method: "GET",
			path: "/threads/{id}/scheduled",
			summary: "List what will start a turn on a thread by itself",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ThreadScheduledSchema),

	/**
	 * Resume: brings back what a Stop paused, never a job the person paused, and lets waiting messages go on
	 * POST /threads/{id}/scheduled/resume
	 */
	resumeScheduled: oc
		.route({
			method: "POST",
			path: "/threads/{id}/scheduled/resume",
			summary:
				"Resume what a stop paused on a thread, its waiting messages included",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(
			ThreadIdSchema.extend({
				/** The hold on screen, by its `since`: nothing is released when another took its place. */
				since: z.string().datetime().optional(),
			}),
		)
		.output(z.object({ resumed: z.number().int().nonnegative() })),

	/**
	 * Commands its agent left running past the turn, oldest first
	 * GET /threads/{id}/commands
	 */
	commands: oc
		.route({
			method: "GET",
			path: "/threads/{id}/commands",
			summary: "List the commands a thread's agent left running",
			tags: ["threads"],
		})
		.input(ThreadIdSchema)
		.output(ThreadCommandsSchema),

	/**
	 * Ends one of them and everything it started; `stopped: false` when it had ended by itself
	 * POST /threads/{id}/commands/{commandId}/stop
	 */
	stopCommand: oc
		.route({
			method: "POST",
			path: "/threads/{id}/commands/{commandId}/stop",
			summary: "Stop a command a thread's agent left running",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(StopThreadCommandSchema)
		.output(z.object({ stopped: z.boolean() })),

	/**
	 * Read every linked PR from its host now, and look the branch up again
	 * POST /threads/:id/pull-requests/refresh
	 */
	refreshPullRequests: oc
		.route({
			method: "POST",
			path: "/threads/{id}/pull-requests/refresh",
			summary: "Refresh a thread's pull requests from the git host",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(ThreadPullRequestsSchema),

	/**
	 * GET /threads/:id/issues
	 */
	issues: oc
		.route({
			method: "GET",
			path: "/threads/{id}/issues",
			summary: "List the issues linked to a thread with their state",
			tags: ["threads"],
		})
		.meta({ access: "view" })
		.input(ThreadIdSchema)
		.output(ThreadIssuesSchema),

	/**
	 * Link an issue URL the user pasted
	 * POST /threads/:id/issues
	 */
	linkIssue: oc
		.route({
			method: "POST",
			path: "/threads/{id}/issues",
			summary: "Link a GitHub or GitLab issue to a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(LinkIssueSchema)
		.output(IssueLinkSchema),

	/**
	 * DELETE /threads/:id/issues/:issueId
	 */
	unlinkIssue: oc
		.route({
			method: "DELETE",
			path: "/threads/{id}/issues/{issueId}",
			summary: "Unlink an issue from a thread",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(UnlinkIssueSchema)
		.output(z.object({ removed: z.boolean() })),

	/**
	 * Read every linked issue from its host now
	 * POST /threads/:id/issues/refresh
	 */
	refreshIssues: oc
		.route({
			method: "POST",
			path: "/threads/{id}/issues/refresh",
			summary: "Refresh a thread's issues from the git host",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(ThreadIdSchema)
		.output(ThreadIssuesSchema),

	/**
	 * Which of the names the agent wrote exist, and what each opens
	 * POST /threads/:id/links/resolve
	 */
	resolveLinks: oc
		.route({
			method: "POST",
			path: "/threads/{id}/links/resolve",
			summary: "Resolve paths, URLs, threads and artifacts named in agent text",
			tags: ["threads"],
		})
		.meta({ access: "view" })
		.input(ResolveLinksSchema)
		.output(ResolvedLinksSchema),

	/**
	 * What editing a sent message would undo, before anything changes (#1193)
	 * GET /threads/:id/rewind?seq=
	 */
	rewindPreview: oc
		.route({
			method: "GET",
			path: "/threads/{id}/rewind",
			summary: "Preview editing a sent message",
			tags: ["threads"],
		})
		.input(RewindPreviewInputSchema)
		.output(RewindPreviewSchema),

	/**
	 * Edit a sent message: later turns fold, the agent's files go back, the user's stay
	 * POST /threads/:id/rewind
	 */
	rewind: oc
		.route({
			method: "POST",
			path: "/threads/{id}/rewind",
			summary: "Edit a sent message and run it again",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(RewindInputSchema)
		.output(RewindResultSchema),

	/**
	 * Undo the thread's latest rewind
	 * POST /threads/:id/rewind/:rewindId/undo
	 */
	rewindUndo: oc
		.route({
			method: "POST",
			path: "/threads/{id}/rewind/{rewindId}/undo",
			summary: "Undo a rewind",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(RewindUndoInputSchema)
		.output(RewindUndoResultSchema),

	/**
	 * A rewind's folded turns, muted and read-only
	 * GET /threads/:id/rewind/:rewindId/folded
	 */
	rewindFolded: oc
		.route({
			method: "GET",
			path: "/threads/{id}/rewind/{rewindId}/folded",
			summary: "Read a rewind's folded turns",
			tags: ["threads"],
		})
		.input(RewindFoldedInputSchema)
		.output(z.object({ events: z.array(z.unknown()) })),

	/**
	 * What restoring an interrupted operation's backup would write
	 * GET /threads/:id/rewind/restore?op=
	 */
	rewindRestorePreview: oc
		.route({
			method: "GET",
			path: "/threads/{id}/rewind/restore",
			summary: "Preview restoring an interrupted rewind",
			tags: ["threads"],
		})
		.input(RewindRestoreQuerySchema)
		.output(RewindRestorePreviewSchema),

	/**
	 * Restore an interrupted operation's backup
	 * POST /threads/:id/rewind/restore
	 */
	rewindRestore: oc
		.route({
			method: "POST",
			path: "/threads/{id}/rewind/restore",
			summary: "Restore an interrupted rewind's backup",
			tags: ["threads"],
		})
		.meta({ access: "operate" })
		.input(RewindRestoreInputSchema)
		.output(RewindRestoreResultSchema),
};
