// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Preload: stops this process at the rename that commits an update. COMMIT_AT says which side of it
 * (`before` or `after`), COMMIT_THEN whether it dies there (`kill`), waits for the file RELEASE
 * (`hold`) or fails there (`fail`); it writes the file REACHED first. Every try for the home's lock
 * adds a byte to LOCK_TRIES. With STARTED_FAILS set, the lock can't be told that the start is over.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";

const { COMMIT_AT, COMMIT_THEN, REACHED, RELEASE, LOCK_TRIES, STARTED_FAILS } =
	process.env;

function stop() {
	fs.closeSync(fs.openSync(REACHED, "w"));
	if (COMMIT_THEN === "kill") process.kill(process.pid, "SIGKILL");
	if (COMMIT_THEN === "fail") throw new Error("made to fail at the commit");
	const cell = new Int32Array(new SharedArrayBuffer(4));
	while (!fs.existsSync(RELEASE)) Atomics.wait(cell, 0, 0, 50);
}

const { renameSync, linkSync, openSync } = fs;
fs.renameSync = (from, to) => {
	const commit = basename(String(to)) === "outcome.json";
	if (commit && COMMIT_AT === "before") stop();
	renameSync(from, to);
	if (commit && COMMIT_AT === "after") stop();
};
fs.linkSync = (from, to) => {
	if (basename(String(to)) === "prismalens.lock")
		fs.appendFileSync(LOCK_TRIES, ".");
	linkSync(from, to);
};
fs.openSync = (path, flags, mode) => {
	if (
		STARTED_FAILS &&
		flags === "r+" &&
		basename(String(path)) === "prismalens.lock"
	)
		throw new Error("made to fail at the lock");
	return openSync(path, flags, mode);
};
syncBuiltinESMExports();
