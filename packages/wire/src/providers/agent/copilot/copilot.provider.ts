// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineAgent, hostLines } from "../family.ts";

// Its Agent, Plan and Autopilot modes are its own, not levels; PrismaLens answers its asks.
const lines = hostLines("GitHub Copilot's modes are not permission levels");

export const copilot = defineAgent({
	id: "agent.copilot",
	family: "agent",
	name: "GitHub Copilot",
	mark: { brand: "copilot" },
	order: 45,
	launch: "copilot",
	skips: [
		{
			case: "install",
			reason:
				"No pin yet: its npm pin lands with a qualification leg against the scripted model",
		},
	],
	entryPoints: [
		"settings.agents",
		"composer.agent-picker",
		"home.agent-ready",
		"projects.import",
	],
	stored: [
		{ column: "Run.harness", value: "copilot" },
		{ column: "Schedule.harness", value: "copilot" },
	],
	// docs.github.com copilot-cli authenticate-copilot-cli; PrismaLens never reads the login it stores.
	auth: {
		methods: [
			{
				id: "login",
				label: "GitHub account",
				steps: ["terminal", "browser"],
			},
			{
				id: "api-key",
				label: "COPILOT_GITHUB_TOKEN",
				steps: ["credentials"],
				env: [{ name: "COPILOT_GITHUB_TOKEN" }],
			},
		],
	},
	facts: {
		managed: {
			channel: { kind: "npm", package: "@github/copilot", distTag: "latest" },
			entry: "copilot{exe}",
		},
		// No Copilot source states a cache lifetime; it compacts at 0.8 of the window (`copilot help environment`).
		cacheTtlMinutes: null,
		autoCompactPercent: 80,
		compactsWhenIdle: false,
		compactCommand: null,
		compactTakesFocus: false,
		acpRegistryIds: ["github-copilot-cli"],
		usageReports: [],
		reportsContext: true,
		installUrl: "https://www.npmjs.com/package/@github/copilot",
		install: "npm i -g @github/copilot (or winget install GitHub.Copilot)",
		lines,
		noLevelReason:
			"GitHub Copilot's Agent, Plan and Autopilot modes are not permission levels.",
		loginHint: "`copilot login`, or `COPILOT_GITHUB_TOKEN` in env",
		signInArgs: ["login"],
	},
});
