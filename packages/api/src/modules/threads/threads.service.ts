// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import type {
	AutoPause,
	Investigation as InvestigationView,
	JobAttachment,
	MessageOrigin,
	ProjectActivities,
	ProjectActivity,
	PrTone,
	RetrySends,
	RunChoice,
	SettledBy,
	SettledState,
	SettleEnds,
	SettleResponse,
	StartThreadInput,
	ThreadFeed,
	ThreadFeedQuery,
	ThreadRow,
	ThreadSettings,
	ThreadStatusInfo,
	WorkIn,
} from "@prismalens/contracts";
import {
	AccessLevelSchema,
	type AskKind,
	AutoPauseSchema,
	type CanonicalEvent,
	CanonicalEventSchema,
	DEFAULT_SETTLE_AFTER_DAYS,
	FAILURE_NEEDS_MS,
	FailureModeSchema,
	type InvestigationJobData,
	isWorkflowTerminal,
	MESSAGE_ADDENDUM_MAX_CHARS,
	PROJECT_PULLS_MAX,
	pendingAsks,
	placeAttachments,
	RunWorkspaceSchema,
	SETTLE_UNDO_MS,
	type ThreadBatchFilter,
	ThreadSettingsSchema,
	WorkInSchema,
} from "@prismalens/contracts";
import { type Investigation, Prisma } from "@prismalens/database";
import { VIEW_ONLY } from "../../core/auth/owner.js";
import * as clock from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { requireReadyHarness } from "../../core/harness/ready-harness.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { stepText } from "../../core/live/step-text.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	busyReason,
	CheckoutUnreadable,
	checkoutRoot,
	checkoutWorktrees,
	sameCheckout,
} from "../../infrastructure/dispatch/checkout-lease.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import {
	canonical,
	FOLDER_BUSY,
	folderBusy,
} from "../../infrastructure/dispatch/folder-lock.js";
import { takeLeases } from "../../infrastructure/dispatch/thread-worktrees.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { hasWildcard, likePattern } from "../../shared/utils/literal-like.js";
import { consumeAfterSend, DraftsService } from "../composer/drafts.service.js";
import { AttachmentsService } from "../investigations/attachments.service.js";
import { workspaceCommits } from "../investigations/branch-commits.js";
import { workspaceGitState } from "../investigations/git-state.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { workspaceBranches } from "../investigations/remote-heads.js";
import { threadSubject } from "../investigations/run-scope.js";
import { ReferencesService } from "../references/references.service.js";
import { ProjectSettingsService } from "../repositories/project-settings.service.js";
import { shownFullName } from "../repositories/serialize-repository.js";
import { threadLink } from "../thread-tree/tree-text.js";
import { limitResetOf, nextTryOf } from "../wakes/session.js";
import {
	PullRequestsService,
	pullRequestView,
} from "./pull-requests.service.js";
import { isSettled } from "./settled.js";
import { SIDE_QUESTION } from "./side-question.js";
import { startedVia } from "./started-via.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";
import { listedUnits } from "./thread-order.js";
import {
	inherited,
	isGrouped,
	jobRepos,
	lastRootsOf,
	type PickedRoot,
	pickOne,
	pickRoots,
	ROOTS_PROJECT,
	RootChoiceError,
	type RootsProject,
	saveThreadRoots,
} from "./thread-roots.js";
import {
	isQuiet,
	type SectionFacts,
	threadSection,
	unitsOf,
} from "./thread-sections.js";
import {
	holdingWork,
	sectionThreads,
	settledByOf,
	settleEndsOf,
	ThreadStatusService,
} from "./thread-status.service.js";
import { renameThread } from "./thread-titles.js";

const SETTINGS_KEY = "threads.list";
const PROJECT_CHANGED =
	"This project's repositories changed. Look at them again, then send.";
const NOT_A_CHECKOUT =
	"Only a project on a local git repository can work in its checkout.";
/** The newest threads the list ranks; older ones stay reachable by search. */
const FEED_CAP = 500;

/** Which pull request of a project shows first: the one that needs most. */
const PULL_ORDER: readonly PrTone[] = [
	"failing",
	"attention",
	"ready",
	"open",
	"draft",
	"unknown",
];

/** The stored group a `groupId` filter names. */
const groupOf = (id: string) => (id === "none" ? null : id);

const FEED_INCLUDE = {
	repository: { select: { sourceKind: true, url: true, fullName: true } },
} satisfies Prisma.InvestigationInclude;

/** Who started a thread (#1101 cat 10): its starter, its chain, and a label (`fork`) or none. */
export interface TreePlacement {
	parentId: string;
	/** Where the start chain began; null for a person's fork or side question. */
	rootId: string | null;
	role: string | null;
	depth: number;
	title: string;
	/** The pending action that started it: a retried start finds this thread again. */
	actionId: string;
	/** Whether each finished turn's result goes to `parentId`; absent for a person's fork or side question. */
	report?: "on_end" | "none";
	/** Runs in the start's transaction before this thread is placed, so a cap never counts it; a throw leaves no thread. */
	admit?: (tx: Prisma.TransactionClient) => Promise<void>;
	/** Who wrote the opening message: the thread that started this one, or the person who forked it. */
	origin: MessageOrigin;
	/** The commit or ref each repo is checked out at; absent takes the default branch. */
	at?: (repo: { url: string }) => string | undefined;
	/** Opens this one repository of the project, whatever its starter opens. */
	only?: string;
	/** Text the agent receives after the message: a fork's summary, a fix thread's evidence (#1176). */
	carry?: string;
	/** Another thread's work this one opens holding: it stays idle, and its first message starts the run. */
	holding?: CanonicalEvent[];
}

/** A thread an app a person connected starts. */
export interface AppPlacement {
	origin: MessageOrigin;
	/** Runs in the start's transaction before the thread is queued; a throw leaves no thread. */
	admit: (tx: Prisma.TransactionClient, id: string) => Promise<void>;
}

/** `settledAt` never changes without its `settleActionId`, which Undo compares. */
interface SettledWrite {
	settledAt: Date | null;
	settleActionId: string | null;
	/** Absent leaves the deadline as it is. */
	teardownAt?: Date | null;
	/** Set by a reopen alone; an Undo is none. */
	reopenedAt?: Date;
	settledBy: string | null;
	settleEnds: string | null;
}

interface OpenedRoots {
	project: RootsProject & { settingsRevision: number };
	roots: PickedRoot[];
	/** The person's own checkouts by repository; empty for new worktrees. */
	checkouts: Map<string, string>;
}

/** The trigger reason that keys a child to the action that started it. */
export const actionReason = (actionId: string) => `action:${actionId}`;

/** The chips a request named; each field it left out falls back to Settings. */
function runChoice({
	acceptRating,
	harness,
	agentInstance,
	model,
	effort,
	fast,
	agentMode,
}: RunChoice): RunChoice {
	return {
		...(acceptRating ? { acceptRating } : {}),
		...(harness ? { harness } : {}),
		...(agentInstance ? { agentInstance } : {}),
		...(model !== undefined ? { model } : {}),
		...(effort !== undefined ? { effort } : {}),
		...(fast !== undefined ? { fast } : {}),
		...(agentMode ? { agentMode } : {}),
	};
}

