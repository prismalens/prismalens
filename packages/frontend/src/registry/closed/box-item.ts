// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/registry";

interface BoxBlock {
	/** Its name in the box's menus. */
	label: string;
	/** Drawn above its rows. The project line and Context name themselves. */
	heading?: true;
	/** Grows while the agent works, so it stays below the ones that hold still. */
	last?: true;
}

/** The details box's sections in their default order; a person moves the ones that hold still. */
export const boxBlocks = defineClosed(
	"boxBlock",
	["project", "context", "schedules", "subagents", "running"] as const,
	{
		project: { label: "Project" },
		context: { label: "Context" },
		schedules: { label: "Schedules", heading: true },
		subagents: { label: "Sub-agents", heading: true, last: true },
		running: { label: "Commands and plan", last: true },
	} satisfies Record<string, BoxBlock>,
);

export type BoxBlockId = (typeof boxBlocks.members)[number];
export const boxBlock = (id: BoxBlockId): BoxBlock => boxBlocks.get(id);
