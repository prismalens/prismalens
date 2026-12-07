// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import * as clock from "../../../../core/clock.js";

/**
 * A code host that keeps its pull requests' state and changes it on a timeline, served
 * through `fetch` the way the real host answers: pages, `since`, ETags and 304s. Ids and
 * times are normalized as recorded fixtures are (octokit/fixtures): ids count up, times
 * come from the clock the test fakes. GitHub's REST and GraphQL answers only, for now;
 * another host is one more `serve*` beside `serveGithub`.
 */

/** Something that happens on a pull request at `at` (epoch ms). */
export type HostEvent = { at: number; pr: string } & (
	| { kind: "comment"; login: string; body: string; bot?: boolean }
	| {
			kind: "review_comment";
			login: string;
			body: string;
			path: string;
			line: number;
	  }
	| {
			kind: "review";
			login: string;
			state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
			body?: string;
	  }
	/** A new head commit; its check runs start empty. */
	| { kind: "push"; sha: string; force?: boolean }
	| {
			kind: "check";
			name: string;
			status: "queued" | "in_progress" | "completed";
			conclusion?: "success" | "failure" | "neutral" | "cancelled";
	  }
	| { kind: "merge" }
	| { kind: "close" }
);

export interface FakePrInit {
	/** `owner/name`. */
	repo: string;
	number: number;
	title: string;
	author: string;
	headRef: string;
	headSha: string;
	baseRef?: string;
}

interface Person {
	login: string;
	type: "User" | "Bot";
}
interface Item {
	id: number;
	user: Person;
	body: string;
	created_at: string;
	updated_at: string;
	html_url: string;
}
interface Pr extends FakePrInit {
	state: "open" | "closed" | "merged";
	mergedAt: string | null;
	comments: Item[];
	reviewComments: (Item & { path: string; line: number })[];
	reviews: (Item & { state: string; submitted_at: string })[];
	events: {
		id: number;
		event: string;
		created_at: string;
		commit_id: string | null;
	}[];
	/** Check runs by head sha. */
	checks: Map<
		string,
		{
			id: number;
			name: string;
			status: string;
			conclusion: string | null;
			head_sha: string;
			app: { id: number };
			html_url: string;
		}[]
	>;
}

const PAGE_MAX = 100;
const API = "api.github.com";

export class FakeCodeHost {
	private readonly prs = new Map<string, Pr>();
	private timeline: HostEvent[] = [];
	private nextId = 1000;
	/** Every request the host answered, as `METHOD path?query`. */
	readonly calls: string[] = [];
	/** Each event applied so far, in order, with the id the host gave what it made. */
	readonly applied: (HostEvent & { id: number })[] = [];

	constructor(private readonly now: () => number = clock.now) {}

	/** Opens a pull request now and returns its web URL. */
	open(init: FakePrInit): string {
		const url = `https://github.com/${init.repo}/pull/${init.number}`;
		this.prs.set(url, {
			baseRef: "main",
			...init,
			state: "open",
			mergedAt: null,
			comments: [],
			reviewComments: [],
			reviews: [],
			events: [],
			checks: new Map([[init.headSha, []]]),
		});
		return url;
	}

	/** Queues events to happen at their `at`; `advance` applies the due ones. */
	schedule(events: HostEvent[]): void {
		this.timeline = [...this.timeline, ...events].sort((a, b) => a.at - b.at);
	}

	/** When the next queued event happens, or null when none is left. */
	nextAt(): number | null {
		return this.timeline[0]?.at ?? null;
	}

	/** Applies every queued event due by `to`, oldest first; returns them. */
	advance(to: number = this.now()): HostEvent[] {
		const due: HostEvent[] = [];
		while (this.timeline.length && this.timeline[0].at <= to)
			due.push(this.timeline.shift() as HostEvent);
		for (const e of due) this.apply(e);
		return due;
	}

