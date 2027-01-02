// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	resolve: { tsconfigPaths: true },
	plugins: [viteReact(), tailwindcss()],
	// Every story's dependencies are bundled before the first one runs: one found mid-run
	// reloads the page and leaves a second copy of React behind.
	optimizeDeps: { entries: ["src/**/*.stories.tsx", ".storybook/preview.tsx"] },
});
