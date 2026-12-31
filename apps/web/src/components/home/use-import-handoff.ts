// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/wire/config/harness";
import { useRef } from "react";
import { useAgentChoice } from "@/components/agent/AgentPicker";
import { seedNewThread } from "@/components/thread/composer/quote";
import { type ImportedAgent, pickImportAgent } from "@/lib/import-agent";
import type { NewThreadSearch } from "./HomeComposer";

/**
 * Where an added project's first thread opens (#1239 (e)): its composer, on the agent the import
 * picks, with that agent's setup in place when none can run yet.
 */
export function useImportHandOff(): (
	repositoryId: string,
	agents: ImportedAgent[],
) => NewThreadSearch {
	// Read at hand-off, not when Add was pressed: the agents may have loaded since.
	const latest = useRef<ReturnType<typeof useAgentChoice>>(null);
	latest.current = useAgentChoice();
	return (repositoryId, agents) => {
		const choice = latest.current;
		const harnesses = choice?.harnesses ?? [];
		// Not loaded yet: the newest agent the project used, its setup checked live in the composer.
		const newest = [...agents].sort(
			(a, b) => (b.lastUsed ?? -1) - (a.lastUsed ?? -1),
		)[0]?.agent;
		const got =
			(!choice || choice.isLoading) && newest
				? { agent: newest, ready: false }
				: pickImportAgent(
						agents,
						harnesses,
						choice?.models ?? {},
						choice?.effective,
						choice?.selection?.pinnedBy === "env"
							? harnesses.find((h) => h.id === choice.selection?.harness)
							: undefined,
					);
		const draft = crypto.randomUUID();
		if (got.agent)
			seedNewThread(draft, {
				quotes: [],
				references: [],
				harness: got.agent as HarnessId,
			});
		return {
			project: repositoryId,
			draft,
			// Kept on every hand-off: the panel opens whenever the box's agent needs setup.
			setup: got.ready ? "ready" : (got.agent ?? "none"),
			agent: got.agent ?? undefined,
		};
	};
}
