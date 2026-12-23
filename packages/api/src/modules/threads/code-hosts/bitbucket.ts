// SPDX-License-Identifier: Apache-2.0

// Copyright 2026 Sumit Patel

import {
	NO_CHECKS,
	PR_HOST_TERMS,
	PR_REVIEW_THREADS_MAX,
} from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import type { GitCredential } from "../../../core/harness/git-credential.js";
import type { CodeHostAdapter } from "./adapter.js";
import {
	arr,
	branchPair,
	branchRequest,
	cachedGet,
	type EtagCache,
	excerptOf,
	HostReadError,
	HostWriteError,
	items,
	obj,
	person,
	str,
	writeRefusal,
} from "./common.js";

const root = (repo: string) =>
	"repositories/" + repo.split("/").map(encodeURIComponent).join("/");
const pulls = (repo: string) => root(repo) + "/pullrequests";
const states = ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
const pageSize = 100;
const commentPages = 20;
export async function bitbucketComments(
	req: AuthenticatedRequestFn,
	repo: string,
	n: number,
	cache: EtagCache,
	touched?: Set<string>,
) {
	const rows: Record<string, unknown>[] = [];
	for (let page = 1; page <= commentPages; page++) {
		const path =
			pulls(repo) + "/" + n + "/comments?pagelen=" + pageSize + "&page=" + page;
		touched?.add(path);
		const result = await cachedGet(req, path, cache, (b) => ({
			rows: arr(obj(b).values)
				.map(obj)
				.filter((c) => !c.deleted),
			more: !!obj(b).next,
		}));
		rows.push(...result.rows);
		if (!result.more) return rows;
	}
	throw new HostReadError(
		"Too many comments to read in one request. Open the discussion in Bitbucket.",
	);
}
const login = (v: unknown) =>
	str(obj(v).nickname) ?? str(obj(v).display_name) ?? str(obj(v).username);
const link = (v: unknown) => str(obj(obj(obj(v).links).html).href);
const twgClients = new WeakMap<
	AuthenticatedRequestFn,
	NonNullable<GitCredential["twg"]>
>();

// twg returns raw objects and arrays, while the REST reader expects paged collections.
export function twgReads(
	repo: string,
	run: NonNullable<GitCredential["twg"]>,
): AuthenticatedRequestFn {
	const request: AuthenticatedRequestFn = async (method, path, options) => {
		const unsupported = () =>
			Response.json(
				{ message: "Save a Bitbucket token in Git hosts for this operation." },
				{ status: 403 },
			);
		if (method === "GET" && path === "user") {
			const viewer = obj(obj(obj(await run([])).data).bitbucket);
			return viewer.ok === true && str(viewer.username)
				? Response.json({ username: viewer.username })
				: unsupported();
		}
		const comment = /^pullrequests\/([0-9]+)\/comments$/.exec(
			path.slice(root(repo).length + 1),
		);
		if (
			method === "POST" &&
			path.startsWith(root(repo) + "/") &&
			comment?.[1] &&
			typeof options?.body === "string"
		) {
			const payload = obj(JSON.parse(options.body));
			const parent = obj(payload.parent).id;
			const text = str(obj(payload.content).raw);
			if (!text || typeof parent !== "number") return unsupported();
			const reply = await run([
				"prs",
				"comment",
				"create",
				"--pull-request",
				comment[1],
				"--reply-to",
				String(parent),
				"--text=" + text,
				"--repo",
				repo,
			]);
			return reply ? Response.json(reply) : unsupported();
		}
		if (method !== "GET" || !path.startsWith(root(repo) + "/"))
			return unsupported();
		const resource = path.slice(root(repo).length + 1);
		const read = (...args: string[]) => run([...args, "--repo", repo]);
		const pr = /^pullrequests\/(\d+)(\/comments)?(?:\?|$)/.exec(resource);
		if (pr?.[1]) {
			const result = pr[2]
				? await read(
						"prs",
						"comment",
						"query",
						pr[1],
						"--limit",
						String(pageSize * commentPages + 1),
					)
				: await read("prs", "get", pr[1]);
			if (pr[2] && arr(result).length > pageSize * commentPages)
				throw new HostReadError(
					"Too many comments. Open the discussion in Bitbucket.",
				);
			return result === null
				? unsupported()
				: Response.json(pr[2] ? { values: result } : result);
		}
		if (resource.startsWith("pullrequests?")) {
			const query = new URLSearchParams(
				resource.slice(resource.indexOf("?")),
			).get("q");
			if (!query?.startsWith("source.branch.name = ")) return unsupported();
			const branch: unknown = JSON.parse(
				query.slice("source.branch.name = ".length),
			);
			if (typeof branch !== "string") return unsupported();
			const results = await Promise.all(
				states.map((state) =>
					read("prs", "query", "--state", state, "--source=" + branch),
				),
			);
			if (results.some((result) => !Array.isArray(result)))
				return unsupported();
			const values = results
				.flatMap(arr)
				.filter((row) => obj(obj(obj(row).source).branch).name === branch)
				.sort((a, b) =>
					String(obj(b).updated_on).localeCompare(String(obj(a).updated_on)),
				);
			return Response.json({ values });
		}
		if (resource.startsWith("refs/branches/")) {
			const name = decodeURIComponent(resource.slice("refs/branches/".length));
			const rows = await read("branch", "query", "--query=" + name);
			if (!Array.isArray(rows)) return unsupported();
			const exact = rows.find((row) => obj(row).name === name);
			return exact ? Response.json(exact) : new Response(null, { status: 404 });
		}
		return unsupported();
	};
	twgClients.set(request, run);
	return request;
}

