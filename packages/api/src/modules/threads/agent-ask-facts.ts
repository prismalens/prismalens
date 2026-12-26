// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { codeHostNamed, memberOf } from "@prismalens/config/code-hosts";
import { rm } from "@prismalens/config/held-files";
import {
	type AskAction,
	type AskFacts,
	PrHostSchema,
	type PullRequest,
} from "@prismalens/contracts";
import { saidSteps } from "@prismalens/engine";
import { copyIndex } from "../../core/harness/copy-index.js";
import { askChanges } from "../asks/ask-changes.js";
import { numstat } from "../investigations/worktree-changes.js";
import { branchFacts } from "./branch-facts.js";
import { localGit } from "./git-local.js";
import { finishAction } from "./pr-ask.js";
import { parsePrUrl, remoteOf } from "./pr-url.js";

/** Steps that change nothing outside this computer's index, so the act beside them is still the whole of it. */
const BESIDE = new Set(["add", "status", "diff", "log", "show"]);
const SAYS = new Set(["echo", "pwd", "Write-Output", "Write-Host"]);

/** Each option with its value, and the plain words; null for an option not in `known`. `-sd` is `-s -d`, `-mText` is `-m Text`. */
function read(
	args: readonly string[],
	known: Record<string, string>,
	takesValue: readonly string[],
): { flags: Map<string, string>; words: string[] } | null {
	const flags = new Map<string, string>();
	const words: string[] = [];
	const left = [...args];
	for (let arg = left.shift(); arg !== undefined; arg = left.shift()) {
		if (arg === "--") {
			words.push(...left);
			break;
		}
		if (!arg.startsWith("-")) {
			words.push(arg);
			continue;
		}
		const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
		const name = known[eq > 0 ? arg.slice(0, eq) : arg];
		if (!name) {
			const first = /^-[a-z]./i.test(arg) && known[arg.slice(0, 2)];
			if (!first) return null;
			const rest = arg.slice(2);
			left.unshift(
				arg.slice(0, 2),
				takesValue.includes(first) ? rest : `-${rest}`,
			);
			continue;
		}
		if (!takesValue.includes(name)) flags.set(name, "");
		else {
			const value = eq > 0 ? arg.slice(eq + 1) : left.shift();
			if (value === undefined) return null;
			if (!flags.has(name)) flags.set(name, value);
		}
	}
	return { flags, words };
}

const git = async (cwd: string, ...args: string[]) =>
	(await localGit(cwd, args)).trim();

/** Settings that only say who commits and how it is signed, so the act after them is the same act. */
const HARMLESS_CONFIG =
	/^(?:user\.(?:name|email|signingkey)|(?:commit|tag)\.gpgsign|core\.(?:autocrlf|safecrlf|quotepath)|color\.\w+)=/i;

/** A folder as the shell names it: Git Bash writes `C:\work` as `/c/work`. */
const folderAt = (cwd: string, named: string) =>
	path.resolve(
		cwd,
		process.platform === "win32"
			? named.replace(/^\/([a-z])(?=\/|$)/i, "$1:/")
			: named,
	);

/** A step's words, and the folder it runs in. */
type Placed = { step: string[]; cwd: string };

/** A step with git's own options before the verb left out; null when one could change what it does. */
function plainGit(step: readonly string[], cwd: string): Placed | null {
	if (step[0] !== "git") return { step: [...step], cwd };
	let at = 1;
	let to = cwd;
	for (; step[at]?.startsWith("-"); at++) {
		if (step[at] === "--no-pager" || step[at] === "-P") continue;
		if (step[at] === "-C" && step[at + 1]) {
			to = folderAt(to, step[++at] ?? "");
			continue;
		}
		if (step[at] !== "-c" || !HARMLESS_CONFIG.test(step[++at] ?? ""))
			return null;
	}
	return { step: ["git", ...step.slice(at)], cwd: to };
}

/** Each step in the folder it runs in, a `cd` before it followed; null for a line not read. */
function placed(steps: string[][] | null, folder: string): Placed[] | null {
	const out: Placed[] = [];
	let cwd = folder;
	for (const step of steps ?? []) {
		if (step[0] === "cd" && step.length === 2) {
			cwd = folderAt(cwd, step[1] ?? "");
			continue;
		}
		const plain = plainGit(step, cwd);
		if (!plain) return null;
		out.push(plain);
	}
	return out.length ? out : null;
}

