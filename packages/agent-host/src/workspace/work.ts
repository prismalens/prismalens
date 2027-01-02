// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What deleting a checkout would lose: the one answer every removal asks for. */
import {
	access,
	lstat,
	mkdtemp,
	open,
	readdir,
	readFile,
	readlink,
	stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { rm } from "../held-files.js";
import { commonDirOf, git, gitOk, lines, linkedGitDir } from "./git.js";
import { leftBehind } from "./left-behind.js";
import { isManagedMirror, pushed } from "./mirror.js";

export type WorkReason = "changed" | "unpushed" | "ignored-files";

export interface Work {
	reason: WorkReason;
	/** What it is, for the person: "2 uncommitted files". */
	detail?: string;
}

/** What was recorded beside a workspace when it was made; null when nothing was. */
export interface Made {
	/** False until its setup ended. */
	ready?: boolean;
	/** The commit it was made at. */
	start?: string;
}

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

/** Null when there is nothing at `path`; any other failure throws. */
const infoOf = (path: string) =>
	lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	});

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Uncommitted edits and untracked files; null when there are none. */
async function edits(
	dir: string,
	env: Record<string, string>,
	made: Made | null,
): Promise<Work | null> {
	const changed = (n: number): Work | null =>
		n ? { reason: "changed", detail: count(n, "uncommitted file") } : null;
	// Without its own `.git`, git would answer for a repository around it.
	if (!(await exists(join(dir, ".git"))))
		return changed((await readdir(dir)).length);
	const admin = linkedGitDir(dir);
	if (!(await exists(join(admin ?? join(dir, ".git"), "index"))))
		// Taken up since the kill, a missing or empty file may be the turn's own edit.
		return made?.ready || (await changedBeforeIndex(dir, env))
			? { reason: "changed" }
			: null;
	const out = await git(
		[
			"status",
			"--porcelain",
			"--untracked-files=all",
			"--ignore-submodules=none",
		],
		{ cwd: dir, env },
	);
	return changed(out.split("\n").filter((line) => line.trim()).length);
}

/**
 * A checkout killed part way has no index yet, so git would call every file changed. Against the
 * commit's own, a file not yet written or still empty is the checkout's; any other difference counts.
 */
