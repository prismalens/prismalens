// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// One run root, OS temp inside it, a fresh PRISMALENS_HOME per test file (fslayout1 §2.3).
		globalSetup: ["../../vitest.home.global.mts"],
		setupFiles: ["../../vitest.home.setup.mts"],
		environment: "node",
		globals: true,
		include: ["src/**/*.test.ts"],
		// The provider tests run the registry CLI in a child process.
		testTimeout: 60_000,
		coverage: {
			include: ["src/providers/**/*.ts", "src/registry/**/*.ts"],
			exclude: ["src/**/*.test.ts", "src/**/*.gen.ts"],
			reporter: ["text", "lcov"],
			thresholds: { lines: 85, functions: 85, branches: 75, statements: 85 },
		},
	},
});
