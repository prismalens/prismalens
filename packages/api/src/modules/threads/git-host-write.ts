// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { codeHostNamed } from "@prismalens/config/code-hosts";
import type { CreatePr, PrFinishInput } from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import { z } from "zod";
import * as clock from "../../core/clock.js";
import {
	type GitCredential,
	repoPath,
	urlHost,
} from "../../core/harness/git-credential.js";
import {
	PrePushRefused,
	RepoTlsUnused,
	runPrePush,
	withStandInRepo,
} from "../../core/harness/git-credentialed.js";
import { gitAccessDenied } from "../../core/harness/git-failure.js";
import {
	GIT_TIMEOUT_MS,
	GitSpawnError,
	remoteGitEnv,
	spawnGit,
} from "../../core/harness/git-spawn.js";
import { setRemoteHead } from "../investigations/remote-heads.js";
import {
	HostWriteError,
	obj,
	rateLimited,
	rateLimitRetryAt,
	writeRefusal,
} from "./code-hosts/common.js";
import { localGit } from "./git-local.js";

export class WriteDenied extends Error {}
export class GitActionError extends Error {}
/** The host took a create whose outcome it never confirmed, so a request found later is ours. */
export class CreateUnconfirmed extends GitActionError {}

// "If you set it": an agent can write the repo's config, and a certificate it chose must not be made global.
const tlsUnused = (e: RepoTlsUnused, url: string) =>
	new GitActionError(
		`Git does not trust the certificate of ${urlHost(url) ?? "the host"}. This repository's own ${e.setting} is not used with a saved token. If you set it yourself, move it to your global Git config, then retry.`,
	);

