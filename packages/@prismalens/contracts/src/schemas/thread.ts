// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Threads on a project, a service, or nothing at all (#1020): a chat that is not
 * an incident's. Incident and schedule threads keep their own routes.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { AskKindSchema, PendingAskSchema } from "./asks.js";
import { CoerceDateSchema, DateStringSchema } from "./common.js";
import {
	MAX_QUOTES_PER_MESSAGE,
	MessageContextShape,
	QuoteSchema,
} from "./composer.js";
import { CRON_LIMIT_RANGES } from "./cron-values.js";
import { GitStateSchema } from "./git-state.js";
import {
	AttachmentIdsSchema,
	AttachmentPlacesSchema,
	HelperPlaceSchema,
	InvestigationSchema,
	RunChoiceSchema,
} from "./investigation.js";
import {
	EMPTY_MESSAGE,
	hasMessage,
	MESSAGE_TEXT_MAX,
} from "./investigation-values.js";
import { FailureModeSchema, NextTrySchema } from "./provider-failure.js";
import { PrToneSchema, ThreadRowPrSchema } from "./pull-request.js";
import { WorkInSchema } from "./repository.js";
import { AccessLevelSchema } from "./settings.js";
import { RetrySendsSchema } from "./thread-line.js";
import {
	SettledBySchema,
	SettleEndsSchema,
	ThreadStatusInfoSchema,
} from "./thread-status.js";
import { STARTED_BY_VIAS, THREAD_ROOTS_MAX } from "./thread-tree-values.js";
import { QueryFlagSchema } from "./thread-window.js";

export const ThreadStartSubjectSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("project"), repositoryId: z.string().uuid() }),
		z.object({ kind: z.literal("none") }),
	]),
);
export type ThreadStartSubject = z.infer<typeof ThreadStartSubjectSchema>;

/** Pull requests a project's row can list. */
export const PROJECT_PULLS_MAX = 20;

/** A project with more repositories than this opens none by itself the first time. */
export const FIRST_ROOTS_MAX = 8;

/** One repository a new thread opens; their order is the thread's. */
export const ThreadRootChoiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		memberId: z.string().uuid(),
		/** The branch or commit its worktree starts from; absent is what its checkout has now. */
		baseRef: z
			.string()
			.regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/)
			.optional(),
	}),
);
export type ThreadRootChoice = z.infer<typeof ThreadRootChoiceSchema>;

/** Where one repository of a starting thread is. */
export const ThreadRootStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["waiting", "opening", "open", "failed"]),
);
export type ThreadRootState = z.infer<typeof ThreadRootStateSchema>;

/** The repositories a thread opens, and what is missing from disk now. */
export const ThreadRootsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		roots: z.array(
			z.object({
				memberId: z.string(),
				name: z.string(),
				path: z.string(),
				/** Why it was not opened; null once it was, or will be. */
				skipped: z.string().nullable(),
				/** Why it stopped the last start. */
				failure: z.string().nullable(),
				/** Only while the thread starts. */
				state: ThreadRootStateSchema.nullable(),
			}),
		),
		/** Worktrees deleted outside PrismaLens; `from` says what a new one holds. */
		gone: z.array(
			z.object({
				name: z.string(),
				path: z.string(),
				from: z.enum(["branch", "commit", "start"]),
				branch: z.string().nullable(),
				head: z.string(),
			}),
		),
		/** Worktrees on a drive that does not answer now. */
		unreachable: z.array(z.string()),
		/** The first message never reached its agent, so the same thread can start again. */
		canStartAgain: z.boolean(),
	}),
);
export type ThreadRoots = z.infer<typeof ThreadRootsSchema>;

/** `POST /threads/{id}/start-again`: the saved first message again, without the repositories named here. */
export const StartAgainSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		without: z.array(z.string().uuid()).max(THREAD_ROOTS_MAX).optional(),
	}),
);

