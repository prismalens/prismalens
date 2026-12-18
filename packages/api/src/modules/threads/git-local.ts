// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rename, rm } from "@prismalens/config/held-files";
import { copyIndex } from "../../core/harness/copy-index.js";
import { gitEnv } from "../../core/harness/git-env.js";
import {
	GIT_TIMEOUT_MS,
	GitSpawnError,
	spawnGit,
} from "../../core/harness/git-spawn.js";

export class LocalRefusal extends Error {
	constructor(readonly reason: string) {
		super(reason);
	}
}

export async function localGit(
	cwd: string,
	args: string[],
	input?: string,
	index?: string,
) {
	const env = gitEnv({ source: "machine" });
	if (index) env.GIT_INDEX_FILE = index;
	return (
		await spawnGit(["--literal-pathspecs", ...args], {
			cwd,
			env,
			input,
			timeoutMs: GIT_TIMEOUT_MS,
		})
	).stdout;
}

export async function createBranch(cwd: string, branch: string) {
	const checked = (
		await localGit(cwd, ["check-ref-format", "--branch", branch])
	).trim();
	if (!branch || checked !== branch)
		throw new Error("Choose a valid branch name.");
	await localGit(cwd, ["switch", "-c", branch]);
}

interface Selection {
	branch?: string;
	files: string[];
	revision: string;
	message: string;
}

