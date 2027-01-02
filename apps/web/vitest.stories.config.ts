// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fileURLToPath } from "node:url";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import storybookVite from "./.storybook/vite.config.ts";

// Every story is a test and its `play` the assertions, run in Chromium: focus, the top layer and
// inertness are the browser's own, which happy-dom does not have.
export default mergeConfig(
	storybookVite,
	defineConfig({
		// Bundled afresh each run: a cached bundle misses a library a part began to import, and
		// finding it mid-run reloads the page under a second copy of React.
		optimizeDeps: { force: true },
		plugins: [
			storybookTest({
				configDir: fileURLToPath(new URL("./.storybook", import.meta.url)),
			}),
		],
		test: {
			name: "stories",
			browser: {
				enabled: true,
				headless: true,
				provider: playwright(),
				instances: [{ browser: "chromium" }],
			},
		},
	}),
);
