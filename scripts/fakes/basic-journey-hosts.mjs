// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Loaded into the e2e API with `--import` (playwright.config.ts): it answers code hosts for
// repositories under prismalens-journey-fixtures only, and swaps the OS folder opener for a quiet
// process when its target is a test-owned path. Everything else reaches the real fetch and spawn.
import childProcess from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, delimiter, isAbsolute, join, relative } from "node:path";

export const OWNER = "prismalens-journey-fixtures";
export const NUMBER = 17;
export const TITLE = "Basic journey change";
export const HEAD = {
	ref: "journey",
	sha: "1717171717171717171717171717171717171717",
};
export const OPENER_LOG = "basic-journey-opener.jsonl";
export const HOSTS_LOG = "basic-journey-hosts.jsonl";
/** The command `editorCommand` gives the system opener on each platform. */
export const OPENER =
	process.platform === "win32"
		? "explorer.exe"
		: process.platform === "darwin"
			? "open"
			: "xdg-open";

const server = /[\\/]dist[\\/]src[\\/]bootstrap[\\/]main(\.js)?$/.test(
	process.argv[1] ?? "",
);
const workspace = process.env.PRISMALENS_HOME;

if (server && workspace) {
	// Synthetic credentials give the isolated login journey a positive control.
	process.env.ANTHROPIC_API_KEY = "e2e-host-key";
	process.env.anthropic_auth_token = "e2e-host-token";
	const roots = (process.env.PRISMALENS_E2E_OWNED_ROOTS ?? workspace)
		.split(delimiter)
		.filter(Boolean)
		.map(real);
	const log = (/** @type {string} */ file, /** @type {object} */ line) =>
		appendFileSync(join(workspace, file), `${JSON.stringify(line)}\n`);

	const realFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const href =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		const url = new URL(href);
		const method = (init?.method ?? "GET").toUpperCase();
		const answer =
			url.hostname === "api.github.com"
				? github(url, method, init)
				: url.hostname === "gitlab.com"
					? gitlab(url, method)
					: url.hostname === "api.bitbucket.org"
						? bitbucket(url, method)
						: undefined;
		if (!answer) return realFetch(input, init);
		log(HOSTS_LOG, {
			host: url.hostname,
			method,
			path: `${url.pathname}${url.search}`,
			status: answer.status,
		});
		return new Response(JSON.stringify(answer.body), {
			status: answer.status,
			headers: { "content-type": "application/json" },
		});
	};

	const realSpawn = childProcess.spawn;
	childProcess.spawn = /** @type {typeof realSpawn} */ (
		function spawn(/** @type {any[]} */ ...call) {
			const [command, args, options] = call;
			if (
				basename(String(command)).toLowerCase() === OPENER &&
				Array.isArray(args) &&
				args.length === 1 &&
				owned(roots, String(args[0]))
			) {
				log(OPENER_LOG, { command, args });
				return realSpawn(process.execPath, ["-e", ""], {
					detached: !!options?.detached,
					stdio: "ignore",
					windowsHide: true,
				});
			}
			return Reflect.apply(realSpawn, this, call);
		}
	);
	syncBuiltinESMExports();
}

