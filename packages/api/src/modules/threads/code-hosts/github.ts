// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PrCheckRun,
	PrDetail,
	PrFile,
	PrMergeState,
	PrPerson,
	PrReview,
	PrReviewer,
	PrReviewThread,
	PrState,
} from "@prismalens/contracts";
import {
	NO_CHECKS,
	PR_FILES_MAX,
	PR_HOST_TERMS,
	PR_REVIEW_THREADS_MAX,
} from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
/** GitHub's pull requests, check runs and commit statuses, behind the code-host seam (#1122). */
import { mergeGithub } from "../git-host-write.js";
import type { CheckLogAccess, CodeHostAdapter } from "./adapter.js";
import {
	arr,
	BRANCH_REQUESTS,
	branchPair,
	branchRequest,
	type CheckLogRead,
	type ChecksRead,
	cachedGet,
	type EtagCache,
	excerptOf,
	FILES_PAGES,
	type FilesRead,
	fileStatus,
	type HeadRead,
	type HostRead,
	HostReadError,
	HostWriteError,
	hostPost,
	idOf,
	imageUrl,
	isPerson,
	items,
	jsonOf,
	LOG_TAIL,
	LOG_TAIL_LINES,
	LOG_UNAVAILABLE,
	type LogLocate,
	type LogShape,
	linkOf,
	listOf,
	logLines,
	logTail,
	merged,
	obj,
	type PrActivityItem,
	person,
	prFile,
	type ReplyPosted,
	type ReviewThreadsRead,
	readable,
	run,
	str,
	tally,
	writeRefusal,
} from "./common.js";
import { dropReplaced, workflowRunOf } from "./github-replaced.js";

const GITHUB_FAILED = new Set([
	"failure",
	"timed_out",
	"cancelled",
	"action_required",
	"startup_failure",
]);

interface GithubPull {
	policy?: PrDetail;
	title: string | null;
	state: PrState;
	conflicts: boolean | null;
	sha: string | null;
	headRef: string | null;
	headRepo: string | null;
	baseRef: string | null;
	mergeState: PrMergeState;
	author?: PrPerson;
	requested: PrPerson[];
}

/** GitHub's `mergeable_state`, in the words the panel shows. */
const GITHUB_MERGE: Record<string, PrMergeState> = {
	clean: "clean",
	has_hooks: "clean",
	blocked: "blocked",
	behind: "behind",
	dirty: "conflicts",
	unstable: "unstable",
	draft: "draft",
};

