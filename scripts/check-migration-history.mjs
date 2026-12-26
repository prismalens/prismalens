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
 * @param {Map<string, string>} base path → blob id at the merge base
 * @param {Map<string, string>} head path → blob id at HEAD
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
 * Pre-release builds already recorded these files, by blob id, so they keep their names although
 * the base has a later one. The list goes when 0.6.0 ships.
 */
const RECORDED_EARLY = new Map([
	["20261224020000_tool_clients", "c30062c7632ccec51887f762e374fdf0aa404914"],
	["20261224030000_thread_batches", "53f8b0f3bdff5adb9454bb4b609c12aac30d7667"],
	["20261224040000_cron_fires", "4f9e242aaceb4745e4fc382c75b7a4eeb73c1135"],
	["20261224050000_thread_reports", "ffd6e4c8fe0874c4a81246307eb5d1e63003a095"],
	[
		"20261224060000_thread_commands",
		"41bf103e542f486e3609a77d8eecc5ffe6bf6a0f",
	],
	["20261225000000_message_queue", "e8dc6cd871266a0af51a73cbc3b1134f080daa18"],
	["20261225130000_queue_hold", "d065282d27f80ee345b5ba7da40a7923dd5ac730"],
]);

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
			.filter((name) => !base.includes(name) && !RECORDED_EARLY.has(name))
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
	const differs = here.filter((name) => {
		const recorded = RECORDED_EARLY.get(name);
		if (!recorded || onBase.includes(name)) return false;
		const path = `${SCHEMA_DIR}/${name}/migration.sql`;
		return (
			tryGit(["hash-object", "--no-filters", "--", path])?.trim() !== recorded
		);
	});
	for (const name of differs)
		console.error(
			`${SCHEMA_DIR}/${name}/migration.sql: not the file pre-release builds recorded; restore it byte for byte`,
		);
	for (const name of misplaced)
		console.error(
			`${SCHEMA_DIR}/${name}: not later than ${newest}, the newest on ${ref}; rename it to a later time`,
		);
	if (misplaced.length || differs.length) process.exitCode = 1;
	if (!bad.length && !misplaced.length && !differs.length)
		console.log(`migration-history: every migration on ${ref} is unchanged`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