const readBitbucket: CodeHostAdapter["read"] = async (req, repo, n, cache) => {
	const read = await cachedGet<Awaited<ReturnType<CodeHostAdapter["read"]>>>(
		req,
		pulls(repo) + "/" + n,
		cache,
		(body) => {
			const p = obj(body),
				source = obj(p.source),
				dest = obj(p.destination);
			const headRef = str(obj(source.branch).name),
				baseRef = str(obj(dest.branch).name);
			const author = person(
				login(p.author),
				obj(obj(obj(p.author).links).avatar).href,
			);
			const participants = arr(p.participants).map(obj);
			return {
				title: str(p.title),
				state:
					p.state === "MERGED"
						? "merged"
						: p.state === "DECLINED" || p.state === "SUPERSEDED"
							? "closed"
							: p.state === "OPEN"
								? p.draft
									? "draft"
									: "open"
								: "unknown",
				review: participants.some((x) => x.state === "changes_requested")
					? "changes_requested"
					: participants.some((x) => x.approved === true)
						? "approved"
						: "unknown",
				checks: NO_CHECKS,
				conflicts: null,
				detail: {
					complete: false,
					...branchPair(headRef, baseRef),
					...(author ? { author } : {}),
				},
				headSha: str(obj(source.commit).hash),
				headRef,
				baseRef,
				headRepo: str(obj(source.repository).full_name),
			};
		},
	);

	const run = twgClients.get(req);
	if (!run || read.state !== "open" || !read.headSha) return read;
	const answer = await run([
		"prs",
		"mergeability",
		String(n),
		"--repo",
		repo,
	]).catch(() => null);
	const checks = arr(Array.isArray(answer) ? answer : obj(answer).values).map(
		obj,
	);
	const required = [
		"current_user_permission_check",
		"pullrequest_state_check",
		"git_mergeability_check",
	];
	const complete =
		required.every((type) => checks.some((c) => c.type === type)) &&
		checks.every(
			(c) =>
				typeof c.required === "boolean" &&
				typeof c.blocking === "boolean" &&
				["PASSED", "FAILED", "SKIPPED"].includes(String(c.status)),
		) &&
		(!obj(answer).size || obj(answer).size === checks.length);
	const git = checks.find((c) => c.type === "git_mergeability_check");
	const canMerge =
		complete &&
		git?.reason === "clean" &&
		checks.every(
			(c) =>
				c.blocking === false &&
				(!(c.required || required.includes(String(c.type))) ||
					c.status === "PASSED"),
		);
	return {
		...read,
		review: read.review === "unknown" && canMerge ? "none" : read.review,
		conflicts:
			git?.reason === "conflicts"
				? true
				: git?.reason === "clean"
					? false
					: null,
		detail: {
			...read.detail,
			complete,
			canMerge,
			// twg 1.6.1 cannot bind a merge to the confirmed head.
			mergeMethods: [],
			mergeState: canMerge ? "clean" : complete ? "blocked" : "unknown",
		},
	};
};

