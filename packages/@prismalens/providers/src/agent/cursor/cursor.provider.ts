// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineAgent, type Lines } from "../family.ts";

// Its agent, plan and ask modes are its own, not levels; PrismaLens answers its asks.
const line = () =>
	"In Cursor (legacy), modes are not permission levels. PrismaLens uses this level to answer permission requests.";
const lines: Lines = {
	supervised: line,
	"auto-edits": line,
	auto: line,
	"full-access": line,
};

const cursorTerms = {
	runs: "interactive-only",
	source: {
		url: "https://cursor.com/acceptable-use-policy",
		clause:
			"Accessing the Service through automated or non-human means, whether through a bot, script, or otherwise",
		readOn: "2026-12-15",
	},
} as const;

export const cursor = defineAgent({
	id: "agent.cursor",
	family: "agent",
	name: "Cursor (legacy)",
	mark: { brand: "cursor" },
	order: 42,
	launch: "cursor",
	skips: [
		{
			case: "unattended",
			reason:
				"Cursor's acceptable use policy restricts every sign-in to interactive runs",
		},
		{
			case: "install",
			reason: "Cursor ships its CLI from its own installer, not npm or PyPI",
		},
	],
	entryPoints: ["settings.agents", "composer.agent-picker", "home.agent-ready"],
	stored: [
		{ column: "Run.harness", value: "cursor" },
		{ column: "Schedule.harness", value: "cursor" },
	],
	// cursor.com/docs/cli/reference/authentication; PrismaLens never reads the login it stores.
	auth: {
		methods: [
			{
				id: "login",
				label: "Cursor account",
				steps: ["terminal", "browser"],
				terms: cursorTerms,
			},
			{
				id: "api-key",
				label: "CURSOR_API_KEY or CURSOR_AUTH_TOKEN",
				steps: ["credentials"],
				env: [{ name: "CURSOR_API_KEY" }, { name: "CURSOR_AUTH_TOKEN" }],
				terms: cursorTerms,
			},
		],
	},
	facts: {
		legacy: {
			successor: "grok",
			scheduleNotice:
				"Cursor's terms don't allow automated use. Grok Build does.",
		},
		managed: {
			channel: { kind: "acp-registry", id: "cursor" },
			versionFormat: "calendar",
			entry: "dist-package/cursor-agent{exe}",
			windowsNodeScript: "index.js",
		},
		// No Cursor source states a cache lifetime, an auto-compact point or a compact command.
		cacheTtlMinutes: null,
		autoCompactPercent: null,
		compactsWhenIdle: false,
		compactCommand: null,
		compactTakesFocus: false,
		acpRegistryIds: ["cursor"],
		usageReports: [],
		// Its `acp` command is hidden and unversioned: the install it was written against (#1235).
		installUrl: "https://cursor.com/docs/cli/installation",
		install:
			"curl https://cursor.com/install -fsS | bash (Windows: irm 'https://cursor.com/install?win32=true' | iex)",
		lines,
		noLevelReason:
			"Cursor's Agent, Plan and Ask modes are not permission levels.",
		loginHint: "`cursor-agent login`, or `CURSOR_API_KEY` in env",
		signInArgs: ["login"],
	},
});
