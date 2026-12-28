// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstallOutcome } from "@prismalens/wire";
import type { ManagedAgentsService } from "../../src/agents/harness/managed-agents.service.js";

/** The next `count` outcomes after this call, in the order they settle. */
export function nextOutcomes(
	{ outcomes }: Pick<ManagedAgentsService, "outcomes">,
	count: number,
): Promise<AgentInstallOutcome[]> {
	const seen: AgentInstallOutcome[] = [];
	return new Promise((resolve) => {
		const take = (outcome: AgentInstallOutcome) => {
			seen.push(outcome);
			if (seen.length < count) return;
			outcomes.off("settled", take);
			resolve(seen);
		};
		outcomes.on("settled", take);
	});
}

export const nextOutcome = async (
	service: Pick<ManagedAgentsService, "outcomes">,
): Promise<AgentInstallOutcome> =>
	(await nextOutcomes(service, 1))[0] as AgentInstallOutcome;
