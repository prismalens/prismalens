#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `node scripts/run-root.mjs <command> [args...]`: runs a test command that isn't Vitest (node --test,
// Pester) the way vitest.home.global.mts runs Vitest: OS temp redirected into one run root, which
// is removed afterwards, so what the tests leave there never reaches the CI sentinel.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [command, ...args] = process.argv.slice(2);
if (!command) {
	console.error("usage: run-root.mjs <command> [args...]");
	process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), "prismalens-test-"));
const temp = join(root, "tmp");
mkdirSync(temp);
const run = spawnSync(command, args, {
	stdio: "inherit",
	env: {
		...process.env,
		PRISMALENS_TEST_ROOT: root,
		TMPDIR: temp,
		TEMP: temp,
		TMP: temp,
	},
});
rmSync(root, { recursive: true, force: true, maxRetries: 10 });
if (run.error) throw run.error;
process.exit(run.status ?? 1);
