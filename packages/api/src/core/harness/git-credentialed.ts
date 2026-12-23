// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	appendFile,
	copyFile,
	mkdir,
	mkdtemp,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { homeTree } from "@prismalens/config";
import { rm } from "@prismalens/config/held-files";
import { gitEnv, type TokenEnv } from "./git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GIT_TIMEOUT_MS,
	GitSpawnError,
	remoteGitEnv,
	spawnGit,
} from "./git-spawn.js";

/** The part of a repo's config a network call needs: data only, never a program to run. */
const CARRIED =
	"^(http\\..*|extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$";

/** `http.*` keys a repo's own config may set on a token call: none can move the token or write a file. */
const REPO_HTTP = new Set([
	"extraheader",
	"keepalivecount",
	"keepaliveidle",
	"keepaliveinterval",
	"lowspeedlimit",
	"lowspeedtime",
	"maxrequests",
	"maxretries",
	"maxretrytime",
	"minsessions",
	"noepsv",
	"postbuffer",
	"retryafter",
	"sslcert",
	"sslkey",
	"useragent",
	"version",
]);

/** Where the connection goes: harmless from a repo only while TLS proves who answers. */
const REPO_ROUTE = new Set([
	"curloptresolve",
	"proxy",
	"proxyauthmethod",
	"proxysslcainfo",
	"proxysslcert",
	"proxysslkey",
]);

/** How git and its TLS backends say the host's certificate is not trusted. */
const CERTIFICATE_REFUSED =
	/^fatal: unable to access '[^'\n]*': .*(?:certificate|CERT_|SEC_E_|CRYPT_E_)/im;

/** The host's certificate was refused, and the repo's own `setting`, left out of token calls, may be why. */
export class RepoTlsUnused extends GitSpawnError {
	constructor(
		cause: GitSpawnError,
		readonly setting: string,
	) {
		super(cause.message, cause.exitCode, cause.stderr, cause.timedOut);
	}
}

const quoted = (value: string) =>
	`"${value.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"`;

function section(key: string, value: string | undefined): string {
	const first = key.indexOf(".");
	const last = key.lastIndexOf(".");
	const sub = first === last ? "" : ` ${quoted(key.slice(first + 1, last))}`;
	const name = key.slice(last + 1);
	return `[${key.slice(0, first)}${sub}]\n\t${name}${value === undefined ? "" : ` = ${quoted(value)}`}\n`;
}

/**
 * `git config --null --show-scope` entries as config text for the stand-in. An agent can write the
 * repo's own config, so its keys pass by name; `route` holds those that need TLS checked.
 */
function carriedConfig(
	entries: string,
	url: string,
	personal: boolean,
): { text: string; route: string; unusedTls?: string } {
	const fields = entries.split("\0");
	let text = "";
	let route = "";
	let unusedTls: string | undefined;
	let filter: string | undefined;
	let promisor = false;
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const scope = fields[i];
		const entry = fields[i + 1] ?? "";
		const cut = entry.indexOf("\n");
		const key = cut < 0 ? entry : entry.slice(0, cut);
		const value = cut < 0 ? undefined : entry.slice(cut + 1);
		if (key.startsWith("http.")) {
			const name = key.slice(key.lastIndexOf(".") + 1);
			if (scope === "local" || scope === "worktree") {
				if (!personal) continue;
				if (REPO_HTTP.has(name)) text += section(key, value);
				else if (REPO_ROUTE.has(name)) route += section(key, value);
				else if (/^(?:ssl|schannel)/.test(name)) unusedTls ??= key;
			}
			// The user's own config is read again by git, and a header listed twice is sent twice.
			else if (name !== "extraheader") text += section(key, value);
		} else if (key.endsWith(".partialclonefilter")) filter = value;
		else promisor = true;
	}
	if (promisor)
		text += `[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\tpromisor = true\n\turl = ${quoted(url)}\n${filter ? `\tpartialCloneFilter = ${quoted(filter)}\n` : ""}`;
	return { text, route, unusedTls };
}

/** Whether git, as the user set it up, checks who answers at `url`. */
async function checksTls(url: string, env: Record<string, string>) {
	if (!url.startsWith("https:") || env.GIT_SSL_NO_VERIFY !== undefined)
		return false;
	const { stdout } = await spawnGit(
		["config", "--type=bool", "--get-urlmatch", "http.sslVerify", url],
		{ cwd: env.GIT_DIR, env, timeoutMs: GIT_PROBE_TIMEOUT_MS },
	).catch((e: unknown) => {
		if (e instanceof GitSpawnError && e.exitCode === 1)
			return { stdout: "true" };
		throw e;
	});
	return stdout.trim() === "true";
}

/**
 * Runs `use` with a bare stand-in for the repo at `cwd` as GIT_DIR, sharing its objects and refs.
 * git hands its env, token included, to every program a repo's config or hooks name, and an agent
 * can write both; the stand-in names none. `personal`: a person may have set the repo's own config.
 */
