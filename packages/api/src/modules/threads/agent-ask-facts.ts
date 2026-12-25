// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import path from "node:path";
import { codeHostNamed, memberOf } from "@prismalens/config/code-hosts";
import {
	type AskAction,
	type AskFacts,
	PrHostSchema,
	type PullRequest,
} from "@prismalens/contracts";
import { plainSteps } from "@prismalens/engine";
import { askChanges } from "../asks/ask-changes.js";
import { numstat } from "../investigations/worktree-changes.js";
import { branchFacts } from "./branch-facts.js";
import { localGit } from "./git-local.js";
import { finishAction } from "./pr-ask.js";
import { remoteOf } from "./pr-url.js";

/** Steps that change nothing outside this computer's index, so the act beside them is still the whole of it. */
const BESIDE = new Set(["add", "status", "diff"]);

/** Each option with its value, and the plain words; null for an option not in `known`. */
function read(
	args: readonly string[],
	known: Record<string, string>,
	takesValue: readonly string[],
): { flags: Map<string, string>; words: string[] } | null {
	const flags = new Map<string, string>();
	const words: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] ?? "";
		if (!arg.startsWith("-")) {
			words.push(arg);
			continue;
		}
		const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
		const name = known[eq > 0 ? arg.slice(0, eq) : arg];
		if (!name) return null;
		if (!takesValue.includes(name)) flags.set(name, "");
		else {
			const value = eq > 0 ? arg.slice(eq + 1) : args[++i];
			if (value === undefined) return null;
			if (!flags.has(name)) flags.set(name, value);
		}
	}
	return { flags, words };
}

const git = async (cwd: string, ...args: string[]) =>
	(await localGit(cwd, args)).trim();

async function commitOf(
	args: string[],
	{ cwd, branch, adds }: { cwd: string; branch?: string; adds: boolean },
): Promise<AskAction | null> {
	const said = read(
		args,
		{
			"-m": "message",
			"--message": "message",
			"-am": "message",
			"-a": "all",
			"--all": "all",
			"-q": "quiet",
			"--quiet": "quiet",
			"-s": "signoff",
			"--signoff": "signoff",
			"--no-verify": "quiet",
			"--allow-empty": "quiet",
		},
		["message"],
	);
	const message = said?.flags.get("message")?.split("\n")[0]?.trim();
	if (!said || said.words.length || !message) return null;
	// What a step before it adds is not in the index yet, so its files are not known.
	const staged =
		adds || said.flags.has("all") || args.includes("-am")
			? null
			: await localGit(cwd, [
					"diff",
					"--cached",
					"--numstat",
					"-z",
					"--no-renames",
					"--no-ext-diff",
					"--no-textconv",
				]).catch(() => null);
	const files = staged
		? [...numstat(staged)].map(([path, [additions, deletions]]) => ({
				path,
				additions,
				deletions,
			}))
		: [];
	return {
		kind: "commit",
		message: message.slice(0, 1000),
		...(branch ? { head: branch } : {}),
		...(files.length
			? { changes: askChanges(files, { whole: true, counted: true }) }
			: {}),
	};
}

async function originOf(cwd: string) {
	const remote = remoteOf("", await git(cwd, "remote", "get-url", "origin"));
	if (!remote) return null;
	const host = codeHostNamed(remote.host);
	return {
		host: PrHostSchema.safeParse(host && memberOf(host)).data ?? "other",
		repository: remote.repo,
		repositoryUrl: `https://${remote.host}/${remote.repo}`,
	} as const;
}

async function pushOf(
	args: string[],
	{ cwd, branch }: { cwd: string; branch?: string },
): Promise<AskAction | null> {
	const said = read(
		args,
		{ "-u": "track", "--set-upstream": "track", "-q": "quiet" },
		[],
	);
	const [remote = "origin", spec, ...more] = said?.words ?? [];
	if (!said || remote !== "origin" || more.length) return null;
	if (spec?.startsWith("+")) return null;
	// A new worktree is on no branch yet, so its push names the target alone.
	const here = branch ?? "HEAD";
	const [from, to = from] = (spec ?? here).split(":");
	const local = !from || from === "HEAD" ? here : from;
	const target = (!to || to === "HEAD" ? local : to).replace(
		/^refs\/heads\//,
		"",
	);
	if (local !== here || (spec?.includes(":") && !from)) return null;
	if (target === "HEAD") return null;
	const origin = (await originOf(cwd)) ?? {
		// A folder or a server with no web address is pushed to all the same.
		host: "other" as const,
		repository: path.basename(
			await git(cwd, "remote", "get-url", "origin"),
			".git",
		),
	};
	return {
		kind: "push",
		...origin,
		...(branch ? { head: branch } : {}),
		...(target === branch ? {} : { base: target }),
		...(await branchFacts(cwd, await git(cwd, "rev-parse", "HEAD"), target)),
	};
}

