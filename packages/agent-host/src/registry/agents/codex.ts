// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentDescriptor } from "../agents.js";
import { codexServedModels } from "../codex-models.js";
import { codexLeaveOut, codexProbeIsolation } from "../isolation.js";
import { lineBreakIn } from "../launch-args.js";
import { probed } from "../row.js";

export const codex = {
	id: "codex",
	label: "Codex",
	binary: "codex-acp",
	companionBinary: "codex",
	adapterPackage: "@agentclientprotocol/codex-acp",
	acpArgs: () => [],
	launchArgsVia: "program",
	refuseLaunchArgs: lineBreakIn,
	acpEnv: ({ companionPath, shipped, userProgram }) => ({
		// codex-acp reads an env key only once the client picks its api-key method (#634).
		DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: "api-key" }),
		// The shipped adapter has no codex of its own; a PATH install keeps its bundled one (#818).
		...((shipped || userProgram) && companionPath
			? { CODEX_PATH: companionPath }
			: {}),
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
	// codex-rs/login auth manager and workload identity; without DEFAULT_AUTH_REQUEST the adapter uses the home's own login, with it a stored key.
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
		keyRequest: "DEFAULT_AUTH_REQUEST",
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
			verifiedAt: { cli: "0.180.0", adapter: "2.18.0" },
			where:
				"dist/index.js ClientCapabilities terminalOutputFormat: an AIR client gets no output chunks unless it asks",
		},
		sessionFailure: {
			value: true,
			via: "source",
			verifiedAt: { cli: "0.180.0", adapter: "2.18.0" },
			where:
				"dist/index.js getTerminalSessionFailureMeta on the prompt result; finishPromptTurn rejects a quota stop with -32003",
		},
		// The adapter sends no notice when Codex takes one; the next request's usage shows it went on with it.
		midTurn: {
			value: { tells: "usage" },
			via: "source",
			verifiedAt: { cli: "0.180.0", adapter: "2.18.0" },
			where: "dist/index.js _session/steering, turn/steer",
		},
		// The adapter's cancel interrupts running sub-agent threads, and a stopped run also closes
		// the agent's process.
		subagentsOnStop: {
			value: {
				stop: false,
				finish: false,
				note: "A stop ends Codex's main conversation and every sub-agent working under it.",
			},
			via: "source",
			verifiedAt: { cli: "0.180.0", adapter: "2.18.0" },
			where:
				"dist/index.js interruptSessionTurn, interruptChildren; src/index.ts stdin close ends the app-server",
		},
		// A turn-level fork, but no tail PrismaLens can check: a load auto-starts a goal turn (#1193).
		rewindVia: {
			value: "replay",
			via: "source",
			verifiedAt: { cli: "0.180.0", adapter: "2.18.0" },
			where: "dist/index.js resolveForkTurnId, readAirForkPoint",
		},
	},
	probeIsolation: codexProbeIsolation,
	leaveOut: codexLeaveOut,
	history: {
		env: ["CODEX_HOME"],
	},
} satisfies AgentDescriptor;
