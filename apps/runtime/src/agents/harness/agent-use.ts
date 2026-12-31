// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter, once } from "node:events";
import { ORPCError } from "@orpc/server";
import type { HarnessId } from "@prismalens/wire/config/harness";

// Hold the agent across runtime resolution and process cleanup, including cancelled runs.
const users = new Map<HarnessId, number>();
const changing = new Set<HarnessId>();
const released = new EventEmitter().setMaxListeners(0);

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
		if (count > 1) users.set(agent, count - 1);
		else {
			users.delete(agent);
			released.emit(agent);
		}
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
		released.emit(agent);
	}
}

/** Waits for the agent's runs to end, then changes its program before another can start. */
export async function changeAgentProgramWhenIdle<T>(
	agent: HarnessId,
	change: () => Promise<T>,
	signal: AbortSignal,
) {
	while (users.has(agent) || changing.has(agent))
		await once(released, agent, { signal });
	signal.throwIfAborted();
	return changeAgentProgram(agent, change);
}
