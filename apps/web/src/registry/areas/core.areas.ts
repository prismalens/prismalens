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
		"apps/web/src/client.tsx",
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
		"apps/runtime/src/bootstrap/lifecycle",
		"apps/runtime/src/agents/harness",
		"apps/runtime/src/host/access",
		"apps/runtime/src/host/auth",
		"apps/runtime/src/host/config",
		"apps/runtime/src/host/logger",
		"apps/runtime/src/host/previews",
		"apps/runtime/src/host/settings",
		"apps/runtime/src/host/setup",
		"apps/runtime/src/host/telemetry",
		"apps/runtime/src/store",
		"apps/runtime/src/transport/live",
		"apps/runtime/src/transport/throttle",
		"apps/runtime/src/transport/health",
		"apps/runtime/src/threads/dispatch",
		"apps/runtime/src/threads/queue",
		"apps/runtime/src/transport/middlewares",
		"apps/runtime/src/shared",
		"apps/runtime/src/transport/openapi",
	],
});