/** GitHub: the pull, its reviews and its head's check runs, with combined status as the fallback. */
export async function readGithub(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	cache: EtagCache,
): Promise<HostRead> {
	const base = `repos/${repo}`;
	const pull = await cachedGet<GithubPull>(
		req,
		`${base}/pulls/${number}`,
		cache,
		(b) => {
			const p = obj(b);
			const merged = p.merged === true || typeof p.merged_at === "string";
			const state: PrState = merged
				? "merged"
				: p.state === "closed"
					? "closed"
					: p.draft === true
						? "draft"
						: p.state === "open"
							? "open"
							: "unknown";
			const author = person(obj(p.user).login, obj(p.user).avatar_url);
			const target = obj(obj(p.base).repo);
			const methods = [
				["merge", target.allow_merge_commit],
				["squash", target.allow_squash_merge],
				["rebase", target.allow_rebase_merge],
			] as const;
			return {
				title: str(p.title),
				policy: {
					...(typeof obj(target.permissions).push === "boolean"
						? { canMerge: obj(target.permissions).push === true }
						: {}),
					...(typeof p.node_id === "string"
						? {
								nodeId: p.node_id,
								canReady: obj(target.permissions).push === true,
								canAutoMerge:
									obj(target.permissions).push === true &&
									target.allow_auto_merge === true,
							}
						: {}),
					...(methods.every(([, allowed]) => typeof allowed === "boolean")
						? {
								mergeMethods: methods
									.filter(([, allowed]) => allowed)
									.map(([method]) => method),
							}
						: {}),
					...(p.auto_merge !== undefined
						? { autoMerge: p.auto_merge !== null }
						: {}),
					...(typeof p.commits === "number" ? { commits: p.commits } : {}),
					...(str(p.mergeable_state)
						? { hostReason: String(p.mergeable_state).slice(0, 300) }
						: {}),
				},
				state,
				conflicts:
					p.mergeable === false || p.mergeable_state === "dirty"
						? true
						: p.mergeable === true
							? false
							: null,
				sha: str(obj(p.head).sha),
				headRef: str(obj(p.head).ref),
				headRepo: str(obj(obj(p.head).repo).full_name),
				baseRef: str(obj(p.base).ref),
				mergeState: GITHUB_MERGE[str(p.mergeable_state) ?? ""] ?? "unknown",
				...(author ? { author } : {}),
				requested: [
					...arr(p.requested_reviewers).map((r) =>
						person(obj(r).login, obj(r).avatar_url),
					),
					...arr(p.requested_teams).map((t) => person(obj(t).slug, null)),
				].filter(isPerson),
			};
		},
	);
	if (
		pull.policy?.nodeId &&
		(pull.policy.canMerge === undefined || !pull.policy.mergeMethods)
	) {
		const repoPolicy = await cachedGet(req, base, cache, (body) => {
			const info = obj(body);
			const flags = [
				info.allow_merge_commit,
				info.allow_squash_merge,
				info.allow_rebase_merge,
			];
			if (
				typeof obj(info.permissions).push !== "boolean" ||
				!flags.every((f) => typeof f === "boolean")
			)
				return {};
			const canMerge = obj(info.permissions).push === true;
			return {
				canMerge,
				canReady: canMerge,
				canAutoMerge: canMerge && info.allow_auto_merge === true,
				mergeMethods: (["merge", "squash", "rebase"] as const).filter(
					(_, i) => flags[i],
				),
			};
		}).catch(() => ({}));
		pull.policy = { ...pull.policy, ...repoPolicy };
	}
	const reviewed = await githubVerdicts(req, `${base}/pulls/${number}`, cache);
	const states = reviewed.map((r) => r.state);
	const review: PrReview = states.includes("changes_requested")
		? "changes_requested"
		: states.includes("approved")
			? "approved"
			: pull.requested.length
				? "review_required"
				: "none";
	const checks: ChecksRead = pull.sha
		? await githubChecks(req, base, pull.sha, cache)
		: { checks: { ...NO_CHECKS, state: "unknown" }, runs: [] };
	const reviewers: PrReviewer[] = [
		...reviewed,
		...pull.requested
			.filter((p) => !reviewed.some((r) => r.login === p.login))
			.map((p) => ({ ...p, state: "requested" as const })),
	].slice(0, 50);
	return {
		title: pull.title,
		state: pull.state,
		review,
		checks: checks.checks,
		conflicts: pull.conflicts,
		detail: {
			...(pull.author ? { author: pull.author } : {}),
			reviewers,
			checkRuns: checks.runs,
			...(checks.complete === false ? { complete: false } : {}),
			...branchPair(pull.headRef, pull.baseRef),
			mergeState: pull.mergeState,
			...pull.policy,
		},
		headSha: pull.sha,
		headRef: pull.headRef,
		headRepo: pull.headRepo,
		baseRef: pull.baseRef,
	};
}

const REVIEW_PAGES = 20;

/** Each reviewer's standing verdict. GitHub lists reviews oldest first, so the last page decides. */
async function githubVerdicts(
	req: AuthenticatedRequestFn,
	pull: string,
	cache: EtagCache,
): Promise<PrReviewer[]> {
	const byUser = new Map<string, PrReviewer>();
	for (let page = 1; page <= REVIEW_PAGES; page++) {
		const read = await cachedGet<{ full: boolean; last: PrReviewer[] }>(
			req,
			`${pull}/reviews?per_page=100&page=${page}`,
			cache,
			(b) => {
				const rows = arr(b).map(obj);
				const last = new Map<string, PrReviewer>();
				for (const o of rows) {
					const who = person(obj(o.user).login, obj(o.user).avatar_url);
					const s = str(o.state);
					if (!who || !s || s === "PENDING") continue;
					addVerdict(last, {
						...who,
						state:
							s === "APPROVED"
								? "approved"
								: s === "CHANGES_REQUESTED"
									? "changes_requested"
									: "commented",
					});
				}
				return { full: rows.length >= 100, last: [...last.values()] };
			},
		);
		for (const r of read.last) addVerdict(byUser, r);
		if (!read.full) break;
	}
	return [...byUser.values()];
}