/** Body of `POST /threads`: the first message starts the thread's run. */
export const StartThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			subject: ThreadStartSubjectSchema,
			/** Stable thread UUID for retries of one first send whose response may have been lost. */
			attemptId: z.string().uuid().optional(),
			text: z.string().trim().max(MESSAGE_TEXT_MAX),
			...RunChoiceSchema.shape,
			/** Uploaded first with `POST /threads/drafts/{draftKey}/attachments`. */
			attachments: AttachmentIdsSchema.optional(),
			attachmentsAt: AttachmentPlacesSchema.optional(),
			draftKey: z.string().uuid().optional(),
			/** A helper started from an empty page; only on a no-subject thread. */
			place: HelperPlaceSchema.optional(),
			...MessageContextShape,
			/** Only on a local git project; absent takes the project's remembered choice (#1024). */
			workIn: WorkInSchema.optional(),
			/** False when `workIn` is a stand-in the person didn't pick: it applies to this thread only. */
			rememberWorkIn: z.boolean().optional(),
			/** An existing worktree of a local git project, from its run base's `worktrees`; borrowed like a checkout. */
			worktree: z.string().min(1).optional(),
			/** The project's repositories to open; absent takes the last selection, else the first default. */
			roots: z
				.array(ThreadRootChoiceSchema)
				.min(1)
				// Past THREAD_ROOTS_MAX they are named as not opened, so every one may be sent.
				.max(500)
				.refine((r) => new Set(r.map((x) => x.memberId)).size === r.length, {
					message: "Each repository can be picked once.",
				})
				.optional(),
			/** The project settings revision `roots` was picked under; an older one is refused. */
			projectRevision: z.number().int().optional(),
			/** The group it starts in; a group that is gone by then leaves it in none. */
			groupId: z.string().uuid().optional(),
		})
		.refine((v) => !v.roots || v.subject.kind === "project", {
			message: "Only a project's thread opens repositories.",
			path: ["roots"],
		})
		.refine(hasMessage, { message: EMPTY_MESSAGE, path: ["text"] })
		.refine((v) => !(v.worktree && v.workIn === "worktree"), {
			message: "Pick a new worktree or an existing one, not both.",
			path: ["worktree"],
		})
		.refine((v) => !v.place || v.subject.kind === "none", {
			message: "Only a thread with no subject starts from a page.",
			path: ["place"],
		}),
);
export type StartThreadInput = z.infer<typeof StartThreadSchema>;

export const StartThreadResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		investigationId: z.string().uuid(),
		jobId: z.string().nullable(),
		queued: z.boolean(),
		/** The group the thread is in now; only starting a thread answers it. */
		groupId: z.string().nullable().optional(),
	}),
);

export const ThreadListQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		repositoryId: z.string().uuid().optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
	}),
);

export const ThreadListSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		data: z.array(InvestigationSchema),
	}),
);

/** The thread list's sections, in rank order: Needs you outranks the rest; Working is a live run that needs nothing. */
export const THREAD_SECTIONS = [
	"needs",
	"working",
	"active",
	"settled",
] as const;
export const ThreadSectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(THREAD_SECTIONS),
);
export type ThreadSection = z.infer<typeof ThreadSectionSchema>;

/** `GET /threads/feed`: every thread, any subject, paged by unit (#1020). */
export const ThreadFeedQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		search: z.string().trim().max(200).optional(),
		section: ThreadSectionSchema.optional(),
		repositoryId: z.string().uuid().optional(),
		/** Only threads with activity at or after this time. */
		since: CoerceDateSchema.optional(),
		/** One thread's own row, however far down the list it is. */
		id: z.string().uuid().optional(),
		/** Units to skip. The plain list's first page also holds every pinned thread, which comes again at its own place. */
		cursor: z.coerce.number().int().min(0).default(0),
		limit: z.coerce.number().int().min(1).max(100).default(40),
		/** Archived threads only; absent lists every thread that is not archived (#1101). */
		archived: QueryFlagSchema,
		/** Only threads with a pull request: the palette's Pull requests tab (#1101 19). */
		withPr: QueryFlagSchema,
		/** One group's own threads, or `none` for those in no group; every one, in the list's own order. */
		groupId: z.union([z.string().uuid(), z.literal("none")]).optional(),
		/** Only threads held by their agent's usage limit (#1101 cat 17). */
		limited: QueryFlagSchema,
	}),
);
export type ThreadFeedQuery = z.infer<typeof ThreadFeedQuerySchema>;

/** A row: the run, its context names, and the plain-text line under its title. */
/**
 * Automatic PR updates and cron fires held (#1024 surface F): `loop_guard` clears when the
 * user watches that PR again. `ceiling` is history only: the daily ceiling is gone (#1334 L10).
 */
export const AutoPauseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		reason: z.enum(["ceiling", "loop_guard"]),
		prId: z.string().optional(),
		since: DateStringSchema,
	}),
);
export type AutoPause = z.infer<typeof AutoPauseSchema>;

/** Per thread: `default` follows Settle quiet threads; `never` keeps it out of Settled until settled by hand. */
export const AUTO_SETTLE_MODES = ["default", "never"] as const;
export const AutoSettleSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(AUTO_SETTLE_MODES),
);
export type AutoSettle = z.infer<typeof AutoSettleSchema>;

