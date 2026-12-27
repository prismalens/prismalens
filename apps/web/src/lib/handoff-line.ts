// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { formatClock } from "@/lib/format-time";

type Via = NonNullable<
	Extract<CanonicalEvent, { kind: "operator_message" }>["via"]
>;

/** The transcript's record of a handoff, in place of the "Resumed in the same session" divider. */
export function handoffRecord(
	via: Via & { handoff: NonNullable<Via["handoff"]> },
	at: string,
	names: { agent: (id: string) => string; model: (id: string) => string },
): string {
	const model = via.model ? `, ${names.model(via.model)}` : "";
	const from = via.handoff.from ? ` from ${names.agent(via.handoff.from)}` : "";
	return `${names.agent(via.harness)}${model}, took over${from} at ${formatClock(at)}, in a fresh session. It got ${via.handoff.carried}.`;
}

/** True once a follow-up went to a fresh session: earlier usage was another session's (ruling 13). */
export function handedOff(events: readonly CanonicalEvent[]): boolean {
	return events.some((e) => e.kind === "operator_message" && !!e.via?.handoff);
}