async function changedBeforeIndex(
	dir: string,
	env: Record<string, string>,
): Promise<boolean> {
	if ((await readdir(dir)).every((name) => name === ".git")) return false;
	const scratch = await mkdtemp(join(tmpdir(), "prismalens-index-"));
	try {
		const opts = {
			cwd: dir,
			env: { ...env, GIT_INDEX_FILE: join(scratch, "index") },
		};
		await git(["read-tree", "HEAD"], opts);
		const out = await git(
			["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"],
			opts,
		);
		for (const line of out.split("\0").filter(Boolean)) {
			const [code, path] = [line.slice(0, 2), line.slice(3)];
			if (code === " D") continue;
			if (code !== " M" || (await stat(join(dir, path))).size > 0) return true;
		}
		return false;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

type GitOpts = Parameters<typeof git>[1];

/**
 * Whether `start`, the commit a worktree was cut from, is the person's own: on a branch or tag that is
 * neither a thread's nor the one checked out here. Deleting the worktree then leaves it where it was.
 */
async function isPersons(start: string, opts: GitOpts): Promise<boolean> {
	const own = (
		await git(["symbolic-ref", "--quiet", "--short", "HEAD"], opts).catch(
			() => "",
		)
	).trim();
	const out = await git(
		[
			"rev-list",
			"--max-count=1",
			start,
			"--not",
			...(own ? [`--exclude=${own}`] : []),
			"--exclude=pl/*",
			"--exclude=pl-*",
			"--exclude=prismalens/*",
			"--branches",
			"--tags",
			"--remotes",
		],
		opts,
	);
	return !out.trim();
}

/** Commits no remote has, or a stash only this checkout has; null when there are none. */
async function unpushed(
	dir: string,
	env: Record<string, string>,
	side: Made | null,
): Promise<Work | null> {
	const opts = { cwd: dir, env };
	const admin = linkedGitDir(dir);
	const common = admin && commonDirOf(admin);
	const some: Work = { reason: "unpushed", detail: "commits not pushed" };
	if (admin && !common) return some;
	// Nothing worked in a checkout whose setup never ended, so it left nothing behind.
	const left = async (
		saved: (rev: string) => Promise<boolean>,
		start: string | null | undefined = side?.start,
	) => side?.ready !== false && (await leftBehind(opts, start, saved));
	// Never the person's own repository, so a branch there saves nothing: the sweep deletes an unused copy whole.
	if (common && (await isManagedMirror(common))) {
		const stood = await lines(["reflog", "--format=%H", "HEAD"], opts);
		const tips = await lines(
			["for-each-ref", "--format=%(objectname)", "refs/heads"],
			opts,
		);
		const own = tips.filter((t) => stood.includes(t));
		if (!(await pushed(common, opts, ["HEAD", ...own]))) return some;
		// Git logs no start in a bare repository; an earlier version neither asked it to nor recorded one.
		return (await left(
			(rev) => pushed(common, opts, [rev]),
			side?.start ?? null,
		))
			? some
			: null;
	}
	if (
		!common &&
		(await gitOk(["rev-parse", "--verify", "--quiet", "refs/stash"], opts))
	)
		return { reason: "unpushed", detail: "a stash" };
	// An earlier version, or a start cut off, recorded none: then it is the first commit it stood on.
	const start =
		side?.start ??
		(common
			? (await lines(["reflog", "--format=%H", "HEAD"], opts)).at(-1)
			: undefined);
	const known =
		start && (!common || (await isPersons(start, opts))) ? [start] : [];
	const saved = ["--not", "--remotes", ...known];
	// A clone goes with every branch in it; a worktree's other branches stay in the person's repository.
	const revs = common ? ["HEAD"] : ["HEAD", "--branches"];
	const n = Number(await git(["rev-list", "--count", ...revs, ...saved], opts));
	if (n > 0)
		return { reason: "unpushed", detail: `${count(n, "commit")} not pushed` };
	const isSaved = async (rev: string) =>
		!(await git(["rev-list", "--max-count=1", rev, ...saved], opts)).trim();
	return (await left(isSaved)) ? some : null;
}

/** Folders that installers and builds fill, and can fill again. */
const MADE_AGAIN = new Set([
	"node_modules",
	"bower_components",
	"jspm_packages",
	".pnpm-store",
	"vendor",
	"Pods",
	"site-packages",
	"__pycache__",
	".tox",
	".nox",
	".gradle",
	".dart_tool",
	"elm-stuff",
	"_build",
	"dist",
	"build",
	"out",
	"target",
	"obj",
	".next",
	".nuxt",
	".output",
	".svelte-kit",
	".astro",
	".angular",
	".docusaurus",
	".turbo",
	".nx",
	".vite",
	".parcel-cache",
	".cache",
	"storybook-static",
	"DerivedData",
	".build",
	"coverage",
	".nyc_output",
	".pytest_cache",
	".mypy_cache",
	".ruff_cache",
]);
const MADE_AGAIN_FILE =
	/(\.(tsbuildinfo|py[co]|class|o|obj)|^\.(eslintcache|stylelintcache))$/;

async function isMadeAgain(path: string, isFolder: boolean): Promise<boolean> {
	const name = basename(path);
	if (!isFolder) return MADE_AGAIN_FILE.test(name) || MADE_AGAIN.has(name);
	return (
		MADE_AGAIN.has(name) ||
		name.endsWith(".egg-info") ||
		// A Python environment, whatever it is called.
		(await exists(join(path, "pyvenv.cfg"))) ||
		// `bin` alone may hold scripts; beside `obj` it is .NET's.
		(name === "bin" && (await exists(join(dirname(path), "obj"))))
	);
}

const CHUNK = 1024 * 1024;

/** Two files of one size, a piece at a time: an ignored database can be larger than memory. */
async function sameBytes(a: string, b: string): Promise<boolean> {
	const files = [await open(a), await open(b)] as const;
	try {
		const [x, y] = [Buffer.alloc(CHUNK), Buffer.alloc(CHUNK)];
		for (let at = 0; ; ) {
			const [n, m] = [
				(await files[0].read(x, 0, CHUNK, at)).bytesRead,
				(await files[1].read(y, 0, CHUNK, at)).bytesRead,
			];
			if (n !== m || !x.subarray(0, n).equals(y.subarray(0, m))) return false;
			if (!n) return true;
			at += n;
		}
	} finally {
		await Promise.all(files.map((file) => file.close()));
	}
}

/** Past this many files in an ignored folder the answer is not worth the reading: it stays. */
const COMPARE_MAX = 5_000;

/** The first ignored path that is neither made again nor the same in the project, or null. */
async function firstOwn(
	rel: string,
	dir: string,
	project: string | null,
	isOurs: (path: string) => boolean,
	seen = { files: 0 },
): Promise<string | null> {
	const path = join(dir, rel);
	const info = await infoOf(path);
	if (!info || isOurs(path) || (await isMadeAgain(path, info.isDirectory())))
		return null;
	if (info.isDirectory()) {
		for (const name of await readdir(path)) {
			const found = await firstOwn(
				`${rel}/${name}`,
				dir,
				project,
				isOurs,
				seen,
			);
			if (found) return found;
		}
		return null;
	}
	if (++seen.files > COMPARE_MAX || !project) return rel;
	const theirs = join(project, rel);
	const other = await infoOf(theirs);
	if (info.isSymbolicLink())
		return other?.isSymbolicLink() &&
			(await readlink(path)) === (await readlink(theirs))
			? null
			: rel;
	return info.isFile() &&
		other?.isFile() &&
		other.size === info.size &&
		(await sameBytes(path, theirs))
		? null
		: rel;
}

/** The folder the person's own files are in: a worktree's main checkout, or what a clone was made from. */
async function projectOf(dir: string, opts: GitOpts): Promise<string | null> {
	const admin = linkedGitDir(dir);
	const common = admin && commonDirOf(admin);
	if (common) return basename(common) === ".git" ? dirname(common) : null;
	const origin = (
		await git(["config", "--get", "remote.origin.url"], opts).catch(() => "")
	).trim();
	return isAbsolute(origin) && (await exists(join(origin, ".git")))
		? origin
		: null;
}

/** In a folder PrismaLens made: one that ignores itself from inside is listed file by file. */
function inOurs(
	rel: string,
	dir: string,
	isOurs: (path: string) => boolean,
): boolean {
	const parts = rel.split("/");
	return parts.some(
		(_, at) => at > 0 && isOurs(join(dir, ...parts.slice(0, at))),
	);
}

/** In a build folder whose files are ignored one by one, as `dist/*` beside a tracked `.gitkeep` does. */
async function inEmptiedFolder(rel: string, opts: GitOpts): Promise<boolean> {
	const parts = rel.split("/");
	const at = parts.slice(0, -1).findIndex((part) => MADE_AGAIN.has(part));
	if (at < 0) return false;
	const folder = parts.slice(0, at + 1).join("/");
	const tracked = await lines(["ls-files", "--", `:(literal)${folder}`], opts);
	return tracked.every((path) => /\/\.(gitkeep|keep|gitignore)$/.test(path));
}

/** An ignored file that exists only here; installed packages and build output don't count. */
async function ignored(
	dir: string,
	env: Record<string, string>,
	isOurs: (path: string) => boolean,
	project?: string | null,
): Promise<Work | null> {
	const opts = { cwd: dir, env };
	const out = await git(
		[
			"status",
			"--porcelain",
			"-z",
			"--no-renames",
			"--untracked-files=all",
			"--ignored=matching",
		],
		opts,
	);
	const rels = out
		.split("\0")
		.filter((line) => line.startsWith("!! "))
		.map((line) => line.slice(3).replace(/\/$/, ""));
	if (!rels.length) return null;
	const from = project === undefined ? await projectOf(dir, opts) : project;
	for (const rel of rels) {
		if (inOurs(rel, dir, isOurs) || (await inEmptiedFolder(rel, opts)))
			continue;
		const own = await firstOwn(rel, dir, from, isOurs);
		if (own)
			return {
				reason: "ignored-files",
				detail: `${own} differs from the project's own`,
			};
	}
	return null;
}

/** Every tracked path of a very large repository. */
const LISTING_MAX = 256 * 1024 * 1024;

/** Edits git was told not to look for, and what its submodules hold: their history goes with the worktree. */
async function hidden(
	dir: string,
	env: Record<string, string>,
	isOurs: (path: string) => boolean,
): Promise<Work | null> {
	const opts = { cwd: dir, env };
	const admin = linkedGitDir(dir);
	if (!(await exists(join(admin ?? join(dir, ".git"), "index")))) return null;
	let project: string | null | undefined;
	const listed = await git(["ls-files", "-v", "-s", "-z"], {
		...opts,
		maxBuffer: LISTING_MAX,
	});
	for (const line of listed.split("\0")) {
		const [, tag, mode, rel] =
			/^(\S) (\d+) \S+ \d\t([\s\S]+)$/.exec(line) ?? [];
		if (!tag || !rel) continue;
		const path = join(dir, rel);
		if ((tag === "S" || tag !== tag.toUpperCase()) && (await exists(path)))
			return { reason: "changed", detail: `git is told to skip ${rel}` };
		if (mode !== "160000" || !(await exists(join(path, ".git")))) continue;
		const sub = { cwd: path, env };
		if (
			(await gitOk(["rev-parse", "--verify", "--quiet", "refs/stash"], sub)) ||
			(
				await git(
					[
						"rev-list",
						"--max-count=1",
						"HEAD",
						"--branches",
						"--reflog",
						"--not",
						"--remotes",
					],
					sub,
				)
			).trim()
		)
			return { reason: "unpushed", detail: `commits in ${rel} not pushed` };
		project ??= await projectOf(dir, opts);
		const found =
			(await ignored(path, env, isOurs, project && join(project, rel))) ??
			(await hidden(path, env, isOurs));
		if (found) return found;
	}
	return null;
}

/**
 * What deleting `dir` would lose, or null. Throws when git cannot say, and a caller about to delete
 * takes that as something. `isOurs` names files PrismaLens itself wrote in it.
 */
export async function workWith(
	dir: string,
	env: Record<string, string>,
	made: Made | null,
	isOurs: (path: string) => boolean = () => false,
): Promise<Work | null> {
	const edited = await edits(dir, env, made);
	if (edited || !(await exists(join(dir, ".git")))) return edited;
	const found =
		(await unpushed(dir, env, made)) ?? (await hidden(dir, env, isOurs));
	// Until its setup ends nobody worked in it, so the ignored files are the setup's.
	if (found || made?.ready === false) return found;
	return ignored(dir, env, isOurs);
}
