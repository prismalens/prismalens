#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A test that reads a real file's time stamp pins it first with utimes, or it passes or fails by the
// clock's tick: a same-size edit kept its mtime and the test passed on one runner only (#1371, #1372).
//   node scripts/check-real-mtimes.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = ["*.test.*", "*.spec.*"];
/** A call that reads the real file system's stat record. */
const REAL_STAT = /\b(?:fs\.|fsp\.|promises\.)?(?:l|f)?stat(?:Sync)?\(/;
const TIME_FIELD = /\.(?:mtime|ctime|atime|birthtime)(?:Ms|Ns)?\b/;
const PINS = /\b(?:l|f)?utimes(?:Sync)?\(/;

/**
 * The lines of a test's source that read a time field of a real stat, when the file pins none.
 * @param {string} text
 * @returns {number[]}
 */
export function unpinnedReads(text) {
	if (PINS.test(text) || !REAL_STAT.test(text)) return [];
	return text
		.split("\n")
		.flatMap((l, i) => (TIME_FIELD.test(l) ? [i + 1] : []));
}

function main() {
	const files = execFileSync("git", ["ls-files", "--", ...TESTS], {
		cwd: ROOT,
		encoding: "utf8",
	})
		.split("\n")
		.filter((f) => /\.(m?[jt]sx?)$/.test(f));
	const bad = files.flatMap((f) =>
		unpinnedReads(readFileSync(join(ROOT, f), "utf8")).map((l) => `${f}:${l}`),
	);
	for (const b of bad)
		console.error(`${b}: reads a real file time stamp the test never pins`);
	if (bad.length) {
		console.error(
			`\n${bad.length} read(s) of a real mtime, ctime or atime. Set it first with utimesSync(file, t, t) and compare against t.`,
		);
		process.exitCode = 1;
	} else console.log("real-mtimes: every test pins the file times it reads");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
