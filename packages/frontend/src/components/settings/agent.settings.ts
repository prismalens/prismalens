// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const agentAgents = define.setting({
	id: "agent.agents",
	page: "agent",
	group: "Agents",
	anchor: "harness-registry",
	label: "Agents",
	sentence: "The coding agents on this computer; add one or check it.",
	also: "claude code codex opencode cursor install sign in",
	nav: true,
});

export const agentResumeAfterAUsageLimit = define.setting({
	id: "agent.resumeAfterAUsageLimit",
	page: "threads",
	group: "Long conversations",
	order: 1,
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
	hostOnly: true,
});

export const agentResumeAfterARestart = define.setting({
	id: "agent.resumeAfterARestart",
	page: "threads",
	group: "Long conversations",
	order: 2,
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
	hostOnly: true,
});

export const agentUnattendedTurnLimit = define.setting({
	id: "agent.unattendedTurnLimit",
	page: "organizer",
	group: "Runs",
	order: 3,
	anchor: "harness-unattended-turn-limit-row",
	label: "Longest scheduled turn",
	sentence:
		"How long a scheduled turn may run. Threads you start have no limit.",
	also: "timeout time limit wall clock minutes schedule",
	description:
		"Minutes a scheduled turn may run before it is stopped. Threads you start yourself have no limit.",
	default: { value: 15 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "unattendedTurnMinutes" },
	sensitivity: "read",
	options: [
		{ value: 5, label: "5 minutes" },
		{ value: 15, label: "15 minutes" },
		{ value: 30, label: "30 minutes" },
		{ value: 60, label: "1 hour" },
		{ value: 120, label: "2 hours" },
		{ value: 240, label: "4 hours" },
		{ value: 480, label: "8 hours" },
	],
	hostOnly: true,
});

export const agentWhenAConversationHasGoneCold = define.setting({
	id: "agent.whenAConversationHasGoneCold",
	page: "threads",
	group: "Long conversations",
	order: 3,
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
	options: [
		{ value: "ask", label: "Ask" },
		{ value: "compact", label: "Compact, then send" },
		{ value: "send", label: "Send as is" },
	],
	hostOnly: true,
});

export const agentOnlyPassNamedVariables = define.setting({
	id: "agent.onlyPassNamedVariables",
	page: "permissions",
	group: "What agents receive",
	order: 2,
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
	hostOnly: true,
});

export const agentSharedSet = define.setting({
	id: "agent.sharedSet",
	page: "agent",
	group: "PrismaLens set",
	anchor: "agent-shared-set",
	label: "PrismaLens set",
	sentence:
		"Instructions and MCP servers PrismaLens sends to the agents you pick.",
	also: "shared mcp server instructions setup",
	nav: true,
});

