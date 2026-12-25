#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `node scripts/run-root.mjs <command> [args...]`: runs a test command that isn't Vitest (node --test,
// Pester) the way vitest.home.global.mts runs Vitest: OS temp redirected into one run root, which
// is removed afterwards, so what the tests leave there never reaches the CI sentinel.
import { spawnSync } from "node:child_process";
import { createRunRoot } from "./lib/run-root.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) {
	console.error("usage: run-root.mjs <command> [args...]");
	process.exit(2);
}
const root = createRunRoot();
const run = spawnSync(command, args, {
	stdio: "inherit",
	env: { ...process.env, ...root.env },
});
root.remove();
if (run.error) throw run.error;
process.exit(run.status ?? 1);
