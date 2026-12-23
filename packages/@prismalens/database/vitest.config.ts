// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineConfig } from "vitest/config";

/**
 * Coverage floors (docs/contributing/testing.md, #1206): a ratchet, never a target.
 * A per-file entry below guards a module that already has its tests; a new module needs none.
 */
const NEW_CODE_THRESHOLD = {
	statements: 80,
	branches: 80,
	functions: 80,
	lines: 80,
};

export default defineConfig({
	test: {
		// One run root, OS temp inside it, a fresh PRISMALENS_HOME per test file (fslayout1 §2.3).
		globalSetup: ["../../../vitest.home.global.mts"],
		setupFiles: ["../../../vitest.home.setup.mts"],
		exclude: ["**/node_modules/**", "**/dist/**"],
		// Cold-start migrations under CPU oversubscription blew the defaults (#550, #548).
		hookTimeout: 120000,
		testTimeout: 20000,
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts"],
			reporter: ["text-summary", "text", "lcov"],
			thresholds: {
				// perFile so one well-covered module cannot mask a thin one.
				perFile: true,
				"src/migrator/**/*.ts": NEW_CODE_THRESHOLD,
			},
		},
	},
});
