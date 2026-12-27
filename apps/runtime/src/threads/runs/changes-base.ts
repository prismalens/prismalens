// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a thread's changes are measured from: the last commit its HEAD shares with its base branch.
 * The branch is the one the person picked, else the one its copy was cut from, else the default.
 */
import type { ChangesAgainst, RunWorkspace } from "@prismalens/wire";
import {
	GIT_PROBE_TIMEOUT_MS,
	spawnGit,
} from "../../agents/harness/git-spawn.js";

type Repo = Pick<
	RunWorkspace["repos"][number],
	"head" | "from" | "changesBase"
>;

/** A name git could hold and `for-each-ref` reads as itself, not as a pattern. */
const NAME = /^[^\s~^:?*[\\]+$/;

const KEPT_MAX = 200;
const kept = new Map<string, string>();

interface Ref {
	commit: string;
	/** Checked out here. */
	current: boolean;
	upstream: string;
	/** What a symbolic ref, a remote's HEAD, points at. */
	target: string;
}
type Git = (args: string[]) => Promise<string>;

const gitIn =
	(root: string, env: Record<string, string>): Git =>
	async (args) =>
		(
			await spawnGit(["--no-replace-objects", ...args], {
				cwd: root,
				timeoutMs: GIT_PROBE_TIMEOUT_MS,
				env,
			})
		).stdout.trim();

async function readRefs(git: Git, patterns: string[]) {
	const out = await git([
		"for-each-ref",
		"--format=%(refname)%09%(objectname)%09%(HEAD)%09%(upstream)%09%(symref)",
		...patterns,
	]);
	const refs = new Map<string, Ref>();
	for (const line of out.split("\n")) {
		const [name, commit, mark, upstream = "", target = ""] = line.split("\t");
		if (name && commit)
			refs.set(name, { commit, current: mark === "*", upstream, target });
	}
	return refs;
}

const remoteBranch = (ref: string) =>
	/^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);

/** The default branch by the remotes' own HEAD, origin's first. */
function defaultOf(refs: ReadonlyMap<string, Ref>): string | null {
	const heads = [...refs].filter(([n]) => remoteBranch(n)?.[2] === "HEAD");
	const [, head] =
		heads.find(([n]) => n === "refs/remotes/origin/HEAD") ?? heads[0] ?? [];
	return (head && remoteBranch(head.target)?.[2]) ?? null;
}

/**
 * The tips of branch `name`: its remote's and the local one, so neither a stale local branch nor
 * commits nobody pushed yet show up as the thread's. The branch checked out here is no base.
 */
function tipsOf(refs: ReadonlyMap<string, Ref>, name: string): string[] {
	const local = refs.get(`refs/heads/${name}`);
	const remotes = [...refs].filter(([n]) => remoteBranch(n)?.[2] === name);
	const remote =
		remotes.find(([n]) => n === local?.upstream) ??
		remotes.find(([n]) => n === `refs/remotes/origin/${name}`) ??
		remotes[0];
	return [
		...(remote ? [remote[1].commit] : []),
		...(local && !local.current ? [local.commit] : []),
	];
}

const FALLBACKS = ["main", "master"];

/** The branches tried when nobody picked one, in order. */
function automatic(refs: ReadonlyMap<string, Ref>, from?: string): string[] {
	const byDefault = [defaultOf(refs), ...FALLBACKS];
	const names = [from, ...byDefault].filter((n): n is string => !!n);
	return [...new Set(names)].filter(
		(n) =>
			tipsOf(refs, n).length > 0 &&
			// A thread working on its own pushed branch is not measured from that branch.
			(byDefault.includes(n) || !refs.get(`refs/heads/${n}`)?.current),
	);
}

const patternsOf = (names: readonly (string | undefined)[]) => [
	"refs/remotes/*/HEAD",
	...names
		.filter((n): n is string => !!n && NAME.test(n))
		.flatMap((n) => [`refs/heads/${n}`, `refs/remotes/*/${n}`]),
];

