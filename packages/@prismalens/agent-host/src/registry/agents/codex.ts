// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentDescriptor } from "../agents.js";
import { codexServedModels } from "../codex-models.js";
import { codexLeaveOut, codexProbeIsolation } from "../isolation.js";
import { probed } from "../row.js";

export const codex = {
	id: "codex",
	label: "Codex",
	binary: "codex-acp",
	companionBinary: "codex",
	adapterPackage: "@agentclientprotocol/codex-acp",
	acpArgs: () => [],
	acpEnv: ({ companionPath, shipped }) => ({
		// codex-acp reads an env key only once the client picks its api-key method (#634).
		DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: "api-key" }),
		// The shipped adapter has no codex of its own; a PATH install keeps its bundled one (#818).
		...(shipped && companionPath ? { CODEX_PATH: companionPath } : {}),
	}),
	// codex-acp README: CODEX_API_KEY wins over OPENAI_API_KEY for the api-key method.
	providerKeys: ["CODEX_API_KEY", "OPENAI_API_KEY"],
	// codex-acp 2.2.2 src/AgentMode.ts, set through its `mode` config option. Before 2.0 there was
	// no workspace-write (codex-acp#480); the fallback keeps an older PATH install working.
	levels: {
		supervised: {
			mode: "read-only",
			mechanism: "acp-config",
			enforcement: "native",
		},
		"auto-edits": {
			mode: "workspace-write",
			fallbackMode: "read-only",
			mechanism: "acp-config",
			enforcement: "native",
		},
		auto: { mode: "agent", mechanism: "acp-config", enforcement: "native" },
		"full-access": {
			mode: "agent-full-access",
			mechanism: "acp-config",
			enforcement: "native",
		},
	},
	autoReviewer: { mode: "agent" },
	modeNames: {
		"read-only": "Read-only",
		"workspace-write": "Workspace access",
		agent: "Auto review",
		"agent-full-access": "Full access",
	},
	modeMechanism: "acp",
	sandboxedModes: ["read-only", "workspace-write", "agent"],
	modelVia: "acp",
	servedModels: codexServedModels,
	configDir: { envKey: "CODEX_HOME", shownDefault: "~/.codex" },
	loginEnvKeys: ["CODEX_HOME"],
	modelConfigFiles: ["{configDir}/config.toml"],
	instanceHome: "configDir",
	// codex-rs/login auth manager and workload identity; without DEFAULT_AUTH_REQUEST the adapter uses the home's own login.
	instanceCredentials: {
		unset: [
			"CODEX_API_KEY",
			"OPENAI_API_KEY",
			"CODEX_ACCESS_TOKEN",
			"OPENAI_FEDERATION_RULE_ID",
			"OPENAI_IDENTITY_TOKEN_FILE",
			"OPENAI_IDENTITY_TOKEN_SOURCE",
			"OPENAI_SPIFFE_AUDIENCE",
			"OPENAI_SPIFFE_ID",
			"OPENAI_WORKLOAD_IDENTITY_CONTEXT",
			"SPIFFE_ENDPOINT_SOCKET",
			"DEFAULT_AUTH_REQUEST",
		],
		endpoint: "OPENAI_BASE_URL",
	},
	// codex-acp takes Codex's `agents.max_depth` / `max_threads` through CODEX_CONFIG, not `-c` (README, Runtime options).
	subagentLimits: {
		depth: { jsonEnv: "CODEX_CONFIG", path: ["agents", "max_depth"] },
		concurrency: { jsonEnv: "CODEX_CONFIG", path: ["agents", "max_threads"] },
	},
	facts: {
		...probed({
			loadSession: true,
			images: true,
			embeddedContext: true,
			directories: true,
		}),
		terminalOutputDelta: {
			value: true,
			via: "source",
			verifiedAt: { cli: "0.172.0", adapter: "2.12.1" },
			where:
				"dist/index.js:37303,37351 AIR metadata disables implicit terminal_output_delta",
		},
		sessionFailure: {
			value: true,
			via: "source",
			verifiedAt: { cli: "0.172.0", adapter: "2.12.1" },
			where:
				"dist/index.js:33070 clientSupportsAirCapability, :40171 getTerminalSessionFailureMeta, :52924 AIR_SESSION_FAILURE_KEY",
		},
		// A message cuts off the words it writes, never a tool; a stopped turn drops one no request held.
		midTurn: {
			value: { since: "0.180.0", keeps: ["*"], tells: "went-on" },
			via: "source",
			verifiedAt: { cli: "0.180.0", adapter: "2.12.1" },
			where:
				"dist/index.js:55516 tryInjectSteeringRequest; ACP v1 is not told when it lands (:54222)",
		},
		subagentsOnStop: {
			value: {
				stop: false,
				finish: false,
				note: "Codex decides: a stop interrupts its main conversation and every sub-agent turn running under it.",
			},
			via: "source",
			verifiedAt: { cli: "0.172.0", adapter: "2.12.1" },
			where:
				"src/CodexAcpServer.ts cancel(), interruptSessionTurn, interruptStandardChildren",
		},
		// A turn-level fork, but no tail PrismaLens can check: a load auto-starts a goal turn (#1193).
		rewindVia: {
			value: "replay",
			via: "source",
			verifiedAt: { cli: "0.172.0", adapter: "2.12.1" },
			where: "dist/index.js resolveForkTurnId, readAirForkPoint",
		},
	},
	probeIsolation: codexProbeIsolation,
	leaveOut: codexLeaveOut,
	history: {
		env: ["CODEX_HOME"],
	},
} satisfies AgentDescriptor;
