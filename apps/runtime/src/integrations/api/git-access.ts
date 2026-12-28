// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { personEnv } from "@prismalens/agent-host";
import { codeHostNamed } from "@prismalens/wire/config/code-hosts";
import type { GitAccess } from "@prismalens/wire/schemas";
import { z } from "zod";
import {
	type GitCredential,
	isSshUrl,
	repoPath,
	urlHost,
} from "../../agents/harness/git-credential.js";
import { gitEnv } from "../../agents/harness/git-env.js";
import {
	gitAccessDenied,
	gitRepositoryMissing,
} from "../../agents/harness/git-failure.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GitSpawnError,
	outsideRepository,
	remoteGitEnv,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import { findOnPath } from "../../projects/run-workspaces/editors.js";

export interface CheckedAccess {
	credential: GitCredential;
	access: GitAccess;
}

export function supported(url: string) {
	const host = urlHost(url);
	return host && (isSshUrl(url) || /^https:\/\//i.test(url))
		? codeHostNamed(host)?.facts.cli
		: undefined;
}

export async function originOf(dir: string) {
	const { stdout } = await spawnGit(
		["-C", dir, "remote", "get-url", "origin"],
		{
			...outsideRepository(gitEnv({ source: "machine", coreSshCommand: null })),
			timeoutMs: GIT_PROBE_TIMEOUT_MS,
		},
	);
	return stdout.trim();
}

export async function cliPath(cli: "gh" | "glab" | "twg") {
	const path = await findOnPath(cli, {
		platform: process.platform,
		PATH: process.env.PATH,
		PATHEXT: ".exe",
	});
	return path && isAbsolute(path) ? path : undefined;
}

export async function runTwg(
	path: string,
	args: string[],
	signal?: AbortSignal,
): Promise<unknown> {
	const doctor = args.length === 0;
	const env = { ...personEnv(), NO_COLOR: "1" };
	for (const name of Object.keys(env))
		if (name.toUpperCase() === "TWG_BBC_TOKEN")
			Reflect.deleteProperty(env, name);
	try {
		const { stdout } = await promisify(execFile)(
			path,
			doctor ? ["doctor", "-o", "json"] : ["bb", ...args, "-o", "json"],
			{
				...outsideRepository(env),
				windowsHide: true,
				timeout: 20000,
				maxBuffer: 4 * 1024 * 1024,
				signal,
			},
		);
		return JSON.parse(stdout);
	} catch (e) {
		// doctor can exit 1 for other Atlassian products despite a verified Bitbucket account.
		if (
			doctor &&
			e instanceof Error &&
			"code" in e &&
			e.code === 1 &&
			"stdout" in e &&
			typeof e.stdout === "string" &&
			e.stdout
		)
			return JSON.parse(e.stdout);
		if (e instanceof Error && "code" in e && (e.code === 77 || e.code === 1))
			return null;
		throw new Error(
			"Could not check Bitbucket with twg. Save a token in Git hosts.",
		);
	}
}
export async function cliToken(path: string, cli: "gh" | "glab", host: string) {
	const env = {
		...personEnv(),
		GH_PROMPT_DISABLED: "1",
		GLAB_PROMPT_DISABLED: "1",
		GIT_TERMINAL_PROMPT: "0",
		NO_COLOR: "1",
	};
	for (const key of Object.keys(env))
		if (/^(?:GH|GITHUB|GLAB|GITLAB|CI)_(?:.*TOKEN|HOST)$/i.test(key))
			Reflect.deleteProperty(env, key);
	const args =
		cli === "gh"
			? ["auth", "token", "--hostname", host]
			: ["config", "get", "token", "--host", host];
	try {
		const { stdout } = await promisify(execFile)(path, args, {
			...outsideRepository(env),
			windowsHide: true,
			timeout: GIT_PROBE_TIMEOUT_MS,
			maxBuffer: 16384,
		});
		return stdout.trim() || undefined;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === 1)
			return undefined;
		throw new Error("Could not check the CLI.");
	}
}

const identity = z.object({
	login: z.string().optional(),
	username: z.string().optional(),
	nickname: z.string().optional(),
});
const membership = z.object({ access_level: z.number() }).nullish();
const project = z.object({
	archived: z.boolean().optional(),
	merge_requests_enabled: z.boolean().optional(),
	permissions: z
		.object({
			push: z.boolean().optional(),
			project_access: membership,
			group_access: membership,
		})
		.nullish(),
});

export class GitHostRateLimit extends Error {}