/**
 * A search for a pull or merge request (#1101 category 19): "412", "#412", "!412", "PR 412"
 * match its number; "PR" or "pull request" alone matches every thread with one.
 */
export function prSearch(search: string): Prisma.InvestigationWhereInput[] {
	const words = search
		.replace(/\b(pull|merge)\s+requests?\b|\b(prs?|mrs?)\b/gi, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!words) return [{ pullRequests: { some: {} } }];
	const n = /^[#!]?(\d{1,9})$/.exec(words)?.[1];
	return [
		{
			pullRequests: {
				some: n
					? { number: Number(n) }
					: {
							OR: [
								{ title: { contains: words } },
								{ url: { contains: words } },
							],
						},
			},
		},
	];
}

/** A thread list row; agent text such as the title is shown as plain text only. */
export function threadView(row: Investigation): InvestigationView {
	return {
		id: row.id,
		scheduleId: row.scheduleId,
		repositoryId: row.repositoryId,
		subject: threadSubject(row),
		status: row.status as InvestigationView["status"],
		kind: "chat",
		title: row.title,
		accessLevel: AccessLevelSchema.safeParse(row.accessLevel).data ?? null,
		harness: row.harness,
		model: row.model,
		effort: row.effort,
		fast: row.fast,
		startedAt: row.startedAt?.toISOString() ?? null,
		completedAt: row.completedAt?.toISOString() ?? null,
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		error: row.error,
		awaitingApprovalAt: row.awaitingApprovalAt?.toISOString() ?? null,
		origin: row.origin,
		schemaVersion: row.schemaVersion,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/**
 * Project, service and no-subject threads (#1020). Each is its own admission unit, so
 * two never collide; the agent checks are the incident chat's.
 */
/** A side question stays out of every list until Keep as thread makes it a fork. */
export const LISTED = {
	// A deleted thread leaves every list at once, before Undo's window closes (#1334 L16).
	deleteAt: null,
	OR: [{ role: null }, { role: { not: SIDE_QUESTION } }],
};

@Injectable()
export class ThreadsService {
	private readonly logger = new Logger(ThreadsService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly investigations: InvestigationsService,
		private readonly dispatch: DispatchService,
		private readonly harness: HarnessService,
		private readonly attachments: AttachmentsService,
		private readonly drafts: DraftsService,
		private readonly references: ReferencesService,
		private readonly pullRequests: PullRequestsService,
		private readonly lifecycle: ThreadLifecycleService,
		@Optional() private readonly status?: ThreadStatusService,
		@Optional() private readonly projects?: ProjectSettingsService,
	) {}

	workingCount(): number {
		return this.dispatch.workingCount();
	}

	/** The group a thread is in now; null for none. */
	async groupIdOf(id: string): Promise<string | null> {
		const row = await this.prisma.investigation.findUnique({
			where: { id },
			select: { groupId: true },
		});
		return row?.groupId ?? null;
	}

	async admitted(investigationId: string) {
		const job = await this.prisma.job.findUnique({
			where: { investigationId },
			select: { id: true },
		});
		return job
			? { investigationId, jobId: job.id, queued: true as const }
			: null;
	}

	async start(
		input: StartThreadInput,
		tree?: TreePlacement,
		signal?: AbortSignal,
		app?: AppPlacement,
	): Promise<{
		investigationId: string;
		jobId: string | null;
		queued: boolean;
	}> {
		signal?.throwIfAborted();
		if (input.attemptId) {
			// A prior commit may already own the checkout and the uploaded files.
			const accepted = await this.admitted(input.attemptId);
			if (accepted) return accepted;
		}
		const subject = input.subject;
		const ids = {
			repositoryId: subject.kind === "project" ? subject.repositoryId : null,
		};
		const kind = "chat" as const;
		const helperPlace = subject.kind === "none" ? input.place : undefined;
		const project = ids.repositoryId
			? await this.prisma.repository.findUnique({
					where: { id: ids.repositoryId },
					select: {
						id: true,
						sourceKind: true,
						plain: true,
						url: true,
						removedAt: true,
						// Only a start that uses the saved choice must revalidate it at admission.
						workIn: !input.workIn && !input.worktree && !tree,
					},
				})
			: null;
		let checkout: string | null = null;
		let opened: OpenedRoots | null = null;
		if (ids.repositoryId) {
			if (!project || project.removedAt)
				throw new ORPCError("NOT_FOUND", { message: "Project not found" });

			opened = await this.rootsFor(project, input, tree);
			if (!tree && !opened)
				checkout = input.worktree
					? await this.worktreeFor(project, input.worktree)
					: await this.checkoutFor(project, input.workIn);
		} else if (input.workIn === "checkout" || input.worktree)
			throw new ORPCError("BAD_REQUEST", { message: NOT_A_CHECKOUT });
		const files = input.attachments ?? [];
		if (files.length && !input.draftKey)
			throw new ORPCError("BAD_REQUEST", {
				message: "Attach files to a draft first.",
			});
		if (input.draftKey)
			await this.attachments.checkDraft(input.draftKey, files);
		// A files-only start is named after its first file (#1101 category 7).
		const named =
			tree?.title ??
			(input.text.trim() || !input.draftKey
				? input.text
				: ((await this.attachments.draftNames(input.draftKey, files))[0] ??
					""));
		// A thread that starts nothing yet opens whatever its agent's state; its first message checks it.
		const choice = tree?.holding
			? runChoice(input)
			: await requireReadyHarness(this.harness, runChoice(input));
		// A cancelled send must leave the shared readiness probe running for other callers.
		signal?.throwIfAborted();
		const composed = await this.references.compose(input, {
			threadId: null,
			scope: input.draftScope ?? null,
		});
		const addendum = tree?.carry
			? [composed?.addendum, tree.carry].filter(Boolean).join("\n\n")
			: undefined;
		if (addendum && addendum.length > MESSAGE_ADDENDUM_MAX_CHARS)
			throw new ORPCError("BAD_REQUEST", {
				message:
					"The quotes and references leave no room for the carried context; remove some and try again.",
			});
		const context = addendum ? { ...composed, addendum } : composed;

		const source = { ...ids, helperPlace: helperPlace ?? null };
		const plain = await this.dispatch.threadRunOf(source);
		const pin = tree?.at;
		const pinned = pin
			? {
					...plain,
					repos: plain.repos.map((r) => {
						const at = pin(r);
						return at ? { ...r, at } : r;
					}),
				}
			: plain;
		// All tree placements use isolated workspaces, including a person's forks (#1024).
		const set = opened
			? {
					...plain,
					...jobRepos(opened.roots, opened.project, {
						...(pin ? { at: (r) => pin({ url: r.path }) } : {}),
						checkouts: opened.checkouts,
					}),
				}
			: pinned;
		const thread = tree
			? { ...set, byAgent: true }
			: { ...set, ...(checkout ? { checkout } : {}) };
		const checkouts = opened
			? [...opened.checkouts.values()]
			: checkout
				? [checkout]
				: [];
		let jobId!: string;
		const draftKey = input.draftKey;
		const repositoryId = ids.repositoryId;
		for (const path of checkouts) await this.dispatch.freeCheckout(path);
		signal?.throwIfAborted();
		const { investigation, created } = await this.investigations.startOrGet({
			...(input.attemptId ? { attemptId: input.attemptId } : {}),
			...(ids.repositoryId ? { repositoryId: ids.repositoryId } : {}),
			...(helperPlace ? { helperPlace } : {}),
			triggerType: "manual",
			...(tree ? { triggerReason: actionReason(tree.actionId) } : {}),
			kind,
			title: named,
			titleLength: (await this.harness.getSettings()).threadTitles?.maxLength,
			accessLevel: input.accessLevel ?? null,
			onCreate: async (tx, id) => {
				signal?.throwIfAborted();
				await tree?.admit?.(tx);
				await app?.admit(tx, id);
				if (repositoryId) {
					const current = await this.dispatch.threadRunOf(source, tx, project);
					if (current.subject === "none" || !isDeepStrictEqual(current, plain))
						throw new ORPCError("CONFLICT", {
							message: "The thread source changed. Refresh and try again.",
						});
				}
				let attachments: JobAttachment[] = [];
				if (input.groupId && !tree)
					await tx.investigation.updateMany({
						where: { id },
						data: {
							groupId: (
								await tx.threadGroup.findUnique({
									where: { id: input.groupId },
									select: { id: true },
								})
							)?.id,
						},
					});
				if (tree)
					await tx.investigation.update({
						where: { id },
						data: {
							parentId: tree.parentId,
							rootId: tree.rootId,
							role: tree.role,
							depth: tree.depth,
							report: tree.report ?? null,
							...(tree.title ? { titleSetBy: "agent" } : {}),
						},
					});
				if (opened) {
					await this.requireSameRoots(tx, opened);
					await saveThreadRoots(tx, id, opened.roots);
				}
				if (repositoryId && (await folderBusy(tx, repositoryId, id)))
					throw new ORPCError("CONFLICT", { message: FOLDER_BUSY });
				const busy = await takeLeases(tx, checkouts, id);
				if (busy) {
					const reason = await busyReason(tx, busy, id);
					throw new ORPCError("CONFLICT", {
						message: opened ? `${busy}: ${reason}` : reason,
					});
				}
				if (draftKey && files.length)
					attachments = placeAttachments(
						await this.attachments.claimDraft(draftKey, files, id, tx),
						files,
						input.attachmentsAt,
					);
				if (
					repositoryId &&
					input.workIn &&
					input.rememberWorkIn !== false &&
					!tree
				)
					await tx.repository.update({
						where: { id: repositoryId },
						data: { workIn: input.workIn },
					});
				if (repositoryId && opened && input.roots && !tree)
					await tx.repository.update({
						where: { id: repositoryId },
						data: {
							lastRoots: lastRootsOf(opened.project, input.roots),
						},
					});

				if (tree?.holding) {
					await this.holdIn(tx, id, tree.holding, {
						threadId: id,
						thread: { ...thread, carry: tree.carry ?? "" },
						startedBy: "person",
						kind,
						...choice,
					});
					return;
				}
				try {
					jobId = await this.dispatch.enqueueThreadJob(
						{
							threadId: id,
							origin: tree?.origin ?? app?.origin ?? { kind: "person" },
							thread,
							...(tree?.rootId === null
								? { startedBy: "person" as const }
								: {}),
							kind,
							...(input.accessLevel ? { accessLevel: input.accessLevel } : {}),
							...(tree?.role === SIDE_QUESTION ? { toolFree: true } : {}),
							...choice,
							chat: {
								text: input.text,
								...(attachments.length ? { attachments } : {}),
								...(context ? { context } : {}),
							},
						},
						tx,
					);
					if (!jobId) throw new Error("No job id returned");
				} catch (cause) {
					throw new ORPCError("INTERNAL_SERVER_ERROR", {
						message: "The thread could not be queued. Try again.",
						cause,
					});
				}
				signal?.throwIfAborted();
			},
		});
		if (input.attemptId && !created) {
			const accepted = await this.admitted(investigation.id);
			if (accepted) return accepted;
			throw new ORPCError("CONFLICT", {
				message: "This thread already exists.",
			});
		}
		if (tree?.holding)
			return { investigationId: investigation.id, jobId: null, queued: false };
		try {
			await this.dispatch.startAdmitted(investigation.id);
		} catch {
			this.logger.warn(
				"Could not notify the dispatcher for thread " + investigation.id,
			);
		}
		try {
			await this.references.cite(investigation.id, input);
		} catch {
			this.logger.warn(
				"Could not cite references for thread " + investigation.id,
			);
		}
		await consumeAfterSend(this.drafts, input.draftScope, input.draftRev);
		return { investigationId: investigation.id, jobId, queued: true };
	}

	/** Leaves the new thread idle: it holds `events` as its own, and the run its first message starts. */
	private async holdIn(
		tx: Prisma.TransactionClient,
		id: string,
		events: CanonicalEvent[],
		run: InvestigationJobData,
	): Promise<void> {
		const now = clock.date();
		await tx.investigation.update({
			where: { id },
			data: {
				status: "completed",
				completedAt: now,
				// Whoever opened it is looking at it: nothing in it is new to them.
				lastVisitedAt: now,
				liveTurn: null,
				harness: run.harness ?? null,
				agentInstance: run.agentInstance ?? null,
				model: run.model ?? null,
				effort: run.effort ?? null,
			},
		});
		await tx.investigationEvent.createMany({
			data: events.map((e, seq) => ({
				investigationId: id,
				seq,
				branchId: "run",
				event: JSON.stringify({ ...e, runId: id, branchId: "run", seq }),
				// Not later than the visit above, or the thread opens unread.
				createdAt: now,
			})),
		});
		// Read to its end, so it opens on the result with no "new since" line.
		const { eventGeneration, eventOrdinal } =
			await tx.investigation.findUniqueOrThrow({
				where: { id },
				select: { eventGeneration: true, eventOrdinal: true },
			});
		await tx.threadRead.create({
			data: {
				investigationId: id,
				generation: eventGeneration,
				ordinal: eventOrdinal,
				readAt: now,
			},
		});
		await this.dispatch.holdThreadJob(run, tx);
	}

	/** The repositories a thread on this project opens as a set; null when it is the project's one. */
	private async rootsFor(
		repo: { id: string; workIn: string | null },
		input: StartThreadInput,
		tree: TreePlacement | undefined,
	): Promise<OpenedRoots | null> {
		if (input.worktree) return null;
		const load = () =>
			this.prisma.repository.findUnique({
				where: { id: repo.id },
				select: ROOTS_PROJECT,
			});
		let project = await load();
		// A folder added before its repositories were looked for: look once, now.
		if (project?.plain && !project.members?.length && this.projects) {
			await this.projects.scan(repo.id).catch(() => null);
			project = await load();
		}
		if (!project?.members) return null;
		const from =
			tree && !tree.only
				? await this.prisma.threadRoot.findMany({
						where: { threadId: tree.parentId },
						orderBy: { position: "asc" },
					})
				: [];
		if (!from.length && !isGrouped(project)) return null;
		// A thread from before the project held several keeps its one repository, and so do its forks.
		if (tree && !tree.only && !from.length && !project.plain) return null;
		if (
			input.projectRevision !== undefined &&
			input.projectRevision !== project.settingsRevision
		)
			throw new ORPCError("CONFLICT", { message: PROJECT_CHANGED });
		let roots: PickedRoot[];
		try {
			roots = tree?.only
				? pickOne(project, tree.only)
				: from.length
					? inherited(from)
					: pickRoots(project, input.roots);
		} catch (e) {
			if (!(e instanceof RootChoiceError)) throw e;
			throw new ORPCError("BAD_REQUEST", {
				message: e.message,
				...(e.choose
					? {
							data: {
								chooseRoots: e.choose,
								revision: project.settingsRevision,
							},
						}
					: {}),
			});
		}
		const checkouts = new Map<string, string>();
		const workIn = tree
			? "worktree"
			: (input.workIn ??
				WorkInSchema.safeParse(repo.workIn).data ??
				(await this.getSettings()).newThreadsWorkIn ??
				"worktree");
		if (workIn === "checkout")
			for (const r of roots) {
				if (r.skipped) continue;
				const at = await checkoutRoot(r.path).catch((e: unknown) => {
					if (e instanceof CheckoutUnreadable)
						throw new ORPCError("SERVICE_UNAVAILABLE", {
							message: `${r.name}: ${e.message}`,
						});
					throw e;
				});
				if (!at || !sameCheckout(at, r.path))
					throw new ORPCError("CONFLICT", {
						message: `Your checkout of ${r.name} at ${r.path} is gone or is not a git repository. Start in a new worktree, or without it.`,
					});
				checkouts.set(r.memberId, at);
			}
		return { project, roots, checkouts };
	}

	/** Inside the start's transaction: the project's list is still the one the choice was made from. */
	private async requireSameRoots(
		tx: Prisma.TransactionClient,
		{ project, roots }: OpenedRoots,
	): Promise<void> {
		const now = await tx.repository.findUnique({
			where: { id: project.id },
			select: { settingsRevision: true, members: true },
		});
		const paths = new Map(now?.members.map((m) => [m.id, m.path]));
		const known = new Set(project.members.map((m) => m.id));
		if (
			now?.settingsRevision !== project.settingsRevision ||
			roots.some(
				(r) => known.has(r.memberId) && paths.get(r.memberId) !== r.path,
			)
		)
			throw new ORPCError("CONFLICT", { message: PROJECT_CHANGED });
	}

	/**
	 * Where a new thread on this project works (#1024): the request's choice, else the project's
	 * remembered one, else Settings. Only a local git project works in its checkout; answers its
	 * top level as the disk names it, or null for a new worktree.
	 */
	private async checkoutFor(
		repo: {
			sourceKind: string;
			plain: boolean;
			url: string;
			workIn: string | null;
		},
		asked: WorkIn | undefined,
	): Promise<string | null> {
		const local = repo.sourceKind === "folder" && !repo.plain;
		if (asked === "checkout" && !local)
			throw new ORPCError("BAD_REQUEST", { message: NOT_A_CHECKOUT });
		if (!local) return null;
		const chosen =
			asked ??
			WorkInSchema.safeParse(repo.workIn).data ??
			(await this.getSettings()).newThreadsWorkIn ??
			"worktree";
		if (chosen !== "checkout") return null;
		const root = await checkoutRoot(repo.url).catch((e: unknown) => {
			if (e instanceof CheckoutUnreadable)
				throw new ORPCError("SERVICE_UNAVAILABLE", { message: e.message });
			throw e;
		});
		if (!root)
			throw new ORPCError("CONFLICT", {
				message: `Your checkout ${repo.url} is gone or is not a git repository. Start this thread in a new worktree instead.`,
			});
		return root;
	}

	/** An existing worktree of a local git project, borrowed as its checkout is; only one git lists. */
	private async worktreeFor(
		repo: { sourceKind: string; plain: boolean; url: string },
		asked: string,
	): Promise<string> {
		if (repo.sourceKind !== "folder" || repo.plain)
			throw new ORPCError("BAD_REQUEST", { message: NOT_A_CHECKOUT });
		const trees = await checkoutWorktrees(repo.url).catch((e: unknown) => {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: e instanceof Error ? e.message : String(e),
			});
		});
		// A path git listed is taken as given; only another spelling of it needs resolving.
		const exact = trees.find((t) => t.path === asked);
		if (exact) return exact.path;
		const wanted = await canonical(asked).catch(() => null);
		// Unresolved but still on disk (a slow or busy read) is no proof the worktree went away.
		if (
			!wanted &&
			(await access(asked).then(
				() => true,
				(e) => e?.code !== "ENOENT",
			))
		)
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `Couldn't read ${asked} just now. Try again.`,
			});
		const found = wanted ? trees.find((t) => t.path === wanted) : undefined;
		if (!found)
			throw new ORPCError("CONFLICT", {
				message: `${asked} is not a worktree of this project any more. Pick another, or start in a new worktree.`,
			});
		return found.path;
	}

	/** A project's own threads, newest first; never its schedules'. */
	async list(query: {
		repositoryId?: string;
		limit: number;
	}): Promise<InvestigationView[]> {
		if (!query.repositoryId) return [];
		const rows = await this.prisma.investigation.findMany({
			where: {
				deleteAt: null,
				scheduleId: null,
				repositoryId: query.repositoryId,
			},
			orderBy: { createdAt: "desc" },
			take: query.limit,
		});
		return rows.map(threadView);
	}

	/**
	 * Every thread in its section (#1020), paged by unit.
	 */
	async feed(q: ThreadFeedQuery, now = clock.date()): Promise<ThreadFeed> {
		const plain = !(
			q.search?.trim() ||
			q.section ||
			q.since ||
			q.archived ||
			q.withPr ||
			q.limited ||
			q.groupId
		);
		const sectioned = await this.sectioned(
			q,
			now,
			q.groupId ? undefined : FEED_CAP,
			plain,
		);
		const units = q.groupId ? listedUnits(sectioned) : unitsOf(sectioned);
		const counts = {
			needs: 0,
			working: 0,
			active: 0,
			settled: 0,
			needsThreads: 0,
			needsAnswers: 0,
		};
		for (const u of units) counts[u.section]++;
		let needsUntil = Number.POSITIVE_INFINITY;
		for (const t of sectioned) {
			if (t.section !== "needs") continue;
			if (t.state?.status === "failed" && !t.unseen)
				needsUntil = Math.min(
					needsUntil,
					t.lastActivityAt.getTime() + FAILURE_NEEDS_MS,
				);
			counts.needsThreads++;
			const status =
				t.state?.status ?? (t.row.awaitingApprovalAt ? "approval" : null);
			if (status === "approval" || status === "question") counts.needsAnswers++;
		}
		const listed = q.section
			? units.filter((u) => u.section === q.section)
			: units;
		const first = (u: (typeof listed)[number]) =>
			plain &&
			u.section !== "settled" &&
			u.threads.some((t) => !!t.row.pinnedAt);
		// Pinned threads keep their place in the pages too, so a pin made between two reads moves no cursor.
		const page = listed.filter(
			(u, i) =>
				(i >= q.cursor && i < q.cursor + q.limit) ||
				(q.cursor === 0 && first(u)),
		);
		const pageIds = page.flatMap((u) => u.threads.map((t) => t.id));
		const texts = await this.latestTexts(pageIds);
		const asks = await this.waitingAsks(
			page.flatMap((u) =>
				u.threads.filter((t) => t.row.awaitingApprovalAt).map((t) => t.id),
			),
		);
		const drafts = await this.drafts.withDrafts(
			pageIds.map((id) => `thread:${id}`),
		);
		const prs = await this.pullRequests.rowGlyphs(pageIds);
		const limits = await this.limits(pageIds);
		const waiting = await this.waitingCounts(pageIds);
		const retries = await this.retrySends(page.flatMap((u) => u.threads));
		// Settled rows are read as they were; only live ones pay for a git look.
		const looked = await Promise.all(
			page
				.flatMap((u) => u.threads)
				.map(async (t) => {
					const ws =
						RunWorkspaceSchema.safeParse(safeParseJsonObject(t.row.workspace))
							.data ?? null;
					const live = t.section !== "settled" && !t.row.archivedAt;
					const [branches, git, commits] = await Promise.all([
						workspaceBranches(ws, { folder: live }),
						live ? workspaceGitState(ws) : null,
						live ? workspaceCommits(ws) : null,
					]);
					const branch = branches.find((b) => b !== null) ?? null;
					return [t.id, { branch, git, commits }] as const;
				}),
		);
		const looks = new Map(looked);
		const starters = await this.starters(
			page.flatMap((u) => u.threads.map((t) => t.row)),
		);
		return {
			units: page.map((u) => {
				return {
					section: u.section,
					threads: u.threads.map(
						(t): ThreadRow => ({
							...threadView(t.row),
							rootCause: t.row.rootCause,
							section: t.section,
							lastActivityAt: t.lastActivityAt.toISOString(),
							lastVisitedAt: t.row.lastVisitedAt?.toISOString() ?? null,
							settledAt: t.row.settledAt?.toISOString() ?? null,
							unseen: t.unseen,
							latestText: texts.get(t.id) ?? null,
							projectName: t.row.repository
								? shownFullName(t.row.repository)
								: null,
							startedBy: starters.get(t.id) ?? null,
							titleSetBy:
								t.row.titleSetBy === "user" || t.row.titleSetBy === "agent"
									? t.row.titleSetBy
									: null,
							autoSettle: t.row.autoSettle === "never" ? "never" : "default",
							waitingAsk: asks.get(t.id) ?? null,
							hasDraft: drafts.has(`thread:${t.id}`),
							...(prs.has(t.id) ? { pr: prs.get(t.id) } : {}),
							branch: looks.get(t.id)?.branch ?? null,
							git: looks.get(t.id)?.git ?? null,
							commits: looks.get(t.id)?.commits ?? null,
							limit: limits.get(t.id) ?? null,
							paused: pausedOf(t.row.autoPause),
							...(waiting.has(t.id)
								? {
										line: {
											waiting: waiting.get(t.id) as number,
											paused: !!t.row.pausedAt,
										},
									}
								: {}),
							...(retries.has(t.id) ? { retrySends: retries.get(t.id) } : {}),
							...(t.state ? { state: t.state } : {}),
							pinnedAt: t.row.pinnedAt?.toISOString() ?? null,
							archivedAt: t.row.archivedAt?.toISOString() ?? null,
							groupId: t.row.groupId,
							listPosition: t.row.listPosition,
							pinPosition: t.row.pinPosition,
						}),
					),
				};
			}),
			nextCursor:
				q.cursor + q.limit < listed.length ? q.cursor + q.limit : null,
			counts: {
				...counts,
				...(Number.isFinite(needsUntil)
					? { needsUntil: new Date(needsUntil).toISOString() }
					: {}),
			},
		};
	}

	/** What each project's threads are doing; its counts are the sidebar's own. */
	async byProject(now = clock.date()): Promise<ProjectActivities> {
		const inProject = { AND: [LISTED], repositoryId: { not: null } };
		const [last, listed, pulls] = await Promise.all([
			this.prisma.investigation.groupBy({
				by: ["repositoryId"],
				where: inProject,
				_max: { createdAt: true, startedAt: true, completedAt: true },
			}),
			this.sectioned({}, now, FEED_CAP),
			this.prisma.pullRequest.findMany({
				where: {
					state: { in: ["open", "draft"] },
					investigation: { ...inProject, archivedAt: null },
				},
				include: { investigation: { select: { repositoryId: true } } },
				orderBy: { createdAt: "desc" },
			}),
		]);
		const out = new Map<string, ProjectActivity>();
		for (const { repositoryId, _max } of last) {
			if (!repositoryId) continue;
			const times = [_max.createdAt, _max.startedAt, _max.completedAt];
			out.set(repositoryId, {
				repositoryId,
				lastUsedAt: new Date(
					Math.max(...times.map((t) => t?.getTime() ?? 0)),
				).toISOString(),
				waits: 0,
				works: 0,
				pulls: [],
				pullCount: 0,
			});
		}
		for (const t of listed) {
			const of = out.get(t.row.repositoryId ?? "");
			if (!of) continue;
			if (t.section === "needs") of.waits++;
			if (t.section === "working") of.works++;
			const at = t.lastActivityAt.toISOString();
			if (at > of.lastUsedAt) of.lastUsedAt = at;
		}
		// Two threads may hold one pull request.
		const seen = new Set<string>();
		for (const row of pulls) {
			const id = row.investigation.repositoryId ?? "";
			const of = out.get(id);
			if (!of || seen.has(`${id} ${row.url}`)) continue;
			seen.add(`${id} ${row.url}`);
			of.pullCount++;
			const { url, number, title, tone } = pullRequestView(row);
			of.pulls.push({ url, number, title, tone });
		}
		const rank = (p: { tone: PrTone }) => PULL_ORDER.indexOf(p.tone);
		for (const of of out.values())
			of.pulls = of.pulls
				.sort((a, b) => rank(a) - rank(b))
				.slice(0, PROJECT_PULLS_MAX);
		return { projects: [...out.values()] };
	}

	/** How many messages wait in each thread's line, in one query; a thread with none is left out. */
	private async waitingCounts(ids: string[]): Promise<Map<string, number>> {
		const rows = await this.prisma.queueItem.groupBy({
			by: ["investigationId"],
			where: {
				investigationId: { in: ids },
				state: "waiting",
				kind: "message",
			},
			_count: { _all: true },
		});
		return new Map(rows.map((r) => [r.investigationId, r._count._all]));
	}

	/** What Retry sends on each failed thread, where that isn't "Try that again.". */
	private async retrySends(
		threads: { id: string; row: { status: string } }[],
	): Promise<Map<string, RetrySends>> {
		const found = await Promise.all(
			threads
				.filter((t) => t.row.status === "failed")
				.map(async ({ id }) => {
					const retry = await this.dispatch.retryOf(id);
					return retry ? ([[id, retry.what]] as const) : [];
				}),
		);
		return new Map(found.flat());
	}

	/** Every listed thread the filter names, however many (#1334 L16). */
	async matching(
		f: Omit<ThreadBatchFilter, "startedBy">,
		now = clock.date(),
	): Promise<string[]> {
		const rows = await this.sectioned(
			{
				search: f.search,
				repositoryId: f.repositoryId,
				archived: f.archived,
			},
			now,
		);
		const quiet = f.quietSince ? new Date(f.quietSince) : null;
		return rows
			.filter(
				(r) =>
					(!f.section || r.section === f.section) &&
					(!quiet || r.lastActivityAt < quiet),
			)
			.map((r) => r.id);
	}

	/** The listed threads a query finds, each in its section; at most `cap`, newest first. */
	private async sectioned(
		q: Pick<
			ThreadFeedQuery,
			| "id"
			| "search"
			| "repositoryId"
			| "archived"
			| "withPr"
			| "since"
			| "groupId"
			| "limited"
		>,
		now: Date,
		cap?: number,
		plain = false,
	) {
		const { settleAfterDays } = await this.getSettings();
		const search = q.search?.trim();
		const literal =
			search && hasWildcard(search)
				? await this.literalThreadIds(search, q, cap)
				: null;
		const where: Prisma.InvestigationWhereInput = literal
			? {
					id: { in: literal },
					archivedAt: q.archived ? { not: null } : null,
					AND: [LISTED],
				}
			: {
					AND: [LISTED],
					archivedAt: q.archived ? { not: null } : null,
					...(q.id ? { id: q.id } : {}),
					...(q.groupId ? { groupId: groupOf(q.groupId) } : {}),
					...(q.repositoryId ? { repositoryId: q.repositoryId } : {}),
					...(q.withPr ? { pullRequests: { some: {} } } : {}),
					...(q.limited ? { wakes: { some: { kind: "limit" } } } : {}),
					...(search
						? {
								OR: [
									{ title: { contains: search } },
									{
										repository: { is: { fullName: { contains: search } } },
									},
									...prSearch(search),
								],
							}
						: {}),
				};
		const rows = await this.prisma.investigation.findMany({
			where,
			include: FEED_INCLUDE,
			orderBy: { updatedAt: "desc" },
			...(cap ? { take: cap } : {}),
		});
		// The plain list shows every pinned thread, whatever its age.
		if (plain && rows.length === cap) {
			const have = new Set(rows.map((r) => r.id));
			const pinned = await this.prisma.investigation.findMany({
				where: { ...where, pinnedAt: { not: null } },
				include: FEED_INCLUDE,
			});
			rows.push(...pinned.filter((r) => !have.has(r.id)));
		}
		const held = q.limited ? await this.limits(rows.map((r) => r.id)) : null;
		const kept = held ? rows.filter((r) => held.has(r.id)) : rows;
		return (
			await sectionThreads(this.prisma, this.status, kept, now, settleAfterDays)
		).filter((r) => !q.since || r.lastActivityAt >= q.since);
	}

	/**
	 * Threads stopped on their provider (#1101): a pending `limit` wake (Limited, with
	 * its reset and next try), or a skipped one that gave up or is Blocked. The newest
	 * wake per thread decides; a live run shows none.
	 */
	/** Each row's starter, or the thread a person forked it from (#1101 cat 10). */
	private async starters(
		rows: {
			id: string;
			parentId: string | null;
			role: string | null;
			triggerReason: string | null;
		}[],
	): Promise<Map<string, NonNullable<ThreadRow["startedBy"]>>> {
		const ids = [
			...new Set(rows.flatMap((r) => (r.parentId ? [r.parentId] : []))),
		];
		if (!ids.length) return new Map();
		const found = new Map(
			(
				await this.prisma.investigation.findMany({
					where: { id: { in: ids } },
					select: { id: true, title: true, scheduleId: true },
				})
			).map((r) => [r.id, r]),
		);
		const out = new Map<string, NonNullable<ThreadRow["startedBy"]>>();
		for (const r of rows) {
			const by = r.parentId ? found.get(r.parentId) : undefined;
			if (!by) continue;
			out.set(r.id, {
				id: by.id,
				title: by.title,
				link: threadLink(by),
				via: startedVia(r),
			});
		}
		return out;
	}

	private async limits(
		ids: string[],
	): Promise<Map<string, NonNullable<ThreadRow["limit"]>>> {
		const out = new Map<string, NonNullable<ThreadRow["limit"]>>();
		if (!ids.length) return out;
		const rows = await this.prisma.threadWake.findMany({
			where: { investigationId: { in: ids }, kind: "limit" },
			orderBy: { createdAt: "desc" },
			select: {
				investigationId: true,
				state: true,
				at: true,
				attempts: true,
				payload: true,
				investigation: {
					select: { limitResetsAt: true, status: true, autoResume: true },
				},
			},
		});
		const seen = new Set<string>();
		for (const r of rows) {
			if (seen.has(r.investigationId)) continue;
			seen.add(r.investigationId);
			// A nested select is a second read: a thread deleted between the two comes back null.
			if (!r.investigation || !isWorkflowTerminal(r.investigation.status))
				continue;
			let payload: {
				mode?: unknown;
				gaveUp?: unknown;
				blocked?: unknown;
				noTime?: unknown;
				maxAttempts?: unknown;
			} = {};
			try {
				payload = JSON.parse(r.payload ?? "{}") as typeof payload;
			} catch {
				payload = {};
			}
			const stopped = payload.gaveUp === true || payload.blocked === true;
			if (r.state !== "pending" && !(r.state === "skipped" && stopped))
				continue;
			const mode = FailureModeSchema.safeParse(payload.mode);
			const resetsAt = limitResetOf(
				payload as Record<string, unknown>,
				r.investigation.limitResetsAt,
			);
			const nextTry = nextTryOf(
				{
					state: r.state as "pending",
					attempts: r.attempts,
					payload: payload as Record<string, unknown>,
				},
				resetsAt,
			);
			out.set(r.investigationId, {
				resetsAt: resetsAt?.toISOString() ?? null,
				...(nextTry ? { nextTry } : {}),
				...(mode.success ? { mode: mode.data } : {}),
				...(r.state === "pending" && r.investigation.autoResume !== false
					? { nextAttemptAt: r.at.toISOString() }
					: {}),
			});
		}
		return out;
	}

	/** Each thread's newest waiting ask, from its ask events, legacy and new (#1024). */
	private async waitingAsks(
		ids: string[],
	): Promise<Map<string, { kind: AskKind; title: string }>> {
		const out = new Map<string, { kind: AskKind; title: string }>();
		if (ids.length === 0) return out;
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId: { in: ids },
				OR: [
					{ event: { contains: '"kind":"permission_' } },
					{ event: { contains: '"kind":"ask_' } },
				],
			},
			orderBy: { seq: "asc" },
			select: { investigationId: true, event: true },
		});
		const byThread = new Map<string, CanonicalEvent[]>();
		for (const r of rows) {
			const parsed = CanonicalEventSchema.safeParse(JSON.parse(r.event));
			if (!parsed.success) continue;
			const list = byThread.get(r.investigationId) ?? [];
			list.push(parsed.data);
			byThread.set(r.investigationId, list);
		}
		for (const [id, events] of byThread) {
			const newest = pendingAsks(id, events).at(-1);
			if (newest) out.set(id, { kind: newest.kind, title: newest.title });
		}
		return out;
	}

	/** The newest threads holding `search` as typed, `%` and `_` included, before the cap (#1020). */
	private async literalThreadIds(
		search: string,
		q: Pick<ThreadFeedQuery, "id" | "repositoryId" | "groupId">,
		cap = -1,
	): Promise<string[]> {
		const like = likePattern(search);
		const repositoryId = q.repositoryId ?? null;
		const inGroup = q.groupId
			? Prisma.sql`AND i.groupId IS ${groupOf(q.groupId)}`
			: Prisma.empty;
		const one = q.id ? Prisma.sql`AND i.id = ${q.id}` : Prisma.empty;
		const rows = await this.prisma.$queryRaw<{ id: string }[]>`
			SELECT i.id FROM threads i
			LEFT JOIN repositories r ON r.id = i.repositoryId
			WHERE (${repositoryId} IS NULL OR i.repositoryId = ${repositoryId}) ${inGroup} ${one}
				AND (i.title LIKE ${like} ESCAPE '\\'
					OR r.fullName LIKE ${like} ESCAPE '\\')
			ORDER BY i.updatedAt DESC
			LIMIT ${cap}`;
		return rows.map((r) => r.id);
	}

	/** Which of these the list shows as settled: by the user, or after its quiet days. */
	async settledOf(
		rows: ({ id: string } & SectionFacts)[],
		statuses: Map<string, ThreadStatusInfo>,
		now = clock.date(),
	): Promise<Set<string>> {
		const { settleAfterDays } = await this.getSettings();
		const quiet = rows.filter(
			(r) =>
				r.autoSettle !== "never" &&
				isQuiet({ lastActivityAt: r.lastActivityAt }, now, settleAfterDays),
		);
		const holding = await holdingWork(this.prisma, quiet);
		return new Set(
			rows
				.filter(
					(r) =>
						threadSection(
							{ ...r, holdsWork: holding.has(r.id) },
							now,
							settleAfterDays,
							statuses.get(r.id)?.status,
						) === "settled",
				)
				.map((r) => r.id),
		);
	}

	/** The agent's latest sentence per thread, plain text, capped. */
	private async latestTexts(ids: string[]): Promise<Map<string, string>> {
		const found = await Promise.all(
			ids.map((id) =>
				this.prisma.investigationEvent.findFirst({
					where: {
						foldedBy: null,
						investigationId: id,
						AND: [
							{ event: { contains: '"kind":"agent_step"' } },
							{ NOT: { event: { contains: '"text":""' } } },
						],
					},
					orderBy: { seq: "desc" },
					select: { investigationId: true, event: true },
				}),
			),
		);
		const texts = new Map<string, string>();
		for (const e of found) {
			const text = e ? stepText(e.event) : null;
			if (e && text) texts.set(e.investigationId, text);
		}
		return texts;
	}

	async visit(id: string): Promise<{ lastVisitedAt: string }> {
		const at = clock.date();
		if (!(await this.readState(id, { lastVisitedAt: at })))
			throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		return { lastVisitedAt: at.toISOString() };
	}

	/**
	 * Writes seen or settled state with the row's own updatedAt, which orders the feed (#1020).
	 * A row that changed in between is read again; false when the thread is gone,
	 * CONFLICT when three writes in a row lose the race.
	 */
	private async readState(
		id: string,
		data: { lastVisitedAt: Date } | SettledWrite,
		/** A put-back or an Undo writes only while the row still holds what that settle wrote. */
		onlyIf: { value?: Date | null; by?: string | null } = {},
	): Promise<boolean> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const row = await this.prisma.investigation.findUnique({
				where: { id },
				select: { updatedAt: true, settledAt: true, settleActionId: true },
			});
			if (!row) return false;
			if (
				onlyIf.value !== undefined &&
				(row.settledAt?.getTime() ?? null) !== (onlyIf.value?.getTime() ?? null)
			)
				return true;
			if (onlyIf.by !== undefined && row.settleActionId !== onlyIf.by)
				throw new ORPCError("CONFLICT", {
					message: "This thread was settled or reopened since",
					data: { reason: "changed" },
				});
			const { count } = await this.prisma.investigation.updateMany({
				where: {
					id,
					updatedAt: row.updatedAt,
					...(onlyIf.by !== undefined ? { settleActionId: onlyIf.by } : {}),
				},
				data: { ...data, updatedAt: row.updatedAt },
			});
			if (count) return true;
		}
		throw new ORPCError("CONFLICT", { message: "Thread changed, try again" });
	}

	/**
	 * All or nothing, by writing the earlier threads back, not by a transaction: on the SQLite adapter
	 * a rollback would also undo other requests' writes made on the shared connection meanwhile.
	 */
	private async writeSettled(
		writes: Array<{ id: string; onlyIfBy?: string | null } & SettledWrite>,
		prior: Map<string, SettledWrite>,
	): Promise<void> {
		const done: string[] = [];
		const wrote = new Map(writes.map((w) => [w.id, w.settledAt]));
		try {
			for (const { id, onlyIfBy, ...data } of writes) {
				await this.readState(
					id,
					data,
					onlyIfBy !== undefined ? { by: onlyIfBy } : {},
				);
				done.push(id);
			}
		} catch (e) {
			let unrestored = 0;
			for (const id of done.reverse())
				await this.readState(
					id,
					// The earlier action's id too, so the Undo it gave still works.
					{
						settledAt: null,
						settleActionId: null,
						settledBy: null,
						settleEnds: null,
						...prior.get(id),
					},
					{ value: wrote.get(id) ?? null },
				).catch(() => {
					unrestored++;
				});
			if (unrestored)
				throw new ORPCError("CONFLICT", {
					message: `Thread changed, and ${unrestored} already written could not be put back: reload before trying again`,
					cause: e,
				});
			throw e;
		}
	}

	/**
	 * Settling a thread settles it and marks it seen; threads it started run on
	 * (#1101 cat 20). Jobs end when Undo's
	 * window closes; a running run stops at once, and only with `stopRunning`.
	 */
	async settle(
		id: string,
		settled: boolean,
		restore?: SettledState[],
		opts: {
			stopRunning?: boolean;
			operate?: boolean;
			onlyIf?: string | null;
		} = {},
	): Promise<SettleResponse> {
		const block = await this.lifecycle.block(id);
		if (!block.length)
			throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		const ids = block;
		const rows = await this.prisma.investigation.findMany({
			where: { id: { in: ids } },
			select: {
				id: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
				teardownAt: true,
				settleActionId: true,
				settledBy: true,
				settleEnds: true,
			},
		});
		const prior = new Map(
			rows.map(({ id, lastActivityAt: _, updatedAt: __, ...state }) => [
				id,
				state,
			]),
		);
		const now = clock.date();
		if (!settled)
			return this.unsettle(id, block, rows, prior, now, restore, opts.onlyIf);
		const ended = await this.lifecycle.preview(id);
		if (ended.running && !opts.stopRunning)
			throw new ORPCError("CONFLICT", {
				message: `Settling stops ${ended.running} running ${ended.running === 1 ? "run" : "runs"}. Confirm to stop ${ended.running === 1 ? "it" : "them"}.`,
				data: { reason: "running", running: ended.running },
			});
		const ends =
			ended.wakes +
				ended.watches +
				ended.crons +
				ended.commands +
				ended.running >
				0 || ended.worktrees.some((w) => w.action === "remove");
		// Ending jobs or worktrees takes the permission Stop takes.
		if (ends && opts.operate === false)
			throw new ORPCError("FORBIDDEN", { message: VIEW_ONLY });
		let stopped = ended.running > 0;
		if (stopped) await this.lifecycle.stopRunning(ids);
		else {
			// A wake admitted after the preview is a running run the user has not confirmed.
			const late = await this.lifecycle.liveCount(ids);
			if (late) {
				if (!opts.stopRunning)
					throw new ORPCError("CONFLICT", {
						message: `Settling stops ${late} running ${late === 1 ? "run" : "runs"}. Confirm to stop ${late === 1 ? "it" : "them"}.`,
						data: { reason: "running", running: late },
					});
				await this.lifecycle.stopRunning(ids);
				stopped = true;
			}
		}
		await this.lifecycle.endProcesses(ids);
		// Taken after the runs and processes have ended, so their last write cannot post-date
		// it: a later lastActivityAt reads unsettled (isSettled).
		const settledAt = clock.date();
		const undoUntil = new Date(settledAt.getTime() + SETTLE_UNDO_MS);
		const settleActionId = randomUUID();
		await this.writeSettled(
			rows.map((r) => ({
				id: r.id,
				settledAt,
				settleActionId,
				settledBy: JSON.stringify({ by: "person" } satisfies SettledBy),
				// The preview counts the whole block, so only a thread on its own can say it.
				settleEnds:
					ids.length === 1 && ended.wakes + ended.watches + ended.crons
						? JSON.stringify({
								wakes: ended.wakes,
								watches: ended.watches,
								crons: ended.crons,
							} satisfies SettleEnds)
						: null,
				// A thread settled before keeps its own teardown, as Undo keeps its own state.
				...(isSettled(r) ? {} : { teardownAt: undoUntil }),
			})),
			prior,
		);
		return {
			ids,
			previous: rows.map((r) => ({
				id: r.id,
				settledAt: r.settledAt?.toISOString() ?? null,
				settleActionId,
				...(r.settledAt ? reasonOf(r) : {}),
			})),
			undoUntil: undoUntil.toISOString(),
			ended,
		};
	}

	/** Undo restores each thread's own state while its teardown waits; after it, "Already ended". */
	private async unsettle(
		id: string,
		block: string[],
		rows: Array<{
			id: string;
			settledAt: Date | null;
			lastActivityAt: Date | null;
			updatedAt: Date;
			teardownAt: Date | null;
		}>,
		prior: Map<string, SettledWrite>,
		now: Date,
		restore?: SettledState[],
		onlyIf?: string | null,
	): Promise<SettleResponse> {
		if (restore) {
			const named = rows.find((r) => r.id === id);
			const over =
				named &&
				isSettled(named) &&
				(!named.teardownAt || named.teardownAt <= now);
			if (over)
				throw new ORPCError("CONFLICT", {
					message: "Already ended",
					data: { reason: "ended" },
				});
			// Undo writes back each thread's own state, an earlier Settle included (#1020).
			const inScope = new Set(block);
			const back = restore.filter((r) => inScope.has(r.id));
			if (new Set(back.map((r) => r.id)).size < back.length)
				throw new ORPCError("BAD_REQUEST", {
					message: "Undo names the same thread twice",
				});
			const states = await this.prisma.investigation.findMany({
				where: { id: { in: back.map((r) => r.id) } },
				select: {
					id: true,
					settledAt: true,
					teardownAt: true,
					settleActionId: true,
					settledBy: true,
					settleEnds: true,
				},
			});
			for (const { id, ...state } of states) prior.set(id, state);
			await this.writeSettled(
				back.map((r) => ({
					id: r.id,
					settledAt: r.settledAt ? new Date(r.settledAt) : null,
					settleActionId: randomUUID(),
					settledBy:
						r.settledAt && r.settledBy ? JSON.stringify(r.settledBy) : null,
					settleEnds:
						r.settledAt && r.settleEnds ? JSON.stringify(r.settleEnds) : null,
					...(r.settleActionId ? { onlyIfBy: r.settleActionId } : {}),
					// A thread settled before the one being undone keeps the teardown it already had.
					...(r.settledAt ? {} : { teardownAt: null }),
				})),
				prior,
			);
			return { ids: block, previous: [], undoUntil: null, ended: null };
		}
		// Unsettle with no states to restore clears only the thread named, never its block.
		await this.writeSettled(
			[
				{
					id,
					settledAt: null,
					teardownAt: null,
					settleActionId: randomUUID(),
					settledBy: null,
					settleEnds: null,
					reopenedAt: now,
					...(onlyIf !== undefined ? { onlyIfBy: onlyIf } : {}),
				},
			],
			prior,
		);
		return { ids: block, previous: [], undoUntil: null, ended: null };
	}

	rename(id: string, title: string): Promise<{ id: string; title: string }> {
		return renameThread(this.prisma, id, title);
	}

	async getSettings(): Promise<ThreadSettings> {
		const row = await this.prisma.setting.findUnique({
			where: { key: SETTINGS_KEY },
		});
		let stored: unknown = null;
		try {
			stored = row ? JSON.parse(row.value) : null;
		} catch {
			stored = null;
		}
		return (
			ThreadSettingsSchema.safeParse(stored).data ?? {
				settleAfterDays: DEFAULT_SETTLE_AFTER_DAYS,
			}
		);
	}

	async updateSettings(given: ThreadSettings): Promise<ThreadSettings> {
		// Each page saves its own field; one left out keeps its stored value.
		const prev = await this.getSettings();
		const next = {
			...prev,
			...given,
			...(given.cron || prev.cron
				? { cron: { ...prev.cron, ...given.cron } }
				: {}),
		};
		const value = JSON.stringify(next);
		await this.prisma.setting.upsert({
			where: { key: SETTINGS_KEY },
			create: { key: SETTINGS_KEY, value, type: "json", category: "general" },
			update: { value },
		});
		liveChanges.noteTopic("threads");
		return next;
	}
}

/** Why a settled row is settled and what that ended, as Undo hands it back. */
function reasonOf(r: Pick<Investigation, "settledBy" | "settleEnds">) {
	const settledBy = settledByOf(r);
	const settleEnds = settleEndsOf(r);
	return {
		...(settledBy ? { settledBy } : {}),
		...(settleEnds ? { settleEnds } : {}),
	};
}

/** The row's automatic-updates pause, for Waiting for you; null when none. */
function pausedOf(raw: string | null): AutoPause | null {
	return AutoPauseSchema.safeParse(safeParseJsonObject(raw)).data ?? null;
}