/** `PUT /threads/{id}/auto-settle`. */
export const SetAutoSettleSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid(), mode: AutoSettleSchema }),
);
export const AutoSettleResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string(), autoSettle: AutoSettleSchema }),
);

export const ThreadRowSchema = /* @__PURE__ */ lazySchema(() =>
	InvestigationSchema.extend({
		section: ThreadSectionSchema,
		lastActivityAt: DateStringSchema,
		lastVisitedAt: DateStringSchema.nullable(),
		settledAt: DateStringSchema.nullable(),
		/** The latest outcome or failure has not been opened since it landed. */
		unseen: z.boolean(),
		/** The agent's latest sentence; untrusted, shown as plain text. */
		latestText: z.string().nullable(),
		projectName: z.string().nullable(),
		/** Who named the thread last; once `user`, the agent's titles are ignored. */
		titleSetBy: z.enum(["agent", "user"]).nullable(),
		/** `never`: quiet days never move it to Settled (#1334 L2). Absent on older APIs. */
		autoSettle: AutoSettleSchema.optional(),
		/** The newest ask the thread waits on, for the row's approval preview (#1024). */
		waitingAsk: z
			.object({ kind: AskKindSchema, title: z.string() })
			.nullable()
			.optional(),
		/** The thread's composer keeps unsent words or files (#1024). */
		hasDraft: z.boolean().optional(),
		/** The thread's newest linked pull request, for the hover card and the row glyph (#1024). */
		pr: ThreadRowPrSchema.optional(),
		/** A git state its worktree is stuck in, for the row's mark (#1101 bar 15.1). */
		git: GitStateSchema.nullable().optional(),
		/** The branch its workspace works on, for the row's meta line (#1105); null with none. */
		branch: z.string().max(300).nullable().optional(),
		/** Commits its branch holds over its base, read for live rows only; null when unknown (#1020). */
		commits: z.number().int().nonnegative().nullable().optional(),
		/**
		 * The thread waits on its provider (#1024 surface F, #1101): Limited with its reset
		 * or next try, or Blocked (`stopState(mode)`) with no timer; null otherwise.
		 */
		limit: z
			.object({
				resetsAt: DateStringSchema.nullable(),
				mode: FailureModeSchema.optional(),
				/** When PrismaLens tries again; absent when it will not by itself. */
				nextAttemptAt: DateStringSchema.optional(),
				/** With no known reset, `nextAttemptAt` is this try: "next try 08:37 (try 2 of 7)". */
				nextTry: NextTrySchema.optional(),
			})
			.nullable()
			.optional(),
		/** Automatic updates are paused until a person acts; the row lists under Waiting for you. */
		paused: AutoPauseSchema.nullable().optional(),
		/** Messages that wait for its agent, and whether they are held until a person resumes it. */
		line: z
			.object({
				waiting: z.number().int().nonnegative(),
				paused: z.boolean(),
			})
			.optional(),
		/** Failed only: what its Retry sends, as in the thread's line. */
		retrySends: RetrySendsSchema.optional(),
		/** The thread whose agent started it, or that a person forked it from; null otherwise (#1101 cat 10). */
		startedBy: z
			.object({
				id: z.string(),
				title: z.string().nullable(),
				link: z.string(),
				via: z.enum(STARTED_BY_VIAS),
			})
			.nullable()
			.optional(),
		/** Its one status and the reason behind it (#1101 category 2). */
		state: ThreadStatusInfoSchema.optional(),
		/** Pinned rows list first; null when not pinned (#1101 category 20). */
		pinnedAt: DateStringSchema.nullable().optional(),
		/** Archived threads leave the list until the archived filter shows them. */
		archivedAt: DateStringSchema.nullable().optional(),
		groupId: z.string().nullable().optional(),
		/**
		 * Its place in its group, or among the ungrouped, lowest first. Null sorts by
		 * activity, above every thread with a place.
		 */
		listPosition: z.number().nullable().optional(),
		/** The same in Pinned. */
		pinPosition: z.number().nullable().optional(),
	}),
);
export type ThreadRow = z.infer<typeof ThreadRowSchema>;

/** One thread, which pages as one unit. */
export const ThreadUnitSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		section: ThreadSectionSchema,
		threads: z.array(ThreadRowSchema).min(1),
	}),
);
export type ThreadUnit = z.infer<typeof ThreadUnitSchema>;