/** Runs `use` with the env that signs in to `url`; `tokenInEnv` says a program git starts could read the token. */
async function transport<T>(
	cwd: string,
	url: string,
	credential: GitCredential,
	use: (env: Record<string, string>, tokenInEnv: boolean) => Promise<T>,
): Promise<T> {
	const destinations = (
		await localGit(cwd, ["-c", "remote.pl-review.url=" + url, "remote", "-v"])
	)
		.split(/\r?\n/)
		.filter((line) => line.startsWith("pl-review\t"));
	if (
		destinations.length !== 2 ||
		!destinations.includes("pl-review\t" + url + " (fetch)") ||
		!destinations.includes("pl-review\t" + url + " (push)") ||
		(credential.effectiveUrl &&
			credential.effectiveUrl !== url &&
			credential.effectiveUrl !== "https://" + urlHost(url) + "/")
	)
		throw new GitActionError(
			"Git rewrites the destination. Check the repository URL before pushing.",
		);
	const input = credential.envInput(url);
	if (input.source !== "connection")
		return use(await remoteGitEnv(input, cwd), false);
	return withStandInRepo(cwd, url, await remoteGitEnv(input), (standIn) =>
		use(standIn, true),
	);
}
// Pushing to a checked URL bypasses Git's usual update of origin's tracking ref.
async function rememberTip(
	cwd: string,
	url: string,
	branch: string,
	sha: string,
	target = branch,
	strict = false,
) {
	setRemoteHead(cwd, {
		branch: target,
		remote: "origin",
		exists: true,
		sha,
		forcePushed: false,
		source: "ls-remote",
		at: clock.now(),
	});
	if ((await localGit(cwd, ["remote", "get-url", "origin"])).trim() !== url) {
		if (strict) throw new GitActionError("Check the origin URL.");
		return;
	}
	const ref = "refs/remotes/origin/" + target;
	await localGit(cwd, ["update-ref", ref, sha]);
	const upstream = (
		await localGit(cwd, [
			"for-each-ref",
			"--format=%(upstream)",
			"refs/heads/" + branch,
		])
	).trim();
	if (upstream) {
		if (strict && upstream !== ref)
			throw new GitActionError("The upstream changed.");
		return;
	}
	// A single-branch clone needs a fetch mapping for the newly pushed branch
	// before Git will accept its tracking ref as an upstream.
	const fetch = (
		await localGit(cwd, ["config", "--get-all", "remote.origin.fetch"])
	).trim();
	const mappings = fetch.split(/\r?\n/);
	if (
		mappings.every((line) =>
			/^\+?refs\/heads\/([^*]+):refs\/remotes\/origin\/\1$/.test(line),
		) &&
		!mappings.some((line) => line.endsWith(":" + ref))
	)
		await localGit(cwd, ["remote", "set-branches", "--add", "origin", target]);
	await localGit(cwd, ["branch", "--set-upstream-to=" + ref, branch]);
}
export async function pushHead(
	cwd: string,
	url: string,
	branch: string,
	sha: string,
	credential: GitCredential,
	signal?: AbortSignal,
	restore = false,
	upstream?: string,
) {
	let target = branch;
	if (restore) {
		const tracked = (
			await localGit(cwd, [
				"for-each-ref",
				"--format=%(upstream)",
				"refs/heads/" + branch,
			])
		).trim();
		const expected = tracked || "refs/remotes/origin/" + branch;
		if (
			!expected.startsWith("refs/remotes/origin/") ||
			(upstream && expected !== "refs/remotes/" + upstream) ||
			(await localGit(cwd, ["remote", "get-url", "origin"])).trim() !== url
		)
			throw new GitActionError(
				"The upstream changed. Refresh the thread before restoring.",
			);
		target = expected.slice("refs/remotes/origin/".length);
		await localGit(cwd, ["check-ref-format", "refs/heads/" + target]);
	}
	const ref = "refs/heads/" + target;
	try {
		await transport(cwd, url, credential, async (env, tokenInEnv) => {
			const remote = await spawnGit(["ls-remote", "--refs", "--", url, ref], {
				cwd,
				env,
				timeoutMs: 30000,
			});
			signal?.throwIfAborted();
			const remoteSha = remote.stdout
				.split(/\r?\n/)
				.find((line) => line.endsWith("\t" + ref))
				?.split("\t")[0];
			if (remoteSha === sha) return;
			if (restore && remote.stdout.trim())
				throw new GitActionError(
					"The branch already exists. Compare it before pushing.",
				);
			// git would hand the hook its own env, so with a token in it the hook runs first, apart.
			if (tokenInEnv)
				await runPrePush(cwd, url, { sha, ref, remoteSha }, signal);
			await spawnGit(
				[
					"push",
					...(tokenInEnv ? ["--no-verify"] : []),
					"--no-follow-tags",
					...(restore ? ["--force-with-lease=" + ref + ":"] : []),
					"--recurse-submodules=no",
					"--",
					url,
					sha + ":" + ref,
				],
				{ cwd, env, timeoutMs: GIT_TIMEOUT_MS },
			);
		});
		try {
			await rememberTip(cwd, url, branch, sha, target, restore);
		} catch {
			if (restore)
				throw new GitActionError(
					"The remote branch exists, but local tracking failed. Retry Restore to finish tracking it.",
				);
		}
		return target;
	} catch (e) {
		if (e instanceof GitActionError) throw e;
		if (e instanceof PrePushRefused)
			throw new GitActionError(
				"The repository's pre-push hook stopped the push. Fix what it reports, then retry.",
			);
		if (e instanceof RepoTlsUnused) throw tlsUnused(e, url);
		if (e instanceof GitSpawnError && gitAccessDenied(e.stderr))
			throw new WriteDenied();
		throw new GitActionError(
			"Git could not push. Check the remote branch and your Git access, then retry.",
		);
	}
}

