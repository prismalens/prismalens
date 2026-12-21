// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/contracts";
import { signInCommand } from "./failure-words";

/** The sign-in command of the login a thread runs on, and what to check once it ran. */
export interface ThreadLogin {
	agent: string;
	/** The isolated instance it signs in; absent is the agent's own login. */
	agentInstance?: string;
	command: string;
}

/** Null when the thread's isolated login is gone or has no command: another login's would not help. */
export function threadLogin(
	agent: HarnessStatus | undefined,
	instances: readonly AgentInstance[] | undefined,
	agentInstance: string | null | undefined,
): ThreadLogin | null {
	if (!agent) return null;
	if (agentInstance) {
		const command = instances?.find(
			(i) => i.id === agentInstance && i.harness === agent.id,
		)?.signIn?.command;
		return command ? { agent: agent.id, agentInstance, command } : null;
	}
	// Null is the API's "no command here", e.g. a stored login key moved the login; only absent falls back.
	const command =
		agent.signIn === undefined
			? signInCommand(agent.loginHint)
			: agent.signIn?.command;
	return command ? { agent: agent.id, command } : null;
}
