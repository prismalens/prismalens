// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Files a clean filter rewrites before Git stores them (Git LFS, git-crypt). Their blob is not
 * the file's bytes: running the filter would run a program the repo's config names, and copying
 * the bytes would keep a decrypted secret or a large binary. So the state is Git's own view: the
 * checkout's index entry while the file's stat still matches it, else a stand-in naming its hash.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import * as clock from "../../host/clock.js";
import { rm } from "../../host/config/held-files.js";

/** git on a GIT_DIR of ours over the worktree, with no filter configured. */
export type FilterGit = (
	args: string[],
	o?: { input?: string; index?: string },
) => Promise<string>;

const zlist = (paths: Iterable<string>) => `${[...paths].join("\0")}\0`;

/** The paths one of `drivers` rewrites, each with its driver. */
export async function filteredBy(
	git: FilterGit,
	drivers: ReadonlySet<string>,
	paths: readonly string[],
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (!drivers.size || !paths.length) return out;
	const f = (
		await git(["check-attr", "-z", "--stdin", "filter"], {
			input: zlist(paths),
		})
	).split("\0");
	for (let i = 0; i + 2 < f.length; i += 3)
		if (drivers.has(f[i + 2] as string))
			out.set(f[i] as string, f[i + 2] as string);
	return out;
}

/** The checkout's index: `mode blob` of each wanted path whose file still has the recorded stat. */
async function cleanEntries(
	git: FilterGit,
	index: string,
	scratch: string,
	want: ReadonlyMap<string, string>,
): Promise<{ modes: Map<string, string>; clean: Map<string, string> }> {
	const modes = new Map<string, string>();
	const clean = new Map<string, string>();
	const copy = join(scratch, "index");
	try {
		await copyFile(index, copy);
		// A later index time makes Git compare stat alone: its racy check would hash unfiltered bytes.
		const later = clock.now() / 1000 + 86_400;
		await utimes(copy, later, later);
		const [listed, changed] = await Promise.all([
			git(["ls-files", "-s", "-z"], { index: copy }),
			git(["diff-files", "--name-only", "-z", "--ignore-submodules=all"], {
				index: copy,
			}),
		]);
		const dirty = new Set(changed.split("\0"));
		const found = new Map<string, string>();
		for (const row of listed.split("\0")) {
			const m = /^(100644|100755) ([0-9a-f]+) 0\t([\s\S]+)$/.exec(row);
			if (!m || !want.has(m[3] as string)) continue;
			modes.set(m[3] as string, m[1] as string);
			if (!dirty.has(m[3] as string)) found.set(m[3] as string, m[2] as string);
		}
		if (!found.size) return { modes, clean };
		// An entry naming an object the repo lacks would fail the tree it is put in.
		const present = new Set(
			(
				await git(["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
					input: `${[...found.values()].join("\n")}\n`,
				})
			)
				.split("\n")
				.filter((l) => l.endsWith(" blob"))
				.map((l) => l.split(" ")[0]),
		);
		for (const [p, oid] of found) if (present.has(oid)) clean.set(p, oid);
	} catch {
		// No index, or one a copy can't be read from: every file is described by its hash.
	}
	return { modes, clean };
}

const HASHES_MAX = 2_000;
/** A large file's hash, while its size and times hold: a diff is polled. */
const hashes = new Map<string, { stamp: string; sha: string }>();

async function sha256Of(file: string, stamp: string, signal?: AbortSignal) {
	const hit = hashes.get(file);
	if (hit?.stamp === stamp) return hit.sha;
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash, { signal });
	const sha = hash.digest("hex");
	if (hashes.size >= HASHES_MAX) hashes.clear();
	hashes.set(file, { stamp, sha });
	return sha;
}

/** What the store keeps for a changed file: LFS's own pointer, or a note no filter would write. */
const standIn = (driver: string, sha: string, size: number) =>
	driver === "lfs"
		? `version https://git-lfs.github.com/spec/v1\noid sha256:${sha}\nsize ${size}\n`
		: `PrismaLens keeps no copy of this file: the ${driver} filter rewrites it.\nsha256 ${sha}\nsize ${size}\n`;

/**
 * Each filtered path's `mode blob`, or `absent`. `write` puts the stand-ins in the store.
 * Callers have checked that no path is a link.
 */
export async function filteredStates(
	git: FilterGit,
	o: {
		root: string;
		/** The checkout's own index file, only read. */
		index: string | null;
		/** A folder of ours for the index copy and the stand-ins. */
		parent: string;
		paths: ReadonlyMap<string, string>;
		fileMode: boolean;
		write: boolean;
		signal?: AbortSignal;
	},
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (!o.paths.size) return out;
	const scratch = await mkdtemp(join(o.parent, "pl-filtered-"));
	try {
		const { modes, clean } = o.index
			? await cleanEntries(git, o.index, scratch, o.paths)
			: { modes: new Map<string, string>(), clean: new Map<string, string>() };
		const noted: { path: string; mode: string; file: string }[] = [];
		for (const [path, driver] of o.paths) {
			const at = join(o.root, path);
			const st = await lstat(at).catch((e: NodeJS.ErrnoException) => {
				if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
				throw e;
			});
			if (!st?.isFile()) {
				out.set(path, "absent");
				continue;
			}
			const mode = o.fileMode
				? st.mode & 0o111
					? "100755"
					: "100644"
				: (modes.get(path) ?? "100644");
			const oid = clean.get(path);
			if (oid) {
				out.set(path, `${mode} ${oid}`);
				continue;
			}
			const sha = await sha256Of(
				at,
				`${st.size} ${st.mtimeMs} ${st.ctimeMs} ${st.ino}`,
				o.signal,
			);
			const file = join(scratch, `${noted.length}`);
			await writeFile(file, standIn(driver, sha, st.size));
			noted.push({ path, mode, file });
		}
		if (noted.length) {
			const oids = (
				await git(
					[
						"hash-object",
						...(o.write ? ["-w"] : []),
						"--no-filters",
						"--stdin-paths",
					],
					{
						input: `${noted.map((n) => n.file.replaceAll("\\", "/")).join("\n")}\n`,
					},
				)
			)
				.trim()
				.split("\n");
			for (const [i, n] of noted.entries())
				out.set(n.path, `${n.mode} ${(oids[i] as string).trim()}`);
		}
		return out;
	} finally {
		await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
	}
}