export const ThreadFeedSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		units: z.array(ThreadUnitSchema),
		nextCursor: z.number().int().nullable(),
		/** Units per section over the whole filtered list, never one page. */
		counts: z.object({
			needs: z.number().int(),
			working: z.number().int(),
			active: z.number().int(),
			settled: z.number().int(),
			/** Threads, not units, that need you: the list header's count (#1101 cat 1 item 2). */
			needsThreads: z.number().int().optional(),
			/** Of those, the ones that wait on an answer. */
			needsAnswers: z.number().int().optional(),
			/** When the next failure already seen stops needing you by age alone; absent with none. */
			needsUntil: DateStringSchema.optional(),
		}),
	}),
);
export type ThreadFeed = z.infer<typeof ThreadFeedSchema>;

export const ThreadIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid() }),
);

/** Settle or unsettle; on an incident's thread it covers the incident's block. */
export const SettledStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		settledAt: DateStringSchema.nullable(),
		/** The settle this came from: Undo that carries it leaves a newer settle alone. */
		settleActionId: z.string().max(80).optional(),
		/** Why it was settled before, and what that settle ended; absent when it was not. */
		settledBy: SettledBySchema.optional(),
		settleEnds: SettleEndsSchema.optional(),
	}),
);

export type SettledState = z.infer<typeof SettledStateSchema>;

export const SettleThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		settled: z.boolean(),
		/** On Undo: each thread's state from Settle's `previous`, restored exactly. */
		restore: z.array(SettledStateSchema).optional(),
		/** On Reopen: the settle it was pressed on (`SettledInfo.actionId`); a newer one is left standing. */
		onlyIf: z.string().max(80).nullable().optional(),
		/** Required when the block has a running run: settling stops it at once. */
		stopRunning: z.boolean().optional(),
	}),
);

/** What settling removes from one directory a thread worked in (#1024 surface F). */
export const WorktreeVerdictSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		threadId: z.string().uuid(),
		dir: z.string(),
		action: z.enum(["remove", "keep"]),
		/** Why it is kept, e.g. "2 uncommitted files". */
		reason: z.string().optional(),
	}),
);
export type WorktreeVerdict = z.infer<typeof WorktreeVerdictSchema>;

/** `GET /threads/{id}/settle-preview`: what settling the block would end. */
export const SettlePreviewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		wakes: z.number().int().nonnegative(),
		watches: z.number().int().nonnegative(),
		crons: z.number().int().nonnegative(),
		/** Commands running outside a turn. */
		commands: z.number().int().nonnegative(),
		/** Running runs in the block; non-zero needs `stopRunning`. Threads it started run on. */
		running: z.number().int().nonnegative(),
		worktrees: z.array(WorktreeVerdictSchema),
	}),
);
export type SettlePreview = z.infer<typeof SettlePreviewSchema>;

/** Settle's answer; `undoUntil` is the one Undo deadline, null on unsettle. */
export const SettleResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		ids: z.array(z.string()),
		previous: z.array(SettledStateSchema),
		undoUntil: DateStringSchema.nullable(),
		/** What the teardown ends once Undo's window closes; null on unsettle. */
		ended: SettlePreviewSchema.nullable(),
	}),
);
export type SettleResponse = z.infer<typeof SettleResponseSchema>;

/** How long Undo can take a settle back before its teardown ends its jobs. */
export const SETTLE_UNDO_MS = 8_000;

/** A settle refused: a running run without `stopRunning`, Undo after `undoUntil`, or of a settle since replaced. */
export const SettleRefusalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		reason: z.enum(["running", "ended", "changed"]),
		running: z.number().int().nonnegative().optional(),
	}),
);

/** Pin or unpin, archive or unarchive one thread (#1101 category 20). */
export const ThreadFlagSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		on: z.boolean(),
	}),
);
export const ThreadFlagResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		at: DateStringSchema.nullable(),
	}),
);

/**
 * Fork here or Side question (#1101 category 20): a child thread under this one that
 * reads it as a reference. A side question leaves the parent's own run untouched either way.
 */