const bbBranch = z.object({ name: z.string() });
const bbRequest = z.object({
	state: z.string(),
	draft: z.boolean(),
	source: z.object({
		branch: bbBranch,
		repository: z.object({ full_name: z.string() }).nullish(),
	}),
	links: z.object({ html: z.object({ href: z.string() }) }).optional(),
});
const requestShape = z.object({
	html_url: z.string().optional(),
	web_url: z.string().optional(),
	number: z.number().optional(),
	iid: z.number().optional(),
	draft: z.boolean().optional(),
	source_project_id: z.number().optional(),
	target_project_id: z.number().optional(),
});

/** Set when the answer is a rate limit, so its 403 is not read as missing access. */
function limitError(r: Response, said: string): GitActionError | undefined {
	if (!rateLimited(r, said)) return undefined;
	const at = rateLimitRetryAt(r);
	const wait = at ? Math.max(1, Math.ceil((at - clock.now()) / 1000)) : 60;
	return new GitActionError(
		"Host rate limit reached. Retry in " + wait + " seconds.",
	);
}

function hostApi(url: string, credential: GitCredential, signal?: AbortSignal) {
	const host = urlHost(url);
	const facts = host && codeHostNamed(host)?.facts;
	if (!facts) throw new GitActionError("Choose a supported Git repository.");
	const api = facts.api.cloud;
	const github = facts.cli === "gh";
	const bitbucket = facts.cli === "twg";
	const hostName = bitbucket ? "Bitbucket" : github ? "GitHub" : "GitLab";
	const path = repoPath(url);
	const root =
		facts.api.cloud +
		(bitbucket
			? "/repositories/" + path.split("/").map(encodeURIComponent).join("/")
			: github
				? "/repos/" + path.split("/").map(encodeURIComponent).join("/")
				: "/projects/" + encodeURIComponent(path));
	const endpoint = bitbucket
		? "/pullrequests"
		: github
			? "/pulls"
			: "/merge_requests";
	const auth = credential.apiAuthorization(root);
	if (!auth && !(bitbucket && credential.twg)) throw new WriteDenied();
	async function request(
		route: string,
		body?: unknown,
		method = "POST",
		graphql = false,
		timeout = 20000,
	): Promise<unknown> {
		signal?.throwIfAborted();
		const r = await fetch((graphql ? api : root) + route, {
			method: body ? method : "GET",
			headers: {
				Authorization: auth ?? "",
				"Content-Type": "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
			signal: signal
				? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
				: AbortSignal.timeout(timeout),
		});
		if (r.ok) return r.json();
		if (r.status >= 500 || r.status === 408) {
			await r.body?.cancel();
			throw new Error(hostName + " did not confirm the operation.");
		}
		const reason = (await r.json().catch(() => null)) as {
			message?: unknown;
			errors?: unknown;
			error?: unknown;
		} | null;
		const limited = limitError(r, JSON.stringify(reason) ?? "");
		if (limited) throw limited;
		if ([401, 403].includes(r.status)) throw new WriteDenied();
		if (r.status === 404)
			throw new GitActionError(
				"Repository missing, renamed or inaccessible. Check its URL and account.",
			);
		const detail = reason?.errors ?? reason?.message ?? reason?.error;
		const why =
			typeof detail === "string"
				? detail
				: detail
					? JSON.stringify(detail)
					: "";
		throw new GitActionError(
			why
				? hostName + " declined the request: " + why.slice(0, 500)
				: "The host declined the request. Check the base and head branches, then retry.",
		);
	}
	return { bitbucket, github, path, endpoint, request, hostName };
}

export async function markReady(
	url: string,
	head: string,
	number: number,
	credential: GitCredential,
) {
	const { bitbucket, github, endpoint, request, path } = hostApi(
		url,
		credential,
	);
	const route = endpoint + "/" + number;
	const current =
		bitbucket && credential.twg
			? await credential.twg(["prs", "get", String(number), "--repo", path])
			: await request(route);
	const stale = new GitActionError(
		"Check that the request is open and belongs to this branch.",
	);
	if (bitbucket) {
		if (current === null) throw new WriteDenied();
		const pr = bbRequest.parse(current);
		if (
			pr.source.repository?.full_name.toLowerCase() !== path.toLowerCase() ||
			pr.source.branch.name !== head ||
			pr.state !== "OPEN"
		)
			throw stale;
		if (!pr.draft) return;
		const updated = credential.twg
			? await credential.twg([
					"prs",
					"update",
					"--repo",
					path,
					"--pull-request",
					String(number),
					"--ready",
				])
			: await request(route, { draft: false }, "PUT");
		if (!z.object({ draft: z.literal(false) }).safeParse(updated).success)
			throw new GitActionError(
				"Bitbucket did not confirm the request is ready. Refresh and check its draft status.",
			);
		return;
	}
	if (github) {
		const pr = z
			.object({
				node_id: z.string(),
				state: z.string(),
				draft: z.boolean(),
				head: z.object({
					ref: z.string(),
					repo: z.object({ full_name: z.string() }).nullish(),
				}),
			})
			.parse(current);
		if (
			pr.head.repo?.full_name.toLowerCase() !== path.toLowerCase() ||
			pr.head.ref !== head ||
			pr.state !== "open"
		)
			throw stale;
		if (!pr.draft) return;
		const result = await request(
			"/graphql",
			{
				query:
					"mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}",
				variables: { id: pr.node_id },
			},
			"POST",
			true,
		);
		if (
			!z
				.object({
					data: z.object({
						markPullRequestReadyForReview: z.object({
							pullRequest: z.object({ isDraft: z.literal(false) }),
						}),
					}),
				})
				.safeParse(result).success
		)
			throw new WriteDenied();
	} else {
		const mr = z
			.object({
				state: z.string(),
				source_branch: z.string(),
				source_project_id: z.number().nullish(),
				target_project_id: z.number().nullish(),
				title: z.string(),
				draft: z.boolean(),
			})
			.parse(current);
		if (
			!mr.source_project_id ||
			mr.source_project_id !== mr.target_project_id ||
			mr.source_branch !== head ||
			mr.state !== "opened"
		)
			throw stale;
		if (!mr.draft) return;
		const title = mr.title.replace(
			/^(?:draft:|\[draft\]|\(draft\)|wip:|\[wip\]|\(wip\))\s*/i,
			"",
		);
		if (!title || title === mr.title)
			throw new GitActionError("Edit the draft title on GitLab first.");
		const updated = await request(route, { title }, "PUT");
		if (!z.object({ draft: z.literal(false) }).safeParse(updated).success)
			throw new GitActionError("GitLab still shows a draft. Check its title.");
	}
}

export async function fetchBranch(
	cwd: string,
	url: string,
	branch: string,
	credential: GitCredential,
) {
	await localGit(cwd, ["check-ref-format", "refs/heads/" + branch]);
	const ref = "refs/heads/" + branch;
	try {
		return await transport(cwd, url, credential, async (env) => {
			const run = (args: string[]) =>
				spawnGit(args, { cwd, env, timeoutMs: GIT_TIMEOUT_MS });
			const { stdout } = await run(["ls-remote", "--refs", "--", url, ref]);
			const sha = stdout
				.split(/\r?\n/)
				.find((line) => line.endsWith("\t" + ref))
				?.split("\t")[0];
			if (!sha || !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))
				throw new GitActionError(
					"No remote branch named " + branch + ". Refresh the branch list.",
				);
			await run([
				"fetch",
				"--no-write-fetch-head",
				"--no-tags",
				"--no-recurse-submodules",
				"--",
				url,
				sha,
			]);
			return sha;
		});
	} catch (e) {
		if (e instanceof GitActionError) throw e;
		if (e instanceof RepoTlsUnused) throw tlsUnused(e, url);
		if (e instanceof GitSpawnError && gitAccessDenied(e.stderr))
			throw new WriteDenied();
		throw new GitActionError(
			"Could not fetch " + branch + ". Check Git access and retry.",
		);
	}
}

