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
			},
			{
				id: "api-key",
				label: "XAI_API_KEY",
				steps: ["credentials"],
				env: [{ name: "XAI_API_KEY" }],
				acp: "xai.api_key",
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
		reportsContext: false,
		installUrl: "https://docs.grok.com/build/overview",
		install: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
		installWindows: "irm https://x.ai/cli/unified/install.ps1 | iex",
		lines: noModeLines("Grok Build"),
		loginHint: "`grok login`, or `XAI_API_KEY` in env",
		signInArgs: ["login"],
	},
});