export const ForkThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			id: z.string().uuid(),
			// An older server must reject recovery rather than silently creating a plain fork.
			mode: z.enum(["fork", "side", "retry"]),
			text: z.string().trim().max(MESSAGE_TEXT_MAX),
			/** Fork from a response: the response it starts from, as a quote (#1101 sheet §2). */
			quotes: z.array(QuoteSchema).max(MAX_QUOTES_PER_MESSAGE).optional(),
			/** The composer's agent, model and effort picks (#1166); absent fields keep the parent's. */
			acceptRating: RunChoiceSchema.shape.acceptRating,
			harness: RunChoiceSchema.shape.harness,
			model: RunChoiceSchema.shape.model,
			effort: RunChoiceSchema.shape.effort,
			fast: RunChoiceSchema.shape.fast,
			accessLevel: RunChoiceSchema.shape.accessLevel,
		})
		.refine(
			(v) => v.mode === "retry" || (v.text.length > 0 && v.text.length <= 4000),
			{ path: ["text"], message: "Enter a message of up to 4000 characters." },
		),
);
export const ForkThreadResponseSchema = /* @__PURE__ */ lazySchema(
	() => StartThreadResponseSchema,
);

/** "Continue as thread": a new idle thread holding a sub-agent's work; the thread it ran in is untouched. */
export const ContinueSubagentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		sessionId: z.string().min(1),
	}),
);
export type ContinueSubagentInput = z.infer<typeof ContinueSubagentSchema>;
/** A thread opened from another's work: nothing runs until its first message. */
export const OpenedThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ investigationId: z.string().uuid() }),
);

/** `POST /threads/statuses`: the closed-set status of each named thread, for every surface (#1101 category 2). */
export const ThreadStatusesInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		ids: z.array(z.string().uuid()).min(1).max(200),
	}),
);
export const ThreadStatusesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		statuses: z.record(z.string(), ThreadStatusInfoSchema),
	}),
);
export type ThreadStatuses = z.infer<typeof ThreadStatusesSchema>;

/** Every open ask across threads, for the list's rows (#1101 category 8). */
export const ThreadAsksSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		asks: z.array(
			z.object({
				ask: PendingAskSchema,
				/** The run that opened it ended: only a durable tool ask stays answerable. */
				ended: z.boolean(),
				/** The thread's access level when the ask opened, for the card's mode line. */
				accessLevel: AccessLevelSchema.nullable(),
			}),
		),
	}),
);
export type ThreadAsks = z.infer<typeof ThreadAsksSchema>;

/** A thread title: one line of plain text (#1020). */
export const THREAD_TITLE_MAX = 80;

export const RenameThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		title: z.string().trim().min(1).max(THREAD_TITLE_MAX),
	}),
);

export const ThreadSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** A thread with no incident settles after this many quiet days; outstanding work keeps it (#1334 L2). */
		settleAfterDays: z.number().int().min(1).max(90),
		/** Where a new local repo's threads start working; absent is a new worktree (#1024). */
		newThreadsWorkIn: WorkInSchema.optional(),
		/** A thread's cron limits (#1334 L10); an absent one is `CRON_LIMIT_DEFAULTS`. */
		cron: z
			.object({
				jobs: z
					.number()
					.int()
					.min(CRON_LIMIT_RANGES.jobs.min)
					.max(CRON_LIMIT_RANGES.jobs.max)
					.optional(),
				minGapMinutes: z
					.number()
					.int()
					.min(CRON_LIMIT_RANGES.minGapMinutes.min)
					.max(CRON_LIMIT_RANGES.minGapMinutes.max)
					.optional(),
				expiresDays: z
					.number()
					.int()
					.min(CRON_LIMIT_RANGES.expiresDays.min)
					.max(CRON_LIMIT_RANGES.expiresDays.max)
					.optional(),
			})
			.optional(),
	}),
);
export type ThreadSettings = z.infer<typeof ThreadSettingsSchema>;
export const DEFAULT_SETTLE_AFTER_DAYS = 7;

export const UploadDraftAttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		draftKey: z.string().uuid(),
		file: z.file(),
	}),
);

export const UploadThreadAttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		file: z.file(),
	}),
);

/** One project's threads at a glance; the sidebar's own counts for the same threads. */
export const ProjectActivitySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		repositoryId: z.string(),
		lastUsedAt: DateStringSchema,
		/** Threads that need the person. */
		waits: z.number().int(),
		works: z.number().int(),
		/** Its open pull requests, the one that needs most first. */
		pulls: z
			.array(
				z.object({
					url: z.string(),
					number: z.number().int(),
					title: z.string().nullable(),
					tone: PrToneSchema,
				}),
			)
			.max(PROJECT_PULLS_MAX),
		pullCount: z.number().int(),
	}),
);
export type ProjectActivity = z.infer<typeof ProjectActivitySchema>;
export const ProjectActivitiesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ projects: z.array(ProjectActivitySchema) }),
);
export type ProjectActivities = z.infer<typeof ProjectActivitiesSchema>;
