// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The panel's diff read (#973), out of the source's git objects: a path that
 * stays inside the repository, and only a commit pair recorded at run start.
 */
import {
	CommitShaSchema,
	isSafeRepoPath,
	RUN_DIFF_MAX_BYTES,
	type RunComparison,
	type RunDiff,
	type RunDiffFile,
	type RunWorkspace,
} from "@prismalens/contracts";
import { gitEnv } from "../../core/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	spawnGit,
} from "../../core/harness/git-spawn.js";
import { EvidenceRequestRefused, objectDirFor } from "./evidence-blob.js";

const READ_TIMEOUT_MS = 30_000;
// Git for Windows takes "/dev/null" as its null file and refuses os.devNull.
const NULL_FILE = "/dev/null";

/**
 * No config but ours: no system or global file, and the repo's own diff
 * drivers, textconv and submodule expansion overridden on the command line
 * (#973 OBJ-007), so a diff never runs a program or opens another repository.
 */
const LOCKED = [
	"-c",
	"diff.external=",
	"-c",
	"diff.submodule=short",
	"-c",
	`core.attributesFile=${NULL_FILE}`,
	"-c",
	"core.quotePath=false",
	"--no-replace-objects",
];

function gitIn(
	args: string[],
	cwd: string,
	timeoutMs = READ_TIMEOUT_MS,
	signal?: AbortSignal,
) {
	return spawnGit([...LOCKED, ...args], {
		cwd,
		timeoutMs,
		...(signal ? { signal } : {}),
		env: {
			...gitEnv({ source: "none" }),
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: NULL_FILE,
			GIT_LITERAL_PATHSPECS: "1",
		},
	});
}

const git = (args: string[], cwd: string, timeoutMs = READ_TIMEOUT_MS) =>
	gitIn(args, cwd, timeoutMs);

async function usable(dir: string | null): Promise<string | null> {
	if (!dir) return null;
	try {
		await git(["rev-parse", "--git-dir"], dir, GIT_PROBE_TIMEOUT_MS);
		return dir;
	} catch {
		return null;
	}
}

async function hasCommit(dir: string, sha: string): Promise<boolean> {
	try {
		await git(["cat-file", "-e", `${sha}^{commit}`], dir);
		return true;
	} catch {
		return false;
	}
}

type Run = (args: string[]) => ReturnType<typeof gitIn>;

async function tagAt(git: Run, sha: string): Promise<string | null> {
	const { stdout } = await git([
		"tag",
		"--points-at",
		sha,
		"--sort=-creatordate",
	]);
	return stdout.split("\n").find(Boolean) ?? null;
}

async function kindOf(git: Run, sha: string) {
	const { stdout } = await git(["rev-list", "--parents", "-n", "1", sha]);
	return stdout.trim().split(" ").length > 2 ? "merge" : "commit";
}

/**
 * The pair the panel may diff, recorded at run start (#973 OBJ-001/002):
 * the head's newest tag against the tag before it; else the head against its
 * first parent. Each end keeps the word for what it is.
 */
export async function compareFor(
	dir: string,
	repo: string,
	head: string,
	signal?: AbortSignal,
): Promise<RunComparison | null> {
	try {
		return await pairFor(dir, repo, head, signal);
	} catch (error) {
		// Out of time or cancelled: the run goes on without a comparison (#975 OBJ-014).
		if (signal?.aborted) return null;
		throw error;
	}
}

async function pairFor(
	dir: string,
	repo: string,
	head: string,
	signal?: AbortSignal,
): Promise<RunComparison | null> {
	signal?.throwIfAborted();
	const git = (args: string[]) => gitIn(args, dir, READ_TIMEOUT_MS, signal);
	const between = async (base: string, tip: string) =>
		Number(
			(await git(["rev-list", "--count", `${base}..${tip}`])).stdout.trim(),
		);
	const tag = await tagAt(git, head);
	if (tag) {
		try {
			const { stdout } = await git([
				"describe",
				"--tags",
				"--abbrev=0",
				`${head}^`,
			]);
			const prevTag = stdout.trim();
			const base = (
				await git(["rev-list", "-n", "1", `refs/tags/${prevTag}`])
			).stdout.trim();
			if (CommitShaSchema.safeParse(base).success)
				return {
					repo,
					head,
					headKind: "tag",
					headName: tag,
					base,
					baseKind: "tag",
					baseName: prevTag,
					between: await between(base, head),
				};
		} catch {
			// No earlier tag: the parent below.
		}
	}

	let parent: string;
	try {
		parent = (await git(["rev-parse", "--verify", `${head}^1`])).stdout.trim();
	} catch {
		return null;
	}
	return {
		repo,
		head,
		headKind: tag ? "tag" : await kindOf(git, head),
		headName: tag,
		base: parent,
		baseKind: await kindOf(git, parent),
		baseName: null,
		between: 1,
	};
}

function numstat(out: string): RunDiffFile[] {
	// -z numstat: "add\tdel\tpath\0", or "add\tdel\t\0old\0new\0" for a rename.
	const parts = out.split("\0");
	const files: RunDiffFile[] = [];
	for (let i = 0; i < parts.length; i++) {
		const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i] ?? "");
		if (!m) continue;
		const [, a, d, path] = m as unknown as [string, string, string, string];
		const counts = {
			additions: a === "-" ? null : Number(a),
			deletions: d === "-" ? null : Number(d),
		};
		if (path === "") {
			const oldPath = parts[++i] ?? "";
			const newPath = parts[++i] ?? "";
			files.push({ path: newPath, oldPath, ...counts });
		} else files.push({ path, oldPath: null, ...counts });
	}
	return files;
}

/** The recorded pair at `pair`, narrowed to `path` when given. */
export async function readRunDiff(
	workspace: RunWorkspace | null,
	pair: number,
	path: string | undefined,
	opts: { mirrorRoot?: string } = {},
): Promise<RunDiff> {
	if (path !== undefined && !isSafeRepoPath(path))
		throw new EvidenceRequestRefused("Not a path this run can read");
	const comparison = workspace?.compare?.[pair];
	const repo = comparison
		? workspace?.repos.find((r) => r.name === comparison.repo)
		: undefined;
	if (!comparison || !repo)
		throw new EvidenceRequestRefused("This run recorded no such comparison");
	const dir = await usable(objectDirFor(repo, opts.mirrorRoot));
	if (!dir)
		return { state: "unavailable", comparison, reason: "source-removed" };
	if (
		!(await hasCommit(dir, comparison.base)) ||
		!(await hasCommit(dir, comparison.head))
	)
		return { state: "unavailable", comparison, reason: "commit-gone" };
	const range = [
		"--src-prefix=a/",
		"--dst-prefix=b/",
		"--no-ext-diff",
		"--no-textconv",
		"--submodule=short",
		"--no-color",
		"-M",
		comparison.base,
		comparison.head,
		"--",
		...(path ? [path] : []),
	];
	const files = numstat(
		(await git(["diff", "--numstat", "-z", ...range], dir)).stdout,
	);
	try {
		const { stdout } = await git(["diff", ...range], dir);
		if (Buffer.byteLength(stdout) > RUN_DIFF_MAX_BYTES)
			return {
				state: "ok",
				comparison,
				files,
				patch: null,
				omitted: "too-large",
			};
		return { state: "ok", comparison, files, patch: stdout, omitted: null };
	} catch {
		// Past spawnGit's own output cap.
		return {
			state: "ok",
			comparison,
			files,
			patch: null,
			omitted: "too-large",
		};
	}
}