async function snapshot(cwd: string, selection?: Selection) {
	const staged = () => localGit(cwd, ["ls-files", "--stage", "-z"]);
	const before = selection ? await staged() : "";
	const dir = await mkdtemp(join(tmpdir(), "pl-index-"));
	const index = join(dir, "index");
	const git = (args: string[], input?: string) =>
		localGit(cwd, args, input, index);
	try {
		let branch = (await localGit(cwd, ["branch", "--show-current"])).trim();
		const head = (
			await localGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(
				(e: unknown) => {
					if (e instanceof GitSpawnError && e.exitCode === 1) return "";
					throw e;
				},
			)
		).trim();
		if (await localGit(cwd, ["ls-files", "-u"]))
			throw new LocalRefusal("Resolve conflicting files first.");
		if (selection) {
			const merge = await localGit(cwd, [
				"rev-parse",
				"--verify",
				"--quiet",
				"MERGE_HEAD",
			]).catch((e: unknown) => {
				if (e instanceof GitSpawnError && e.exitCode === 1) return "";
				throw e;
			});
			if (merge)
				throw new LocalRefusal(
					"Finish the merge before committing selected files.",
				);
		}
		if (head) await git(["read-tree", head]);
		// Freeze the reviewed content in a separate index. Other staged files stay in the user's index.
		await git(["add", "-A", "--", "."]);
		const files = (
			await git(["diff", "--cached", "--no-renames", "--name-only", "-z"])
		)
			.split("\0")
			.filter(Boolean);
		const tree = await git(["write-tree"]);
		const revision = createHash("sha256")
			.update(JSON.stringify([head, branch, tree]))
			.digest("hex");
		const message = files.length
			? "Update " +
				files.slice(0, 3).join(", ") +
				(files.length > 3 ? " and more" : "")
			: "";
		if (selection) {
			const selected = new Set(selection.files);
			const omitted = files.filter((f) => !selected.has(f));
			if (
				!selected.size ||
				selected.size !== files.length - omitted.length ||
				selection.revision !== revision
			)
				throw new LocalRefusal(
					"The files changed. Review them again before committing.",
				);
			const paths = ["--pathspec-from-file=-", "--pathspec-file-nul"];
			if (omitted.length)
				await git(["reset", "-q", ...paths], omitted.join("\0") + "\0");
			const messageFile = join(dir, "COMMIT_EDITMSG");
			const hook = (name: string, ...args: string[]) =>
				git(["hook", "run", "--ignore-missing", name, "--", ...args]);
			const reviewed = await git(["write-tree"]);
			let commit: string;
			try {
				await hook("pre-commit");
				await writeFile(messageFile, selection.message + "\n");
				await hook("prepare-commit-msg", messageFile, "message");
				await hook("commit-msg", messageFile);
				const produced = (await git(["write-tree"])).trim();
				const outside = new Set<string>();
				const checkPaths = async (from: string, to: string) => {
					if (from.trim() === to.trim()) return;
					const changed = await git([
						"diff-tree",
						"--no-renames",
						"--name-only",
						"-r",
						"-z",
						from.trim(),
						to.trim(),
					]);
					for (const path of changed.split("\0"))
						if (path && !selected.has(path)) outside.add(path);
				};
				await checkPaths(reviewed, produced);
				// Compare the worktree separately so an unstaged write outside the selection also stops the commit.
				await git(["read-tree", tree.trim()]);
				await git(["add", "-A", "--", "."]);
				await checkPaths(tree, await git(["write-tree"]));
				if (outside.size)
					throw new LocalRefusal(
						"A Git hook changed unselected files: " +
							[...outside].join(", ") +
							". Review the files again.",
					);
				await git(["read-tree", produced]);
				const sign = await git(["config", "--bool", "commit.gpgSign"]).catch(
					(e: unknown) => {
						if (e instanceof GitSpawnError && e.exitCode === 1) return "";
						throw e;
					},
				);
				commit = (
					await git(
						[
							"commit-tree",
							produced,
							...(head ? ["-p", head] : []),
							...(sign.trim() === "true" ? ["-S"] : []),
						],
						await readFile(messageFile, "utf8"),
					)
				).trim();
			} catch (e) {
				if (e instanceof GitSpawnError)
					throw new LocalRefusal(
						"Git declined the commit. Check your identity, hooks and signing. " +
							e.stderr,
					);
				throw e;
			}
			if (!branch) {
				if (!selection.branch)
					throw new LocalRefusal("Enter a branch name before committing.");
				if (
					(await localGit(cwd, ["branch", "--show-current"])).trim() ||
					(await localGit(cwd, ["rev-parse", "HEAD"])).trim() !== head
				)
					throw new LocalRefusal("The branch changed. Review the files again.");
				await createBranch(cwd, selection.branch);
				branch = selection.branch;
			}
			// Prepare the real index under Git's lock, then advance the ref only from the reviewed parent.
			const live = resolve(
				cwd,
				(await localGit(cwd, ["rev-parse", "--git-path", "index"])).trim(),
			);
			const lock = live + ".lock";
			await (await open(lock, "wx")).close();
			let installed = false;
			try {
				const selectedEntries = (entries: string) =>
					entries
						.split("\0")
						.filter((x) => selected.has(x.slice(x.indexOf("\t") + 1)))
						.join("\0");
				if (
					selectedEntries(before) !== selectedEntries(await staged()) ||
					(await localGit(cwd, ["branch", "--show-current"])).trim() !== branch
				)
					throw new LocalRefusal(
						"The branch or staged files changed. Review them again.",
					);
				try {
					await copyIndex(live, lock);
				} catch (e) {
					if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
					await copyIndex(index, lock);
				}
				await localGit(
					cwd,
					["reset", "-q", ...paths, commit],
					selection.files.join("\0") + "\0",
					lock,
				);
				await localGit(cwd, [
					"update-ref",
					"-m",
					"commit: " + selection.message.split("\n")[0],
					"HEAD",
					commit,
					head || "0".repeat(commit.length),
				]).catch(() => {
					throw new LocalRefusal("The branch changed. Review the files again.");
				});
				await rename(lock, live).catch(() => {
					throw new LocalRefusal(
						"Committed. Check git status before updating the index.",
					);
				});
				installed = true;
			} finally {
				if (!installed) await rm(lock, { force: true });
			}
			await localGit(cwd, [
				"hook",
				"run",
				"--ignore-missing",
				"post-commit",
			]).catch(() => {});
		}
		return { files, revision, branch, message, head };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export function gitPreview(cwd: string) {
	return snapshot(cwd);
}
export async function commitFiles(cwd: string, input: Selection) {
	await snapshot(cwd, input);
}

export async function compareTips(cwd: string, local: string, remote: string) {
	const commits = await localGit(cwd, [
		"log",
		"--left-right",
		"--oneline",
		"--max-count=100",
		local + "..." + remote,
	]);
	const files = (
		await localGit(cwd, ["diff", "--name-only", "-z", local, remote])
	)
		.split("\0")
		.filter(Boolean);
	return {
		message: local === remote ? "The branch tips match." : "Branch comparison",
		comparison: { local, remote, commits, files },
	};
}

async function mergeIdentity(cwd: string) {
	const mergeHead = (
		await localGit(cwd, [
			"rev-parse",
			"--verify",
			"--quiet",
			"MERGE_HEAD",
		]).catch((e: unknown) => {
			if (e instanceof GitSpawnError && e.exitCode === 1) return "";
			throw e;
		})
	).trim();
	if (!mergeHead) return {};
	// Git recreates MERGE_HEAD for each merge, even when the parents are identical.
	const path = (
		await localGit(cwd, ["rev-parse", "--git-path", "MERGE_HEAD"])
	).trim();
	const info = await stat(resolve(cwd, path), { bigint: true });
	const mergeAttempt = createHash("sha256")
		.update(
			[info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs].join(
				"/",
			),
		)
		.digest("hex");
	return { mergeHead, mergeAttempt };
}

export async function conflictsOf(cwd: string) {
	const conflicts = (
		await localGit(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"])
	)
		.split("\0")
		.filter(Boolean);
	if (!conflicts.length)
		throw new LocalRefusal("No unresolved files. Refresh the thread.");
	return {
		message: "Resolve conflicts",
		conflicts,
		...(await mergeIdentity(cwd)),
	};
}

export async function abortUpdate(
	cwd: string,
	sha: string,
	mergeHead: string,
	mergeAttempt: string,
) {
	const current = await mergeIdentity(cwd);
	if (
		current.mergeHead !== mergeHead ||
		!mergeAttempt ||
		current.mergeAttempt !== mergeAttempt ||
		(await localGit(cwd, ["rev-parse", "ORIG_HEAD"])).trim() !== sha
	)
		throw new LocalRefusal("The merge changed. Review the current conflicts.");
	await localGit(cwd, ["merge", "--abort"]);
	return { message: "Merge aborted." };
}

export async function mergeBase(
	cwd: string,
	branch: string,
	sha: string,
	base: string,
	remote: string,
) {
	if (await localGit(cwd, ["status", "--porcelain", "-z"]))
		throw new LocalRefusal("Commit or stash your changes before updating.");
	if (
		(await localGit(cwd, ["branch", "--show-current"])).trim() !== branch ||
		(await localGit(cwd, ["rev-parse", "HEAD"])).trim() !== sha
	)
		throw new LocalRefusal("The branch changed. Review the new commits.");
	try {
		await localGit(cwd, [
			"merge",
			"--no-edit",
			"--no-autostash",
			"--no-overwrite-ignore",
			"-m",
			"Merge " + base + " into " + branch,
			remote,
		]);
		return {
			message:
				(await localGit(cwd, ["rev-parse", "HEAD"])).trim() === sha
					? "Already up to date."
					: "Updated from " + base + ".",
		};
	} catch (e) {
		if (e instanceof GitSpawnError) {
			try {
				return await conflictsOf(cwd);
			} catch {
				throw new LocalRefusal(
					"Git could not finish the merge. Check git status and your merge hooks.",
				);
			}
		}
		throw e;
	}
}
