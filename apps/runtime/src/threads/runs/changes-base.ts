// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a thread's changes are measured from: the last commit its HEAD shares with its base branch.
 * The branch is the one the person picked, else the one its copy was cut from, else the default;
 * with no remote, also the local branch the thread switched onto.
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
	(root: string, env: Record<string, string>, signal?: AbortSignal): Git =>
	async (args) =>
		(
			await spawnGit(["--no-replace-objects", ...args], {
				cwd: root,
				timeoutMs: GIT_PROBE_TIMEOUT_MS,
				env,
				...(signal ? { signal } : {}),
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

/** Reflog subjects of the moves that write a commit; a checkout, reset or fast-forward writes none. */
const MADE =
	/^(commit\b|cherry-pick: (?!fast-forward)|revert: |am: |rebase\b.*\((pick|reword|edit|squash|fixup|continue|merge)\)|.*: Merge made by )/;

/**
 * With no remote, the newest commit of HEAD's own line since the start that was not made here, by
 * the reflog, and the other local branch holding it. Nothing without a reflog.
 */
async function switchedOnto(git: Git, start: string, head: string) {
	if (await git(["for-each-ref", "--count=1", "refs/remotes"])) return null;
	const reflog = await git([
		"log",
		"-g",
		"--no-show-signature",
		"--format=%H%x09%gs",
		"HEAD",
	]);
	if (!reflog) return null;
	const made = new Set(
		reflog.split("\n").flatMap((line) => {
			const [sha, subject = ""] = line.split("\t");
			return sha && MADE.test(subject) ? [sha] : [];
		}),
	);
	const line = await git(["rev-list", "--first-parent", head, "--not", start]);
	const commit = line.split("\n").find((sha) => sha && !made.has(sha));
	if (!commit) return null;
	const holders = await git([
		"for-each-ref",
		`--contains=${commit}`,
		"--sort=committerdate",
		"--format=%(refname)%09%(HEAD)",
		"refs/heads",
	]);
	const [ref] =
		holders
			.split("\n")
			.map((holder) => holder.split("\t"))
			.find(([, mark]) => mark !== "*") ?? [];
	return ref ? { name: ref.slice("refs/heads/".length), commit } : null;
}

/** The commit `head` shares with `tips`, or "" when there is none. */
const sharedWith =
	(git: Git, root: string, head: string) => async (tips: string[]) => {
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

/** The branch and commit used when nobody picked one. */
async function unpicked(
	git: Git,
	refs: ReadonlyMap<string, Ref>,
	shared: (tips: string[]) => Promise<string>,
	repo: Repo,
	head: string,
) {
	let named: { name: string; commit: string } | null = null;
	for (const name of automatic(refs, repo.from)) {
		const commit = await shared(tipsOf(refs, name));
		if (!commit) continue;
		named = { name, commit };
		break;
	}
	const onto = await switchedOnto(git, repo.head, head).catch(() => null);
	if (!onto) return named;
	if (!named) return onto;
	// The named branch stays unless the switched-to commit is ahead of what it shares with HEAD.
	const ahead =
		named.commit !== onto.commit &&
		(await git(["merge-base", "--is-ancestor", named.commit, onto.commit]).then(
			() => true,
			() => false,
		));
	return ahead ? onto : named;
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
	signal?: AbortSignal,
): Promise<{ commit: string; against: ChangesAgainst | null }> {
	const git = gitIn(root, env, signal);
	const shared = sharedWith(git, root, head);
	const picked = repo.changesBase;
	const refs = await refsFor(git, [picked, repo.from]).catch(
		() => new Map<string, Ref>(),
	);
	const tips = picked ? tipsOf(refs, picked) : [];
	const commit = tips.length ? await shared(tips) : "";
	const found =
		picked && commit
			? { name: picked, commit }
			: await unpicked(git, refs, shared, repo, head);
	if (!found)
		return {
			commit: (await shared([repo.head])) || repo.head,
			against: null,
		};
	return {
		commit: found.commit,
		against: {
			name: found.name,
			picked: found.name === picked,
			contained: found.commit === head && head !== repo.head,
			...(picked && found.name !== picked ? { gone: picked } : {}),
		},
	};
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
	const head = await git(["rev-parse", "HEAD"]).catch(() => "");
	const used = head
		? await unpicked(git, refs, sharedWith(git, root, head), repo, head)
		: null;
	const wanted = query.trim().toLowerCase();
	const found = [...branches].filter(
		([name, b]) => !b.current && name.toLowerCase().includes(wanted),
	);
	return {
		automatic: used?.name ?? automatic(refs, repo.from)[0] ?? null,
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
