// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The bare copy PrismaLens keeps of a git URL, and what its remote has. */
import { access, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { personEnv } from "../own-env.js";
import { git, gitEnv, lines } from "./git.js";

export const MIRROR_TIPS = "prismalens-upstream-tips";

export async function isManagedMirror(dir: string): Promise<boolean> {
	try {
		const config = await readFile(join(dir, "config"), "utf8");
		await access(join(dir, "HEAD"));
		return (
			/^\s*mirror\s*=\s*true\s*$/m.test(config) &&
			/never-push(?:-use-pl-pr-create)?:\/\/prismalens/.test(config)
		);
	} catch {
		return false;
	}
}

/** Whether the remote has every commit of `revs`; one git call however many there are. */
export async function pushed(
	common: string,
	opts: Parameters<typeof git>[1],
	revs = ["HEAD"],
) {
	const args = ["rev-list", "--max-count=1"];
	if (!(await isManagedMirror(common)))
		return !(await git([...args, ...revs, "--not", "--remotes"], opts)).trim();
	const file = join(common, MIRROR_TIPS);
	if (!(await lstat(file).catch(() => null))?.isFile()) return false;
	const tips = (await readFile(file, "utf8")).split(/\r?\n/).filter(Boolean);
	if (
		!tips.length ||
		tips.some((tip) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip))
	)
		return false;
	// A push from a thread moves the tracking ref at once; the recorded tips wait for the next fetch.
	const tracked = ["--not", "--remotes=origin", "--not"];
	const input = [...revs, ...tips.map((tip) => `^${tip}`), ""].join("\n");
	return !(
		await git([...args, ...tracked, "--stdin"], { ...opts, input })
	).trim();
}

/** A copy's branches as its clone brought them, one `<sha> <ref>` a line. */
export const MIRROR_CLONED = "prismalens-cloned-heads";

/**
 * A stash, or a branch commit its remote does not have, in a copy about to be deleted. A branch
 * still as the clone brought it is the remote's, even after the remote deleted it. Throws when git cannot say.
 */
export async function mirrorHoldsWork(
	mirror: string,
	signal?: AbortSignal,
): Promise<boolean> {
	const opts = {
		cwd: mirror,
		env: gitEnv(personEnv()),
		...(signal ? { signal } : {}),
	};
	const refs = await lines(
		[
			"for-each-ref",
			"--format=%(objectname) %(refname)",
			"refs/stash",
			"refs/heads",
		],
		opts,
	);
	const file = join(mirror, MIRROR_CLONED);
	const cloned = new Set(
		(
			await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return "";
				throw error;
			})
		).split(/\r?\n/),
	);
	if (refs.some((ref) => ref.endsWith(" refs/stash"))) return true;
	const own = refs
		.filter((ref) => !cloned.has(ref))
		.map((ref) => ref.slice(0, ref.indexOf(" ")));
	return own.length > 0 && !(await pushed(mirror, opts, own));
}
