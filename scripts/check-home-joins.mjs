#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A writer that joins a path onto the home itself can write before `home.json` exists; every
// path inside the home comes from `homeTree` (`apps/runtime/src/host/config`), which opens it first.
//   node scripts/check-home-joins.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The config package defines the layout; the logger's default mirrors its `logs` default. */
const OWNERS = [
	/^apps\/runtime\/src\/host\/config\//,
	/^apps\/runtime\/src\/host\/logger\/core\/logger\.ts$/,
];
const HOME = String.raw`(?:\w+\.)?(?:getAppDataDir|ensureAppDataDir)\(\s*\)|homePaths\(\s*\)\.home`;
/** `join(H, …)`, `path.resolve(H, …)`: a sub-path built on the home, on one line or across several. */
const RAW_JOIN = new RegExp(
	String.raw`\b(?:\w+\.)?(?:join|resolve)\(\s*(?:${HOME})\s*,`,
	"g",
);

/**
 * The 1-based lines of `source` where a join of a sub-path onto the home starts.
 * @param {string} source
 * @returns {number[]}
 */
export function rawHomeJoins(source) {
	return [...source.matchAll(RAW_JOIN)].map(
		(m) => source.slice(0, m.index).split("\n").length,
	);
}

function main() {
	const files = execFileSync(
		"git",
		[
			"ls-files",
			"--",
			"apps",
			"packages",
			"scripts",
			":!*.test.*",
			":!*.spec.*",
		],
		{ cwd: ROOT, encoding: "utf8" },
	)
		.split("\n")
		.filter((f) => /\.(m?[jt]sx?|mts)$/.test(f))
		.filter((f) => !/\/(__tests__|e2e|dist)\//.test(f))
		.filter((f) => !OWNERS.some((re) => re.test(f)));
	const bad = files.flatMap((f) =>
		rawHomeJoins(readFileSync(join(ROOT, f), "utf8")).map((l) => `${f}:${l}`),
	);
	for (const b of bad)
		console.error(`${b}: joins a path onto the home; use homeTree`);
	if (bad.length) {
		console.error(
			`\n${bad.length} raw home join(s). Add the path to homeTree in apps/runtime/src/host/config/utils/home-tree.ts, which opens the home first.`,
		);
		process.exitCode = 1;
	} else console.log("home-joins: every path in the home comes from homeTree");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
