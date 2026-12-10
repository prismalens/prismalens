// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** What every page or request loads: a change it reaches runs every area's tests. */
export const core = define.area({
	id: "core",
	label:
		"The shell, the kit and the server's core: what every page and request loads",
	roots: [
		"packages/frontend/src/routes/__root.tsx",
		"packages/frontend/src/routes/_authenticated.tsx",
		"packages/frontend/src/router.tsx",
		"packages/frontend/src/client.tsx",
		"packages/frontend/src/routeTree.gen.ts",
		"packages/frontend/src/app.css",
		"packages/frontend/src/styles",
		"packages/frontend/src/assets",
		"packages/frontend/src/registry",
		"packages/frontend/src/components/shell",
		"packages/frontend/src/components/kit",
		"packages/frontend/src/components/ui",
		"packages/frontend/src/components/shared",
		"packages/frontend/src/components/icons",
		"packages/frontend/src/components/Sidebar.tsx",
		"packages/frontend/src/components/ThemeToggle.tsx",
		"packages/frontend/src/components/TitleBarStrip.tsx",
		"packages/api/src/main.ts",
		"packages/api/src/app.module.ts",
		"packages/api/src/app.controller.ts",
		"packages/api/src/core",
		"packages/api/src/infrastructure",
		"packages/api/src/middlewares",
		"packages/api/src/shared",
		"packages/api/src/modules/openapi",
	],
});
