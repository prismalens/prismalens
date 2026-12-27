// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** A thread's cron limits (#1334 L10); a refusal names the one it hit. */
export const cronJobs = define.setting({
	id: "agent.cronJobs",
	page: "agent",
	label: "Schedules per thread",
	sentence: "How many schedules one thread may have.",
	also: "cron jobs repeated prompts limit recurring",
	description: "How many schedules one thread may have, 1 to 200.",
	default: { value: 50 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.jobs" },
	sensitivity: "read",
});

export const cronMinGap = define.setting({
	id: "agent.cronMinGap",
	page: "agent",
	label: "Least time between repeats",
	sentence: "Minutes between two messages of one schedule.",
	also: "cron gap interval minutes schedule",
	description: "Least minutes between two messages of one schedule, 1 to 1440.",
	default: { value: 5 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.minGapMinutes" },
	sensitivity: "read",
});

export const cronExpiry = define.setting({
	id: "agent.cronExpiry",
	page: "agent",
	label: "An agent's schedules last",
	sentence: "Days before a schedule an agent made switches off.",
	also: "cron expiry expires days schedule",
	description:
		"Days before a schedule an agent made switches off, 1 to 365. Yours never do.",
	default: { value: 30 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.expiresDays" },
	sensitivity: "read",
});

/** Runs past the cap wait in the queue; `PRISMALENS_DISPATCH_CONCURRENCY` wins when set. */
export const runsAtOnce = define.setting({
	id: "agent.runsAtOnce",
	page: "agent",
	label: "Runs at once",
	sentence: "How many runs work at the same time, in total and per agent.",
	also: "concurrency parallel queue limit slots",
	description:
		"How many runs work at the same time across all agents, 1 to 100. Runs past it wait in the queue.",
	default: { value: 5 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "concurrency.total" },
	sensitivity: "read",
	env: "PRISMALENS_DISPATCH_CONCURRENCY",
});

/** What each agent can honour comes from its registry fact `subagentsOnStop`, never from here. */
export const subagentsOnStop = define.setting({
	id: "agent.subagentsOnStop",
	page: "agent",
	anchor: "harness-subagents-stop-row",
	label: "When you stop a turn",
	sentence: "Whether a turn's running sub-agents stop with it or finish.",
	also: "subagent sub-agent cancel interrupt stop cascade",
	description:
		"When you stop a turn, its running sub-agents stop too, or finish their work. Agents that can't honour finish always stop.",
	default: { value: "stop" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "subagentsOnStop" },
	sensitivity: "read",
	options: [
		{ value: "stop", label: "Stop them too" },
		{ value: "finish", label: "Let them finish" },
	],
});

/** How an edited message's turn continues (#1193); an agent that can't cut its session replays. */
export const rewindSession = define.setting({
	id: "agent.rewindSession",
	page: "agent",
	anchor: "harness-rewind-session-row",
	label: "When you edit a sent message",
	sentence: "How the agent's session continues after an edit.",
	also: "edit rewind fork replay session message",
	description:
		"After you edit a sent message, the agent either keeps its own session up to that message, or starts a new session given the conversation so far. Agents that can't cut a session always replay.",
	default: { value: "fork" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "rewindSession" },
	sensitivity: "read",
	options: [
		{ value: "fork", label: "Keep the agent's session up to the message" },
		{
			value: "replay",
			label: "Start a new session with the conversation so far",
		},
	],
});
