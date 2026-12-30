#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Installed databases record each migration's checksum, so once the base ref's history.json says
// `frozen`, a migration that existed at the merge base may not be deleted, edited or renamed, and a
// new one must be later than the newest on the base ref as it is now, or the runner refuses to start.
//   node scripts/check-migration-history.mjs [baseRef]   (default: the PR's base in CI, else origin/main)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SCHEMA_DIR = "packages/@prismalens/database/prisma/sqlite/schema";
export const MARKER =
	"packages/@prismalens/database/prisma/sqlite/history.json";

/**
 * Files inside a migration directory that the merge base had and HEAD lost or changed.
 * @param {Map<string, string>} base path â†’ blob id at the merge base
 * @param {Map<string, string>} head path â†’ blob id at HEAD
 * @returns {{ path: string, change: "deleted" | "edited" }[]}
 */
export function changedHistory(base, head) {
	return [...base]
		.filter(
			([path]) =>
				path.startsWith(`${SCHEMA_DIR}/`) &&
				path.slice(SCHEMA_DIR.length + 1).includes("/"),
		)
		.flatMap(([path, blob]) => {
			const now = head.get(path);
			if (now === undefined) return [{ path, change: "deleted" }];
			return now === blob ? [] : [{ path, change: "edited" }];
		})
		.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Migrations the base ref lacks that are not later than its newest one. The same time counts as
 * misplaced: the rest of the name would decide the order.
 * @param {string[]} base migration names on the base ref
 * @param {string[]} head migration names here
 */
export function misplacedMigrations(base, head) {
	const time = (name) => name.split("_")[0];
	const newest = [...base].sort().at(-1);
	if (newest === undefined) return { newest, misplaced: [] };
	return {
		newest,
		misplaced: head
			.filter((name) => !base.includes(name))
			.filter((name) => name < newest || time(name) === time(newest))
			.sort(),
	};
}

/**
 * Whether the marker's JSON text freezes the history; a missing marker does not.
 * @param {string | null} text
 */
export function isFrozen(text) {
	if (text === null) return false;
	return JSON.parse(text).frozen === true;
}

const git = (args) =>
	execFileSync("git", args, {
		cwd: ROOT,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
const tryGit = (args) => {
	try {
		return git(args);
	} catch {
		return null;
	}
};

function main() {
	const ref =
		process.argv[2] ??
		(process.env.GITHUB_BASE_REF
			? `origin/${process.env.GITHUB_BASE_REF}`
			: "origin/main");
	if (
		tryGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === null
	) {
		if (process.env.GITHUB_BASE_REF) {
			console.error(
				`migration-history: ${ref} is not available here, so nothing was checked`,
			);
			process.exitCode = 1;
		} else
			console.log(`migration-history: ${ref} is not available here; skipped`);
		return;
	}
	if (!isFrozen(tryGit(["show", `${ref}:${MARKER}`]))) {
		console.log(
			`migration-history: not frozen on ${ref}; migrations may still change`,
		);
		return;
	}
	const mergeBase = git(["merge-base", ref, "HEAD"]).trim();
	const base = new Map(
		git(["ls-tree", "-r", mergeBase, "--", SCHEMA_DIR])
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [meta, path] = line.split("\t");
				return [path, meta.split(" ")[2]];
			}),
	);
	const head = new Map(
		[...base.keys()]
			.filter((path) => existsSync(join(ROOT, path)))
			.map((path) => [
				path,
				git(["hash-object", "--no-filters", "--", path]).trim(),
			]),
	);
	// Only the final 0.6.0 cut may replace the experimental schema. Both trees
	// are pinned so the exception expires as soon as the base takes the cut.
	const experimental = "283eef599954785e6225f5299c068204429ce53f";
	const baseline = "931e41d00cce2c8406a0b586f6135bb8ce165c49";
	const tree = (rev) => git(["rev-parse", `${rev}:${SCHEMA_DIR}`]).trim();
	const sql = `${SCHEMA_DIR}/20261231000000_baseline_060/migration.sql`;
	if (
		tree(mergeBase) === experimental &&
		tree(ref) === experimental &&
		tree("HEAD") === baseline &&
		git(["status", "--porcelain", "--", SCHEMA_DIR]) === "" &&
		git(["hash-object", "--no-filters", "--", sql]).trim() ===
			git(["rev-parse", `HEAD:${sql}`]).trim()
	) {
		console.log("migration-history: verified the final 0.6.0 baseline");
		return;
	}
	const bad = changedHistory(base, head);
	for (const b of bad) console.error(`${b.path}: ${b.change} after the freeze`);
	if (bad.length) {
		console.error(
			`\n${bad.length} frozen migration file(s) changed. Installed databases recorded them; add a new migration instead (docs/contributing/migrations.md).`,
		);
		process.exitCode = 1;
	}
	const onBase = git(["ls-tree", "-d", "--name-only", `${ref}:${SCHEMA_DIR}`])
		.split("\n")
		.filter(Boolean);
	const here = readdirSync(join(ROOT, SCHEMA_DIR), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name);
	const { newest, misplaced } = misplacedMigrations(onBase, here);
	for (const name of misplaced)
		console.error(
			`${SCHEMA_DIR}/${name}: not later than ${newest}, the newest on ${ref}; rename it to a later time`,
		);
	if (misplaced.length) process.exitCode = 1;
	if (!bad.length && !misplaced.length)
		console.log(`migration-history: every migration on ${ref} is unchanged`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
