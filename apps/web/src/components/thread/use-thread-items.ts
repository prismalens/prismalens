// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HOST_STOPS } from "@prismalens/wire";
import { useMemo } from "react";
import { modelName, useAgentChoice } from "@/components/agent/agent-choice";
import { hasTranscriptNode } from "@/components/thread/transcript/registry";
import type { LiveThreadRun } from "@/components/thread/useThreadRun";
import { useThreadStatuses } from "@/lib/api/hooks/use-threads-orpc";
import { formatClock } from "@/lib/format-time";
import { deriveTranscript, type TranscriptItem } from "@/lib/thread-events";

/** The transcript's items, without what a dock on the composer already says. */
export function useThreadItems(run: LiveThreadRun) {
	const { harnesses } = useAgentChoice();
	const inv = run.thread;
	const win = run.window;
	const harness = harnesses.find((h) => h.id === inv?.harness);
	const statuses = useThreadStatuses(inv ? [inv.id] : []);
	const stoppedBy = inv
		? statuses.data?.statuses[inv.id]?.stoppedBy
		: undefined;
	const all = useMemo(
		() =>
			deriveTranscript(run.events, {
				pending: run.pending,
				...(win
					? {
							prior: {
								agent: win.context.agentBefore,
								ended: win.context.endsBefore > 0,
								operators: win.context.operatorsBefore,
							},
							atTail: !win.hasAfter,
						}
					: {}),
				nodes: hasTranscriptNode,
				modelName: (m) => modelName(harness, m) ?? m,
				agentName: (h) => harnesses.find((x) => x.id === h)?.label ?? h,
				run: inv
					? {
							id: inv.id,
							status: inv.status,
							live: run.isActive,
							stopRequested: run.stopRequested,
							error: inv.error,
							startedAt: inv.startedAt,
							completedAt: inv.completedAt,
							lastTurnOutcome: inv.lastTurnOutcome,
							stoppedBy,
							accessLevel: inv.accessLevel,
							endReason: inv.endReason,
							cut: inv.cut ?? null,
							resetsAt: inv.session?.limit?.resetsAt ?? null,
						}
					: undefined,
			}),
		[
			run.events,
			run.pending,
			run.isActive,
			run.stopRequested,
			stoppedBy,
			win?.context,
			win?.hasAfter,
			inv,
			harness,
			harnesses,
		],
	);
	return useMemo(
		() => (inv ? withoutDocked(all, inv, run.isActive) : all),
		[all, inv, run.isActive],
	);
}

type Thread = NonNullable<LiveThreadRun["thread"]>;

/**
 * A failed turn says so once, in its dock: the transcript drops its own end line.
 * A cut turn has the interrupted dock and Resume instead (#1334 L3).
 */
export const failedTurnOf = (inv: Thread, active: boolean): boolean =>
	!active &&
	inv.status === "failed" &&
	!!inv.error &&
	!inv.endReason &&
	!inv.cut;

/** The items without what a dock on the composer already says. */
function withoutDocked(
	items: TranscriptItem[],
	inv: Thread,
	active: boolean,
): TranscriptItem[] {
	// The disk dock names its cause, so the transcript keeps only when it stopped (#1101 cat 23).
	const diskEnd =
		!active && (HOST_STOPS as readonly string[]).includes(inv.endReason ?? "");
	// The turn's failed end line, even with events (a PR's status) after it; a chat's
	// error end reads "stale", as a message's own end does (thread-events).
	const at =
		failedTurnOf(inv, active) || diskEnd
			? items.findLastIndex(
					(i) =>
						i.kind === "end" && (i.tone === "failed" || i.tone === "stale"),
				)
			: -1;
	// While the limit dock shows, it says the stop; the transcript's same line waits until it goes.
	if (at < 0)
		return !active && inv.session?.limit
			? items.filter((i) => i.key !== "provider-stop")
			: items;
	const end = items[at];
	if (!diskEnd || end?.kind !== "end") return items.filter((_, i) => i !== at);
	const stoppedAt = end.at || inv.completedAt;
	return items.map((it, i) =>
		i === at
			? {
					kind: "divider",
					key: "disk-stop",
					text: stoppedAt
						? `Stopped at ${formatClock(stoppedAt)}, before the agent started`
						: "Stopped before the agent started",
				}
			: it,
	);
}
