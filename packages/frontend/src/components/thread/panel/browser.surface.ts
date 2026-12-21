// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const ROWS = [
	"browser.takeControl",
	"browser.handBack",
	"-",
	"browser.reload",
	"browser.copyUrl",
	"browser.openOutside",
	"-",
	"browser.close",
] as const;

/** A host browser tab: its strip tab, and its address bar and page (`HostBrowserPane`). */
export const browserTab = defineSurface({
	id: "browser.tab",
	label: "Tab actions",
	menus: { context: ROWS, more: ROWS },
	states: {
		default: "browser-tab-menu",
		phone: "browser-tab-menu",
		live: "browser",
	},
	marks: [],
	data: [
		"browser.status",
		"browser.stream",
		"browser.control",
		"browser.close",
		"src/lib/api/hooks/use-browser-orpc.ts#useBrowserStatus",
	],
	words: { status: ["working", "idle"] },
	why: {
		line: "Each page the agent's browser has open is a tab you can take control of, reload, copy, open outside or close.",
		issue: 1127,
	},
	tests: [
		"src/components/thread/panel/HostBrowserPane.test.tsx",
		"src/components/thread/panel/HostBrowserPane.input.test.tsx",
		"e2e/journeys/agent-browser.spec.ts",
		"e2e/journeys/browser-input.spec.ts",
	],
});
