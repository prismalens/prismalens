// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AGENT_REGISTRY,
	type AgentId,
	isolateLaunch,
	type LaunchPlan,
} from "@prismalens/agent-host";
import { type ConfigFs, entriesAt, nodeConfigFs } from "./agent-config.js";

/**
 * `plan` without the person's own entries for PrismaLens's outside `addresses`, which would give a
 * thread a second, less limited way to its own app. With none found it is the same `plan`. An entry
 * this can't see, such as a plugin's, still meets the inside check.
 */
export function leaveOutside(
	plan: LaunchPlan,
	o: {
		agent: AgentId;
		cwd: string;
		runDir: string;
		addresses?: readonly string[];
		/** The servers PrismaLens hands this session, by name; they stay on. */
		ours?: readonly string[];
	},
	fs: ConfigFs = nodeConfigFs,
): LaunchPlan {
	const { leaveOut } = AGENT_REGISTRY[o.agent];
	if (!leaveOut || !o.addresses?.length) return plan;
	const found = entriesAt(o.agent, plan.env, o.cwd, o.addresses, fs);
	if (!found.length) return plan;
	return isolateLaunch(plan, [{ use: leaveOut(found), mcp: [] }], {
		runDir: o.runDir,
		ours: o.ours ?? [],
	});
}
