// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		// Unit tests render the registry and markdown in one pass (src/test-setup.ts).
		globalSetup: ["../../vitest.home.global.mts"],
		setupFiles: ["../../vitest.home.setup.mts", "./src/test-setup.ts"],
		include: [
			"src/**/*.test.ts",
			"src/**/*.test.tsx",
			"e2e/*.test.ts",
			"scripts/*.test.ts",
			"*.test.ts",
		],
	},
});