function real(/** @type {string} */ path) {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

function owned(/** @type {string[]} */ roots, /** @type {string} */ target) {
	const at = real(target);
	return roots.some((root) => {
		const rel = relative(root, at);
		return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
	});
}

const ok = (/** @type {unknown} */ body) => ({ status: 200, body });
const notFound = { status: 404, body: { message: "Not Found" } };

/** GitHub's REST shapes for one open pull request with no reviews or checks. */
function github(
	/** @type {URL} */ url,
	/** @type {string} */ method,
	/** @type {RequestInit | undefined} */ init,
) {
	if (method === "POST" && url.pathname === "/graphql") {
		const vars = JSON.parse(String(init?.body ?? "{}")).variables ?? {};
		if (vars.owner !== OWNER) return undefined;
		return ok({
			data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } },
		});
	}
	const at = new RegExp(`^/repos/${OWNER}/([A-Za-z0-9._-]+)/(.+)$`).exec(
		url.pathname,
	);
	if (!at || method !== "GET") return undefined;
	const repo = `${OWNER}/${at[1]}`;
	const rest = at[2];
	const pr = `pulls/${NUMBER}`;
	if (rest === pr)
		return ok({
			number: NUMBER,
			title: TITLE,
			state: "open",
			draft: false,
			merged: false,
			merged_at: null,
			mergeable: true,
			mergeable_state: "clean",
			html_url: `https://github.com/${repo}/pull/${NUMBER}`,
			user: { login: "journey-author" },
			head: { ref: HEAD.ref, sha: HEAD.sha, repo: { full_name: repo } },
			base: { ref: "main", repo: { full_name: repo } },
			requested_reviewers: [],
			requested_teams: [],
		});
	if (
		[
			`${pr}/reviews`,
			`${pr}/comments`,
			`${pr}/files`,
			`issues/${NUMBER}/comments`,
			`issues/${NUMBER}/events`,
			"pulls",
		].includes(rest)
	)
		return ok([]);
	if (rest === `commits/${HEAD.sha}/check-runs`)
		return ok({ total_count: 0, check_runs: [] });
	if (rest === `commits/${HEAD.sha}/status`)
		return ok({
			state: "pending",
			sha: HEAD.sha,
			total_count: 0,
			statuses: [],
		});
	if (rest === `git/ref/heads/${HEAD.ref}`)
		return ok({
			ref: `refs/heads/${HEAD.ref}`,
			object: { sha: HEAD.sha, type: "commit" },
		});
	return notFound;
}

function bitbucket(/** @type {URL} */ url, /** @type {string} */ method) {
	const at = new RegExp(
		`^/2[.]0/repositories/${OWNER}/([A-Za-z0-9._-]+)/(.+)$`,
	).exec(url.pathname);
	if (!at || method !== "GET") return undefined;
	const repo = `${OWNER}/${at[1]}`;
	const rest = at[2];
	const pr = `pullrequests/${NUMBER}`;
	if (rest === pr)
		return ok({
			id: NUMBER,
			title: TITLE,
			state: "OPEN",
			draft: false,
			author: { nickname: "journey-author" },
			source: {
				branch: { name: HEAD.ref },
				commit: { hash: HEAD.sha },
				repository: { full_name: repo },
			},
			destination: { branch: { name: "main" } },
			links: {
				html: { href: `https://bitbucket.org/${repo}/pull-requests/${NUMBER}` },
			},
			participants: [],
		});
	if (rest === `${pr}/comments` || rest === "pullrequests")
		return ok({ values: [] });
	if (rest === `refs/branches/${HEAD.ref}`)
		return ok({ name: HEAD.ref, target: { hash: HEAD.sha } });
	return notFound;
}

/** GitLab's v4 shapes for one opened merge request with no pipeline or approvals. */
function gitlab(/** @type {URL} */ url, /** @type {string} */ method) {
	const at = new RegExp(
		`^/api/v4/projects/${OWNER}%2F([A-Za-z0-9._-]+)/(.+)$`,
		"i",
	).exec(url.pathname);
	if (!at || method !== "GET") return undefined;
	const project = `${OWNER}/${at[1]}`;
	const rest = at[2];
	const mr = `merge_requests/${NUMBER}`;
	if (rest === mr)
		return ok({
			id: 1700,
			iid: NUMBER,
			project_id: 1717,
			title: TITLE,
			state: "opened",
			draft: false,
			work_in_progress: false,
			has_conflicts: false,
			detailed_merge_status: "mergeable",
			sha: HEAD.sha,
			source_branch: HEAD.ref,
			target_branch: "main",
			source_project_id: 1717,
			target_project_id: 1717,
			web_url: `https://gitlab.com/${project}/-/merge_requests/${NUMBER}`,
			author: { username: "journey-author" },
			reviewers: [],
			head_pipeline: null,
		});
	if (rest === `${mr}/approvals`)
		return ok({ approved: false, approvals_left: 0, approved_by: [] });
	if (
		[
			`${mr}/notes`,
			`${mr}/discussions`,
			`${mr}/diffs`,
			"merge_requests",
		].includes(rest)
	)
		return ok([]);
	if (rest === `repository/branches/${HEAD.ref}`)
		return ok({ name: HEAD.ref, commit: { id: HEAD.sha } });
	return notFound;
}