export async function withStandInRepo<T>(
	cwd: string,
	url: string,
	tokenEnv: TokenEnv,
	use: (env: Record<string, string>) => Promise<T>,
	personal = true,
): Promise<T> {
	const read = async (args: string[]) =>
		(
			await spawnGit(args, {
				cwd,
				env: gitEnv({ source: "machine" }),
				timeoutMs: GIT_TIMEOUT_MS,
			})
		).stdout;
	const [paths, refs, config] = await Promise.all([
		read([
			"rev-parse",
			"--path-format=absolute",
			"--show-object-format",
			"--git-path",
			"objects",
			"--git-path",
			"shallow",
		]),
		read(["for-each-ref", "--format=%(objectname) %(refname)"]),
		read(["config", "--null", "--show-scope", "--get-regexp", CARRIED]).catch(
			(e: unknown) => {
				if (e instanceof GitSpawnError && e.exitCode === 1) return "";
				throw e;
			},
		),
	]);
	const [format = "sha1", objects = "", shallow = ""] = paths.split(/\r?\n/);
	const dir = await mkdtemp(join(homeTree.tmp(), "pl-git-"));
	try {
		await mkdir(join(dir, "objects", "info"), { recursive: true });
		// For a git that reads the stand-in as a remote, without this call's GIT_OBJECT_DIRECTORY.
		await writeFile(join(dir, "objects", "info", "alternates"), `${objects}\n`);
		await mkdir(join(dir, "refs"));
		await writeFile(join(dir, "HEAD"), "ref: refs/heads/main\n");
		await writeFile(join(dir, "packed-refs"), refs);
		await copyFile(shallow, join(dir, "shallow")).catch((e: unknown) => {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		});
		const carried = carriedConfig(config, url, personal);
		const standIn = {
			...(tokenEnv as unknown as Record<string, string>),
			GIT_DIR: dir,
			GIT_OBJECT_DIRECTORY: objects,
		};
		// gc must stay off: these refs miss reflogs and worktree HEADs, so it would prune live objects.
		await writeFile(
			join(dir, "config"),
			`${carried.text}[core]\n\trepositoryFormatVersion = 1\n\tbare = true\n\thooksPath = /dev/null\n[extensions]\n\tobjectFormat = ${format}\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n`,
		);
		if (carried.route && (await checksTls(url, standIn)))
			await appendFile(join(dir, "config"), carried.route);
		try {
			return await use(standIn);
		} catch (e) {
			if (
				carried.unusedTls &&
				e instanceof GitSpawnError &&
				CERTIFICATE_REFUSED.test(e.stderr)
			)
				throw new RepoTlsUnused(e, carried.unusedTls);
			throw e;
		}
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

const TRACKING = "refs/remotes/origin/*";
const TAGS = "+refs/tags/*:refs/tags/*";

/**
 * `git fetch --prune origin` for a mirror, with the token kept from it: runs share the mirror's
 * config, so an agent can write it. The stand-in fetches; the mirror then takes its refs, tokenless.
 */
export async function fetchMirror(
	mirror: string,
	url: string,
	env: TokenEnv,
): Promise<void> {
	const fetch = (
		from: string,
		branches: string,
		gitEnvFor: Record<string, string>,
	) =>
		spawnGit(["fetch", "--prune", "--quiet", "--", from, branches, TAGS], {
			cwd: mirror,
			env: gitEnvFor,
			timeoutMs: GIT_TIMEOUT_MS,
		});
	const refresh = async (standIn: Record<string, string>) => {
		await fetch(url, `+refs/heads/*:${TRACKING}`, standIn);
		await fetch(
			standIn.GIT_DIR ?? "",
			`+${TRACKING}:${TRACKING}`,
			gitEnv({ source: "machine" }),
		);
	};
	await withStandInRepo(mirror, url, env, refresh, false);
}

/** The repo's pre-push hook refused the push. */
export class PrePushRefused extends Error {}

/** For a git that may lack `git hook run --to-stdin`; an alias runs under git's own sh on Windows too. */
const HOOK_ALIAS =
	'alias.pl-pre-push=!f() { h=$(git rev-parse --git-path hooks/pre-push); if [ -x "$h" ]; then "$h" "$@"; fi; }; f';

/** Runs the repo's own pre-push hook as `git push` would, with the machine's git and no token. */
export async function runPrePush(
	cwd: string,
	url: string,
	update: { sha: string; ref: string; remoteSha?: string },
	signal?: AbortSignal,
): Promise<void> {
	const { sha, ref, remoteSha = "0".repeat(sha.length) } = update;
	const line = `${sha} ${sha} ${ref} ${remoteSha}\n`;
	const env = await remoteGitEnv({ source: "machine" }, cwd);
	const dir = await mkdtemp(join(homeTree.tmp(), "pl-hook-"));
	const run = (args: string[], input?: string) =>
		spawnGit(args, { cwd, env, input, signal, timeoutMs: GIT_TIMEOUT_MS });
	try {
		const stdin = join(dir, "stdin");
		await writeFile(stdin, line);
		if (await supportsHookStdin(cwd, env))
			await run([
				"hook",
				"run",
				"--ignore-missing",
				`--to-stdin=${stdin}`,
				"pre-push",
				"--",
				url,
				url,
			]);
		else await run(["-c", HOOK_ALIAS, "pl-pre-push", url, url], line);
	} catch (e) {
		if (e instanceof GitSpawnError && e.exitCode !== null)
			throw new PrePushRefused();
		throw e;
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

async function supportsHookStdin(cwd: string, env: Record<string, string>) {
	const { stdout } = await spawnGit(["version"], {
		cwd,
		env,
		timeoutMs: GIT_PROBE_TIMEOUT_MS,
	});
	const [, major = "0", minor = "0"] = /(\d+)\.(\d+)/.exec(stdout) ?? [];
	return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 41);
}
