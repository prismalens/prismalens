// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { agentReadiness } from "@/components/agent/agent-readiness";

/** What the import hands the composer: the project's agents, newest use first. */
export interface ImportedAgent {
	agent: string;
	lastUsed: number | null;
}

/**
 * The agent an imported project's composer opens on (#1239 (e)): among the project's own agents,
 * newest use first, the first that is on and Ready for its chosen model; else the default if it is.
 * When none is, `ready` is false and the composer offers the recovery for the agent named.
 */
export function pickImportAgent(
	projectAgents: readonly ImportedAgent[],
	harnesses: readonly HarnessStatus[],
	models: Readonly<Record<string, string | undefined>>,
	fallback: HarnessStatus | undefined,
	/** PRISMALENS_HARNESS decides which agent runs here; the server refuses any other. */
	envPinned?: HarnessStatus,
): { agent: string | null; ready: boolean } {
	const runs = (h: HarnessStatus | undefined): boolean =>
		!!h && !h.off && agentReadiness(h, models[h.id] ?? "") === "ready";
	// The server runs a pinned agent even when Settings has it Off.
	if (envPinned)
		return {
			agent: envPinned.id,
			ready: agentReadiness(envPinned, models[envPinned.id] ?? "") === "ready",
		};
	const newest = [...projectAgents].sort(
		(a, b) => (b.lastUsed ?? -1) - (a.lastUsed ?? -1),
	);
	for (const a of newest) {
		const h = harnesses.find((x) => x.id === a.agent);
		if (h && runs(h)) return { agent: h.id, ready: true };
	}
	if (fallback && runs(fallback)) return { agent: fallback.id, ready: true };
	// None runs: an installed one needs only a check or sign-in, so it leads a missing one.
	const usable = (h: HarnessStatus | undefined) => !!h && !h.off;
	const candidates = [
		...newest.map((a) => harnesses.find((x) => x.id === a.agent)),
		fallback,
	].filter(usable) as HarnessStatus[];
	const shown = candidates.find((h) => h.installed) ?? candidates[0];
	return { agent: shown?.id ?? null, ready: false };
}
