// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const agentAgents = define.setting({
	id: "agent.agents",
	page: "agent",
	anchor: "harness-registry",
	label: "Agents",
	sentence: "The coding agents on this computer; add one or check it.",
	also: "claude code codex opencode cursor install sign in",
	nav: true,
});

export const agentSubAgentDepthAndConcurrency = define.setting({
	id: "agent.subAgentDepthAndConcurrency",
	page: "agent",
	anchor: "harness-subagents",
	label: "Sub-agents",
	sentence: "Limits on the sub-agents inside one agent's turn.",
	also: "subagent sub-agent",
	nav: true,
});

export const agentResumeAfterAUsageLimit = define.setting({
	id: "agent.resumeAfterAUsageLimit",
	page: "agent",
	anchor: "harness-resume-after-limit-row",
	label: "Resume after a usage limit",
	sentence: "The run carries on when the limit resets.",
	also: "limit quota",
	description:
		"When an agent hits its usage limit, PrismaLens schedules the run to continue at the reset time the agent reports. Off leaves the run stopped until you send a message.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "resumeAfterLimit" },
	sensitivity: "read",
});

export const agentResumeAfterARestart = define.setting({
	id: "agent.resumeAfterARestart",
	page: "agent",
	anchor: "harness-resume-after-restart-row",
	label: "Resume after a restart",
	sentence:
		"Runs a restart cut off carry on when PrismaLens starts again within a day.",
	description:
		"Runs that a restart of PrismaLens cut off continue when it starts again within a day. Off leaves them stopped.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "resumeAfterRestart" },
	sensitivity: "read",
});

export const agentWhenAConversationHasGoneCold = define.setting({
	id: "agent.whenAConversationHasGoneCold",
	page: "agent",
	anchor: "harness-cold-resume-row",
	label: "When a conversation has gone cold",
	sentence: "Large conversations re-read everything once idle.",
	also: "cache expired resume cold",
	description:
		"When a thread has been idle past its agent's cache lifetime and its context is above the token threshold (50,000 by default), the next message re-reads the whole context at full price. Ask shows the choice, Compact summarises first, Send sends as is.",
	default: { value: "ask" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "coldResume" },
	sensitivity: "read",
});

export const agentOnlyPassNamedVariables = define.setting({
	id: "agent.onlyPassNamedVariables",
	page: "agent",
	anchor: "harness-strict-env-row",
	label: "Only pass named variables",
	sentence: "Agents get named variables only, not your environment.",
	also: "environment env secrets",
	description:
		"On: agents get only the variables named on each agent's page plus the few a process needs to start, not your whole environment. Off passes your environment through.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "strictEnv" },
	sensitivity: "read",
});

/** Drawn on each agent's own page, so search opens the Agents page's top. */
export const agentUseSharedSet = define.setting({
	id: "agent.useSharedSet",
	page: "agent",
	label: "Use shared tools and instructions",
	sentence:
		"This agent gets every tool in Tools, and your shared instructions.",
	also: "prismalens set mcp server",
	description:
		"Whether this agent gets your shared MCP servers and instructions. Kept per agent.",
	default: { follows: "not shared with" },
	scope: "agent",
	store: { kind: "settings", key: "AGENT_SHARED_SET", path: "instructionsFor" },
	sensitivity: "read",
});

export const agentCheckEvery = define.setting({
	id: "agent.checkEvery",
	page: "agent",
	anchor: "harness-check-every-row",
	label: "Check every",
	sentence: "Agents with a safe check are checked in the background.",
	also: "refresh background check interval",
	description:
		"Minutes between background checks of agents that have a safe check: 0, 5, 15, 30 or 60. 0 turns checks off.",
	default: { value: 15 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "refreshMinutes" },
	sensitivity: "read",
});

export const agentCleanProfile = define.setting({
	id: "agent.cleanProfile",
	page: "agent",
	anchor: "agent-clean-profile-row",
	label: "Clean profile",
	sentence: "Skips your hooks and plugins.",
	also: "hooks plugins mcp isolate",
	description:
		"Runs of this agent skip your own hooks and plugins; its sign-in is kept. Only agents whose registry entry supports it show the switch. Kept per agent.",
	default: { value: false },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "cleanProfile" },
	sensitivity: "read",
});

export const agentSubagentDepth = define.setting({
	id: "agent.subagentDepth",
	page: "agent",
	label: "Sub-agent depth",
	sentence: "How deep sub-agents inside one turn may nest.",
	also: "subagent nesting depth",
	description:
		"Levels of sub-agents an agent may start inside one turn, 1 to 8. Unset uses the agent's own default.",
	default: { follows: "the agent's own" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "subagentDepth" },
	sensitivity: "read",
});

export const agentSubagentConcurrency = define.setting({
	id: "agent.subagentConcurrency",
	page: "agent",
	label: "Sub-agents at once",
	sentence: "How many sub-agents inside one turn may run at once.",
	also: "subagent parallel concurrency",
	description:
		"Sub-agents one turn may run at the same time, 1 to 8. Unset uses the agent's own default; more at once uses more tokens.",
	default: { follows: "the agent's own" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "subagentConcurrency" },
	sensitivity: "read",
});

