// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/config/harness";
import {
	type CanonicalEvent,
	type ForkPoint,
	forkPointOf,
} from "@prismalens/contracts";
import { agentSessionsOf, sessionKey } from "./follow-up-route.js";

/** A new session forked from an agent's own at a message (#1193). */
export interface ForkSource extends ForkPoint {
	from: string;
	adapter: string;
}

/**
 * Where a new session can fork the thread's own just before message `seq`, or why it
 * replays instead: only an agent whose fork-at-message is verified, with a session kept.
 */
export function forkSource(
	t: {
		harness: string | null;
		agentInstance?: string | null;
		acpSessionId: string | null;
		agentSessions: string | null;
	},
	events: readonly CanonicalEvent[],
	seq: number,
	branchId: string,
): { fork: ForkSource; why: null } | { fork: null; why: string } {
	const harness = HARNESS_IDS.find((h) => h === t.harness);
	const fact = harness ? HARNESS_REGISTRY[harness].facts?.rewindVia : undefined;
	if (!harness || fact?.value !== "fork-at-message" || !fact.verifiedAt.adapter)
		return {
			fork: null,
			why: `${harness ? HARNESS_REGISTRY[harness].label : "This agent"} can't cut its session at a message`,
		};
	const from =
		agentSessionsOf(t.agentSessions)[sessionKey(harness, t.agentInstance)]
			?.acpSessionId ?? t.acpSessionId;
	if (!from) return { fork: null, why: "the agent kept no session to cut" };
	const point = forkPointOf(events, seq, branchId);
	if (!point.point)
		return { fork: null, why: point.why ?? "no point to cut at" };
	return {
		fork: { from, adapter: fact.verifiedAt.adapter, ...point.point },
		why: null,
	};
}