const METHODS = ["merge", "squash", "rebase"] as const;

async function pullRequestOf(
	[verb, ...args]: string[],
	{
		cwd,
		branch,
		prs,
	}: {
		cwd: string;
		branch?: string;
		prs: () => Promise<readonly PullRequest[]>;
	},
): Promise<AskAction | null> {
	const origin = await originOf(cwd);
	if (!origin) return null;
	if (verb === "create") {
		const said = read(
			args,
			{
				"-t": "title",
				"--title": "title",
				"-b": "body",
				"--body": "body",
				"-B": "base",
				"--base": "base",
				"-H": "head",
				"--head": "head",
				"-d": "draft",
				"--draft": "draft",
			},
			["title", "body", "base", "head"],
		);
		const title = said?.flags.get("title");
		const base = said?.flags.get("base");
		const head = said?.flags.get("head") ?? branch;
		if (!title || !base || !head || said?.words.length) return null;
		return {
			kind: "open_pr",
			...origin,
			title: title.slice(0, 1000),
			head,
			base,
			...(head === branch
				? await branchFacts(cwd, await git(cwd, "rev-parse", "HEAD"), base)
				: {}),
		};
	}
	if (verb !== "merge" && verb !== "ready") return null;
	const said = read(
		args,
		{
			"-m": "merge",
			"--merge": "merge",
			"-s": "squash",
			"--squash": "squash",
			"-r": "rebase",
			"--rebase": "rebase",
			"-d": "delete",
			"--delete-branch": "delete",
			"--auto": "auto",
			"--disable-auto": "disable",
		},
		[],
	);
	if (!said || said.words.length > 1) return null;
	const [named] = said.words;
	const here = (await prs()).filter(
		(p) =>
			p.repo.toLowerCase() === origin.repository &&
			(named
				? String(p.number) === named.replace(/^#/, "") ||
					p.url === named ||
					(p.state === "open" && p.headRef === named)
				: p.state === "open" && !!branch && p.headRef === branch),
	);
	const [pr] = here;
	if (!pr?.baseRef || here.length > 1) return null;
	const method = METHODS.filter((m) => said.flags.has(m));
	const action =
		verb === "ready"
			? "ready"
			: said.flags.has("disable")
				? "disable"
				: said.flags.has("auto")
					? "enable"
					: "merge";
	if ((action === "merge" || action === "enable") && method.length !== 1)
		return null;
	return finishAction(
		pr,
		{
			action,
			method: method[0] ?? "merge",
			headSha: pr.headSha ?? "",
			baseRef: pr.baseRef,
		},
		{ live: false, files: null },
	);
}

/**
 * What an agent's command acts on, from this checkout and the pull requests the thread holds,
 * with no host asked. A command that does more than one thing, or takes an option not read
 * here, gets its branch alone: a card that names half of it would mislead.
 */
export async function agentAskFacts(
	{ command, cwd }: { command: string | null; cwd: string },
	prs: () => Promise<readonly PullRequest[]>,
): Promise<Pick<AskFacts, "branch" | "action">> {
	const branch =
		(await git(cwd, "branch", "--show-current").catch(() => "")) || undefined;
	const steps = command ? plainSteps(command) : null;
	if (!steps) return branch ? { branch } : {};
	const acts = steps.filter(
		([program, verb = ""]) => !(program === "git" && BESIDE.has(verb)),
	);
	const [act] = acts;
	let action: AskAction | null = null;
	if (act && acts.length === 1 && steps.at(-1) === act) {
		const [program, verb, ...args] = act;
		const at = { cwd, ...(branch ? { branch } : {}) };
		try {
			if (program === "git" && verb === "commit")
				action = await commitOf(args, {
					...at,
					adds: steps.some(([, v]) => v === "add"),
				});
			else if (program === "git" && verb === "push")
				action = await pushOf(args, at);
			else if (program === "gh" && verb === "pr")
				action = await pullRequestOf(args, { ...at, prs });
		} catch {
			// The command itself stays on the card; a fact git could not give is left out.
		}
	}
	return { ...(branch ? { branch } : {}), ...(action ? { action } : {}) };
}
