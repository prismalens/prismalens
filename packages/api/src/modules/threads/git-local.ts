// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv } from "../../core/harness/git-env.js";
import {
	GIT_TIMEOUT_MS,
	GitSpawnError,
	spawnGit,
} from "../../core/harness/git-spawn.js";

export class LocalRefusal extends Error {
	constructor(
		readonly reason: string,
		detail = "",
	) {
		super(reason + detail);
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
	files: string[];
	revision: string;
	message: string;
}

async function snapshot(cwd: string, selection?: Selection) {
	const dir = await mkdtemp(join(tmpdir(), "pl-index-"));
	const index = join(dir, "index");
	const git = (args: string[], input?: string) =>
		localGit(cwd, args, input, index);
	try {
		const branch = (await localGit(cwd, ["branch", "--show-current"])).trim();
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
			try {
				await git(["commit", "-F", "-"], selection.message);
			} catch (e) {
				if (e instanceof GitSpawnError)
					throw new LocalRefusal(
						"Git declined the commit. Check your identity, hooks and signing.",
						e.stderr,
					);
				throw e;
			}
			await localGit(
				cwd,
				["reset", "-q", ...paths],
				selection.files.join("\0") + "\0",
			).catch(() => {
				throw new LocalRefusal(
					"Committed. Check git status before updating the index.",
				);
			});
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