export const bitbucket: CodeHostAdapter = {
	kind: "bitbucket",
	terms: PR_HOST_TERMS.bitbucket,
	apiBase: () => "https://api.bitbucket.org/2.0",
	parsePath: (parts) =>
		parts[2] === "pull-requests"
			? { repoParts: parts.slice(0, 2), number: parts[3] }
			: null,
	webPath: (n) => "pull-requests/" + n,
	read: readBitbucket,
	readViewer: (req, cache) =>
		cachedGet(req, "user", cache, login).catch(() => null),
	async readHead(req, repo, _n, ref, cache) {
		try {
			const sha = await cachedGet(
				req,
				root(repo) + "/refs/branches/" + encodeURIComponent(ref),
				cache,
				(b) => str(obj(obj(b).target).hash),
			);
			return { exists: true, sha, forcePushed: false };
		} catch (e) {
			if (e instanceof HostReadError && e.status === 404)
				return { exists: false, sha: null, forcePushed: false };
			throw e;
		}
	},
	readActivity: async (req, repo, n, cache) =>
		items(
			(await bitbucketComments(req, repo, n, cache)).map((c) => ({
				...c,
				body: obj(c.content).raw,
			})),
			"comment",
			(c) => ({ login: login(c.user), bot: false }),
		),
	readReviewThreads: async (req, repo, n) => {
		const rows = await bitbucketComments(req, repo, n, {});
		const threads = rows.flatMap((c) => {
			const inline = obj(c.inline),
				path = str(inline.path);
			if (!path || c.parent || typeof c.id !== "number") return [];
			const line = inline.to ?? inline.from;
			const replies = rows.filter((r) => obj(r.parent).id === c.id);
			const last = replies.at(-1);
			return [
				{
					...(last
						? {
								last: {
									author: (login(last.user) ?? "unknown").slice(0, 200),
									excerpt: excerptOf(str(obj(last.content).raw)),
								},
							}
						: {}),
					id: String(c.id),
					path: path.slice(0, 1000),
					line: typeof line === "number" && line > 0 ? line : null,
					author: (login(c.user) ?? "unknown").slice(0, 200),
					resolved: !!c.resolution,
					outdated: !!inline.outdated,
					excerpt: excerptOf(str(obj(c.content).raw)),
					replies: replies.length,
				},
			];
		});
		return {
			threads: threads.slice(0, PR_REVIEW_THREADS_MAX),
			truncated: threads.length > PR_REVIEW_THREADS_MAX,
		};
	},
	async replyToReviewThread(req, repo, n, id, body) {
		if (!/^[1-9]\d*$/.test(id))
			throw new HostWriteError("rejected", "Invalid comment number.");
		let res: Response;
		try {
			res = await req("POST", pulls(repo) + "/" + n + "/comments", {
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					content: { raw: body },
					parent: { id: Number(id) },
				}),
			});
		} catch {
			throw new HostWriteError("unreachable", "The git host did not answer.");
		}
		if (!res.ok) throw await writeRefusal(res);
		const note = obj(await res.json());
		return {
			author: login(note.user) ?? "you",
			excerpt: excerptOf(str(obj(note.content).raw) ?? body),
		};
	},
	readCheckLog: async () => ({
		step: null,
		lines: [],
		unavailable: "Open the build in Bitbucket to read its log.",
	}),
	async findByBranch(req, repo, branch, since) {
		const from = "source.branch.name = " + JSON.stringify(branch);
		const own =
			from + " AND source.repository.full_name = " + JSON.stringify(repo);
		const page = (q: string) =>
			cachedGet(
				req,
				pulls(repo) +
					"?" +
					new URLSearchParams([
						["q", q],
						["sort", "-updated_on"],
						...states.map((state) => ["state", state]),
					]),
				{},
				(b) => ({ rows: arr(obj(b).values).map(obj), more: !!obj(b).next }),
			);
		try {
			const first = await page(from);
			let rows = first.rows;
			// More pages can hide the repository's own requests behind forks', and an open one behind finished ones.
			if (first.more)
				rows = (
					await Promise.all([page(own + ' AND state = "OPEN"'), page(own)])
				).flatMap((p) => p.rows);
			return branchRequest(
				rows
					.filter(
						(v) =>
							str(obj(obj(v.source).repository).full_name)?.toLowerCase() ===
							repo.toLowerCase(),
					)
					// Bitbucket names no end time; the last update is never before it.
					.map((v) => ({
						url: link(v),
						open: v.state === "OPEN",
						endedAt: str(v.updated_on),
					})),
				since,
			);
		} catch (error) {
			if (error instanceof HostReadError && error.status === 404) return null;
			throw error;
		}
	},
};
