// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AgentHostError } from "../../errors.js";
import type { AgentDescriptor } from "../agents.js";
import {
	claudeCleanIsolation,
	claudeLeaveOut,
	claudeProbeIsolation,
} from "../isolation.js";
import { flagMap } from "../launch-args.js";
import { customBaseUrl, probed, SUBAGENTS_ON_STOP_DEFAULT } from "../row.js";

/** Settings refuses arguments that can't be flags, so a bad one here came from elsewhere. */
function extraArgs(args: readonly string[]) {
	const flags = flagMap(args);
	if (typeof flags === "string")
		throw new AgentHostError("bad-launch-args", flags);
	return flags;
}

export const claudeCode = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude-agent-acp",
	companionBinary: "claude",
	adapterPackage: "@agentclientprotocol/claude-agent-acp",
	acpArgs: () => [],
	acpEnv: ({ companionPath, anthropicBaseUrl }) => ({
		...(companionPath ? { CLAUDE_CODE_EXECUTABLE: companionPath } : {}),
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
		// Since 2.1.319 Auto denies a call a gateway keeps the server from reviewing; 0 runs Claude Code's own classifier (#1155).
		...(customBaseUrl(anthropicBaseUrl)
			? { CLAUDE_CODE_AUTO_MODE_SERVER: "0" }
			: {}),
	}),
	// The user's settings plus the repo's own (#817); without the plan-mode tools it cannot leave the run's mode (#673 w7-4).
	sessionMeta: (o) => ({
		claudeCode: {
			options: {
				settingSources: ["user", "project", "local"],
				disallowedTools: ["EnterPlanMode", "ExitPlanMode"],
				// Off, a cancel's interrupt stops background sub-agents too (fact `subagentsOnStop`).
				perTaskStopAffordance:
					(o?.subagentsOnStop ?? SUBAGENTS_ON_STOP_DEFAULT) === "finish",
				// Named because the adapter would use stdin, which fails the session on an older CLI.
				mcpServersDelivery: "argv",
				settingsDelivery: "argv",
				// Auto refuses an action it cannot check; on, the adapter would ask about it.
				askWhenAutoModeCannotCheck: false,
				...(o?.launchArgs ? { extraArgs: extraArgs(o.launchArgs) } : {}),
			},
		},
	}),
	launchArgsVia: "sessionMeta",
	refuseLaunchArgs: (args) => {
		const flags = flagMap(args);
		return typeof flags === "string" ? flags : null;
	},
	// For a CLI that reads them there (fact `serversOverStdin`); applied last, over an isolation layer.
	serversOverStdinMeta: {
		claudeCode: { options: { mcpServersDelivery: "initialize" } },
	},
	facts: {
		...probed({
			loadSession: true,
			images: true,
			embeddedContext: true,
			directories: true,
		}),
		// 2.1.325 refuses to start a session that asks for it.
		serversOverStdin: {
			value: { since: "2.1.326" },
			via: "source",
			verifiedAt: { cli: "2.1.329", adapter: "0.120.1" },
			where: "claude-agent-sdk sdk.d.ts mcpServersDelivery",
		},
		systemPromptVia: {
			value: "claude-meta",
			via: "source",
			verifiedAt: { cli: "2.1.329", adapter: "0.120.1" },
			where: "src/v1/acp-agent.ts params._meta?.systemPrompt",
		},
		midTurn: {
			value: { tells: "lifecycle" },
			via: "source",
			verifiedAt: { cli: "2.1.329", adapter: "0.120.1" },
			where:
				"dist/v1/acp-agent.js steer, command_lifecycle; dist/steering-priority.js",
		},
		subagentsOnStop: {
			value: {
				stop: true,
				finish: true,
				note: "A sub-agent the turn waits on always stops with it; one running in the background follows this setting.",
			},
			via: "source",
			verifiedAt: { cli: "2.1.329", adapter: "0.120.1" },
			where:
				"src/v1/acp-agent.ts perTaskStopAffordance, stopsWorkflowsOnCancel",
		},
		// Forks at the message only on this adapter, and only past the loaded-tail check (#1193 R1).
		rewindVia: {
			value: "fork-at-message",
			via: "source",
			verifiedAt: { cli: "2.1.329", adapter: "0.120.1" },
			where:
				"dist/fork-session.js forkPoint, forkTranscript; dist/sdk-to-acp.js applyMessageId",
		},
	},
	providerKeys: [
		"ANTHROPIC_API_KEY",
		"ANTHROPIC_BASE_URL",
		"ANTHROPIC_AUTH_TOKEN",
		"ANTHROPIC_MODEL",
		"ANTHROPIC_DEFAULT_OPUS_MODEL",
		"ANTHROPIC_DEFAULT_SONNET_MODEL",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL",
		"CLAUDE_CODE_SUBAGENT_MODEL",
		"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
		"CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS",
		"ANTHROPIC_CUSTOM_HEADERS",
	],
	// Claude Code lists a gateway's GET /v1/models only with this on; off by default upstream.
	envDefaults: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1" },
	// The CLI fetches the listing after its first session starts, and a later session reads it (llm-gateway-protocol "Model discovery").
	modelDiscoveryWaitMs: (env) => {
		if (env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY !== "1") return null;
		if (!customBaseUrl(env.ANTHROPIC_BASE_URL)) return null;
		if (Object.keys(env).some((k) => k.startsWith("CLAUDE_CODE_USE_")))
			return null;
		const timeout = Number(env.CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS);
		return Math.min(timeout > 0 ? timeout : 3_000, 30_000) + 500;
	},
	envModelKey: "ANTHROPIC_MODEL",
	// claude-agent-acp 0.81.1 takes an id outside its list only through this (#808 probe).
	customModelEnvKey: "ANTHROPIC_CUSTOM_MODEL_OPTION",
	levels: {
		supervised: {
			mode: "default",
			mechanism: "acp-mode",
			enforcement: "native",
		},
		"auto-edits": {
			mode: "acceptEdits",
			mechanism: "acp-mode",
			enforcement: "native",
		},
		// A custom model id is outside the adapter's model list, so the CLI itself can refuse Auto (#809).
		auto: {
			mode: "auto",
			mechanism: "acp-mode",
			enforcement: "native",
		},
		"full-access": {
			mode: "bypassPermissions",
			fallbackMode: "acceptEdits",
			fallbackEnforcement: "asks",
			mechanism: "acp-mode",
			enforcement: "native",
		},
	},
	autoReviewer: { mode: "auto" },
	modeNames: {
		default: "Manual",
		acceptEdits: "Accept Edits",
		auto: "Auto",
		bypassPermissions: "Bypass Permissions",
	},
	modeMechanism: "acp",
	modelVia: "acp",
	signInAtFirstTurn: true,
	configDir: { envKey: "CLAUDE_CONFIG_DIR", shownDefault: "~/.claude" },
	loginEnvKeys: ["CLAUDE_CONFIG_DIR"],
	modelConfigFiles: ["{configDir}/settings.json"],
	instanceHome: "configDir",
	// code.claude.com/docs/en/authentication: every credential that outranks the instance's own login.
	instanceCredentials: {
		unset: [
			"ANTHROPIC_API_KEY",
			"ANTHROPIC_AUTH_TOKEN",
			"ANTHROPIC_CUSTOM_HEADERS",
			"CLAUDE_CODE_OAUTH_TOKEN",
			"CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
			"CLAUDE_CODE_OAUTH_SCOPES",
			"CLAUDE_CODE_USE_BEDROCK",
			"CLAUDE_CODE_USE_VERTEX",
			"CLAUDE_CODE_USE_FOUNDRY",
			"CLAUDE_CODE_USE_MANTLE",
			"CLAUDE_CODE_USE_ANTHROPIC_AWS",
			"CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
			"CLAUDE_CODE_SKIP_BEDROCK_AUTH",
			"CLAUDE_CODE_SKIP_VERTEX_AUTH",
			"CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
			"CLAUDE_CODE_SKIP_MANTLE_AUTH",
			"ANTHROPIC_AWS_API_KEY",
			"ANTHROPIC_FOUNDRY_API_KEY",
			"ANTHROPIC_FOUNDRY_AUTH_TOKEN",
			"ANTHROPIC_CONFIG_DIR",
			"ANTHROPIC_PROFILE",
			"ANTHROPIC_FEDERATION_RULE_ID",
			"ANTHROPIC_IDENTITY_TOKEN",
			"ANTHROPIC_IDENTITY_TOKEN_FILE",
			"ANTHROPIC_SERVICE_ACCOUNT_ID",
			"ANTHROPIC_WORKSPACE_ID",
			"ANTHROPIC_ORGANIZATION_ID",
		],
		// Profiles and the keyless Console sign-in live here, not under CLAUDE_CONFIG_DIR.
		dirs: { ANTHROPIC_CONFIG_DIR: "anthropic" },
		endpoint: "ANTHROPIC_BASE_URL",
		// The same page: on macOS the OAuth token sits in the Keychain, not the config folder;
		// a custom CLAUDE_CONFIG_DIR adds a hash suffix to this name.
		keychain: { platform: "darwin", entry: "Claude Code-credentials" },
	},
	subagentLimits: {
		depth: { env: "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH" },
		concurrency: { env: "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS" },
	},
	probeIsolation: claudeProbeIsolation,
	cleanProfile: claudeCleanIsolation,
	leaveOut: claudeLeaveOut,
	history: {
		env: ["CLAUDE_CONFIG_DIR"],
	},
} satisfies AgentDescriptor;