/** The default's own refs too: its name is known only once a remote's HEAD is read. */
async function refsFor(git: Git, names: readonly (string | undefined)[]) {
	const refs = await readRefs(git, patternsOf([...names, ...FALLBACKS]));
	const own = defaultOf(refs);
	if (!own || [...names, ...FALLBACKS].includes(own)) return refs;
	return new Map([...refs, ...(await readRefs(git, patternsOf([own])))]);
}

/** Where the changes of `head` start, and the branch that says so; the start commit when none does. */
export async function changesBase(
	root: string,
	repo: Repo,
	head: string,
	env: Record<string, string>,
): Promise<{ commit: string; against: ChangesAgainst | null }> {
	const git = gitIn(root, env);
	const shared = async (tips: string[]) => {
		const key = [root, head, ...tips].join("\0");
		const known = kept.get(key);
		if (known) return known;
		// Several tips count as one merged branch, so the newest commit any of them holds wins.
		const commit = await git(["merge-base", head, ...tips]).catch(() => "");
		if (commit) {
			if (kept.size >= KEPT_MAX) kept.clear();
			kept.set(key, commit);
		}
		return commit;
	};
	const picked = repo.changesBase;
	const refs = await refsFor(git, [picked, repo.from]).catch(
		() => new Map<string, Ref>(),
	);
	for (const name of new Set([
		...(picked ? [picked] : []),
		...automatic(refs, repo.from),
	])) {
		const tips = tipsOf(refs, name);
		const commit = tips.length ? await shared(tips) : "";
		if (!commit) continue;
		return {
			commit,
			against: {
				name,
				picked: name === picked,
				contained: commit === head && head !== repo.head,
				...(picked && name !== picked ? { gone: picked } : {}),
			},
		};
	}
	return { commit: (await shared([repo.head])) || repo.head, against: null };
}

/** The branches a person can measure from, newest first, and the one used when they pick none. */
export async function changesBases(
	root: string,
	repo: Repo,
	env: Record<string, string>,
	query: string,
	limit: number,
): Promise<{
	automatic: string | null;
	branches: { name: string; remote: boolean }[];
	more: boolean;
}> {
	const git = gitIn(root, env);
	const [refs, all] = await Promise.all([
		refsFor(git, [repo.from]),
		git([
			"for-each-ref",
			"--sort=-committerdate",
			"--format=%(refname)%09%(HEAD)",
			"refs/heads",
			"refs/remotes",
		]),
	]);
	const branches = new Map<string, { local: boolean; current: boolean }>();
	for (const line of all.split("\n")) {
		const [ref = "", mark] = line.split("\t");
		const name = ref.startsWith("refs/heads/")
			? ref.slice("refs/heads/".length)
			: remoteBranch(ref)?.[2];
		if (!name || name === "HEAD") continue;
		const was = branches.get(name);
		branches.set(name, {
			local: was?.local || ref.startsWith("refs/heads/"),
			current: was?.current || mark === "*",
		});
	}
	const wanted = query.trim().toLowerCase();
	const found = [...branches].filter(
		([name, b]) => !b.current && name.toLowerCase().includes(wanted),
	);
	return {
		automatic: automatic(refs, repo.from)[0] ?? null,
		branches: found
			.slice(0, limit)
			.map(([name, b]) => ({ name, remote: !b.local })),
		more: found.length > limit,
	};
}

/** Whether `name` is a branch here that shares history with HEAD. */
export async function canMeasureFrom(
	root: string,
	name: string,
	env: Record<string, string>,
): Promise<boolean> {
	if (!NAME.test(name)) return false;
	const git = gitIn(root, env);
	const tips = tipsOf(await readRefs(git, patternsOf([name])), name);
	return (
		tips.length > 0 &&
		(await git(["merge-base", "HEAD", ...tips]).catch(() => "")) !== ""
	);
}