/**
 * The files a commit takes, once `adds` (each a `git add`'s arguments) have run: staged in a copy
 * of the index, so the thread's own stays as it is. Null when git can't say.
 */
async function committed(cwd: string, adds: readonly string[][]) {
	const stat = (index?: string) =>
		localGit(
			cwd,
			[
				"diff",
				"--cached",
				"--numstat",
				"-z",
				"--no-renames",
				"--no-ext-diff",
				"--no-textconv",
			],
			undefined,
			index,
		);
	if (!adds.length) return stat().catch(() => null);
	const dir = await mkdtemp(path.join(tmpdir(), "pl-index-"));
	try {
		const index = path.join(dir, "index");
		await copyIndex(
			path.resolve(cwd, await git(cwd, "rev-parse", "--git-path", "index")),
			index,
		);
		for (const add of adds)
			await localGit(cwd, ["add", ...add], undefined, index);
		return await stat(index);
	} catch {
		return null;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function commitOf(
	args: string[],
	{ cwd, branch, adds }: { cwd: string; branch?: string; adds: string[][] },
): Promise<AskAction | null> {
	const said = read(
		args,
		{
			"-m": "message",
			"--message": "message",
			"-F": "file",
			"--file": "file",
			"-a": "all",
			"--all": "all",
			"-q": "quiet",
			"--quiet": "quiet",
			"-s": "signoff",
			"--signoff": "signoff",
			"--no-verify": "quiet",
			"-n": "quiet",
			"--allow-empty": "quiet",
			"-S": "quiet",
			"--gpg-sign": "quiet",
			"--no-gpg-sign": "quiet",
			"-v": "quiet",
			"--verbose": "quiet",
			"--author": "beside",
			"--date": "beside",
			"--trailer": "beside",
		},
		["message", "file", "beside"],
	);
	const message = said?.flags.get("message")?.trim().split("\n")[0]?.trim();
	if (!said || (!message && !said.flags.has("file"))) return null;
	// A commit of named files takes those alone, whatever else is staged.
	const staged = said.words.length
		? null
		: await committed(cwd, [
				...adds,
				...(said.flags.has("all") ? [["-u"]] : []),
			]);
	const files = staged
		? [...numstat(staged)].map(([path, [additions, deletions]]) => ({
				path,
				additions,
				deletions,
			}))
		: [];
	return {
		kind: "commit",
		...(message ? { message: message.slice(0, 1000) } : {}),
		...(branch ? { head: branch } : {}),
		...(files.length
			? { changes: askChanges(files, { whole: true, counted: true }) }
			: {}),
	};
}

function repositoryAt(url: string) {
	const remote = remoteOf("", url);
	if (!remote) return null;
	const host = codeHostNamed(remote.host);
	return {
		host: PrHostSchema.safeParse(host && memberOf(host)).data ?? "other",
		repository: remote.repo,
		repositoryUrl: `https://${remote.host}/${remote.repo}`,
	} as const;
}

const originOf = async (cwd: string) =>
	repositoryAt(await git(cwd, "remote", "get-url", "origin"));

async function pushOf(
	args: string[],
	{ cwd, branch }: { cwd: string; branch?: string },
): Promise<AskAction | null> {
	const said = read(
		args,
		{
			"-u": "track",
			"--set-upstream": "track",
			"-q": "quiet",
			"--quiet": "quiet",
			"-v": "quiet",
			"--verbose": "quiet",
			"--progress": "quiet",
			"--no-verify": "quiet",
			"-f": "force",
			"--force": "force",
			"--force-with-lease": "force",
			"--force-if-includes": "quiet",
		},
		[],
	);
	const [remote = "origin", named, ...more] = said?.words ?? [];
	if (!said || remote !== "origin" || more.length) return null;
	const spec = named?.replace(/^\+/, "");
	const force = said.flags.has("force") || named?.startsWith("+");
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
		...(force ? { force: true as const } : {}),
		...(await branchFacts(cwd, await git(cwd, "rev-parse", "HEAD"), target)),
	};
}

const METHODS = ["merge", "squash", "rebase"] as const;

/** Options of a new pull request that say nothing of what goes in or where. */
const BESIDE_REQUEST = Object.fromEntries(
	[
		"-l",
		"--label",
		"-a",
		"--assignee",
		"-r",
		"--reviewer",
		"-m",
		"--milestone",
	].map((o) => [o, "beside"]),
);

type Repository = NonNullable<Awaited<ReturnType<typeof originOf>>>;

/** The repository `--repo` names: `owner/repo`, that after its host, or its address. */
function repoNamed(named: string, origin: Repository | null) {
	const [repo, owner, host] = named
		.replace(/^https:\/\//i, "")
		.replace(/\.git$/i, "")
		.split("/")
		.reverse();
	if (!owner || !repo) return null;
	const at = origin?.repositoryUrl && new URL(origin.repositoryUrl).host;
	return repositoryAt(`https://${host ?? at ?? "github.com"}/${owner}/${repo}`);
}

/** The title gh takes from the commits: the only one's own, else none PrismaLens would say for it. */
async function filledTitle(cwd: string, base: string) {
	const subjects = (
		await git(cwd, "log", "--format=%s", "-n", "2", `origin/${base}..HEAD`)
	).split("\n");
	return subjects.length === 1 ? subjects[0] : undefined;
}

async function pullRequestOf(
	words: string[],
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
	// gh takes `--repo` before its verb too.
	const at = /^(?:-R|--repo)$/.test(words[0] ?? "") ? 2 : 0;
	const [verb, args] = [words[at], words.toSpliced(at, 1)];
	const origin = await originOf(cwd).catch(() => null);
	if (verb === "create") {
		if (!origin) return null;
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
				"-f": "fill",
				"--fill": "fill",
				"-F": "file",
				"--body-file": "file",
				"-R": "repo",
				"--repo": "repo",
				...BESIDE_REQUEST,
			},
			["title", "body", "base", "head", "file", "repo", "beside"],
		);
		if (!said || said.words.length) return null;
		const into = said.flags.get("repo");
		if (into && repoNamed(into, origin)?.repository !== origin.repository)
			return null;
		const head = said.flags.get("head") ?? branch;
		// gh opens it into the default branch when none is named.
		const base =
			said.flags.get("base") ??
			(
				await git(cwd, "rev-parse", "--abbrev-ref", "origin/HEAD").catch(
					() => "",
				)
			).replace(/^origin\//, "");
		const title =
			said.flags.get("title") ??
			(said.flags.has("fill") && base && head === branch
				? await filledTitle(cwd, base)
				: undefined);
		if (!title || !base || !head) return null;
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
			"-t": "subject",
			"--subject": "subject",
			"-b": "body",
			"--body": "body",
			"-R": "repo",
			"--repo": "repo",
			"-F": "body",
			"--body-file": "body",
			"-A": "beside",
			"--author-email": "beside",
			"--match-head-commit": "beside",
		},
		["subject", "body", "repo", "beside"],
	);
	if (!said || said.words.length > 1) return null;
	const [named] = said.words;
	const into = said.flags.get("repo");
	const url = named ? parsePrUrl(named) : null;
	const repo = url
		? repositoryAt(url.url.replace(/\/pull\/\d+$/, ""))
		: into
			? repoNamed(into, origin)
			: origin;
	const [, digits] = /^#?(\d+)$/.exec(named ?? "") ?? [];
	const number = url?.number ?? (digits ? Number(digits) : undefined);
	const head = named ?? branch;
	if (!repo || !(number || head)) return null;
	const here = (await prs()).filter(
		(p) =>
			p.repo.toLowerCase() === repo.repository &&
			(number ? p.number === number : p.state === "open" && p.headRef === head),
	);
	const [pr] = here.length === 1 ? here : [];
	const methods = METHODS.filter((m) => said.flags.has(m));
	const action =
		verb === "ready"
			? "ready"
			: said.flags.has("disable")
				? "disable"
				: said.flags.has("auto")
					? "enable"
					: "merge";
	const merges = action === "merge" || action === "enable";
	if (merges && methods.length > 1) return null;
	const [method] = methods;
	const known = pr
		? finishAction(
				pr,
				{ action, headSha: pr.headSha ?? "", baseRef: pr.baseRef ?? "" },
				{ live: false, files: null },
			)
		: {
				...repo,
				kind: KIND[action],
				...(number
					? { number, url: `${repo.repositoryUrl}/pull/${number}` }
					: { head }),
			};
	return {
		...known,
		...(merges && method ? { method } : {}),
		...(merges && said.flags.has("delete") ? { deletesBranch: true } : {}),
	} as AskAction;
}

