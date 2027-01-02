// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StorybookConfig } from "@storybook/react-vite";

// The parts' stories: `pnpm storybook` shows them, `pnpm test:stories` runs their plays in Chromium.
const config: StorybookConfig = {
	stories: ["../src/**/*.stories.tsx"],
	addons: ["@storybook/addon-vitest"],
	framework: {
		name: "@storybook/react-vite",
		options: {
			// The app's own Vite config carries its router, chunk plan and API proxy; a story needs none.
			builder: { viteConfigPath: ".storybook/vite.config.ts" },
		},
	},
	core: { disableTelemetry: true, disableWhatsNewNotifications: true },
};

export default config;