export const agentSharedInstructions = define.setting({
	id: "agent.sharedInstructions",
	page: "agent",
	anchor: "agent-shared-set",
	label: "Shared instructions",
	sentence: "Sent to the agents you pick and kept with each thread.",
	also: "instructions prompt prismalens set",
	description:
		"Instructions PrismaLens adds to every session of the agents you pick, up to 32,768 characters.",
	default: { value: "" },
	scope: "server",
	store: { kind: "settings", key: "AGENT_SHARED_SET", path: "instructions" },
	sensitivity: "private",
});

export const agentSharedServers = define.setting({
	id: "agent.sharedServers",
	page: "tools",
	anchor: "tools-shared",
	label: "Shared with your agents",
	sentence: "MCP servers PrismaLens gives to the agents you pick.",
	also: "tools mcp server service connect prismalens set",
	description:
		"MCP servers handed to the agents you pick. Their configs can hold tokens, so an agent sees only whether each is set.",
	default: { follows: "no servers" },
	scope: "server",
	store: { kind: "settings", key: "AGENT_SHARED_SERVERS" },
	sensitivity: "credential",
});

export const agentRunsAtOncePerAgent = define.setting({
	id: "agent.runsAtOncePerAgent",
	page: "agent",
	label: "Runs at once per agent",
	sentence: "A cap on runs at once for one agent.",
	also: "concurrency per agent limit",
	description:
		"Runs one agent may work at the same time. Unset has no cap of its own.",
	default: { follows: "no cap" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "concurrency.perAgent" },
	sensitivity: "read",
});

export const agentColdResumeTokens = define.setting({
	id: "agent.coldResumeTokens",
	page: "agent",
	label: "Cold conversation threshold",
	sentence: "Context size above which a cold conversation asks first.",
	also: "cold tokens threshold",
	description:
		"Context tokens above which a conversation gone cold follows When a conversation has gone cold, 0 to 10,000,000. Smaller conversations send as is.",
	default: { value: 50000 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "coldResumeTokens" },
	sensitivity: "read",
});

export const agentCompactIdle = define.setting({
	id: "agent.compactIdle",
	page: "agent",
	anchor: "harness-compact-idle-row",
	label: "Compact idle conversations",
	sentence: "Before the agent's cache expires",
	also: "compact idle cache",
	description:
		"Idle threads are compacted before their agent's prompt cache expires, so the next message is cheaper. Compacting costs one turn. Shown only when an agent states a cache lifetime.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "compactIdle" },
	sensitivity: "read",
});

export const agentOff = define.setting({
	id: "agent.off",
	page: "agent",
	label: "Turned off",
	sentence: "A turned-off agent is kept but skipped for new runs.",
	also: "disable turn off agent",
	description:
		"Agents turned off stay listed with their settings but are skipped for new runs.",
	default: { follows: "on" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "off" },
	sensitivity: "read",
});

export const agentAdded = define.setting({
	id: "agent.added",
	page: "agent",
	label: "Added by hand",
	sentence: "Agents you added that did not pass their check are listed anyway.",
	also: "add agent manual",
	description:
		"Agents put through Add agent that did not pass its check, listed anyway.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "added" },
	sensitivity: "read",
});

export const agentBinaryPath = define.setting({
	id: "agent.binaryPath",
	page: "agent",
	label: "Program",
	sentence: "The agent's own program; empty uses PATH.",
	also: "binary path executable program",
	description:
		"The absolute path of the agent's program. Empty finds it on PATH. Kept per agent.",
	default: { follows: "found on PATH" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "binaryPaths" },
	sensitivity: "private",
});

export const agentConfigDir = define.setting({
	id: "agent.configDir",
	page: "agent",
	label: "Config folder",
	sentence: "The folder the agent's config variable points at.",
	also: "config folder directory home",
	description:
		"The folder the agent reads its own config from. Empty uses the agent's own. Kept per agent.",
	default: { follows: "the agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "configDirs" },
	sensitivity: "private",
});

export const agentLaunchArgs = define.setting({
	id: "agent.launchArgs",
	page: "agent",
	label: "Launch arguments",
	sentence: "Passed to the agent's own program each time it starts.",
	also: "launch arguments flags command line options",
	description:
		"Arguments the agent's program is started with, run without a shell. Claude Code takes them as --name or --name value. Kept per agent.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "launchArgs" },
	sensitivity: "private",
});

export const agentName = define.setting({
	id: "agent.name",
	page: "agent",
	label: "Display name",
	sentence: "What PrismaLens calls the agent.",
	also: "rename label display name",
	description:
		"Your own name for an agent, shown wherever PrismaLens lists it. Empty uses the agent's own. Kept per agent.",
	default: { follows: "the agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "names" },
	sensitivity: "read",
});

export const agentVariables = define.setting({
	id: "agent.variables",
	page: "agent",
	label: "Variables",
	sentence: "Environment variables set for this agent's runs.",
	also: "environment env variables secrets",
	description:
		"Variables set for every run of this agent. Values are never read back; an agent sees only their names.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS_ENV" },
	sensitivity: "credential",
});

export const agentLocalAgent = define.setting({
	id: "agent.localAgent",
	page: "agent",
	label: "Local agent command",
	sentence: "The command and arguments of your own ACP agent.",
	also: "acp local custom command",
	description:
		"The program and arguments that start your own ACP agent, run without a shell.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "localAgent" },
	sensitivity: "private",
});
