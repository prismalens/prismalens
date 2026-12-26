// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentDescriptor } from "../agents.js";
import { opencodeProbeIsolation } from "../isolation.js";
import {
	OPENCODE_AUTO,
	opencodePolicies,
	opencodeSessionRules,
} from "../opencode.js";
import { probed } from "../row.js";

const PROVIDER_KEYS = [
	"ANTHROPIC_API_KEY",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_GENERATIVE_AI_API_KEY",
	"GOOGLE_API_KEY",
	"OPENROUTER_API_KEY",
];

export const opencode = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	// No directory flag: OpenCode 2.x exits on one; the spawn and session/new name the folder (#1013).
	acpArgs: () => ["acp"],
	// The user's XDG_CONFIG_HOME and OPENCODE_CONFIG_DIR stay theirs; the run's config loads last, inline (#791, #817).
	acpEnv: () => ({}),
	configEnv: { file: "opencode.json", key: "OPENCODE_CONFIG_CONTENT" },
	configFiles: () => ({
		"opencode.json": JSON.stringify(
			{
				$schema: "https://opencode.ai/config.json",
				// Without it a refused tool ends the turn (#639 finding 1).
				experimental: { continue_loop_on_deny: true },
				share: "disabled",
			},
			null,
			2,
		),
	}),
	providerKeys: PROVIDER_KEYS,
	modelConfigFiles: [
		"{xdgConfig}/opencode/config.json",
		"{xdgConfig}/opencode/opencode.json",
		"{xdgConfig}/opencode/opencode.jsonc",
	],
	// OpenCode offers its agents as the ACP `mode` config option; a level is the session's own rules.
	permissionServer: {
		args: (port) => ["--hostname", "127.0.0.1", "--port", String(port)],
		passwordEnv: "OPENCODE_SERVER_PASSWORD",
		username: "opencode",
		// A used-up free tier and a used-up plan (session/retry.ts, 1.19.6).
		limitReasons: ["free_tier_limit", "account_rate_limit"],
	},
	// 2.x has no such server: a file it reads before the project's holds the level (docs/internals/08).
	policyFile: {
		fromMajor: 2,
		file: "opencode-level.json",
		pathEnv: "OPENCODE_CONFIG",
		policies: opencodePolicies,
		// Without a watcher an edit to its settings can't change the policy mid-run; it reads the second name first.
		env: {
			OPENCODE_DISABLE_FILEWATCHER: "1",
			OPENCODE_FILEWATCHER_DISABLE: "1",
		},
		fullAccess: {
			permissions: [{ action: "*", resource: "*", effect: "allow" }],
		},
		check: { args: ["serve", "--stdio", "--port", "0"], action: OPENCODE_AUTO },
	},
	levels: {
		supervised: {
			mode: "build",
			sessionRules: (run) => opencodeSessionRules("supervised", run),
			mechanism: "opencode-permission",
			enforcement: "native",
		},
		"auto-edits": {
			mode: "build",
			sessionRules: (run) => opencodeSessionRules("auto-edits", run),
			mechanism: "opencode-permission",
			enforcement: "native",
		},
		auto: {
			mode: "build",
			sessionRules: (run) => opencodeSessionRules("auto", run),
			mechanism: "opencode-permission",
			enforcement: "asks",
		},
		"full-access": {
			mode: "build",
			sessionRules: (run) => opencodeSessionRules("full-access", run),
			mechanism: "opencode-permission",
			enforcement: "native",
		},
	},
	autoReviewer: null,
	modeNames: { build: "Build", plan: "Plan" },
	modeMechanism: "acp",
	modelVia: "acp",
	subagentLimits: {
		depth: {
			configFile: "opencode.json",
			path: ["experimental", "subagent_depth"],
		},
	},
	facts: {
		...probed({
			loadSession: true,
			images: true,
			embeddedContext: true,
			directories: false,
		}),
		// 1.x: a second prompt joins the turn. 2.x refuses one and offers steering, recorded on 2.6.7.
		midTurn: {
			value: {
				since: "1.19.6",
				keeps: ["*"],
				tells: "new-id",
				by: "prompt",
				kept: true,
			},
			via: "source",
			verifiedAt: { cli: "1.19.6", adapter: null },
			where:
				"packages/opencode/src/acp/service.ts prompt; src/session/prompt.ts runLoop, ensureRunning",
		},
		subagentsOnStop: {
			value: {
				stop: false,
				finish: false,
				note: "OpenCode decides: a sub-agent the turn waits on stops with it, and one it sent to the background finishes.",
			},
			via: "source",
			verifiedAt: { cli: "1.19.6", adapter: null },
			where: "packages/opencode/src/tool/task.ts onAbort, background.start",
		},
		rewindVia: {
			value: "replay",
			via: "source",
			verifiedAt: { cli: "1.19.6", adapter: null },
			where:
				"packages/opencode/src/acp/service.ts forkSession: session.fork has no point",
		},
	},
	// Only its saved logins move: XDG_CONFIG_HOME and OPENCODE_CONFIG* stay the user's (#791, #817).
	instanceHome: "dataDir",
	// A relocated data home is where OpenCode keeps a `/connect` login.
	loginEnvKeys: ["XDG_DATA_HOME", "OPENCODE_DB"],
	instanceCredentials: {
		unset: ["OPENCODE_AUTH_CONTENT", "OPENCODE_DB", ...PROVIDER_KEYS],
		dirs: { XDG_DATA_HOME: "data" },
		note: "Own saved logins. Your OpenCode config still applies",
		reaching: /_API_KEY$/i,
		// 2.x signs in with --standalone and its own store (#1237), not checked for isolation.
		versions: {
			range: "1.19.x",
			refusal: "OpenCode <v> isolated instances need the tested 1.19 release.",
		},
	},
	probeIsolation: opencodeProbeIsolation,
	history: {
		env: ["XDG_DATA_HOME", "OPENCODE_DB"],
	},
} satisfies AgentDescriptor;
