// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/registry";

/** The details box's blocks in their default order; a person moves them by their label. */
export const boxBlocks = defineClosed(
	"boxBlock",
	["workspace", "code", "agents"] as const,
	{
		workspace: { label: "Workspace" },
		code: { label: "Code" },
		agents: { label: "Agents" },
	},
);

export type BoxBlockId = (typeof boxBlocks.members)[number];

interface BoxItem {
	/** Its name in the list that chooses what shows. */
	label: string;
	block: BoxBlockId;
	/** Hidden until a person ticks it. */
	off?: true;
}

/**
 * What the box can show, top to bottom, each a row a person can hide. A warning is not
 * here: it shows whenever it holds.
 */
export const boxItems = defineClosed(
	"boxItem",
	[
		"place",
		"machine",
		"branch",
		"changes",
		"pr",
		"context",
		"usage",
		"limits",
		"schedule",
		"subagents",
		"commands",
		"plan",
		"started",
	] as const,
	{
		place: { label: "Project folder", block: "workspace" },
		machine: { label: "Computer", block: "workspace", off: true },
		branch: { label: "Branch", block: "code" },
		changes: { label: "Changes", block: "code" },
		pr: { label: "Pull request", block: "code" },
		context: { label: "Context", block: "agents" },
		usage: { label: "Usage", block: "agents" },
		limits: { label: "Plan limits", block: "agents" },
		schedule: { label: "Schedule", block: "agents" },
		subagents: { label: "Sub-agents", block: "agents" },
		commands: { label: "Running commands", block: "agents" },
		plan: { label: "Plan", block: "agents" },
		started: { label: "Threads started", block: "agents" },
	} satisfies Record<string, BoxItem>,
);

export type BoxItemId = (typeof boxItems.members)[number];
