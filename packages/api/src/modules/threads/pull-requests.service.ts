// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	Inject,
	Injectable,
	Logger,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import type {
	CanonicalEvent,
	PrCheckFullLog,
	PrCheckLog,
	PrCheckRun,
	PrChecks,
	PrDetail,
	PrFiles,
	PrFinishInput,
	PrRerunInput,
	PrRerunResult,
	PrReviewReply,
	PrReviewReplyInput,
	PrReviewThread,
	PrSource,
	PullRequest,
	RunWorkspace,
	SettledBy,
	ThreadPullRequests,
	ThreadRowPr,
	WorkItem,
} from "@prismalens/contracts";
import {
	AgentPlanSchema,
	NO_CHECKS,
	PR_CHECK_LOGS_MAX,
	PR_STACK_MAX,
	PrChecksSchema,
	PrDetailSchema,
	PrHostSchema,
	PrReviewSchema,
	PrSourceSchema,
	PrStateSchema,
	prFinishActions,
	prHostTerms,
	prTone,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import type { PullRequest as PullRequestRow } from "@prismalens/database";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import * as clock from "../../core/clock.js";
import { GitFailure } from "../../core/harness/git-failure.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { sameCheckout } from "../../infrastructure/dispatch/checkout-lease.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import {
	EVENT_BUS,
	type EventBus,
	type RelayMessage,
	runEventsTopic,
} from "../../infrastructure/dispatch/event-bus.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { ImagesService } from "../images/images.service.js";
import { originOf } from "../integrations/git-access.js";
import {
	GitCredentialService,
	type GitRepoRef,
} from "../integrations/git-credential.service.js";
import { sourceRequestFn } from "../integrations/source-request.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import {
	branchOfDir,
	gitDirOf,
	setRemoteHead,
	workspaceBranches,
} from "../investigations/remote-heads.js";
import { agentAskFacts } from "./agent-ask-facts.js";
import { twgReads } from "./code-hosts/bitbucket.js";
import { hostPlain } from "./code-hosts/common.js";
import { codeHost } from "./code-hosts/registry.js";
import { liveBranch } from "./fix-git.js";
import { checkIdent } from "./fix-seed.js";
/**
 * A thread's pull requests (#1024, surface D): found in the agent's text, on the
 * workspace branch, or pasted; stored once per thread, and read from the git host
 * only while someone looks, with the credential the repository clones with.
 */
import { OUTSTANDING } from "./outstanding.js";
import {
	type CheckLogRead,
	type EtagCache,
	excerptOf,
	type HeadRead,
	type HostRead,
	HostReadError,
	HostWriteError,
	LOG_FULL,
	LOG_TAIL,
	LOG_UNAVAILABLE,
	type LogShape,
	type ReplyPosted,
} from "./pr-hosts.js";
import {
	apiBase,
	type KnownRemote,
	type PrUrl,
	parsePrUrl,
	prUrlsIn,
	remoteOf,
	trustedRemote,
} from "./pr-url.js";
import { isSettled } from "./settled.js";
import {
	effectivePrSettings,
	readThreadContextSettings,
} from "./thread-context-settings.js";
import { byNumber, search, workApiBase, workHostOf } from "./work-items.js";

/** The fetch PR reads use; tests hand in recorded host answers. */
export const PR_FETCH = Symbol("PR_FETCH");

export const PR_CACHE_MS = 60_000;
export const PR_TIMEOUT_MS = 10_000;
/** How long an ask waits for a host's first answer about a pull request; its own words are on the card without one. */
export const ASK_READ_MS = 2_000;
export const PR_MAX_BYTES = 1024 * 1024;
/** Branch event branchId for what PrismaLens itself records beside the agent's stream. */
export const LINKS_BRANCH = "__links__";
const REPLY_KEY_MS = 30 * 60_000;
const RERUNS_KEPT = 20;

/** Log reads worth keeping per head commit: a tail, or a reason no later read changes (#1176 D3). */
const KEPT_REASONS: ReadonlySet<string> = new Set([
	LOG_UNAVAILABLE.gone,
	LOG_UNAVAILABLE.status,
	LOG_UNAVAILABLE.none,
]);
const keepable = (log: { lines: string[]; unavailable: string | null }) =>
	log.lines.length > 0 ||
	(log.unavailable !== null && KEPT_REASONS.has(log.unavailable));

/** Calls with one key run one after another, in arrival order; other keys don't wait. */
export function keyedQueue(): <T>(
	key: string,
	run: () => Promise<T>,
) => Promise<T> {
	const tails = new Map<string, Promise<unknown>>();
	return <T>(key: string, run: () => Promise<T>): Promise<T> => {
		const result = (tails.get(key) ?? Promise.resolve()).then(run);
		const tail = result.then(
			() => undefined,
			() => undefined,
		);
		tails.set(key, tail);
		void tail.then(() => {
			if (tails.get(key) === tail) tails.delete(key);
		});
		return result;
	};
}

const parseDetail = (raw: string | null | undefined): PrDetail =>
	PrDetailSchema.safeParse(safeParseJsonObject(raw ?? null)).data ?? {};

/** A configured repository's git remote, or a folder project's `origin`. */
function linkedRemote(
	pr: PrUrl,
	remotes: readonly Remote[],
	row: PullRequestRow,
) {
	return trustedRemote(
		pr,
		row.repositoryId
			? remotes.filter((remote) => remote.repositoryId === row.repositoryId)
			: remotes,
	);
}

/** A branch a thread works on, in one repository of one host. */
export interface ThreadBranch {
	host: string;
	repo: string;
	branch: string;
}

/** Whether a branch is in a PR's repository; two hosts can hold the same path. */
export function inRepoOf(
	b: ThreadBranch,
	pr: { url: string; repo: string },
): boolean {
	return (
		b.host === parsePrUrl(pr.url)?.host &&
		b.repo.toLowerCase() === pr.repo.toLowerCase()
	);
}

interface Remote extends KnownRemote {
	ref: GitRepoRef;
	/** The repository inside the project, when the project's own folder is not it. */
	member?: { id: string; path: string };
	/** The project's own default branch, which no thread's PR comes from. */
	defaultBranch?: string;
}

/** A stored host image URL to what a read serves; undefined drops it. */
export type ImageFor = (url: string) => string | undefined;

/** The proxy's signed path for a host's avatar; GitLab and Bitbucket hand these out from their APIs. */
export function imageFor(images: ImagesService | undefined): ImageFor {
	return images
		? (url) => images.urlFor(url, "avatar", { fromHostApi: true })
		: noImages;
}

/** Without the proxy, no host image is served at all: never the raw URL (#1024). */
const noImages: ImageFor = () => undefined;

function detailView(raw: unknown, image: ImageFor): PrDetail | undefined {
	const detail = PrDetailSchema.safeParse(raw).data;
	if (!detail) return undefined;
	const person = <T extends { avatarUrl?: string }>(p: T): T => {
		const { avatarUrl, ...rest } = p;
		const shown = avatarUrl ? image(avatarUrl) : undefined;
		return (shown ? { ...rest, avatarUrl: shown } : rest) as T;
	};
	const { author, reviewers, checkRuns, reviewThreads, ...rest } = detail;
	return {
		...rest,
		...(reviewThreads
			? {
					reviewThreads: reviewThreads.map((t) => ({
						...t,
						excerpt: hostPlain(t.excerpt),
						...(t.last
							? { last: { ...t.last, excerpt: hostPlain(t.last.excerpt) } }
							: {}),
					})),
				}
			: {}),
		...(author ? { author: person(author) } : {}),
		...(reviewers ? { reviewers: reviewers.map(person) } : {}),
		...(checkRuns
			? {
					checkRuns: checkRuns.map(({ appAvatarUrl, ...run }) => {
						const shown = appAvatarUrl ? image(appAvatarUrl) : undefined;
						return shown ? { ...run, appAvatarUrl: shown } : run;
					}),
				}
			: {}),
	};
}

/**
 * The host itself could not answer: no connection, a 5xx or a 429. Any other answer,
 * a deleted PR's 404 included, is about that PR, so a watch need not back off for it.
 */
export function hostDown(e: unknown): boolean {
	if (!(e instanceof HostReadError)) return true;
	return e.status !== undefined && (e.status >= 500 || e.status === 429);
}

