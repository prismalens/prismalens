// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// One run root, OS temp inside it, a fresh PRISMALENS_HOME per test file (fslayout1 §2.3).
		globalSetup: ["../../../vitest.home.global.mts"],
		setupFiles: ["../../../vitest.home.setup.mts"],
		include: ["src/**/*.test.ts"],
		testTimeout: 30_000,
	},
});