export async function openRequest(
	url: string,
	input: CreatePr,
	credential: GitCredential,
	signal?: AbortSignal,
) {
	const { bitbucket, github, path, endpoint, request, hostName } = hostApi(
		url,
		credential,
		signal,
	);
	const { title, body, draft, labels, head, base } = input;
	const query = bitbucket
		? new URLSearchParams({
				q:
					'state="OPEN" AND source.branch.name=' +
					JSON.stringify(head) +
					" AND destination.branch.name=" +
					JSON.stringify(base),
			})
		: github
			? new URLSearchParams({
					state: "open",
					head: path.split("/")[0] + ":" + head,
					base,
				})
			: new URLSearchParams({
					state: "opened",
					source_branch: head,
					target_branch: base,
				});
	// A lost create response or a failed link must resume with the existing request.
	const lookup = async (timeout?: number) => {
		if (bitbucket) {
			const rows = credential.twg
				? await credential.twg(
						[
							"prs",
							"query",
							"--repo",
							path,
							"--state",
							"OPEN",
							"--source=" + head,
							"--dest=" + base,
						],
						signal,
					)
				: z
						.object({ values: z.array(z.unknown()) })
						.parse(
							await request(
								endpoint + "?" + query,
								undefined,
								"GET",
								false,
								timeout,
							),
						).values;
			if (rows === null) throw new WriteDenied();
			const found = z
				.array(
					bbRequest.pick({ draft: true, links: true }).extend({
						state: z.string().optional(),
						destination: z.object({ branch: bbBranch }).optional(),
						source: z.object({
							branch: bbBranch.optional(),
							repository: z.object({ full_name: z.string() }).nullish(),
						}),
					}),
				)
				.parse(rows)
				.find(
					(p) =>
						p.source.repository?.full_name.toLowerCase() ===
							path.toLowerCase() &&
						(!credential.twg ||
							(p.state === "OPEN" &&
								p.source.branch?.name === head &&
								p.destination?.branch.name === base)),
				);
			return found
				? requestShape.parse({
						html_url: found.links?.html.href,
						draft: found.draft,
					})
				: undefined;
		}
		return z
			.array(requestShape)
			.parse(
				await request(endpoint + "?" + query, undefined, "GET", false, timeout),
			)
			.find((r) => github || r.source_project_id === r.target_project_id);
	};
	const existing = await lookup();
	const create = async () => {
		if (bitbucket) {
			const created = credential.twg
				? await credential.twg(
						[
							"prs",
							"create",
							"--repo",
							path,
							"--source=" + head,
							"--dest=" + base,
							"--title=" + title,
							"--description=" + body,
							...(draft ? ["--draft"] : []),
						],
						signal,
					)
				: await request(endpoint, {
						title,
						description: body,
						draft,
						source: { branch: { name: head } },
						destination: { branch: { name: base } },
					});
			return requestShape.parse({
				html_url: bbRequest.pick({ links: true }).parse(created).links?.html
					.href,
			});
		}
		return requestShape.parse(
			await request(
				endpoint,
				github
					? { title, body, head, base, draft }
					: {
							title:
								draft && !/^Draft:/i.test(title) ? "Draft: " + title : title,
							description: body,
							source_branch: head,
							target_branch: base,
							labels: labels.join(","),
						},
			),
		);
	};
	const recover = async (error: unknown) => {
		if (error instanceof GitActionError || error instanceof WriteDenied)
			throw error;
		for (const delay of [500, 1000, 2000]) {
			signal?.throwIfAborted();
			await clock.sleep(delay);
			const found = await lookup(2000).catch(() => undefined);
			if (found) return found;
		}
		const kind = github || bitbucket ? "pull request" : "merge request";
		throw new CreateUnconfirmed(
			hostName +
				" failed to confirm the " +
				kind +
				". It may still appear on " +
				hostName +
				". Retrying is safe: it looks for an existing request first.",
		);
	};
	// Nothing matched before the create, so one found after a lost answer is that create's.
	const pr = existing ?? (await create().catch(recover));
	const link = github || bitbucket ? pr.html_url : pr.web_url;
	if (!link)
		throw new GitActionError(
			"Could not read the request URL. Retry to find it.",
		);
	return {
		link,
		created: !existing,
		notice: existing
			? " Existing request linked. Its title, body and " +
				(existing.draft ? "draft" : "review") +
				" status were kept."
			: "",
		applyLabels: async () => {
			if (!bitbucket && !github && existing && labels.length)
				await request(
					endpoint + "/" + pr.iid,
					{ add_labels: labels.join(",") },
					"PUT",
				);
			if (github && labels.length)
				await request("/issues/" + pr.number + "/labels", { labels });
		},
	};
}

