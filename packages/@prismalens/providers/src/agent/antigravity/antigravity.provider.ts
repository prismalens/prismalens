// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineAgent, modeNamed } from "../family.ts";

export const antigravity = defineAgent({
	id: "agent.antigravity",
	family: "agent",
	name: "Antigravity",
	mark: { brand: "antigravity" },
	order: 44,
	launch: "antigravity",
	skips: [
		{
			case: "install",
			reason:
				"Google ships its ACP server as a zip per platform, not on npm or PyPI",
		},
	],
	entryPoints: [
		"settings.agents",
		"composer.agent-picker",
		"home.agent-ready",
		"projects.import",
	],
	stored: [
		{ column: "Run.harness", value: "antigravity" },
		{ column: "Schedule.harness", value: "antigravity" },
	],
	auth: {
		methods: [
			{
				id: "login",
				label: "Google account",
				steps: ["terminal", "browser"],
				acp: "oauth-personal",
				terms: {
					usagePolicy:
						"https://policies.google.com/terms/generative-ai/use-policy",
					runs: "allowed",
					source: {
						url: "https://antigravity.google/terms/",
						clause:
							"such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode",
						readOn: "2026-12-15",
					},
					against: {
						url: "https://antigravity.google/terms",
						clause:
							"(a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime",
						readOn: "2026-12-15",
					},
				},
			},
			{
				id: "api-key",
				label: "GEMINI_API_KEY",
				steps: ["credentials"],
				env: [{ name: "GEMINI_API_KEY" }],
				acp: "gemini-api-key",
				terms: {
					usagePolicy:
						"https://policies.google.com/terms/generative-ai/use-policy",
					runs: "allowed",
					source: {
						url: "https://antigravity.google/docs/ide/extensions/acp.md",
						clause:
							"Reads `GEMINI_API_KEY` from the agent\u2019s environment, or uses an API key passed by the client in `_meta`",
						readOn: "2026-12-15",
					},
				},
			},
		],
	},
	facts: {
		managed: {
			channel: { kind: "acp-registry", id: "antigravity-acp" },
			entry: "antigravity{exe}",
		},
		// No Antigravity source states a cache lifetime, an auto-compact point or a compact command.
		cacheTtlMinutes: null,
		autoCompactPercent: null,
		compactsWhenIdle: false,
		compactCommand: null,
		compactTakesFocus: false,
		acpRegistryIds: ["antigravity-acp"],
		vendor: "google",
		usageReports: [],
		installUrl: "https://agentclientprotocol.com/registry",
		install:
			"Download Google Antigravity's ACP server for your platform (agentclientprotocol.com registry, antigravity-acp) and put agy_acp_server on PATH",
		lines: {
			supervised: (c) =>
				`Antigravity runs in ${modeNamed(c, "default", "Default")}.`,
			"auto-edits": (c) =>
				`Antigravity runs in ${modeNamed(c, "default", "Default")}; PrismaLens allows file changes inside the thread's folders and asks you about the rest.`,
			auto: (c) =>
				`Antigravity runs in ${modeNamed(c, "auto", "Auto")}, its own reviewer; what it still asks waits for you.`,
			"full-access": (c) =>
				`Antigravity runs in ${modeNamed(c, "default", "Default")}; PrismaLens allows everything it asks except reading credentials, which it asks you about.`,
		},
		loginHint:
			"Google sign-in, which Antigravity opens in your browser on its first check, or `GEMINI_API_KEY` in env",
		loginEnvKeys: ["GEMINI_HOME"],
	},
});