/** Drawn on each agent's own page, so search opens the Agents page's top. */
export const agentUseSharedSet = define.setting({
	id: "agent.useSharedSet",
	page: "agent",
	group: "On each agent's page",
	order: 1,
	label: "Uses the PrismaLens set",
	sentence: "This agent gets the PrismaLens set's instructions and servers.",
	also: "shared mcp server instructions",
	description:
		"Whether this agent gets the PrismaLens set's instructions and MCP servers. Kept per agent.",
	default: { follows: "not in the set" },
	scope: "agent",
	store: { kind: "settings", key: "AGENT_SHARED_SET", path: "instructionsFor" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const agentCheckEvery = define.setting({
	id: "agent.checkEvery",
	page: "agent",
	group: "Checks",
	anchor: "harness-check-every-row",
	label: "Check agents every",
	sentence: "Agents with a safe check are checked in the background.",
	also: "refresh background check interval",
	description:
		"Minutes between background checks of agents that have a safe check: 0, 5, 15, 30 or 60. 0 turns checks off.",
	default: { value: 15 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "refreshMinutes" },
	sensitivity: "read",
	options: [
		{ value: 0, label: "Off" },
		{ value: 5, label: "5 minutes" },
		{ value: 15, label: "15 minutes" },
		{ value: 30, label: "30 minutes" },
		{ value: 60, label: "1 hour" },
	],
	hostOnly: true,
});

export const agentCleanProfile = define.setting({
	id: "agent.cleanProfile",
	page: "agent",
	group: "On each agent's page",
	order: 6,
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
	control: { kind: "agents" },
	hostOnly: true,
});

export const agentSubagentDepth = define.setting({
	id: "agent.subagentDepth",
	page: "organizer",
	group: "Sub-agents in one turn",
	order: 1,
	label: "Sub-agent depth",
	sentence: "How deep sub-agents inside one turn may nest.",
	also: "subagent nesting depth",
	description:
		"Levels of sub-agents an agent may start inside one turn, 1 to 8. Unset uses the agent's own default.",
	default: { follows: "agent's own" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "subagentDepth" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 8, unit: "levels" },
	hostOnly: true,
});

export const agentSubagentConcurrency = define.setting({
	id: "agent.subagentConcurrency",
	page: "organizer",
	group: "Sub-agents in one turn",
	order: 2,
	label: "Sub-agents at once",
	sentence: "How many sub-agents inside one turn may run at once.",
	also: "subagent parallel concurrency",
	description:
		"Sub-agents one turn may run at the same time, 1 to 8. Unset uses the agent's own default; more at once uses more tokens.",
	default: { follows: "agent's own" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "subagentConcurrency" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 8 },
	hostOnly: true,
});

export const agentSharedInstructions = define.setting({
	id: "agent.sharedInstructions",
	page: "agent",
	group: "PrismaLens set",
	label: "PrismaLens instructions",
	sentence: "Your text PrismaLens sends to the agents in its set.",
	also: "instructions prompt shared",
	description:
		"Instructions PrismaLens adds to every session of the agents in the set, up to 32,768 characters.",
	default: { value: "" },
	scope: "server",
	store: { kind: "settings", key: "AGENT_SHARED_SET", path: "instructions" },
	sensitivity: "private",
	control: { kind: "panel", in: "agent.sharedSet" },
});

export const agentSharedServers = define.setting({
	id: "agent.sharedServers",
	page: "agent",
	group: "PrismaLens set",
	label: "PrismaLens MCP servers",
	sentence: "MCP servers PrismaLens gives the agents in its set.",
	also: "mcp servers shared",
	description:
		"MCP servers handed to the agents in the set. Their configs can hold tokens, so an agent sees only whether each is set.",
	default: { follows: "no servers" },
	scope: "server",
	store: { kind: "settings", key: "AGENT_SHARED_SERVERS" },
	sensitivity: "credential",
	control: { kind: "panel", in: "agent.sharedSet" },
});

export const agentRunsAtOncePerAgent = define.setting({
	id: "agent.runsAtOncePerAgent",
	page: "organizer",
	group: "Runs",
	order: 2,
	label: "Runs at once per agent",
	sentence: "A lower cap on runs at once for one agent.",
	also: "concurrency per agent limit",
	description:
		"Runs one agent may work at the same time, 1 to 100, below the total. Unset has no cap of its own.",
	default: { follows: "no cap" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "concurrency.perAgent" },
	sensitivity: "read",
	control: { kind: "own", wide: true },
	hostOnly: true,
});

export const agentColdResumeTokens = define.setting({
	id: "agent.coldResumeTokens",
	page: "threads",
	group: "Long conversations",
	order: 4,
	label: "Counts as large from",
	sentence: "Context size above which a cold conversation asks first.",
	also: "cold tokens threshold",
	description:
		"Context tokens above which a conversation gone cold follows When a conversation has gone cold, 0 to 10,000,000. Smaller conversations send as is.",
	default: { value: 50000 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "coldResumeTokens" },
	sensitivity: "read",
	control: { kind: "number", min: 0, max: 10000000, unit: "tokens" },
	hostOnly: true,
});

export const agentCompactIdle = define.setting({
	id: "agent.compactIdle",
	page: "threads",
	group: "Long conversations",
	order: 5,
	anchor: "harness-compact-idle-row",
	label: "Compact idle conversations",
	sentence: "Shortens an idle conversation before the agent's cache expires.",
	also: "compact idle cache",
	description:
		"Idle threads are compacted before their agent's prompt cache expires, so the next message is cheaper. Compacting costs one turn. Shown only when an agent states a cache lifetime.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "compactIdle" },
	sensitivity: "read",
	hostOnly: true,
});

export const agentOff = define.setting({
	id: "agent.off",
	page: "agent",
	group: "On each agent's page",
	order: 2,
	label: "Turned off",
	sentence: "A turned-off agent is kept but skipped for new runs.",
	also: "disable turn off agent",
	description:
		"Agents turned off stay listed with their settings but are skipped for new runs.",
	default: { follows: "on" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "off" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const agentAdded = define.setting({
	id: "agent.added",
	page: "agent",
	group: "On each agent's page",
	order: 8,
	label: "Listed without passing its check",
	sentence: "Agents you added that did not pass their check are listed anyway.",
	also: "add agent manual",
	description:
		"Agents put through Add agent that did not pass its check, listed anyway.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "added" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const agentBinaryPath = define.setting({
	id: "agent.binaryPath",
	page: "agent",
	group: "On each agent's page",
	order: 3,
	label: "Agent program",
	sentence: "The agent's own program; empty uses PATH.",
	also: "binary path executable program",
	description:
		"The absolute path of the agent's program. Empty finds it on PATH. Kept per agent.",
	default: { follows: "found on PATH" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "binaryPaths" },
	sensitivity: "private",
	control: { kind: "agents" },
	hostOnly: true,
});

export const agentConfigDir = define.setting({
	id: "agent.configDir",
	page: "agent",
	group: "On each agent's page",
	order: 4,
	label: "Config folder",
	sentence: "The folder the agent's config variable points at.",
	also: "config folder directory home",
	description:
		"The folder the agent reads its own config from. Empty uses the agent's own. Kept per agent.",
	default: { follows: "agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "configDirs" },
	sensitivity: "private",
	control: { kind: "agents" },
	hostOnly: true,
});

export const agentVariables = define.setting({
	id: "agent.variables",
	page: "agent",
	group: "On each agent's page",
	order: 5,
	label: "Environment variables",
	sentence: "Environment variables set for this agent's runs.",
	also: "environment env variables secrets",
	description:
		"Variables set for every run of this agent. Values are never read back; an agent sees only their names.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS_ENV" },
	sensitivity: "credential",
	control: { kind: "agents" },
	hostOnly: true,
});

export const agentLocalAgent = define.setting({
	id: "agent.localAgent",
	page: "agent",
	group: "On each agent's page",
	order: 7,
	label: "Local agent command",
	sentence: "The command and arguments of your own ACP agent.",
	also: "acp local custom command",
	description:
		"The program and arguments that start your own ACP agent, run without a shell.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "localAgent" },
	sensitivity: "private",
	control: { kind: "agents" },
	hostOnly: true,
});
