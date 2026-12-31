// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import {
	HARNESS_REGISTRY,
	type HarnessDescriptor,
	type HarnessId,
} from "@prismalens/wire/config/harness";

/**
 * What the agent registry says of an agent, by the id a status carries. Every
 * per-agent difference the UI draws reads from here, never from `id === "…"`.
 */
export function agentFacts(
	id: string | null | undefined,
): HarnessDescriptor | undefined {
	return id ? HARNESS_REGISTRY[id as HarnessId] : undefined;
}

export function hasSavedLegacySetup(agent: HarnessStatus, model?: string) {
	return (
		!!agentFacts(agent.id)?.legacy &&
		(!!model || agent.envVars?.some((v) => v.state === "set") === true)
	);
}