export async function publishRepository(
	host: string,
	account: string,
	name: string,
	privateRepo: boolean,
	credential: GitCredential,
) {
	const github = host === "github.com";
	const base = codeHostNamed(host)?.facts.api.cloud;
	if (!base) throw new GitActionError("Choose a supported Git host.");
	const auth = credential.apiAuthorization(base);
	if (!auth) throw new WriteDenied();
	const response = await fetch(base + (github ? "/user/repos" : "/projects"), {
		method: "POST",
		headers: { Authorization: auth, "Content-Type": "application/json" },
		body: JSON.stringify(
			github
				? { name, private: privateRepo }
				: { name, path: name, visibility: privateRepo ? "private" : "public" },
		),
		redirect: "error",
		signal: AbortSignal.timeout(20000),
	});
	if (!response.ok) {
		const limited = limitError(response, await response.text().catch(() => ""));
		if (limited) throw limited;
		if (github && response.status === 403)
			throw new GitActionError(
				"GitHub requires Administration (write) to create repositories. Update the token in Git hosts.",
			);
		if ([401, 403].includes(response.status)) throw new WriteDenied();
		throw new GitActionError(
			"Could not create the repository. Check the name and your account before retrying.",
		);
	}
	const project = z
		.object({
			clone_url: z.string().optional(),
			http_url_to_repo: z.string().optional(),
		})
		.parse(await response.json());
	const url = project.clone_url ?? project.http_url_to_repo;
	if (
		!url ||
		urlHost(url) !== host ||
		repoPath(url).toLowerCase() !== (account + "/" + name).toLowerCase()
	)
		throw new GitActionError(
			"Repository created. Verify the new remote before pushing.",
		);
	return url;
}

