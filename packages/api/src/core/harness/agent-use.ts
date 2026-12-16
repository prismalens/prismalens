// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import type { HarnessId } from "@prismalens/config/harness";

// Hold the agent across runtime resolution and process cleanup, including cancelled runs.
const users = new Map<HarnessId, number>();
const changing = new Set<HarnessId>();

export class AgentProgramChangingError extends Error {}

export function isAgentProgramChanging(agent: HarnessId) {
	return changing.has(agent);
}

export function useAgentProgram(agent: HarnessId) {
	if (changing.has(agent))
		throw new AgentProgramChangingError(
			"This agent's program is changing. Try again when it finishes.",
		);
	users.set(agent, (users.get(agent) ?? 0) + 1);
	return () => {
		const count = users.get(agent) ?? 0;
		if (count <= 1) users.delete(agent);
		else users.set(agent, count - 1);
	};
}

export async function changeAgentProgram<T>(
	agent: HarnessId,
	change: () => Promise<T>,
) {
	if (users.has(agent) || changing.has(agent))
		throw new ORPCError("CONFLICT", {
			message: "This agent is busy. Try again when it finishes.",
		});
	changing.add(agent);
	try {
		return await change();
	} finally {
		changing.delete(agent);
	}
}
