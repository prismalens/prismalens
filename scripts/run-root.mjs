#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `node scripts/run-root.mjs <command> [args...]`: runs a test command that isn't Vitest (node --test,
// Pester) the way vitest.home.global.mts runs Vitest: OS temp redirected into one run root, which
// is removed afterwards, so what the tests leave there never reaches the CI sentinel.
import { spawn } from "node:child_process";
import { createRunRoot } from "./lib/run-root.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) {
	console.error("usage: run-root.mjs <command> [args...]");
	process.exit(2);
}
const root = createRunRoot();
const run = spawn(command, args, {
	stdio: "inherit",
	env: { ...process.env, ...root.env },
});
// A cancel must not end this process before the command: the root is removed once it exits.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
	process.on(signal, () => {
		// Windows sends Ctrl+C to the command itself, and kill() there skips its cleanup.
		if (process.platform !== "win32") run.kill(signal);
	});
run.on("error", (error) => {
	root.remove();
	throw error;
});
run.on("exit", (code) => {
	root.remove();
	process.exitCode = code ?? 1;
});
