// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Optional } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { threadsContract } from "@prismalens/wire";
import type { Request } from "express";
import { ThreadNamerService } from "../agents/harness/thread-namer.service.js";
import { CronService } from "../automation/cron/cron.service.js";
import { isOwner, requireOperate, requireOwner } from "../host/access/owner.js";
import { OPERATE_SCOPE } from "../host/auth/index.js";
import { implement } from "../shared/utils/implement.js";
import { Contract } from "../transport/http/route.js";
import { sharedRead } from "../transport/live/shared-read.js";
import { ThreadCommandsService } from "./commands/thread-commands.service.js";
import { CronMessagesService } from "./cron-messages.service.js";
import { FollowUpRefused } from "./dispatch/dispatch.service.js";
import { FixThreadsService } from "./fix-threads.service.js";
import { GitActionsService } from "./git-actions.service.js";
import { IssueLinksService } from "./issue-links.service.js";
import { LinksService } from "./links.service.js";
import { PrFeedService } from "./pr-feed.service.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { RewindService } from "./rewind.service.js";
import { AttachmentsService } from "./runs/attachments.service.js";
import { ThreadSearchService } from "./runs/thread-window/thread-search.service.js";
import { ThreadBatchService } from "./thread-batch.service.js";
import { ThreadContextService } from "./thread-context.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";
import { ThreadMenuService } from "./thread-menu.service.js";
import { ThreadRootsService } from "./thread-roots.service.js";
import { ThreadStatusService } from "./thread-status.service.js";
import { ThreadsService } from "./threads.service.js";

/** The device may start, continue and stop runs: the host's session, or a device paired to. */
function canOperate(request: unknown): boolean {
	return !!(request as Request | undefined)?.operator?.device.scopes.includes(
		OPERATE_SCOPE,
	);
}

@Injectable()
export class ThreadsController {
	constructor(
		private readonly threads: ThreadsService,
		private readonly attachments: AttachmentsService,
		private readonly context: ThreadContextService,
		private readonly pullRequests: PullRequestsService,
		private readonly links: LinksService,
		private readonly feed: PrFeedService,
		private readonly cronJobs: CronService,
		private readonly lifecycle: ThreadLifecycleService,
		@Optional() private readonly finder?: ThreadSearchService,
		@Optional() private readonly menu?: ThreadMenuService,
		@Optional() private readonly status?: ThreadStatusService,
		@Optional() private readonly namer?: ThreadNamerService,
		@Optional() private readonly fixes?: FixThreadsService,
		@Optional() private readonly rewinds?: RewindService,
		@Optional() private readonly gitActions?: GitActionsService,
		@Optional() private readonly roots?: ThreadRootsService,
		@Optional() private readonly cronSent?: CronMessagesService,
		@Optional() private readonly commands?: ThreadCommandsService,
		@Optional() private readonly batches?: ThreadBatchService,
		@Optional() private readonly issueLinks?: IssueLinksService,
	) {}

	private need<T>(service: T | undefined): T {
		if (!service)
			throw new ORPCError("NOT_IMPLEMENTED", { message: "Not available" });
		return service;
	}

	/**
	 * Resume: the waiting messages go on and what Stop paused comes back. `since` names the hold on
	 * screen; once another Stop took its place, neither happens.
	 */
	private async resumeStopped(
		id: string,
		since?: string,
	): Promise<{ resumed: number }> {
		const line = await this.lifecycle.continueThread(id, since);
		if (since && !line.resumed) return line;
		const jobs = await this.cronJobs.resumeStopped(id);
		return { resumed: line.resumed + jobs.resumed };
	}