	/** Changes a pull request at once, at the event's own time. */
	apply(e: HostEvent): void {
		const pr = this.prs.get(e.pr);
		if (!pr) throw new Error(`no pull request ${e.pr} on the fake host`);
		const at = new Date(e.at).toISOString();
		const id = this.nextId++;
		const link = `${e.pr}#event-${id}`;
		switch (e.kind) {
			case "comment":
				pr.comments.push({
					id,
					user: { login: e.login, type: e.bot ? "Bot" : "User" },
					body: e.body,
					created_at: at,
					updated_at: at,
					html_url: link,
				});
				break;
			case "review_comment":
				pr.reviewComments.push({
					id,
					user: { login: e.login, type: "User" },
					body: e.body,
					created_at: at,
					updated_at: at,
					html_url: link,
					path: e.path,
					line: e.line,
				});
				break;
			case "review":
				pr.reviews.push({
					id,
					user: { login: e.login, type: "User" },
					body: e.body ?? "",
					state: e.state,
					created_at: at,
					updated_at: at,
					submitted_at: at,
					html_url: link,
				});
				break;
			case "push":
				pr.headSha = e.sha;
				if (!pr.checks.has(e.sha)) pr.checks.set(e.sha, []);
				pr.events.push({
					id,
					event: e.force ? "head_ref_force_pushed" : "committed",
					created_at: at,
					commit_id: e.sha,
				});
				break;
			case "check": {
				const runs = pr.checks.get(pr.headSha) ?? [];
				const run = runs.find((r) => r.name === e.name);
				const fields = {
					status: e.status,
					conclusion:
						e.status === "completed" ? (e.conclusion ?? "success") : null,
				};
				if (run) Object.assign(run, fields);
				else
					runs.push({
						id,
						name: e.name,
						head_sha: pr.headSha,
						app: { id: 15368 },
						html_url: link,
						...fields,
					});
				pr.checks.set(pr.headSha, runs);
				break;
			}
			case "merge":
			case "close":
				pr.state = e.kind === "merge" ? "merged" : "closed";
				pr.mergedAt = e.kind === "merge" ? at : null;
				pr.events.push({
					id,
					event: e.kind === "merge" ? "merged" : "closed",
					created_at: at,
					commit_id: e.kind === "merge" ? pr.headSha : null,
				});
				break;
		}
		this.applied.push({ ...e, id });
	}

	/**
	 * A `fetch` that answers this host's API and hands every other request to `passThrough`.
	 * Stub the global with it, so the product's own requests reach it.
	 */
	fetch(passThrough: typeof fetch): typeof fetch {
		return (async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.host !== API) return passThrough(input, init);
			const method = (init?.method ?? "GET").toUpperCase();
			this.calls.push(`${method} ${url.pathname}${url.search}`);
			const headers = new Headers(init?.headers);
			return serveGithub(this, method, url, headers, init?.body);
		}) as typeof fetch;
	}

	/** @internal The pull request a path names. */
	pr(repo: string, number: number): Pr | undefined {
		return this.prs.get(`https://github.com/${repo}/pull/${number}`);
	}

	/** @internal The check runs on `sha`, from the pull request whose history holds it. */
	runsAt(repo: string, sha: string) {
		for (const pr of this.prs.values())
			if (pr.repo === repo && pr.checks.has(sha))
				return pr.checks.get(sha) ?? [];
		return [];
	}

	/** @internal Pull requests whose head is `branch`. */
	byBranch(repo: string, branch: string): Pr[] {
		return [...this.prs.values()].filter(
			(p) => p.repo === repo && p.headRef === branch,
		);
	}
}

const json = (
	body: unknown,
	headers: Headers,
	extra: Record<string, string> = {},
) => {
	const text = JSON.stringify(body);
	const etag = `"${createHash("sha1").update(text).digest("hex")}"`;
	if (headers.get("if-none-match") === etag)
		return new Response(null, { status: 304, headers: { etag } });
	return new Response(text, {
		status: 200,
		headers: { "content-type": "application/json", etag, ...extra },
	});
};
const notFound = () =>
	new Response(JSON.stringify({ message: "Not Found" }), {
		status: 404,
		headers: { "content-type": "application/json" },
	});

/** One page of `all` with GitHub's `Link` header. */
function paged<T>(all: T[], url: URL, headers: Headers): Response {
	const per = Math.min(
		Number(url.searchParams.get("per_page") ?? 30),
		PAGE_MAX,
	);
	const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
	const last = Math.max(1, Math.ceil(all.length / per));
	const at = (p: number) => {
		const u = new URL(url);
		u.searchParams.set("page", String(p));
		return `<${u.href}>`;
	};
	const links = [
		...(page < last
			? [`${at(page + 1)}; rel="next"`, `${at(last)}; rel="last"`]
			: []),
		...(page > 1
			? [`${at(1)}; rel="first"`, `${at(page - 1)}; rel="prev"`]
			: []),
	];
	return json(
		all.slice((page - 1) * per, page * per),
		headers,
		links.length ? { link: links.join(", ") } : {},
	);
}

