// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Loaded with `--import` or imported by a test: git's look at an unused copy never answers, as on a slow
 * disk. A process that waits stands in for that git; its pid goes to `PL_HELD_CHECK`.
 */
import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { execFile } = childProcess;

childProcess.execFile = Object.assign((file, args, options, done) => {
	if (!args?.includes("refs/stash")) return execFile(file, args, options, done);
	const child = execFile(
		process.execPath,
		["-e", "setInterval(() => {}, 1000)"],
		options,
		done,
	);
	writeFileSync(process.env.PL_HELD_CHECK, String(child.pid));
	return child;
}, execFile);
syncBuiltinESMExports();

export function release() {
	childProcess.execFile = execFile;
	syncBuiltinESMExports();
}
