// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineAgent, noModeLines } from "../family.ts";

export const grok = defineAgent({
	id: "agent.grok",
	family: "agent",
	name: "Grok Build",
	mark: { brand: "grok" },
	order: 47,
	launch: "grok",
	skips: [
		{
			case: "install",
			reason:
				"No pin yet: its npm pin lands with a qualification leg against the scripted model",
		},
	],
	entryPoints: ["settings.agents", "composer.agent-picker", "home.agent-ready"],
	stored: [
		{ column: "Run.harness", value: "grok" },
		{ column: "Schedule.harness", value: "grok" },
	],
	// docs.grok.com/build/overview; PrismaLens never reads the login it stores.
	auth: {
		methods: [
			{
				id: "login",
				label: "Grok account",
				steps: ["terminal", "browser"],
				acp: "grok.com",
				terms: {
					runs: "allowed",
					source: {
						url: "https://docs.grok.com/build/cli/headless-scripting",
						clause:
							"Use headless mode for scripts, bots, or other machine-friendly tasks.",
						readOn: "2026-12-15",
					},
					against: {
						url: "https://spacexsi.com/legal/acceptable-use-policy",
						clause:
							"Accessing the Services through unauthorized automated or non-human means, whether through a bot, script, or otherwise",
						readOn: "2026-12-15",
					},
					gaps: [
						"Which terms cover a grok.com login backed by an old Cursor plan is unconfirmed.",
					],
				},
			},
			{
				id: "api-key",
				label: "XAI_API_KEY",
				steps: ["credentials"],
				env: [{ name: "XAI_API_KEY" }],
				acp: "xai.api_key",
				terms: {
					runs: "allowed",
					source: {
						url: "https://docs.grok.com/build/cli/headless-scripting",
						clause:
							"Use headless mode for scripts, bots, or other machine-friendly tasks.",
						readOn: "2026-12-15",
					},
				},
			},
		],
	},
	facts: {
		managed: {
			deferInstall: true,
			channel: {
				kind: "npm",
				package: "@xai-official/grok",
				distTag: "latest",
			},
			entry: "bin/grok{exe}.br",
			decompress: "br",
		},
		// No Grok Build source states a cache lifetime, an auto-compact point or a compact command.
		cacheTtlMinutes: null,
		autoCompactPercent: null,
		compactsWhenIdle: false,
		compactCommand: null,
		compactTakesFocus: false,
		acpRegistryIds: ["grok-build"],
		usageReports: [],
		installUrl: "https://docs.grok.com/build/overview",
		install: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
		installWindows: "irm https://x.ai/cli/unified/install.ps1 | iex",
		lines: noModeLines("Grok Build"),
		loginHint: "`grok login`, or `XAI_API_KEY` in env",
		signInArgs: ["login"],
		loginEnvKeys: ["GROK_HOME"],
	},
});
