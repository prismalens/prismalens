// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A run root as vitest.home.global.mts makes one: `env` points the OS temp inside it. */
export function createRunRoot() {
	const root = mkdtempSync(join(tmpdir(), "prismalens-test-"));
	const temp = join(root, "tmp");
	mkdirSync(temp);
	return {
		root,
		env: {
			PRISMALENS_TEST_ROOT: root,
			TMPDIR: temp,
			TEMP: temp,
			TMP: temp,
		},
		/** Throws when something in the root is still held. */
		remove: () =>
			rmSync(root, { recursive: true, force: true, maxRetries: 10 }),
	};
}