function serveGithub(
	host: FakeCodeHost,
	method: string,
	url: URL,
	headers: Headers,
	body: RequestInit["body"],
): Response {
	const path = url.pathname.replace(/^\//, "");
	if (method === "POST" && path === "graphql") {
		const { variables } = JSON.parse(String(body ?? "{}")) as {
			variables?: { owner?: string; name?: string; number?: number };
		};
		const pr = host.pr(
			`${variables?.owner}/${variables?.name}`,
			Number(variables?.number),
		);
		return json(
			{
				data: {
					repository: {
						pullRequest: pr
							? {
									reviewThreads: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [],
									},
								}
							: null,
					},
				},
			},
			headers,
		);
	}
	if (path === "user")
		return new Response(
			JSON.stringify({ message: "Requires authentication" }),
			{
				status: 401,
			},
		);
	const m = /^repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path);
	if (!m) return notFound();
	const [, repo, rest] = m;
	if (rest === "pulls") {
		const head = url.searchParams.get("head")?.split(":")[1] ?? "";
		return json(
			host.byBranch(repo, head).map((p) => pullBody(p)),
			headers,
		);
	}
	const ref = /^git\/ref\/heads\/(.+)$/.exec(rest);
	if (ref) {
		const branch = decodeURIComponent(ref[1]);
		const pr = host.byBranch(repo, branch)[0];
		return pr
			? json(
					{ ref: `refs/heads/${branch}`, object: { sha: pr.headSha } },
					headers,
				)
			: notFound();
	}
	const compare = /^compare\/([^.]+)\.\.\.(.+)$/.exec(rest);
	if (compare)
		return json({ status: "ahead", ahead_by: 1, behind_by: 0 }, headers);
	const commit = /^commits\/([^/]+)\/(check-runs|status|statuses)$/.exec(rest);
	if (commit) {
		const [, sha, what] = commit;
		const runs = host.runsAt(repo, sha);
		if (what === "check-runs") {
			const per = Math.min(
				Number(url.searchParams.get("per_page") ?? 30),
				PAGE_MAX,
			);
			const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
			return json(
				{
					total_count: runs.length,
					check_runs: runs.slice((page - 1) * per, page * per),
				},
				headers,
			);
		}
		return what === "status"
			? json({ state: "success", statuses: [] }, headers)
			: paged([], url, headers);
	}
	const item =
		/^(pulls|issues)\/(\d+)(?:\/(reviews|comments|events|files))?$/.exec(rest);
	if (!item) return notFound();
	const [, kind, n, sub] = item;
	const pr = host.pr(repo, Number(n));
	if (!pr) return notFound();
	if (!sub) return kind === "pulls" ? json(pullBody(pr), headers) : notFound();
	if (kind === "pulls" && sub === "reviews")
		return paged(pr.reviews, url, headers);
	if (kind === "pulls" && sub === "files") return paged([], url, headers);
	if (sub === "events") return paged(pr.events, url, headers);
	const since = url.searchParams.get("since");
	const list = kind === "issues" ? pr.comments : pr.reviewComments;
	return paged(
		since ? list.filter((c) => c.updated_at >= since) : list,
		url,
		headers,
	);
}

function pullBody(pr: Pr) {
	return {
		number: pr.number,
		html_url: `https://github.com/${pr.repo}/pull/${pr.number}`,
		title: pr.title,
		state: pr.state === "open" ? "open" : "closed",
		draft: false,
		merged: pr.state === "merged",
		merged_at: pr.mergedAt,
		mergeable: true,
		mergeable_state: "clean",
		user: { login: pr.author, avatar_url: null, type: "User" },
		head: { sha: pr.headSha, ref: pr.headRef, repo: { full_name: pr.repo } },
		base: { ref: pr.baseRef ?? "main", repo: { full_name: pr.repo } },
		requested_reviewers: [],
		requested_teams: [],
	};
}
