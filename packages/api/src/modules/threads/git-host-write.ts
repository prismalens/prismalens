// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { codeHostNamed } from "@prismalens/config/code-hosts";
import type { CreatePr } from "@prismalens/contracts";
import { z } from "zod";
import {
	type GitCredential,
	repoPath,
	urlHost,
} from "../../core/harness/git-credential.js";
import {
	GIT_TIMEOUT_MS,
	GitSpawnError,
	remoteGitEnv,
	spawnGit,
} from "../../core/harness/git-spawn.js";
import { localGit } from "./git-local.js";

export class WriteDenied extends Error {}
export class GitActionError extends Error {}

export async function pushHead(
	cwd: string,
	url: string,
	branch: string,
	sha: string,
	credential: GitCredential,
	signal?: AbortSignal,
) {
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
	const env = await remoteGitEnv(credential.envInput(url));
	const ref = "refs/heads/" + branch;
	try {
		const remote = await spawnGit(["ls-remote", "--refs", "--", url, ref], {
			cwd,
			env,
			timeoutMs: 30000,
		});
		signal?.throwIfAborted();
		if (!remote.stdout.split(/\r?\n/).includes(sha + "\t" + ref))
			await spawnGit(
				[
					"push",
					"--no-follow-tags",
					"--recurse-submodules=no",
					"--",
					url,
					sha + ":" + ref,
				],
				{ cwd, env, timeoutMs: GIT_TIMEOUT_MS },
			);
	} catch (e) {
		if (
			e instanceof GitSpawnError &&
			/403|401|permission .*denied|not allowed to push|write access|authentication failed/i.test(
				e.stderr,
			)
		)
			throw new WriteDenied();
		throw new GitActionError(
			"Git could not push. Check the remote branch and your Git access, then retry.",
		);
	}
}

const requestShape = z.object({
	html_url: z.string().optional(),
	web_url: z.string().optional(),
	number: z.number().optional(),
	iid: z.number().optional(),
	draft: z.boolean().optional(),
	source_project_id: z.number().optional(),
	target_project_id: z.number().optional(),
});

export async function openRequest(
	url: string,
	input: CreatePr,
	credential: GitCredential,
	signal?: AbortSignal,
) {
	const host = urlHost(url);
	const facts = host && codeHostNamed(host)?.facts;
	if (!facts) throw new GitActionError("Choose a GitHub or GitLab repository.");
	const github = facts.cli === "gh";
	const path = repoPath(url);
	const root =
		facts.api.cloud +
		(github
			? "/repos/" + path.split("/").map(encodeURIComponent).join("/")
			: "/projects/" + encodeURIComponent(path));
	const endpoint = github ? "/pulls" : "/merge_requests";
	const auth = credential.apiAuthorization(root);
	if (!auth) throw new WriteDenied();
	async function request(
		route: string,
		body?: unknown,
		method = "POST",
	): Promise<unknown> {
		signal?.throwIfAborted();
		const r = await fetch(root + route, {
			method: body ? method : "GET",
			headers: {
				Authorization: auth ?? "",
				"Content-Type": "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
			signal: AbortSignal.timeout(20000),
		});
		if (r.ok) return r.json();
		await r.body?.cancel();
		if (r.status === 429 || r.headers.get("x-ratelimit-remaining") === "0")
			throw new GitActionError(
				"Host rate limit reached. Retry in " +
					(r.headers.get("retry-after") ?? "60") +
					" seconds.",
			);
		if ([401, 403].includes(r.status)) throw new WriteDenied();
		if (r.status === 404)
			throw new GitActionError(
				"Repository missing, renamed or inaccessible. Check its URL and account.",
			);
		throw new GitActionError(
			"The host declined the request. Check the base and head branches, then retry.",
		);
	}
	const { title, body, draft, labels, head, base } = input;
	const query = github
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
	const existing = z
		.array(requestShape)
		.parse(await request(endpoint + "?" + query))
		.find((r) => github || r.source_project_id === r.target_project_id);
	const pr =
		existing ??
		requestShape.parse(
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
	const link = github ? pr.html_url : pr.web_url;
	if (!link)
		throw new GitActionError(
			"Could not read the request URL. Retry to find it.",
		);
	return {
		link,
		notice: existing
			? " Existing request linked. Its title, body and " +
				(existing.draft ? "draft" : "review") +
				" status were kept."
			: "",
		applyLabels: async () => {
			if (!github && existing && labels.length)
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
		await response.body?.cancel();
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