export async function mergeGithub(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	input: PrFinishInput,
) {
	const response = await req("PUT", `repos/${repo}/pulls/${number}/merge`, {
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			sha: input.headSha,
			merge_method: input.method,
		}),
	});
	if (!response.ok) throw await writeRefusal(response);
	if (obj(await response.json()).merged !== true)
		throw new HostWriteError(
			"rejected",
			"The host did not merge the pull request.",
		);
	return;
}

export async function finishGitlab(
	req: AuthenticatedRequestFn,
	repo: string,
	number: number,
	input: PrFinishInput,
) {
	const cancel = input.action === "disable";
	const path = `projects/${encodeURIComponent(repo)}/merge_requests/${number}/${cancel ? "cancel_merge_when_pipeline_succeeds" : "merge"}`;
	const response = await req(cancel ? "POST" : "PUT", path, {
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(
			cancel
				? {}
				: {
						sha: input.headSha,
						auto_merge: input.action === "enable",
						squash: false,
					},
		),
	});
	if (!response.ok) throw await writeRefusal(response);
	const mr = obj(await response.json());
	if (
		input.action === "merge"
			? mr.state !== "merged"
			: mr.merge_when_pipeline_succeeds !== !cancel
	)
		throw new HostWriteError(
			"unreachable",
			"Check the merge request on the host.",
		);
}