export function pullRequestView(
	row: PullRequestRow,
	image: ImageFor = noImages,
): PullRequest {
	const checks: PrChecks =
		PrChecksSchema.safeParse(safeParseJsonObject(row.checks)).data ?? NO_CHECKS;
	const detail = detailView(safeParseJsonObject(row.detail), image);
	const fields = {
		...detail,
		complete: detail?.complete === true && !!row.headSha && !!row.fetchedAt,
		headSha: row.headSha ?? null,
		state: PrStateSchema.safeParse(row.state).data ?? "unknown",
		review: PrReviewSchema.safeParse(row.review).data ?? "unknown",
		checks,
		conflicts: row.conflicts,
	};
	const host = PrHostSchema.safeParse(row.host).data ?? "other";
	return {
		id: row.id,
		url: row.url,
		host,
		...(row.repositoryId ? { repositoryId: row.repositoryId } : {}),
		can: {
			rerunCheck: !!codeHost(host)?.rerunCheck,
			reply: !!detail?.account && !detail.stale,
			...(detail?.account && !detail.stale
				? {
						resolveReview:
							detail.reviewThreads?.some((t) => t.canResolve) ?? false,
					}
				: {}),
		},
		repo: row.repo,
		number: row.number,
		title: row.title,
		...fields,
		tone: prTone(fields),
		source: PrSourceSchema.safeParse(row.source).data ?? "agent",
		fetchedAt: row.fetchedAt?.toISOString() ?? null,
	};
}

/** One shared read of a PR (#1024 surface F): its state for every thread that links it. */
export interface SharedRead {
	read: HostRead;
	/** The head branch on the host while the PR is open; null when unread. */
	head: HeadRead | null;
	/** The connected account, and the comments posted from PrismaLens: never news (#1101 cat 15). */
	viewer: string | null;
	own: { source: string; id: number }[];
	/** The read's own credentialed request and API base, for the subscription reads (#1179). */
	req: AuthenticatedRequestFn;
	apiBase: string;
}

