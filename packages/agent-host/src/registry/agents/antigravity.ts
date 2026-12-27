// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentDescriptor } from "../agents.js";
import { probed } from "../row.js";

// Google's unmodified ACP server (registry id `antigravity-acp`) on the user's own Google sign-in or key (#1235).
export const antigravity = {
	id: "antigravity",
	label: "Antigravity",
	binary: "agy_acp_server",
	acpArgs: () => [],
	acpEnv: () => ({}),
	providerKeys: ["GEMINI_API_KEY"],
	// 1.5.2 answers session/new "Authentication required" until a client picks a method. It keeps
	// the Google sign-in itself; signed out, `oauth-personal` opens Google's own sign-in page.
	authenticate: [
		{ methodId: "gemini-api-key", env: "GEMINI_API_KEY" },
		{ methodId: "oauth-personal" },
	],
	// 1.6.1 advertises default, accept-edits, auto and plan and refuses any other id. Auto-accept
	// edits and Full access stay in `default`, where PrismaLens answers each ask by the level's rules.
	levels: {
		supervised: {
			mode: "default",
			mechanism: "acp-mode",
			enforcement: "native",
		},
		"auto-edits": {
			mode: "default",
			mechanism: "acp-mode",
			enforcement: "asks",
		},
		auto: { mode: "auto", mechanism: "acp-mode", enforcement: "native" },
		"full-access": {
			mode: "default",
			mechanism: "acp-mode",
			enforcement: "asks",
		},
	},
	autoReviewer: { mode: "auto" },
	modeNames: { default: "Default", auto: "Auto" },
	modeMechanism: "acp",
	modelVia: "acp",
	configDir: { envKey: "GEMINI_HOME", shownDefault: "~/.gemini" },
	loginEnvKeys: ["GEMINI_HOME"],
	facts: probed({
		loadSession: true,
		images: true,
		embeddedContext: true,
		directories: true,
	}),
	history: {
		env: ["GEMINI_HOME"],
	},
} satisfies AgentDescriptor;
