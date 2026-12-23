// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** How many threads one thread's agent may run at once (#1101 cat 10). */
export const perStarter = define.setting({
	id: "organizer.perStarter",
	page: "organizer",
	group: "Threads agents start",
	order: 2,
	anchor: "agent-threads-children-row",
	label: "Running, started by one thread",
	sentence: "How many threads started from one thread may run at once.",
	also: "organizer limit started",
	description:
		"How many threads started from one thread may run at the same time. They run on their own.",
	default: { value: 4 },
	scope: "server",
	store: { kind: "settings", key: "threads.tree", path: "children" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 20, unit: "threads" },
	hostOnly: true,
});

/** How many agent-started threads may run at once, checked in one lane across start chains. */
export const atOnce = define.setting({
	id: "organizer.atOnce",
	page: "organizer",
	group: "Threads agents start",
	order: 3,
	anchor: "agent-threads-perTree-row",
	label: "Running in total",
	sentence: "How many agent-started threads may run at once.",
	also: "organizer limit",
	description:
		"How many agent-started threads may run at once, whichever threads started them.",
	default: { value: 10 },
	scope: "server",
	store: { kind: "settings", key: "threads.tree", path: "perTree" },
	sensitivity: "read",
	control: { kind: "number", min: 2, max: 50, unit: "threads" },
	hostOnly: true,
});

export const perDay = define.setting({
	id: "organizer.perDay",
	page: "organizer",
	group: "Threads agents start",
	order: 4,
	anchor: "agent-threads-turnsPerDay-row",
	label: "Starts and messages",
	sentence: "Thread starts and messages agents send in 24 hours.",
	also: "organizer limit daily cap turns",
	description:
		"Thread starts plus messages agents send to threads, counted over 24 hours. Past it agents are refused until the count falls.",
	default: { value: 1000 },
	scope: "server",
	store: { kind: "settings", key: "threads.tree", path: "turnsPerDay" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 1000, unit: "a day" },
	hostOnly: true,
});

/** Past it, messages between two threads are held unread and wake neither. */
export const pairPerDay = define.setting({
	id: "organizer.pairPerDay",
	page: "organizer",
	group: "Threads agents start",
	order: 5,
	anchor: "agent-threads-pairPerDay-row",
	label: "Messages per pair",
	sentence: "Messages between two threads in 24 hours before they stay unread.",
	also: "organizer limit loop pair cap",
	description:
		"Messages between one pair of threads in 24 hours. Past it they are held unread and wake neither thread.",
	default: { value: 200 },
	scope: "server",
	store: { kind: "settings", key: "threads.tree", path: "pairPerDay" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 200, unit: "a day" },
	hostOnly: true,
});

/** A thread's cron limits (#1334 L10); a refusal names the one it hit. */
export const cronJobs = define.setting({
	id: "organizer.cronJobs",
	page: "organizer",
	group: "Repeated prompts",
	order: 1,
	label: "Prompts per thread",
	sentence: "How many repeated prompts an agent may keep on one thread.",
	also: "cron jobs schedule limit recurring",
	description:
		"How many repeated prompts an agent may keep on one thread, 1 to 200.",
	default: { value: 50 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.jobs" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 200, unit: "prompts" },
});

export const cronMinGap = define.setting({
	id: "organizer.cronMinGap",
	page: "organizer",
	group: "Repeated prompts",
	order: 2,
	label: "Shortest gap",
	sentence: "Minutes between two fires of one repeated prompt.",
	also: "cron gap interval minutes schedule",
	description:
		"Least minutes between two fires of one repeated prompt, 1 to 1440.",
	default: { value: 5 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.minGapMinutes" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 1440, unit: "minutes" },
});

export const cronExpiry = define.setting({
	id: "organizer.cronExpiry",
	page: "organizer",
	group: "Repeated prompts",
	order: 3,
	label: "Prompts end after",
	sentence: "Days a repeated prompt keeps firing before it ends.",
	also: "cron expiry expires days schedule",
	description:
		"Days a repeated prompt keeps firing before it ends after one last fire, 1 to 365.",
	default: { value: 30 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "cron.expiresDays" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 365, unit: "days" },
});

/** Runs past the cap wait in the queue; `PRISMALENS_DISPATCH_CONCURRENCY` wins when set. */
export const runsAtOnce = define.setting({
	id: "agent.runsAtOnce",
	page: "organizer",
	group: "Runs",
	order: 1,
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
	control: { kind: "number", min: 1, max: 100, unit: "runs" },
	hostOnly: true,
});

/** What each agent can honour comes from its registry fact `subagentsOnStop`, never from here. */
export const subagentsOnStop = define.setting({
	id: "agent.subagentsOnStop",
	page: "threads",
	group: "While you talk",
	order: 1,
	anchor: "harness-subagents-stop-row",
	label: "Sub-agents when you stop a turn",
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
	hostOnly: true,
});

/** How an edited message's turn continues (#1193); an agent that can't cut its session replays. */
export const rewindSession = define.setting({
	id: "agent.rewindSession",
	page: "threads",
	group: "While you talk",
	order: 2,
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