@Injectable()
export class PullRequestsService implements OnModuleInit {
	private readonly logger = new Logger(PullRequestsService.name);
	private remotesCache: { at: number; value: Promise<Remote[]> } | null = null;
	/** Replies by client key, while a retry could still arrive. */
	private readonly replies = new Map<
		string,
		{ at: number; result: Promise<PrReviewReply>; unsure: boolean }
	>();
	/** When each thread's branch was last looked up on the host. */
	private readonly branchLookedUp = new Map<string, number>();
	/** Every write of a row's `detail` re-reads it inside this, so none drops another's field (#1176 D9). */
	private readonly rowQueue = keyedQueue();
	/**
	 * When a row's host last failed. A failed read rests as long as a good one: open pages list
	 * again on every row write, so asking and writing each time would loop.
	 */
	private readonly failedAt = new Map<string, number>();
	/** Files per `prId:headSha`, never stored (#1176 D14). */
	private readonly filesCache = new Map<
		string,
		{ at: number; files: PrFiles }
	>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly credentials: GitCredentialService,
		private readonly investigations: InvestigationsService,
		@Optional() @Inject(PR_FETCH) private readonly fetchImpl?: typeof fetch,
		@Optional() private readonly images?: ImagesService,
		@Optional() @Inject(EVENT_BUS) private readonly bus?: EventBus,
		@Optional() private readonly dispatch?: DispatchService,
	) {}

	/** A row as a read shows it, its avatars through the image proxy (#1024). */
	private view(row: PullRequestRow): PullRequest {
		return pullRequestView(row, imageFor(this.images));
	}

	onModuleInit(): void {
		this.dispatch?.onRunSettled(async (id) => {
			await this.settleMerged(id);
		});
		if (this.dispatch)
			this.dispatch.askFacts = (id, ask) =>
				agentAskFacts(ask, () => this.known(id));
		this.investigations.onEventsAppended((id, events) =>
			this.readAgentEvents(id, events),
		);
	}

	/** The agent's text names PRs, and its plan replaces the stored one; neither calls a host. */
	async readAgentEvents(
		investigationId: string,
		events: CanonicalEvent[],
	): Promise<void> {
		const texts: string[] = [];
		let plan: unknown = null;
		for (const e of events) {
			if (e.kind === "agent_step") texts.push(e.text);
			else if (e.kind === "tool_result") texts.push(e.result.preview);
			else if (e.kind === "plan") plan = e.entries;
		}
		if (plan) {
			const parsed = AgentPlanSchema.safeParse(plan);
			if (parsed.success)
				await this.prisma.investigation.updateMany({
					where: { id: investigationId },
					data: { agentPlan: JSON.stringify(parsed.data) },
				});
		}
		const urls = prUrlsIn(texts.join("\n"));
		if (!urls.length) return;
		const remotes = await this.remotes();
		for (const pr of urls) {
			const remote = trustedRemote(pr, remotes);
			if (remote) await this.store(investigationId, pr, remote, "agent");
		}
	}

	/** A URL the user pasted: refused unless it is a PR on a configured repository. */
	async linkFromUser(
		investigationId: string,
		url: string,
		/** `agent` when its `pl_pr_link` tool asked (#1024 spec B). */
		source: "user" | "agent" = "user",
		selected?: Remote & { openedHere?: boolean },
	): Promise<PullRequest> {
		await this.requireThread(investigationId);
		const pr = parsePrUrl(url);
		if (!pr)
			throw new ORPCError("BAD_REQUEST", {
				message: "That is not a pull request or merge request URL.",
			});
		const remote = trustedRemote(
			pr,
			selected ? [selected] : await this.remotes(),
		);
		if (!remote)
			throw new ORPCError("BAD_REQUEST", {
				message: `That ${prHostTerms(pr.shape).changeRequest} is not on a repository PrismaLens knows. Add the repository first.`,
			});
		const row = await this.store(investigationId, pr, remote, source);
		if (selected?.openedHere)
			await this.withPrRow(row.id, (now) =>
				this.prisma.pullRequest.update({
					where: { id: row.id },
					data: { detail: JSON.stringify({ ...now, openedHere: true }) },
				}),
			);
		// The link is stored either way; only "Follow pull requests" lets it reach the host.
		if (!(await readThreadContextSettings(this.prisma)).prStatus)
			return this.view(row);
		const [fresh] = await this.refreshRows([row], true);
		return this.view(fresh ?? row);
	}

	async unlink(investigationId: string, prId: string): Promise<boolean> {
		const { count } = await this.prisma.pullRequest.deleteMany({
			where: { id: prId, investigationId },
		});
		if (count > 0) this.failedAt.delete(prId);
		return count > 0;
	}

	/**
	 * The thread's PRs, each read from its host when older than 60 s, and its branch
	 * looked up when it has one; `force` skips the 60 s cache (ETags still apply).
	 */
	async list(
		investigationId: string,
		opts: { force?: boolean } = {},
	): Promise<ThreadPullRequests> {
		const run = await this.requireThread(investigationId);
		const { prStatus } = await readThreadContextSettings(this.prisma);
		if (prStatus) await this.lookUpBranch(run, opts.force ?? false);
		let rows = await this.rows(investigationId);
		if (prStatus) rows = await this.refreshRows(rows, opts.force ?? false);
		return {
			pullRequests: rows.map((r) => this.view(r)),
			statusEnabled: prStatus,
		};
	}

	/** Stored state only, never a host call: what a list row or a context read shows. */
	async stored(investigationId: string): Promise<PullRequest[]> {
		return (await this.rows(investigationId)).map((r) => this.view(r));
	}

	/**
	 * The stored PRs, with any the host was never asked about read first: an agent may merge a
	 * pull request seconds after it opened it, before anything else has read its title or branches.
	 * A host slower than the ask can wait is read to its end all the same, for the thread's own list.
	 */
	private async known(investigationId: string): Promise<PullRequest[]> {
		const rows = await this.rows(investigationId);
		const unread = rows.filter((r) => !r.fetchedAt);
		if (
			unread.length &&
			(await readThreadContextSettings(this.prisma)).prStatus
		)
			await Promise.race([
				this.refreshRows(unread, false),
				sleep(ASK_READ_MS, undefined, { ref: false }),
			]);
		return unread.length
			? this.stored(investigationId)
			: rows.map((r) => this.view(r));
	}

	/** Each thread's PRs for its feed row, those still open first, so a newer merged one hides none. */
	async rowGlyphs(ids: string[]): Promise<Map<string, ThreadRowPr>> {
		const out = new Map<string, ThreadRowPr>();
		if (!ids.length) return out;
		const rows = await this.prisma.pullRequest.findMany({
			where: { investigationId: { in: ids } },
			orderBy: { createdAt: "desc" },
		});
		const counts = new Map<string, number>();
		for (const r of rows)
			counts.set(r.investigationId, (counts.get(r.investigationId) ?? 0) + 1);
		const views = rows.map((r) => ({ r, v: pullRequestView(r) }));
		const ended = ({ v }: (typeof views)[number]) =>
			v.tone === "merged" || v.tone === "closed" ? 1 : 0;
		for (const { r, v } of views.sort((a, b) => ended(a) - ended(b))) {
			const kept = out.get(r.investigationId);
			const item = { number: v.number, tone: v.tone, title: v.title };
			if (kept) {
				if (kept.stack && kept.stack.length < PR_STACK_MAX)
					kept.stack.push(item);
				continue;
			}
			out.set(r.investigationId, {
				number: v.number,
				tone: v.tone,
				count: counts.get(r.investigationId) ?? 1,
				title: v.title,
				checks: v.checks,
				stack: [item],
			});
		}
		return out;
	}

	private rows(investigationId: string): Promise<PullRequestRow[]> {
		return this.prisma.pullRequest.findMany({
			where: { investigationId },
			orderBy: { createdAt: "asc" },
		});
	}

	private async requireThread(id: string) {
		const run = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				id: true,
				workspace: true,
				repositoryId: true,
				createdAt: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
			},
		});
		if (!run) throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		return run;
	}

	/** Queued per thread and URL: a branch lookup can find a PR while the action that opened it links it. */
	private store(
		investigationId: string,
		pr: PrUrl,
		remote: Remote,
		source: PrSource,
	): Promise<PullRequestRow> {
		return this.rowQueue(`link:${investigationId}:${pr.url}`, () =>
			this.storeOnce(investigationId, pr, remote, source),
		);
	}

	/** Stores the PR once per thread; a first link also lands in the conversation. */
	private async storeOnce(
		investigationId: string,
		pr: PrUrl,
		remote: Remote,
		source: PrSource,
	): Promise<PullRequestRow> {
		let existing = await this.prisma.pullRequest.findUnique({
			where: { investigationId_url: { investigationId, url: pr.url } },
		});
		if (existing?.host === "other" && pr.shape === "bitbucket")
			existing = await this.prisma.pullRequest.update({
				where: { id: existing.id },
				data: { host: pr.shape },
			});
		if (
			existing &&
			(await this.prisma.investigationEvent.findFirst({
				where: {
					investigationId,
					branchId: LINKS_BRANCH,
					event: { contains: existing.id },
				},
				select: { id: true },
			}))
		)
			return existing;
		const row =
			existing ??
			(await this.prisma.pullRequest.create({
				data: {
					investigationId,
					repositoryId: remote.repositoryId,
					host: pr.shape,
					repo: pr.repo,
					url: pr.url,
					number: pr.number,
					source,
				},
			}));
		const seq = (await this.investigations.lastEventSeq(investigationId)) + 1;
		await this.investigations.appendEvents(investigationId, [
			{
				kind: "pull_request_linked",
				runId: investigationId,
				branchId: LINKS_BRANCH,
				path: [],
				label: null,
				seq,
				ts: clock.date().toISOString(),
				prId: row.id,
				url: row.url,
				source,
			},
		]);
		return row;
	}

	/**
	 * A PR watch's pass (#1024 spec B): every PR read from its host now, and whether any
	 * host failed to answer, so the watch can back off instead of asking again.
	 */
	async refreshForWatch(
		investigationId: string,
	): Promise<{ pullRequests: PullRequest[]; failed: boolean }> {
		const failures: string[] = [];
		const rows = await this.refreshRows(
			await this.rows(investigationId),
			true,
			failures,
		);
		return {
			pullRequests: rows.map((r) => this.view(r)),
			failed: failures.length > 0,
		};
	}

	/** Reads stale rows from their hosts; a host that fails leaves the row as it was. */
	private async refreshRows(
		rows: PullRequestRow[],
		force: boolean,
		/** Each row whose host did not answer, for a caller that backs off. */
		failures?: string[],
		/** Each row whose host did. */
		answered?: Set<string>,
	): Promise<PullRequestRow[]> {
		const remotes = await this.remotes();
		const out: PullRequestRow[] = [];
		for (const row of rows) {
			const fresh =
				!force &&
				row.fetchedAt &&
				clock.now() - row.fetchedAt.getTime() < PR_CACHE_MS;
			const failedAt = this.failedAt.get(row.id);
			const resting =
				!force &&
				failedAt !== undefined &&
				clock.now() - failedAt < PR_CACHE_MS;
			const pr = parsePrUrl(row.url);
			const remote = pr ? linkedRemote(pr, remotes, row) : null;
			if (
				!pr ||
				!remote ||
				!apiBase(pr) ||
				resting ||
				(fresh && row.host === pr.shape)
			) {
				out.push(row);
				continue;
			}
			const before = parseDetail(row.detail);
			const cache = (safeParseJsonObject(row.etag) ?? {}) as EtagCache;
			const started = clock.now();
			try {
				const { read, req } = await this.read(pr, remote, cache);
				const detail = await this.withExtras(pr, req, row, read);
				this.failedAt.delete(row.id);
				out.push(
					await this.withPrRow(row.id, (now) =>
						this.prisma.pullRequest.update({
							where: { id: row.id },
							data: {
								host: pr.shape,
								title: read.title,
								state: read.state,
								review: read.review,
								checks: JSON.stringify(read.checks),
								conflicts: read.conflicts,
								detail: JSON.stringify(
									keptFrom(
										detail,
										now,
										read.headSha,
										before,
										read.state === "merged" && row.state !== "merged",
									),
								),
								etag: JSON.stringify(cache),
								headSha: read.headSha,
								fetchedAt: clock.date(),
							},
						}),
					),
				);
				answered?.add(row.id);
				if (read.state === "merged" || read.state === "closed")
					await this.settleMerged(row.investigationId);
			} catch (e) {
				this.logger.warn(
					`Could not read ${pr.host} ${pr.repo}#${pr.number}: ${e instanceof Error ? e.message : String(e)}`,
				);
				if (hostDown(e)) failures?.push(row.id);
				this.failedAt.set(row.id, started);
				out.push(
					await this.withPrRow(row.id, async (now) => {
						if (now.stale && now.complete === false)
							return (
								(await this.prisma.pullRequest.findUnique({
									where: { id: row.id },
								})) ?? row
							);
						return this.prisma.pullRequest.update({
							where: { id: row.id },
							data: {
								detail: JSON.stringify({
									...now,
									stale: true,
									complete: false,
								}),
							},
						});
					}),
				);
			}
		}
		return out;
	}

	/**
	 * The PR status feed's one read per PR URL (#1024 surface F): state and checks,
	 * written to every thread's row for that URL. Throws when the host fails.
	 */
	async readShared(
		url: string,
		activityCache: EtagCache,
	): Promise<SharedRead | null> {
		const rows = await this.prisma.pullRequest.findMany({ where: { url } });
		const first = rows[0];
		const pr = parsePrUrl(url);
		const remote =
			pr && first ? linkedRemote(pr, await this.remotes(), first) : null;
		const host = codeHost(pr?.shape);
		if (!first || !pr || !remote || !host) return null;
		const snapshots = new Map(
			rows.map((row) => [row.id, parseDetail(row.detail)]),
		);
		const accounts = new Set(
			Array.from(snapshots.values(), (d) => d.account).filter(Boolean),
		);
		if (
			accounts.size > 1 ||
			rows.some((row) => row.repositoryId !== first.repositoryId)
		)
			return null;
		const cache = (safeParseJsonObject(first.etag) ?? {}) as EtagCache;
		const { read, req } = await this.read(pr, remote, cache);
		// Comments are read by the subscription's own paged reads (#1179), not here.
		// A merged or closed PR's branch going away is the normal end, not news.
		const head =
			read.headRef && (read.state === "open" || read.state === "draft")
				? await host
						.readHead(req, pr.repo, pr.number, read.headRef, activityCache)
						.catch(() => null)
				: null;
		const detail = await this.withExtras(pr, req, first, read, activityCache);
		for (const r of rows)
			await this.withPrRow(r.id, (now) =>
				this.prisma.pullRequest.update({
					where: { id: r.id },
					data: {
						host: pr.shape,
						title: read.title,
						state: read.state,
						review: read.review,
						checks: JSON.stringify(read.checks),
						conflicts: read.conflicts,
						detail: JSON.stringify(
							keptFrom(
								detail,
								now,
								read.headSha,
								snapshots.get(r.id) ?? {},
								read.state === "merged" && r.state !== "merged",
							),
						),
						etag: JSON.stringify(cache),
						headSha: read.headSha,
						fetchedAt: clock.date(),
					},
				}),
			);
		if (read.state === "merged" || read.state === "closed")
			for (const row of rows) await this.settleMerged(row.investigationId);
		const viewer = detail.account ?? null;
		const own = rows.flatMap(
			(r) =>
				PrDetailSchema.safeParse(safeParseJsonObject(r.detail)).data?.own ?? [],
		);
		return {
			read,
			head,
			viewer,
			own,
			req,
			apiBase: host.apiBase(pr.host),
		};
	}

	/** Records the host's head reading on each repo of the thread's workspace (#1101 bar 15.1). */
	async noteHead(
		threadId: string,
		ref: string,
		repo: string,
		head: HeadRead,
	): Promise<void> {
		const run = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: { workspace: true },
		});
		const ws =
			RunWorkspaceSchema.safeParse(safeParseJsonObject(run?.workspace ?? null))
				.data ?? null;
		for (const r of ws?.repos ?? []) {
			// Only the repo working on the PR's head branch; a multi-repo run has others.
			const gitDir = await gitDirOf(r.dir);
			const live = gitDir ? await branchOfDir(gitDir) : null;
			if (live !== ref && r.branch !== ref) continue;
			setRemoteHead(r.dir, {
				branch: ref,
				remote: repo,
				exists: head.exists,
				sha: head.sha,
				forcePushed: head.forcePushed,
				source: "host",
				at: clock.now(),
			});
		}
	}

	/**
	 * The thread's own branches per configured repository, for finding and following its PRs; a
	 * base branch is never one. A person's checkout counts by the branch it started on alone, since
	 * they move it to other work; `live` reads what is checked out in every folder, base or not.
	 */
	async threadBranches(
		threadId: string,
		opts: { live?: boolean } = {},
	): Promise<ThreadBranch[]> {
		const run = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: { workspace: true },
		});
		const ws =
			RunWorkspaceSchema.safeParse(safeParseJsonObject(run?.workspace ?? null))
				.data ?? null;
		const remotes = await this.remotes();
		if (!opts.live)
			return (await this.ownBranches(ws, remotes)).map(
				({ remote, branch }) => ({
					host: remote.host,
					repo: remote.repo,
					branch,
				}),
			);
		const out: ThreadBranch[] = [];
		for (const repo of ws?.repos ?? []) {
			const branch = await liveBranch(repo.dir);
			if (!branch) continue;
			const remote = await this.remoteForRepo(repo, remotes);
			if (remote) out.push({ host: remote.host, repo: remote.repo, branch });
		}
		return out;
	}

	private async ownBranches(
		ws: RunWorkspace | null,
		remotes: Remote[],
	): Promise<Array<{ remote: Remote; branch: string }>> {
		const made = ws?.layout === "single" || ws?.layout === "multi";
		const branches = made
			? await workspaceBranches(ws)
			: (ws?.repos ?? []).map((r) => r.branch);
		const out: Array<{ remote: Remote; branch: string }> = [];
		for (const [i, repo] of (ws?.repos ?? []).entries()) {
			const branch = branches[i];
			if (!branch || branch === repo.from) continue;
			const remote = await this.remoteForRepo(repo, remotes);
			if (remote && branch !== remote.defaultBranch)
				out.push({ remote, branch });
		}
		return out;
	}

	/**
	 * PRs this thread's workspace is on (#1176 D5): open, its head in the PR's own repository,
	 * and a worktree whose live branch is the head branch with that repository as its remote.
	 */
	async ownPrIds(
		threadId: string,
		pullRequests: PullRequest[],
	): Promise<string[]> {
		const candidates = pullRequests.filter(
			(p) =>
				(p.state === "open" || p.state === "draft") &&
				!!p.headRef &&
				!!p.headRepo &&
				p.headRepo.toLowerCase() === p.repo.toLowerCase(),
		);
		if (!candidates.length) return [];
		const branches = await this.threadBranches(threadId, { live: true });
		return candidates
			.filter((p) =>
				branches.some((b) => b.branch === p.headRef && inRepoOf(b, p)),
			)
			.map((p) => p.id);
	}

	/** One of the thread's PRs read from its host now, skipping the 60 s cache; null when not linked. */
	async refreshOne(
		threadId: string,
		prId: string,
	): Promise<PullRequest | null> {
		return (await this.askHost(threadId, prId))?.pr ?? null;
	}

	/** The same read, and whether the host answered it; without an answer `pr` is what was stored. */
	async askHost(
		threadId: string,
		prId: string,
	): Promise<{ pr: PullRequest; answered: boolean } | null> {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: prId, investigationId: threadId },
		});
		if (!row) return null;
		const answered = new Set<string>();
		const [fresh] = await this.refreshRows([row], true, undefined, answered);
		return { pr: this.view(fresh ?? row), answered: answered.has(row.id) };
	}

	/** A stored PR as a read shows it, or null when the thread has no such PR. */
	async one(threadId: string, prId: string): Promise<PullRequest | null> {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: prId, investigationId: threadId },
		});
		return row ? this.view(row) : null;
	}

	/** Runs `fn` with the row's current detail, one writer per row at a time (single API process). */
	private withPrRow<T>(
		prId: string,
		fn: (detail: PrDetail) => Promise<T>,
	): Promise<T> {
		return this.rowQueue(prId, async () => {
			const row = await this.prisma.pullRequest.findUnique({
				where: { id: prId },
				select: { detail: true },
			});
			return fn(parseDetail(row?.detail));
		});
	}

	/** One credential per read: resolving it spawns git, and a poll reads every PR. */
	private async read(
		pr: PrUrl,
		remote: Remote,
		cache: EtagCache,
	): Promise<{ read: HostRead; req: AuthenticatedRequestFn }> {
		const host = codeHost(pr.shape);
		if (!host) throw new Error(`no API for ${pr.host}`);
		const req = await this.requestFn(host.apiBase(pr.host), remote);
		return { read: await host.read(req, pr.repo, pr.number, cache), req };
	}

	/**
	 * Bound to the fixed API origin: the credential never leaves it, no redirect is
	 * followed, an answer stops at 1 MB and a request at 10 s (source-request.ts).
	 */
	async requestFn(
		base: string,
		remote: Remote,
		requireSignIn = false,
	): Promise<AuthenticatedRequestFn> {
		const credential = await this.credentialFor(remote);
		if (
			credential?.twg &&
			remote.host === "bitbucket.org" &&
			base === "https://api.bitbucket.org/2.0"
		)
			return twgReads(remote.repo, credential.twg);
		const authorization = credential?.authorization(
			"https://" + remote.host + "/",
			"bearer",
		);
		if (requireSignIn && !authorization)
			throw new ORPCError("FORBIDDEN", {
				message: "Reconnect your Git host account.",
			});
		return sourceRequestFn(
			base,
			authorization
				? { kind: "header", name: "Authorization", value: authorization }
				: { kind: "none" },
			{
				maxRedirects: 0,
				maxBytes: PR_MAX_BYTES,
				timeoutMs: PR_TIMEOUT_MS,
				...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
			},
		);
	}

	private async credentialFor(remote: Remote) {
		try {
			return await this.credentials.remoteCredential(remote.ref);
		} catch (e) {
			if (e instanceof GitFailure) throw e;
			// The machine-git and public tiers read a public repository without a header.
			this.logger.debug?.(
				`No token for ${remote.host}: ${e instanceof Error ? e.message : String(e)}`,
			);
			return undefined;
		}
	}

	/**
	 * A read's detail plus what it does not carry (#1101 category 15): review threads,
	 * read beside it, and log tails kept while the head commit stays the same.
	 */
	private async withExtras(
		pr: PrUrl,
		req: AuthenticatedRequestFn,
		row: PullRequestRow,
		read: HostRead,
		viewerCache: EtagCache = {},
	): Promise<PrDetail> {
		const prev = PrDetailSchema.safeParse(safeParseJsonObject(row.detail)).data;
		const logs = (prev?.checkLogs ?? []).filter(
			(l) => l.headSha === read.headSha,
		);
		const base = apiBase(pr) as string;
		const account = await codeHost(pr.shape)
			?.readViewer(req, viewerCache)
			.catch(() => null);
		let threads =
			(account ?? undefined) === prev?.account
				? prev?.reviewThreads
				: undefined;
		let truncated = prev?.reviewsTruncated;
		let note: string | undefined;
		try {
			const got = await codeHost(pr.shape)?.readReviewThreads(
				req,
				pr.repo,
				pr.number,
				base,
			);
			threads = got?.threads;
			truncated = got?.truncated;
		} catch (e) {
			note =
				e instanceof HostReadError &&
				!e.retryAt &&
				(e.status === 401 || e.status === 403)
					? "Review threads need a token for this repository: the host shows them only to a signed-in reader."
					: "The host did not answer for review threads; they show as last read.";
		}
		return {
			...read.detail,
			...(account ? { account } : {}),
			complete:
				!!read.headSha &&
				read.checks.state !== "unknown" &&
				read.detail.complete !== false &&
				!!read.detail.mergeState &&
				read.detail.mergeState !== "unknown",
			...(read.headRepo ? { headRepo: read.headRepo.slice(0, 300) } : {}),
			...(prev?.own ? { own: prev.own } : {}),
			...(threads
				? {
						reviewThreads: threads,
						reviewsTruncated: truncated === true,
					}
				: {}),
			...(note ? { reviewThreadsNote: note } : {}),
			...(logs.length ? { checkLogs: logs } : {}),
		};
	}

	/**
	 * A person's reply to a review thread, posted on the code host as them (#1101 category 15).
	 * One post per client key: a second press or a retry gets the first answer; a refusal frees
	 * the key, and a lost answer is checked against the thread before posting again.
	 */
	private replayReply(
		key: string,
		post: (unsure: boolean) => Promise<PrReviewReply>,
	): Promise<PrReviewReply> {
		const now = clock.now();
		for (const [k, v] of this.replies)
			if (now - v.at > REPLY_KEY_MS) this.replies.delete(k);
		const kept = this.replies.get(key);
		if (kept && !kept.unsure) return kept.result;
		const result = post(!!kept?.unsure);
		const entry = { at: now, result, unsure: false };
		this.replies.set(key, entry);
		void result.then(
			(r) => {
				if (r.ok) return;
				if (r.failure === "unreachable") entry.unsure = true;
				else this.replies.delete(key);
			},
			() => this.replies.delete(key),
		);
		return result;
	}

	async resolveReview(
		input: Pick<PrReviewReplyInput, "id" | "prId" | "threadId" | "account"> & {
			resolved: boolean;
		},
	) {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: input.prId, investigationId: input.id },
		});
		const pr = row && parsePrUrl(row.url);
		const remote = pr && linkedRemote(pr, await this.remotes(), row);
		const host = codeHost(pr?.shape);
		if (!row || !pr || !remote || !host?.setReviewResolved)
			throw new ORPCError("BAD_REQUEST", {
				message: "Open this conversation on the host.",
			});
		const base = host.apiBase(pr.host);
		const req = await this.requestFn(base, remote);
		const account = await host.readViewer(req, {});
		if (!account || account !== input.account)
			throw new ORPCError("FORBIDDEN", {
				message: "Reconnect your Git host account.",
			});
		const { threads } = await host.readReviewThreads(
			req,
			pr.repo,
			pr.number,
			base,
		);
		const thread = threads.find((t) => t.id === input.threadId);
		if (!thread)
			throw new ORPCError("NOT_FOUND", { message: "Conversation not found." });
		if (thread.resolved !== input.resolved) {
			if (!thread.canResolve)
				throw new ORPCError("FORBIDDEN", {
					message: "The host does not allow this change.",
				});
			await host.setReviewResolved(req, thread.id, input.resolved, base);
		}
		await this.withPrRow(row.id, (now) =>
			this.prisma.pullRequest.update({
				where: { id: row.id },
				data: {
					detail: JSON.stringify({
						...now,
						reviewThreads: now.reviewThreads?.map((t) =>
							t.id === thread.id
								? { ...t, resolved: input.resolved, canResolve: false }
								: t,
						),
					}),
				},
			}),
		);
		return { resolved: input.resolved };
	}

	async replyReview(input: PrReviewReplyInput): Promise<PrReviewReply> {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: input.prId, investigationId: input.id },
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", { message: "Pull request not found" });
		const detail =
			PrDetailSchema.safeParse(safeParseJsonObject(row.detail)).data ?? {};
		const thread = detail.reviewThreads?.find((t) => t.id === input.threadId);
		if (!thread)
			throw new ORPCError("NOT_FOUND", { message: "Review thread not found" });
		const pr = parsePrUrl(row.url);
		const remote = pr ? linkedRemote(pr, await this.remotes(), row) : null;
		const host = codeHost(pr?.shape);
		const terms = prHostTerms(PrHostSchema.safeParse(row.host).data);
		if (!pr || !remote || !host)
			return {
				ok: false,
				failure: "rejected",
				message: `This ${terms.changeRequest}'s repository is not one PrismaLens reads from.`,
			};
		const base = host.apiBase(pr.host);
		const req = await this.requestFn(base, remote);
		if (
			detail.account !== input.account ||
			(row.fetchedAt && !detail.account) ||
			(input.account && (await host.readViewer(req, {})) !== input.account)
		)
			return {
				ok: false,
				failure: "scope",
				message:
					"The Git host account changed. Reconnect the original account to post this draft.",
			};
		const key = JSON.stringify([
			input.account,
			row.url.toLowerCase(),
			input.threadId,
			input.clientKey,
		]);
		return this.replayReply(key, async (unsure): Promise<PrReviewReply> => {
			let posted: ReplyPosted | null = null;
			if (unsure) {
				// The last try's answer was lost: the host may hold the reply already.
				const live = await host
					.readReviewThreads(req, pr.repo, pr.number, base)
					.catch(() => null);
				const last = live?.threads.find((t) => t.id === input.threadId)?.last;
				if (last && last.excerpt === excerptOf(input.body))
					posted = {
						author: last.author,
						excerpt: last.excerpt,
						...(last.url ? { url: last.url } : {}),
					};
			}
			try {
				posted ??= await host.replyToReviewThread(
					req,
					pr.repo,
					pr.number,
					input.threadId,
					input.body,
					base,
				);
			} catch (e) {
				return e instanceof HostWriteError
					? { ok: false, failure: e.failure, message: e.message }
					: {
							ok: false,
							failure: "unreachable",
							message: "The git host did not answer.",
						};
			}
			const url =
				posted.url ??
				(posted.noteId ? `${row.url}#note_${posted.noteId}` : undefined);
			const next: PrReviewThread = {
				...thread,
				replies: thread.replies + 1,
				last: {
					author: posted.author,
					excerpt: posted.excerpt,
					...(url ? { url } : {}),
				},
			};
			const activity = posted.activity;
			await this.withPrRow(row.id, (now) =>
				this.prisma.pullRequest.update({
					where: { id: row.id },
					data: {
						detail: JSON.stringify({
							...now,
							reviewThreads: (now.reviewThreads ?? []).map((t) =>
								t.id === next.id ? next : t,
							),
							...(activity
								? { own: [...(now.own ?? []), activity].slice(-200) }
								: {}),
						}),
					},
				}),
			);
			const where = thread.line ? `${thread.path}:${thread.line}` : thread.path;
			const seq = (await this.investigations.lastEventSeq(input.id)) + 1;
			const event: CanonicalEvent = {
				kind: "pr_status",
				runId: input.id,
				branchId: LINKS_BRANCH,
				path: [],
				label: null,
				seq,
				ts: clock.date().toISOString(),
				prId: row.id,
				pr: `${pr.repo}#${pr.number}`,
				host: pr.shape,
				tone: this.view(row).tone,
				lines: [`You replied on ${where}: ${posted.excerpt.slice(0, 200)}`],
				marks: [{ kind: "comment", state: "commented", name: posted.author }],
				phase: "noted",
				...(url ? { link: url } : {}),
			};
			await this.investigations.appendEvents(input.id, [event]);
			// The open transcript hears it live, as it hears the PR watch.
			this.bus?.publish<RelayMessage>(runEventsTopic(input.id), {
				kind: "event",
				event,
			});
			return { ok: true, thread: next, ...(url ? { url } : {}) };
		});
	}

	/**
	 * One check's log tail (#1101 category 15): kept per head commit once read, so the
	 * panel and the fix message never wait on the host twice. A host failure is not kept.
	 */
	async checkLog(
		investigationId: string,
		prId: string,
		runId: string,
	): Promise<PrCheckLog> {
		const { row, detail, run } = await this.checkRun(
			investigationId,
			prId,
			runId,
		);
		const headSha = run.headSha ?? row.headSha ?? null;
		// A refusal tied to a credential or a setting is read again, never served from the row.
		const kept = detail.checkLogs?.find(
			(l) => l.runId === runId && l.headSha === headSha && keepable(l),
		);
		if (kept) return kept;
		const { truncated: _cut, ...read } = await this.readLog(row, run);
		const log: PrCheckLog = {
			runId,
			headSha,
			...read,
			fetchedAt: clock.date().toISOString(),
		};
		if (keepable(read))
			await this.withPrRow(row.id, (now) =>
				this.prisma.pullRequest.update({
					where: { id: row.id },
					data: {
						detail: JSON.stringify({
							...now,
							checkLogs: [
								log,
								...(now.checkLogs ?? []).filter((l) => l.runId !== runId),
							].slice(0, PR_CHECK_LOGS_MAX),
						}),
					},
				}),
			);
		return log;
	}

	/**
	 * One check's whole log, read in place so the person never leaves for the host (#1101
	 * parity). Read on each ask and never stored: a full log is too large for the row.
	 */
	async checkLogFull(
		investigationId: string,
		prId: string,
		runId: string,
	): Promise<PrCheckFullLog> {
		const { row, run } = await this.checkRun(investigationId, prId, runId);
		const read = await this.readLog(row, run, LOG_FULL);
		return {
			runId,
			step: read.step,
			lines: read.lines,
			truncated: !!read.truncated,
			unavailable: read.unavailable,
			fetchedAt: clock.date().toISOString(),
		};
	}

	private readonly finishQueue = keyedQueue();

	async finish(
		input: PrFinishInput,
	): Promise<{ state: "confirmed" | "uncertain"; stateOnly?: boolean }> {
		const {
			id,
			prId,
			headSha,
			action,
			method,
			baseRef,
			account,
			confirmKey: key,
		} = input;
		const where = { id: prId, investigationId: id };
		const link = await this.prisma.pullRequest.findFirst({ where });
		if (!link)
			throw new ORPCError("NOT_FOUND", { message: "Pull request not found." });
		return this.finishQueue(link.url, async () => {
			const row = await this.prisma.pullRequest.findFirst({ where });
			const pr = row && parsePrUrl(row.url);
			const remote = pr && linkedRemote(pr, await this.remotes(), row);
			const host = codeHost(pr?.shape);
			const denied = () =>
				new ORPCError("FORBIDDEN", {
					message: "Check your Git host account and merge permissions.",
				});
			const conflict = () =>
				new ORPCError("CONFLICT", {
					message: "The pull request changed. Refresh and confirm again.",
				});
			if (!row || !pr || !remote || !host?.finish) throw denied();
			const saved = parseDetail(row.detail);
			const signature = JSON.stringify([
				headSha,
				baseRef,
				account,
				action,
				method,
			]);
			const receipts = saved.finishReceipts ?? [];
			const prior = receipts.find((r) => r.key === key);
			if (
				!(await readThreadContextSettings(this.prisma)).prStatus ||
				saved.account !== account ||
				(!prior && (saved.stale || saved.complete === false))
			)
				throw denied();
			if (prior) {
				if (prior.signature !== signature) throw conflict();
				if (prior.confirmed)
					return {
						state: "confirmed",
						...(prior.stateOnly ? { stateOnly: true } : {}),
					};
			}
			const base = host.apiBase(pr.host);
			const req = await this.requestFn(base, remote, true);
			if ((await host.readViewer(req, {})) !== account) throw denied();
			const live = await host.read(req, pr.repo, pr.number, {});
			if (
				live.headSha !== headSha ||
				live.detail.baseRef !== baseRef ||
				row.headSha !== headSha
			)
				throw conflict();
			const detail = {
				...live.detail,
				account,
				complete:
					live.detail.complete !== false &&
					live.checks.state !== "unknown" &&
					!!live.detail.mergeState &&
					live.detail.mergeState !== "unknown",
			};
			if (
				live.state === "closed" ||
				(live.state === "merged" && action !== "merge")
			)
				throw conflict();
			const done =
				action === "merge"
					? live.state === "merged"
					: action === "ready"
						? live.state === "open"
						: live.detail.autoMerge === (action === "enable");
			const evidence =
				done && (action === "merge" || action === "enable")
					? { stateOnly: true }
					: {};
			const record = async (confirmed: boolean, clear = false) =>
				this.rowQueue(prId, async () => {
					const current = await this.prisma.pullRequest.findFirst({ where });
					if (!current || current.headSha !== headSha) throw conflict();
					const next = {
						...parseDetail(current.detail),
						...detail,
						stale: false,
						...(confirmed && action === "merge" && saved.openedHere
							? { settlePending: true }
							: {}),
						finishReceipts: [
							...receipts.filter((r) => r.key !== key),
							...(clear ? [] : [{ key, signature, confirmed, ...evidence }]),
						],
					};
					if (confirmed && (action === "enable" || action === "disable"))
						next.autoMerge = action === "enable";
					await this.prisma.pullRequest.update({
						where: { id: prId },
						data: {
							detail: JSON.stringify(next),
							checks: JSON.stringify(live.checks),
							review: live.review,
							conflicts: live.conflicts,
							...(confirmed
								? {
										state: action === "merge" ? "merged" : "open",
										fetchedAt: clock.date(),
									}
								: {}),
						},
					});
				});
			if (!done && row.state === "merged") throw conflict();
			if (!done) {
				if (prior) return { state: "uncertain" };
				if (
					!prFinishActions({
						...live,
						...detail,
						headRef: detail.headRef,
						headRepo: detail.headRepo,
						baseRef,
					}).includes(action) ||
					(action !== "ready" && !detail.mergeMethods?.includes(method))
				)
					throw denied();
				await record(false);
				// Neither merge API accepts an expected target. Recheck after the other reads and the durable receipt.
				if (host.readTarget && (action === "merge" || action === "enable")) {
					const target = await host
						.readTarget(req, pr.repo, pr.number)
						.catch(() => null);
					if (target !== baseRef) {
						await record(false, true);
						throw conflict();
					}
				}
				try {
					await host.finish(req, pr.repo, pr.number, input, detail, base);
				} catch (error) {
					if (
						!(error instanceof HostWriteError) ||
						error.failure === "unreachable"
					)
						return { state: "uncertain" };
					await record(false, true);
					throw new ORPCError(
						error.status === 409
							? "CONFLICT"
							: error.status === 429
								? "TOO_MANY_REQUESTS"
								: "FORBIDDEN",
						{ message: error.message },
					);
				}
			}
			await record(true);
			liveChanges.noteTopic("threads");
			if (action === "merge") await this.settleMerged(id);
			return { state: "confirmed", ...evidence };
		});
	}

	private async settleMerged(id: string) {
		const rows = await this.rows(id);
		const owner = rows.find(
			(r) => r.state === "merged" && parseDetail(r.detail).settlePending,
		);
		if (
			!owner ||
			rows.some((r) => r.state !== "merged" && r.state !== "closed")
		)
			return;
		const settings = await readThreadContextSettings(this.prisma);
		if (
			!effectivePrSettings(settings, owner.repositoryId ?? undefined).prSettle
		)
			return;
		const thread = await this.prisma.investigation.findUnique({
			where: { id },
		});
		if (
			!thread ||
			isSettled(thread) ||
			!["completed", "failed", "cancelled"].includes(thread.status)
		)
			return;
		const changed = await this.prisma.investigation.updateMany({
			where: {
				id,
				status: thread.status,
				updatedAt: thread.updatedAt,
				NOT: { OR: OUTSTANDING },
				pullRequests: { none: { state: { notIn: ["merged", "closed"] } } },
			},
			data: {
				settledAt: clock.date(),
				settleActionId: randomUUID(),
				settledBy: JSON.stringify({
					by: "merge",
					pr: owner.number,
				} satisfies SettledBy),
				settleEnds: null,
			},
		});
		if (changed.count) liveChanges.noteTopic("threads");
		if (changed.count)
			for (const r of rows.filter((r) => parseDetail(r.detail).settlePending)) {
				await this.rowQueue(r.id, async () => {
					const current = await this.prisma.pullRequest.findFirst({
						where: { id: r.id, investigationId: id },
					});
					if (current)
						await this.prisma.pullRequest.update({
							where: { id: r.id },
							data: {
								detail: JSON.stringify({
									...parseDetail(current.detail),
									settlePending: undefined,
								}),
							},
						});
				});
			}
	}

	/**
	 * Re-run one failing check on the host, at most once per confirm key (#1176 D9). The
	 * ledger in `detail.reruns` survives a restart: a `sending` entry is checked, never re-sent.
	 */
	async rerunCheck(input: PrRerunInput): Promise<PrRerunResult> {
		// The ledger answers first: once the poll replaces the re-run job, its run id is gone (#1176).
		const stored = await this.prisma.pullRequest.findFirst({
			where: { id: input.prId, investigationId: input.id },
		});
		const prior = parseDetail(stored?.detail).reruns?.find(
			(e) => e.confirmKey === input.confirmKey && e.state !== "failed",
		);
		if (stored && prior) return this.settleRerun(input, stored.id, prior);
		const { row, run } = await this.checkRun(input.id, input.prId, input.runId);
		const settings = await readThreadContextSettings(this.prisma);
		if (!settings.rerunChecks || !settings.prStatus)
			return { ok: false, failure: "off", message: "Re-run is off" };
		const pr = parsePrUrl(row.url);
		const remote = pr ? linkedRemote(pr, await this.remotes(), row) : null;
		const host = codeHost(pr?.shape);
		if (
			!pr ||
			!remote ||
			!host?.rerunCheck ||
			!run.rerunnable ||
			run.state !== "failing"
		)
			return {
				ok: false,
				failure: "unsupported",
				message: "Can't re-run this one",
			};
		const ident = checkIdent(run);
		const claim = await this.withPrRow(row.id, async (now) => {
			const entry = now.reruns?.find((e) => e.confirmKey === input.confirmKey);
			if (entry && entry.state !== "failed") return entry;
			await this.writeRerun(row.id, now, {
				confirmKey: input.confirmKey,
				runId: input.runId,
				ident,
				at: clock.date().toISOString(),
				state: "sending",
			});
			return null;
		});
		if (claim) return this.settleRerun(input, row.id, claim);
		const at = clock.date().toISOString();
		try {
			const req = await this.requestFn(host.apiBase(pr.host), remote);
			await host.rerunCheck(req, pr.repo, run);
		} catch (e) {
			if (e instanceof HostWriteError && e.failure !== "unreachable") {
				await this.setRerun(row.id, input.confirmKey, "failed");
				return { ok: false, failure: e.failure, message: e.message };
			}
			return {
				ok: false,
				failure: "unknown",
				message: "The host didn't answer",
			};
		}
		await this.setRerun(row.id, input.confirmKey, "ok");
		return { ok: true, at, already: false };
	}

	private writeRerun(
		prId: string,
		now: PrDetail,
		entry: NonNullable<PrDetail["reruns"]>[number],
	) {
		return this.prisma.pullRequest.update({
			where: { id: prId },
			data: {
				detail: JSON.stringify({
					...now,
					reruns: [
						...(now.reruns ?? []).filter(
							(e) => e.confirmKey !== entry.confirmKey,
						),
						entry,
					].slice(-RERUNS_KEPT),
				}),
			},
		});
	}

	private setRerun(prId: string, confirmKey: string, state: "ok" | "failed") {
		return this.withPrRow(prId, async (now) => {
			const entry = now.reruns?.find((e) => e.confirmKey === confirmKey);
			if (entry) await this.writeRerun(prId, now, { ...entry, state });
		});
	}

	/** The files a PR changes, read live and kept 60 s per head commit, never stored (#1176 D14). */
	async files(
		investigationId: string,
		prId: string,
		/** Skips the kept copy, which may have been read while the branch stood elsewhere. */
		{ fresh = false } = {},
	): Promise<PrFiles> {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: prId, investigationId },
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", { message: "Pull request not found" });
		const headSha = row.headSha ?? null;
		const none = (unavailable: string): PrFiles => ({
			headSha,
			files: [],
			truncated: false,
			unavailable,
		});
		if (!(await readThreadContextSettings(this.prisma)).prStatus)
			return none("Pull request status is off in Settings.");
		const pr = parsePrUrl(row.url);
		const remote = pr ? linkedRemote(pr, await this.remotes(), row) : null;
		const host = codeHost(pr?.shape);
		if (!pr || !remote || !host?.readFiles)
			return none(
				`This ${prHostTerms(pr?.shape).changeRequest}'s files can't be read here.`,
			);
		const key = `${prId}:${headSha ?? ""}`;
		const hit = this.filesCache.get(key);
		if (!fresh && hit && clock.now() - hit.at < PR_CACHE_MS) return hit.files;
		let files: PrFiles;
		try {
			const read = await host.readFiles(
				await this.requestFn(host.apiBase(pr.host), remote),
				pr.repo,
				pr.number,
			);
			files = { headSha, ...read, unavailable: null };
		} catch (e) {
			this.logger.warn(
				`Could not read files on ${row.url}: ${e instanceof Error ? e.message : String(e)}`,
			);
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: "The git host did not answer.",
			});
		}
		for (const [k, v] of this.filesCache)
			if (clock.now() - v.at >= PR_CACHE_MS) this.filesCache.delete(k);
		this.filesCache.set(key, { at: clock.now(), files });
		return files;
	}

	/** A confirm key already sent: `ok` is answered as is; a lost answer checks for a new run. */
	private async settleRerun(
		input: PrRerunInput,
		rowId: string,
		entry: NonNullable<PrDetail["reruns"]>[number],
	): Promise<PrRerunResult> {
		if (entry.state === "ok") return { ok: true, at: entry.at, already: true };
		const fresh = await this.refreshOne(input.id, input.prId).catch(() => null);
		const started = fresh?.checkRuns?.some(
			(r) =>
				checkIdent(r) === entry.ident &&
				(r.id !== entry.runId || r.state === "pending"),
		);
		if (!started)
			return {
				ok: false,
				failure: "unknown",
				message: "The host didn't answer",
			};
		await this.setRerun(rowId, input.confirmKey, "ok");
		return { ok: true, at: entry.at, already: true };
	}

	private async checkRun(investigationId: string, prId: string, runId: string) {
		const row = await this.prisma.pullRequest.findFirst({
			where: { id: prId, investigationId },
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", { message: "Pull request not found" });
		const detail =
			PrDetailSchema.safeParse(safeParseJsonObject(row.detail)).data ?? {};
		const run = detail.checkRuns?.find((r) => r.id === runId);
		const terms = prHostTerms(PrHostSchema.safeParse(row.host).data);
		if (!run)
			throw new ORPCError("NOT_FOUND", {
				message: `That ${terms.check} is not on this ${terms.changeRequest}.`,
			});
		return { row, detail, run };
	}

	private async readLog(
		row: PullRequestRow,
		run: PrCheckRun,
		shape: LogShape = LOG_TAIL,
	): Promise<CheckLogRead> {
		const none = (unavailable: string): CheckLogRead => ({
			step: null,
			lines: [],
			unavailable,
		});
		if (!(await readThreadContextSettings(this.prisma)).prStatus)
			return none(
				"Pull request status is off in Settings, so PrismaLens reads no logs.",
			);
		const pr = parsePrUrl(row.url);
		const remote = pr ? linkedRemote(pr, await this.remotes(), row) : null;
		const host = codeHost(pr?.shape);
		if (!pr || !remote || !host)
			return none(
				`This ${prHostTerms(pr?.shape).changeRequest}'s repository is not one PrismaLens reads from.`,
			);
		const base = host.apiBase(pr.host);
		try {
			const req = await this.requestFn(base, remote);
			const authorization = (await this.credentialFor(remote))?.authorization(
				"https://" + remote.host + "/",
				"bearer",
			);
			const doFetch = this.fetchImpl ?? fetch;
			return await host.readCheckLog(
				{
					req,
					apiBase: base,
					locate: async (path) => {
						const res = await doFetch(new URL(path, `${base}/`).href, {
							headers: {
								Accept: "application/json",
								...(authorization ? { Authorization: authorization } : {}),
							},
							redirect: "manual",
							signal: AbortSignal.timeout(PR_TIMEOUT_MS),
						});
						await res.body?.cancel();
						return {
							status: res.status,
							location: res.headers.get("location"),
						};
					},
					// The signed log address carries its own access: no credential goes with it.
					download: (url) => {
						if (!url.startsWith("https://"))
							return Promise.resolve(new Response(null, { status: 404 }));
						return doFetch(url, { signal: AbortSignal.timeout(PR_TIMEOUT_MS) });
					},
					shape,
				},
				pr.repo,
				run,
			);
		} catch (e) {
			this.logger.warn(
				`Could not read a check log on ${row.url}: ${e instanceof Error ? e.message : String(e)}`,
			);
			return none(
				hostDown(e) ? LOG_UNAVAILABLE.host : LOG_UNAVAILABLE.noAccess,
			);
		}
	}

	/** A named branch on a remote a code-host adapter reads: its open or latest PR, once a minute at most. */
	private async lookUpBranch(
		run: Awaited<ReturnType<PullRequestsService["requireThread"]>>,
		force: boolean,
	): Promise<void> {
		if (isSettled(run)) return;
		const last = this.branchLookedUp.get(run.id);
		if (!force && last && clock.now() - last < PR_CACHE_MS) return;
		this.branchLookedUp.set(run.id, clock.now());
		const ws: RunWorkspace | null =
			RunWorkspaceSchema.safeParse(safeParseJsonObject(run.workspace)).data ??
			null;
		const remotes = await this.remotes();
		for (const { remote, branch } of await this.ownBranches(ws, remotes)) {
			const host = codeHost(workHostOf(remote.host));
			if (!host) continue;
			try {
				const req = await this.requestFn(host.apiBase(remote.host), remote);
				const found = await host.findByBranch(
					req,
					remote.repo,
					branch,
					run.createdAt,
				);
				if (found) {
					const pr = parsePrUrl(found);
					if (pr && trustedRemote(pr, remotes))
						await this.store(run.id, pr, remote, "branch");
				}
			} catch (e) {
				this.logger.warn(
					`Could not look up ${branch} on ${remote.host}: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
	}

	private async remoteForRepo(
		repo: RunWorkspace["repos"][number],
		remotes: Remote[],
	): Promise<Remote | null> {
		const url =
			repo.sourceKind === "folder"
				? await originOf(repo.dir).catch(() => null)
				: repo.url;
		if (!url) return null;
		const r = remoteOf("", url);
		return r
			? (remotes.find((k) => k.host === r.host && k.repo === r.repo) ?? null)
			: null;
	}

	/**
	 * Issues and PRs by number on a configured repository, for the `#` menu; none
	 * while "Follow pull requests" is off or the host is one PrismaLens cannot read.
	 */
	async findWorkItems(repositoryId: string, n: number): Promise<WorkItem[]> {
		const at = await this.workTarget(repositoryId);
		return at ? byNumber(at.req, at.kind, at.remote.repo, n) : [];
	}

	/** Title matches on a configured repository, at most 20. */
	async searchWorkItems(repositoryId: string, q: string): Promise<WorkItem[]> {
		const at = await this.workTarget(repositoryId);
		return at ? search(at.req, at.kind, at.remote.repo, q) : [];
	}

	private async workTarget(repositoryId: string) {
		if (!(await readThreadContextSettings(this.prisma)).prStatus) return null;
		const remote = (await this.remotes()).find(
			(r) => r.repositoryId === repositoryId,
		);
		const kind = remote ? workHostOf(remote.host) : null;
		if (!remote || !kind) return null;
		const req = await this.requestFn(workApiBase(remote.host, kind), remote);
		return { remote, kind, req };
	}

	/** Every configured repository's remote, a folder's from its `origin`; cached 60 s. */
	remotes(
		repo?: RunWorkspace["repos"][number],
		repositoryId?: string,
	): Promise<Remote[]> {
		if (repo)
			return this.loadRemotes({
				sourceKind: repo.sourceKind,
				url: repo.url,
				subPath: repo.subPath,
				...(repositoryId
					? { id: repositoryId }
					: { connectionId: repo.connectionId }),
			});
		const hit = this.remotesCache;
		if (hit && clock.now() - hit.at < PR_CACHE_MS) return hit.value;
		const value = this.loadRemotes();
		this.remotesCache = { at: clock.now(), value };
		value.catch(() => {
			this.remotesCache = null;
		});
		return value;
	}

	/** Drop the remotes cache, after a repository is added or removed. */
	forgetRemotes(): void {
		this.remotesCache = null;
	}

	private async loadRemotes(where?: {
		sourceKind: string;
		url: string;
		subPath: string | null;
		id?: string;
		connectionId?: string | null;
	}): Promise<Remote[]> {
		const repos = await this.prisma.repository.findMany({
			where,
			select: {
				id: true,
				sourceKind: true,
				url: true,
				connectionId: true,
				metadata: true,
				defaultBranch: true,
				members: {
					where: { ignored: false },
					orderBy: { position: "asc" },
					select: { id: true, path: true },
				},
			},
		});
		const out: Remote[] = [];
		const several = async (r: (typeof repos)[number]) => {
			for (const m of r.members ?? []) {
				if (sameCheckout(m.path, r.url)) continue;
				const url = await originOf(m.path).catch(() => null);
				const known = url ? remoteOf(r.id, url) : null;
				if (url && known)
					out.push({
						...known,
						member: m,
						ref: { sourceKind: "url", url, connectionId: null, pick: null },
					});
			}
		};
		for (const r of repos) {
			const url =
				r.sourceKind === "folder"
					? await originOf(r.url).catch(() => null)
					: r.url;
			const known = url ? remoteOf(r.id, url) : null;
			if (!url || !known) {
				await several(r);
				continue;
			}
			const meta = safeParseJsonObject(r.metadata) as {
				credentialConnectionId?: unknown;
			} | null;
			const pinned = meta?.credentialConnectionId;
			out.push({
				...known,
				defaultBranch: r.defaultBranch,
				ref:
					r.sourceKind === "folder"
						? { sourceKind: "url", url, connectionId: null, pick: null }
						: {
								sourceKind: "url",
								url,
								connectionId: r.connectionId,
								pick: typeof pinned === "string" ? pinned : null,
							},
			});
			await several(r);
		}
		return out;
	}
}

/**
 * A host read's detail plus what writers other than the poll keep in the row: the re-run
 * ledger, posted comments and this head's logs, from the row as it is now (#1176 D9).
 */
function keptFrom(
	detail: PrDetail,
	now: PrDetail,
	headSha: string | null,
	before: PrDetail,
	merged: boolean,
): PrDetail {
	const threads = detail.reviewThreads?.map((thread) => {
		const current = now.reviewThreads?.find((t) => t.id === thread.id);
		const original = before.reviewThreads?.find((t) => t.id === thread.id);
		if (
			current &&
			now.account === detail.account &&
			current.resolved !== original?.resolved
		)
			return {
				...thread,
				resolved: current.resolved,
				canResolve: current.canResolve,
			};
		return thread;
	});
	const logs = [
		...(detail.checkLogs ?? []),
		...(now.checkLogs ?? []).filter(
			(l) =>
				l.headSha === headSha &&
				!detail.checkLogs?.some((d) => d.runId === l.runId),
		),
	].slice(0, PR_CHECK_LOGS_MAX);
	return {
		...detail,
		...(threads ? { reviewThreads: threads } : {}),
		...(now.own ? { own: now.own } : {}),
		...(now.openedHere ? { openedHere: true } : {}),
		...(now.settlePending || (merged && now.openedHere)
			? { settlePending: true }
			: {}),
		...(now.finishReceipts ? { finishReceipts: now.finishReceipts } : {}),
		...(now.reruns ? { reruns: now.reruns } : {}),
		...(logs.length ? { checkLogs: logs } : {}),
	};
}
