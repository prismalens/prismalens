// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const agentAgentBrowser = define.setting({
	id: "agent.agentBrowser",
	page: "browser",
	group: "Browser",
	order: 1,
	anchor: "agent-browser-row",
	label: "Agents can use the browser",
	sentence: "Its own profile; take control any time",
	also: "browser web agent",
	description:
		"Agents can drive PrismaLens's built-in browser in its own profile. Its asks follow each thread's permission level.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "browser.agent", path: "agentBrowser" },
	sensitivity: "read",
	hostOnly: true,
});

export const browserLinks = define.setting({
	id: "browser.links",
	page: "browser",
	group: "Browser",
	order: 2,
	anchor: "browser-links-row",
	label: "Open links in",
	sentence: "Pages this computer serves always open beside the thread.",
	also: "link url default browser desktop",
	description:
		"Where a web link in a thread opens in the desktop app: your own browser, or the browser beside the thread. Pages this computer serves, such as a dev server, always open beside the thread.",
	default: { value: "system" },
	scope: "server",
	store: { kind: "settings", key: "browser.agent", path: "links" },
	sensitivity: "read",
	options: [
		{ value: "system", label: "Your browser" },
		{ value: "thread", label: "Beside the thread" },
	],
	hostOnly: true,
	desktop: true,
});

export const browserClear = define.setting({
	id: "browser.clear",
	page: "browser",
	group: "Browser",
	order: 3,
	anchor: "browser-clear-row",
	label: "Clear sign-ins",
	sentence: "Signs out of every site and closes every tab.",
	also: "cookies sign out log out browser data",
	nav: true,
});