/** A comment or a dismissal leaves an earlier verdict standing. */
function addVerdict(byUser: Map<string, PrReviewer>, r: PrReviewer): void {
	const prior = byUser.get(r.login);
	if (r.state === "commented" && prior && prior.state !== "commented") return;
	byUser.set(r.login, r);
}

/** The files a pull request changes, at most FILES_PAGES pages of 100 (#1176 D14). */
async function readGithubFiles(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
): Promise<FilesRead> {
	const files: PrFile[] = [];
	// Each file's `contents_url` names the commit it was read at; a push between pages gives two.
	const heads = new Set<string | null>();
	const headSha = () => (heads.size === 1 ? ([...heads][0] ?? null) : null);
	for (let page = 1; page <= FILES_PAGES; page++) {
		const body = await jsonOf(
			await req(
				"GET",
				`repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
				{ headers: { Accept: "application/json" } },
			),
		);
		const got = arr(body).map(obj);
		for (const f of got) {
			const path = str(f.filename);
			if (!path) continue;
			heads.add(
				/[?&]ref=([0-9a-f]+)$/.exec(str(f.contents_url) ?? "")?.[1] ?? null,
			);
			files.push(
				prFile({
					path,
					previousPath: str(f.previous_filename),
					status: fileStatus(str(f.status)),
					additions: typeof f.additions === "number" ? f.additions : 0,
					deletions: typeof f.deletions === "number" ? f.deletions : 0,
					patch: str(f.patch),
				}),
			);
		}
		if (got.length < 100)
			return {
				headSha: headSha(),
				files: files.slice(0, PR_FILES_MAX),
				truncated: false,
			};
	}
	return {
		headSha: headSha(),
		files: files.slice(0, PR_FILES_MAX),
		truncated: true,
	};
}

/** The app that runs Actions workflows, by slug or its fixed app id; only its jobs re-run through the jobs API. */
const ACTIONS_SLUG = "github-actions";
const ACTIONS_APP_ID = "15368";
const CHECK_PAGES = 10;

function githubRun(raw: unknown, sha: string): PrCheckRun {
	const o = obj(raw);
	const conclusion = str(o.conclusion) ?? "";
	const app = obj(o.app);
	const url = str(o.html_url) ?? str(o.details_url);
	const actions = app.slug === ACTIONS_SLUG || idOf(app.id) === ACTIONS_APP_ID;
	const completed = o.status === "completed";
	return run(
		str(o.name),
		!completed
			? "pending"
			: GITHUB_FAILED.has(conclusion)
				? "failing"
				: conclusion === "success"
					? "passing"
					: "neutral",
		str(app.name),
		imageUrl(app.avatar_url ?? obj(app.owner).avatar_url),
		{
			id: idOf(o.id),
			appId: idOf(app.id),
			headSha: str(o.head_sha) ?? sha,
			url,
			cancelled: conclusion === "cancelled",
			skipped: conclusion === "skipped",
			cancellationReason:
				conclusion === "cancelled"
					? (str(obj(o.output).title) ?? undefined)
					: undefined,
			rerunnable: actions && completed,
			group: actions ? workflowRunOf(url) : idOf(obj(o.check_suite).id),
		},
	);
}

/** The tally of the runs that still count; with no answer on workflows, every run does. */
async function currentRuns(
	req: AuthenticatedRequestFn,
	base: string,
	sha: string,
	cache: EtagCache,
	all: PrCheckRun[],
): Promise<ChecksRead> {
	const current = await dropReplaced(
		all,
		(r) => ({
			name: r.name,
			id: Number(r.id),
			// Only an Actions run has a re-run group that is a workflow run.
			workflowRun: workflowRunOf(r.url) && r.group,
		}),
		{ req, base, sha, cache },
	).catch(() => all);
	return tally(current);
}

/** Every check run on a head, a page of 100 at a time, until the total or a short page (#1176 D2). */
async function githubCheckRuns(
	req: AuthenticatedRequestFn,
	base: string,
	sha: string,
	cache: EtagCache,
): Promise<ChecksRead> {
	const all: PrCheckRun[] = [];
	for (let page = 1; page <= CHECK_PAGES; page++) {
		const got = await cachedGet(
			req,
			`${base}/commits/${sha}/check-runs?per_page=100${page > 1 ? `&page=${page}` : ""}`,
			cache,
			(b) => ({
				total:
					typeof obj(b).total_count === "number"
						? (obj(b).total_count as number)
						: 0,
				runs: arr(obj(b).check_runs).map((r) => githubRun(r, sha)),
			}),
		);
		all.push(...got.runs);
		if (all.length >= got.total) return currentRuns(req, base, sha, cache, all);
		if (got.runs.length < 100) break;
	}
	return {
		...(await currentRuns(req, base, sha, cache, all)),
		complete: false,
	};
}

async function githubChecks(
	req: AuthenticatedRequestFn,
	base: string,
	sha: string,
	cache: EtagCache,
): Promise<ChecksRead> {
	const runs = await readable(() => githubCheckRuns(req, base, sha, cache));
	// Check runs and commit statuses are separate: a failing status beside passing runs still fails.
	const statuses = await readable(() =>
		cachedGet(req, `${base}/commits/${sha}/status`, cache, (b) => {
			const result = tally(
				arr(obj(b).statuses).map((s) => {
					const o = obj(s);
					const raw = str(o.state);
					return run(
						str(o.context),
						raw === "pending"
							? "pending"
							: raw === "failure" || raw === "error"
								? "failing"
								: raw === "success"
									? "passing"
									: "neutral",
						null,
						imageUrl(o.avatar_url),
						{ id: idOf(o.id), headSha: sha, url: str(o.target_url) },
					);
				}),
			);
			const total = obj(b).total_count;
			return typeof total === "number" && total > result.checks.total
				? { ...result, complete: false }
				: result;
		}),
	);
	return merged(runs, statuses);
}

const githubUser = (o: Record<string, unknown>) => ({
	login: str(obj(o.user).login),
	bot: obj(o.user).type === "Bot",
});
/**
 * New reviews and comments on a PR, oldest first; a newer PR history past the
 * first 100 of each kind is not read. Bots count like people.
 */
const GONE: HeadRead = { exists: false, sha: null, forcePushed: false };

/** The head ref's tip, and the PR's last head event: a deleted ref answers 404. */
async function readGithubHead(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	ref: string,
	cache: EtagCache,
): Promise<HeadRead> {
	const path = `repos/${repo}/git/ref/heads/${ref.split("/").map(encodeURIComponent).join("/")}`;
	let sha: string | null;
	try {
		sha = await cachedGet(req, path, cache, (b) => str(obj(obj(b).object).sha));
	} catch (e) {
		if (e instanceof HostReadError && e.status === 404) return GONE;
		throw e;
	}
	// Oldest first and one page: a PR past 100 events reads its first page's last head event.
	const events = await cachedGet(
		req,
		`repos/${repo}/issues/${number}/events?per_page=100`,
		cache,
		(b) =>
			arr(b)
				.map((e) => str(obj(e).event))
				.filter((e): e is string => !!e?.startsWith("head_ref_")),
	);
	return {
		exists: true,
		sha,
		forcePushed: events.at(-1) === "head_ref_force_pushed",
	};
}

async function readGithubActivity(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	cache: EtagCache,
): Promise<PrActivityItem[]> {
	const base = `repos/${repo}`;
	const reviews = await cachedGet(
		req,
		`${base}/pulls/${number}/reviews?per_page=100`,
		cache,
		(b) =>
			items(b, "review", githubUser, (o) => {
				const s = str(o.state);
				return s === "APPROVED"
					? "approved"
					: s === "CHANGES_REQUESTED"
						? "changes_requested"
						: s === "COMMENTED"
							? "commented"
							: null;
			}),
	);
	const issueComments = await cachedGet(
		req,
		`${base}/issues/${number}/comments?per_page=100`,
		cache,
		(b) => items(b, "issue_comment", githubUser),
	);
	const reviewComments = await cachedGet(
		req,
		`${base}/pulls/${number}/comments?per_page=100`,
		cache,
		(b) => items(b, "review_comment", githubUser),
	);
	return [...reviews, ...issueComments, ...reviewComments];
}

const REVIEW_THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:${PR_REVIEW_THREADS_MAX}){pageInfo{hasNextPage} nodes{id isResolved viewerCanResolve viewerCanUnresolve isOutdated path line originalLine comments(first:1){totalCount nodes{author{login} body url}} latest:comments(last:1){nodes{author{login} body url}}}}}}}`;
const REPLY_MUTATION = `mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{databaseId author{login} body url}}}`;

async function reviewMutation(
	req: AuthenticatedRequestFn,
	graphqlPath: string,
	query: string,
	variables: Record<string, string>,
) {
	let res: Response;
	try {
		res = await req("POST", graphqlPath, {
			headers: {
				Accept: "application/json",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				query,
				variables,
			}),
		});
	} catch {
		throw new HostWriteError("unreachable", "The git host did not answer.");
	}
	if (!res.ok) throw await writeRefusal(res);
	let json: Record<string, unknown>;
	try {
		json = obj(await res.json());
	} catch {
		throw new HostWriteError("rejected", "The git host's answer was not JSON.");
	}
	const error = arr(json.errors).map(obj)[0];
	if (error) {
		const type = str(error.type) ?? "";
		const said = (
			str(error.message) ?? "The git host refused the change."
		).slice(0, 300);
		if (
			type === "INSUFFICIENT_SCOPES" ||
			type === "FORBIDDEN" ||
			/not accessible by/i.test(said)
		)
			throw new HostWriteError("scope", said);
		throw new HostWriteError(/lock/i.test(said) ? "locked" : "rejected", said);
	}
	return json;
}

/** GraphQL answers 200 with `errors`: a missing scope, a locked conversation, or a refusal. */
async function replyGithubReviewThread(
	req: AuthenticatedRequestFn,
	threadId: string,
	body: string,
	graphqlPath: string,
): Promise<ReplyPosted> {
	const json = await reviewMutation(req, graphqlPath, REPLY_MUTATION, {
		thread: threadId,
		body,
	});
	const c = obj(obj(obj(json.data).addPullRequestReviewThreadReply).comment);
	return {
		author: str(obj(c.author).login) ?? "you",
		excerpt: excerptOf(str(c.body) ?? body),
		...(str(c.url) ? { url: str(c.url) as string } : {}),
		...(typeof c.databaseId === "number"
			? { activity: { source: "review_comment", id: c.databaseId } }
			: {}),
	};
}

/** Review threads keep their resolved state in GraphQL only, which needs a token. */
export async function readGithubReviewThreads(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	/** GitHub Enterprise serves GraphQL beside `/api/v3`, not under it. */
	graphqlPath = "graphql",
): Promise<ReviewThreadsRead> {
	const [owner, name] = repo.split("/");
	const body = obj(
		await jsonOf(
			await req("POST", graphqlPath, {
				headers: {
					Accept: "application/json",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					query: REVIEW_THREADS_QUERY,
					variables: { owner, name, number },
				}),
			}),
		),
	);
	if (arr(body.errors).length)
		throw new HostReadError("the git host refused the review-thread query");
	const read = obj(
		obj(obj(obj(body.data).repository).pullRequest).reviewThreads,
	);
	const nodes = arr(read.nodes);
	const out: PrReviewThread[] = [];
	for (const raw of nodes) {
		const t = obj(raw);
		const path = str(t.path);
		if (!path) continue;
		const comments = obj(t.comments);
		const first = obj(arr(comments.nodes)[0]);
		const line =
			typeof t.line === "number"
				? t.line
				: typeof t.originalLine === "number"
					? t.originalLine
					: null;
		const url = linkOf(first.url);
		const latest = obj(arr(obj(t.latest).nodes)[0]);
		const lastUrl = linkOf(latest.url);
		const hasReply =
			typeof comments.totalCount === "number" &&
			comments.totalCount > 1 &&
			!!str(latest.body);
		out.push({
			id: (str(t.id) ?? path).slice(0, 200),
			path: path.slice(0, 1000),
			line: line && line > 0 ? line : null,
			author: (str(obj(first.author).login) ?? "ghost").slice(0, 200),
			resolved: t.isResolved === true,
			canResolve:
				(t.isResolved ? t.viewerCanUnresolve : t.viewerCanResolve) === true,
			outdated: t.isOutdated === true,
			excerpt: excerptOf(str(first.body)),
			replies:
				typeof comments.totalCount === "number"
					? Math.max(comments.totalCount - 1, 0)
					: 0,
			...(url ? { url } : {}),
			...(hasReply
				? {
						last: {
							author: (str(obj(latest.author).login) ?? "ghost").slice(0, 200),
							excerpt: excerptOf(str(latest.body)),
							...(lastUrl ? { url: lastUrl } : {}),
						},
					}
				: {}),
		});
	}
	return { threads: out, truncated: obj(read.pageInfo).hasNextPage === true };
}
/**
 * GitHub: a check run's failing step and log tail. An Actions job shares its check
 * run's id; any other app's check gives its output text and annotations instead.
 */
export async function readGithubCheckLog(
	req: AuthenticatedRequestFn,
	repo: string,
	runId: string,
	locate: LogLocate,
	download: (url: string) => Promise<Response>,
	shape: LogShape = LOG_TAIL,
): Promise<CheckLogRead> {
	const base = `repos/${repo}`;
	const jobRes = await req("GET", `${base}/actions/jobs/${runId}`, {
		headers: { Accept: "application/json" },
	});
	if (jobRes.status === 404) {
		await jobRes.body?.cancel();
		return githubCheckOutput(req, base, runId);
	}
	if (jobRes.status === 401 || jobRes.status === 403) {
		await jobRes.body?.cancel();
		return { step: null, lines: [], unavailable: LOG_UNAVAILABLE.noAccess };
	}
	const job = obj(await jsonOf(jobRes));
	const failed = arr(job.steps)
		.map(obj)
		.find((st) => GITHUB_FAILED.has(str(st.conclusion) ?? ""));
	const step = failed
		? ((str(failed.name) ?? null)?.slice(0, 300) ?? null)
		: null;
	const at = await locate(`${base}/actions/jobs/${runId}/logs`);
	if (at.status === 401 || at.status === 403)
		return { step, lines: [], unavailable: LOG_UNAVAILABLE.noAccess };
	if (at.status === 404 || at.status === 410)
		return { step, lines: [], unavailable: LOG_UNAVAILABLE.gone };
	if (!at.location)
		return { step, lines: [], unavailable: LOG_UNAVAILABLE.host };
	const res = await download(at.location);
	if (!res.ok) {
		await res.body?.cancel();
		return { step, lines: [], unavailable: LOG_UNAVAILABLE.gone };
	}
	const { lines, truncated } = await logLines(res, shape);
	return {
		step,
		lines,
		unavailable: lines.length ? null : LOG_UNAVAILABLE.none,
		truncated,
	};
}

async function githubCheckOutput(
	req: AuthenticatedRequestFn,
	base: string,
	runId: string,
): Promise<CheckLogRead> {
	const res = await req("GET", `${base}/check-runs/${runId}`, {
		headers: { Accept: "application/json" },
	});
	if (res.status === 404) {
		await res.body?.cancel();
		return { step: null, lines: [], unavailable: LOG_UNAVAILABLE.status };
	}
	const output = obj(obj(await jsonOf(res)).output);
	const notes = await req("GET", `${base}/check-runs/${runId}/annotations`, {
		headers: { Accept: "application/json" },
	});
	const marks = notes.ok
		? arr(await notes.json()).map((a) => {
				const o = obj(a);
				const where = str(o.path)
					? `${str(o.path)}:${typeof o.start_line === "number" ? o.start_line : ""} `
					: "";
				return `${where}${str(o.message) ?? ""}`.trim();
			})
		: [];
	if (!notes.ok) await notes.body?.cancel();
	const text = str(output.text) ?? str(output.summary) ?? "";
	const lines = [...logTail(text, LOG_TAIL_LINES - marks.length), ...marks]
		.filter(Boolean)
		.slice(-LOG_TAIL_LINES)
		.map((l) => l.slice(0, 400));
	return {
		step: str(output.title)?.slice(0, 300) ?? null,
		lines,
		unavailable: lines.length ? null : LOG_UNAVAILABLE.none,
	};
}

/** The repository's own pull request from `branch`, as its web URL. */
async function findGithubByBranch(
	req: AuthenticatedRequestFn,
	repo: string,
	branch: string,
	since: Date,
): Promise<string | null> {
	const owner = repo.split("/")[0] ?? "";
	const page = (state: "all" | "open") =>
		listOf(
			req,
			`repos/${repo}/pulls?state=${state}&per_page=${BRANCH_REQUESTS}&head=${encodeURIComponent(`${owner}:${branch}`)}`,
		);
	const rows = await page("all");
	// A full page can hide an older request that is still open.
	if (rows.length === BRANCH_REQUESTS) rows.push(...(await page("open")));
	return branchRequest(
		rows
			// `head` filters by owner only, and one owner can hold a fork too.
			.filter((p) => {
				const source = obj(obj(p.head).repo).id;
				return !!source && source === obj(obj(p.base).repo).id;
			})
			.map((p) => ({
				url: str(p.html_url),
				open: p.state === "open",
				endedAt: str(p.closed_at),
			})),
		since,
	);
}

export const github: CodeHostAdapter &
	Required<Pick<CodeHostAdapter, "setReviewResolved">> = {
	kind: "github",
	terms: PR_HOST_TERMS.github,
	apiBase: (host) =>
		host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`,
	parsePath: (parts) =>
		parts.length >= 4 && parts[2] === "pull"
			? { repoParts: parts.slice(0, 2), number: parts[3] }
			: null,
	webPath: (number) => `pull/${number}`,
	read: readGithub,
	readTarget: (req, repo, n) =>
		cachedGet(req, `repos/${repo}/pulls/${n}`, {}, (body) =>
			str(obj(obj(body).base).ref),
		),
	async finish(req, repo, number, input, detail, base) {
		if (input.action === "merge") {
			return mergeGithub(req, repo, number, input);
		}
		const operation =
			input.action === "ready"
				? "markPullRequestReadyForReview"
				: input.action === "enable"
					? "enablePullRequestAutoMerge"
					: "disablePullRequestAutoMerge";
		const extra =
			input.action === "enable"
				? `,mergeMethod:${input.method.toUpperCase()},expectedHeadOid:$sha`
				: "";
		const variables: Record<string, string> = { id: detail.nodeId ?? "" };
		if (extra) variables.sha = input.headSha;
		const result = await reviewMutation(
			req,
			base.endsWith("/api/v3") ? "../../api/graphql" : "graphql",
			`mutation($id:ID!${extra ? ", $sha:GitObjectID!" : ""}){${operation}(input:{pullRequestId:$id${extra}}){pullRequest{id isDraft autoMergeRequest{enabledAt}}}}`,
			variables,
		);
		const changed = obj(obj(obj(result.data)[operation]).pullRequest);
		if (
			changed.id !== detail.nodeId ||
			(input.action === "ready"
				? changed.isDraft !== false
				: input.action === "enable"
					? !changed.autoMergeRequest
					: changed.autoMergeRequest !== null)
		)
			throw new HostWriteError(
				"unreachable",
				"Check the pull request on the host.",
			);
	},
	readActivity: readGithubActivity,
	readHead: readGithubHead,
	readViewer: (req, cache) =>
		cachedGet(req, "user", cache, (b) => str(obj(b).login)).catch(() => null),
	async setReviewResolved(req, threadId, resolved, apiBase) {
		const operation = resolved
			? "resolveReviewThread"
			: "unresolveReviewThread";
		const json = await reviewMutation(
			req,
			apiBase?.endsWith("/api/v3") ? "../../api/graphql" : "graphql",
			`mutation($thread:ID!){${operation}(input:{threadId:$thread}){thread{id isResolved}}}`,
			{ thread: threadId },
		);
		const thread = obj(obj(obj(json.data)[operation]).thread);
		if (thread.id !== threadId || thread.isResolved !== resolved)
			throw new HostWriteError(
				"rejected",
				"The host did not confirm the conversation state.",
			);
	},
	readReviewThreads: (req, repo, number, apiBase) =>
		readGithubReviewThreads(
			req,
			repo,
			number,
			apiBase?.endsWith("/api/v3") ? "../../api/graphql" : "graphql",
		),
	replyToReviewThread: (req, _repo, _number, threadId, body, apiBase) =>
		replyGithubReviewThread(
			req,
			threadId,
			body,
			apiBase?.endsWith("/api/v3") ? "../../api/graphql" : "graphql",
		),
	readCheckLog: (access: CheckLogAccess, repo, check: PrCheckRun) =>
		// A commit status has no app and no log behind its link.
		check.appId
			? readGithubCheckLog(
					access.req,
					repo,
					check.id as string,
					access.locate,
					access.download,
					access.shape,
				)
			: Promise.resolve({
					step: null,
					lines: [],
					unavailable: LOG_UNAVAILABLE.status,
				}),
	findByBranch: findGithubByBranch,
	// Only an Actions job re-runs here; the jobs API needs Actions write or classic `repo`.
	rerunCheck: (req, repo, check) =>
		hostPost(req, `repos/${repo}/actions/jobs/${check.id}/rerun`),
	readFiles: readGithubFiles,
};