async function read(
	url: string,
	credential: GitCredential,
	signal: AbortSignal,
) {
	const authorization = credential.apiAuthorization(url);
	if (!authorization) throw new Error("Host mismatch");
	const response = await fetch(url, {
		signal,
		headers: { Authorization: authorization },
		redirect: "manual",
	});
	if (response.ok) return response.json() as Promise<unknown>;
	await response.body?.cancel();
	if (
		response.status === 429 ||
		(response.status === 403 &&
			(response.headers.has("retry-after") ||
				response.headers.get("x-ratelimit-remaining") === "0"))
	)
		throw new GitHostRateLimit("Git host rate limit reached. Try again later.");
	if ([301, 302, 307, 308, 401, 403, 404].includes(response.status))
		return null;
	throw new Error("Could not check access.");
}

export async function verify(
	host: string,
	url: string | undefined,
	credential: GitCredential,
	via: string,
): Promise<GitAccess | null> {
	const facts = codeHostNamed(host)?.facts;
	if (!facts?.cli) return null;
	const base = facts.api.cloud;
	const signal = AbortSignal.timeout(GIT_PROBE_TIMEOUT_MS);
	if (facts.cli === "twg" && credential.twg) {
		if (!url) {
			const check = z
				.object({
					data: z.object({
						bitbucket: z.object({
							ok: z.literal(true),
							username: z.string().min(1),
						}),
					}),
				})
				.safeParse(await credential.twg([]));
			return check.success
				? {
						host,
						state: "ready",
						via,
						account: check.data.data.bitbucket.username,
						fix: "Save a token to browse workspaces, or add a repository by URL.",
					}
				: null;
		}
		const repo = repoPath(url);
		const result = await credential.twg(
			["repo", "get", "--repo", repo],
			signal,
		);
		if (
			!result ||
			z
				.object({ full_name: z.string() })
				.parse(result)
				.full_name.toLowerCase() !== repo.toLowerCase()
		)
			return null;
		return {
			host,
			state: "ready",
			via,
			canRead: true,
			fix: "Pull requests via twg. Git uses your own SSH key or Git sign-in.",
		};
	}
	const user = await read(base + "/user", credential, signal);
	if (!user && facts.cli === "twg" && url) {
		const repo = await read(
			base + "/repositories/" + repoPath(url),
			credential,
			signal,
		);
		return repo ? { host, state: "ready", via, canRead: true } : null;
	}
	if (!user) return null;
	const parsed = identity.parse(user);
	const account =
		facts.cli === "gh"
			? parsed.login
			: facts.cli === "twg"
				? (parsed.nickname ?? parsed.username)
				: parsed.username;
	if (!account) throw new Error("Missing account");
	const access: GitAccess = { host, state: "ready", account, via };
	if (!url) return access;
	const path = repoPath(url);
	if (!path.includes("/")) throw new Error("Invalid repository");
	const endpoint =
		facts.cli === "twg"
			? "/repositories/" + path
			: facts.cli === "gh"
				? "/repos/" + path
				: "/projects/" + encodeURIComponent(path);
	const result = await read(base + endpoint, credential, signal);
	if (!result)
		return {
			...access,
			state: "denied",
			canRead: false,
			fix: `Repository not found, or ${account} can't see it. Check the URL or request access.`,
		};
	const {
		archived,
		permissions: p,
		merge_requests_enabled,
	} = project.parse(result);
	const canPush =
		!archived &&
		(facts.cli === "gh"
			? p?.push
			: p
				? Math.max(
						p.project_access?.access_level ?? 0,
						p.group_access?.access_level ?? 0,
					) >= 30
				: undefined);
	const canOpenPr = merge_requests_enabled === false ? false : canPush;
	return {
		...access,
		state: canPush === false ? "read-only" : "ready",
		canPush,
		canOpenPr,
		fix:
			canPush === false
				? `${account} can read this repository but can't push. Ask for write access.`
				: canOpenPr === false
					? "Enable merge requests for this project."
					: undefined,
	};
}

export async function gitReach(
	url: string,
	credential: GitCredential,
	/** The user's checkout: without a saved token, its own SSH command then runs from it, as in a push. */
	folder?: string,
): Promise<boolean | undefined> {
	try {
		const input = credential.envInput(url);
		await spawnGit(["ls-remote", "--", url, "HEAD"], {
			...(folder && input.source !== "connection"
				? { cwd: folder, env: await remoteGitEnv(input, folder) }
				: outsideRepository(await remoteGitEnv(input))),
			timeoutMs: GIT_PROBE_TIMEOUT_MS,
		});
		return true;
	} catch (error) {
		if (
			error instanceof GitSpawnError &&
			!error.timedOut &&
			(gitAccessDenied(error.stderr) || gitRepositoryMissing(error.stderr))
		)
			return false;
		return undefined;
	}
}
