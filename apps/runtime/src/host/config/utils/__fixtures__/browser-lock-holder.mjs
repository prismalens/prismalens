// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Holds a home's desktop browser lock in a real child process, so a test sees what
 * SQLite does across processes and after one dies without releasing.
 *
 * argv: <entry module> <home> <mode>
 *   hold    prints `held`, or `busy` when the lock is taken, then keeps it until stdin closes.
 *           The release callback is dropped and garbage-collected first (run with --expose-gc),
 *           so only the lock itself keeps it held.
 *   release prints `held`, releases, prints `released`, then waits for stdin to close
 *   crash   prints `held`, then exits without releasing
 */
import { argv, exit, stdin, stdout } from "node:process";
import { pathToFileURL } from "node:url";

const [, , entry, home, mode] = argv;
const { acquireBrowserLock } = await import(
	entry.startsWith("file:") ? entry : pathToFileURL(entry).href
);

// Acquires and drops the callback inside a frame, so no binding keeps it reachable.
function acquireAndDrop() {
	return acquireBrowserLock(home) !== null;
}

if (mode === "hold") {
	if (!acquireAndDrop()) {
		stdout.write("busy\n");
		exit(0);
	}
	if (typeof globalThis.gc !== "function")
		throw new Error("run with --expose-gc");
	globalThis.gc();
	globalThis.gc();
	stdout.write("held\n");
} else {
	const release = acquireBrowserLock(home);
	if (!release) {
		stdout.write("busy\n");
		exit(0);
	}
	stdout.write("held\n");
	if (mode === "crash") exit(0);
	if (mode === "release") {
		release();
		stdout.write("released\n");
	}
}
stdin.resume();
stdin.on("end", () => exit(0));