const KIND = {
	merge: "merge",
	enable: "auto_merge_on",
	disable: "auto_merge_off",
	ready: "mark_ready",
} as const satisfies Record<string, AskAction["kind"]>;

const RUNS_FILES =
	/^(?:python3?|py|node|deno|bun|ruby|perl|php|bash|sh|zsh|pwsh|powershell|npx|tsx)$|[\\/]|\.(?:sh|ps1|py|js|mjs|ts|cmd|bat)$/i;

/** Whether a call could reach a pull request in a way the card can't read: a script, or git's and gh's own. */
const mayReach = (steps: readonly Placed[] | null) =>
	!steps ||
	steps.some(
		({ step: [program = "", verb] }) =>
			program === "gh" ||
			(program === "git" && verb === "push") ||
			RUNS_FILES.test(program),
	);

/** The branch's one open pull request among those the thread holds. */
async function openPrOf(
	branch: string,
	prs: () => Promise<readonly PullRequest[]>,
): Promise<AskFacts["pr"]> {
	const open = (await prs().catch((): PullRequest[] => [])).filter(
		(p) => p.state === "open" && p.headRef === branch,
	);
	const [pr] = open;
	return pr && open.length === 1
		? {
				number: pr.number,
				url: pr.url,
				host: pr.host,
				...(pr.title ? { title: pr.title.slice(0, 1000) } : {}),
			}
		: undefined;
}