	@Contract()
	routes() {
		const refusedAs = (e: unknown) => {
			if (e instanceof FollowUpRefused)
				throw new ORPCError("NOT_FOUND", { message: e.message });
			throw e;
		};
		return {
			// GET /threads/:id/rewind - What editing a sent message would undo (#1193); a view-only device sees its block
			rewindPreview: implement(threadsContract.rewindPreview).handler(
				({ input, context }) =>
					this.need(this.rewinds)
						.preview(input.id, input.seq, canOperate(context.request))
						.catch(refusedAs),
			),

			// POST /threads/:id/rewind - Edit a sent message and run it again (#1193)
			rewind: implement(threadsContract.rewind).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.rewinds)
						.rewind(input, { kind: "you" }, true)
						.catch(refusedAs);
				},
			),

			// POST /threads/:id/rewind/:rewindId/undo (#1193)
			rewindUndo: implement(threadsContract.rewindUndo).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.rewinds).undo(input.id, input.rewindId, true);
				},
			),

			// GET /threads/:id/rewind/:rewindId/folded - The fold row's Show (#1193)
			rewindFolded: implement(threadsContract.rewindFolded).handler(
				async ({ input }) => ({
					events: await this.need(this.rewinds).folded(
						input.id,
						input.rewindId,
					),
				}),
			),

			// GET /threads/:id/rewind/restore?op= - An interrupted rewind's restore, previewed fresh (#1193)
			rewindRestorePreview: implement(
				threadsContract.rewindRestorePreview,
			).handler(({ input, context }) =>
				this.need(this.rewinds).restorePreview(
					input.id,
					input.op,
					canOperate(context.request),
				),
			),

			// POST /threads/:id/rewind/restore (#1193)
			rewindRestore: implement(threadsContract.rewindRestore).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.rewinds).restore(input, true);
				},
			),

			// POST /threads - The first message starts a project, service or no-subject thread (#1020)
			start: implement(threadsContract.start).handler(
				({ input, context, signal }) => {
					requireOperate(context.request);
					return this.threads
						.start(input, undefined, signal)
						.then((started) =>
							// The thread has started: a failed group read leaves the group out, it doesn't fail the send.
							this.threads.groupIdOf(started.threadId).then(
								(groupId) => ({ ...started, groupId }),
								() => started,
							),
						)
						.catch((error: unknown) => {
							if (signal?.aborted && error === signal.reason)
								throw new ORPCError("CLIENT_CLOSED_REQUEST");
							throw error;
						});
				},
			),

			// GET /threads/:id/roots - Its repositories, and its worktrees missing from disk
			roots: implement(threadsContract.roots).handler(({ input }) =>
				this.need(this.roots).read(input.id),
			),

			// POST /threads/:id/start-again
			startAgain: implement(threadsContract.startAgain).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.roots).startAgain(input.id, input.without);
				},
			),

			// POST /threads/:id/new-worktree
			continueInNewWorktree: implement(
				threadsContract.continueInNewWorktree,
			).handler(({ input, context }) => {
				requireOperate(context.request);
				return this.need(this.roots).continueInNew(input.id);
			}),

			// POST /threads/:id/stop-gone
			stopGone: implement(threadsContract.stopGone).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.roots).stopGone(input.id);
				},
			),

			// GET /threads/search-messages - Message text across threads (#1101 cat 13)
			searchMessages: implement(threadsContract.searchMessages).handler(
				({ input }) => {
					if (!this.finder)
						throw new ORPCError("NOT_IMPLEMENTED", { message: "No search" });
					return this.finder.searchMessages(input);
				},
			),

			workingCount: implement(threadsContract.workingCount).handler(() => ({
				count: this.threads.workingCount(),
			})),

			// GET /threads - A project's or a service's threads
			list: implement(threadsContract.list).handler(async ({ input }) => ({
				data: await this.threads.list(input),
			})),

			// GET /threads/feed - Every thread in its section (#1020)
			byProject: implement(threadsContract.byProject).handler(({ context }) =>
				sharedRead(
					"byProject",
					{},
					() => this.threads.byProject(),
					context.request,
				),
			),

			feed: implement(threadsContract.feed).handler(({ input, context }) =>
				sharedRead(
					"feed",
					input,
					() => this.threads.feed(input),
					context.request,
				),
			),

			// GET /threads/asks - Open asks across threads, for the list's rows (#1101 cat 8)
			asks: implement(threadsContract.asks).handler(({ context }) =>
				sharedRead(
					"asks",
					null,
					() => this.need(this.status).openAsks(),
					context.request,
				),
			),

			// POST /threads/statuses - One status per thread on every surface (#1101 cat 2)
			statuses: implement(threadsContract.statuses).handler(
				({ input, context }) =>
					sharedRead(
						"statuses",
						input.ids,
						() => this.need(this.status).byIds(input.ids),
						context.request,
					),
			),

			// POST /threads/:id/pin
			pin: implement(threadsContract.pin).handler(({ input }) =>
				this.need(this.menu).pin(input.id, input.on),
			),

			// POST /threads/:id/archive
			archive: implement(threadsContract.archive).handler(({ input }) =>
				this.need(this.menu).archive(input.id, input.on),
			),

			// POST /threads/:id/fork - Fork here or Side question: a child that reads this thread
			fork: implement(threadsContract.fork).handler(({ input, context }) => {
				requireOperate(context.request);
				return this.need(this.menu).fork(
					input.id,
					input.mode === "retry" ? "fork" : input.mode,
					input.text,
					input.quotes,
					{
						...(input.acceptRating ? { acceptRating: true } : {}),
						...(input.harness ? { harness: input.harness } : {}),
						...(input.model !== undefined ? { model: input.model } : {}),
						...(input.effort !== undefined ? { effort: input.effort } : {}),
						...(input.fast !== undefined ? { fast: input.fast } : {}),
						...(input.accessLevel ? { accessLevel: input.accessLevel } : {}),
					},
					...(input.mode === "retry" ? [true] : []),
				);
			}),

			// GET /threads/:id/fork-preview - What a fork or side question carries (#1176 D13)
			forkPreview: implement(threadsContract.forkPreview).handler(({ input }) =>
				this.need(this.menu).forkPreview(input.id),
			),

			// POST /threads/:id/keep - Keep as thread: a side question becomes a fork
			keep: implement(threadsContract.keep).handler(({ input, context }) => {
				requireOperate(context.request);
				return this.need(this.menu).keep(input.id);
			}),

			// POST /threads/:id/visit
			visit: implement(threadsContract.visit).handler(({ input }) =>
				this.threads.visit(input.id),
			),

			// POST /threads/:id/settle
			// Settling that ends a run, job, child or worktree takes Stop's permission (#1024 surface F)
			settle: implement(threadsContract.settle).handler(({ input, context }) =>
				this.threads.settle(input.id, input.settled, input.restore, {
					...(input.stopRunning ? { stopRunning: true } : {}),
					...(input.onlyIf !== undefined ? { onlyIf: input.onlyIf } : {}),
					operate: canOperate(context.request),
				}),
			),

			// POST /threads/batch/* - One action on many threads, counted first (#1334 L16)
			countBatch: implement(threadsContract.countBatch).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.batches).count(input);
				},
			),
			applyBatch: implement(threadsContract.applyBatch).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.batches).apply(input.batchId);
				},
			),
			undoableBatches: implement(threadsContract.undoableBatches).handler(() =>
				this.need(this.batches).undoable(),
			),
			undoBatch: implement(threadsContract.undoBatch).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.batches).undo(input.batchId);
				},
			),

			// POST /threads/:id/subagents/:sessionId/continue (#1334 L8)
			continueSubagent: implement(threadsContract.continueSubagent).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.menu).continueSubagent(
						input.id,
						input.sessionId,
					);
				},
			),

			// PUT /threads/:id/auto-settle
			setAutoSettle: implement(threadsContract.setAutoSettle).handler(
				({ input }) => this.need(this.menu).setAutoSettle(input.id, input.mode),
			),

			// GET /threads/:id/settle-preview - What settling would end (#1024 surface F)
			settlePreview: implement(threadsContract.settlePreview).handler(
				({ input }) => this.lifecycle.preview(input.id),
			),

			// POST /threads/:id/pull-requests/:prId/watch
			watchPullRequest: implement(threadsContract.watchPullRequest).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.feed.watch(input.id, input.prId);
				},
			),

			// DELETE /threads/:id/pull-requests/:prId/watch
			unwatchPullRequest: implement(threadsContract.unwatchPullRequest).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.feed.unwatch(input.id, input.prId);
				},
			),

			// GET /threads/:id/pull-requests/:prId/checks/:runId/log - Read once per head commit
			prCheckLog: implement(threadsContract.prCheckLog).handler(({ input }) =>
				this.pullRequests.checkLog(input.id, input.prId, input.runId),
			),

			// GET /threads/:id/pull-requests/:prId/checks/:runId/log/full - Read on each ask, never kept
			prCheckLogFull: implement(threadsContract.prCheckLogFull).handler(
				({ input }) =>
					this.pullRequests.checkLogFull(input.id, input.prId, input.runId),
			),

			prFinish: implement(threadsContract.prFinish).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.pullRequests.finish(input);
				},
			),
			// POST /threads/:id/pull-requests/:prId/checks/:runId/rerun - Once per confirm key (#1176 D9)
			prCheckRerun: implement(threadsContract.prCheckRerun).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.pullRequests.rerunCheck(input);
				},
			),

			// GET /threads/:id/pull-requests/:prId/files - Read live, never stored (#1176 D14)
			prFiles: implement(threadsContract.prFiles).handler(({ input }) =>
				this.pullRequests.files(input.id, input.prId),
			),

			// POST /threads/:id/pull-requests/:prId/fix-preview - Everything Start would send (#1176 D4)
			fixPreview: implement(threadsContract.fixPreview).handler(({ input }) =>
				this.need(this.fixes).preview(input),
			),

			// POST /threads/:id/pull-requests/:prId/fix-thread - Starts it exactly as previewed (#1176 D7)
			fixStart: implement(threadsContract.fixStart).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.need(this.fixes).start(input);
				},
			),

			prReviewResolve: implement(threadsContract.prReviewResolve).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.pullRequests.resolveReview(input);
				},
			),
			prReviewReply: implement(threadsContract.prReviewReply).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.pullRequests.replyReview(input);
				},
			),

			// GET /threads/:id/cron - The thread's Scheduled section
			cron: implement(threadsContract.cron).handler(async ({ input }) => ({
				jobs: await this.cronJobs.list(input.id),
			})),

			// DELETE /threads/:id/cron/:jobId
			deleteCron: implement(threadsContract.deleteCron).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					return {
						removed: await this.cronJobs.remove(input.id, input.jobId),
					};
				},
			),

			createCron: implement(threadsContract.createCron).handler(
				({ input: { id, ...job }, context }) => {
					requireOperate(context.request);
					return this.cronJobs.createForUser(id, job);
				},
			),
			updateCron: implement(threadsContract.updateCron).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.cronJobs.update(input);
				},
			),
			runCron: implement(threadsContract.runCron).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.cronJobs.runNow(input.id, input.jobId);
				},
			),
			cronFires: implement(threadsContract.cronFires).handler(({ input }) =>
				this.cronJobs.fires(input.id, input.jobId, input.limit, input.cursor),
			),
			cronMessages: implement(threadsContract.cronMessages).handler(
				({ input }) =>
					this.need(this.cronSent).list(
						input.id,
						input.jobId,
						input.limit,
						input.cursor,
					),
			),
			scheduled: implement(threadsContract.scheduled).handler(({ input }) =>
				this.cronJobs.scheduled(input.id),
			),
			resumeScheduled: implement(threadsContract.resumeScheduled).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.resumeStopped(input.id, input.since);
				},
			),

			commands: implement(threadsContract.commands).handler(
				async ({ input }) => ({
					commands: await this.need(this.commands).listRunning(input.id),
				}),
			),
			stopCommand: implement(threadsContract.stopCommand).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					return {
						stopped: await this.need(this.commands).stopForUser(
							input.id,
							input.commandId,
						),
					};
				},
			),

			// POST /threads/:id/title - The user names it; the agent never renames it after
			rename: implement(threadsContract.rename).handler(({ input }) =>
				this.threads.rename(input.id, input.title),
			),

			// POST /threads/:id/title/regenerate - waits for the model; the menu shows it working
			regenerateTitle: implement(threadsContract.regenerateTitle).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					return {
						outcome: this.namer
							? await this.namer.regenerate(input.id)
							: "failed",
					};
				},
			),

			// GET /threads/settings
			getSettings: implement(threadsContract.getSettings).handler(() =>
				this.threads.getSettings(),
			),

			// PUT /threads/settings
			updateSettings: implement(threadsContract.updateSettings).handler(
				({ input, context }) => {
					requireOwner(
						context.request,
						"Only the owner can change thread settings.",
					);
					return this.threads.updateSettings(input);
				},
			),

			// POST /threads/drafts/:draftKey/attachments
			uploadDraftAttachment: implement(
				threadsContract.uploadDraftAttachment,
			).handler(({ input }) =>
				this.attachments.uploadDraft(input.draftKey, input.file),
			),

			// POST /threads/:id/attachments
			uploadAttachment: implement(threadsContract.uploadAttachment).handler(
				({ input }) => this.attachments.uploadForRun(input.id, input.file),
			),

			// GET /threads/:id/attachments/:attachmentId
			attachment: implement(threadsContract.attachment).handler(({ input }) =>
				this.attachments.readForRun(input.id, input.attachmentId),
			),

			// GET /threads/:id/context - What the right panel shows (#1024)
			context: implement(threadsContract.context).handler(
				({ input, context }) => {
					const owner = isOwner(context.request);
					return sharedRead(
						"context",
						[input.id, owner],
						() => this.context.context(input.id, owner),
						context.request,
					);
				},
			),

			inboundOriginal: implement(threadsContract.inboundOriginal).handler(
				({ input, context }) => {
					requireOperate(context.request);
					return this.context.inboundOriginal(input.id, input.messageId);
				},
			),
			gitAction: implement(threadsContract.gitAction).handler(
				({ input, context }) => {
					requireOperate(context.request);
					if (!this.gitActions) throw new ORPCError("INTERNAL_SERVER_ERROR");
					return this.gitActions.execute(
						input.id,
						input.command,
						input.repository,
					);
				},
			),
			pullRequests: implement(threadsContract.pullRequests).handler(
				({ input, context }) =>
					sharedRead(
						"pullRequests",
						input.id,
						async () =>
							this.feed.withWatches(
								input.id,
								await this.pullRequests.list(input.id),
							),
						context.request,
					),
			),

			// POST /threads/:id/pull-requests
			linkPullRequest: implement(threadsContract.linkPullRequest).handler(
				({ input }) => this.pullRequests.linkFromUser(input.id, input.url),
			),

			// DELETE /threads/:id/pull-requests/:prId
			unlinkPullRequest: implement(threadsContract.unlinkPullRequest).handler(
				async ({ input }) => ({
					removed: await this.pullRequests.unlink(input.id, input.prId),
				}),
			),

			// POST /threads/:id/pull-requests/refresh
			refreshPullRequests: implement(
				threadsContract.refreshPullRequests,
			).handler(async ({ input }) =>
				this.feed.withWatches(
					input.id,
					await this.pullRequests.list(input.id, { force: true }),
				),
			),

			// GET /threads/:id/issues
			issues: implement(threadsContract.issues).handler(({ input, context }) =>
				sharedRead(
					"issues",
					input.id,
					() => this.need(this.issueLinks).list(input.id),
					context.request,
				),
			),

			// POST /threads/:id/issues
			linkIssue: implement(threadsContract.linkIssue).handler(({ input }) =>
				this.need(this.issueLinks).link(input.id, input.url),
			),

			// DELETE /threads/:id/issues/:issueId
			unlinkIssue: implement(threadsContract.unlinkIssue).handler(
				async ({ input }) => ({
					removed: await this.need(this.issueLinks).unlink(
						input.id,
						input.issueId,
					),
				}),
			),

			// POST /threads/:id/issues/refresh
			refreshIssues: implement(threadsContract.refreshIssues).handler(
				({ input }) =>
					this.need(this.issueLinks).list(input.id, { force: true }),
			),

			// POST /threads/:id/links/resolve
			resolveLinks: implement(threadsContract.resolveLinks).handler(
				async ({ input }) => ({
					targets: await this.links.resolve(input.id, input.candidates),
				}),
			),
		};
	}
}
