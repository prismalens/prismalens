// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** Only what ships: test files and their helpers count renders with probes, so they stay uncompiled. */
const shipped = (file: string) => {
	const path = file.replaceAll("\\", "/");
	return (
		path.includes("/apps/web/src/") &&
		!/\.(test|spec)\.|\/src\/test\/|test-setup\.ts$/.test(path)
	);
};

export default defineConfig({
	resolve: { tsconfigPaths: true },
	// The tests run what ships: compiled by the React Compiler, as vite.config.ts does.
	plugins: [babel({ presets: [reactCompilerPreset({ sources: shipped })] })],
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
