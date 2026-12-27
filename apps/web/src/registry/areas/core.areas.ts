// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** What every page or request loads: a change it reaches runs every area's tests. */
export const core = define.area({
	id: "core",
	label:
		"The shell, the kit and the server's core: what every page and request loads",
	roots: [
		"apps/web/src/routes/__root.tsx",
		"apps/web/src/routes/_authenticated.tsx",
		"apps/web/src/router.tsx",
		"apps/web/index.html",
		"apps/web/src/main.tsx",
		"apps/web/src/routeTree.gen.ts",
		"apps/web/src/app.css",
		"apps/web/src/styles",
		"apps/web/src/assets",
		"apps/web/src/registry",
		"apps/web/src/components/shell",
		"apps/web/src/components/kit",
		"apps/web/src/components/ui",
		"apps/web/src/components/shared",
		"apps/web/src/components/icons",
		"apps/web/src/components/Sidebar.tsx",
		"apps/web/src/components/ThemeToggle.tsx",
		"apps/web/src/components/TitleBarStrip.tsx",
		"apps/runtime/src/bootstrap/main.ts",
		"apps/runtime/src/bootstrap/app.module.ts",
		"apps/runtime/src/bootstrap/app.controller.ts",
		"apps/runtime/src/core",
		"apps/runtime/src/infrastructure",
		"apps/runtime/src/middlewares",
		"apps/runtime/src/shared",
		"apps/runtime/src/modules/openapi",
	],
	data: ["operator.whoami", "threads.feed", "live.changes"],
	words: { status: ["approval", "question", "failed", "working"] },
	why: {
		line: "One frame, one kit and one server core stand behind every page, so a fault here shows everywhere.",
		issue: 1101,
	},
	tests: [
		"src/components/Sidebar.test.tsx",
		"src/components/shell/boot-frame.test.tsx",
		"src/routes/_authenticated/places.routes.test.ts",
		"src/lib/chunk-load.test.ts",
		"e2e/features/shell.feature",
	],
});