/**
 * What an agent's command acts on, from this checkout and the pull requests the thread holds.
 * A command that does more than one thing, or takes an option not read
 * here, gets its branch and that branch's pull request alone: naming half of it would mislead.
 */
export async function agentAskFacts(
	{ command, cwd: folder }: { command: string | null; cwd: string },
	prs: () => Promise<readonly PullRequest[]>,
): Promise<Pick<AskFacts, "cwd" | "branch" | "action" | "pr">> {
	const steps = placed((command && saidSteps(command)) || null, folder);
	const folders = new Set(steps?.map((s) => s.cwd));
	const [only] = folders;
	const cwd = only && folders.size === 1 ? only : folder;
	const where = cwd === folder ? {} : { cwd };
	const branch =
		(await git(cwd, "branch", "--show-current").catch(() => "")) || undefined;
	if (!command) return branch ? { branch } : {};
	const place = async () => {
		const pr = branch && mayReach(steps) && (await openPrOf(branch, prs));
		return { ...where, ...(branch ? { branch } : {}), ...(pr ? { pr } : {}) };
	};
	if (!steps) return place();
	if (folders.size > 1) return place();
	const acts = steps.filter(
		({ step: [program = "", verb = ""] }) =>
			!(program === "git" && BESIDE.has(verb)) && !SAYS.has(program),
	);
	const staging = steps.findLastIndex(
		({ step: [program, verb] }) => program === "git" && verb === "add",
	);
	const [act] = acts;
	let action: AskAction | null = null;
	if (act && acts.length === 1 && staging < steps.indexOf(act)) {
		const [program, verb, ...args] = act.step;
		const at = { cwd, ...(branch ? { branch } : {}) };
		try {
			if (program === "git" && verb === "commit")
				action = await commitOf(args, {
					...at,
					adds: steps.flatMap(({ step: [, v, ...rest] }) =>
						v === "add" ? [rest] : [],
					),
				});
			else if (program === "git" && verb === "push")
				action = await pushOf(args, at);
			else if (program === "gh" && verb === "pr")
				action = await pullRequestOf(args, { ...at, prs });
		} catch {
			// The command itself stays on the card; a fact git could not give is left out.
		}
	}
	return action ? { ...where, ...(branch ? { branch } : {}), action } : place();
}
